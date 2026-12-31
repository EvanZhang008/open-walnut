import Foundation

// MARK: - Wave 1 endpoints (additive /api/v1, docs/reference/api-v1.md)
//
// Session lifecycle, Personal AI conversation management, task detail + batch +
// focus pins, and global search. All ride WalnutAPI's shared request/decode
// funnel so auth, logging, and the frozen error envelope apply uniformly.

extension WalnutAPI {
    // MARK: - Session lifecycle

    /// Full session detail + live pending permission prompts.
    func sessionDetail(id: String) async throws -> SessionDetail {
        try await get("/sessions/\(escape(id))")
    }

    /// PATCH title/archived/mode — at least one field required server-side.
    func patchSession(
        id: String, title: String? = nil, archived: Bool? = nil, mode: String? = nil
    ) async throws -> SessionPatched {
        struct Body: Encodable {
            let title: String?
            let archived: Bool?
            let mode: String?
        }
        return try await send(
            "PATCH", "/sessions/\(escape(id))",
            body: Body(title: title, archived: archived, mode: mode)
        )
    }

    /// Replace the session's note (`human_note`); "" clears it. `from` is the note it was made from:
    /// another one there now is a 409 with it (`TextVersion.theirs`).
    func setSessionNote(id: String, note: String, from: String) async throws -> SessionPatched {
        struct Body: Encodable {
            let human_note: String
            let expectedHash: String
        }
        return try await send("PATCH", "/sessions/\(escape(id))", body: Body(human_note: note, expectedHash: TextVersion.of(from)))
    }

    /// Kill the CLI process (no respawn). 409 cron_owner unless force —
    /// callers confirm with the user, then retry with force=true.
    func terminateSession(id: String, force: Bool = false) async throws -> SessionTerminated {
        struct Body: Encodable { let force: Bool? }
        return try await send(
            "POST", "/sessions/\(escape(id))/terminate",
            body: Body(force: force ? true : nil),
            timeout: 45
        )
    }

    /// Respawn a fresh CLI — how the phone wakes an idle-reaped/dead session.
    /// Long timeout: the respawn is a full `--resume` spawn (slower over SSH).
    func restartSession(id: String) async throws -> SessionRestarted {
        try await send("POST", "/sessions/\(escape(id))/restart", body: nil as [String: String]?, timeout: 60)
    }

    /// Retry a failed/stopped session (reconnect / resume / restart-on-task).
    func retrySession(id: String) async throws -> SessionRetried {
        try await send("POST", "/sessions/\(escape(id))/retry", body: nil as [String: String]?, timeout: 60)
    }

    /// Answer a live CLI tool-permission prompt. `message` = deny reason.
    ///
    /// `optionId` is the prompt's option the person chose (`acpOptions`): the
    /// server maps it back to what that option allows (a session or project rule
    /// on a Claude prompt, the adapter's own option on an ACP one), so a client
    /// never sends rules itself.
    /// `answers` is AskUserQuestion-only: question text → the chosen option
    /// label (multi-select joined with ", "), merged server-side into the allow
    /// response's `updatedInput`, which the tool echoes back to the model as
    /// "User has answered your questions". An allow WITHOUT it tells the model
    /// the user answered nothing — so the question card must always send it.
    /// `images` are the pictures put with an answer: they go in this same request,
    /// and the server puts them in the same tool result as the words
    /// (`core/answer-pictures.ts` withAnswerPictures), never as a message after it.
    func respondSessionPermission(
        id: String, requestId: String, allow: Bool, optionId: String? = nil, message: String? = nil,
        answers: [String: String]? = nil, images: [ImagePayload] = []
    ) async throws -> PermissionResolved {
        try await send(
            "POST", "/sessions/\(escape(id))/permission",
            body: SessionPermissionBody(
                requestId: requestId, allow: allow, optionId: optionId, message: message,
                answers: answers, images: images
            ),
            timeout: images.isEmpty ? nil : 60
        )
    }

    // MARK: - Personal AI conversation management

    /// Rename and/or pin a Personal AI conversation.
    func patchConversation(
        id: String, agentID: String = "general", title: String? = nil, pinned: Bool? = nil
    ) async throws -> ConversationPatched {
        struct Body: Encodable {
            let agentId: String
            let title: String?
            let pinned: Bool?
        }
        return try await send(
            "PATCH", "/conversations/\(escape(id))",
            body: Body(agentId: agentID, title: title, pinned: pinned)
        )
    }

    /// Delete a conversation. The MAIN conversation answers 409 conflict.
    func deleteConversation(id: String, agentID: String = "general") async throws {
        struct Empty: Codable {}
        // 204 has an empty body; decode() would fail on it — use a raw call.
        try await sendExpectingNoContent("DELETE", "/conversations/\(escape(id))?agentId=\(escape(agentID))")
    }

    /// Stop the Personal AI's active turn(s) + cancel any pending question.
    func stopConversation(id: String, agentID: String = "general") async throws -> ConversationStopped {
        struct Body: Encodable { let agentId: String }
        return try await send(
            "POST", "/conversations/\(escape(id))/stop",
            body: Body(agentId: agentID)
        )
    }

    /// Answer a pending structured question (user_ask tool).
    func answerConversationQuestion(
        id: String, agentID: String = "general", answers: [String: String]
    ) async throws {
        struct Body: Encodable {
            let agentId: String
            let answers: [String: String]
        }
        struct OK: Codable { let ok: Bool }
        let _: OK = try await send(
            "POST", "/conversations/\(escape(id))/answer",
            body: Body(agentId: agentID, answers: answers)
        )
    }

    // MARK: - Task detail / delete / star / setters / batch

