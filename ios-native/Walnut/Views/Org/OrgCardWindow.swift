import SwiftUI
import UIKit

/// Only what is near his screen in the Threads list is built; every other card, and every other
/// conversation of a card, is an empty space of the height it was laid out at (2026-12-23, measured on
/// his own lists of 41,000 to 82,000 points: SwiftUI went over the whole list's views at every frame he
/// scrolled, more than half of the main thread's time, and stopped for up to 1.4 s whenever the list
/// was read again, with our own code a few percent of it).
///
/// The list stays a plain stack: everything is laid out once, so its height is known and nothing he sees
/// moves when it goes or comes back. A card comes back in small pieces, a frame each, well before he
/// reaches it. A card he touched is never taken away: what he opened, wrote or spoke into it lives in
/// its views. A reader that walks the list by itself (VoiceOver, Switch Control) has everything there.
@MainActor
final class OrgCardWindow {
    /// One card's or one conversation's place: `blank` is the height of the empty space standing for
    /// it, nil while it is built.
    @MainActor @Observable
    final class Slot {
        fileprivate(set) var blank: CGFloat?
        @ObservationIgnored fileprivate let thread: String
        /// The card this is a conversation of; nil for a card.
        @ObservationIgnored fileprivate let card: String?
        /// The view drawing it. A card that goes to another group is drawn by a new view while its old
        /// one leaves: only the newer one is heard. Gone with its view, whatever SwiftUI says of it (a
        /// page behind another tab disappears and is still laid out: 2026-12-23 review).
        @ObservationIgnored fileprivate weak var view: Visit?
        @ObservationIgnored fileprivate var frame: CGRect?
        /// What it showed when it was last in the list.
        @ObservationIgnored fileprivate var shown: (any Equatable)?
        /// Built again only to be measured: what it shows changed while it was away.
        @ObservationIgnored fileprivate var stale = false
        /// Its view draws it whatever its place (a card's head, a box he writes in): nothing here to take away or bring back.
        @ObservationIgnored fileprivate var held = false
        /// `blank` is a guess: it was never laid out.
        @ObservationIgnored fileprivate var guess = false
        /// When it was first built from such a guess: its conversations, new with it, start as guesses too.
        @ObservationIgnored fileprivate var opened: Date?
        /// A conversation's top in its card, from when the card became a space.
        @ObservationIgnored fileprivate var within: CGFloat?
        fileprivate init(thread: String, card: String?) { self.thread = thread; self.card = card }
    }

    /// One view's stay in the list: as old as the view.
    final class Visit {
        @MainActor private static var count = 0
        @MainActor fileprivate lazy var n: Int = { Self.count += 1; return Self.count }()
        nonisolated init() {}
    }

    /// The page is scrolling itself to a card (a push, a dot): until it stands there only what he sees
    /// is built, as nothing holds the screen meanwhile and what grows above would push the card away.
    var isPaging: () -> Bool = { false }
    /// A conversation above what he sees took `by` more than the height it stood at, in card `card`: the
    /// list's keeper holds the screen by whole cards, and this one may be all he sees.
    var grewAbove: (_ card: String, _ by: CGFloat) -> Void = { _, _ in }
    /// How much of what he sees something that stands over the list's top covers (the lighter page's pinned heading).
    var covered: CGFloat = 0

    /// The list leaves the screen: where he is in it can still be read (`place`).
    var leaves: () -> Void = {}

    /// Built this many screens past what he sees: more while the list is still, so his next scroll meets
    /// what is there already, and only what he is about to reach while it moves. Taken away past
    /// `dropScreens`: the room between keeps what is at the edge from coming and going. Quick flings one
    /// after another pass ten screens a second, and 1.5 of them were not enough to build a card in: he
    /// saw it empty (2026-12-23). So the way he goes, it builds as far as he gets in `lead` seconds.
    nonisolated static let stillScreens: CGFloat = 5
    nonisolated static let movingScreens: CGFloat = 1.5
    nonisolated static let dropScreens: CGFloat = 7
    nonisolated static let lead: TimeInterval = 0.4
    /// How long after its last move the list is still.
    nonisolated static let stillAfter: TimeInterval = 0.12
    /// The height taken for what was never laid out (a page just opened: only its first cards and what
    /// is near them are, `opens`), until it is.
    nonisolated static let cardGuess: CGFloat = 900
    nonisolated static let boxGuess: CGFloat = 260
    /// The cards a page just opened lays out at once.
    nonisolated static let opensWith = 2
    /// How far he scrolls before the list is looked over again.
    nonisolated static let step: CGFloat = 40
    /// What is this close to his screen, or `soon` seconds from it, is built at once; the rest one a frame.
    nonisolated static let soonScreens: CGFloat = 0.25
    nonisolated static let soon: TimeInterval = 0.05

