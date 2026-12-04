import Foundation

// MARK: - Saved messages (Save for later)
//
// `/api/v1/sessions/:id/saved` (docs/reference/api-v1.md): words a person put aside in a
// session's composer. The server keeps them and never sends them by itself; only the person's
// own send (claim, send, delete with the claim's token) takes one out. Same wire shapes the web
// console reads (web/src/api/saved-messages.ts).

/// A picture saved with a message (an uploaded picture, by its URL). The phone only shows how
/// many there are: it saves words alone, and sends a message with pictures from the web console.
struct SavedImage: Codable, Equatable {
    let name: String
    let mediaType: String
    let url: String
}

struct SavedMessage: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let images: [SavedImage]?
    /// Milliseconds since 1970.
    let createdAt: Double
    let updatedAt: Double
    /// Bumps on every edit: an edit or a claim names the version the person saw.
    let version: Int
    /// Another device (or this one) is sending it right now.
    let sending: Bool?

    var pictureCount: Int { images?.count ?? 0 }
    var isBeingSent: Bool { sending == true }
}

/// The claim a saved message's send carries (`savedClaim` on `POST /sessions/:id/messages`): once the
/// server accepts the send it removes that saved message itself, so a lost answer on the phone can
/// never leave the words both sent and saved.
///
/// `messageId`: the id the words are sent under. The claim names it, so a send that carries no claim
/// (the Chat page's, which may wait in the phone's own queue first) still has the server remove the
/// saved message when it takes a message under that id.
struct SavedClaim: Equatable, Encodable, Sendable {
    let id: String
    let token: String
    var messageId: String? = nil
}

/// The server refused a change with a 409 `{ error: { code, message }, item? }`. `code` is one of
/// `changed`, `sending`, `gone`, `full`; `item` is the message as it is now, when it still exists.
struct SavedRefusal: Error, Equatable {
    let code: String
    let message: String
    let item: SavedMessage?

    /// nil when the body is not the saved-message refusal shape.
    init?(data: Data) {
        guard let body = try? JSONDecoder().decode(SavedRefusalBody.self, from: data) else { return nil }
        self.code = body.error.code
        self.message = body.error.message ?? body.error.code
        self.item = body.item
    }
}

private struct SavedRefusalBody: Decodable {
    struct Inner: Decodable {
        let code: String
        let message: String?
    }

    let error: Inner
    let item: SavedMessage?
}

/// The saved list's own reads and writes, behind a seam so WalnutTests can script them.
protocol SavedMessagesTransport {
    func savedMessages(sessionId: String) async throws -> [SavedMessage]
    func saveMessage(sessionId: String, text: String, clientId: String) async throws -> SavedMessage
    func editSavedMessage(sessionId: String, id: String, text: String, version: Int) async throws -> SavedMessage
    /// Without a token: removed, restorable for a minute. With the claim's token: its send went.
    func deleteSavedMessage(sessionId: String, id: String, token: String?) async throws
    func restoreSavedMessage(sessionId: String, id: String) async throws -> SavedMessage
    func claimSavedMessage(sessionId: String, id: String, version: Int, token: String, messageId: String?) async throws -> SavedMessage
    func releaseSavedMessage(sessionId: String, id: String, token: String) async throws
}

extension WalnutAPI: SavedMessagesTransport {
    private struct SavedList: Decodable { let items: [SavedMessage] }
    private struct SavedItem: Decodable { let item: SavedMessage }
    /// A delete or release answer: nothing in it is read.
    private struct SavedAck: Decodable {}

    private func savedPath(_ sessionId: String) -> String { "/sessions/\(escape(sessionId))/saved" }
    private func savedPath(_ sessionId: String, _ id: String) -> String { "\(savedPath(sessionId))/\(escape(id))" }

    func savedMessages(sessionId: String) async throws -> [SavedMessage] {
        let list: SavedList = try await savedRequest("GET", savedPath(sessionId), body: nil as [String: String]?, timeout: 10)
        return list.items
    }

