import SwiftUI

/// A thread card draws again only when what it shows changed (2026-12-09: on a heavy page every
/// redraw of the list ran every card's body, its boxes and their Markdown, so each tap and each
/// read that landed waited on all of them). The list wraps each card in `.equatable()`; this
/// compares every input but the actions, and of the whole list only what the card shows from it
/// (see the end of `==`). An action captures only inputs compared here (the thread,
/// its stay, the node's chat) and the list's own state, which it reads live, so a card kept from
/// an earlier draw acts as a fresh one would. Whether an optional action is there is compared.
/// What a card reads itself (its environment, the stores it observes) still redraws it.
/// tests/web/ios-thread-card-equatable-guard.test.ts fails on a stored property left out of both.
extension OrgThreadCard: Equatable {
    /// The actions, never compared (the guard reads this list).
    static let actions = [
        "onOpenParent", "onUndoChange", "onAckUndo", "onClearAll", "onDescribe", "onEdit", "onCardAck", "onOpenTask", "onFollowUp",
        "onBoxFollowUp", "onPick", "onWhole", "lightDoes",
    ]
    /// Inputs compared by what the card shows from them, never whole (the guard reads this list):
    /// of the whole list, the titles it names (`followsTitle`, `mergedTitle`).
    static let comparedByWhatItShows = ["all"]

    static func == (a: Self, b: Self) -> Bool {
        guard a.thread == b.thread, a.shared == b.shared, a.name == b.name, a.now == b.now,
              a.snoozed == b.snoozed, a.busy == b.busy, a.canFollowUp == b.canFollowUp,
              a.opensAt == b.opensAt, a.compact == b.compact, a.followUpSentAt == b.followUpSentAt, a.sent == b.sent,
              a.followUpKey == b.followUpKey, a.nodeTaskId == b.nodeTaskId, a.nodeSessionId == b.nodeSessionId,
              a.nodeSessionPlace == b.nodeSessionPlace, a.approvals == b.approvals
        else { return false }
        guard a.highlighted == b.highlighted, a.highlightFocus == b.highlightFocus, a.testMarked == b.testMarked,
              a.refused == b.refused, a.refusedWords == b.refusedWords, a.keptHere == b.keptHere, a.parent == b.parent,
              (a.onOpenParent == nil) == (b.onOpenParent == nil),
              (a.onCardAck == nil) == (b.onCardAck == nil), (a.onClearAll == nil) == (b.onClearAll == nil), a.undoneChange == b.undoneChange
        else { return false }
        guard a.ackStayed == b.ackStayed, a.ackStayedBoxes == b.ackStayedBoxes, a.ackFadingBoxes == b.ackFadingBoxes,
              a.ackFollowedBoxes == b.ackFollowedBoxes,
              a.ackChoseWord == b.ackChoseWord, a.ackSnoozedWord == b.ackSnoozedWord, a.ackChoseBoxWord == b.ackChoseBoxWord, a.decisionAck == b.decisionAck,
              a.ackUndoCard == b.ackUndoCard, a.ackUndoBoxes == b.ackUndoBoxes, a.light == b.light
        else { return false }
        // From the whole list a card shows only the titles it names (its approvals come worked out
        // by the list): never the list itself, or any thread's change would draw every card again.
        return a.followsTitle == b.followsTitle && a.mergedTitle == b.mergedTitle
    }

    /// The title of the thread it asks again about (`follows`), as the list has it.
    private var followsTitle: String? { thread.follows.flatMap { id in all.first { $0.id == id }?.title } }
    /// The title of the thread it was merged into, as the list has it.
    private var mergedTitle: String? { thread.mergedInto.flatMap { m in all.first { $0.id == m.id }?.title } }
}

/// A card's boxes and entries, worked out once for the thread as drawn and kept until any input
/// changes (2026-12-09: a card's body asked for its boxes about seven times, each a full pass over
/// its messages). A plain object in the card's state: keeping a value redraws nothing.
final class OrgThreadCardMemo {
    struct BoxesKey: Equatable {
        let thread: OrgThread
        let shared: Set<String>
        let now: Date
        let decision: Bool
        let bodyless: Bool
        var byReply = false
        var sent: [OrgThreadSent] = []
        /// A question put aside stands as itself (the lighter page).
        var aside = false
        /// The server lists no words that no reply records (`OrgThreadReads.unlisted`).
        var unlisted = false
        /// The holding rule's moments, which the pass reads (`OrgHoldingAck`).
        var holding = OrgHoldingAck.since
        var heldFrom = OrgHoldingAck.readFrom
    }
    struct EntriesKey: Equatable {
        let thread: OrgThread
        let shared: Set<String>
        let now: Date
        var holding = OrgHoldingAck.since
        var heldFrom = OrgHoldingAck.readFrom
    }

    private var boxesFor: BoxesKey?
    private var boxesValue: OrgThreadBoxes.Boxes?
    private var entriesFor: EntriesKey?
    private var entriesValue: OrgThreadEntries.Body?

    func boxes(_ key: BoxesKey, make: () -> OrgThreadBoxes.Boxes?) -> OrgThreadBoxes.Boxes? {
        if boxesFor == key { return boxesValue }
        boxesValue = make()
        boxesFor = key
        return boxesValue
    }

    func entries(_ key: EntriesKey, make: () -> OrgThreadEntries.Body?) -> OrgThreadEntries.Body? {
        if entriesFor == key { return entriesValue }
        entriesValue = make()
        entriesFor = key
        return entriesValue
    }
}

/// What the list works out once a draw for all the cards it draws (`OrgThreadsView.content`): the
/// threads of that draw, each card's own approvals and where the node's chat runs. A plain object the
/// list keeps: setting it as it draws redraws nothing, and a card given the threads from here does not
/// follow every other thread by itself.
final class OrgThreadsDrawn {
    private(set) var all: [OrgThread] = []
    private(set) var approvals: [String: [Approval]] = [:]
    private(set) var place = OrgThreadSessionPlace()
    func set(all: [OrgThread], approvals: [String: [Approval]], place: OrgThreadSessionPlace) {
        self.all = all
        self.approvals = approvals
        self.place = place
    }
}

/// Where a node's chat runs: its folder and machine (`OrgThreadCard.nodeSessionPlace`).
struct OrgThreadSessionPlace: Equatable {
    var cwd: String? = nil
    var host: String? = nil
}
