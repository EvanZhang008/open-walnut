import CoreGraphics
import Foundation

/// The order of a Threads list, and how it never jumps (experiment `threads_feed_stable`, 2026-12-06,
/// the user: the ones on his screen are anchors nothing pushes, a red dot for what waits). The
/// phone's side of the web's `orderedForHim`, `kept-order.ts` and `useFeedHold.ts` (`landingOf`,
/// `placeIn`, the dots). Pure.
///
/// - Order: every group newest first, by when a card's content last changed for him, as the server
///   judges it (`OrgThread.changedAt`: words, answers, a close; never his Acknowledge) (2026-12-23).
/// - Within one visit a card that stays in its group with no new content keeps its place
///   (`keptOrder`), and so does one he sees; one entering a group is placed by the order, and one
///   with new content out of his sight enters it again.
/// - At the very top of the list with no card's field in use it is drawn in its true order, new cards
///   and all (`showsNewAtTop`); so it is when he comes back to the app or opens the list again.
/// - Else, where an entering card lands (R1 to R4, `landing`): it waits behind a red dot when its place is
///   in view with something he sees below it, else it lands at once.
enum OrgThreadFeed {
    static let flagID = "threads_feed_stable"

    /// When card `t` last had something new for him; an older server does not say, so the phone reads it off the card.
    static func changed(_ t: OrgThread) -> String { t.changedAt ?? max(OrgAckStay.changedAt(t), t.closed?.at ?? "") }

    /// What a card keeps its drawn place by: new content places it again (web placeKey).
    static func placeKey(_ t: OrgThread) -> String { "\(t.id) \(changed(t))" }

    /// `list` newest first; cards changed at one time stay as the server sent them (web orderedForHim). Pure.
    static func newestFirst(_ list: [OrgThread]) -> [OrgThread] {
        let dated: [(at: String, i: Int)] = list.enumerated().map { i, t in (at: changed(t), i: i) }
        let order = dated.sorted { a, b in a.at == b.at ? a.i < b.i : a.at > b.at }
        return order.map { list[$0.i] }
    }

    /// `list` (in the key's order) with the cards of `drawn` (the order this visit drew the section
    /// in) kept in that order, each card new to it after the nearest kept card before it in `list`
    /// (first when none is) (web keptOrder). `key`: what a card is kept by; `held`: the kept cards that
    /// do not stand where the order has them now, so no new one is placed by them. Pure.
    static func keptOrder<T: Identifiable>(_ list: [T], drawn: [String]?, key: (T) -> String = { $0.id }, held: Set<String> = []) -> [T] where T.ID == String {
        guard let drawn, !drawn.isEmpty else { return list }
        var at: [String: Int] = [:]
        for (i, k) in drawn.enumerated() where at[k] == nil { at[k] = i }
        var pos: [String: Int] = [:]
        for t in list { pos[t.id] = at[key(t)] }
        let kept = list.filter { pos[$0.id] != nil }.sorted { pos[$0.id]! < pos[$1.id]! }
        var after: [String: [T]] = [:]
        var first: [T] = []
        var lastKept: String?
        for t in list {
            if pos[t.id] != nil { if !held.contains(t.id) { lastKept = t.id }; continue }
            if let k = lastKept { after[k, default: []].append(t) } else { first.append(t) }
        }
        var out = first
        for k in kept { out.append(k); out.append(contentsOf: after[k.id] ?? []) }
        return out
    }

    /// Whether the list is drawn in its true order with every new card in it (2026-12-23): he is at its
    /// very top and types or dictates in no card's field. Scrolled down or typing, nothing he sees moves (web's same rule). Pure.
    static func showsNewAtTop(atTop: Bool, typing: Bool) -> Bool { atTop && !typing }

    // MARK: - The card he writes in

    /// Every section a card stands in once (Watching repeats some of theirs, so it is none of them).
    static let parts: [WritableKeyPath<OrgThreadModel.Sections, [OrgThread]>] =
        [\.triage, \.open, \.snoozed, \.working, \.waiting, \.known, \.finished, \.closed, \.archived]

    /// `s` with each card of `ids` in the group and at the place `last` drew it: a card drawn in another
    /// group is another view, so the keyboard and his voice in it were cut mid-word (2026-12-23, the
    /// user). It is drawn as it is now; one closed or gone meanwhile as it stood, with its field. Pure.
    static func keep(_ ids: Set<String>, in s: OrgThreadModel.Sections, as last: OrgThreadModel.Sections, now: Date) -> OrgThreadModel.Sections {
        var out = s
        for part in parts {
            for (i, was) in last[keyPath: part].enumerated() where ids.contains(was.id) {
                let live = parts.lazy.flatMap { s[keyPath: $0] }.first { $0.id == was.id }
                // Needs you and Done draw one part between them: which of the two is part of its place.
                if part == \.open, !s.oneForHim { out.stands[was.id] = OrgThreadModel.openGroup(was, in: last, now: now) }
                guard live == nil || !s[keyPath: part].contains(where: { $0.id == was.id }) else { continue }
                for p in parts { out[keyPath: p].removeAll { $0.id == was.id } }
                let row = live.flatMap { $0.closed != nil && was.closed == nil ? nil : $0 } ?? was
                out[keyPath: part].insert(row, at: min(i, out[keyPath: part].count))
            }
        }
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
    static let topQuestionLabel = "Go to new question"
    /// What the one for what is above says: a decision waits there, or a card he has not seen.
    static func topDotWord(decision: Bool) -> String { decision ? "Decide" : "New" }
}