    /// Full task detail — description/note readback + relations.
    func taskDetail(id: String) async throws -> TaskDetail {
        let envelope: TaskDetailEnvelope = try await get("/tasks/\(escape(id))")
        TaskStartHosts.note(envelope.task)
        return envelope.task
    }

    /// Delete a task. 409 conflict + active_session_ids unless force (which
    /// stops the sessions first).
    func deleteTask(id: String, force: Bool = false) async throws {
        try await sendExpectingNoContent("DELETE", "/tasks/\(escape(id))\(force ? "?force=true" : "")")
    }

    /// Toggle star. Returns the new starred state.
    func toggleTaskStar(id: String) async throws -> Bool {
        let result: TaskStarred = try await send("POST", "/tasks/\(escape(id))/star", body: nil as [String: String]?)
        return result.starred
    }

    /// Replace one long-text field: "note" | "description" | "summary". `expectedHash` names the text
    /// this one was made from (`TextVersion`); another one there now is a 409. Returns the version as
    /// stored (nil from a server that does not say).
    @discardableResult
    func setTaskField(id: String, field: String, content: String, expectedHash: String? = nil) async throws -> String? {
        struct Body: Encodable { let content: String; let expectedHash: String? }
        struct Ack: Codable { let contentHash: String? }
        let ack: Ack = try await send("PUT", "/tasks/\(escape(id))/\(field)", body: Body(content: content, expectedHash: expectedHash))
        return ack.contentHash
    }

    /// Batch phase set — partial success ({ changed, failed }) by design.
    func batchSetPhase(taskIds: [String], phase: String) async throws -> BatchPhaseResult {
        struct Body: Encodable {
            let task_ids: [String]
            let phase: String
        }
        return try await send("POST", "/tasks/batch/phase", body: Body(task_ids: taskIds, phase: phase))
    }

    /// Batch delete — partial success ({ deleted, failed }) by design.
    func batchDeleteTasks(taskIds: [String], force: Bool = false) async throws -> BatchDeleteResult {
        struct Body: Encodable {
            let task_ids: [String]
            let force: Bool?
        }
        return try await send("POST", "/tasks/batch/delete", body: Body(task_ids: taskIds, force: force ? true : nil))
    }

    // MARK: - Focus pins

    /// Current tier split (pinned ids + per-tier buckets).
    func focusTasks() async throws -> FocusTierResult {
        try await get("/focus/tasks")
    }

    /// Pin a task (idempotent; pinning a completed task → 409 conflict).
    func pinTask(id: String) async throws -> [String] {
        let result: FocusPinResult = try await send("POST", "/focus/tasks/\(escape(id))", body: nil as [String: String]?)
        return result.pinnedTasks
    }

    /// Unpin a task (idempotent).
    func unpinTask(id: String) async throws -> [String] {
        let result: FocusPinResult = try await send("DELETE", "/focus/tasks/\(escape(id))", body: nil as [String: String]?)
        return result.pinnedTasks
    }

    // MARK: - Global search

    /// The Tasks tab's search: the web console's task + session lanes (string and
    /// semantic) with the tasks the rows name (`tasks=1`). `semanticWaitMs` lets the
    /// Mac's semantic lane finish: at its 150 ms default a fresh query often ranked
    /// by keywords alone, and the phone's own rows are on screen meanwhile. An old
    /// REPLICA answers 501 not_supported_cloud ("needs your Mac online").
    func globalSearch(query: String, limit: Int = 80, semanticWaitMs: Int = 1500) async throws -> GlobalSearchResponse {
        // `queryValue` keeps `&`, `+`, `#` and `=` inside the value (`.urlQueryAllowed`
        // does not, so "C++" reached the server as "C  ").
        let q = Self.queryValue(query)
        return try await get("/search?q=\(q)&types=task,session&limit=\(limit)&tasks=1&semanticWaitMs=\(semanticWaitMs)")
    }


    // MARK: - No-content plumbing

    /// DELETE-style call where success is 2xx with an empty body (204).
    private func sendExpectingNoContent(_ method: String, _ path: String) async throws {
        guard let base = AppConfig.serverURL, let token = AppConfig.token else {
            throw APIError.notConfigured
        }
        guard let url = URL(string: base.absoluteString + "/api/v1" + path) else {
            throw APIError.notConfigured
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.authorizeForWalnut(token: token)
        let (data, response) = try await perform(request)
        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        if (200...299).contains(http.statusCode) { return }
        // Reuse the shared error mapping (401 broadcast, envelope decode).
        _ = try Self.decode(EmptyDecodable.self, data: data, response: response)
    }
}

/// Placeholder for the error path of no-content calls (never decoded on 2xx).
private struct EmptyDecodable: Decodable {}

/// The body of POST /v1/sessions/:id/permission. Every optional field is left
/// out when unset (a nil optional is not encoded), so an older server reads the
/// same bytes it always did.
struct SessionPermissionBody: Encodable, Equatable {
    let requestId: String
    let allow: Bool
    let optionId: String?
    let message: String?
    let answers: [String: String]?
    let images: [ImagePayload]?

    init(
        requestId: String, allow: Bool, optionId: String? = nil, message: String? = nil,
        answers: [String: String]? = nil, images: [ImagePayload] = []
    ) {
        let hasAnswers = !(answers?.isEmpty ?? true)
        self.requestId = requestId
        self.allow = allow
        self.optionId = (optionId?.isEmpty ?? true) ? nil : optionId
        self.message = message
        // Omit an empty map: the server treats {} as "no answers" anyway,
        // and sending it would just be a confusing wire artifact.
        self.answers = hasAnswers ? answers : nil
        self.images = allow && hasAnswers && !images.isEmpty ? images : nil
    }
}
