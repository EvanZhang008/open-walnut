import Foundation

/// Moving a task to another harness or host (docs/reference/api-v1.md, "Task transfer"): what it can
/// move to, and the move. The web's Transfer window reads and sends the same two.
struct TransferOptions: Codable, Equatable {
    struct Source: Codable, Equatable {
        let engine: String
        let host: String
    }
    struct Engine: Codable, Equatable, Identifiable {
        let id: String
        let displayName: String
    }
    struct Host: Codable, Equatable, Identifiable {
        let alias: String
        let label: String?
        var id: String { alias }
        /// The primary has no label of its own on the wire; "This Mac" would be wrong on a phone.
        var name: String { label ?? (alias == "__local__" ? "Mac" : alias) }
    }
    struct Pair: Codable, Equatable {
        let engine: String
        let host: String
        let blockedReason: String?
    }

    let source: Source?
    let engines: [Engine]
    let hosts: [Host]
    let options: [Pair]
    /// "brief" (a summary) or "carry": how the conversation goes when nobody picks. Absent on an older server.
    let defaultMode: String?

    func blocked(engine: String, host: String) -> String? {
        options.first { $0.engine == engine && $0.host == host }?.blockedReason
    }

    /// The hosts read last, for a task whose choices cannot be read while the Mac is away. The harness it runs is
    /// not known then, so none is offered or sent, and what a host cannot run is said when the move starts.
    func away(host: String) -> TransferOptions {
        TransferOptions(source: Source(engine: Self.sameEngine, host: host.isEmpty ? "__local__" : host),
                        engines: [], hosts: hosts, options: [], defaultMode: defaultMode)
    }

    static let sameEngine = ""

    /// A host's own name, from the choices read last (kept in memory: a page's title asks at each pass).
    @MainActor static func shownName(_ alias: String) -> String {
        if names == nil { names = Dictionary((DurableStore.load(TransferOptions.self, key: TaskTransfers.optionsKey)?.hosts ?? []).map { ($0.alias, $0.name) }, uniquingKeysWith: { a, _ in a }) }
        return names?[alias] ?? (alias == "__local__" ? "Mac" : alias)
    }
    @MainActor private static var names: [String: String]?
    /// Keeps the choices just read, for the names above and for a Mac that is away.
    @MainActor func keep() {
        _ = DurableStore.save(self, key: TaskTransfers.optionsKey)
        Self.forgetNames()
    }
    @MainActor static func forgetNames() { names = nil }
}

/// The sheet's picks. `mode` nil: the person picked no way, so none is sent and the server's default applies.
struct TransferPick: Equatable {
    var engine: String
    var host: String
    var mode: String?
    /// Where the task ran as they were made.
    let start: TransferOptions.Source

    init(_ source: TransferOptions.Source) {
        start = source
        engine = source.engine
        host = source.host
    }

    func shownMode(_ options: TransferOptions) -> String { mode ?? options.defaultMode ?? "carry" }

    /// Why Transfer is off, or nil when it can go. A summary the person picked is a new session where it runs now.
    func blocker(_ options: TransferOptions) -> String? {
        guard let source = options.source else { return "This task has no conversation to move." }
        if let why = options.blocked(engine: engine, host: host) { return why }
        return engine == source.engine && host == source.host && mode != "brief" ? "Pick another harness or host." : nil
    }

    /// Where it goes, as the progress line names it; nil when it stays where it runs.
    func place(_ options: TransferOptions) -> String? {
        let harness = engine == options.source?.engine ? nil : options.engines.first { $0.id == engine }?.displayName ?? engine
        let machine = host == options.source?.host ? nil : options.hosts.first { $0.alias == host }?.name ?? host
        guard let harness else { return machine }
        return machine.map { "\(harness) on \($0)" } ?? harness
    }

    /// Picks made before are kept while the task still runs where it did and both are still offered.
    func holds(in options: TransferOptions) -> Bool {
        options.source == start && options.engines.contains { $0.id == engine } && options.hosts.contains { $0.alias == host }
    }

