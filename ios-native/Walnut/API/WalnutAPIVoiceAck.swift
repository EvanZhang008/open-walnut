import Foundation

/// Voice mode's quick acknowledgement (additive, 2026-12): the one short sentence Walnut
/// says about what the person just said, while the session already works on it. The server
/// writes it (src/core/sessions/voice-ack.ts) and, for this phone, answers only once the
/// session has the message, so what it says is true when it is heard.
extension WalnutAPI {
    /// The server writes acknowledgements and holds each until the session has the message
    /// (`ackHold`). An older server names no such field: the session then says its own.
    /// `warm=ack` readies the model that writes them.
    func voiceAckIsHeld() async -> Bool {
        struct Status: Decodable { let ackHold: Bool? }
        let status: Status? = try? await get("/voice/status?warm=ack")
        return status?.ackHold == true
    }

    /// The sentence for `ask`. `messageId` nil: the words started the session.
    func voiceAck(sessionId: String, _ ask: VoiceQuickAck.Ask) async throws -> VoiceQuickAck.Answer {
        try await send(
            "POST", "/voice/ack", body: Self.voiceAckBody(sessionId: sessionId, ask),
            // The server holds it at most 8 s; later it is no use.
            timeout: VoiceQuickAck.lateSeconds + 2
        )
    }

    struct VoiceAckBody: Encodable, Equatable {
        let text: String
        let before: String?
        let said: [String]
        let busy: Bool
        let sessionId: String
        let messageId: String?
    }

    static func voiceAckBody(sessionId: String, _ ask: VoiceQuickAck.Ask) -> VoiceAckBody {
        VoiceAckBody(
            text: String(ask.words.prefix(2_000)), before: ask.before.map { String($0.suffix(600)) },
            said: ask.said, busy: ask.busy, sessionId: sessionId, messageId: ask.messageID
        )
    }

    /// A spoken send whose first sentence Walnut says itself: the session is told not to.
    func sendAckedVoiceMessage(id: String, text: String, messageId: String) async throws -> SessionSendReceipt {
        struct Body: Encodable {
            let text: String
            let messageId: String
            let voice = true
            let voiceAcked = true
        }
        struct Accepted: Codable { let messageId: String; let queued: Bool? }
        let accepted: Accepted = try await send(
            "POST", "/sessions/\(escape(id))/messages", body: Body(text: text, messageId: messageId),
            // Same rule as the plain send: an id makes the POST idempotent.
            retrySafe: true
        )
        return sessionSendReceipt(session: id, text: text, pictures: false, messageId: accepted.messageId, queued: accepted.queued)
    }
}