    private var slots: [String: Slot] = [:]
    /// The cards he touched: always built from then on.
    private(set) var touched: Set<String> = []
    private var lookedAt: CGFloat?
    private var movedAt = Date.distantPast
    /// Points a second he scrolls at, toward the list's end above 0.
    private var speed: CGFloat = 0
    private var movedTo: CGFloat?
    /// The page is opening on cards it never laid out: they start as guessed spaces (the feed keeper,
    /// `OrgThreadFeedHold`, holds what he sees as they take their own heights). Off without it.
    var opens = false
    private var next: Task<Void, Never>?
    /// How his scrolls went, a line of numbers each in the app's log.
    private(set) lazy var record: OrgScrollRecord = {
        let r = OrgScrollRecord()
        r.showsEmpty = { [weak self] in self?.showsHole == true }
        r.list = { [weak self] in
            guard let self else { return .init() }
            let cards = slots.values.filter { $0.card == nil && $0.view != nil }.count
            return .init(cards: cards, screens: scroll.map { Double($0.contentSize.height / max(1, $0.bounds.height)) } ?? 0)
        }
        return r
    }()
    /// The width and text size the heights were laid out at: on another, everything is laid out again.
    private var measuredAt: (width: CGFloat, text: UIContentSizeCategory)?
    weak var scroll: UIScrollView? {
        didSet {
            OrgThreadsPerf.watch(self)
            if scroll !== oldValue { lookSoon() }
        }
    }

    static var on: Bool {
        #if DEBUG
        if UserDefaults.standard.object(forKey: "walnut.debugCardWindow") != nil { return UserDefaults.standard.bool(forKey: "walnut.debugCardWindow") }
        #endif
        return true
    }

    /// The place of `key`, a card of `thread` or (`card`) one of its conversations, showing `shows`,
    /// for the view `view`. One that was here before with the same words starts as it was left: its
    /// empty space, unless it is near what he sees. A new one may start as a guessed space, `held` never.
    func slot<V: Equatable>(_ key: String, thread: String, shows: V, card: String? = nil, view: Visit, held: Bool = false) -> Slot {
        let n = view.n
        guard let s = slots[key] else {
            let s = Slot(thread: thread, card: card)
            s.view = view
            s.held = held
            if Self.on, !held, !touched.contains(thread) { s.blank = guessed(card); s.guess = s.blank != nil }
            slots[key] = s
            return s
        }
        if let now = s.view, now !== view, now.n > n { return s }
        s.held = held
        if s.view === view { return s }
        s.view = view
        s.frame = nil
        s.stale = false
        if s.blank != nil, !s.guess, s.shown as? V != shows || touched.contains(thread) { s.blank = nil }
        return s
    }

    /// The space a new place starts as: a card (`card` nil) while the page opens, past the first ones; a
    /// conversation of a card that started so itself. Nil: it is laid out at once.
    private func guessed(_ card: String?) -> CGFloat? {
        guard let card else { return opens && slots.count >= Self.opensWith ? Self.cardGuess : nil }
        return slots[card]?.opened.map { Date().timeIntervalSince($0) < 1 } == true ? Self.boxGuess : nil
    }

    /// How far `frame` is from what he sees, in screens (0: in it). Pure.
    nonisolated static func screens(_ frame: CGRect, from view: ClosedRange<CGFloat>) -> CGFloat {
        let height = max(1, view.upperBound - view.lowerBound)
        return max(0, view.lowerBound - frame.maxY, frame.minY - view.upperBound) / height
    }

