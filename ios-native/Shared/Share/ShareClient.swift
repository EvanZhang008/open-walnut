import Foundation

/// What became of one send of a share.
enum ShareOutcome: Equatable, Sendable {
    /// Walnut took it: it is in that chat as the person's own message.
    case sent
    /// Nothing was sent: that chat waits on the person's answer to a prompt first (`held`).
    case held
    /// Walnut could not be reached, or only by a route that cannot take it (the cloud companion
    /// answers `501`): the share stays on the phone and goes later.
    case unreachable(String)
    /// Walnut refused it (a gone task, a picture it cannot take): sending again changes nothing.
    case refused(String)
}

/// The Share extension's few calls to Walnut (`/api/v1/quick/*`, `/api/v1/stt/transcribe`), over
/// each of the phone's addresses in turn: the app's current one first, then its other routes.
/// The app sends what the extension kept with the same client and its own current address.
struct ShareClient: Sendable {
    var link: ExtensionLink
    var session: URLSession = ShareClient.uncached

    /// Nothing Walnut answers is kept in an HTTP cache (`tests/web/ios-no-http-cache-guard.test.ts`).
    static let uncached: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }()

    enum Failure: Error, Equatable {
        /// No address answered, or each that did cannot do this (a replica's `501`).
        case unreachable(String)
        case server(Int, String, String)
    }

    /// A JSON answer, read where it arrived and never shared across tasks.
    struct Reply: @unchecked Sendable {
        let status: Int
        let body: [String: Any]
    }

    /// One request, tried on each address until one answers it. An address that does not answer
    /// (a network error), that answers as a replica that cannot do it (`501`), or whose gateway is
    /// down (`502` to `504`) passes it to the next.
    func request(_ method: String, _ path: String, body: [String: Any]? = nil, timeout: TimeInterval) async throws -> Reply {
        var last = "Walnut could not be reached."
        for origin in link.origins {
            guard let url = Self.url(origin, path) else { continue }
            var req = URLRequest(url: url, timeoutInterval: timeout)
            req.httpMethod = method
            req.authorizeForWalnut(token: link.token)
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if let body {
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            let data: Data
            let response: URLResponse
            do {
                (data, response) = try await session.data(for: req)
            } catch {
                if (error as? URLError)?.code == .cancelled || Task.isCancelled { throw CancellationError() }
                last = (error as? URLError).map(Self.networkSentence) ?? "Walnut could not be reached."
                continue
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            if (200..<300).contains(status) { return Reply(status: status, body: json) }
            let code = json["code"] as? String ?? ""
            let message = json["error"] as? String ?? "Walnut answered \(status)."
            if status == 501 || (502...504).contains(status) {
                last = status == 501 ? "Your Mac is not reachable right now." : message
                continue
            }
            throw Failure.server(status, code, message)
        }
        throw Failure.unreachable(last)
    }

    static func url(_ origin: URL, _ path: String) -> URL? {
        var root = origin.absoluteString
        while root.hasSuffix("/") { root.removeLast() }
        return URL(string: root + "/api/v1" + path)
    }

    private static func networkSentence(_ error: URLError) -> String {
        switch error.code {
        case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed: return "This iPhone is offline."
        case .timedOut: return "Walnut took too long to answer."
        default: return "Walnut could not be reached."
        }
    }

    // MARK: - Who it can go to

    /// The CEO first, then every VP, then the open tasks (`GET /quick/people`).
    /// Throws `Failure.server(404, "", _)` on a Walnut older than this route.
    func people(limit: Int = 30) async throws -> [ShareRecipient] {
        let reply = try await request("GET", "/quick/people?limit=\(limit)", timeout: 10)
        return Self.recipients(reply.body["people"])
    }

    /// Tasks whose words match (`GET /quick/tasks?q=`).
    func search(_ words: String, limit: Int = 12) async throws -> [ShareRecipient] {
        let q = words.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let reply = try await request("GET", "/quick/tasks?q=\(q)&limit=\(limit)", timeout: 10)
        return Self.recipients(reply.body["tasks"])
    }

    /// Pure: rows of either list as recipients, the CEO always first and once.
    static func recipients(_ raw: Any?) -> [ShareRecipient] {
        let rows = raw as? [[String: Any]] ?? []
        var out: [ShareRecipient] = []
        for row in rows {
            guard let id = row["id"] as? String, !id.isEmpty else { continue }
            let kind = ShareRecipient.Kind(rawValue: row["kind"] as? String ?? "task") ?? .task
            if kind == .ceo { continue }
            out.append(ShareRecipient(
                taskId: id, title: (row["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Untitled",
                kind: kind, project: row["project"] as? String ?? "", line: row["line"] as? String ?? ""
            ))
        }
        return out
    }

    // MARK: - Send

    /// The most words `POST /quick/send` takes (quick-input-v1.ts MAX_TEXT_CHARS).
    static let maxText = 20_000
    static let olderServer = "Your Walnut on the Mac is older than this iPhone app. Update Walnut there, and the share goes the next time you open Walnut."

    /// Sends one kept share (`POST /quick/send`): its words and pictures go into the chat as the
    /// person's own message, starting that chat when it has none. `again`: an earlier send of it
    /// got no answer, so the server may hold it already; the same `userUuid` makes that safe.
    func send(_ share: PendingShare, images: [Data], again: Bool) async -> ShareOutcome {
        var body: [String: Any] = [
            "to": share.recipient.sendTarget,
            "text": String(share.text.prefix(Self.maxText)),
            "userUuid": share.id,
        ]
        if !images.isEmpty {
            body["images"] = images.map { ["data": $0.base64EncodedString(), "mediaType": "image/jpeg"] }
        }
        if again { body["resend"] = "auto" }
        do {
            let reply = try await request("POST", "/quick/send", body: body, timeout: images.isEmpty ? 30 : 120)
            return (reply.body["held"] as? Bool) == true ? .held : .sent
        } catch Failure.unreachable(let why) {
            return .unreachable(why)
        } catch Failure.server(let status, let code, let message) {
            // Kept: the pairing may be about to change (the app asks the person to check it).
            if status == 401 { return .unreachable("Walnut did not accept this iPhone. Open Walnut to check its connection.") }
            if code == "task_not_found" { return .refused("\(share.recipient.displayName) is no longer in Walnut. Pick someone else.") }
            // A 404 with no v1 code: a Walnut older than this route (it shipped 2026-11).
            if status == 404 { return .unreachable(Self.olderServer) }
            if status == 413 { return .refused("These pictures are too large to send together. Send fewer at a time.") }
            // A 5xx other than the gateway's: the server may come back, so try again later.
            if status >= 500 { return .unreachable(message) }
            return .refused(message)
        } catch {
            return .unreachable("Walnut could not be reached.")
        }
    }

    // MARK: - Dictation

    /// Words for a recording (`POST /stt/transcribe`), by the engine the user's Walnut uses.
    func transcribe(audio: Data, format: String) async throws -> String {
        let body: [String: Any] = ["audio": audio.base64EncodedString(), "format": format]
        let reply = try await request("POST", "/stt/transcribe", body: body, timeout: 90)
        return (reply.body["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Sends what the outbox keeps, oldest first: what the extension could not send (the Mac was
/// away, the phone offline, the sheet closed mid-send). The app runs it when it becomes active;
/// the extension runs it for the share it just kept.
enum ShareDelivery {
    /// A share Walnut could not take for this long is dropped: the picture is old news, and the
    /// outbox must not grow without end on a phone whose pairing is gone.
    static let keptFor: TimeInterval = 7 * 24 * 3600

    /// Sends one kept share and settles it: gone once Walnut took it (or refused it for good),
    /// kept with its reason and one more attempt otherwise. Nil when another process sends it.
    static func deliver(_ id: String, outbox: ShareOutbox = .shared, client: ShareClient, now: Date = Date()) async -> ShareOutcome? {
        guard outbox.claim(id) else { return nil }
        defer { outbox.release(id) }
        guard var share = outbox.share(id) else { return nil }
        // Counted before the send: a send whose answer never came (the sheet closed, the process
        // was killed) is sent again as a resend, which the server matches to the first by its
        // `userUuid` even after a restart, so it is never delivered twice.
        let again = share.attempts > 0
        share.attempts += 1
        try? outbox.write(share)
        let outcome = await client.send(share, images: outbox.imageData(of: share), again: again)
        switch outcome {
        case .sent:
            outbox.remove(id)
        case .refused:
            // Sending again changes nothing; the sheet shows why when the extension sent it,
            // the app's drain logs it.
            outbox.remove(id)
        case .held, .unreachable:
            if case .unreachable(let why) = outcome { share.lastError = why } else { share.lastError = "held" }
            if now.timeIntervalSince(share.createdAt) > keptFor {
                outbox.remove(id)
            } else {
                try? outbox.write(share)
            }
        }
        return outcome
    }

    /// Every kept share, oldest first; stops at the first one Walnut cannot be reached for, since
    /// the rest would fail the same way. Says how many went, and why Walnut refused any for good.
    @discardableResult
    static func drain(outbox: ShareOutbox = .shared, client: ShareClient) async -> (sent: Int, refused: [String]) {
        var sent = 0
        var refused: [String] = []
        for share in outbox.all() {
            guard let outcome = await deliver(share.id, outbox: outbox, client: client) else { continue }
            switch outcome {
            case .sent: sent += 1
            case .refused(let why): refused.append(why)
            case .unreachable: return (sent, refused)
            case .held: break
            }
        }
        return (sent, refused)
    }
}
