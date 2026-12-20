#if DEBUG
import Foundation

extension TasksStore {
    /// A live feed's pace with no server feed (`-walnut.debugTasksTick <seconds>`, measurement
    /// builds only): every tick one task's live activity moves through the feed's own reducer, as
    /// the events feed of a busy account does (a task upsert or activity about every 1.5 s).
    /// Started once per launch; it pauses while the store is inactive (backgrounded).
    func startDebugFeedTicks() {
        let every = UserDefaults.standard.double(forKey: "walnut.debugTasksTick")
        guard every > 0, !Self.debugFeedTicking else { return }
        Self.debugFeedTicking = true
        Task { @MainActor [weak self] in
            var n = 0
            while true {
                try? await Task.sleep(for: .seconds(every))
                guard let self else { return }
                guard self.isActive, !self.tasks.isEmpty else { continue }
                n += 1
                let id = self.tasks[n % self.tasks.count].id
                let at = ISO8601DateFormatter().string(from: Date())
                self._applyFeedMutationsForTesting([.taskActivity(id: id, activity: WalnutLiveActivity(kind: "tool", tool: "Bash", since: at))])
            }
        }
    }

    private static var debugFeedTicking = false
}
#endif
