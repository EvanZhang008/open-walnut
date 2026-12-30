import Foundation
import Darwin

extension VoiceRecordingStore {
    /// Metadata evolves without making an older recording unreadable.
    struct Sidecar: Codable, Equatable {
        var v: Int = 3
        var createdAt: Date
        var reason: String
        var attempts: Int = 0
        var verdicts: Int = 0
        var surface: String?
        var lastError: String?
        var lastErrorKind: String?
        var lastAttemptAt: Date?
        var transcript: String?
        var durationSeconds: Double?
        var serverID: String?
        var archiveOrigin: String?
        var archiveSurface: String?
        var archiveStorage: String?
        var archiveState: String?
        var primarySaved: Bool?
        var audioFormat: String?
        var backupError: String?

        init(createdAt: Date, reason: String) {
            self.createdAt = createdAt
            self.reason = reason
        }

        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            v = try c.decodeIfPresent(Int.self, forKey: .v) ?? 1
            createdAt = try c.decode(Date.self, forKey: .createdAt)
            reason = try c.decode(String.self, forKey: .reason)
            attempts = try c.decodeIfPresent(Int.self, forKey: .attempts) ?? 0
            verdicts = try c.decodeIfPresent(Int.self, forKey: .verdicts) ?? 0
            surface = try c.decodeIfPresent(String.self, forKey: .surface)
            lastError = try c.decodeIfPresent(String.self, forKey: .lastError)
            lastErrorKind = try c.decodeIfPresent(String.self, forKey: .lastErrorKind)
            lastAttemptAt = try c.decodeIfPresent(Date.self, forKey: .lastAttemptAt)
            transcript = try c.decodeIfPresent(String.self, forKey: .transcript)
            durationSeconds = try c.decodeIfPresent(Double.self, forKey: .durationSeconds)
            serverID = try c.decodeIfPresent(String.self, forKey: .serverID)
            archiveOrigin = try c.decodeIfPresent(String.self, forKey: .archiveOrigin)
            archiveSurface = try c.decodeIfPresent(String.self, forKey: .archiveSurface)
            archiveStorage = try c.decodeIfPresent(String.self, forKey: .archiveStorage)
            archiveState = try c.decodeIfPresent(String.self, forKey: .archiveState)
            primarySaved = try c.decodeIfPresent(Bool.self, forKey: .primarySaved)
            audioFormat = try c.decodeIfPresent(String.self, forKey: .audioFormat)
            backupError = try c.decodeIfPresent(String.self, forKey: .backupError)
        }
    }

    enum StoreError: LocalizedError {
        case recordingMissing, transcriptAlreadySaved, invalidDuration, emptyTranscript

        var errorDescription: String? {
            switch self {
            case .recordingMissing: return "Recording is no longer available."
            case .transcriptAlreadySaved: return "This recording already has a saved transcript."
            case .invalidDuration: return "Recording duration is invalid."
            case .emptyTranscript: return "The transcript is empty."
            }
        }
    }

    /// All read-modify-write operations share this queue, including distinct
    /// store instances pointed at the same directory.
    ///
    /// Directory scans (`history()`, `pending()`) NEVER run on the main thread:
    /// history has no size limit (every take is kept), so a scan grows with every
    /// recording. Main-actor code asks `VoicePendingScans.shared` instead, which
    /// runs one scan off the main thread for everyone asking at once. A scan also
    /// takes this queue one recording at a time, so a short write from the main
    /// thread waits for one file, never for a whole scan (2026-12-09: opening a
    /// session page froze the phone 6 to 18 s, the main thread scanning, then
    /// waiting behind the scans each dictation box had queued here).
    /// Guard: tests/ios/voice-history-scan-off-main-guard.test.ts.
    static let io = DispatchQueue(label: "walnut.voice-recordings.io", qos: .utility)

    /// Newest first, including completed recordings and transcript-only rows.
    /// Never deletes files as a side effect of reading history. Off the main thread only.
    func history() -> [Recording] {
        scan(skipping: { _ in false }).sorted(by: Self.newestFirst)
    }

    /// Oldest first for recovery. A completed transcript is never re-uploaded.
    /// Off the main thread only: main-actor code calls `VoicePendingScans.shared.pending(in:)`.
    func pending() -> [Recording] {
        scan(skipping: Self.isSettled).filter(Self.isPending).sorted { Self.newestFirst($1, $0) }
    }

    static func isPending(_ rec: Recording) -> Bool {
        !isBeingRecorded(rec.reason, rec.createdAt) && (rec.transcript == nil || rec.reason == "recovered") && rec.audioAvailable
    }

    /// Begun by this run of the app and not ended. One begun before it was cut off when the app was
    /// killed: its sound up to then is in the file.
    private static func isBeingRecorded(_ reason: String, _ createdAt: Date) -> Bool {
        reason == "recording" && createdAt >= processStart
    }

    /// A sidecar that alone rules a take out of `pending()`: still recording, or
    /// its words saved for good. Skipping it before the audio checks keeps a scan
    /// to one read per finished take.
    private static func isSettled(_ side: Sidecar) -> Bool {
        isBeingRecorded(side.reason, side.createdAt) || (side.transcript != nil && side.reason != "recovered")
    }

    /// One metadata lookup without listing an unbounded recording directory.
    func recording(id: String) -> Recording? {
        Self.io.sync { recordingUnlocked(id: id) }
    }

    /// A returned success means the transcript reached durable local storage.
    /// Audio is retained. A delayed duplicate cannot replace saved words.
    func saveTranscription(id: String, text: String) throws {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw StoreError.emptyTranscript
        }
        try update(id: id) { side in
            if let saved = side.transcript, saved != text { throw StoreError.transcriptAlreadySaved }
            side.transcript = text
            side.reason = "transcribed"
            side.lastError = nil
            side.lastErrorKind = nil
        }
    }

    func saveRecoveredTranscription(id: String, text: String) throws {
        try update(id: id) { side in
            guard side.transcript == nil else { return }
            side.transcript = text
            side.reason = "recovered"
        }
    }

    func noteDuration(id: String, duration: Double) throws {
        guard duration.isFinite, duration >= 0 else { throw StoreError.invalidDuration }
        try update(id: id) { $0.durationSeconds = duration }
    }

    /// Call only after the server acknowledged a durable recording, not after
    /// an upload was merely started. nil means primary persistence is unknown.
    func markBackup(id: String, serverID: String, primarySaved: Bool?, origin: String? = nil, storage: String? = nil) throws {
        #if DEBUG
        try _testBeforeBackupWrite?()
        #endif
        try update(id: id) { side in
            side.serverID = serverID
            if let origin { side.archiveOrigin = origin }
            if let storage { side.archiveStorage = storage }
            side.archiveState = "saved"
            side.primarySaved = primarySaved
            side.backupError = nil
        }
    }

    func clearBackup(id: String) throws {
        try update(id: id) { side in
            side.serverID = nil
            side.archiveOrigin = nil
            side.archiveStorage = nil
            side.archiveState = nil
            side.primarySaved = nil
            side.backupError = nil
        }
    }

    /// The server at `origin` let its copy go (`VoiceArchiveChecks.removed`): no failure.
    /// The take and its words on this phone stay as they are.
    func markBackupLetGo(id: String, origin: String) throws {
        try update(id: id) { side in
            side.archiveState = VoiceArchiveChecks.removed
            side.archiveOrigin = origin
            side.backupError = nil
        }
    }

    /// Failure diagnostics do not erase an earlier durable acknowledgement.
    func noteBackupFailure(id: String, message: String) throws {
        try update(id: id) { side in
            side.backupError = message
            if side.archiveState != "saved" { side.archiveState = "failed" }
        }
    }

    func update(id: String, _ change: (inout Sidecar) throws -> Void) throws {
        try Self.io.sync {
            let existing = try readSidecarUnlocked(id: id)
            guard existing != nil || audioURLUnlocked(id: id) != nil else { throw StoreError.recordingMissing }
            var side = existing ?? Sidecar(createdAt: recordingUnlocked(id: id)?.createdAt ?? Date(), reason: "unknown")
            try change(&side)
            side.v = 3
            side.audioFormat = audioURLUnlocked(id: id)?.pathExtension.lowercased() ?? side.audioFormat ?? "caf"
            // What the file says already is not written again: a write syncs the disk twice.
            guard side != existing else { return }
            try writeUnlocked(side, id: id)
        }
    }

    func sidecarURL(id: String) -> URL { dir.appendingPathComponent("\(id).json") }

    func audioURLUnlocked(id: String) -> URL? {
        for format in ["caf", "m4a"] {
            let url = dir.appendingPathComponent("\(id).\(format)")
            if FileManager.default.fileExists(atPath: url.path) { return url }
        }
        return nil
    }

    private static func newestFirst(_ lhs: Recording, _ rhs: Recording) -> Bool {
        lhs.createdAt == rhs.createdAt ? lhs.id > rhs.id : lhs.createdAt > rhs.createdAt
    }

    /// One listing, then each recording read under the queue on its own, so a
    /// write waiting for the queue waits for one recording at most.
    private func scan(skipping settled: @escaping (Sidecar) -> Bool) -> [Recording] {
        let names = Self.io.sync { (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] }
        let ids = Set(names.compactMap { name -> String? in
            let url = URL(fileURLWithPath: name)
            guard ["caf", "m4a", "json"].contains(url.pathExtension) else { return nil }
            return url.deletingPathExtension().lastPathComponent
        })
        return ids.compactMap { id in Self.io.sync { recordingUnlocked(id: id, skipping: settled) } }
    }

    private func recordingUnlocked(id: String, skipping settled: ((Sidecar) -> Bool)? = nil) -> Recording? {
        let side = try? readSidecarUnlocked(id: id)
        if let side, let settled, settled(side) { return nil }
        let audio = audioURLUnlocked(id: id)
        guard audio != nil || side != nil else { return nil }
        let url = audio ?? dir.appendingPathComponent("\(id).\(side?.audioFormat ?? "caf")")
        let attrs = audio.flatMap { try? FileManager.default.attributesOfItem(atPath: $0.path) }
        return Recording(
            id: id, audioURL: url,
            createdAt: side?.createdAt ?? (attrs?[.creationDate] as? Date) ?? Date(timeIntervalSince1970: 0),
            reason: side?.reason ?? "unknown", bytes: (attrs?[.size] as? Int) ?? 0,
            attempts: side?.attempts ?? 0, verdicts: side?.verdicts ?? 0, surface: side?.surface,
            lastError: side?.lastError,
            lastErrorKind: side?.lastErrorKind.flatMap(VoiceRetryPlan.FailureKind.init(rawValue:)),
            lastAttemptAt: side?.lastAttemptAt, transcript: side?.transcript,
            durationSeconds: side?.durationSeconds, serverID: side?.serverID,
            archiveOrigin: side?.archiveOrigin, archiveSurface: side?.archiveSurface, archiveStorage: side?.archiveStorage, archiveState: side?.archiveState, primarySaved: side?.primarySaved,
            backupError: side?.backupError, audioAvailable: audio != nil
        )
    }

    func readSidecarUnlocked(id: String) throws -> Sidecar? {
        let url = sidecarURL(id: id)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try JSONDecoder().decode(Sidecar.self, from: Data(contentsOf: url))
    }

    /// Sync the replacement before rename, then sync its directory. Errors
    /// propagate: handing words to a caller before this finishes loses them if
    /// the app crashes before its composer or message draft is persisted.
    func writeUnlocked(_ side: Sidecar, id: String) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let temporary = dir.appendingPathComponent(".\(id)-\(UUID().uuidString).tmp")
        defer { try? FileManager.default.removeItem(at: temporary) }
        try JSONEncoder().encode(side).write(to: temporary)
        let handle = try FileHandle(forWritingTo: temporary)
        do {
            try handle.synchronize()
            try handle.close()
        } catch {
            try? handle.close()
            throw error
        }
        guard rename(temporary.path, sidecarURL(id: id).path) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        let fd = open(dir.path, O_RDONLY)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        defer { close(fd) }
        guard fsync(fd) == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
    }
}

