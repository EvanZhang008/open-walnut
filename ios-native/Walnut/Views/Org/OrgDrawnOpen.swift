import Foundation
import SwiftUI

/// What he has in front of him stays as it is drawn (threads_keys_below; web drawn-open.ts, 2026-12-23,
/// the user: his press greys, it moves and folds nothing). One rule for a card and for each conversation
/// of it: it starts as one line, or behind Earlier, only when it had nothing for him as the page first
/// drew the card. Whatever is done or read later (his Acknowledge, his Reply, a read in the chat), what
/// was drawn whole stays whole where it stands. It folds by his own fold, his Clear all, or the next
/// time the page is drawn anew. Kept per page (`OrgThreadsView`), as a card he scrolls past is made again.
@Observable
final class OrgDrawnOpen {
    /// A card's conversations: those that started as a line, and those drawn in place, off Earlier.
    struct Boxes: Equatable { var lines: Set<String>; var shown: Set<String> }

    /// Moves when what was drawn is let go, so the cards kept from an earlier draw are drawn again.
    private(set) var cleared = 0
    /// The cards his last Clear all put away: his own Show of one ends with it.
    @ObservationIgnored private(set) var putAway: Set<String> = []
    @ObservationIgnored private var open: Set<String> = []
    @ObservationIgnored private var boxes: [String: Boxes] = [:]

    /// Whether card `id` is one line now. `folds`: it asks nothing of him; `own`: he opened (true) or
    /// folded it; `asked`: a push or a link brought him to it. His own Show is kept by the card, not here.
    func isLine(_ id: String, folds: Bool, own: Bool?, asked: Bool = false) -> Bool {
        _ = cleared
        let line = folds && !(own ?? (asked || open.contains(id)))
        if line { open.remove(id) } else if own != true { open.insert(id) }
        return line
    }

    /// Card `id` is drawn with the conversations `list` open and `earlier` behind Earlier: what stands in
    /// place. With nothing open it is the `newest`, whole. `quiet`: those of `list` with nothing for him.
    func draw(_ id: String, open list: [String], earlier: [String], newest: String?, quiet: Set<String>) -> Boxes {
        _ = cleared
        var b = boxes[id] ?? Boxes(lines: quiet, shown: [])
        // One with something for him again is drawn whole, and stays so.
        b.lines.subtract(list.filter { !quiet.contains($0) })
        b.shown.formUnion(list)
        if let newest, b.shown.isDisjoint(with: earlier) { b.shown.insert(newest) }
        boxes[id] = b
        return b
    }

    /// `list` with the read ones of `earlier` that stand in place, each where its time puts it. Pure.
    static func inPlace(_ list: [OrgThreadBoxes.Box], earlier: [OrgThreadBoxes.Box], shown: Set<String>) -> [OrgThreadBoxes.Box] {
        var out = list
        for b in earlier where shown.contains(b.key) {
            let i = b.at.isEmpty ? nil : out.firstIndex { !$0.at.isEmpty && $0.at > b.at }
            out.insert(b, at: i ?? out.count)
        }
        return out
    }

    /// His Clear all put `ids` away.
    func clear(_ ids: Set<String>) {
        putAway = ids
        open.subtract(ids)
        for id in ids { boxes[id] = nil }
        cleared += 1
    }

    /// The page is drawn anew, but for the cards he acts on now (`keeping`).
    func startOver(keeping: Set<String> = []) {
        guard !open.isSubset(of: keeping) || !boxes.keys.allSatisfy(keeping.contains) else { return }
        putAway = []
        open.formIntersection(keeping)
        boxes = boxes.filter { keeping.contains($0.key) }
        cleared += 1
    }
}

private struct OrgDrawnOpenKey: EnvironmentKey { static let defaultValue = OrgDrawnOpen() }

extension EnvironmentValues {
    /// The page's record of what it drew (`OrgThreadsView` gives its own).
    var orgDrawnOpen: OrgDrawnOpen {
        get { self[OrgDrawnOpenKey.self] }
        set { self[OrgDrawnOpenKey.self] = newValue }
    }
}
