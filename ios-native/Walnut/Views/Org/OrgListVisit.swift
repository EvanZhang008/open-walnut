import SwiftUI
import UIKit

/// What a page keeps of its Threads list while he looks at the chat (or Tasks) beside it and comes back:
/// the list is made anew then, and he finds it where he left it (2026-12-25: it stood at its top, and the
/// messages he had opened were folded). Held by the page that hosts the list, so one opened fresh starts anew.
@MainActor @Observable
final class OrgListVisit {
    /// What he opened himself in one card.
    @MainActor @Observable
    final class Card {
        /// The card itself: opened by him, folded by him, or as it comes (nil).
        var opened: Bool?
        /// Its messages (by box key) and its other folds (`Fold`).
        var open: Set<String> = []
        /// When each reply the card had as it was first drawn in this visit was said (`OrgNewsKey`).
        @ObservationIgnored private var first: Set<String>?
        func drawnWith(_ t: OrgThread) -> Set<String> {
            if first == nil { first = OrgHadOnScreen.said(t) }
            return first ?? []
        }
        nonisolated init() {}

        subscript(_ fold: Fold) -> Bool {
            get { open.contains(fold.rawValue) }
            set { if newValue { open.insert(fold.rawValue) } else { open.remove(fold.rawValue) } }
        }
        /// A line of messages is open when he opened it or any message now in it.
        func isOpen(_ run: [String]) -> Bool { !open.isDisjoint(with: run) }
        func set(_ run: [String], open on: Bool) { if on { open.formUnion(run) } else { open.subtract(run) } }
    }
    /// No box has these keys.
    enum Fold: String { case conversation = "\nconversation", chips = "\nchips", description = "\ndescription" }

    /// The groups opened for this visit only ("<node>/<group>").
    var folds: Set<String> = []
    /// His sends the page has taken in, each once (`ThreadsOnlyView`).
    @ObservationIgnored var launched: Set<UUID> = []
    @ObservationIgnored private var cards: [String: Card] = [:]
    /// Where he left the list of each node.
    @ObservationIgnored private var places: [String: OrgListPlace] = [:]
    @ObservationIgnored private var returning = false
    /// What moves the list by itself now.
    @ObservationIgnored let ride = OrgListRide()

    nonisolated init() {}

    /// The card drawn in row `key` (its thread id; a copy, "<group>|<thread id>").
    func card(_ key: String) -> Card {
        if let c = cards[key] { return c }
        let c = Card()
        cards[key] = c
        return c
    }

    /// His Clear all put these threads away.
    func putAway(_ ids: Set<String>) {
        for (key, c) in cards where ids.contains(key.split(separator: "|").last.map(String.init) ?? key) { c.opened = nil; c.open = [] }
    }
    /// The page is drawn for a thread asked for.
    func startOver(_ node: String) {
        for c in cards.values where c.opened != nil || !c.open.isEmpty { c.opened = nil; c.open = [] }
        places[node] = nil
    }

    func place(_ node: String) -> OrgListPlace? { places[node] }
    /// The list goes. One still on its way back keeps the place it was going to.
    func leaves(_ node: String, _ window: OrgCardWindow) {
        guard !returning, let p = window.place else { return }
        places[node] = p
    }

    /// The list made anew goes back to `place`, and holds it while its cards take their heights; `shown` once
    /// it stands there, and always when this ends: his own scroll, a push or a send takes over by cancelling it.
    /// `rests`: how many looks in a row it has to stand there.
    func comeBack(to place: OrgListPlace, _ window: OrgCardWindow, _ feed: OrgThreadFeedHold, rests: Int = 10, shown: () -> Void) async {
        returning = true
        defer { returning = false; shown() }
        let start = Date()
        var still = 0
        while !place.rows.isEmpty, !Task.isCancelled, still < rests, Date().timeIntervalSince(start) < 2 {
            feed.pageScrolls(0.15)
            still = window.move(to: place) && !window.showsHole ? still + 1 : 0
            if still >= 2 || Date().timeIntervalSince(start) > 0.7 { shown() }
            try? await Task.sleep(for: .milliseconds(30))
        }
    }
}