    /// What one look does: `build` of the empty spaces and `drop` of the built ones, by how many
    /// screens away each is. Everything close at once, else the nearest one alone; what is far goes
    /// two at a time and only when nothing is to be built. `reach`: how far it builds. `close`: what is
    /// close. `more`: another look is needed. Pure.
    nonisolated static func plan(blank: [(key: String, away: CGFloat)], built: [(key: String, away: CGFloat)], reach: CGFloat, close: CGFloat = soonScreens) -> (build: [String], drop: [String], more: Bool) {
        let due = blank.filter { $0.away <= reach }.sorted { $0.away < $1.away }
        let soon = due.filter { $0.away <= close }
        let build = soon.isEmpty ? Array(due.prefix(1)) : soon
        if !build.isEmpty { return (build.map(\.key), [], true) }
        let far = built.filter { $0.away > dropScreens }.sorted { $0.away > $1.away }
        return ([], far.prefix(2).map(\.key), far.count > 2)
    }

    /// How many screens past what he sees it builds, the way he goes (`ahead`) and behind him, at `speed`
    /// points a second over a screen of `height`; nil: the list is still. Pure.
    nonisolated static func reach(_ speed: CGFloat?, height: CGFloat) -> (ahead: CGFloat, behind: CGFloat, close: CGFloat) {
        guard let speed else { return (stillScreens, stillScreens, soonScreens) }
        let screens = abs(speed) / max(1, height)
        return (min(stillScreens, max(movingScreens, screens * lead)), movingScreens, min(1, max(soonScreens, screens * soon)))
    }

    func laidOut(_ slot: Slot, by view: Visit, frame: CGRect, shows: some Equatable) {
        guard slot.view === view else { return }
        let before = slot.frame
        slot.frame = frame
        if slot.blank == nil {
            slot.shown = shows
            slot.guess = false
            // Its guess, or the height it had till its words changed (a title that came): what he reads stays.
            if let card = slot.card, let before, before.height != frame.height, let top = seen?.lowerBound, before.maxY <= top + covered {
                grewAbove(card, frame.height - before.height)
            }
        }
        lookSoon()
        moved()
    }

    /// A card or a conversation was laid out somewhere else.
    var moved: () -> Void = {}

    /// The part of the list the bars leave him.
    var seen: ClosedRange<CGFloat>? {
        guard let s = scroll else { return nil }
        let top = s.contentOffset.y + s.adjustedContentInset.top
        return top...max(top, s.contentOffset.y + s.bounds.height - s.adjustedContentInset.bottom)
    }

    /// Where the card or the conversation `key` stands now, built or its empty space. Nil: it is not in the list, or its card
    /// is an empty space, in which its conversations have no place of their own.
    func frame(of key: String) -> CGRect? {
        guard let s = slots[key], s.view != nil, let f = s.frame, f.height > 0, s.card.flatMap({ slots[$0]?.blank }) == nil else { return nil }
        return f
    }

    /// What it shows changed while it was away: built once more for its new height.
    func changed(_ slot: Slot) {
        guard slot.blank != nil, !slot.guess else { return }
        OrgThreadsPerf.count(.changed)
        slot.stale = true
        slot.blank = nil
        lookSoon()
    }

    /// The view moved. Cheap when it moved little.
    func scrolled() {
        guard let scroll else { return }
        let y = scroll.contentOffset.y
        record.moved(scroll)
        let now = Date(), took = now.timeIntervalSince(movedAt)
        let v = movedTo.map { (y - $0) / max(took, 1.0 / 120) } ?? 0
        // Up at once, down slowly: between two flings he is as good as on his way.
        speed = took > 0.3 ? 0 : v * speed < 0 || abs(v) > abs(speed) ? v : speed * 0.9 + v * 0.1
        movedAt = now
        movedTo = y
        // Once it is still it looks further (a move says nothing when it ends).
        lookSoon()
        if let l = lookedAt, abs(y - l) < Self.step { return }
        look()
    }

    /// The list's keeper moved the scroll by `dy` as rows above changed height: he did not.
    func shifted(by dy: CGFloat) {
        movedTo? += dy
        record.shifted(by: dy)
    }

