import Foundation

// MARK: - Wave 2 endpoints (additive /api/v1, docs/reference/api-v1.md)
//
// Routines management, provider-neutral session controls, queue management,
// plan/side-question reads, NL quick-parse, config projection, chat stats,
// and session file browsing. All ride WalnutAPI's shared request/decode
// funnel so auth, logging, and the frozen error envelope apply uniformly.

extension WalnutAPI {
    // MARK: - Routines

    /// All routines. includeDisabled defaults true — the management page shows
    /// disabled rows with their toggle off (that's the point of the page).
    func routines(includeDisabled: Bool = true) async throws -> [RoutineJob] {
        let response: RoutinesResponse = try await get(
            "/routines\(includeDisabled ? "?includeDisabled=true" : "")"
        )
        return response.jobs
    }

    /// One routine, fresh (after Run Now, so its "Last run" moves).
    func routine(id: String) async throws -> RoutineJob {
        let envelope: RoutineEnvelope = try await get("/routines/\(escape(id))")
        return envelope.job
    }

    /// Create a routine (201 → { job }). Body: RoutineEdit.createBody.
    func createRoutine(_ body: [String: JSONValue]) async throws -> RoutineJob {
        let envelope: RoutineEnvelope = try await send("POST", "/routines", body: body)
        return envelope.job
    }

    /// Edit a routine (→ { job }). Body: RoutineEdit.patchBody, only what changed
    /// (the server merges by key; an absent key leaves the stored field alone).
    func updateRoutine(id: String, _ body: [String: JSONValue]) async throws -> RoutineJob {
        let envelope: RoutineEnvelope = try await send("PATCH", "/routines/\(escape(id))", body: body)
        return envelope.job
    }

    /// Flip enabled. Returns the updated job (adopt it — server truth).
    func toggleRoutine(id: String) async throws -> RoutineJob {
        let envelope: RoutineEnvelope = try await send(
            "POST", "/routines/\(escape(id))/toggle", body: nil as [String: String]?
        )
        return envelope.job
    }

    /// Run now (forced). Long timeout: a run can spawn a session / agent turn;
    /// the server replies when the trigger is accepted, but a cloud relay adds
    /// a bridge hop.
    /// The engine's answer: a 200 can still be a refusal (RoutineRunResult.refusal).
    @discardableResult
    func runRoutineNow(id: String) async throws -> RoutineRunResult {
        let envelope: RoutineRunEnvelope = try await send(
            "POST", "/routines/\(escape(id))/run", body: nil as [String: String]?, timeout: 60
        )
        return envelope.result ?? RoutineRunResult()
    }

    /// Delete a routine — 204; 404 not_found for an unknown id.
    func deleteRoutine(id: String) async throws {
        try await sendNoContent("DELETE", "/routines/\(escape(id))")
    }

    /// Open tasks whose title holds `query` (the latest edited while it is empty), for
    /// a session routine's Task: the console's routine form sends the same query
    /// (web/src/components/routines/RoutineTaskField.tsx), on the same token.
    func routineTaskChoices(query: String) async throws -> [RoutineTaskChoice] {
        let found: RoutineTaskChoices = try await sendAbsolute("GET", Self.routineTaskSearchPath(query: query), body: nil as [String: String]?)
        return found.tasks
    }

    /// One task by its id (complete or not), to name a routine's current task.
    func routineTaskChoice(id: String) async throws -> RoutineTaskChoice? {
        let found: RoutineTaskChoices = try await sendAbsolute("GET", Self.routineTaskLookupPath(id: id), body: nil as [String: String]?)
        return found.tasks.first { $0.id == id }
    }

    /// `/api/tasks?q=…&completion=todo,in_progress&sort=updated_desc&fields=list&limit=8`.
    static func routineTaskSearchPath(query: String) -> String {
        var items = [URLQueryItem]()
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty { items.append(.init(name: "q", value: q)) }
        items += [.init(name: "completion", value: "todo,in_progress"), .init(name: "sort", value: "updated_desc"),
                  .init(name: "fields", value: "list"), .init(name: "limit", value: "8")]
        return "/api/tasks?" + queryString(items)
    }

    /// `/api/tasks?ids=<id>&fields=list&limit=8`.
    static func routineTaskLookupPath(id: String) -> String {
        "/api/tasks?" + queryString([.init(name: "ids", value: id), .init(name: "fields", value: "list"), .init(name: "limit", value: "8")])
    }

