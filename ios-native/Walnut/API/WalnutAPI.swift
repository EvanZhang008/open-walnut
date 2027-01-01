import Foundation

/// REST client for the frozen /api/v1 contract (docs/reference/api-v1.md).
/// Every request carries `Authorization: Bearer <token>`.
struct WalnutAPI {
    /// Posted when any request gets a 401 — the app returns to setup.
    static let unauthorizedNotification = Notification.Name("WalnutAPI.unauthorized")

    private let session: URLSession

    /// The one session every client of the server shares, so a page that opens reads over the
    /// connection the app already holds instead of dialing a new one. A URLSession keeps its own
    /// connections: each `WalnutAPI()` used to build one, so every new page or call paid a whole
    /// TCP and TLS setup first (2026-12-19, build 303 on the owner's phone: a session's first
    /// transcript read waited 0.55 s for it while an older client's reads answered in 40 ms).
    /// Guard: tests/ios/url-session-reuse-guard.test.ts and WalnutAPISessionReuseTests.
    static let sharedSession = URLSession(configuration: DemoMode.configured(makeConfiguration().keepingNoHTTPCache()))

    /// Over HTTP/1.1 (a direct address of the Mac) each request holds a connection of its own, and
    /// sends, uploads, launches and voice wait up to 180 s: room for several of them beside the
    /// reads a page opens with (each client used to have its own few).
    static let maxConnectionsPerHost = 24

