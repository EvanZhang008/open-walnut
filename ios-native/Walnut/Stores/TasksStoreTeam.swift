import Foundation

// MARK: - Leave a team (the unlink key on every row of a team)

extension TasksStore {
    /// Release a worker from its leader: the row drops its leader at once (so it leaves every team
    /// list on this phone), the PATCH runs behind, and a failure puts the leader back. The task
    /// keeps running on its own. `leaderId`: the leader the page shows, for a worker this phone
    /// has no row of. Answers nil on success, else the words to show.
    func releaseFromLeader(id: String, leaderId: String? = nil) async -> String? {
        noteUserTouched(id)
        let leader = tasks.first(where: { $0.id == id })?.parentTaskId ?? leaderId
        if let leader { releasedLeaders[id] = leader }
        if let idx = tasks.firstIndex(where: { $0.id == id }) { tasks[idx].parentTaskId = nil }
        // A feed row or a list read that predates the release comes in without its leader while
        // the PATCH is out, so the row never flashes back into the team (an edit of the same
        // task in flight keeps its own fields and gains this one).
        var held = inFlightEdits[id] ?? TaskEdit()
        held.leaveLeader = true
        inFlightEdits[id] = held
        defer {
            if var edit = inFlightEdits[id], edit.leaveLeader {
                edit.leaveLeader = false
                inFlightEdits[id] = edit.isEmpty ? nil : edit
            }
        }
        do {
            let updated = try await transport.releaseFromLeader(id: id)
            guard isActive else { return nil }
            // The server's row, with no leader whatever its projection says of the field.
            var row = updated
            row.parentTaskId = nil
            adoptRow(row)
            AppLog.info("team", "released a worker from its leader", ["taskId": id, "leaderId": leader ?? ""])
            return nil
        } catch {
            // Put the leader back, unless newer server truth already set a link of its own.
            if let leader, let idx = tasks.firstIndex(where: { $0.id == id }), tasks[idx].parentTaskId == nil {
                tasks[idx].parentTaskId = leader
            }
            releasedLeaders[id] = nil
            AppLog.warn("team", "release from leader failed", ["taskId": id, "error": String(describing: error)])
            return Self.releaseErrorText(error)
        }
    }

    /// True when this phone released `workerId` from `leaderId` and nothing since says it is back
    /// (the feed's row naming that leader again). A page clears it once it read its relations
    /// again (`forgetRelease`): from then on the server's answer is the truth.
    func wasReleased(_ workerId: String, from leaderId: String) -> Bool {
        guard releasedLeaders[workerId] == leaderId else { return false }
        return tasks.first(where: { $0.id == workerId })?.parentTaskId != leaderId
    }

    /// The page read its relations after the release: they say it now.
    func forgetRelease(_ workerId: String) { releasedLeaders[workerId] = nil }

    /// What a failed release says, one line under the list it was made from.
    static func releaseErrorText(_ error: Error) -> String {
        guard let apiError = error as? APIError else { return "Couldn't release it from its leader. Try again." }
        if apiError.isLeaderUnreachableForNow { return BridgeOfflineCopy.message(apiError) }
        if apiError.code == "not_supported_cloud" { return "Leaders and workers are changed on your Walnut computer only, not on the cloud copy." }
        if apiError.code == "not_found" { return "This task no longer exists on the server." }
        return "Couldn't release it from its leader: \(apiError.localizedDescription)"
    }
}
