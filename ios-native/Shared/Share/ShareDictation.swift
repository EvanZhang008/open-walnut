import AVFoundation
import Foundation
import Observation

/// The share sheet's mic: one take recorded on this phone, turned into words by the user's own
/// Walnut (`POST /stt/transcribe`, the engine the app's mic uses), and added to the message box,
/// where the person can still change them before Send.
@MainActor
@Observable
final class ShareDictation {
    enum State: Equatable {
        case idle
        /// Asking for the microphone and opening it: a second tap waits.
        case starting
        case recording
        case transcribing
    }

    private(set) var state: State = .idle
    private(set) var elapsed: TimeInterval = 0
    /// The last take's trouble, said so the person knows what to do; nil when it went well.
    private(set) var note: String?
    /// The last take whose words did not come: kept while the sheet is open, for Retry.
    private(set) var kept: (audio: Data, format: String)?

    /// The longest take: a share's few words, and an upload Walnut's relay takes in one piece.
    static let maxTake: TimeInterval = 120
    /// 16 kHz mono 16-bit PCM in CAF, as the app's own mic records.
    static let settings: [String: Any] = [
        AVFormatIDKey: Int(kAudioFormatLinearPCM),
        AVSampleRateKey: 16_000,
        AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsBigEndianKey: false,
    ]

    private var recorder: AVAudioRecorder?
    private var startedAt: Date?
    private var ticker: Task<Void, Never>?
    private var silentTake = false
    /// Where the running take's words go: kept from its start, so a take that reaches
    /// `maxTake` ends by itself the way a tap ends it.
    private var finishWith: (client: ShareClient?, append: (String) -> Void)?

    private var fileURL: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("share-take.caf")
    }

    /// Starts a take, or ends the one running and puts its words in with `append`.
    func toggle(client: ShareClient?, append: @escaping (String) -> Void) {
        switch state {
        case .idle:
            finishWith = (client, append)
            state = .starting
            Task { await start() }
        case .recording: Task { await finish() }
        case .starting, .transcribing: break
        }
    }

    /// Asks for the kept take's words again.
    func retry(client: ShareClient?, append: @escaping (String) -> Void) {
        guard state == .idle, let kept else { return }
        state = .transcribing
        Task { await hear(kept.audio, format: kept.format, client: client, append: append) }
    }

    /// The sheet closes: a take still running is dropped, never sent.
    func cancel() {
        kept = nil
        ticker?.cancel()
        finishWith = nil
        recorder?.stop()
        recorder = nil
        if !silentTake { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        try? FileManager.default.removeItem(at: fileURL)
        state = .idle
    }

    private func start() async {
        note = nil
        // A test or an agent run opens no audio hardware (AudioSilence): it records the silent take.
        silentTake = ShareDebug.silentDictation || AudioSilence.isOn
        if !silentTake {
            guard await AVAudioApplication.requestRecordPermission() else {
                note = "Walnut may not use the microphone. Turn it on in Settings, Walnut, Microphone, or use the keyboard's mic."
                state = .idle
                return
            }
            guard openRecorder() else {
                note = "The microphone could not start here. Use the keyboard's mic, or type the words."
                state = .idle
                return
            }
        }
        // A new take takes the place of the one kept.
        kept = nil
        startedAt = Date()
        elapsed = 0
        state = .recording
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, let at = self.startedAt, self.state == .recording else { return }
                self.elapsed = Date().timeIntervalSince(at)
                // Its own task: finish() cancels this ticker, which must not cancel the upload.
                if self.elapsed >= Self.maxTake { Task { await self.finish() }; return }
            }
        }
    }

    /// The session on and a recorder taking: false when the microphone would not open.
    private func openRecorder() -> Bool {
        guard !AudioSilence.isOn else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            try? FileManager.default.removeItem(at: fileURL)
            let rec = try AVAudioRecorder(url: fileURL, settings: Self.settings)
            guard rec.record() else { throw CocoaError(.fileWriteUnknown) }
            recorder = rec
            return true
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            return false
        }
    }

    private func finish() async {
        guard state == .recording else { return }
        state = .transcribing
        let client = finishWith?.client
        let append = finishWith?.append ?? { _ in }
        finishWith = nil
        ticker?.cancel()
        recorder?.stop()
        recorder = nil
        let audio: Data?
        let format: String
        if silentTake {
            audio = ShareDebug.silentWAV(seconds: max(1, elapsed))
            format = "wav"
        } else {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            audio = try? Data(contentsOf: fileURL)
            format = "caf"
            try? FileManager.default.removeItem(at: fileURL)
        }
        guard let audio, !audio.isEmpty else {
            state = .idle
            note = "Nothing was recorded. Try again."
            return
        }
        await hear(audio, format: format, client: client, append: append)
    }

    /// The take's words, or why they did not come, with the take kept for Retry.
    private func hear(_ audio: Data, format: String, client: ShareClient?, append: (String) -> Void) async {
        note = nil
        kept = (audio, format)
        defer { state = .idle }
        guard let client else {
            note = "This iPhone is not connected to Walnut."
            return
        }
        do {
            let words = try await client.transcribe(audio: audio, format: format)
            if words.isEmpty {
                note = "No words were heard. Your recording is kept while this is open."
            } else {
                kept = nil
                append(words)
            }
        } catch ShareClient.Failure.unreachable {
            note = "Walnut could not be reached. Your recording is kept while this is open."
        } catch ShareClient.Failure.server(_, _, let message) {
            note = message
        } catch {
            note = "The words did not come back. Your recording is kept while this is open."
        }
    }
}
