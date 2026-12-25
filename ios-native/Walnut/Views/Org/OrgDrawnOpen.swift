import Foundation
import SwiftUI

/// What he has in front of him stays as it is drawn (threads_keys_below; web drawn-open.ts, 2026-12-23,
/// the user: his press greys, it moves and folds nothing). One rule for a card and for each conversation
/// of it: it starts as one line only when it had nothing for him as the page first
/// drew the card. Whatever is done or read later (his Acknowledge, his Reply, a read in the chat), what
/// was drawn whole stays whole where it stands. It folds by his own fold, his Clear all, or the next
/// time the page is drawn anew. Kept per page (`OrgThreadsView`), as a card he scrolls past is made again.
@Observable
final class OrgDrawnOpen {
    /// A card's conversations: those that started as a line, and every one that was not read before a draw.
    struct Boxes: Equatable { var lines: Set<String>; var shown: Set<String> }

    /// Moves when what was drawn is let go, so the cards kept from an earlier draw are drawn again.
    private(set) var cleared = 0
    /// The cards his last Clear all put away: his own Show of one ends with it.
    @ObservationIgnored private(set) var putAway: Set<String> = []
    @ObservationIgnored private var open: Set<String> = []
    @ObservationIgnored private var boxes: [String: Boxes] = [:]
    @ObservationIgnored private var merges: [String: [OrgThreadMergedIn]] = [:]

    /// Whether card `id` is one line now. `folds`: it asks nothing of him; `own`: he opened (true) or
    /// folded it; `asked`: a push or a link brought him to it. His own Show is kept by the card, not here.
    func isLine(_ id: String, folds: Bool, own: Bool?, asked: Bool = false) -> Bool {
        _ = cleared
        let line = folds && !(own ?? (asked || open.contains(id)))
        if line { open.remove(id) } else if own != true { open.insert(id) }
        return line
    }

    /// Card `id` is drawn with the conversations `list` not read before this draw: which of all it was
    /// drawn with stand whole. `quiet`: those of `list` with nothing for him.
    func draw(_ id: String, open list: [String], quiet: Set<String>) -> Boxes {
        _ = cleared
        var b = boxes[id] ?? Boxes(lines: quiet, shown: [])
        // One with something for him again is drawn whole, and stays so.
        b.lines.subtract(list.filter { !quiet.contains($0) })
        b.shown.formUnion(list)
        boxes[id] = b
        return b
    }

    /// The merges card `id` says on a line: those it was first drawn with, for one made while he looks at it
    /// moves nothing (the line under its title says that one).
    func mergesDrawn(_ id: String, _ now: @autoclosure () -> [OrgThreadMergedIn]) -> [OrgThreadMergedIn] {
        _ = cleared
        if let had = merges[id] { return had }
        let first = now()
        merges[id] = first
        return first
    }

    /// His Clear all put `ids` away.
    func clear(_ ids: Set<String>) {
        putAway = ids
        open.subtract(ids)
        for id in ids { boxes[id] = nil; merges[id] = nil }
        cleared += 1
    }

    /// The page is drawn anew, but for the cards he acts on now (`keeping`).
    func startOver(keeping: Set<String> = []) {
        guard !open.isSubset(of: keeping) || !boxes.keys.allSatisfy(keeping.contains) || !merges.keys.allSatisfy(keeping.contains) else { return }
        putAway = []
        open.formIntersection(keeping)
        boxes = boxes.filter { keeping.contains($0.key) }
        merges = merges.filter { keeping.contains($0.key) }
        cleared += 1
    }
}

/// One row of a card's conversations: one of them, or the one or more he is done with side by side, as one line
/// (web request-folds.tsx RunFold).
enum OrgBoxRow: Identifiable, Equatable {
    case one(OrgThreadBoxes.Box, read: Bool)
    case run([OrgThreadBoxes.Box])
    /// A thread merged into the card: no message.
    case merged(OrgThreadMergedIn)

    var id: String {
        switch self {
        case .one(let b, _): return b.key
        case .run(let run): return "run\n\(run[0].key)"
        case .merged(let m): return "merged\n\(m.id)"
        }
    }

    /// When it came, for a merge's line to find its place; nil for one with no time of its own, and for the
    /// decision, which stands over the rest whenever it was asked.
    var at: String? {
        switch self {
        case .one(let b, _): return b.at.isEmpty || b.kind == .decision ? nil : b.at
        case .run(let run): return run.first { !$0.at.isEmpty }?.at
        case .merged(let m): return m.at
        }
    }

    /// `list` in its order; those side by side that `folds` takes are one line. Pure.
    static func rows(_ list: [OrgThreadBoxes.Box], read: (OrgThreadBoxes.Box) -> Bool, folds: (OrgThreadBoxes.Box) -> Bool) -> [OrgBoxRow] {
        var out: [OrgBoxRow] = [], run: [OrgThreadBoxes.Box] = []
        func end() {
            if !run.isEmpty { out.append(.run(run)) }
            run = []
        }
        for b in list {
            if folds(b) { run.append(b); continue }
            end()
            out.append(.one(b, read: read(b)))
        }
        end()
        return out
    }

    /// `open` with every read one of `earlier` where its time puts it. Pure.
    static func byTime(_ open: [OrgThreadBoxes.Box], earlier: [OrgThreadBoxes.Box]) -> [OrgThreadBoxes.Box] {
        var out = open
        for b in earlier {
            let i = b.at.isEmpty ? nil : out.firstIndex { !$0.at.isEmpty && $0.at > b.at }
            out.insert(b, at: i ?? out.count)
        }
        return out
    }

    /// The line's words (web runName). Pure.
    static func runName(_ n: Int, acknowledged: Bool) -> String { acknowledged ? "\(OrgStatusWords.acknowledged) \u{00B7} \(n)" : "\(n) message\(n == 1 ? "" : "s")" }
}

private struct OrgDrawnOpenKey: EnvironmentKey { static let defaultValue = OrgDrawnOpen() }

extension EnvironmentValues {
    /// The page's record of what it drew (`OrgThreadsView` gives its own).
    var orgDrawnOpen: OrgDrawnOpen {
        get { self[OrgDrawnOpenKey.self] }
        set { self[OrgDrawnOpenKey.self] = newValue }
    }
}
