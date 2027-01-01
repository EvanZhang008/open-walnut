import Foundation

/// A made-up Walnut with two tasks, for the Transfer walk: what a move does is set by each test.
final class TaskTransferWalkWorld {
    enum End { case lands, fails(String, String) }
    struct Plan {
        var pendingFor: TimeInterval = 0
        var summaryFor: TimeInterval = 8
        var movingFor: TimeInterval = 5
        var end: End = .lands
        /// How long POST /transfer takes to answer (the real server waits up to the app's wait_ms of 8 s).
        var answerAfter: TimeInterval = 0
        /// Refused at the POST itself: status, code, words.
        var refuse: (Int, String, String)?
    }
    struct Job { let id: String; let task: String; let host: String; let engine: String; let mode: String; let start: Date; let plan: Plan; let from: String; var session: String?; var cancelled = false }
    struct Session { let id: String; let task: String; var host: String; var engine: String; var rows: [[String: Any]]; var at: Date }

    private let lock = NSLock()
    private var jobs: [Job] = []
    private var sessions: [Session] = []
    private var log: [String] = []
    private let born = Date()
    private var plan_ = Plan()
    private var options_: (Int, Any)?
    private var optionsDelay_: TimeInterval = 0
    private var many_ = false
    private var seq = 0

    static let one = "t-harbour", two = "t-desks"
    static let titles = [one: "Plan the harbour picnic", two: "Compare standing desks"]

    init() {
        let iso = Self.iso
        for (i, t) in [Self.one, Self.two].enumerated() {
            var rows: [[String: Any]] = []
            for n in 1...(t == Self.one ? 60 : 6) {
                let user = n % 2 == 1
                var row: [String: Any] = [
                    "role": user ? "user" : "assistant",
                    "timestamp": iso(Date().addingTimeInterval(Double(n) * 60 - 7200)),
                    "text": user ? "Note \(n): what about the lemon tarts, the blue rug and the ferry at ten?"
                        : "Answer \(n): the tarts keep for a day in the tin.\n\n- The rug fits in the green bag.\n- The ferry at ten has room for six.\n\nI would book it today and pack the bag tonight.",
                ]
                if user { row["sentBy"] = "person" }
                rows.append(row)
            }
            sessions.append(Session(id: "sess-old-\(i + 1)", task: t, host: "", engine: "claude", rows: rows, at: Date().addingTimeInterval(-60)))
        }
    }

