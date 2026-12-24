import Foundation
@testable import Walnut

/// Scripted WalnutTaskTransport for store-level tests: every endpoint answers
/// from a queue/closure the test controls, records its calls, and can be told
/// to fail or to suspend (so tests can assert the UI state MID-flight —
/// the "instant apply" half of optimistic-first).
final class MockTaskTransport: WalnutTaskTransport, @unchecked Sendable {
    struct Call: Equatable {
        let name: String
        let args: [String]
    }

    private let lock = NSLock()
    private(set) var calls: [Call] = []

    // Per-endpoint scripting. `error` non-nil → the endpoint throws.
    var error: Error?
    /// Errors keyed by endpoint name — more precise than the global `error`.
    var errorsByEndpoint: [String: Error] = [:]
    /// When set, endpoints await this before answering (test-controlled
    /// suspension: assert optimistic state, then resume).
    var gate: CheckedContinuationGate?

    var tasksResponse = TasksResponse(tasks: [], syncedAt: "2026-08-16T00:00:00Z")
    /// Id the default createTask answer carries (tests assert on it).
    var createdTaskId = "t-created"
    /// createTask answer builder — overrides the default row when set.
    var createTaskResult: ((String, TaskPinChoice) -> WalnutTask)?
    /// updateTask answer builder — defaults to echoing the patch as a row.
    var updateTaskResult: ((String) -> WalnutTask)?
    var batchPhaseResult = BatchPhaseResult(changed: [], failed: [], syncFailed: nil)
    var batchDeleteResult = BatchDeleteResult(deleted: [], failed: [])
    var taskDetailResult: TaskDetail?
    var starResult = true
    var pinnedTasksResult: [String] = []
    var tierSplitResult = FocusTierResult(
        pinnedTasks: [], focusTasks: [], satelliteTasks: [],
        backlogTasks: [], waitTasks: [], customTierTasks: [:]
    )
    var customTiersResult: [FocusTierInfo] = []

    private func record(_ name: String, _ args: [String]) {
        lock.lock(); calls.append(Call(name: name, args: args)); lock.unlock()
    }

    /// The last call of an endpoint, read under the lock: a store's background reload may be
    /// recording a call at the same moment.
    func lastCall(_ name: String) -> Call? {
        lock.lock(); defer { lock.unlock() }
        return calls.last { $0.name == name }
    }

    func callCount(_ name: String) -> Int {
        lock.lock(); defer { lock.unlock() }
        return calls.filter { $0.name == name }.count
    }

    private func checkpoint(_ name: String, _ args: [String]) async throws {
        record(name, args)
        if let gate { await gate.wait() }
        if let err = errorsByEndpoint[name] { throw err }
        if let error { throw error }
    }

    // MARK: - WalnutTaskTransport

    func tasks() async throws -> TasksResponse {
        try await checkpoint("tasks", [])
        return tasksResponse
    }

    func createTask(
        title: String, project: String?, priority: String?,
        dueDate: String?, startDate: String?, endDate: String?,
        description: String?, pin: TaskPinChoice, local: Bool?
    ) async throws -> WalnutTask {
        // The pin pair joins the recorded args so a test can assert exactly what
        // a header `+` put on the wire: "-" is an OMITTED key, which is a
        // different thing from `false`/`""` (see TaskPinChoice's wire rules).
        var args: [String] = [title, project ?? "-", priority ?? "-", dueDate ?? "-"]
        args.append(pin.wirePinned.map(String.init) ?? "-")
        args.append(pin.wireFocusTier ?? "-")
        args.append(description ?? "-")
        // Only a create that made the Local choice records it, so older assertions keep their shape.
        if let local { args.append("local=\(local)") }
        try await checkpoint("createTask", args)
        if let createTaskResult { return createTaskResult(title, pin) }
        // Default answer mirrors the server's storage convention: a tier IMPLIES
        // pinned, and an explicit 'satellite' comes back with NO focus_tier
        // (the projection has no tier field at all, so this is just `pinned`).
        return WalnutTask(
            id: createdTaskId, title: title, status: "todo", phase: "TODO",
            priority: priority ?? "none", project: project ?? "", dueDate: dueDate,
            createdAt: "2026-08-27T00:00:00Z", updatedAt: "2026-08-27T00:00:00Z",
            completedAt: nil, starred: nil,
            pinned: pin.wireFocusTier != nil ? true : pin.wirePinned,
            tags: nil, summary: nil,
            startDate: startDate, endDate: endDate,
            syncHold: local == true ? WalnutSyncHold(state: "chosen", target: "plugin-a", reason: "You made it local") : nil
        )
    }

