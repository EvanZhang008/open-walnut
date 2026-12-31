import Foundation
import os

/// Moving a task in the demo: its places, the move, and the new session. It takes two looks, so its progress is seen.
enum DemoTransfers {
    struct Job {
        let taskId: String
        let host: String?
        var looks = 0
        /// The new session, made once.
        var sessionId: String?
    }
    static let jobs = OSAllocatedUnfairLock(initialState: [String: Job]())
    static func reset() { jobs.withLock { $0.removeAll() } }

    /// `-walnut.demoTransferFails`: the move is accepted and then fails, for a UI test.
    static var fails: Bool {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "walnut.demoTransferFails")
        #else
        return false
        #endif
    }
}

extension DemoServer {
    func routeTransfers(_ r: DemoRequest, _ s: [String]) -> DemoReply? {
        if s.count == 3, s[0] == "tasks", ["transfer-options", "sessions", "transfer", "move"].contains(s[2]) {
            let id = s[1]
            guard withState({ $0.taskIndex(id) }) != nil else { return .error(404, "not_found", "Task not found.") }
            switch (r.method, s[2]) {
            case ("GET", "transfer-options"):
                return .object([
                    "taskId": id, "source": ["engine": "claude", "host": "__local__"], "defaultMode": "brief",
                    "engines": [["id": "claude", "displayName": "Claude Code"], ["id": "codex", "displayName": "Codex"]],
                    "hosts": [["alias": "__local__"], ["alias": "devbox", "label": "Dev box"], ["alias": "cloud", "label": "Cloud"]],
                    "options": [["engine": "codex", "host": "cloud", "blockedReason": "Codex is not installed on Cloud"]],
                ] as [String: Any])
            case ("GET", "sessions"):
                return .object(["taskId": id, "sessions": [[String: Any]]()] as [String: Any])
            case ("POST", "transfer"):
                guard r.string("engine") != nil, let host = r.string("host") else {
                    return .error(400, "bad_request", "Pick a harness and a host.")
                }
                let job = "xf-\(withState { $0.nextID("x") })"
                DemoTransfers.jobs.withLock { $0[job] = DemoTransfers.Job(taskId: id, host: host) }
                return .object(["transferId": job, "state": "running"], status: 202)
            case ("POST", "move"):
                guard let host = r.string("host") else { return .error(400, "host_required", "Pick a host.") }
                if host == "__local__" { return .error(400, "same_host", "This task starts already on this Mac.") }
                withState { state in if let t = state.taskIndex(id) { state.tasks[t].startHost = host } }
                return .object(["state": "placed", "taskId": id, "host": host])
            default: return nil
            }
        }
        guard s.count == 2, s[0] == "transfers", r.method == "GET" else { return nil }
        let job = DemoTransfers.jobs.withLock { jobs -> DemoTransfers.Job? in
            jobs[s[1]]?.looks += 1
            return jobs[s[1]]
        }
        guard let job else { return .error(404, "transfer_not_found", "No such transfer.") }
        if job.looks < 2 { return .object(["transferId": s[1], "state": "running"], status: 202) }
        if DemoTransfers.fails { return .error(409, "host_offline", "Dev box went offline. The task stays where it is.") }
        guard let moved = job.sessionId ?? movedSession(job) else { return .error(409, "no_session", "This task has no conversation to move.") }
        DemoTransfers.jobs.withLock { $0[s[1]]?.sessionId = moved }
        return .object(["transferId": s[1], "state": "done", "switchState": "done", "sessionId": moved])
    }

    private func movedSession(_ job: DemoTransfers.Job) -> String? {
        let moved = withState { state -> String? in
            guard let t = state.taskIndex(job.taskId),
                  var copy = state.sessions.last(where: { $0.taskId == job.taskId }) else { return nil }
            copy.id = state.nextID("s")
            copy.host = job.host == "__local__" ? "" : job.host ?? ""
            copy.processStatus = "idle"
            copy.startedAt = nowISO
            copy.lastActiveAt = nowISO
            state.sessions.append(copy)
            state.tasks[t].sessionIds.append(copy.id)
            return copy.id
        }
        if let moved { publishTask(job.taskId); publishSession(moved) }
        return moved
    }
}
