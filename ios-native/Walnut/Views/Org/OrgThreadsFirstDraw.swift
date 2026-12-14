import Foundation

/// The Threads list's first draw, a few cards a frame (2026-12-14, measured on a copy of a heavy
/// list: 36 open cards laid out in one frame held the screen on "Loading threads…" for about 2 s;
/// the first 10 alone took 83 ms). The first draw that has cards to show lays out only the first
/// `firstBatch` in display order, then `batch` more each frame until every card is in; from then
/// on the list draws whole, as before. Group heads, counts and folds draw normally; only the cards
/// past the reach wait. The list is a plain stack on purpose (`OrgThreadsView.content`), so this
/// is how its first frame stays small.
///
/// A card drawn once stays drawn while the rest come in, even when the order changes under the fill
/// (a fold an approval opens above, a push adding a card on top): a card that left the stack would
/// lose what it holds (an open conversation, a reply box). A card the page was opened on (a push, a
/// link, a parent line) is always reached, with `pastFocus` more after it, so its reveal finds it
/// and can bring it to the top.
///
/// The cards the feed keeper (`OrgThreadFeedHold.arrange`) and the leave book see are the whole
/// list: this only limits what the stack lays out, never what the list holds.
struct OrgThreadsFirstDraw: Equatable {
    /// About one screen of cards.
    static let firstBatch = 6
    /// The cards each later frame adds.
    static let batch = 3
    /// The cards drawn past the one the page was opened on: about a screen, so a jump to it with
    /// the anchor at the top has the room below to land there.
    static let pastFocus = 6
    /// The wait between two batches: one frame, so each batch lays out in a frame of its own.
    static let frameGap: Duration = .milliseconds(16)

    /// How many cards in display order the next draw reaches; nil once the list was drawn whole
    /// (it stays whole: a later read, an Acknowledge, a fold opened draw every card at once).
    private(set) var limit: Int? = Self.firstBatch
    /// The cards an earlier frame of the fill drew: they draw on every later frame.
    private(set) var drawn: Set<String> = []
    /// The probe's steps already noted (`noteStep`).
    private var firstNoted = false
    private var wholeNoted = false

    var whole: Bool { limit == nil }

    /// One draw of the list: which cards it lays out.
    struct Draw: Equatable {
        /// The cards that draw; nil: every card.
        let only: Set<String>?
        /// How many cards (display order, each counted once) this draw reaches, of `total`.
        let reach: Int
        let total: Int
        /// Whether the list drew whole when this draw was made.
        let whole: Bool

        func shows(_ id: String) -> Bool { only?.contains(id) ?? true }
        /// A fill frame waits on this draw: the list is not whole and has cards to show.
        var fills: Bool { !whole && total > 0 }
    }

    /// The cards of `ids` (display order; a card drawn twice, Watching's copy, counts once) that a
    /// draw reaching `limit` lays out: the first `limit`, at least through `focus` and `pastFocus`
    /// more, and every card in `drawn`. Nil `limit` (drawn whole): every card. Pure.
    static func draw(_ ids: [String], focus: String?, limit: Int?, drawn: Set<String> = []) -> Draw {
        guard let limit else { return Draw(only: nil, reach: ids.count, total: ids.count, whole: true) }
        var order: [String] = []
        var seen = Set<String>()
        for id in ids where seen.insert(id).inserted { order.append(id) }
        var reach = max(0, limit)
        if let focus, let at = order.firstIndex(of: focus) { reach = max(reach, at + 1 + pastFocus) }
        let only = drawn.intersection(seen).union(order.prefix(reach))
        guard only.count < order.count else { return Draw(only: nil, reach: order.count, total: order.count, whole: false) }
        return Draw(only: only, reach: min(reach, order.count), total: order.count, whole: false)
    }

    func draw(_ ids: [String], focus: String?) -> Draw { Self.draw(ids, focus: focus, limit: limit, drawn: drawn) }

    /// The frame after draw `d`: what it drew stays, the next `batch` past where it reached come in,
    /// or the list is whole once that is every card. A draw with no card to show spends nothing: the
    /// first batch waits for the first draw that has cards (a read after an empty copy).
    mutating func grow(after d: Draw) {
        guard limit != nil, d.total > 0 else { return }
        let next = d.reach + Self.batch
        if d.only == nil || next >= d.total { drawWhole(); return }
        drawn.formUnion(d.only ?? [])
        limit = next
    }

    /// Every card now (his jump to a card the fill has not reached yet).
    mutating func drawWhole() {
        limit = nil
        drawn = []
    }

    /// The probe's step for the draw `d` just made, once each: "firstBatch" (the first draw with
    /// cards to show), then "wholeList".
    mutating func noteStep(_ d: Draw) -> String? {
        if !firstNoted, d.total > 0 { firstNoted = true; return "firstBatch" }
        if whole, firstNoted, !wholeNoted { wholeNoted = true; return "wholeList" }
        return nil
    }

    /// Every card the list draws, in the order it draws them: each group in `OrgThreadGroupFolds.drawOrder`,
    /// its cards (`cards`) while it is open (`isOpen`). What the batches count in. Pure.
    static func order(foldsOn: Bool, isOpen: (String) -> Bool, cards: (String) -> [String]) -> [String] {
        OrgThreadGroupFolds.drawOrder(on: foldsOn).flatMap { isOpen($0) ? cards($0) : [] }
    }
}

extension OrgThreadGroupFolds {
    /// The page's groups top to bottom, one list for every place that walks them (the stack, the
    /// feed keeper, the first draw), so they never disagree. The switch on: Needs you, To review,
    /// Watching, the folds, Pending triage last (2026-12-06). Off: Pending triage, Watching, Needs
    /// you, To review, the folds.
    static func drawOrder(on: Bool) -> [String] {
        let folds = OrgThreadRevealModel.Fold.allCases.map(\.rawValue)
        return on ? [needs, read, watching] + folds + [triage] : [triage, watching, needs, read] + folds
    }
}
