import Foundation
import SwiftUI

/// What is on screen stays as it is drawn (threads_keys_below; web drawn-open.ts): a press greys the
/// item and moves or folds nothing, so the page does not shift under the reader. One rule for a card and
/// for each conversation of it: it starts as one line only when it had nothing for the user as the page
/// first drew the card. Whatever is done or read later (Acknowledge, Reply, a read in the chat), what
/// was drawn whole stays whole where it stands. It folds by the user's own fold, by Clear all, or the next
/// time the page is drawn anew. Kept per page (`OrgThreadsView`), as a card scrolled past is made again.
@Observable
final class OrgDrawnOpen {
    /// A card's conversations: those that started as a line, and every one that was not read before a draw.
    struct Boxes: Equatable { var lines: Set<String>; var shown: Set<String> }

    /// Moves when what was drawn is let go, so the cards kept from an earlier draw are drawn again.
    private(set) var cleared = 0
    @ObservationIgnored private var open: Set<String> = []
    @ObservationIgnored private var boxes: [String: Boxes] = [:]

    /// Whether card `id` is one line now. `folds`: it asks nothing of the user; `own`: the user opened (true)
    /// or folded it; `asked`: a push or a link led to it. The user's own Show is kept by the card, not here.
    func isLine(_ id: String, folds: Bool, own: Bool?, asked: Bool = false) -> Bool {
        _ = cleared
        let line = folds && !(own ?? (asked || open.contains(id)))
        if line { open.remove(id) } else if own != true { open.insert(id) }
        return line
    }

    /// Card `id` is drawn with the conversations `list` not read before this draw: which of all it was
    /// drawn with stand whole. `quiet`: those of `list` with nothing for the user.
    func draw(_ id: String, open list: [String], quiet: Set<String>) -> Boxes {
        _ = cleared
        var b = boxes[id] ?? Boxes(lines: quiet, shown: [])
        // One with something for the user again is drawn whole, and stays so.
        b.lines.subtract(list.filter { !quiet.contains($0) })
        b.shown.formUnion(list)
        boxes[id] = b
        return b
    }

    /// Card `id` was drawn before.
    func has(_ id: String) -> Bool { boxes[id] != nil }

    /// Clear all put `ids` away.
    func clear(_ ids: Set<String>) {
        open.subtract(ids)
        for id in ids { boxes[id] = nil }
        cleared += 1
    }

    /// The page is drawn anew, but for the cards the user acts on now (`keeping`).
    func startOver(keeping: Set<String> = []) {
        guard !open.isSubset(of: keeping) || !boxes.keys.allSatisfy(keeping.contains) else { return }
        open.formIntersection(keeping)
        boxes = boxes.filter { keeping.contains($0.key) }
        cleared += 1
    }
}

/// One row of a card's conversations: one of them, or the one or more that are done side by side, as one line
/// (web request-folds.tsx RunFold).
enum OrgBoxRow: Identifiable, Equatable {
    case one(OrgThreadBoxes.Box, read: Bool)
    case run([OrgThreadBoxes.Box])

    var id: String {
        switch self {
        case .one(let b, _): return b.drawnId
        case .run(let run): return "run\n\(run[0].key)"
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

    /// `open` with every read one of `earlier` where its time puts it; of one moment, in the order thread `t` keeps them: a turn says how
    /// far it is and then the answer it owes with one time on both. One the thread keeps no message of leaves its moment as it was. Pure.
    static func byTime(_ open: [OrgThreadBoxes.Box], earlier: [OrgThreadBoxes.Box], in t: OrgThread) -> [OrgThreadBoxes.Box] {
        var out = byTime(open, earlier: earlier)
        guard Set(out.map(\.at)).count < out.count else { return out }
        var places: [String: Int] = [:]
        let ids: [String?] = [t.opener?.id] + (t.opener?.replies?.list ?? []).map(\.id) + t.messages.flatMap { m -> [String?] in [m.id] + (m.replies?.list ?? []).map(\.id) }
        for case let id? in ids { places[id] = places.count }
        var from = 0
        while from < out.count {
            let to = out[from...].firstIndex { $0.at != out[from].at } ?? out.count, run = out[from..<to]
            let at = run.compactMap { b in (b.named?.id ?? b.messages.last?.id).flatMap { places[$0] } }
            if run.count > 1, !out[from].at.isEmpty, at.count == run.count { out.replaceSubrange(from..<to, with: zip(at, run).sorted { $0.0 < $1.0 }.map(\.1)) }
            from = to
        }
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
}

private struct OrgDrawnOpenKey: EnvironmentKey { static let defaultValue = OrgDrawnOpen() }

extension EnvironmentValues {
    /// The page's record of what it drew (`OrgThreadsView` gives its own).
    var orgDrawnOpen: OrgDrawnOpen {
        get { self[OrgDrawnOpenKey.self] }
        set { self[OrgDrawnOpenKey.self] = newValue }
    }
}
