import CoreGraphics
import Foundation

/// A Threads list that never jumps (experiment `threads_feed_stable`, 2026-12-06, the user: new ones
/// go at the bottom, the ones on his screen are anchors nothing pushes, a red dot for what waits).
/// The phone's side of the web's `thread-groups.ts` `inEntryOrder`, `kept-order.ts` and
/// `useFeedHold.ts` (`landingOf`, `placeIn`, the dots). Pure.
///
/// - Order: the server decides each card's group and when it entered it (`OrgThread.entered`); each
///   group is drawn oldest entry first, ties by thread id. A card the phone draws in another group
///   than its key's goes last there.
/// - Within one visit a card that stays in its group keeps its place (`keptOrder`); only a card
///   entering a group is placed by the key.
/// - Where an entering card lands (R1 to R4, `landing`): it waits behind a red dot when its place is
///   in view with something he sees below it, else it lands at once.
enum OrgThreadFeed {
    static let flagID = "threads_feed_stable"

    /// The key of a card with no entry for the group it is drawn in: after every served entry.
    static let last = "\u{FFFF}"

    /// `list` by when each card entered the group it is drawn in: its key when `entered.group` is one
    /// of `groupOf` (that group's server ids; nil: any group, Pending triage), else last; ties by
    /// thread id, ascending, compared by UTF-16 code unit as JavaScript does (server inEntryOrder). Pure.
    static func inEntryOrder(_ list: [OrgThread], groupOf: (OrgThread) -> Set<String>?) -> [OrgThread] {
        func key(_ t: OrgThread) -> String {
            guard let e = t.entered else { return last }
            if let groups = groupOf(t), !groups.contains(e.group) { return last }
            return e.at
        }
        func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
        return list.map { ($0, key($0)) }
            .sorted { a, b in a.1.utf16.elementsEqual(b.1.utf16) ? less(a.0.id, b.0.id) : less(a.1, b.1) }
            .map(\.0)
    }

    /// `list` (in the key's order) with the cards of `drawn` (the order this visit drew the section
    /// in) kept in that order, each card new to it after the nearest kept card before it in `list`
    /// (first when none is) (web keptOrder). Pure.
    static func keptOrder<T: Identifiable>(_ list: [T], drawn: [T.ID]?) -> [T] where T.ID == String {
        guard let drawn, !drawn.isEmpty else { return list }
        var pos: [String: Int] = [:]
        for (i, id) in drawn.enumerated() where pos[id] == nil { pos[id] = i }
        let kept = list.filter { pos[$0.id] != nil }.sorted { pos[$0.id]! < pos[$1.id]! }
        var after: [String: [T]] = [:]
        var first: [T] = []
        var lastKept: String?
        for t in list {
            if pos[t.id] != nil { lastKept = t.id; continue }
            if let k = lastKept { after[k, default: []].append(t) } else { first.append(t) }
        }
        var out = first
        for k in kept { out.append(k); out.append(contentsOf: after[k.id] ?? []) }
        return out
    }

    // MARK: - Where an entering card lands

    enum Landing: Equatable {
        /// R1: its place is in view with something he sees below it: it waits behind a dot.
        case wait
        /// R3: its place is above the view (or before every row he sees): it lands, the screen held.
        case above
        /// R4: below the view: it lands, no mark.
        case below
        /// R2 (nothing below it in view), or nothing to measure: it lands.
        case now
    }

    /// Where a card whose place is at `y` (in the list's viewport, nil: nothing to measure) lands.
    /// `view`: the part of the viewport he sees; `rowAbove`: a row he sees ends at or above the
    /// place; `contentEnd`: where the list's rows end (web landingOf). Pure.
    static func landing(y: CGFloat?, view: ClosedRange<CGFloat>, rowAbove: Bool, contentEnd: CGFloat) -> Landing {
        guard let y else { return .now }
        if y >= view.upperBound - 1 { return .below }
        if y <= view.lowerBound + 1 || !rowAbove { return .above }
        return contentEnd > y + 2 ? .wait : .now
    }

    /// A card's place: between the drawn card before it and the one after it (either may be missing).
    struct Place: Hashable {
        let section: String
        let after: String?
        let before: String?
    }

    /// The place of `id` in its section `list`: the nearest drawn cards before and after it.
    static func place(of id: String, in list: [String], drawn: Set<String>, section: String) -> Place {
        guard let i = list.firstIndex(of: id) else { return Place(section: section, after: nil, before: nil) }
        let after = list[..<i].last { drawn.contains($0) }
        let before = list[(i + 1)...].first { drawn.contains($0) }
        return Place(section: section, after: after, before: before)
    }

    /// Where in the list a card at `place` lands: between its neighbours, under the one before, over
    /// the one after, else where its section starts (`start`: under its head, or just above the next
    /// drawn section's when it has none yet). Pure.
    static func placeY(_ place: Place, cards: [String: CGRect], start: CGFloat?) -> CGFloat? {
        placeY(place, frame: { cards[$0] }, start: start)
    }

    static func placeY(_ place: Place, frame: (String) -> CGRect?, start: CGFloat?) -> CGFloat? {
        let after = place.after.flatMap(frame)
        let before = place.before.flatMap(frame)
        if let after, let before { return (after.maxY + before.minY) / 2 }
        if let after { return after.maxY + 3 }
        if let before { return before.minY - 3 }
        return start
    }

    /// One dot for each place where cards wait, in the order the waiting cards come.
    struct Dot: Equatable {
        let place: Place
        var ids: [String]
    }

    static func dots(_ waiting: [(id: String, place: Place)]) -> [Dot] {
        var out: [Dot] = []
        for w in waiting {
            if let i = out.firstIndex(where: { $0.place == w.place }) { out[i].ids.append(w.id) } else { out.append(Dot(place: w.place, ids: [w.id])) }
        }
        return out
    }

    /// The dot's words for VoiceOver (rule 17: nothing written on the dot itself).
    static func dotLabel(_ count: Int) -> String { count > 1 ? "Show new cards" : "Show new card" }
    static let topDotLabel = "Go to new card"
}