    func updateTask(
        id: String, status: String?, priority: String?, dueDate: String?,
        startDate: String?, endDate: String?,
        project: String?, title: String?, description: String?, unread: Bool?,
        watchedAt: String?, backgroundAt: String?
    ) async throws -> WalnutTask {
        // The calendar dates join the recorded args so a test can assert WHAT a
        // reschedule sent, not just that a PATCH happened. Same for the read marker
        // and the watch.
        var args: [String] = [
            id, status ?? "-", priority ?? "-", title ?? "-",
            startDate ?? "-", endDate ?? "-",
        ]
        args.append(unread.map { "unread=\($0)" } ?? "-")
        if let watchedAt { args.append("watched_at=\(watchedAt)") }
        if let backgroundAt { args.append("background_at=\(backgroundAt)") }
        try await checkpoint("updateTask", args)
        if let updateTaskResult { return updateTaskResult(id) }
        return WalnutTask(
            id: id, title: title ?? "t", status: status ?? "todo", phase: "TODO",
            priority: priority ?? "none", project: project ?? "", dueDate: dueDate,
            createdAt: "2026-08-16T00:00:00Z", updatedAt: "2026-08-16T00:00:01Z",
            completedAt: status == "done" ? "2026-08-16T00:00:01Z" : nil,
            starred: nil, pinned: nil, tags: nil, summary: nil,
            startDate: (startDate?.isEmpty ?? true) ? nil : startDate,
            endDate: (endDate?.isEmpty ?? true) ? nil : endDate,
            watchedAt: (watchedAt?.isEmpty ?? true) ? nil : watchedAt,
            backgroundAt: (backgroundAt?.isEmpty ?? true) ? nil : backgroundAt
        )
    }

    /// releaseFromLeader answer builder: defaults to a row with no leader.
    var releaseResult: ((String) -> WalnutTask)?

    func releaseFromLeader(id: String) async throws -> WalnutTask {
        try await checkpoint("releaseFromLeader", [id])
        if let releaseResult { return releaseResult(id) }
        return WalnutTask(
            id: id, title: "t", status: "todo", phase: "TODO", priority: "none", project: "",
            dueDate: nil, createdAt: "2026-08-16T00:00:00Z", updatedAt: "2026-08-16T00:00:01Z",
            completedAt: nil, starred: nil, pinned: nil, tags: nil, summary: nil
        )
    }

    func batchSetPhase(taskIds: [String], phase: String) async throws -> BatchPhaseResult {
        try await checkpoint("batchSetPhase", taskIds + [phase])
        return batchPhaseResult
    }

    func batchDeleteTasks(taskIds: [String], force: Bool) async throws -> BatchDeleteResult {
        try await checkpoint("batchDeleteTasks", taskIds + [force ? "force" : "-"])
        return batchDeleteResult
    }

    func taskDetail(id: String) async throws -> TaskDetail {
        try await checkpoint("taskDetail", [id])
        if let taskDetailResult { return taskDetailResult }
        throw APIError.badResponse
    }

    func deleteTask(id: String, force: Bool) async throws {
        try await checkpoint("deleteTask", [id, force ? "force" : "-"])
    }

    func toggleTaskStar(id: String) async throws -> Bool {
        try await checkpoint("toggleTaskStar", [id])
        return starResult
    }

    /// What the server says it stored (nil: a server from before versions).
    var storedVersion: String?