/// The one way main-actor code reads the unfinished takes: the scan runs off
/// the main thread, and everyone who asks while a scan waits to start shares it.
/// A request never joins a scan that already started (it could miss a write made
/// just before the request), so each answer is at least as new as its request.
/// Scans of one directory run one after another, so they finish in the order
/// they were asked for.
actor VoicePendingScans {
    static let shared = VoicePendingScans()

    private struct Tail {
        let id: UUID
        let task: Task<[VoiceRecordingStore.Recording], Never>
        var started = false
    }

    private var tails: [String: Tail] = [:]

    func pending(in store: VoiceRecordingStore) async -> [VoiceRecordingStore.Recording] {
        let key = store.dir.standardizedFileURL.path
        if let tail = tails[key], !tail.started { return await tail.task.value }
        let before = tails[key]?.task
        let id = UUID()
        let task = Task.detached(priority: .userInitiated) { [weak self] () -> [VoiceRecordingStore.Recording] in
            _ = await before?.value
            await self?.begin(key: key, id: id)
            return store.pending()
        }
        tails[key] = Tail(id: id, task: task)
        let found = await task.value
        if tails[key]?.id == id { tails[key] = nil }
        return found
    }

    private func begin(key: String, id: UUID) {
        if tails[key]?.id == id { tails[key]?.started = true }
    }
}