    private static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f.string(from: d)
    }
    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    var plan: Plan { get { locked { plan_ } } set { locked { plan_ = newValue } } }
    var options: (Int, Any)? { get { locked { options_ } } set { locked { options_ = newValue } } }
    var optionsDelay: TimeInterval { get { locked { optionsDelay_ } } set { locked { optionsDelay_ = newValue } } }
    var many: Bool { get { locked { many_ } } set { locked { many_ = newValue } } }
    var lines: [String] { locked { log } }
    /// The harness the newest move was asked to go to.
    var lastEngine: String? { locked { jobs.last?.engine } }
    func count(_ s: String) -> Int { lines.filter { $0.contains(s) }.count }
    func note(_ s: String) { locked { log.append(String(format: "%7.1f  %@", Date().timeIntervalSince(born), s)) } }

    func delay(_ method: String, _ path: String) -> TimeInterval {
        if method == "POST", path.hasSuffix("/transfer") { return plan.answerAfter }
        if path.hasSuffix("/transfer-options") { return optionsDelay }
        return 0
    }

    private func latest(_ task: String) -> Session { sessions.last { $0.task == task }! }
    private func row(_ s: Session) -> [String: Any] {
        ["id": s.id, "title": Self.titles[s.task]!, "task_id": s.task, "task_title": Self.titles[s.task]!, "project": "Home",
         "host": s.host, "engine": s.engine, "process_status": "idle", "started_at": Self.iso(s.at), "last_active_at": Self.iso(s.at),
         "message_count": s.rows.count, "cwd": "/work/home", "pinned": false]
    }
    private func task(_ id: String) -> [String: Any] {
        ["id": id, "title": Self.titles[id]!, "status": "in_progress", "phase": "IN_PROGRESS", "priority": "none", "project": "Home", "pinned": true,
         "created_at": Self.iso(Date().addingTimeInterval(-90000)), "updated_at": Self.iso(latest(id).at),
         "session_ids": sessions.filter { $0.task == id }.map(\.id), "session_id": latest(id).id]
    }
    func taskNow(_ id: String) -> [String: Any] { locked { task(id) } }
    func sessionNow(_ id: String) -> [String: Any] { locked { row(latest(id)) } }

    private func state(_ i: Int) -> [String: Any]? {
        let j = jobs[i], t = Date().timeIntervalSince(j.start), p = j.plan
        var s: [String: Any] = ["id": "sw-\(j.id)", "to": ["host": j.host, "engine": j.engine], "from_session_id": j.from, "at": Self.iso(j.start)]
        if j.cancelled { s["state"] = "failed"; s["error"] = "cancelled"; return s }
        let summary = j.mode == "brief" ? p.summaryFor : 0
        if t < p.pendingFor { s["state"] = "pending"; return s }
        if t < p.pendingFor + summary { s["state"] = "switching"; s["step"] = "writing_summary"; return s }
        if t < p.pendingFor + summary + p.movingFor { s["state"] = "switching"; return s }
        if case .fails(_, let why) = p.end { s["state"] = "failed"; s["error"] = why; return s }
        if j.session == nil {
            seq += 1
            let id = "sess-new-\(seq)"
            jobs[i].session = id
            let old = latest(j.task)
            var rows: [[String: Any]] = j.mode == "carry" ? old.rows : []
            if j.mode != "carry" {
                rows.append(["role": "assistant", "timestamp": Self.iso(Date()),
                             "text": "Summary of the earlier conversation: six people, the ferry at ten, lemon tarts and the blue rug. Next: book the ferry."])
            }
            sessions.append(Session(id: id, task: j.task, host: j.host == "__local__" ? "" : j.host, engine: j.engine, rows: rows, at: Date()))
        }
        s["state"] = "done"; s["session_id"] = jobs[i].session!
        return s
    }

    func answer(_ method: String, _ target: String, _ body: Data) -> (Int, Any)? {
        let path = String(target.split(separator: "?").first ?? "")
        guard path.hasPrefix("/api/v1") else { return nil }
        let p = path.dropFirst("/api/v1".count).split(separator: "/").map(String.init)
        if path.contains("transfer") || path.contains("switch-engine") || (path.hasSuffix("/messages") && method == "POST") {
            note("\(method) \(path) \(String(decoding: body, as: UTF8.self))")
        }
        return locked { respond(method, p, body) }
    }

    private func respond(_ method: String, _ p: [String], _ body: Data) -> (Int, Any)? {
        for i in jobs.indices { _ = state(i) }
        let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        let nowISO = Self.iso(Date())
        switch (method, p.first ?? "") {
        case ("GET", "tasks") where p.count == 1: return (200, ["tasks": [task(Self.one), task(Self.two)], "syncedAt": nowISO])
        case ("GET", "focus") where p == ["focus", "tasks"]: return (200, ["pinned_tasks": [Self.one, Self.two], "focus_tasks": [Self.one, Self.two]])
        case ("GET", "tasks") where p.count == 2 && Self.titles[p[1]] != nil: return (200, ["task": task(p[1])])
        case ("GET", "sessions") where p.count == 1: return (200, ["sessions": sessions.reversed().map(row), "syncedAt": nowISO])
        case ("GET", "tasks") where p.count == 3 && p[2] == "sessions":
            var a: [String: Any] = ["taskId": p[1], "activeSessionId": latest(p[1]).id, "sessions": sessions.filter { $0.task == p[1] }.map(row)]
            if let i = jobs.lastIndex(where: { $0.task == p[1] }), let s = state(i) { a["engineSwitch"] = s }
            return (200, a)
        case ("GET", "tasks") where p.count == 3 && p[2] == "transfer-options":
            if let options_ { return options_ }
            let s = latest(p[1])
            var hosts: [[String: Any]] = [["alias": "__local__", "kind": "laptop"], ["alias": "buildbox", "label": "Build box", "kind": "dev-box"], ["alias": "cloud", "label": "Cloud", "kind": "public-cloud-vm"]]
            var engines: [[String: Any]] = [["id": "claude", "displayName": "Claude Code"], ["id": "codex", "displayName": "Codex"], ["id": "opencode", "displayName": "OpenCode"]]
            var blocked: [[String: Any]] = []
            if many_ {
                hosts += [["alias": "attic-server-with-a-long-name.example.net"], ["alias": "studio", "label": "Studio Mac"], ["alias": "loft", "label": "Loft"], ["alias": "pi", "label": "Raspberry Pi in the hall"]]
                engines += [["id": "gemini", "displayName": "Gemini CLI"], ["id": "custom", "displayName": "My own harness"]]
                blocked = [["engine": "codex", "host": "buildbox", "blockedReason": "Codex is not installed on Build box"]] + hosts.dropFirst().map { ["engine": "custom", "host": $0["alias"]!, "blockedReason": "My own harness runs on this machine only: its adapter command is this machine's config"] }
            }
            return (200, ["taskId": p[1], "source": ["sessionId": s.id, "engine": s.engine, "host": s.host.isEmpty ? "__local__" : s.host, "cwd": "/work/home"],
                          "engines": engines, "hosts": hosts, "options": blocked, "defaultMode": "brief"] as [String: Any])
        case ("POST", "tasks") where p.count == 3 && p[2] == "transfer":
            if let r = plan_.refuse { return (r.0, ["error": r.2, "code": r.1]) }
            seq += 1
            let s = latest(p[1])
            let j = Job(id: "xf-\(seq)", task: p[1], host: json["host"] as? String ?? "__local__", engine: json["engine"] as? String ?? s.engine,
                        mode: json["mode"] as? String ?? "brief", start: Date(), plan: plan_, from: s.id)
            jobs.append(j)
            return (202, ["transferId": j.id, "state": "running", "sourceTaskId": j.task, "startedAt": Int(Date().timeIntervalSince1970 * 1000)])
        case ("GET", "transfers") where p.count == 2:
            guard let i = jobs.firstIndex(where: { $0.id == p[1] }), let s = state(i) else { return (404, ["error": "No such transfer on this server", "code": "transfer_not_found"]) }
            switch s["state"] as? String {
            case "done": return (200, ["transferId": p[1], "state": "done", "switchState": "done", "switchId": s["id"]!, "sessionId": s["session_id"]!, "taskId": jobs[i].task, "target": ["engine": jobs[i].engine, "host": jobs[i].host]])
            case "failed":
                if jobs[i].cancelled { return (409, ["transferId": p[1], "state": "error", "error": "This switch was cancelled or replaced", "code": "switch_cancelled"]) }
                var code = "failed"; if case .fails(let c, _) = jobs[i].plan.end { code = c }
                return (409, ["transferId": p[1], "state": "error", "error": s["error"]!, "code": code])
            default: return (202, ["transferId": p[1], "state": "running", "sourceTaskId": jobs[i].task])
            }
        case ("DELETE", "tasks") where p.count == 3 && p[2] == "switch-engine":
            guard let i = jobs.lastIndex(where: { $0.task == p[1] }), let s = state(i), s["state"] as? String == "pending" || s["step"] as? String == "writing_summary" else { return (200, ["cancelled": false]) }
            jobs[i].cancelled = true
            return (200, ["cancelled": true])
        case ("GET", "sessions") where p.count == 2:
            guard let s = sessions.first(where: { $0.id == p[1] }) else { return nil }
            return (200, ["session": ["claudeSessionId": s.id, "taskId": s.task, "title": Self.titles[s.task]!, "process_status": "idle", "project": "Home",
                                      "host": s.host, "engine": s.engine, "cwd": "/work/home", "startedAt": Self.iso(s.at), "lastActiveAt": Self.iso(s.at), "messageCount": s.rows.count] as [String: Any],
                          "pendingPermissions": [] as [Any]])
        case ("GET", "sessions") where p.count == 3 && p[2] == "transcript":
            guard let s = sessions.first(where: { $0.id == p[1] }) else { return nil }
            return (200, ["sessionId": s.id, "exportedAt": nowISO, "truncated": false, "messages": s.rows, "pageable": false, "rich": true])
        case ("POST", "sessions") where p.count == 3 && p[2] == "messages":
            // The server's queue carries a message sent during a move to the new session; here it lands where it was sent.
            guard let i = sessions.firstIndex(where: { $0.id == p[1] }) else { return nil }
            sessions[i].rows.append(["role": "user", "text": json["text"] as? String ?? "", "timestamp": nowISO, "sentBy": "person"])
            return (202, ["messageId": json["messageId"] as? String ?? "qm-\(UUID().uuidString)"])
        default: return nil
        }
    }
}
