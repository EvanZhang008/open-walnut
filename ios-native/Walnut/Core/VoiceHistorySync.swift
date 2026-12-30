import Foundation
import Observation
import UIKit

@Observable
@MainActor
final class VoiceHistorySync {
    static let shared = VoiceHistorySync()
    private(set) var syncing = false
    private(set) var lastError: String?
    private(set) var revision = 0
    @ObservationIgnored private var api: WalnutAPI?
    @ObservationIgnored private var activeObserver: NSObjectProtocol?
    @ObservationIgnored private var recovered = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var requestedAgain = false

    func start() {
        guard activeObserver == nil,
              !InstallMarker.isHostedUnitTestProcess else { return }
        activeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.kick() }
        }
        kick()
    }

    func kick() {
        if syncing { requestedAgain = true; return }
        guard AppConfig.isConfigured, !DemoMode.isActive,
              !InstallMarker.isHostedUnitTestProcess,
              UIApplication.shared.isProtectedDataAvailable else { return }
        syncing = true
        task = Task {
            defer {
                syncing = false
                task = nil
                revision += 1
                if requestedAgain { requestedAgain = false; kick() }
            }
            let store = VoiceRecordingStore.shared
            let launchedAt = recovered ? nil : VoiceRecordingStore.processStart
            recovered = true
            lastError = nil
            if api == nil { api = WalnutAPI() }
            guard let api else { return }
            // Off the main thread from here to its end: every recording is a file read, an answer
            // to decode and maybe a synced write, hundreds in a row, while he scrolls
            // (2026-12-23: 503 recordings, one write to the disk each, on the main thread).
            await Task.detached(priority: .utility) { [weak self] in
                var recordings = store.history()
                if let launchedAt {
                    // The takes a crash left open, closed once a launch.
                    let open = recordings.filter { $0.reason == "recording" && $0.createdAt < launchedAt }
                    for recording in open { store.preserve(id: recording.id, reason: "interrupted") }
                    if !open.isEmpty { recordings = store.history() }
                }
                await Self.pass(recordings, store: store, api: api) { failed in
                    await self?.passed(failed: failed)
                }
            }.value
        }
    }

    private func passed(failed: Bool) {
        if failed {
            lastError = "Backup hasn't finished. Recordings and text are kept on this iPhone."
        } else {
            revision += 1
        }
    }

    /// One pass over `recordings`, the history.
    nonisolated private static func pass(
        _ recordings: [VoiceRecordingStore.Recording], store: VoiceRecordingStore, api: WalnutAPI, _ report: @Sendable (_ failed: Bool) async -> Void
    ) async {
        let startedAt = Date()
        let cloud = AppConfig.routes.first(where: { $0.kind == .cloud })?.origin
        let checks = VoiceArchiveChecks(server: cloud ?? AppConfig.serverURL?.absoluteString)
        let due = checks.due(recordings, cloud: cloud, now: startedAt)
        for recording in due.recordings {
            await TouchFirst.wait()
            let held = recording.archiveState == "saved" || recording.archiveState == VoiceArchiveChecks.removed
            // The server this take is asked about at: one that let it go answers for itself alone.
            var asked = recording.archiveOrigin ?? checks.server
            do {
                if let cloud, held,
                   !ServerRoute.sameOrigin(recording.archiveOrigin, cloud), recording.audioAvailable {
                    asked = cloud
                    var cloudCopy = recording
                    cloudCopy.archiveOrigin = cloud
                    let remote = try await api.archiveVoice(audioURL: recording.audioURL, recording: cloudCopy)
                    try store.markBackup(id: recording.id, serverID: remote.id, primarySaved: remote.primarySaved, origin: remote.archiveOrigin, storage: remote.storage)
                    if recording.transcript == nil, let text = remote.text, !text.isEmpty {
                        try store.saveRecoveredTranscription(id: recording.id, text: text)
                    }
                    continue
                }
                if held, let id = recording.serverID {
                    var remote: VoiceArchiveRecord
                    do {
                        remote = try await api.voiceRecording(id: id, origin: recording.archiveOrigin)
                    } catch let APIError.server(status, _, _, _, _) where status == 404 {
                        remote = try await api.archiveVoice(audioURL: recording.audioURL, recording: recording)
                    } catch let error as APIError where VoiceRetryPlan.classify(error) == .transport && recording.audioAvailable {
                        remote = try await api.archiveVoice(audioURL: recording.audioURL, recording: recording)
                    }
                    if let text = recording.transcript, remote.text == nil {
                        remote = try await api.saveVoiceTranscript(id: id, text: text, origin: remote.archiveOrigin)
                    }
                    try store.markBackup(id: recording.id, serverID: remote.id, primarySaved: remote.primarySaved, origin: remote.archiveOrigin, storage: remote.storage)
                    if recording.transcript == nil, let text = remote.text, !text.isEmpty {
                        try store.saveRecoveredTranscription(id: recording.id, text: text)
                    }
                    if remote.text != nil { checks.confirmed(recording.id) }
                    continue
                }
                guard FileManager.default.fileExists(atPath: recording.audioURL.path) else { continue }
                let remote = try await api.archiveVoice(audioURL: recording.audioURL, recording: recording)
                try store.markBackup(id: recording.id, serverID: remote.id, primarySaved: remote.primarySaved, origin: remote.archiveOrigin, storage: remote.storage)
                if recording.transcript == nil, let text = remote.text, !text.isEmpty {
                    try store.saveRecoveredTranscription(id: recording.id, text: text)
                }
                await report(false)
            } catch let error as APIError where error.isVoiceRemoved {
                try? store.markBackupLetGo(id: recording.id, origin: asked)
                checks.confirmed(recording.id)
            } catch {
                try? store.noteBackupFailure(id: recording.id, message: error.localizedDescription)
                await report(true)
                AppLog.warn("voice", "archive backup pending", ["id": recording.id, "error": error.localizedDescription])
            }
        }
        if due.whole { checks.passed(at: startedAt) }
    }
}
