import Foundation

/// Voice mode's quick acknowledgement, the phone's part: whether there is one, what was said
/// lately, and the call that writes it. When it is said is the controller's
/// (VoiceModeController+QuickAck.swift). The web's twin is web/src/voice/quick-ack.ts.
///
/// Two misses in a row and the session is asked to say its own first sentence again (`isOn`).
@MainActor
final class VoiceQuickAck {
    struct Ask: Equatable {
        let words: String
        /// The last thing read aloud, for what "that" means.
        let before: String?
        /// The acknowledgements said lately, newest last: this one is worded another way.
        let said: [String]
        /// The session is in the middle of a turn: it gets to the words after its current step.
        let busy: Bool
        /// The send's own id; nil for the words that started the session.
        let messageID: String?
    }

    struct Answer: Decodable, Equatable {
        struct Say: Decodable, Equatable {
            let text: String
            let language: String
        }
        /// `work`, `answer` (it can be answered at once) or `none`.
        let kind: String
        let say: Say?
        var failed: Bool? = nil
        /// How long ago the session got the message.
        var reachedMsAgo: Double? = nil
        /// The session did not get the message in time, or was asked for its own sentence.
        var unreached: Bool? = nil
    }

    /// Later than this after the words went out, an acknowledgement is no use any more.
    nonisolated static let lateSeconds: TimeInterval = 8
    /// Nor this long after the person stopped talking: "let me look" after a long silence is odd.
    nonisolated static let longestSilence: TimeInterval = 10
    /// How long an answer that needs no work gets to come by itself.
    nonisolated static let answerGrace: TimeInterval = 1.5
    static let missesMax = 2
    static let kept = 5

    private let isHeld: () async -> Bool
    private let ask: (Ask) async throws -> Answer
    /// Sends words the session is told not to acknowledge, under this message id.
    let send: (_ words: String, _ messageID: String) async -> Bool
    private var able: Bool
    private var misses = 0
    private(set) var said: [String] = []

    /// `able`: known already (the launch of this session asked).
    init(
        able: Bool = false,
        isHeld: @escaping () async -> Bool,
        ask: @escaping (Ask) async throws -> Answer,
        send: @escaping (_ words: String, _ messageID: String) async -> Bool
    ) {
        self.able = able
        self.isHeld = isHeld
        self.ask = ask
        self.send = send
    }

    /// The next words have one: their send tells the session not to write its own.
    var isOn: Bool { able && misses < Self.missesMax }

    /// Voice mode came on: ask the server once.
    func learn() async {
        guard !able else { return }
        able = await isHeld()
    }

    /// The sentence for these words, once the session has them; nil when there is none.
    func write(_ words: String, before: String?, busy: Bool, messageID: String?) async -> Answer? {
        let answer: Answer
        do {
            answer = try await ask(Ask(words: words, before: before, said: said, busy: busy, messageID: messageID))
        } catch {
            // Given up on by voice mode itself (a newer send, one that failed): no miss.
            if Task.isCancelled { return nil }
            misses += 1
            AppLog.warn("voice-mode", "the quick acknowledgement was not written", ["error": String(describing: error)])
            return nil
        }
        // A sentence with no word of when the session got the message came from a server that
        // does not wait for it (an older companion while the Mac is away): it may not be true.
        let unheld = answer.say != nil && answer.reachedMsAgo == nil
        misses = answer.failed == true || answer.unreached == true || unheld ? misses + 1 : 0
        return answer.say == nil || unheld ? nil : answer
    }

    func noteSaid(_ text: String) {
        said = Array((said + [text]).suffix(Self.kept))
    }
}