/// The one that moves a list by itself: to a card asked for, back to where he was, or to what he pressed on. A new one takes
/// over from the last, and his own finger ends it, so no two pull the list apart.
@MainActor
final class OrgListRide {
    private var task: Task<Void, Never>?
    private var ended: () -> Void = {}
    nonisolated init() {}

    var isOn: Bool { task != nil }

    /// `cut`: another took over, or he did, before it was there.
    func start(cut: @escaping () -> Void = {}, _ body: @escaping @MainActor () async -> Void) {
        stop()
        ended = cut
        task = Task { @MainActor [weak self] in
            await body()
            guard !Task.isCancelled else { return }
            self?.task = nil
            self?.ended = {}
        }
    }

    func stop() {
        guard let t = task else { return }
        task = nil
        t.cancel()
        let cut = ended
        ended = {}
        cut()
    }
}

/// Where he left a list: the messages and cards by how well each says it, each with how far under the top
/// of what he saw it stood. The first still there holds him: what was above may be one line by then.
struct OrgListPlace: Equatable {
    /// `card`: the card it is a message of; nil for a card.
    struct Row: Equatable { let key: String; let thread: String; var card: String? = nil; let top: CGFloat }
    /// Where a row is in the list made anew.
    enum Found: Equatable {
        /// Laid out: itself, or the line it is folded in.
        case at(CGRect)
        /// Its card is an empty space at `CGRect` still: it is built once he is there.
        case inside(CGRect)
        case gone
    }
    /// A card or a message as laid out, in the content's space.
    struct Laid { let key: String; let thread: String; var card: String? = nil; let frame: CGRect }
    /// Empty: he was at the list's very top.
    let rows: [Row]

    /// A message folded to its line.
    static let line: CGFloat = 44

    static func of(_ laid: [Laid], seen: ClosedRange<CGFloat>) -> OrgListPlace {
        let top = seen.lowerBound
        guard top > 1 else { return .init(rows: []) }
        let all = laid.filter { $0.frame.height > 0 }.sorted { ($0.frame.minY, $0.card == nil ? 0 : 1) < ($1.frame.minY, $1.card == nil ? 0 : 1) }
        // Those that start in sight, then the one the top edge cuts: it may come back shorter.
        let started = all.filter { $0.frame.minY >= top - 1 && $0.frame.minY < seen.upperBound - line }
        let cut = all.filter { $0.frame.minY < top - 1 && $0.frame.maxY > top + 1 }
        let below = all.filter { $0.frame.minY >= seen.upperBound - line }.prefix(6)
        let above = all.filter { $0.frame.maxY <= top + 1 }.suffix(6).reversed()
        var rows: [Row] = []
        func add(_ list: some Sequence<Laid>, _ at: (Laid) -> CGFloat) { for l in list { rows.append(Row(key: l.key, thread: l.thread, card: l.card, top: at(l))) } }
        add(started) { $0.frame.minY - top }
        add(cut.filter { $0.card != nil }) { $0.frame.minY - top }
        // Out of his sight: under the top edge, a line's room over it.
        add(below) { _ in line }
        add(cut.filter { $0.card == nil }) { _ in 0 }
        add(above) { _ in line }
        return .init(rows: rows)
    }

    /// The content that stands at the top of what he sees, for him to be where he was; nil: nothing of it is
    /// there. Not `there` yet: the card his message is in, to be built first. Only one that is gone gives way
    /// to the next.
    func y(_ find: (Row) -> Found) -> (y: CGFloat, there: Bool)? {
        for r in rows {
            switch find(r) {
            // One he was deep in and that is shorter now: its end stays in sight.
            case .at(let f): return (f.minY - max(r.top, min(0, Self.line - f.height)), true)
            case .inside(let card): return (card.minY, false)
            case .gone: continue
            }
        }
        return nil
    }
}

/// What he opened in the card this is drawn in: the page's (`OrgListVisit`), or this view's own outside a list.
@propertyWrapper
struct OrgOpened: DynamicProperty {
    @Environment(\.orgListVisit) private var visit
    @Environment(\.orgFeedRow) private var row
    @State private var own = OrgListVisit.Card()

    init() {}
    @MainActor var wrappedValue: OrgListVisit.Card { row.flatMap { visit?.card($0) } ?? own }
}

extension EnvironmentValues {
    @Entry var orgListVisit: OrgListVisit? = nil
}
