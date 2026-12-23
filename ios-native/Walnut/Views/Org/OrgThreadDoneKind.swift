import Foundation

/// The two kinds of finished thread, the phone's side of the server's `src/core/org/thread-done-kind.ts`
/// (pure; pinned in `OrgThreadDoneKindTests`):
///
///   answered  the result is in and he has something to read or verify: Done, or "For your information" once
///             the finished kind has a group of its own;
///   done      finished, nothing for him to look at: the node's status line said done (`doneAt`),
///             stored as answered. With `threads_close_settled` on it counts for nothing and is drawn
///             as its own group (`OrgThreadModel.Group.finished`); with `threads_done_group` on too
///             that group is a fold of its own above Closed, else its cards sit inside Done.
///
/// The phone reads the switches off the server's experiments (`ServerClientSettings.isOn`) and hands
/// them to every rule that groups a thread, as the web hands its flags in (`setDoneKindRead`). Both
/// off, every rule reads as before.
enum OrgThreadDoneKind {
    static let closeSettledID = "threads_close_settled"
    static let doneGroupID = "threads_done_group"

    /// Done's word once the finished kind has a group of its own: the result is his to review
    /// (server thread-groups.ts TO_REVIEW_LABEL).
    /// The word for what he has to read or verify (server thread-group-label.ts FOR_INFO_LABEL; it read
    /// "To review" till 2026-12-07, when the user asked to rename it For your information).
    static let forInfoLabel = "For your information"

    /// The finished kind's switches as the server's `doneKindCounts` and `doneGroupShown` read them.
    struct Switches: Equatable {
        /// `threads_close_settled`: a done thread is its own kind, out of every count.
        var counts = false
        /// `threads_done_group`: the look, its folded group and Done's tag reading "For your information".
        var group = false

        static let off = Switches()

        init(counts: Bool = false, group: Bool = false) {
            self.counts = counts
            self.group = group
        }

        /// The switches as the server's experiments say them.
        init(_ isOn: (String) -> Bool) {
            self.init(counts: isOn(OrgThreadDoneKind.closeSettledID), group: isOn(OrgThreadDoneKind.doneGroupID))
        }

        /// The finished kind is drawn in its own folded group, and Done reads "For your information" (doneGroupShown).
        var groupShown: Bool { counts && group }
    }

    /// The node said done on it and nothing came since (no word of his, no newer summary), and no
    /// question of his is held on holding words, nor a decision of his set aside (server doneKind).
    static func doneKind(_ t: OrgThread) -> Bool {
        guard let at = t.doneAt, t.closed == nil, t.state == "answered", t.askAfterAnswer == nil else { return false }
        if t.messages.contains(where: { $0.at > at || $0.answer?.interim == true }) { return false }
        return !(t.replyAt.map { $0 > at } ?? false)
    }

    /// Its own kind now: the switch is on and the node said done on it.
    static func finished(_ t: OrgThread, _ kinds: Switches) -> Bool {
        kinds.counts && doneKind(t)
    }

    /// His list holds a done thread (the server's shownToHim of an answered one, hasThreadNews): not
    /// put aside, and something on it he has not read: its summary, or an answer or the node's first
    /// post that is not holding words nor one reply shared with another thread (`shared`, the
    /// node's `OrgThreadModel.sharedAnswers`). Else it waits, a result he already read (the server's
    /// WAIT_REASONS result_read). Read by the server's current rules (`OrgThreadEntries.exchanges`).
    static func listed(_ t: OrgThread, shared: Set<String>, now: Date) -> Bool {
        guard t.closed == nil, !OrgThreadModel.snoozedNow(t, now: now) else { return false }
        if OrgThreadEntries.descriptionUnread(t) { return true }
        return OrgThreadEntries.exchanges(t).contains { x in
            (x.answer != nil || x.opener != nil) && !x.known && !OrgThreadEntries.isInterim(x)
                && !x.messages.contains { shared.contains($0.id) }
        }
    }

    /// The card still owes him an answer: a question of his there holds only holding words. Such a
    /// card never reads finished: drawn in Done it reads "For your information" (server owesAnswer, web thread-badge.ts).
    static func owesAnswer(_ t: OrgThread) -> Bool {
        t.messages.contains { $0.answer?.interim == true }
    }

    /// Something on it is still open, an answer to him or a decision of his: its word is never Done (server neverReadsDone).
    static func neverReadsDone(_ t: OrgThread) -> Bool { OrgThreadModel.undecided(t) || owesAnswer(t) }

    /// Where the Done fold's open or closed is kept outside Threads only (the web's
    /// `usePageView('org', 'threads.showDone')`): folded at first, his tap kept.
    static let foldKey = ViewMemory.key("org", "threads.showDone")
}