    private static func makeConfiguration(protocolClasses: [AnyClass] = []) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.waitsForConnectivity = false
        config.httpMaximumConnectionsPerHost = maxConnectionsPerHost
        if !protocolClasses.isEmpty { config.protocolClasses = protocolClasses + (config.protocolClasses ?? []) }
        return config
    }

    init(protocolClasses: [AnyClass] = []) {
        // A test's own protocol classes need a session of their own; every other client shares.
        session = protocolClasses.isEmpty
            ? Self.sharedSession
            : URLSession(configuration: DemoMode.configured(Self.makeConfiguration(protocolClasses: protocolClasses).keepingNoHTTPCache()))
    }

    /// The session this client sends on (tests: every default client shares one).
    var urlSession: URLSession { session }

    // MARK: - Endpoints

    func status() async throws -> ServerStatus {
        try await get("/status")
    }

    /// Setup-flow probe against an explicit URL + token, before anything is saved.
    func testStatus(serverURL: String, token: String?) async throws -> ServerStatus {
        guard let base = URL(string: AppConfig.normalize(serverURL)) else { throw APIError.notConfigured }
        var request = URLRequest(url: base.appendingPathComponent("api/v1/status"))
        request.authorizeForWalnut(token: token)
        let (data, response) = try await perform(request)
        return try Self.decode(ServerStatus.self, data: data, response: response)
    }

    /// Report this device's model/OS/app version so the console can label it.
    /// Fire-and-forget at the call site — the server identifies the device from
    /// the Bearer token, so no identifiers are sent in the body beyond identity.
    func reportDeviceInfo(model: String, os: String, deviceName: String, appVersion: String) async throws {
        struct Report: Encodable {
            let model: String
            let os: String
            let deviceName: String
            let appVersion: String
        }
        struct Ack: Decodable { let ok: Bool }
        let _: Ack = try await send(
            "POST", "/devices/self",
            body: Report(model: model, os: os, deviceName: deviceName, appVersion: appVersion)
        )
    }

    /// Console agents available for chat (additive endpoint).
    func agents() async throws -> [AgentSummary] {
        try await get("/agents")
    }

    func conversations(agentID: String = "general", limit: Int = 50) async throws -> [ConversationSummary] {
        try await get("/conversations?limit=\(limit)&agentId=\(escape(agentID))")
    }

    func createConversation(agentID: String = "general", title: String? = nil) async throws -> String {
        struct Created: Codable { let id: String }
        var body: [String: String] = ["agentId": agentID]
        if let title { body["title"] = title }
        let created: Created = try await send("POST", "/conversations", body: body)
        return created.id
    }

    func messages(conversationID: String, agentID: String = "general", limit: Int = 50, before: String? = nil) async throws -> [ChatMessage] {
        var path = "/conversations/\(escape(conversationID))/messages?limit=\(limit)&agentId=\(escape(agentID))"
        if let before {
            path += "&before=\(escape(before))"
        }
        return try await get(path)
    }

    /// POST a message; returns the 202's turnId. `images` is an
    /// additive field (≤5 base64 JPEG/PNG) — omitted when empty so older servers
    /// and image-free sends behave exactly as before. `messageId` (additive) is the
    /// message's own id, the same on every attempt: a server that took it already
    /// answers with that turn and `duplicate: true` (api-v1.md).
    /// Throws APIError.server(code: "turn_active") when a turn is already running.
    func sendMessage(
        conversationID: String, agentID: String = "general", text: String, images: [ImagePayload] = [],
        messageId: String? = nil
    ) async throws -> ChatSendReceipt {
        struct Body: Encodable {
            let text: String; let agentId: String; let images: [ImagePayload]?; let messageId: String?
        }
        struct Accepted: Codable { let turnId: String; let duplicate: Bool? }
        let accepted: Accepted = try await send(
            "POST", "/conversations/\(escape(conversationID))/messages",
            body: Body(text: text, agentId: agentID, images: images.isEmpty ? nil : images, messageId: messageId),
            timeout: images.isEmpty ? nil : 180
        )
        return ChatSendReceipt(turnId: accepted.turnId, duplicate: accepted.duplicate == true)
    }

    /// POST a message for the conversation's running turn (`join: true`, additive;
    /// ChatLaneJoin.swift). Throws APIError.server(code: "turn_active") when that turn
    /// cannot take it now, and an older server answers the same while a turn runs.
    func joinMessage(
        conversationID: String, agentID: String, text: String, messageId: String
    ) async throws -> ChatJoinReceipt {
        struct Body: Encodable { let text: String; let agentId: String; let messageId: String; let join: Bool }
        struct Accepted: Codable { let turnId: String; let joined: Bool?; let sessionId: String?; let duplicate: Bool? }
        let accepted: Accepted = try await send(
            "POST", "/conversations/\(escape(conversationID))/messages",
            body: Body(text: text, agentId: agentID, messageId: messageId, join: true)
        )
        return ChatJoinReceipt(
            turnId: accepted.turnId, joined: accepted.joined == true, sessionId: accepted.sessionId,
            duplicate: accepted.duplicate == true
        )
    }

    /// Read-only task projection. Fetches ALL tasks (no status query) so the
    /// smart-list filters can slice client-side. Throws APIError.server with
    /// code "unavailable" (503) when the companion hasn't synced yet.
    func tasks() async throws -> TasksResponse {
        try await get("/tasks")
    }

    /// Read-only session projection — same semantics as tasks() (503 =
    /// projection not synced yet on a fresh companion).
    func sessions() async throws -> SessionsResponse {
        try await get("/sessions")
    }

    /// Create a task (additive endpoint). Same semantics as the web quick-add:
    /// nil/empty project = the server default (Inbox); a new project name is
    /// auto-created. Throws APIError.server code "not_supported_cloud" (503)
    /// on a REPLICA — task writes run on the primary box only.
    ///
    /// `startDate`/`endDate` (additive, 2026-08) create the task already placed
    /// on the calendar — this is what a "create on this day / in this time
    /// range" gesture sends. Both are ISO-8601 (`YYYY-MM-DD` or a full
    /// datetime); an `endDate` needs a `startDate` (the server 400s an orphan
    /// end, and an end earlier than its start).
    ///
    /// `pin` (additive, 2026-08-27) files the task on the pinned board in ONE
    /// write — no create-then-pin pair whose second half can fail silently.
    /// `TaskPinChoice` owns the wire rules (a tier implies pinned so `pinned`
    /// is omitted beside it; `satellite` comes BACK without a `focus_tier`
    /// because that absence is how Satellite is stored; an unknown tier is a
    /// 400, never a quiet downgrade). `.unspecified` sends neither key, which
    /// is byte-for-byte the old behavior.
    func createTask(
        title: String, project: String? = nil, priority: String? = nil,
        dueDate: String? = nil, startDate: String? = nil, endDate: String? = nil,
        description: String? = nil, pin: TaskPinChoice = .unspecified, local: Bool? = nil
    ) async throws -> WalnutTask {
        struct Body: Encodable {
            let title: String
            let project: String?
            let priority: String?
            let due_date: String?
            let start_date: String?
            let end_date: String?
            let description: String?
            let pinned: Bool?
            let focus_tier: String?
            /// true: created local in a project that syncs (the Local choice). Only `true` is sent;
            /// absent keeps the server's own rule (checked, then sent to the project's service).
            let local: Bool?
        }
        let created: TaskCreated = try await send(
            "POST", "/tasks",
            body: Body(
                title: title,
                project: (project?.isEmpty ?? true) ? nil : project,
                priority: priority,
                due_date: dueDate,
                start_date: startDate,
                end_date: endDate,
                description: (description?.isEmpty ?? true) ? nil : description,
                pinned: pin.wirePinned,
                focus_tier: pin.wireFocusTier,
                local: local == true ? true : nil
            )
        )
        return created.task
    }

    /// PATCH /api/v1/tasks/:id — update task fields (additive endpoint, works
    /// on BOTH server modes: a REPLICA applies locally and outbox-syncs back).
    /// Only non-nil fields ride the wire; `dueDate` "" = explicit clear.
    /// Answers the updated task in the same slim shape GET /tasks serves.
    ///
    /// `startDate`/`endDate` (additive, 2026-08) move or resize the task's
    /// calendar block. "" clears either one; clearing `startDate` also clears
    /// the end server-side (an end with no start is not a state the model
    /// keeps). The pair is validated against the STORED row, so sending just
    /// one half is fine, but an end before the task's start is a 400.
    func updateTask(
        id: String, status: String? = nil, priority: String? = nil,
        dueDate: String? = nil, startDate: String? = nil, endDate: String? = nil,
        project: String? = nil, title: String? = nil,
        description: String? = nil, unread: Bool? = nil,
        watchedAt: String? = nil, backgroundAt: String? = nil
    ) async throws -> WalnutTask {
        struct Body: Encodable {
            let status: String?
            let priority: String?
            let due_date: String?
            let start_date: String?
            let end_date: String?
            let project: String?
            let title: String?
            let description: String?
            let unread: Bool?
            /// Watch (additive, 2026-10): an ISO time starts watching, "" stops.
            let watched_at: String?
            /// Background (additive, 2026-11-11): an ISO time moves it there, "" takes it out.
            /// An older server ignores it (the row comes back without `background_at`).
            let background_at: String?
        }
        let updated: TaskCreated = try await send(
            "PATCH", "/tasks/\(escape(id))",
            body: Body(
                status: status, priority: priority, due_date: dueDate,
                start_date: startDate, end_date: endDate,
                project: project, title: title, description: description,
                unread: unread, watched_at: watchedAt, background_at: backgroundAt
            )
        )
        return updated.task
    }

    /// Turn a task's Threads on or off (additive, 2026-11-18): PATCH `/tasks/:id` with `threads_on`.
    /// Answers the updated row. An older server answers 400 (the field is unknown there).
    func setTaskThreads(id: String, on: Bool) async throws -> WalnutTask {
        struct Body: Encodable { let threads_on: Bool }
        let updated: TaskCreated = try await send("PATCH", "/tasks/\(escape(id))", body: Body(threads_on: on))
        return updated.task
    }

    /// Set a task's Threads mode (additive, 2026-12-01, experiment threads_modes): Off and On
    /// clear Threads only (`threads_only: null`), Only keeps Threads on. Answers the updated row.
    /// An older server ignores `threads_only` (the row then reads On); the row is offered only
    /// under the experiment, which such a server does not have.
    func setTaskThreadsMode(id: String, mode: ThreadsMode) async throws -> WalnutTask {
        let updated: TaskCreated = try await send("PATCH", "/tasks/\(escape(id))", body: ThreadsModeBody(mode: mode))
        return updated.task
    }

    // MARK: - Session control (model / effort / fork — additive, 2026-08)

    /// Picker data for the model sheet: selectable models + current model/effort.
    func sessionModelOptions(id: String) async throws -> SessionModelOptions {
        try await get("/sessions/\(escape(id))/model-options")
    }

    /// Switch the session's model. `appliedLive` false = persisted only (the
    /// next --resume spawn picks it up). Long timeout: a live CLI apply waits
    /// out a control_request round trip (~15s server-side), and the cloud
    /// relay adds a bridge hop on top.
    func setSessionModel(id: String, model: String) async throws -> SessionModelChange {
        try await send("POST", "/sessions/\(escape(id))/model", body: ["model": model], timeout: 45)
    }

    /// Switch the session's reasoning effort. Unsupported level → 409 conflict.
    func setSessionEffort(id: String, effort: String) async throws -> SessionEffortChange {
        try await send("POST", "/sessions/\(escape(id))/effort", body: ["effort": effort], timeout: 45)
    }

    /// Fork the session into a sibling child task (+ optional first message).
    /// 201 = accepted, not spawned — the returned sessionId already resolves
    /// on the transcript/stream endpoints, same contract as POST /sessions.
    func forkSession(id: String, message: String?) async throws -> SessionForked {
        struct Body: Encodable {
            let create_child_task: Bool
            let message: String?
        }
        return try await send(
            "POST", "/sessions/\(escape(id))/fork",
            body: Body(
                create_child_task: true,
                message: (message?.isEmpty ?? true) ? nil : message
            ),
            timeout: 45
        )
    }

    /// Hosts + frequent working dirs for the New Session sheet. Throws
    /// APIError.server with code "not_supported_cloud" (503) on a REPLICA —
    /// creation is a primary-box capability.
    func sessionLaunchOptions() async throws -> SessionLaunchOptions {
        try await get("/sessions/launch-options")
    }

    /// Create a Claude Code session on the chosen host + path. `host` "" or
    /// nil = the primary box (Mac). `taskId` links the session to an existing
    /// task instead of creating a new one. Empty `message` = spawn idle.
    /// `mode` = permission mode (bypass/accept/default/plan); nil = the
    /// project's mode, else the engine's own (`DraftPermission`). `model` = a catalog id or a
    /// legacy alias; nil (or "default") = the server's own default, so an old
    /// client's behavior is unchanged. `project` files the task the launch creates
    /// (ignored when `taskId` links an existing one); nil = Inbox, the server default.
    func createSession(
        cwd: String, host: String? = nil, message: String = "",
        taskId: String? = nil, mode: String? = nil, model: String? = nil,
        project: String? = nil, syncToProject: Bool = false, namesClaude: Bool = false
    ) async throws -> SessionCreated {
        try await sendStart(
            "/sessions",
            body: Self.createSessionBody(
                cwd: cwd, host: host, message: message,
                taskId: taskId, mode: mode, model: model, project: project,
                syncToProject: syncToProject, namesClaude: namesClaude
            )
        )
    }

    /// `createSession` for a page that can open a launch answered WITHOUT a session id: an engine
    /// whose provider issues its own ids (Codex, any ACP engine), which a project's default engine
    /// may be. The answer then names only the task; the page waits for its session
    /// (`DraftLaunchDefaults.awaitSession`). An older server always answers with an id.
    func launchSession(
        cwd: String, host: String? = nil, message: String = "",
        taskId: String? = nil, mode: String? = nil, model: String? = nil, effort: String? = nil,
        project: String? = nil, syncToProject: Bool = false, namesClaude: Bool = false
    ) async throws -> SessionLaunched {
        var body = Self.createSessionBody(
            cwd: cwd, host: host, message: message,
            taskId: taskId, mode: mode, model: model, effort: effort, project: project,
            syncToProject: syncToProject, namesClaude: namesClaude
        )
        body.sessionIdOptional = true
        return try await sendStart("/sessions", body: body)
    }

    /// The exact wire body `POST /api/v1/sessions` receives. Split out as a pure
    /// function so the omission rules are testable without a network: each `nil`
    /// here means "let the server apply its own default", which is what keeps an
    /// old server's behavior identical to before these fields existed.
    struct CreateSessionBody: Encodable, Equatable {
        var cwd: String
        var host: String?
        let message: String
        let taskId: String?
        let mode: String?
        let model: String?
        var project: String? = nil
        /// "project": the launch's new task goes to its project's outside service (once Walnut
        /// checked it is not private). Absent keeps it local, the server's rule for a launch.
        var sync: String? = nil
        /// "claude": the draft's model (or its "Default") is its own pick over the project's
        /// default engine and model. Absent lets the project's defaults apply.
        var engine: String? = nil
        /// Reasoning effort picked on the draft (low ... max), passed to Claude Code as --effort.
        /// Absent: Claude Code's own setting decides (and an older server ignores the field).
        var effort: String? = nil
        /// true: this client opens a launch answered without a session id (`launchSession`).
        var sessionIdOptional: Bool? = nil
        /// true: a start from `project`'s code source (`startFrom`); absent on every other launch.
        var fromProject: Bool? = nil
        /// The source's inputs as the sheet ticked them; absent = the source's own.
        var workspaceInputs: [String: JSONValue]? = nil
    }

    static func createSessionBody(
        cwd: String, host: String?, message: String,
        taskId: String?, mode: String?, model: String?, effort: String? = nil, project: String? = nil,
        syncToProject: Bool = false, namesClaude: Bool = false
    ) -> CreateSessionBody {
        let filed = taskId != nil || (project?.trimmingCharacters(in: .whitespaces).isEmpty ?? true)
            ? nil : project
        return CreateSessionBody(
            cwd: cwd,
            // "" = the primary box on the wire, but the server reads ABSENT the
            // same way, and omitting keeps one spelling of "the Mac".
            host: (host?.isEmpty ?? true) ? nil : host,
            message: message,
            taskId: taskId,
            mode: mode,
            // "default" is the catalog's own no-op row; the server already treats
            // it as absent, so don't spend a wire field on it.
            model: (model?.isEmpty ?? true) || model == "default" ? nil : model,
            // "" is the Inbox, which absent already means; a task-linked launch keeps
            // its task's project, so the field would only be noise there.
            project: filed,
            // Only for a task the launch creates in a project: an existing task's source is decided.
            sync: syncToProject && filed != nil ? "project" : nil,
            engine: namesClaude ? "claude" : nil,
            effort: (effort?.isEmpty ?? true) ? nil : effort
        )
    }

    /// Transcript tail for one session (404 = no tail exported yet).
    /// `fresh: true` asks the primary to read the session's history right now
    /// (live view polling) instead of the 60s-throttled sweep file.
    /// `rich: true` asks for the tool-input / reasoning fields — see the path
    /// builder for when that is worth asking.
    func sessionTranscript(id: String, fresh: Bool = false,
                           rich: Bool = false) async throws -> SessionTranscript {
        try await get(Self.sessionTranscriptPath(id: escape(id), fresh: fresh, rich: rich))
    }

    /// `rich=1` is what makes a session row able to expand like a chat row:
    /// without it the route answers from the SLIM projection, which carries no
    /// `inputPreview` and no `thinkingText`, so a coding session's timeline could
    /// never show a tool's Input or open a reasoning row. Both fields stay
    /// optional in the decoder, so a server that predates the parameter — and a
    /// replica, which accepts it and ignores it — simply yields today's rows.
    ///
    /// TWO RULES THE SERVER CANNOT ENFORCE FOR US, both encoded here:
    ///  - it only pays off WITH `fresh=1`. The sweep writes the transcript file
    ///    in the slim shape, so a cache-first read cannot carry the fields no
    ///    matter what is asked, and the server deliberately does not force a live
    ///    build just because `rich` appeared (that would defeat the fast disk read
    ///    the two-phase open depends on). So `rich` alone is dropped rather than
    ///    sent as a pointless parameter.
    ///  - the caller decides, because poll and non-poll are the SAME URL. The
    ///    fields cost ~4 KB gzipped per read: nothing at two reads on open plus
    ///    one per turn end (~88 KB across a 20-turn session), but ~48 KB/min from
    ///    the 5s degraded poll. Hence `rich` is required at every call site
    ///    (`SessionConversationStore.loadTranscript`) rather than defaulted.
    ///
    /// A separate static so a test can pin the query without a network stack.
    static func sessionTranscriptPath(id: String, fresh: Bool, rich: Bool) -> String {
        guard fresh else { return "/sessions/\(id)/transcript" }
        return "/sessions/\(id)/transcript?fresh=1" + (rich ? "&rich=1" : "")
    }

    /// One page of a session transcript, always a live rich read. `before` (the
    /// timestamp of the oldest row the page holds) asks for the rows strictly
    /// older than it; nil asks for the newest page. `visible` makes the server
    /// reach back until the page holds that many rows a reader sees as text: a
    /// ~100-entry tail of a busy turn is almost all tool calls, which the
    /// timeline folds into one line, so without it a page can be a single row.
    /// `since` (the newest row the caller holds) makes the answer reach back to
    /// it, so a refetch stitched onto held rows overlaps them. `visible: 0` and
    /// nil cursors send nothing, which is the plain rich tail.
    func sessionTranscriptPage(id: String, before: String?, since: String?,
                               visible: Int) async throws -> SessionTranscript {
        try await get(Self.sessionTranscriptPagePath(id: escape(id), before: before,
                                                     since: since, visible: visible))
    }

    /// A separate static so a test can pin the query. Timestamps are escaped
    /// strictly: a `+hh:mm` offset sent raw would read as a space.
    static func sessionTranscriptPagePath(id: String, before: String?, since: String?,
                                          visible: Int) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        func time(_ value: String) -> String {
            value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
        }
        var path = "/sessions/\(id)/transcript?fresh=1&rich=1"
        if visible > 0 { path += "&visible=\(visible)" }
        if let before { path += "&before=" + time(before) }
        if let since { path += "&since=" + time(since) }
        return path
    }

    /// Send text INTO a live session; returns the queued messageId (202).
    /// Distinct error codes callers act on: 404 not_found, 503 bridge_offline
    /// (no live bridge to the session's host), 409 session_dead (CLI gone),
    /// 400 images_not_supported_cloud (attached images can't reach a CLI that
    /// runs on another machine — only the Mac-online path accepts them).
    /// `images` is additive (≤5 base64 JPEG/PNG), omitted when empty.
    ///
    /// `messageId` is the client-supplied idempotency key (additive, shape
    /// `qm-…`). The server's durable queue dedupes on it, so a RETRY of the
    /// same user message MUST pass the id its first attempt used — otherwise
    /// the retry is a new message and a lost ack becomes a doubled turn. See
    /// SendRetryPolicy. Omitted → the server mints one (fine for a first-and-
    /// only attempt, useless for retries).
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload] = [], messageId: String? = nil
    ) async throws -> SessionSendReceipt {
        try await sendSessionMessage(id: id, text: text, images: images, messageId: messageId, hold: nil)
    }

    /// The same send from the box of one thing a close left for the user: `hold` is its id (`WalnutActionItem.hold`), which the
    /// server ends by these words. It goes as `threadAsk` with no thread, as from the web; an older server reads neither.
    func sendSessionMessage(
        id: String, text: String, images: [ImagePayload], messageId: String?, hold: String?
    ) async throws -> SessionSendReceipt {
        struct Body: Encodable { let text: String; let images: [ImagePayload]?; let messageId: String?; let threadAsk: String?; let dictationIds: [String]? }
        struct Accepted: Codable { let messageId: String; let queued: Bool? }
        let accepted: Accepted = try await send(
            "POST", "/sessions/\(escape(id))/messages",
            body: Body(
                text: text,
                images: images.isEmpty ? nil : images,
                messageId: messageId.flatMap { SendRetryPolicy.isValidMessageId($0) ? $0 : nil },
                threadAsk: hold,
                dictationIds: DictatedTakes.ids(for: messageId)
            ),
            timeout: images.isEmpty ? nil : 180,
            // A send carrying a client-minted `qm-*` id IS idempotent: the
            // server's durable queue dedupes on it, and the bridge relay keeps a
            // post-delivery ledger. So a -1001/-1005 (which can fire after the
            // body was delivered) is safe to retry once here — and it must be:
            // on 2026-08-20 two 30s POST timeouts during a bridge outage went
            // straight to the red "Not sent" bubble with no attempt at all,
            // because the 503 backoff ladder can only react to a 503 RESPONSE
            // and no response ever arrived. Without an id, minting one per
            // attempt would double-deliver, so the flag follows the id.
            retrySafe: messageId.map(SendRetryPolicy.isValidMessageId) ?? false
        )
        return sessionSendReceipt(session: id, text: text, pictures: !images.isEmpty, messageId: accepted.messageId, queued: accepted.queued)
    }

    /// Voice input: upload recorded audio, get the recognized text back.
    /// The server picks the engine (local whisper on the primary box, bridge
    /// relay to it from the cloud, or OpenAI fallback). Long timeout — a cold
    /// whisper model load plus a 60s clip can take a while.
    func transcribe(audio: Data, format: String, language: String? = nil) async throws -> String {
        struct Result: Codable { let text: String }
        // Base64 of up to 90s of audio off the MainActor (same rule as image
        // payloads): the caller is a @MainActor recorder, so encoding inline
        // blocked the UI for the whole encode of a multi-MB buffer.
        let encoded = await Task.detached(priority: .userInitiated) {
            audio.base64EncodedString()
        }.value
        var body: [String: String] = ["audio": encoded, "format": format]
        if let language { body["language"] = language }
        let result: Result = try await sendAbsolute(
            "POST", "/api/v1/stt/transcribe", body: body, timeout: 120
        )
        return result.text
    }

    /// Authenticated SSE URL for the live task+session events feed (nil if unpaired).
    static func eventsFeedURL() -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        return URL(string: "\(base.absoluteString)/api/v1/events")
    }

    /// Authenticated SSE URL for a session's live turn stream (nil if unpaired).
    static func sessionStreamURL(id: String) -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return URL(string: "\(base.absoluteString)/api/v1/sessions/\(escaped)/stream")
    }

    func notesTree() async throws -> [NoteTreeNode] {
        struct Tree: Codable { let tree: [NoteTreeNode] }
        let wrapper: Tree = try await get("/notes")
        return wrapper.tree
    }

    func noteContent(path: String) async throws -> NoteContent {
        try await get("/notes/content/\(escapePath(path))")
    }

    func saveNote(path: String, content: String, expectedHash: String?) async throws -> NoteWriteResult {
        var body: [String: String] = ["content": content]
        if let expectedHash { body["expectedHash"] = expectedHash }
        return try await send("PUT", "/notes/content/\(escapePath(path))", body: body)
    }

    func createNote(path: String, content: String? = nil) async throws -> NoteWriteResult {
        var body: [String: String] = ["path": path]
        if let content { body["content"] = content }
        return try await send("POST", "/notes", body: body)
    }

    func deleteNote(path: String) async throws {
        struct OK: Codable { let ok: Bool }
        let _: OK = try await send("DELETE", "/notes/\(escapePath(path))", body: nil as [String: String]?)
    }

    // MARK: - Notes search + favorites (formalized /api/v1 paths, Wave 1)
    // These previously called out-of-contract internal routes (/api/notes-v2/*,
    // /api/favorites); Wave 1 formalized them under /api/v1 with the frozen
    // error envelope, so they now ride the standard send()/decode() funnel.

    /// Hybrid string+semantic search. The semantic leg can stall on a cold
    /// server, so callers pass a short timeout and fall back to string mode.
    /// On a REPLICA the semantic leg self-disables (degraded flag set).
    func searchNotes(query: String, limit: Int = 30, mode: String = "hybrid", timeout: TimeInterval? = nil) async throws -> NoteSearchResponse {
        let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? query
        return try await send(
            "GET", "/notes/search?q=\(q)&limit=\(limit)&mode=\(mode)",
            body: nil as [String: String]?, timeout: timeout
        )
    }

    func favoriteNotes() async throws -> [String] {
        let response: FavoritesResponse = try await get("/favorites")
        return response.notes
    }

    /// Returns the updated pinned list.
    func addFavoriteNote(path: String) async throws -> [String] {
        let response: FavoritesResponse = try await send("POST", "/favorites/notes", body: ["path": path])
        return response.notes
    }

    /// Returns the updated pinned list.
    func removeFavoriteNote(path: String) async throws -> [String] {
        let response: FavoritesResponse = try await send("DELETE", "/favorites/notes", body: ["path": path])
        return response.notes
    }

    /// Uploads pasted/picked image bytes into the vault's `_attachment/`
    /// folder. The v1 route answers the frozen error envelope, so this rides
    /// the shared funnel; base64+JSON encoding stays off the MainActor.
    func uploadAttachment(notePath: String, data: Data, mediaType: String) async throws -> AttachmentUploadResult {
        let body = await Task.detached(priority: .userInitiated) {
            AttachmentUploadBody(
                notePath: notePath, data: data.base64EncodedString(), mediaType: mediaType
            )
        }.value
        return try await send("POST", "/notes/attachment", body: body, timeout: 120)
    }

    /// Authenticated URL for a note attachment. `raw` is the inner text of an
    /// Obsidian `![[...]]` embed or a relative markdown image path — the server
    /// resolves either. Callers must attach the Bearer header themselves.
    ///
    /// `notePath` (the note doing the embedding) is sent so the server can break
    /// duplicate-filename ties by proximity: a real vault has the same image
    /// name (`Untitled 5.png`, `image.jpg`) in many `_attachment/` folders, and
    /// without this the embed can resolve to a picture from an unrelated note.
    static func attachmentURL(rawPath: String, notePath: String? = nil) -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.path = "/api/v1/notes/attachment"
        var items = [URLQueryItem(name: "path", value: rawPath)]
        if let notePath, !notePath.isEmpty {
            items.append(URLQueryItem(name: "note", value: notePath))
        }
        components?.queryItems = items
        return components?.url
    }

    /// Authenticated URL for a file's RAW bytes with a real Content-Type
    /// (GET /api/v1/file-content?raw=1) — what the HTML preview WKWebView
    /// loads, mirroring the web console's preview iframe. `host` "" / nil =
    /// the primary box. Callers must attach the Bearer header themselves.
    static func rawFileContentURL(path: String, host: String? = nil) -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        return rawFileContentURL(base: base, path: path, host: host)
    }

    static func rawFileContentURL(base: URL, path: String, host: String?) -> URL? {
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.path = "/api/v1/file-content"
        var items = [URLQueryItem(name: "path", value: path), URLQueryItem(name: "raw", value: "1")]
        if let host, !host.isEmpty {
            items.append(URLQueryItem(name: "host", value: host))
        }
        components?.queryItems = items
        return components?.url
    }

    /// The same raw bytes at a PATH-shaped URL,
    /// `/api/v1/file-raw/<host or local>/<path segments>`: what the HTML preview
    /// loads, so a relative `src="02-detail.html"` inside the page resolves to
    /// the sibling file instead of to `/api/v1/02-detail.html` (2026-10-31: every
    /// frame of a previewed page answered 401 and the preview said "Not paired").
    /// Only an absolute or `~` path has this shape; anything else is nil, and the
    /// caller falls back to `rawFileContentURL`. The web view sends no header on
    /// its own requests, so its frames sign in with the `walnut_device` cookie.
    static func rawFilePathURL(path: String, host: String? = nil) -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        return rawFilePathURL(base: base, path: path, host: host)
    }

    static func rawFilePathURL(base: URL, path: String, host: String?) -> URL? {
        var segments: [String]
        if path == "~" {
            segments = ["~"]
        } else if path.hasPrefix("~/") {
            segments = ["~"] + path.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        } else if path.hasPrefix("/") {
            segments = path.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        } else {
            return nil
        }
        // `..` and empty segments would be normalised away by the URL itself.
        guard !segments.contains(where: { $0 == ".." || $0 == "." }) else { return nil }
        let hostSegment = (host?.isEmpty == false && host != "__local__") ? host! : "local"
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/;?#")
        let encoded = ([hostSegment] + segments).map { $0.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0 }
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.queryItems = nil
        components?.percentEncodedPath = "/api/v1/file-raw/" + encoded.joined(separator: "/")
        return components?.url
    }

    /// Authenticated URL for an absolute-path image (chat/session pictures,
    /// screenshots the agent saved). GET /api/v1/media serves it from local
    /// disk, the session's exec host (daemon), or over the cloud bridge.
    /// Callers must attach the Bearer header themselves.
    static func mediaURL(absolutePath: String, sessionID: String? = nil) -> URL? {
        guard let base = AppConfig.serverURL else { return nil }
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.path = "/api/v1/media"
        var items = [URLQueryItem(name: "path", value: absolutePath)]
        if let sessionID, !sessionID.isEmpty {
            items.append(URLQueryItem(name: "session", value: sessionID))
        }
        components?.queryItems = items
        return components?.url
    }

    // MARK: - Plumbing
    // Internal (not private): the Wave-1 endpoint extension (WalnutAPIWave1.swift)
    // rides the same request/decode funnel.

    func get<T: Decodable>(_ path: String) async throws -> T {
        try await send("GET", path, body: nil as [String: String]?)
    }

    func send<T: Decodable, B: Encodable>(
        _ method: String, _ path: String, body: B?, timeout: TimeInterval? = nil,
        retrySafe: Bool = false, opId: String? = nil
    ) async throws -> T {
        try await sendAbsolute(method, "/api/v1" + path, body: body, timeout: timeout, retrySafe: retrySafe, opId: opId)
    }

    func sendAbsolute<T: Decodable, B: Encodable>(
        _ method: String, _ path: String, body: B?, timeout: TimeInterval? = nil,
        retrySafe: Bool = false, opId: String? = nil
    ) async throws -> T {
        guard let base = AppConfig.serverURL, let token = AppConfig.token else {
            throw APIError.notConfigured
        }
        guard let url = URL(string: base.absoluteString + path) else {
            throw APIError.notConfigured
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let timeout { request.timeoutInterval = timeout }
        request.authorizeForWalnut(token: token)
        // A kept write names itself, so the server does it once however often it is sent (`KeptWrites`).
        // It goes to the server and pairing he made it on, with this very key, or nowhere.
        if let kept = KeptWrites.trying {
            guard kept.pairing == .of(token) else { throw CancellationError() }
            if method != "GET", let opId = kept.opId { request.setValue(opId, forHTTPHeaderField: "x-walnut-op-id") }
        }
        // A start names its press the same way (`StartPresses`).
        if let opId { request.setValue(opId, forHTTPHeaderField: "x-walnut-op-id") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await perform(request, retrySafe: retrySafe)
        return try Self.decode(T.self, data: data, response: response)
    }

    /// Single transport funnel with a one-shot transient retry.
    ///
    /// -1200 (TLS handshake failed) means the request never reached the
    /// server, so ANY method is safe to retry. -1001 (timeout) and -1005
    /// (connection lost) can fire AFTER the body was delivered, so only
    /// idempotent GETs — or endpoints explicitly marked `retrySafe` (no
    /// server-side state, or content-hash dedup) — retry those.
    /// Field evidence 2026-08-09: two isolated -1200s on POSTs right after
    /// background→foreground cycles; manual resend succeeded within seconds.
    func perform(_ request: URLRequest, retrySafe: Bool = false) async throws -> (Data, URLResponse) {
        do {
            return try await performOnce(request)
        } catch let APIError.network(underlying) {
            let nsError = underlying as NSError
            guard nsError.domain == NSURLErrorDomain,
                  Self.shouldRetryTransient(
                    errorCode: nsError.code,
                    method: request.httpMethod ?? "GET",
                    retrySafe: retrySafe
                  )
            else { throw APIError.network(underlying: underlying) }
            AppLog.info("network", "transient retry", [
                "path": Self.sanitizedPath(request.url),
                "method": request.httpMethod ?? "GET",
                "errorCode": String(nsError.code),
            ])
            // Brief pause so a mid-transition network (WiFi↔cellular, socket
            // pool invalidated while backgrounded) has a moment to settle.
            try? await Task.sleep(nanoseconds: 500_000_000)
            return try await performOnce(request)
        }
    }

    /// Which NSURLError codes get the one-shot retry above. Static + pure so
    /// the policy is unit-testable without a network.
    static func shouldRetryTransient(errorCode: Int, method: String, retrySafe: Bool) -> Bool {
        switch errorCode {
        case NSURLErrorSecureConnectionFailed:
            // Handshake failure — the request body was never sent.
            return true
        case NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost:
            return method.uppercased() == "GET" || retrySafe
        default:
            return false
        }
    }

    private func performOnce(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let started = Date()
        do {
            // The probe logs a request that had to set up a connection of its own.
            let result = try await session.data(for: request, delegate: ConnectionMetricsProbe.shared)
            // Single funnel for HTTP outcomes — every endpoint in this client
            // goes through here, so no per-call-site instrumentation is needed.
            // AppLog's own uploader uses AppHTTP.session directly, so this
            // cannot recurse into log traffic about log traffic.
            Self.logOutcome(
                status: (result.1 as? HTTPURLResponse)?.statusCode ?? -1,
                path: Self.sanitizedPath(request.url),
                method: request.httpMethod ?? "GET",
                latencyMs: Int(Date().timeIntervalSince(started) * 1_000)
            )
            return result
        } catch {
            let nsError = error as NSError
            // Classify BEFORE logging: view-lifecycle cancellations are normal
            // behavior — error-logging them pollutes the connectivity dump and
            // (via AppLog's error-debounce) schedules pointless uploads.
            if error is CancellationError
                || (error as? URLError)?.code == .cancelled
                || (nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled) {
                throw APIError.cancelled
            }
            let latency = Int(Date().timeIntervalSince(started) * 1_000)
            AppLog.error("network", "request failed", [
                "path": Self.sanitizedPath(request.url),
                "method": request.httpMethod ?? "GET",
                "errorDomain": nsError.domain,
                "errorCode": String(nsError.code),
                "latencyMs": String(latency),
            ])
            throw APIError.network(underlying: error)
        }
    }

    /// HTTP-level outcome of every request, logged from `decode` (the single
    /// point every response funnels through). Transport failures are covered by
    /// `perform` above; this covers the other half — a 4xx/5xx the app quietly
    /// turned into an error state was previously invisible in a field log, so
    /// "it just showed an error" was unanswerable.
    ///
    /// Success is `debug` (full-dump keeps it: latency-by-endpoint over a day is
    /// how a slow server shows up), failure is `error` so it also triggers the
    /// upload debounce.
    private static func logOutcome(status: Int, path: String, method: String, latencyMs: Int) {
        let meta = [
            "path": path, "method": method,
            "status": String(status), "latencyMs": String(latencyMs),
        ]
        if (200...299).contains(status) {
            AppLog.debug("network", "request ok", meta)
        } else {
            AppLog.error("network", "request rejected", meta)
        }
    }

    /// Keep only a coarse endpoint template; note paths and record ids never
    /// enter client diagnostics uploaded to the server.
    private static func sanitizedPath(_ url: URL?) -> String {
        guard let url else { return "/" }
        let segments = url.path.split(separator: "/")
        return "/" + segments.prefix(2).joined(separator: "/")
    }

    /// THE ONE PLACE a `/api/v1` body becomes a model, which is why both the repair and
    /// the diagnosis live here rather than at a call site: the activity-detail route, the
    /// messages route and the session transcript all arrive through it.
    ///
    /// A LONE SURROGATE ESCAPE IS REPAIRED, NOT FATAL. `JSONDecoder` rejects the whole
    /// document over one, so a single truncated emoji in a 100-row page used to blank an
    /// entire conversation (see `JSONResponseRepair`). And a decode failure that survives
    /// the repair is LOGGED with its coding path: "Unexpected server response" alone
    /// names neither the row nor the field, so a field report could not be diagnosed.
    static func decode<T: Decodable>(_ type: T.Type, data: Data, response: URLResponse) throws -> T {
        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        switch http.statusCode {
        case 200...299:
            let repair = JSONResponseRepair.repairingLoneSurrogates(data)
            if repair.repaired > 0 {
                AppLog.error("network", "repaired lone surrogate escapes in response", [
                    "path": Self.sanitizedPath(response.url),
                    "count": String(repair.repaired),
                ])
            }
            do {
                return try JSONDecoder().decode(type, from: repair.data)
            } catch {
                AppLog.error("network", "response could not be decoded", [
                    "path": Self.sanitizedPath(response.url),
                    "type": String(describing: type),
                    "bytes": String(data.count),
                    "detail": JSONResponseRepair.describe(decodeFailure: error),
                ])
                throw APIError.badResponse
            }
        case 401:
            NotificationCenter.default.post(name: unauthorizedNotification, object: nil)
            throw APIError.unauthorized
        case 429:
            throw APIError.rateLimited
        default:
            if let envelope = try? JSONDecoder().decode(APIErrorEnvelope.self, from: data) {
                throw APIError.server(
                    status: http.statusCode,
                    code: envelope.error.code,
                    message: envelope.error.message,
                    serverHash: envelope.serverHash,
                    serverContent: envelope.serverContent
                )
            }
            // A route answering the flat `{ error: "<message>", code }` (the org routes):
            // its words reach the user rather than a bare status.
            if let flat = try? JSONDecoder().decode(FlatAPIErrorBody.self, from: data) {
                throw APIError.server(
                    status: http.statusCode,
                    code: flat.code ?? "http_error",
                    message: flat.error,
                    serverHash: nil,
                    serverContent: nil
                )
            }
            // Non-JSON error body (proxy 502 page etc.)
            throw APIError.server(
                status: http.statusCode,
                code: "http_error",
                message: "Server returned \(http.statusCode)",
                serverHash: nil,
                serverContent: nil
            )
        }
    }

    func escape(_ component: String) -> String {
        component.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? component
    }

    /// Note paths contain slashes as separators — encode each segment only.
    private func escapePath(_ path: String) -> String {
        path.split(separator: "/", omittingEmptySubsequences: true)
            .map { escape(String($0)) }
            .joined(separator: "/")
    }
}