    /// Another look is on its way (the unit tests wait for none).
    var isLooking: Bool { next != nil }

    /// Looks the list over a frame from now, once however many asked.
    fileprivate func lookSoon() {
        guard next == nil else { return }
        next = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(12))
            self?.next = nil
            self?.look()
        }
    }

    private func look() {
        guard let s = scroll, s.window != nil, s.bounds.height > 0 else { return }
        let y = s.contentOffset.y
        lookedAt = y
        let measure = (width: s.bounds.width, text: s.traitCollection.preferredContentSizeCategory)
        if let m = measuredAt, abs(m.width - measure.width) > 1 || m.text != measure.text {
            OrgThreadsPerf.count(.remeasured)
            for slot in slots.values where slot.blank != nil { slot.stale = true; slot.blank = nil }
        }
        measuredAt = measure
        let whole = !Self.on || UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
        let paging = isPaging()
        // While it scrolls itself, what only touches the edge he reads from is not seen: the card above
        // the one it goes to ends there.
        let view = paging ? seen.map { ($0.lowerBound + 1)...max($0.lowerBound + 1, $0.upperBound - 1) } ?? y...y : y...(y + s.bounds.height)
        var blank: [(key: String, away: CGFloat)] = [], built: [(key: String, away: CGFloat)] = []
        var again = false
        let moving = s.isTracking || s.isDecelerating || isMoving
        let reach = Self.reach(moving ? speed : nil, height: view.upperBound - view.lowerBound)
        for (key, slot) in slots {
            if slot.view == nil {
                // Out of the list with its card or its group: it comes back as its space.
                if !whole, slot.blank == nil, let h = slot.frame?.height, h > 0, !touched.contains(slot.thread) { slot.blank = h }
                slot.frame = nil
                continue
            }
            guard let frame = slot.frame else { continue }
            // Its card is a space: nothing of it is there to build.
            if let card = slot.card, slots[card]?.blank != nil { continue }
            if whole || slot.held || touched.contains(slot.thread) {
                if slot.blank != nil { slot.blank = nil }
            } else if slot.blank != nil {
                let away = Self.screens(frame, from: view)
                let ahead = (frame.midY > view.lowerBound) == (speed >= 0)
                if away <= (ahead ? reach.ahead : reach.behind) { blank.append((key, away)) }
            } else if slot.stale {
                // Laid out in the frame it was built in; from the next look on it may go again.
                slot.stale = false
                again = true
            } else if frame.height > 0 {
                built.append((key, Self.screens(frame, from: view)))
            }
        }
        let plan = paging ? (build: blank.filter { $0.away == 0 }.map(\.key), drop: [], more: true)
            : Self.plan(blank: blank, built: built, reach: Self.stillScreens, close: reach.close)
        if !plan.build.isEmpty { OrgHisScroll.builds += 1 }
        for key in plan.build {
            OrgThreadsPerf.count(key.contains("\n") ? .builtBox : .builtCard)
            OrgThreadsPerf.step(key.contains("\n") ? "box" : "card")
            if let slot = slots[key] {
                if slot.guess, slot.card == nil { slot.opened = Date() }
                slot.blank = nil
                // What he is about to see of it comes with it: a look later it would show empty.
                if slot.card == nil, let top = slot.frame?.minY {
                    for part in slots.values where part.card == key {
                        // (Not one never laid out: it says how much it grew only once it stood in the list as a guess.)
                        guard !part.guess, let h = part.blank, let y = part.within else { continue }
                        if Self.screens(CGRect(x: 0, y: top + y, width: 1, height: h), from: view) <= reach.close { part.blank = nil }
                    }
                }
            }
        }
        for key in plan.drop {
            OrgThreadsPerf.count(.dropped)
            guard let slot = slots[key], let h = slot.frame?.height, h > 0 else { continue }
            slot.blank = h
            // Its conversations go with it, and come back one by one.
            if slot.card == nil {
                for part in slots.values where part.card == key {
                    guard let f = part.frame, f.height > 0 else { continue }
                    if let top = slot.frame?.minY { part.within = f.minY - top }
                    if part.blank == nil, !part.held { part.blank = f.height }
                }
            }
        }
        if plan.more || again || moving { lookSoon() }
    }

    /// The list moved a moment ago.
    var isMoving: Bool { Date().timeIntervalSince(movedAt) < Self.stillAfter }
    /// An empty space shows where a card or a conversation belongs (`OrgScrollRecord`).
    var showsHole: Bool {
        guard let seen else { return false }
        return slots.values.contains { slot in
            guard slot.view != nil, slot.blank != nil, let f = slot.frame, slot.card.flatMap({ slots[$0]?.blank }) == nil else { return false }
            return min(f.maxY, seen.upperBound) - max(f.minY, seen.lowerBound) > 40
        }
    }

    /// Where he is in the list, by the cards and conversations around it; nil before it was laid out.
    var place: OrgListPlace? {
        seen.map { seen in
            OrgListPlace.of(slots.compactMap { key, s in
                guard let f = s.frame, s.card.flatMap({ slots[$0]?.blank }) == nil else { return nil }
                return .init(key: key, thread: s.thread, card: s.card, frame: f)
            }, seen: seen)
        }
    }
    /// Conversations folded in one line: which, and where that line is.
    struct Line: Equatable { let keys: [String]; let frame: CGRect }
    private var lines: [String: Line] = [:]
    /// The line `id` of card `card` was laid out (nil: it is gone).
    func laidOut(line id: String, card: String, _ line: Line?) { lines["\(card)\n\(id)"] = line }

    /// Where `row` of a kept place is now.
    func find(_ row: OrgListPlace.Row) -> OrgListPlace.Found {
        if let card = row.card {
            guard let c = slots[card], c.view != nil else { return .gone }
            // Built, but not laid out yet, its conversations have no place either.
            if c.blank != nil || c.guess || c.frame == nil { return c.frame.map { .inside($0) } ?? .gone }
        }
        if let s = slots[row.key], s.view != nil, let f = s.frame, f.height > 0 { return .at(f) }
        let folded = lines.first { $0.key.hasPrefix("\(row.card ?? "")\n") && $0.value.keys.contains { "\(row.card ?? "")\n\($0)" == row.key } }
        return folded.map { .at($0.value.frame) } ?? .gone
    }
    /// The content that stands at the top of what he sees once he is at `place`; nil: nothing of it is there.
    func at(_ place: OrgListPlace) -> CGFloat? { place.y(find)?.y }
    /// The scroll offset that puts the content at `y` there, never past the list's ends.
    func offset(_ y: CGFloat) -> CGFloat {
        guard let s = scroll else { return y }
        let inset = s.adjustedContentInset
        return max(-inset.top, min(y - inset.top, s.contentSize.height + inset.bottom - s.bounds.height))
    }
    /// Moves the list to `place`. True: it stood there already.
    func move(to place: OrgListPlace) -> Bool {
        guard let s = scroll, s.window != nil, let to = place.y(find) else { return false }
        let y = offset(to.y)
        guard abs(y - s.contentOffset.y) > 0.5 else { return to.there }
        s.contentOffset.y = y
        return false
    }

    /// The card of thread `id` was brought to him: built from now on, as one he touched.
    func keep(_ id: String) {
        guard touched.insert(id).inserted else { return }
        lookSoon()
    }

    /// He touched the list at `y` of its content: the card there keeps its views from now on.
    func touch(at y: CGFloat) {
        for slot in slots.values where slot.frame.map({ $0.minY <= y && y <= $0.maxY }) == true { keep(slot.thread) }
    }
}

