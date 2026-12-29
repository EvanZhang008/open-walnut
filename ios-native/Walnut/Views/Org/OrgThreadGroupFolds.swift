import Foundation

/// Which groups of his Threads are open, the phone's side of the web's grouping of 2026-12-06 (the
/// user: "the default is collapse", each group collapsible, Needs you (and Done) open, the rest,
/// Pending triage among them, collapsed). Every group folds under its head: Needs you (and Done)
/// start open, every other one (Watching, the folds of `OrgThreadRevealModel.Fold`, Pending triage,
/// drawn last) starts folded. His taps are kept (`Kept`); a card brought into view opens its group
/// for that visit only. A folded head carries the one unread dot while a card inside has news for
/// him (`hasNews`). Behind the web's switch `threads_fold_by_state` (2026-12-06, the lead: the web's
/// groups use it too); off, the page as before: Pending triage first, Watching, Needs you (and
/// Done) always open, only the folds below them fold. Pure.
enum OrgThreadGroupFolds {
    static let experimentID = "threads_fold_by_state"

    /// Where his taps on group heads are kept, per task: the Threads page's, and the Threads only page's own.
    static let pageKey = "org.threads.folds.", onlyKey = "threadsOnly.folds."

    static let needs = "needs"
    static let read = "read"
    static let watching = "watching"
    static let triage = "triage"

    /// The groups open until he folds them.
    static let openAtFirst: Set<String> = [needs, read]

    /// His own taps: the groups he opened, and the groups open at first that he folded.
    struct Kept: Equatable {
        var opened: Set<String> = []
        var closed: Set<String> = []
    }

    /// The groups that fold only with the switch on (off they are always open).
    static let foldOnlyWhenOn: Set<String> = [needs, read, watching, triage]

    /// Open now: opened for this visit, opened by him, or open at first and not folded by him. `on`
    /// false (the switch off): Needs you (and Done), Watching and Pending triage are always open.
    /// `oneForHim`: Needs you holds the results to read too (`OrgThreadModel.Sections`). A fold he kept
    /// while they were two groups spoke for one of them, so it folds the one only when both were folded.
    static func isOpen(_ id: String, kept: Kept, visit: Set<String>, on: Bool = true, oneForHim: Bool = false) -> Bool {
        if !on && foldOnlyWhenOn.contains(id) { return true }
        let folded = kept.closed.contains(id) && !(oneForHim && id == needs && !kept.closed.contains(read))
        return visit.contains(id) || kept.opened.contains(id) || (on && openAtFirst.contains(id) && !folded)
    }

    /// His tap: the group opens or folds, and that is what is kept.
    static func set(_ id: String, open: Bool, kept: Kept, oneForHim: Bool = false) -> Kept {
        var k = kept
        for id in oneForHim && id == needs ? [needs, read] : [id] {
            if open { k.opened.insert(id); k.closed.remove(id) } else { k.opened.remove(id); k.closed.insert(id) }
        }
        return k
    }

    /// A card has news for him: an answer or first post he has not read, or (the reply is the card)
    /// a summary he has not read on an open card. His own message waiting to be filed is none, and a
    /// card the server does not show him (`shown` false: nothing there for him, a finished kind's
    /// Done) is none whatever it holds (2026-12-06, the lead: the dot means "here is something for
    /// you"). Pure.
    static func hasNews(_ t: OrgThread, shared: Set<String>, replyIsCard: Bool) -> Bool {
        if t.shown == false { return false }
        if !OrgThreadModel.unread(t, shared: shared, replyIsCard: replyIsCard).isEmpty { return true }
        return replyIsCard && t.closed == nil && OrgThreadEntries.descriptionUnread(t)
    }

    /// The group a card on the open part of the page is drawn in (Pending triage, Needs
    /// you, Done), so bringing it into view opens that group. Nil: in a fold, or not on the page. Pure.
    static func openGroupOf(_ id: String, sections: OrgThreadModel.Sections, now: Date) -> String? {
        if sections.triage.contains(where: { $0.id == id }) { return triage }
        for g in OrgThreadModel.openGroups where OrgThreadModel.openCards(g, in: sections, now: now).contains(where: { $0.id == id }) {
            return g.rawValue
        }
        return nil
    }
}
