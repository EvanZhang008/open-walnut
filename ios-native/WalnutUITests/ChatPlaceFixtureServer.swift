import Foundation
import Network
import XCTest

/// The server `ChatPlaceUITests` pair the app to: a loopback `/api/v1` the test
/// runner hosts itself, so the tests need no Walnut anywhere (CI runs with none) and
/// never touch anyone's data. It holds just what the Chat tab's ways back need: one
/// agent with two conversations, two asks with a session (one still on its placeholder
/// title), and an org whose Main (an org node, `org_role` main) has
/// a session. Field names follow `src/web/routes/api-v1.ts` and the app's decoders;
/// anything else answers the v1 404, which the app reads as "not on this server",
/// never as offline. Event streams are held open with comments, as the real ones are.
///
/// Port 0 on 127.0.0.1 (the simulator shares the Mac's loopback), so two runs never
/// collide and it is never production's port.
final class ChatPlaceFixtureServer {
    static let mainTaskID = "task-fixture-main"
    static let mainSessionID = "sess-fixture-main"
    static let askTaskID = "task-fixture-ask"
    static let askSessionID = "sess-fixture-ask"
    static let conversationIDs = ["conv-fixture-1", "conv-fixture-2"]
    /// An ask still wearing its placeholder title, filed under the stored "Ask Walnut"
    /// project, as an older Mac lists it (QuickQuestionRenameUITests reads it).
    static let placeholderAskTaskID = "task-fixture-ask-placeholder"
    static let placeholderAskSessionID = "sess-fixture-ask-placeholder"
    static let askProject = "Ask Walnut"

    /// Optional test data; the empty default keeps the old answers (transcript 404, no tasks).
    struct Options {
        /// Session id to `SessionTranscript.Message` rows, served at `GET /sessions/:id/transcript`.
        var history: [String: [[String: Any]]] = [:]
        /// `WalnutTask` rows for `GET /tasks`; `GET /tasks/:id` answers each as a sessionless detail.
        var tasks: [[String: Any]] = []
        var tasksInitiallyHidden = false
    }

    private let options: Options
    private var tasksVisible: Bool
    private let listener: NWListener
    private let queue = DispatchQueue(label: "chat-place-fixture")
    /// Open event streams, each pinged every 20 s: the app's stream watchdog
    /// reconnects after 50 s of silence.
    private var held: [ObjectIdentifier: NWConnection] = [:]
    private var events: [ObjectIdentifier: NWConnection] = [:]
    /// Open session streams (`/api/v1/sessions/:id/stream`), each with the session id it follows.
    private var sessionStreams: [ObjectIdentifier: (session: String, connection: NWConnection)] = [:]
    private var ping: DispatchSourceTimer?
    private(set) var port: UInt16 = 0
    /// Extra projects, each named by one task, so a picker's list is longer than a screen
    /// with the "Ask Walnut" project in the middle (a list that has to scroll to its row).
    var extraProjectCount = 0
    /// Answers a test adds on top (`OrgThreadsFixture`), asked first; nil passes to the routes
    /// below. Set before `start`.
    var extraRoute: ((_ method: String, _ path: String) -> (Int, Any)?)?
    /// How long an answer waits before it goes out, per path (a slow server for one read). Set
    /// before `start`.
    var answerDelay: ((_ method: String, _ path: String) -> TimeInterval)?
    /// Answers kept back until `releaseHeld()`: a slow read the test ends itself, not a clock, so
    /// a slow runner's queries can never outlast it (CI, 2026-11-10: a 5 s read landed before Back).
    private var holdMatch: ((_ method: String, _ path: String) -> Bool)?
    private var heldAnswers: [HeldAnswer] = []
    /// Held answers the app gave up on before `releaseHeld()` ("<method> <path>"), read there.
    private var heldCut: [String] = []
    /// A held answer's head goes out at once, then a space of its body every this many seconds:
    /// the app's request timeout (`WalnutAPI`, 30 s) counts from the last byte it read, so it never
    /// ends a hold the test still keeps. CI 2026-12-05 (run 47499510226): a hold kept 31 s on a
    /// slow runner timed the write out, and the refused write took back the count the test read.
    static let heldDrip: TimeInterval = 10