extension EnvironmentValues {
    /// The list that builds only what is near his screen; nil anywhere else, where a card is whole.
    @Entry var orgCardWindow: OrgCardWindow? = nil
    /// The card's own key in it (a card drawn twice, Watching's copy, has two).
    @Entry var orgCardWindowKey: String = ""
}

/// As wide as it is told, whatever its content takes: one card a third of a point wider than the screen
/// made the whole list that wide, and every card was laid out again each time it came or went.
struct OrgOwnWidth: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(proposal) ?? .zero
        guard let width = proposal.width, width.isFinite else { return size }
        return CGSize(width: width, height: size.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // Never told a height: a hair less than its words take cut a line with an ellipsis (2026-12-23).
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

/// A card, or one conversation in it, or the empty space that stands for it (`OrgCardWindow`).
/// `shows`: what its height comes from. `held`: built whatever its place (a card being revealed, one
/// leaving, words being written).
struct OrgWindowed<Shows: Equatable, Content: View>: View {
    let window: OrgCardWindow?
    let key: String
    let thread: String
    let shows: Shows
    let held: Bool
    let identifier: String
    /// The card this is a conversation of; nil for a card.
    var card: String? = nil
    @ViewBuilder let content: () -> Content
    @State private var visit = OrgCardWindow.Visit()

    var body: some View {
        if let window {
            let slot = window.slot(key, thread: thread, shows: shows, card: card, view: visit, held: held)
            Group {
                if let height = slot.blank, !held {
                    Color.clear
                        .frame(maxWidth: .infinity)
                        .frame(height: height)
                        .accessibilityElement()
                        .accessibilityIdentifier(identifier)
                        .onChange(of: shows) { _, _ in window.changed(slot) }
                } else {
                    OrgOwnWidth { content().environment(\.orgCardWindowKey, key) }
                }
            }
            .transition(.identity)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(OrgThreadFeedHold.space)) } action: { window.laidOut(slot, by: visit, frame: $0, shows: shows) }
        } else {
            content()
        }
    }
}

