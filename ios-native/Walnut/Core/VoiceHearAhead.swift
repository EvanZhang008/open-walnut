import Foundation

/// Voice mode hears a take while its closing pause is still waited out (the web's
/// `web/src/voice/hear-ahead.ts`).
///
///   his last word ──0.4 s still──▶ the take so far is transcribed ─┐
///                 ──1.2 s quiet──▶ the take ends, as before        ├─▶ its words, if the rest of
///                                                                  │   the file holds no sound
///                                                                  └─▶ else the whole take is heard
///
/// The pause that ends a take is not shorter, so nobody is cut in on sooner. And no word is
/// left out: the finished file itself says whether anything was heard after the part that was
/// transcribed (`isStill`), every 20 ms of it, not the ten readings a second that started the
/// pass. What is a sound follows the room (`TalkPauseDetector.stillLevelDB`); in one louder than
/// `stillDB` a soft word cannot be told from the room, so nothing is heard ahead there.
///
/// A take with no words in it is not heard a second time either: the answer it stopped waits for that.
/// There a loud room is heard ahead too, while nothing stands out of it (`TalkPauseDetector.calmFor`).
/// The pause is not cut short for it: a word said just as the voice comes back would be missed.
@MainActor
final class VoiceHearAhead {
    /// The words of a take so far (a WAV), heard with every check of a finished one. Nil: the
    /// server gives previews only (an older one). Throws what the request threw.
    typealias Hear = @Sendable (_ wav: Data) async throws -> String?

    /// Longer than the gaps between words, a third of the pause that ends a take.
    static let after: TimeInterval = 0.4
    /// Still: never louder than this (the web's 0.004), however loud the room.
    nonisolated static let stillDB: Float = -48
    /// Past this the end of the take is faster: a longer one was transcribed in pieces while it
    /// was recorded (`VoiceLiveUploader`), and a pass here would hear all of it again.
    static let maxTakeSeconds: TimeInterval = 30
    /// Once the take has ended, its words get this long before the whole take is asked for: a
    /// voice engine that is loading takes 4 to 19 s, and asking again only starts it over.
    static let claimWait: TimeInterval = 8
    /// In a room too loud for its words to be used, a pass is waited for only this long: the whole
    /// take is heard next, and the person may be waiting for an answer.
    static let loudClaimWait: TimeInterval = 0.3
    static let missesMax = 2

    /// What is known of a finished take without hearing it again.
    enum Found: Equatable {
        case words(String)
        case noWords
    }

    private struct Pass {
        let takeURL: URL
        let heard: Task<Heard, Never>
    }

    private enum Heard {
        /// `bytes`: how much of the take's sound the pass was given.
        case words(String, bytes: Int)
        case noWords(bytes: Int)
        /// The server gives previews only.
        case unsupported
        /// No answer: an error, or given up on.
        case failed
    }

    private let hear: Hear
    private var pass: Pass?
    private var unsupported = false
    /// Passes in a row with no answer in time: two, and it is asked no more.
    private var misses = 0
    /// The unit tests shorten it.
    var claimWait = VoiceHearAhead.claimWait
    /// The words are here while the pause is still waited out.
    var onWords: ((String) -> Void)?

    init(hear: Hear? = nil) {
        self.hear = hear ?? { wav in try await WalnutAPI().hearTakeSoFar(wav: wav) }
    }

    /// The take so far is being heard: nothing else should hold the engine.
    var isHearing: Bool { pass != nil }

    /// Every reading of a take that holds speech. `stillFor`: how long nothing at all was
    /// heard (`TalkPauseDetector.stillFor`), nil right after a sound. True when a pass began.
    @discardableResult
    func tick(takeURL: URL?, stillFor: TimeInterval?, elapsed: TimeInterval) -> Bool {
        if let pass, stillFor == nil || pass.takeURL != takeURL { drop() }
        guard !unsupported, misses < Self.missesMax, pass == nil, let takeURL,
              let stillFor, stillFor >= Self.after, elapsed <= Self.maxTakeSeconds else { return false }
        let hear = self.hear
        let heard = Task { @MainActor [weak self] () -> Heard in
            do {
                let wav = try await Task.detached(priority: .userInitiated) {
                    try VoiceLiveWords.wav(ofTakeAt: takeURL)
                }.value
                try Task.checkCancellation()
                guard let words = try await hear(wav) else {
                    self?.unsupported = true
                    return .unsupported
                }
                let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
                if Task.isCancelled { return .failed }
                let bytes = wav.count - VoiceLiveWords.wavHeaderBytes
                if trimmed.isEmpty { return .noWords(bytes: bytes) }
                self?.onWords?(trimmed)
                return .words(trimmed, bytes: bytes)
            } catch {
                return .failed
            }
        }
        pass = Pass(takeURL: takeURL, heard: heard)
        return true
    }