    /// One answer kept back until `releaseHeld()`. On the server's queue only.
    private final class HeldAnswer {
        let connection: NWConnection
        let body: Data
        let what: String
        /// Its last bytes went (released or stopped): a close from here on is ours.
        var finished = false
        init(connection: NWConnection, body: Data, what: String) {
            self.connection = connection
            self.body = body
            self.what = what
        }
    }
    /// More routes a test serves on top of these (asked first, on the server's queue),
    /// with the request's target (its path and query) and body: `RoutinesUITests` serves
    /// its routines and its task search here and records what the app sent. Nil answers
    /// fall through.
    var extraRoutes: ((_ method: String, _ target: String, _ body: Data) -> (Int, Any)?)?

    init(options: Options = Options()) throws {
        self.options = options
        tasksVisible = !options.tasksInitiallyHidden
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        parameters.allowLocalEndpointReuse = true
        listener = try NWListener(using: parameters)
    }

    var url: String { "http://127.0.0.1:\(port)" }

    func start(timeout: TimeInterval = 30) throws {
        let ready = DispatchSemaphore(value: 0)
        var failure: Error?
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready: ready.signal()
            case .failed(let error): failure = error; ready.signal()
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.start(queue: queue)
        guard ready.wait(timeout: .now() + timeout) == .success else {
            listener.cancel()
            throw NSError(domain: "ChatPlaceFixture", code: 1, userInfo: [NSLocalizedDescriptionKey: "listener never got ready"])
        }
        if let failure { throw failure }
        port = listener.port?.rawValue ?? 0
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 20, repeating: 20)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            for connection in self.held.values {
                connection.send(content: Data(": ping\n\n".utf8), completion: .contentProcessed { _ in })
            }
        }
        timer.resume()
        ping = timer
    }

    /// While set, every connection is dropped as it comes and the open streams go: the server is
    /// out of reach, and back when cleared (a test that goes offline and comes back).
    private var refusingConnections = false

    func setReachable(_ reachable: Bool) {
        queue.sync {
            refusingConnections = !reachable
            guard !reachable else { return }
            for connection in held.values { connection.cancel() }
            held.removeAll()
        }
    }

    /// From now on, an answer `match` names waits until `releaseHeld()` (any `answerDelay` it had
    /// is dropped: the hold is its delay).
    func holdAnswers(where match: @escaping (_ method: String, _ path: String) -> Bool) {
        queue.sync { holdMatch = match }
    }

    /// Sends every held answer now and holds no more. Fails the test when the app closed a held
    /// answer before this: what the test read during the hold was then the app giving up, not
    /// the app waiting for the server.
    func releaseHeld(file: StaticString = #filePath, line: UInt = #line) {
        let cut: [String] = queue.sync {
            holdMatch = nil
            let answers = heldAnswers
            heldAnswers.removeAll()
            for held in answers where !held.finished {
                held.finished = true
                let connection = held.connection
                connection.send(content: Self.chunk(held.body) + Data("0\r\n\r\n".utf8),
                                completion: .contentProcessed { _ in connection.cancel() })
            }
            defer { heldCut.removeAll() }
            return heldCut
        }
        XCTAssertTrue(cut.isEmpty, "the app gave up on a held answer before the test let it go: \(cut)",
                      file: file, line: line)
    }

    func stop() {
        queue.sync {
            holdMatch = nil
            for held in heldAnswers {
                held.finished = true
                held.connection.cancel()
            }
            heldAnswers.removeAll()
            ping?.cancel()
            ping = nil
            for connection in held.values { connection.cancel() }
            held.removeAll()
            events.removeAll()
            sessionStreams.removeAll()
        }
        listener.cancel()
    }

    var taskEventsConnected: Bool { queue.sync { !events.isEmpty } }

    func revealTasks() -> Bool {
        queue.sync {
            guard !events.isEmpty else { return false }
            tasksVisible = true
            for task in options.tasks { sendTaskUpsert(task) }
            return true
        }
    }

    /// Pushes one task as it is now (a `task-upsert` frame on every open events feed), as the
    /// server does when a task changes; false when no feed is open. Call it from the test, never
    /// from a route: the routes run on the server's queue, which this waits for.
    func publishTask(_ task: [String: Any]) -> Bool {
        queue.sync {
            guard !events.isEmpty else { return false }
            sendTaskUpsert(task)
            return true
        }
    }

    /// Pushes one frame (`event`, its JSON `data`) on every open events feed, as the server does
    /// (`threads-changed` {task_id}, say); false when no feed is open. From the test, as `publishTask`.
    func publishEvent(_ event: String, data: [String: Any]) -> Bool {
        queue.sync {
            guard !events.isEmpty else { return false }
            send(event, data, to: Array(events.values))
            return true
        }
    }

    /// The session's stream is open: frames pushed now reach the app.
    func sessionStreamConnected(_ session: String) -> Bool {
        queue.sync { sessionStreams.values.contains { $0.session == session } }
    }

    /// Pushes one frame on the open streams of `session` (every session's when nil), with no id,
    /// as a live frame the app has not seen: `turn-start`, `text-delta` {delta}, `turn-end`, `status`
    /// {processStatus}, `snapshot`. False when no such stream is open. From the test, as `publishTask`.
    func publishSessionFrame(_ event: String, data: [String: Any], session: String? = nil) -> Bool {
        queue.sync {
            let targets = sessionStreams.values.filter { session == nil || $0.session == session }.map(\.connection)
            guard !targets.isEmpty else { return false }
            send(event, data, to: targets)
            return true
        }
    }

    /// On the server's queue.
    private func sendTaskUpsert(_ task: [String: Any]) {
        send("task-upsert", task, to: Array(events.values))
    }

    /// One SSE frame to each connection. On the server's queue.
    private func send(_ event: String, _ body: [String: Any], to connections: [NWConnection]) {
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        var frame = Data("event: \(event)\ndata: ".utf8)
        frame.append(data)
        frame.append(Data("\n\n".utf8))
        for connection in connections {
            connection.send(content: frame, completion: .contentProcessed { _ in })
        }
    }

    // MARK: - HTTP

    private func accept(_ connection: NWConnection) {
        if refusingConnections {
            connection.cancel()
            return
        }
        connection.start(queue: queue)
        read(connection, buffer: Data())
    }

    private func read(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, done, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            if let head = buffer.range(of: Data("\r\n\r\n".utf8)) {
                let header = String(decoding: buffer[..<head.lowerBound], as: UTF8.self)
                let length = Self.contentLength(header)
                if buffer.count - head.upperBound >= length {
                    let body = Data(buffer[head.upperBound..<(head.upperBound + length)])
                    self.answer(connection, requestLine: header.components(separatedBy: "\r\n").first ?? "", body: body)
                    return
                }
            }
            if done || error != nil { connection.cancel(); return }
            self.read(connection, buffer: buffer)
        }
    }

    private static func contentLength(_ header: String) -> Int {
        for line in header.components(separatedBy: "\r\n") {
            let parts = line.split(separator: ":", maxSplits: 1)
            if parts.count == 2, parts[0].lowercased() == "content-length" {
                return Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
            }
        }
        return 0
    }

    private func answer(_ connection: NWConnection, requestLine: String, body requestBody: Data) {
        let parts = requestLine.split(separator: " ")
        let method = parts.first.map(String.init) ?? "GET"
        let target = parts.count > 1 ? String(parts[1]) : "/"
        let split = target.split(separator: "?", maxSplits: 1).map(String.init)
        let path = split.first ?? target
        let query = split.count > 1 ? split[1] : ""
        if method == "GET", Self.isStream(path) {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n"
                + "Connection: keep-alive\r\n\r\n: fixture\n\n"
            let key = ObjectIdentifier(connection)
            held[key] = connection
            if path == "/api/v1/events" { events[key] = connection }
            if path.hasPrefix("/api/v1/sessions/") {
                let id = String(path.dropFirst("/api/v1/sessions/".count).dropLast("/stream".count))
                sessionStreams[key] = (id.removingPercentEncoding ?? id, connection)
            }
            connection.stateUpdateHandler = { [weak self] state in
                switch state {
                case .failed, .cancelled:
                    self?.held[key] = nil
                    self?.events[key] = nil
                    self?.sessionStreams[key] = nil
                default: break
                }
            }
            connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
            return
        }
        // The app's own log lines, kept for a failure's evidence and taken (a 2xx drops them from
        // the app's queue, so each line comes once).
        let appLog = method == "POST" && path == "/api/v1/client-logs"
        if appLog { UITestAppLog.shared.note(requestBody) }
        let (status, body) = extraRoutes?(method, target, requestBody)
            ?? (appLog ? (200, ["ok": true] as Any) : route(method: method, path: path, query: query))
        let data = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
        let reason = [200: "OK", 201: "Created", 400: "Bad Request", 409: "Conflict", 500: "Internal Server Error"][status] ?? "Not Found"
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\n"
            + "Content-Length: \(data.count)\r\nConnection: close\r\n\r\n"
        if let holdMatch, holdMatch(method, path) {
            hold(connection, status: status, reason: reason, body: data, what: "\(method) \(path)")
            return
        }
        let wait = answerDelay?(method, path) ?? 0
        guard wait > 0 else {
            connection.send(content: Data(head.utf8) + data, completion: .contentProcessed { _ in connection.cancel() })
            return
        }
        queue.asyncAfter(deadline: .now() + wait) {
            connection.send(content: Data(head.utf8) + data, completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    /// On the server's queue. The head and a first chunk go now, a space every `heldDrip`, the
    /// body at `releaseHeld()` (JSON reads past leading spaces). A close the app makes meanwhile
    /// (its end of the stream, or a drip it refuses) is recorded for `releaseHeld()`.
    private func hold(_ connection: NWConnection, status: Int, reason: String, body: Data, what: String) {
        let held = HeldAnswer(connection: connection, body: body, what: what)
        heldAnswers.append(held)
        let cut = { [weak self, weak held] in
            guard let self, let held, !held.finished else { return }
            held.finished = true
            self.heldCut.append(held.what)
            held.connection.cancel()
        }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, done, error in
            if done || error != nil { cut() }
        }
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\n"
            + "Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
        let space = Self.chunk(Data(" ".utf8))
        connection.send(content: Data(head.utf8) + space, completion: .contentProcessed { error in
            if error != nil { cut() }
        })
        func drip() {
            queue.asyncAfter(deadline: .now() + Self.heldDrip) { [weak held] in
                guard let held, !held.finished else { return }
                held.connection.send(content: space, completion: .contentProcessed { error in
                    if error != nil { cut() }
                })
                drip()
            }
        }
        drip()
    }

    /// One HTTP/1.1 chunk of `data`.
    private static func chunk(_ data: Data) -> Data {
        Data((String(data.count, radix: 16) + "\r\n").utf8) + data + Data("\r\n".utf8)
    }

    private static func isStream(_ path: String) -> Bool {
        path == "/api/v1/events"
            || (path.hasSuffix("/stream")
                && (path.hasPrefix("/api/v1/sessions/") || path.hasPrefix("/api/v1/conversations/")))
    }

    // MARK: - The data

    private static let at = "2026-11-02T10:00:00.000Z"
    /// Older than `at`, so the placeholder ask lists second and `firstMatch` stays the
    /// ask ChatPlaceUITests opens.
    private static let earlier = "2026-11-02T09:00:00.000Z"

    private static func session(_ id: String, task: String, title: String, project: String? = nil) -> [String: Any] {
        var row: [String: Any] = [
            "id": id, "title": title, "task_id": task, "task_title": title, "host": "",
            "process_status": "idle", "started_at": at, "last_active_at": at, "message_count": 2,
        ]
        if let project { row["project"] = project }
        return row
    }

    /// `GET /sessions/:id`, for an open that comes before the session list.
    private static func sessionDetail(_ id: String, task: String, title: String) -> [String: Any] {
        [
            "session": [
                "claudeSessionId": id, "taskId": task, "title": title, "process_status": "idle",
                "host": "", "startedAt": at, "lastActiveAt": at, "messageCount": 2,
            ],
            "pendingPermissions": [] as [Any],
        ]
    }

    private static func task(_ id: String, title: String, session: String, project: String? = nil) -> [String: Any] {
        var row: [String: Any] = ["id": id, "title": title, "phase": "IN_PROGRESS", "session_ids": [session], "session_id": session]
        if let project { row["project"] = project }
        return row
    }

    /// A `GET /tasks` row: the fields `WalnutTask` requires, nothing else.
    static func taskRow(id: String, title: String, phase: String = "TODO") -> [String: Any] {
        ["id": id, "title": title, "status": "todo", "phase": phase, "priority": "none", "project": "",
         "created_at": at, "updated_at": at]
    }

    /// One transcript row (`SessionTranscript.Message`): a text row, a user row a person sent.
    static func historyRow(role: String, text: String, at timestamp: String) -> [String: Any] {
        var row: [String: Any] = ["role": role, "text": text, "timestamp": timestamp]
        if role == "user" { row["sentBy"] = "person" }
        return row
    }

    /// The whole history as one rich, unpageable page; `before=` has nothing older.
    private func transcript(_ sessionID: String, query: String) -> [String: Any]? {
        guard let rows = options.history[sessionID] else { return nil }
        let older = query.split(separator: "&").contains { $0.hasPrefix("before=") }
        return [
            "sessionId": sessionID, "exportedAt": Self.at, "truncated": false,
            "messages": older ? [] as [Any] : rows, "pageable": false, "rich": true,
        ]
    }

    private func route(method: String, path: String, query: String) -> (Int, Any) {
        if let extra = extraRoute?(method, path) { return extra }
        let v1 = "/api/v1"
        guard path.hasPrefix(v1) else { return (404, Self.notFound(path)) }
        let p = String(path.dropFirst(v1.count))
        if method == "GET", p.hasPrefix("/sessions/"), p.hasSuffix("/transcript") {
            let id = String(p.dropFirst("/sessions/".count).dropLast("/transcript".count))
            if let body = transcript(id, query: query) { return (200, body) }
            return (404, Self.notFound(path))
        }
        if method == "GET", p.hasPrefix("/tasks/"),
           let row = options.tasks.first(where: { "/tasks/\($0["id"] as? String ?? "")" == p }) {
            guard tasksVisible else { return (404, Self.notFound(path)) }
            var detail = row
            detail["session_ids"] = [] as [Any]
            return (200, ["task": detail])
        }
        switch (method, p) {
        case ("GET", ""), ("GET", "/"), ("GET", "/status"):
            return (200, ["mode": "LIVE", "cloud": false, "version": "0.0.0-fixture", "serverTime": Self.at])
        case ("GET", "/agents"):
            return (200, [["id": "general", "name": "Walnut", "isMain": true]])
        case ("GET", "/conversations"):
            return (200, [
                ["id": Self.conversationIDs[0], "title": "Weekend plans", "updatedAt": Self.at, "messageCount": 2],
                ["id": Self.conversationIDs[1], "title": "Reading list", "updatedAt": Self.at, "messageCount": 2],
            ])
        case ("GET", "/asks"):
            return (200, [
                "agentId": "general", "project": Self.askProject, "total": 2, "launch": true,
                "asks": [[
                    "id": Self.askTaskID, "title": "Compare two laptops", "state": "idle",
                    "activityAt": Self.at, "createdAt": Self.at, "sessionId": Self.askSessionID,
                    "phase": "IN_PROGRESS", "unread": false,
                ], [
                    "id": Self.placeholderAskTaskID, "title": Self.askProject, "state": "idle",
                    "activityAt": Self.earlier, "createdAt": Self.earlier, "sessionId": Self.placeholderAskSessionID,
                    "phase": "IN_PROGRESS", "unread": false,
                ]],
            ])
        case ("GET", "/org"):
            return (200, ["tree": [
                "main": ["id": Self.mainTaskID, "title": "Main", "phase": "IN_PROGRESS", "hasSession": true, "name": "Main"],
                "projects": [] as [Any],
                "counts": ["open": 0, "running": 0, "needsYou": 0, "waiting": 0],
            ]])
        case ("GET", "/sessions"):
            return (200, ["syncedAt": Self.at, "sessions": [
                Self.session(Self.mainSessionID, task: Self.mainTaskID, title: "Main"),
                Self.session(Self.askSessionID, task: Self.askTaskID, title: "Compare two laptops"),
                Self.session(Self.placeholderAskSessionID, task: Self.placeholderAskTaskID,
                             title: Self.askProject, project: Self.askProject),
            ]])
        case ("GET", "/tasks/\(Self.mainTaskID)"):
            // Main is the org's CEO node, so its chat wears the Threads, Tasks and Brief bar.
            var main = Self.task(Self.mainTaskID, title: "Main", session: Self.mainSessionID)
            main["org_role"] = "main"
            return (200, ["task": main])
        case ("GET", "/tasks/\(Self.askTaskID)"):
            return (200, ["task": Self.task(Self.askTaskID, title: "Compare two laptops", session: Self.askSessionID)])
        case ("GET", "/sessions/\(Self.mainSessionID)"):
            return (200, Self.sessionDetail(Self.mainSessionID, task: Self.mainTaskID, title: "Main"))
        case ("GET", "/tasks/\(Self.placeholderAskTaskID)"):
            return (200, ["task": Self.task(Self.placeholderAskTaskID, title: Self.askProject,
                                            session: Self.placeholderAskSessionID, project: Self.askProject)])
        case ("GET", "/sessions/\(Self.placeholderAskSessionID)"):
            return (200, Self.sessionDetail(Self.placeholderAskSessionID, task: Self.placeholderAskTaskID, title: Self.askProject))
        case ("GET", "/sessions/\(Self.askSessionID)"):
            return (200, Self.sessionDetail(Self.askSessionID, task: Self.askTaskID, title: "Compare two laptops"))
        case ("GET", "/tasks"):
            return (200, ["tasks": tasksVisible ? options.tasks : [], "syncedAt": Self.at])
        case ("GET", "/tasks/groups"):
            // Projects named by an (empty) folder each: "Aa" ones sort before "Ask Walnut", "Zz" ones after.
            let before = extraProjectCount * 5 / 8
            return (200, ["groups": (0..<extraProjectCount).map { i -> [String: Any] in
                let name = i < before ? String(format: "Aa Project %02d", i) : String(format: "Zz Project %02d", i)
                return ["group_id": "g-fixture-extra-\(i)", "label": name, "hidden": false,
                        "member_ids": [] as [Any], "project": name]
            }])
        case ("GET", "/focus/tasks"):
            return (200, ["pinned_tasks": [] as [Any]])
        case ("GET", "/human-inbox"):
            return (200, ["letters": [] as [Any], "unreadCount": 0])
        case ("POST", _), ("PUT", _), ("PATCH", _):
            // Logs, heartbeats, the device row: accepted and forgotten.
            return (200, ["ok": true])
        default:
            if method == "GET", p.hasPrefix("/conversations/"), p.hasSuffix("/messages") {
                return (200, [] as [Any])
            }
            return (404, Self.notFound(path))
        }
    }

    private static func notFound(_ path: String) -> [String: Any] {
        ["error": ["code": "not_found", "message": "the chat place fixture does not serve \(path)"]]
    }
}
