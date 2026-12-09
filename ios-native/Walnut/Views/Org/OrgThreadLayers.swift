import Foundation

/// Threads with parents (experiment threads_layers). 2026-12-03, the user: "we jsut need to show the
/// thread each one as isolated, but we can add the parent ttiel in the card and can be clciked. no
/// description needed. So no more visuli nested as it is confusing" (replacing 12-02's pick of a
/// parent card with branch rows). Every thread is its own card; one that hangs under a parent says
/// so in one tappable line with the parent's title. The port of the server's pure
/// `src/core/org/thread-layers-view.ts` reads (`rootOf`, `parentNames`, `threadParents`,
/// `moveTargets`): one level, a parent's name read from the whole node.
enum OrgThreadLayers {
    static let experimentID = "threads_layers"
    /// Walnut puts a thread under its parent by itself (server thread-layers-auto.ts); off, a thread
    /// it placed carries no parent line (`drawn`).
    static let autoExperimentID = "threads_layers_auto"
    /// Walnut's own writer (server threads-model.ts ThreadWriter 'agent').
    static let walnutWriter = "agent"
    static let vias: Set<String> = ["said", "moved", "split", "walnut"]
    /// How far a read follows a chain of parents (older or hand-edited data only).
    static let chainMax = 20

    static func isNamedParent(_ id: String) -> Bool {
        id.hasPrefix("tp-")
    }

    struct Parent: Equatable {
        let id: String
        /// The real thread's title, or the named parent's name.
        let title: String
        let named: Bool
        /// The parent is a thread this list draws as a card (not named, not a thread of a task below,
        /// not a merged record): its title takes him to that card (server `held`).
        var held = true
        /// The other cards under the same parent, in the list's order (server `siblings`): where the
        /// title goes, one per tap, when the parent is not held here.
        var siblings: [String] = []
        /// Walnut put the thread there by itself: the line offers a one-tap Take out.
        var walnut = false
    }

    /// The line's word before the parent's title (server thread-card-words.ts PARENT_LABEL).
    static let parentLabel = "Parent"
    /// Why the title takes him nowhere (server NO_OTHER_UNDER_PARENT).
    static let noOtherUnderParent = "No other thread under this parent here"

    /// Where the `click`-th tap (from 0) on a parent line's title goes (server parentTarget): the
    /// parent's own card when this list holds it; else the other cards under that parent, one per
    /// tap, round again; nil with none (the title is a disabled button saying why). Pure.
    static func target(_ p: Parent, click: Int) -> String? {
        if p.held { return p.id }
        guard !p.siblings.isEmpty else { return nil }
        return p.siblings[((click % p.siblings.count) + p.siblings.count) % p.siblings.count]
    }

    /// Who put it there as this version reads it (the server's `branchViaOf`): an older version
    /// that wrote Walnut's placement back lost its `via` and kept `by`.
    static func viaOf(_ b: OrgThread.BranchOf) -> String? {
        if let v = b.via, vias.contains(v) { return v }
        return b.via == nil && b.by == walnutWriter ? "walnut" : nil
    }

    /// The threads as the lines read them (the server's `branchesDrawn`): with Walnut's own placing
    /// off, what it placed hangs under nothing.
    static func drawn(_ all: [OrgThread], walnutOn: Bool) -> [OrgThread] {
        if walnutOn || !all.contains(where: { $0.branchOf.map(viaOf) == "walnut" }) { return all }
        return all.map { t in
            guard let b = t.branchOf, viaOf(b) == "walnut" else { return t }
            var out = t
            out.branchOf = nil
            return out
        }
    }

    /// The line each card carries, by thread id (the server's `parentLines`): its parent, whether
    /// the title links to a card here, and whether Walnut put it there.
    static func parentLines(_ all: [OrgThread], walnutOn: Bool) -> [String: Parent] {
        let shown = drawn(all, walnutOn: walnutOn)
        let cards = Set(shown.filter { $0.owner == nil && !($0.closed != nil && $0.mergedInto != nil) }.map(\.id))
        var out = threadParents(shown)
        // The cards under each parent, in the list's order.
        var under: [String: [String]] = [:]
        for t in shown { if let p = out[t.id], cards.contains(t.id) { under[p.id, default: []].append(t.id) } }
        for t in shown {
            guard var p = out[t.id] else { continue }
            p.held = !p.named && cards.contains(p.id)
            p.siblings = (under[p.id] ?? []).filter { $0 != t.id }
            p.walnut = t.branchOf.map(viaOf) == "walnut"
            out[t.id] = p
        }
        return out
    }

    /// The root a thread hangs under (one level): its parent's parent and so on. Nil with none, or
    /// a chain that comes back to an id it passed (only older data: a write refuses a cycle).
    static func rootOf(_ t: OrgThread, byId: [String: OrgThread]) -> OrgThread.BranchOf? {
        guard var at = t.branchOf else { return nil }
        var seen: Set<String> = [t.id]
        for _ in 0..<chainMax {
            guard let up = byId[at.id]?.branchOf, !seen.contains(up.id), up.id != at.id else { break }
            seen.insert(at.id)
            at = up
        }
        return seen.contains(at.id) ? nil : at
    }

    /// Every named parent's name now: the newest one its branches carry.
    static func parentNames(_ threads: [OrgThread]) -> [String: String] {
        var best: [String: OrgThread.BranchOf] = [:]
        for t in threads {
            guard let b = t.branchOf, b.name != nil else { continue }
            if let was = best[b.id], was.at >= b.at { continue }
            best[b.id] = b
        }
        return best.compactMapValues(\.name)
    }

    /// Each thread's parent as the node reads it now: its root's id, title and kind.
    static func threadParents(_ all: [OrgThread]) -> [String: Parent] {
        let byId = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let names = parentNames(all)
        var out: [String: Parent] = [:]
        for t in all where t.owner == nil {
            guard let root = rootOf(t, byId: byId) else { continue }
            let named = isNamedParent(root.id)
            let title = named ? (names[root.id] ?? root.name) : (byId[root.id]?.title ?? root.name)
            if let title { out[t.id] = Parent(id: root.id, title: title, named: named) }
        }
        return out
    }

    /// The parents a thread may move under: the parents of the list and the open top-level threads,
    /// never itself or its own branches (they have a parent), so no pick makes a cycle.
    static func moveTargets(_ all: [OrgThread], threadId: String) -> [Parent] {
        let parents = threadParents(all)
        var out: [Parent] = []
        var seen: Set<String> = []
        for p in parents.values.sorted(by: { $0.title < $1.title }) where p.id != threadId && !seen.contains(p.id) {
            seen.insert(p.id)
            out.append(p)
        }
        for t in all where t.owner == nil && t.closed == nil && t.id != threadId && parents[t.id] == nil && !seen.contains(t.id) {
            seen.insert(t.id)
            out.append(Parent(id: t.id, title: t.title, named: false))
        }
        return out
    }

    /// What an undo of a move sends: the parent it had (with its name, when it was a named parent
    /// nothing else carries any more), or "" when it had none.
    static func undo(previous: OrgThread.BranchOf?, all: [OrgThread], threadId: String) -> OrgThreadEdit {
        guard let p = previous else { return .branchOf("") }
        let carried = all.contains { $0.id != threadId && $0.branchOf?.id == p.id }
        return .branchOf(p.id, name: isNamedParent(p.id) && !carried ? p.name : nil)
    }
}