    /// 201 → { item }. `clientId` makes a retry answer the same item, so the POST is retry-safe.
    func saveMessage(sessionId: String, text: String, clientId: String) async throws -> SavedMessage {
        struct Body: Encodable { let text: String; let clientId: String }
        let saved: SavedItem = try await savedRequest(
            "POST", savedPath(sessionId), body: Body(text: text, clientId: clientId), timeout: 15, retrySafe: true
        )
        return saved.item
    }

    /// 409 changed / sending / gone → `SavedRefusal`.
    func editSavedMessage(sessionId: String, id: String, text: String, version: Int) async throws -> SavedMessage {
        struct Body: Encodable { let text: String; let version: Int }
        let saved: SavedItem = try await savedRequest(
            "PATCH", savedPath(sessionId, id), body: Body(text: text, version: version), timeout: 15
        )
        return saved.item
    }

    func deleteSavedMessage(sessionId: String, id: String, token: String?) async throws {
        var path = savedPath(sessionId, id)
        if let token { path += "?token=\(escape(token))" }
        let _: SavedAck = try await savedRequest("DELETE", path, body: nil as [String: String]?, timeout: 15)
    }

    func restoreSavedMessage(sessionId: String, id: String) async throws -> SavedMessage {
        let saved: SavedItem = try await savedRequest(
            "POST", savedPath(sessionId, id) + "/restore", body: [String: String](), timeout: 15
        )
        return saved.item
    }

    /// Holds the message for one send, as `version`; 409 changed / sending / gone → `SavedRefusal`.
    func claimSavedMessage(sessionId: String, id: String, version: Int, token: String, messageId: String?) async throws -> SavedMessage {
        struct Body: Encodable { let version: Int; let token: String; let messageId: String? }
        let saved: SavedItem = try await savedRequest(
            "POST", savedPath(sessionId, id) + "/claim",
            body: Body(version: version, token: token, messageId: messageId), timeout: 15
        )
        return saved.item
    }

    func releaseSavedMessage(sessionId: String, id: String, token: String) async throws {
        let _: SavedAck = try await savedRequest(
            "POST", savedPath(sessionId, id) + "/release", body: ["token": token], timeout: 15
        )
    }

    /// A saved message's send: the words go as a plain message (no pictures, no interrupt) under
    /// `messageId`, with the claim so the server removes the saved message when it accepts the send.
    func sendSavedSessionMessage(
        id: String, text: String, messageId: String?, savedClaim: SavedClaim
    ) async throws -> SessionSendReceipt {
        struct Body: Encodable { let text: String; let messageId: String?; let savedClaim: SavedClaim }
        struct Accepted: Codable { let messageId: String; let queued: Bool? }
        let validID = messageId.flatMap { SendRetryPolicy.isValidMessageId($0) ? $0 : nil }
        let accepted: Accepted = try await send(
            "POST", "/sessions/\(escape(id))/messages",
            body: Body(text: text, messageId: validID, savedClaim: savedClaim),
            // Idempotent on the client-minted id, as every session send.
            retrySafe: validID != nil
        )
        return sessionSendReceipt(session: id, text: text, pictures: false, messageId: accepted.messageId, queued: accepted.queued)
    }

    /// The shared request funnel, except that a 409 keeps its body: the refusal carries the
    /// message as it is now (`SavedRefusal.item`), which `APIError.server` would drop.
    private func savedRequest<T: Decodable, B: Encodable>(
        _ method: String, _ path: String, body: B?, timeout: TimeInterval? = nil, retrySafe: Bool = false
    ) async throws -> T {
        guard let base = AppConfig.serverURL, let token = AppConfig.token,
              let url = URL(string: base.absoluteString + "/api/v1" + path) else {
            throw APIError.notConfigured
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let timeout { request.timeoutInterval = timeout }
        request.authorizeForWalnut(token: token)
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await perform(request, retrySafe: retrySafe)
        if let http = response as? HTTPURLResponse, http.statusCode == 409, let refusal = SavedRefusal(data: data) {
            throw refusal
        }
        return try Self.decode(T.self, data: data, response: response)
    }
}