/// Finds the scroll view the cards are in and sees his touches on it, taking none.
struct OrgCardWindowProbe: UIViewRepresentable {
    let window: OrgCardWindow

    func makeUIView(context: Context) -> Probe { Probe(cards: window) }
    func updateUIView(_ view: Probe, context: Context) { view.cards = window }

    final class Probe: UIView {
        weak var cards: OrgCardWindow?
        private let touches = Touches()

        init(cards: OrgCardWindow) {
            self.cards = cards
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        @objc private func readerChanged() { cards?.lookSoon() }
        /// He writes in a card, however he came to its field (a keyboard's Tab and Voice Control touch nothing).
        @objc private func began(_ n: Notification) {
            guard let field = n.object as? UIView, let scroll = cards?.scroll, field.isDescendant(of: scroll) else { return }
            cards?.touch(at: field.convert(field.bounds, to: scroll).midY)
        }

        override func willMove(toWindow new: UIWindow?) {
            super.willMove(toWindow: new)
            if new == nil, window != nil { cards?.leaves() }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            var v = superview
            while let s = v, !(s is UIScrollView) { v = s.superview }
            touches.view?.removeGestureRecognizer(touches)
            guard window != nil, let scroll = v as? UIScrollView else { return }
            cards?.scroll = scroll
            cards?.lookSoon()
            touches.onTouch = { [weak self, weak scroll] t in
                guard let scroll else { return }
                self?.cards?.touch(at: t.location(in: scroll).y)
            }
            scroll.addGestureRecognizer(touches)
            // A reader turned on while the page stands still has every card at once.
            NotificationCenter.default.removeObserver(self)
            for name in [UIAccessibility.voiceOverStatusDidChangeNotification, UIAccessibility.switchControlStatusDidChangeNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(readerChanged), name: name, object: nil)
            }
            for name in [UITextView.textDidBeginEditingNotification, UITextField.textDidBeginEditingNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(began), name: name, object: nil)
            }
        }
    }

    /// A press that did not scroll the list: not the finger that stops a glide, nor one that rests and
    /// then scrolls. It never recognizes, so it takes no touch from anything under it.
    final class Touches: UIGestureRecognizer, UIGestureRecognizerDelegate {
        var onTouch: ((UITouch) -> Void)?
        private var scrolls = false

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
            delegate = self
        }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            if (view as? UIScrollView)?.isDecelerating == true { scrolls = true }
        }
        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
            if (view as? UIScrollView)?.isDragging == true { scrolls = true }
        }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            if !scrolls, (view as? UIScrollView)?.isDragging != true, let t = touches.first { onTouch?(t) }
            state = .failed
        }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func reset() { scrolls = false }
    }
}