    /// Each value escaped whole: a "+", "&" or "#" typed in a search stays the text.
    static func queryString(_ items: [URLQueryItem]) -> String {
        // ASCII only: `.alphanumerics` keeps accented and CJK letters raw, which no URL takes.
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~,")
        return items.map { "\($0.name)=\(($0.value ?? "").addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }
            .joined(separator: "&")
    }

    // MARK: - Session controls (provider-neutral) + queue

    /// Selectable controls for the session (mode select for Claude sessions;
    /// the native control set for Codex/ACP sessions).
    func sessionControls(id: String) async throws -> SessionControlsPayload {
        try await get("/sessions/\(escape(id))/controls")
    }

    /// Apply one control value; returns the refreshed control set. A live CLI
    /// rejecting the switch → 409 conflict. Long timeout: live applies wait
    /// out a control_request round trip (+ bridge hop on cloud).
    func applySessionControl(id: String, controlId: String, value: String) async throws -> SessionControlsPayload {
        try await send(
            "POST", "/sessions/\(escape(id))/controls",
            body: ["id": controlId, "value": value],
            timeout: 45
        )
    }

    /// Queued (undelivered) messages for a session.
    func sessionQueue(id: String) async throws -> [SessionQueuedMessage] {
        try await sessionQueueRead(id: id).messages
    }

    /// The same read with what the server says of the list itself (`partial`).
    func sessionQueueRead(id: String) async throws -> SessionQueueResponse {
        try await get("/sessions/\(escape(id))/queue")
    }

    /// Delete a still-pending queued message (409 = already processing/gone).
    func deleteQueuedMessage(sessionId: String, messageId: String) async throws {
        struct OK: Codable { let ok: Bool }
        let _: OK = try await send(
            "DELETE", "/sessions/\(escape(sessionId))/queue/\(escape(messageId))",
            body: nil as [String: String]?
        )
    }

    /// Edit a still-pending queued message's text (409 = already processing/gone).
    func editQueuedMessage(sessionId: String, messageId: String, text: String) async throws {
        struct OK: Codable { let ok: Bool }
        let _: OK = try await send(
            "PATCH", "/sessions/\(escape(sessionId))/queue/\(escape(messageId))",
            body: ["text": text]
        )
    }

    // MARK: - Plan + side questions

    /// Plan content for a plan session (404 not_found when no plan exists).
    func sessionPlan(id: String) async throws -> SessionPlanPayload {
        try await get("/sessions/\(escape(id))/plan")
    }

    /// Side-question Q&A history.
    func sessionSideQuestions(id: String) async throws -> [SideQuestion] {
        let response: SideQuestionsResponse = try await get("/sessions/\(escape(id))/side-questions")
        return response.sideQuestions
    }

    /// Ask the live CLI a side question WITHOUT touching its main conversation.
    /// SYNCHRONOUS — the response carries the answer and can take tens of
    /// seconds, hence the long timeout. Dead/unreachable CLI → 502.
    func askSideQuestion(sessionId: String, question: String) async throws -> SideQuestion {
        let envelope: SideQuestionEnvelope = try await send(
            "POST", "/sessions/\(escape(sessionId))/side-question",
            body: ["question": question],
            timeout: 120
        )
        return envelope.sideQuestion
    }

    // MARK: - NL quick-parse

    /// Parse a natural-language task note ("remind me to file the report at
    /// 9am tomorrow") into structured task metadata. Stateless; works on both
    /// server modes. Relative dates resolve against the submitted timezone.
    func quickParseTask(text: String, timeZone: String = TimeZone.current.identifier) async throws -> QuickParsedTask {
        try await send(
            "POST", "/tasks/quick-parse",
            body: ["text": text, "timeZone": timeZone],
            timeout: 30
        )
    }

    // MARK: - Console reads

    /// Read-only whitelist config projection + box diagnostics.
    func serverConfig() async throws -> ServerConfigInfo {
        try await get("/config")
    }

    private struct ConfigWriteAck: Decodable {}

    /// Write `ui.show_hidden_lines` alone (`PUT /api/v1/config/ui`: the server merges it into its
    /// config and leaves every other key as it is; a replica carries it to the Mac, or answers 503
    /// needs_leader). The same value twice is the same write.
    func setShowHiddenLines(_ on: Bool) async throws {
        let _: ConfigWriteAck = try await send("PUT", "/config/ui", body: ["show_hidden_lines": on], retrySafe: true)
    }

    /// Personal AI conversation size stats (no conversationId = the active one).
    func chatStats(agentID: String = "general") async throws -> ChatStats {
        try await get("/chat/stats?agentId=\(escape(agentID))")
    }

    /// Which engine answers a chat conversation + (lane engine) its session id,
    /// so the main-agent composer can show and switch the model. Read-only: it
    /// never mints a lane session. No conversationID = the active conversation.
    func chatEngine(agentID: String = "general", conversationID: String? = nil) async throws -> ChatEngineInfo {
        var query = "agentId=\(escape(agentID))"
        if let conversationID, !conversationID.isEmpty {
            query += "&conversationId=\(escape(conversationID))"
        }
        return try await get("/chat/engine?\(query)")
    }

    /// Mint this conversation's lane session if it has none yet, and return it.
    ///
    /// The pair to `chatEngine`: the GET stays read-only (a poll must never spawn
    /// a CLI), and this is the explicit ask. Without it the model pill was
    /// permanently read-only on any conversation that had not been sent to —
    /// "Send a message first" where the desktop offers a picker, because the web
    /// console mints eagerly on mount and the phone had no way to.
    ///
    /// Throws `APIError` 409 when the box is not on the lane engine.
    func chatEngineSession(agentID: String = "general", conversationID: String? = nil) async throws -> ChatEngineInfo {
        var query = "agentId=\(escape(agentID))"
        if let conversationID, !conversationID.isEmpty {
            query += "&conversationId=\(escape(conversationID))"
        }
        // `getOrCreateLaneSession` is idempotent — a second call returns the same
        // session — so a transient retry cannot mint two CLIs.
        return try await send("POST", "/chat/engine/session?\(query)",
                             body: [String: String](), retrySafe: true)
    }

    /// Set the IN-PROCESS engine's per-conversation model and/or effort.
    ///
    /// The lane engine's model belongs to its session (`/sessions/:id/model`);
    /// calling this on a lane conversation is a client bug and answers 409
    /// `lane_engine`. A nil argument is OMITTED from the body rather than sent as
    /// null, so setting the model can never quietly clear the effort.
    ///
    /// Idempotent (last write wins), hence `retrySafe`.
    /// Errors: 400 `unknown_model`, 409 `lane_engine`, 503 `primary_unreachable`
    /// on a replica that can't relay, and 404 on a server predating the endpoint.
    func setChatModel(
        agentID: String = "general", conversationID: String? = nil,
        model: String? = nil, effort: String? = nil
    ) async throws -> ChatModelChange {
        var query = "agentId=\(escape(agentID))"
        if let conversationID, !conversationID.isEmpty {
            query += "&conversationId=\(escape(conversationID))"
        }
        var body: [String: String] = [:]
        if let model { body["model"] = model }
        if let effort { body["effort"] = effort }
        return try await send("PUT", "/chat/model?\(query)", body: body, retrySafe: true)
    }

    /// One directory level for the session path picker. `host` "" / nil = the
    /// primary box. `prefix` may be partial (the server lists its parent and
    /// reports the resolved `parent` back) and may start with `~`.
    func listDirs(prefix: String, host: String? = nil) async throws -> DirListing {
        var query = "prefix=\(escapeQuery(prefix))"
        if let host, !host.isEmpty { query += "&host=\(escapeQuery(host))" }
        return try await get("/sessions/list-dirs?\(query)")
    }

    // MARK: - Session file browsing

    /// One directory level of a session-host file tree. `host` "" / nil = the
    /// primary box. Cloud REPLICA relays metadata over the bridge.
    func listFiles(path: String, host: String? = nil) async throws -> SessionFileListResponse {
        var query = "path=\(escapeQuery(path))"
        if let host, !host.isEmpty { query += "&host=\(escapeQuery(host))" }
        return try await get("/files/list?\(query)")
    }

    /// Text file payload for the viewer. A missing file is a 200 with `error`
    /// set. On a cloud REPLICA the read RELAYS to the target host's daemon over
    /// the narrow `fs.readBounded` bridge command (2 MB cap + path sandbox, both
    /// enforced host-side): oversize → 413, secret path → 403, bridge down →
    /// 503, and only a daemon predating that command → 501 (which self-heals on
    /// the primary's next auto-deploy).
    func fileContent(path: String, host: String? = nil) async throws -> SessionFileContent {
        var query = "path=\(escapeQuery(path))"
        if let host, !host.isEmpty { query += "&host=\(escapeQuery(host))" }
        return try await get("/file-content?\(query)")
    }

    /// Which host a TAPPED path lives on: the session's (`host`), else whichever
    /// of the user's other hosts has it (a Mac path in a Linux session). An older
    /// primary answers 404; the caller then opens the path on the session's host.
    /// `anywhere`: the writer is not known, so every machine is asked, the task's (`taskID`) first.
    /// An older primary ignores it and answers as for no host.
    func locatePath(ref: String, cwd: String? = nil, host: String? = nil,
                    sessionID: String? = nil, sourceOnly: Bool = false,
                    anywhere: Bool = false, taskID: String? = nil) async throws -> PathLocation {
        var query = "ref=\(escapeQuery(ref))"
        if let cwd, !cwd.isEmpty { query += "&cwd=\(escapeQuery(cwd))" }
        let hostNamed = !(host ?? "").isEmpty
        if let host, hostNamed { query += "&host=\(escapeQuery(host))" }
        if let sessionID, !sessionID.isEmpty { query += "&sessionId=\(escapeQuery(sessionID))" }
        // The words came from this machine: no other machine's file of that name may stand in.
        if sourceOnly { query += "&sourceOnly=1" }
        if anywhere && !hostNamed && !sourceOnly {
            query += "&anywhere=1"
            if let taskID, !taskID.isEmpty { query += "&taskId=\(escapeQuery(taskID))" }
        }
        // This build shows or downloads any file, so a PDF comes back under its own name.
        query += "&opensAnyFile=1"
        return try await get("/files/locate?\(query)")
    }

    /// Where a path a transcript MENTIONED really lives.
    ///
    /// `rel` may be decorated exactly as written (`src/a.ts:42`,
    /// `a.ts#L10-L20`) — the server owns that parse and hands the position back
    /// as `line`/`column`/`endLine`. It runs host-local (transcript → walk-up →
    /// git index), so it can find a file that moved or a path written from a
    /// different working directory; an unresolvable reference comes back as
    /// `resolved: false` with a cwd-joined fallback rather than an error.
    func resolvePath(rel: String, cwd: String, host: String? = nil,
                     sessionID: String? = nil) async throws -> PathResolution {
        var query = "rel=\(escapeQuery(rel))&cwd=\(escapeQuery(cwd))"
        if let host, !host.isEmpty { query += "&host=\(escapeQuery(host))" }
        if let sessionID, !sessionID.isEmpty { query += "&sessionId=\(escapeQuery(sessionID))" }
        return try await get("/files/resolve-path?\(query)")
    }

    // MARK: - Plumbing

    private func escapeQuery(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-._~/"))) ?? value
    }

    /// DELETE-style call where success is 2xx with an empty body (204).
    /// (Twin of Wave 1's private sendExpectingNoContent — extensions can't
    /// share private members across files.)
    private func sendNoContent(_ method: String, _ path: String) async throws {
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
        struct Empty: Decodable {}
        _ = try Self.decode(Empty.self, data: data, response: response)
    }
}

// MARK: - Slash commands (the `/` list of a reply box or a composer)

extension WalnutAPI {
    /// `GET /api/v1/slash-commands?cwd=&host=`: the commands a session in `cwd` on `host` can
    /// run (skills, command templates, built-ins). The phone's list for a session: /api/v1 has
    /// no per-session twin of the web's `/api/sessions/:id/slash-commands` (the CLI's own list).
    /// A remote host is asked over its daemon, so this waits longer than a plain read.
    func slashCommands(cwd: String?, host: String?) async throws -> SlashCommandList {
        try await send("GET", Self.slashCommandsPath(cwd: cwd, host: host), body: nil as [String: String]?, timeout: 25, retrySafe: true)
    }

    /// "", "local" and "__local__" all name the primary, which the route takes as no host.
    static func slashCommandsPath(cwd: String?, host: String?) -> String {
        var items = [URLQueryItem]()
        if let cwd = cwd?.trimmingCharacters(in: .whitespacesAndNewlines), !cwd.isEmpty { items.append(.init(name: "cwd", value: cwd)) }
        let h = host?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !h.isEmpty, h != "local", h != "__local__" { items.append(.init(name: "host", value: h)) }
        return items.isEmpty ? "/slash-commands" : "/slash-commands?" + queryString(items)
    }
}