    /// What Transfer does, in one line: both names, so the one that stays is read too.
    func says(_ options: TransferOptions) -> String {
        let way = shownMode(options) == "brief" ? "starts from a summary" : "carries the conversation"
        let machine = options.hosts.first { $0.alias == host }?.name ?? host
        let harness = options.engines.first { $0.id == engine }?.displayName
        return (harness.map { "\($0) on \(machine)" } ?? machine) + ", " + way
    }

    var body: TransferBody {
        TransferBody(engine: engine == TransferOptions.sameEngine ? nil : engine, host: host, mode: mode, wait_ms: 1500)
    }
}

/// What is nil is not sent: the server keeps the harness, and takes its default way.
struct TransferBody: Codable, Equatable {
    let engine: String?
    let host: String
    let mode: String?
    let wait_ms: Int
}

/// Where a transfer stands: `running`, `done` (then `switchState` says whether the new session is there
/// yet), or `unconfirmed`. A refusal is an error status with the server's words.
struct TransferJob: Decodable, Equatable {
    let transferId: String?
    let state: String?
    var sessionId: String?
    var switchState: String?
    var switchId: String?
    var error: String?
    /// Where it went.
    var target: Target?

    struct Target: Decodable, Equatable {
        var host: String?
        var engine: String?
    }
}

/// `GET /tasks/:id/sessions`, the part a move is followed by.
struct TaskSwitchAnswer: Decodable, Equatable {
    struct Switch: Decodable, Equatable {
        let id: String
        /// pending, switching, done or failed.
        let state: String
        var step: String?
        var session_id: String?
        var error: String?
        var to: TransferJob.Target?
        /// The session it left, and when it was asked for.
        var from_session_id: String?
        var at: String?

        var takenBack: Bool { state == "failed" && error == "cancelled" }
        /// No host named: it stays where it runs.
        func goes(to host: String) -> Bool { to?.host == nil || to?.host == host }
    }
    let engineSwitch: Switch?
    /// The session the task runs in now.
    var activeSessionId: String?

    /// The move that left `from` for that host, by the task's own record. One that failed counts only when it is not
    /// an earlier try (5 s for two clocks that differ).
    func move(from: String?, to host: String, askedAt: Date) -> Switch? {
        guard let now = engineSwitch, let from, now.from_session_id == from, now.goes(to: host) else { return nil }
        guard now.state == "failed" else { return now }
        return now.at.flatMap(ApprovalDates.parse).map { $0 > askedAt.addingTimeInterval(-5) } == true ? now : nil
    }

    /// Nothing moved it on meanwhile. An older answer names no session.
    func stillOn(_ from: String?) -> Bool { from != nil && (activeSessionId == nil || activeSessionId == from) }
}

struct TaskPlaced: Decodable { let state: String }

extension WalnutAPI {
    func transferOptions(taskId: String) async throws -> TransferOptions {
        try await send("GET", "/tasks/\(escape(taskId))/transfer-options", body: nil as [String: String]?, timeout: 10)
    }

    /// Answers within a few seconds, a refusal included; a longer move goes on at the server (`transferJob`).
    func transferTask(taskId: String, body: TransferBody) async throws -> TransferJob {
        try await send("POST", "/tasks/\(escape(taskId))/transfer", body: body, timeout: 10)
    }

    func transferJob(id: String) async throws -> TransferJob {
        try await get("/transfers/\(escape(id))")
    }

    func taskSwitch(taskId: String) async throws -> TaskSwitchAnswer {
        try await get("/tasks/\(escape(taskId))/sessions")
    }

    /// A task with no session yet: sets the host it starts on. `placed`, or `moving` while its files are still copied.
    func moveUnstarted(taskId: String, host: String) async throws -> TaskPlaced {
        struct Body: Encodable {
            let host: String
            let wait_ms: Int
            /// Started on another device meanwhile: refused, never moved.
            let only_unstarted: Bool
        }
        return try await send("POST", "/tasks/\(escape(taskId))/move", body: Body(host: host, wait_ms: 15000, only_unstarted: true), timeout: 40)
    }

    /// Takes back a move that still waits for the turn or writes its summary; false when it was too late.
    func cancelTransfer(taskId: String) async throws -> Bool {
        struct Answer: Decodable { let cancelled: Bool }
        let answer: Answer = try await send("DELETE", "/tasks/\(escape(taskId))/switch-engine", body: nil as [String: String]?)
        return answer.cancelled
    }
}