    /// The take ended and its file is complete: what is known of it, or nil when it must be heard whole.
    /// `level`: what counted as a sound in this take (`TalkPauseDetector.stillLevelDB`); `calmLevel`:
    /// what stood out of its room, for one with no words (`TalkPauseDetector.calmLevelDB`).
    /// `takesWords`: the room is quiet enough for the words heard ahead to be the message.
    func claim(takeURL: URL, level: Float, calmLevel: Float, takesWords: Bool) async -> Found? {
        guard let pass, pass.takeURL == takeURL else { drop(); return nil }
        self.pass = nil
        let began = Date()
        let wait = takesWords ? claimWait : min(Self.loudClaimWait, claimWait)
        let limit = Task {
            try await Task.sleep(for: .seconds(wait))
            pass.heard.cancel()
        }
        let result = await pass.heard.value
        limit.cancel()
        let why: String
        switch result {
        case .words(let words, let bytes):
            misses = 0
            if await Self.isStill(takeURL, from: bytes, under: level) { return heard(.words(words), since: began) }
            why = "a sound came after"
        case .noWords(let bytes):
            misses = 0
            if await Self.isStill(takeURL, from: bytes, under: calmLevel) { return heard(.noWords, since: began) }
            why = "no words, and a sound came after"
        case .unsupported:
            why = "the server hears previews only"
        case .failed:
            // Given up on early in a loud room: no fault of the engine's.
            if takesWords { misses += 1 }
            why = "no answer"
        }
        AppLog.info("voice-mode", "the whole take is heard", ["why": why])
        return nil
    }

    private func heard(_ found: Found, since began: Date) -> Found {
        AppLog.info("voice-mode", "heard during the pause", [
            "words": String(found != .noWords),
            "waitedMs": String(Int(Date().timeIntervalSince(began) * 1000)),
        ])
        return found
    }

    /// The person goes on, or the take is not sent.
    func drop() {
        pass?.heard.cancel()
        pass = nil
    }

    private static func isStill(_ takeURL: URL, from bytes: Int, under level: Float) async -> Bool {
        await Task.detached(priority: .userInitiated) {
            guard let wav = try? VoiceLiveWords.wav(ofTakeAt: takeURL) else { return false }
            return isStill(wav, from: bytes, under: level)
        }.value
    }

    /// No 20 ms of the sound past `from` bytes is as loud as `level` (dBFS).
    nonisolated static func isStill(_ wav: Data, from: Int, under level: Float) -> Bool {
        let bytes = [UInt8](wav.dropFirst(VoiceLiveWords.wavHeaderBytes))
        guard from >= 0, from <= bytes.count else { return false }
        let window = 640 // 20 ms of 16 kHz mono 16-bit.
        var at = from
        while at < bytes.count {
            let end = min(at + window, bytes.count)
            var sum = 0.0
            var count = 0.0
            var i = at
            while i + 1 < end {
                let sample = Double(Int16(bitPattern: UInt16(bytes[i]) | UInt16(bytes[i + 1]) << 8)) / 32_768
                sum += sample * sample
                count += 1
                i += 2
            }
            if count > 0, 10 * log10(max(sum / count, 1e-16)) >= Double(level) { return false }
            at = end
        }
        return true
    }
}

extension WalnutAPI {
    /// The words of a take whose closing pause is still waited out (`POST /api/v1/stt/draft`
    /// with `final`). Nil from a server that answers a preview only.
    func hearTakeSoFar(wav: Data) async throws -> String? {
        struct Body: Encodable { let audio: String; let format = "wav"; let final = true }
        struct Result: Decodable { let text: String; let final: Bool? }
        let encoded = await Task.detached(priority: .userInitiated) { wav.base64EncodedString() }.value
        do {
            let result: Result = try await sendAbsolute("POST", "/api/v1/stt/draft", body: Body(audio: encoded), timeout: 30)
            return result.final == true ? result.text : nil
        } catch let APIError.server(status, _, _, _, _) where status == 404 {
            return nil
        }
    }

    /// A take began: the server loads its voice engine while the person talks (an engine left
    /// idle leaves memory, and loading it takes 4 to 19 s). Nothing waits for it, and a server
    /// without the route is no failure.
    @MainActor
    static func wakeVoiceEngine(now: Date = Date()) {
        guard AppConfig.isConfigured, !DemoMode.isActive, !InstallMarker.isHostedUnitTestProcess,
              now.timeIntervalSince(voiceEngineWoken) > 60 else { return }
        voiceEngineWoken = now
        Task.detached(priority: .userInitiated) {
            struct Answer: Decodable { let ok: Bool? }
            let _: Answer? = try? await WalnutAPI().sendAbsolute("POST", "/api/v1/stt/warmup", body: [String: String](), timeout: 30)
        }
    }

    @MainActor private static var voiceEngineWoken = Date.distantPast
}