    func setTaskField(id: String, field: String, content: String, expectedHash: String?) async throws -> String? {
        try await checkpoint("setTaskField", [id, field, content, expectedHash ?? "-"])
        return storedVersion
    }

    func pinTask(id: String) async throws -> [String] {
        try await checkpoint("pinTask", [id])
        return pinnedTasksResult
    }

    func unpinTask(id: String) async throws -> [String] {
        try await checkpoint("unpinTask", [id])
        return pinnedTasksResult
    }

    func setTaskFocusTier(id: String, tier: String) async throws -> FocusTierResult {
        try await checkpoint("setTaskFocusTier", [id, tier])
        return tierSplitResult
    }

    func focusTasks() async throws -> FocusTierResult {
        try await checkpoint("focusTasks", [])
        return tierSplitResult
    }

    func focusTiers() async throws -> [FocusTierInfo] {
        try await checkpoint("focusTiers", [])
        return customTiersResult
    }

    func patchSession(id: String, title: String?, archived: Bool?, mode: String?) async throws -> SessionPatched {
        try await checkpoint("patchSession", [id, title ?? "-", archived.map(String.init) ?? "-"])
        return SessionPatched(session: SessionDetail.Record(
            claudeSessionId: id, processStatus: "idle", title: title,
            mode: mode, archived: archived
        ))
    }

    // Private tasks
    var projectSourcesResult: [WalnutProjectSource] = []
    /// The row make-local / sync-to-project / outside-copy answer with; nil echoes a minimal row.
    var syncChangeResult: ((String, String) -> SyncChangeAnswer)?

    func projectSources() async throws -> [WalnutProjectSource] {
        try await checkpoint("projectSources", [])
        return projectSourcesResult
    }

    func makeTaskLocal(id: String, outside: OutsideCopyChoice) async throws -> SyncChangeAnswer {
        try await checkpoint("makeTaskLocal", [id, outside.rawValue])
        return syncChange(id, "make-local")
    }

    func syncTaskToProject(id: String) async throws -> SyncChangeAnswer {
        try await checkpoint("syncTaskToProject", [id])
        return syncChange(id, "sync-to-project")
    }

    func changeOutsideCopy(id: String, action: OutsideCopyChoice) async throws -> SyncChangeAnswer {
        try await checkpoint("changeOutsideCopy", [id, action.rawValue])
        return syncChange(id, "outside-copy")
    }

    /// The answer's row is what the server holds now, so the list read after it serves that row
    /// too, as the real server does: every change reloads the list in the background, and with
    /// the mock's empty list that reload took the row away mid-test (2026-11-02, CI: the next
    /// `store.tasks[0]` crashed the whole unit run).
    private func syncChange(_ id: String, _ action: String) -> SyncChangeAnswer {
        let answer = syncChangeResult?(id, action) ?? SyncChangeAnswer(task: WalnutTask(
            id: id, title: id, status: "todo", phase: "TODO", priority: "none", project: "",
            dueDate: nil, createdAt: nil, updatedAt: nil, completedAt: nil, starred: nil,
            pinned: nil, tags: nil, summary: nil
        ))
        var rows = tasksResponse.tasks
        if let idx = rows.firstIndex(where: { $0.id == answer.task.id }) { rows[idx] = answer.task } else { rows.append(answer.task) }
        tasksResponse = TasksResponse(tasks: rows, syncedAt: tasksResponse.syncedAt)
        return answer
    }
}

/// Simple async gate: endpoints suspend on `wait()` until the test `open()`s.
/// Lets tests assert the optimistic (mid-flight) UI state deterministically.
final class CheckedContinuationGate: @unchecked Sendable {
    private let lock = NSLock()
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            lock.lock()
            if isOpen {
                lock.unlock()
                cont.resume()
            } else {
                waiters.append(cont)
                lock.unlock()
            }
        }
    }

    func open() {
        lock.lock()
        isOpen = true
        let pending = waiters
        waiters = []
        lock.unlock()
        for waiter in pending { waiter.resume() }
    }
}
