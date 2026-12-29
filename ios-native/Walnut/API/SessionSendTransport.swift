import Foundation

// MARK: - Session send/read transport (mock seam for WalnutTests)
//
// Same pattern (and same reason) as WalnutTaskTransport: SessionConversationStore
// drives its two network calls through this narrow protocol so WalnutTests can
// exercise the REAL send / retry / backoff state machine against a scripted
// transport — asserting the exact request bodies, which is the only way to pin
// the idempotency contract ("a retry reuses the original messageId").
// WalnutAPI is the live implementation; the requirements match its existing
// methods 1:1, so conformance is an empty extension.

/// A 202 from `POST /sessions/:id/messages`.
struct SessionSendReceipt: Equatable {
    let messageId: String
    /// The cloud replica BANKED the send because the host's bridge is down
    /// (`{ messageId, queued: true }`, core/send-queue.ts): accepted durably and
    /// delivered when the bridge returns. It is therefore NOT proof the bridge is
    /// up, which every other 202 is.
    let queued: Bool
}

protocol SessionSendTransport {
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?
    ) async throws -> SessionSendReceipt
    /// `rich` has no default in the protocol on purpose: it is a per-CALL-SITE
    /// bandwidth decision (see `WalnutAPI.sessionTranscriptPath`), and a default
    /// either silently spends ~48 KB/min in the degraded poll or silently drops
    /// the tool-input / reasoning fields the timeline needs.
    func sessionTranscript(id: String, fresh: Bool, rich: Bool) async throws -> SessionTranscript
    /// A page of the transcript for the first open and for Load earlier (see
    /// `WalnutAPI.sessionTranscriptPagePath`). Always fresh and rich.
    func sessionTranscriptPage(id: String, before: String?, since: String?,
                               visible: Int) async throws -> SessionTranscript
    /// The same send, spoken: `voice: true` asks the session for an answer made
    /// to be heard (voice mode). See `WalnutAPI.sendSessionMessage(…voice:)`.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool
    ) async throws -> SessionSendReceipt
    /// The same send that first stops the running turn ("Interrupt & send"), or that lines the
    /// message up for after the running turn (`afterTurn`: the server holds it in its queue,
    /// where it can be edited or withdrawn, instead of writing it into the live turn), and the
    /// bare stop. See `WalnutAPI.interruptSession` / `sendSessionMessage(…interrupt:afterTurn:)`.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool,
        interrupt: Bool, afterTurn: Bool
    ) async throws -> SessionSendReceipt
    func interruptSession(id: String) async throws -> SessionInterruptResult
    /// Voice mode: the person cut a reading short after hearing `heard` (best effort; a
    /// server that predates it answers 404). See `WalnutAPI.reportVoiceCut`.
    func reportVoiceCut(id: String, heard: String, unheard: String?) async throws
    /// What the session says beside its running step to the voice message `messageId`; nil when it says nothing.
    /// `unsaid`: the message before it whose words were never begun, so this answer covers that one too.
    func voiceAnswerBeside(id: String, text: String, messageId: String, unsaid: String?) async throws -> String?
    /// A saved message's send (Save for later): a plain send that carries the saved message's claim, so
    /// the server removes it when it accepts the send. See `WalnutAPI.sendSavedSessionMessage`.
    func sendSavedSessionMessage(
        id: String, text: String, messageId: String?, savedClaim: SavedClaim
    ) async throws -> SessionSendReceipt
}

extension SessionSendTransport {
    /// A transport that cannot carry the claim sends plainly; the phone then removes the saved message itself.
    func sendSavedSessionMessage(
        id: String, text: String, messageId: String?, savedClaim: SavedClaim
    ) async throws -> SessionSendReceipt {
        try await sendSessionMessage(id: id, text: text, images: [], messageId: messageId)
    }
}

extension SessionSendTransport {
    /// A transport with no voice channel sends the words plainly.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool
    ) async throws -> SessionSendReceipt {
        try await sendSessionMessage(id: id, text: text, images: images, messageId: messageId)
    }
}

extension SessionSendTransport {
    /// A transport with no interrupt channel sends plainly; it never claims to have stopped a turn.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool,
        interrupt: Bool, afterTurn: Bool
    ) async throws -> SessionSendReceipt {
        try await sendSessionMessage(id: id, text: text, images: images, messageId: messageId, voice: voice)
    }

    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, voice: Bool, interrupt: Bool
    ) async throws -> SessionSendReceipt {
        try await sendSessionMessage(id: id, text: text, images: images, messageId: messageId, voice: voice,
                                     interrupt: interrupt, afterTurn: false)
    }

    func interruptSession(id: String) async throws -> SessionInterruptResult {
        throw APIError.badResponse
    }

    /// A transport with no voice channel has nowhere to say it.
    func reportVoiceCut(id: String, heard: String, unheard: String?) async throws {}

    func voiceAnswerBeside(id: String, text: String, messageId: String, unsaid: String?) async throws -> String? { nil }
}

extension WalnutAPI: SessionSendTransport {}
