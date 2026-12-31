import Foundation

/// Voice mode's two writes (additive, 2026-10): a spoken message into a session,
/// and a spoken first message that launches a Walnut ask.
///
/// `voice: true` is all the phone adds. The server owns what it means (the
/// voice-reply line the CLI receives after the words, src/core/sessions/
/// voice-reply.ts), so its wording can change without an app release, and a
/// server that predates the field ignores it.
extension WalnutAPI {
    /// `sendSessionMessage` with the voice flag. `voice: false` is the plain send,
    /// byte for byte.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool
    ) async throws -> SessionSendReceipt {
        guard voice else {
            return try await sendSessionMessage(id: id, text: text, images: images, messageId: messageId)
        }
        struct Body: Encodable {
            let text: String
            let images: [ImagePayload]?
            let messageId: String?
            let voice: Bool
        }
        struct Accepted: Codable { let messageId: String; let queued: Bool? }
        let validID = messageId.flatMap { SendRetryPolicy.isValidMessageId($0) ? $0 : nil }
        let accepted: Accepted = try await send(
            "POST", "/sessions/\(escape(id))/messages",
            body: Body(text: text, images: images.isEmpty ? nil : images, messageId: validID, voice: true),
            timeout: images.isEmpty ? nil : 180,
            // Same rule as the plain send: an id makes the POST idempotent.
            retrySafe: validID != nil
        )
        return sessionSendReceipt(session: id, text: text, pictures: !images.isEmpty, messageId: accepted.messageId, queued: accepted.queued)
    }

    /// The person cut voice mode's reading short (`POST /sessions/:id/voice/cut`): the
    /// words they heard, plain. The server keeps the last of them for a few minutes and
    /// tells the session with the person's next message where they stopped listening.
    /// `unheard`: words that were not begun at all (additive 2026-12-29; an older server leaves it).
    /// Best effort: an older server answers 404, and nothing waits on it.
    func reportVoiceCut(id: String, heard: String, unheard: String? = nil) async throws {
        struct Body: Encodable { let heard: String; let unheard: String? }
        struct Answer: Decodable { let ok: Bool? }
        let _: Answer = try await send(
            "POST", "/sessions/\(escape(id))/voice/cut",
            body: Body(heard: Self.end(of: heard, units: Self.voiceCutMaxChars), unheard: unheard.map { String($0.prefix(Self.voiceUnheardMaxChars)) }), timeout: 10
        )
    }

    /// The session runs a step and reads the message once it ends: what it says meanwhile, beside that step
    /// (`POST /sessions/:id/voice/aside`, the `voice_answer_beside` experiment; src/core/sessions/voice-aside.ts).
    /// The server waits up to 20 s for it, tells the session what it said, and stops when this request ends.
    /// nil: the session answers the message itself, or an older server knows of no such thing.
    func voiceAnswerBeside(id: String, text: String, messageId: String, unsaid: String?) async throws -> String? {
        struct Body: Encodable { let text: String; let messageId: String; let unsaid: String? }
        struct Answer: Decodable { let words: String? }
        let answer: Answer = try await send(
            "POST", "/sessions/\(escape(id))/voice/aside",
            body: Body(text: String(text.prefix(Self.voiceCutMaxChars)), messageId: messageId, unsaid: unsaid), timeout: 25
        )
        return answer.words
    }

    /// The end of `text` in at most `units` UTF-16 units, as the server counts them: an emoji is one character and
    /// several units, and a report over the size is refused whole.
    static func end(of text: String, units: Int) -> String {
        var end = text.suffix(units)
        while end.utf16.count > units { end = end.dropFirst(end.utf16.count - units) }
        return String(end)
    }

    /// The most of the heard words the server takes.
    static let voiceCutMaxChars = 4000
    /// The session is told how those words start (VOICE_UNHEARD_START in voice-cut.ts keeps 150).
    static let voiceUnheardMaxChars = 500

    /// Launch a Walnut ask with a spoken first message (`POST /sessions
    /// { walnutAgent, voice }`). The server files it under the agent's
    /// `Ask <name>` project, exactly as the Mac's Ask Walnut does.
    func launchVoiceAsk(agentID: String, message: String) async throws -> SessionCreated {
        try await send(
            "POST", "/sessions",
            body: Self.voiceAskBody(agentID: agentID, message: message),
            timeout: 60
        )
    }

    /// The wire body (`AskLaunchBody`). `agentId` is omitted for Walnut itself ("general"), the
    /// server's default, so an older Mac answers the same.
    static func voiceAskBody(agentID: String, message: String) -> AskLaunchBody {
        AskLaunchBody(
            agentId: agentID == "general" || agentID.isEmpty ? nil : agentID,
            message: message,
            voice: true
        )
    }
}
