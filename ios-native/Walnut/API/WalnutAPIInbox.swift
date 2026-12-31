import Foundation

// MARK: - Human Inbox endpoints (additive /api/v1, docs/plan/human-inbox.md)
//
// Letters from agents to the one human who reads them. Additive to the frozen
// v1 contract and identical on both server modes: a cloud REPLICA relays every
// one of these to the primary box (letters live where the daemons are), so the
// phone never needs to know which box it is talking to.
//
// Sending a letter is an AGENT action (`wn tools call human_inbox_send`) and is
// deliberately absent here — the phone only reads, answers, and files.

/// The inbox store's network seam, so WalnutTests can drive the REAL optimistic
/// read / rollback / retry machine against a scripted transport. WalnutAPI is the
/// live implementation; the requirements match its methods 1:1.
protocol InboxTransport {
    func letters(archived: Bool) async throws -> LetterListResponse
    func letter(id: String) async throws -> Letter
    func setLetterRead(id: String, read: Bool) async throws -> Letter
    func setLetterPinned(id: String, pinned: Bool) async throws -> Letter
    func setLetterArchived(id: String, archived: Bool) async throws -> Letter
    func answerLetter(id: String, actionId: String, freeText: String?) async throws -> LetterActionResult
    /// The same answer with pictures beside the note.
    func answerLetter(
        id: String, actionId: String, freeText: String?, images: [ImagePayload]
    ) async throws -> LetterActionResult
    func replyToLetter(id: String, text: String) async throws -> LetterActionResult
    func inboxLetterResponse(id: String) async throws -> LetterResponse
}
extension InboxTransport {
    /// A transport that takes no pictures (the unit-test fakes) answers with the words.
    func answerLetter(
        id: String, actionId: String, freeText: String?, images: [ImagePayload]
    ) async throws -> LetterActionResult {
        try await answerLetter(id: id, actionId: actionId, freeText: freeText)
    }

    func inboxLetterResponse(id: String) async throws -> LetterResponse {
        LetterResponse(letter: try await letter(id: id))
    }
}

extension WalnutAPI: InboxTransport {}

extension WalnutAPI {
    /// Envelope list (no body content). `archived: true` is the Archived shelf;
    /// the two lists are disjoint, which is why the inbox keeps them apart
    /// instead of filtering one array.
    func letters(archived: Bool = false) async throws -> LetterListResponse {
        try await get("/human-inbox\(archived ? "?archived=1" : "")")
    }

    /// One letter with its body and every rich thread turn inlined.
    /// 404 not_found for an unknown/expired id.
    func letter(id: String) async throws -> Letter {
        try await inboxLetterResponse(id: id).letter
    }
    func inboxLetterResponse(id: String) async throws -> LetterResponse {
        try await get("/human-inbox/\(escape(id))")
    }

    /// Read state. The LETTER store is canonical here — the notification
    /// envelope in the console feed only mirrors it.
    func setLetterRead(id: String, read: Bool) async throws -> Letter {
        let response: LetterResponse = try await send(
            "POST", "/human-inbox/\(escape(id))/read", body: ["read": read]
        )
        return response.letter
    }

    func setLetterPinned(id: String, pinned: Bool) async throws -> Letter {
        let response: LetterResponse = try await send(
            "POST", "/human-inbox/\(escape(id))/pin", body: ["pinned": pinned]
        )
        return response.letter
    }

    func setLetterArchived(id: String, archived: Bool) async throws -> Letter {
        let response: LetterResponse = try await send(
            "POST", "/human-inbox/\(escape(id))/archive", body: ["archived": archived]
        )
        return response.letter
    }

    /// Click ONE action button. The record is written before delivery is
    /// attempted, so a 200 always means "your answer is on record" and
    /// `delivery` says how far it got toward the agent.
    /// 409 conflict = already answered elsewhere; 400 = unknown actionId.
    /// Long timeout: the server's own route deadline is 12s and a cloud
    /// REPLICA adds a bridge hop on top.
    func answerLetter(id: String, actionId: String, freeText: String? = nil) async throws -> LetterActionResult {
        try await answerLetter(id: id, actionId: actionId, freeText: freeText, images: [])
    }

    /// `images` ride inline, as the chat's do; a server that predates them on
    /// this route ignores the field and keeps the choice and the note.
    func answerLetter(
        id: String, actionId: String, freeText: String?, images: [ImagePayload]
    ) async throws -> LetterActionResult {
        try await answerLetter(id: id, actionId: actionId, freeText: freeText, images: images, drew: nil)
    }

    struct LetterAnswerBody: Encodable { let actionId: String; let freeText: String?; let images: [ImagePayload]?; let threadDrewTo: String? }

    /// `drew`: how far the thread's card he pressed it on went. Nil: the letter's own page.
    func answerLetter(
        id: String, actionId: String, freeText: String?, images: [ImagePayload], drew: String?
    ) async throws -> LetterActionResult {
        let trimmed = freeText?.trimmingCharacters(in: .whitespacesAndNewlines)
        return try await send(
            "POST", "/human-inbox/\(escape(id))/answer",
            body: LetterAnswerBody(
                actionId: actionId, freeText: (trimmed?.isEmpty ?? true) ? nil : trimmed,
                images: images.isEmpty ? nil : images, threadDrewTo: drew
            ),
            timeout: 45
        )
    }

    /// Free-text reply from the human — threads under the letter and is
    /// delivered to the origin session. Same write-then-deliver guarantee.
    func replyToLetter(id: String, text: String) async throws -> LetterActionResult {
        try await send(
            "POST", "/human-inbox/\(escape(id))/human-reply",
            body: ["text": text],
            timeout: 45
        )
    }
}
