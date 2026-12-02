import Foundation

/// Threads in layers (experiment threads_layers; 2026-12-02, the user: "it might be better to have
/// layer for the thread, some of them is all belonhhg to a parent thread, but branch out", his pick
/// "A: the parent thread one card, a branch one row in it"). The port of the server's pure
/// `src/core/org/thread-layers-view.ts` (`layerLists`, `layerThreadGroups`, `moveTargets`), rule for
/// rule, over the phone's own groups:
///
///   - a branch that waits on his decision is drawn alone in Needs you and is a row of its parent
///     card too; one with a result a row (To review); working or waiting a row; acknowledged or
///     closed alone, marked "Under <parent>"; a closed pointer that went to another lead's list a row;
///   - a parent card exists with two rows or more (or one beside the parent's own live thread) and
///     at least one live row, in the first group (To review, Working, Waiting) holding a live row,
///     where that row stood; otherwise each thread is its own card, marked;
///   - counts never change: every count still counts threads.
enum OrgThreadLayers {
    static let experimentID = "threads_layers"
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
    }

    enum RowKind: Int, Comparable {
        case needs = 0, result, progress, moved
        static func < (a: RowKind, b: RowKind) -> Bool { a.rawValue < b.rawValue }
    }

    struct Row: Equatable, Identifiable {
        let thread: OrgThread
        let kind: RowKind
        let group: OrgThreadModel.Group
        var id: String { thread.id }
    }

    struct Counts: Equatable { var needs = 0, results = 0, progress = 0, moved = 0, rows = 0 }

    /// "Under <parent>" on a card drawn alone. `card`: the parent's card is on the page.
    struct Under: Equatable { let id: String; let title: String; let card: Bool; var isSelf = false }

    struct ParentCard: Equatable {
        let key: String
        let parent: Parent
        let rows: [Row]
        let counts: Counts
        /// The parent's own thread on the page, never one of its rows: `inCard` when it has no card
        /// of its own (a result or in progress), so the head opens it in place.
        let ownThread: (thread: OrgThread, inCard: Bool)?
        /// What Acknowledge all acknowledges: the rows with a result.
        let ackable: [OrgThread]
        /// The newest change of its live rows.
        let newest: String

        static func == (a: ParentCard, b: ParentCard) -> Bool {
            a.key == b.key && a.parent == b.parent && a.rows == b.rows && a.counts == b.counts
                && a.ownThread?.thread == b.ownThread?.thread && a.ownThread?.inCard == b.ownThread?.inCard
                && a.ackable == b.ackable && a.newest == b.newest
        }
    }

    enum Entry: Equatable, Identifiable {
        case parent(ParentCard)
        case card(OrgThread, under: Under?)

        var id: String {
            switch self {
            case .parent(let p): return p.key
            case .card(let t, _): return t.id
            }
        }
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

    /// How a thread of a group takes part: a row, or nil (its own card, marked).
    static func kind(_ t: OrgThread, in g: OrgThreadModel.Group) -> RowKind? {
        switch g {
        case .needs: return .needs
        case .read: return .result
        case .working, .waiting: return .progress
        case .done, .archived: return t.closed != nil && t.movedTo != nil ? .moved : nil
        case .known: return nil
        }
    }

    /// The groups in the order the placement reads them (the most urgent first).
    static let order: [OrgThreadModel.Group] = [.needs, .read, .working, .waiting, .known, .done, .archived]

    /// The entries of each group: a thread's own card, or one parent card in the place of its first
    /// live row. `lists` in his order (newest change first), `all` the node's threads.
    static func entries(_ lists: [OrgThreadModel.Group: [OrgThread]], all: [OrgThread]) -> [OrgThreadModel.Group: [Entry]] {
        let parents = threadParents(all)
        let roots = Set(parents.values.map(\.id))
        let byRoot = Dictionary(parents.values.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        func keyOf(_ t: OrgThread) -> String? {
            guard t.owner == nil else { return nil }
            return parents[t.id]?.id ?? (roots.contains(t.id) ? t.id : nil)
        }
        struct Member { let t: OrgThread; let g: OrgThreadModel.Group; let kind: RowKind? }
        var members: [String: [Member]] = [:]
        var keys: [String] = []
        for g in order {
            for t in lists[g] ?? [] {
                guard let key = keyOf(t) else { continue }
                if members[key] == nil { keys.append(key) }
                members[key, default: []].append(Member(t: t, g: g, kind: kind(t, in: g)))
            }
        }
        func isLive(_ k: RowKind?) -> Bool { k == .result || k == .progress }
        var cards: [String: (card: ParentCard, at: OrgThreadModel.Group, first: String)] = [:]
        for key in keys {
            guard let ms = members[key], let parent = byRoot[key] else { continue }
            let own = ms.first { $0.t.id == key }
            let rows = ms.filter { $0.t.id != key && $0.kind != nil }
            let live = rows.filter { isLive($0.kind) }
            let ownLive = own.map { isLive($0.kind) } ?? false
            if rows.count < (ownLive ? 1 : 2) || (live.isEmpty && !ownLive) { continue }
            guard let at = order.first(where: { g in live.contains { $0.g == g } }) ?? own?.g else { continue }
            guard let first = live.first(where: { $0.g == at })?.t.id ?? own?.t.id else { continue }
            let sorted = rows.sorted { a, b in
                a.kind! != b.kind! ? a.kind! < b.kind! : a.t.updatedAt > b.t.updatedAt
            }
            func count(_ k: RowKind) -> Int { rows.filter { $0.kind == k }.count }
            let newest = (rows.filter { $0.kind != .moved }.map(\.t.updatedAt) + (ownLive ? [own!.t.updatedAt] : [])).max() ?? ""
            let card = ParentCard(
                key: "parent-\(key)", parent: parent,
                rows: sorted.map { Row(thread: $0.t, kind: $0.kind!, group: $0.g) },
                counts: Counts(needs: count(.needs), results: count(.result), progress: count(.progress), moved: count(.moved), rows: rows.count),
                ownThread: own.map { ($0.t, ownLive) },
                ackable: sorted.filter { $0.kind == .result }.map(\.t), newest: newest)
            cards[key] = (card, at, first)
        }
        var out: [OrgThreadModel.Group: [Entry]] = [:]
        for (g, list) in lists {
            var entries: [Entry] = []
            for t in list {
                guard let key = keyOf(t), let parent = byRoot[key] else { entries.append(.card(t, under: nil)); continue }
                let card = cards[key]
                let k = kind(t, in: g)
                let isOwn = t.id == key
                if let card, isLive(k) {
                    // Its row is in the parent card, drawn once, where the card's first row stood.
                    if g == card.at, t.id == card.first { entries.append(.parent(card.card)) }
                    continue
                }
                // The parent's own thread with no card around it reads as any thread.
                if isOwn, card == nil { entries.append(.card(t, under: nil)); continue }
                entries.append(.card(t, under: Under(id: parent.id, title: parent.title, card: card != nil, isSelf: isOwn)))
            }
            out[g] = entries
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

    /// The card's head mark: "1 waiting on you, 2 new results".
    static func headMark(_ c: Counts) -> String? {
        var parts: [String] = []
        if c.needs > 0 { parts.append("\(c.needs) waiting on you") }
        if c.results > 0 { parts.append("\(c.results) new \(c.results == 1 ? "result" : "results")") }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    /// The card's grey line: "5 branches: 1 waiting on you, 2 with results, 2 in progress".
    static func branchLine(_ c: Counts) -> String {
        var parts: [String] = []
        if c.needs > 0 { parts.append("\(c.needs) waiting on you") }
        if c.results > 0 { parts.append("\(c.results) with \(c.results == 1 ? "a result" : "results")") }
        if c.progress > 0 { parts.append("\(c.progress) in progress") }
        if c.moved > 0 { parts.append("\(c.moved) in other lists") }
        return "\(c.rows) \(c.rows == 1 ? "branch" : "branches")\(parts.isEmpty ? "" : ": " + parts.joined(separator: ", "))"
    }
}
