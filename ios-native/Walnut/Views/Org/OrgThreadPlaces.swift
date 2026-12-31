import Foundation

/// Where in the org the work of a thread sits (additive, 2026-12-30; server core/org/thread-where.ts): its VP, its
/// project ("" the Inbox) and the leader of its team. A part it cannot read is no part, never a thread that cannot be read.
struct OrgThreadWhere: Codable, Equatable {
    struct Named: Codable, Equatable { let id: String; let title: String }
    var project: String? = nil
    var vp: Named? = nil
    var leader: Named? = nil

    init(project: String? = nil, vp: Named? = nil, leader: Named? = nil) { self.project = project; self.vp = vp; self.leader = leader }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        project = (try? c.decodeIfPresent(String.self, forKey: .project)) ?? nil
        vp = (try? c.decodeIfPresent(Named.self, forKey: .vp)) ?? nil
        leader = (try? c.decodeIfPresent(Named.self, forKey: .leader)) ?? nil
    }
}

/// Which part of the work below a node its Threads list shows (experiment `threads_by_place`), chosen level by level: on
/// the CEO a VP, under it a project, under that a leader; on a VP a project; on a task that leads others the tasks below
/// it. The rules are web/src/components/org/thread-places.ts's. `shown` is the one filter: every view of the list draws
/// what it leaves. Pure.
enum OrgThreadPlaces {
    static let experimentID = "threads_by_place"

    enum Viewer { case main, lead, task }
    static func viewer(orgRole: String?) -> Viewer { orgRole == "main" ? .main : orgRole == "lead" ? .lead : .task }

    enum Kind: String, Codable { case all, decide, read }

    /// The one place he looks at, and the places he does not want to see: kept apart, so looking at one never changes what he hid.
    struct Choice: Codable, Equatable {
        var only: String? = nil
        var hidden: [String] = []
        var kind: Kind = .all
        static let none = Choice()
        /// Fewer threads than all of them.
        var narrows: Bool { only != nil || !hidden.isEmpty || kind != .all }
        /// He looks at a part by its name, not only without what he hid.
        var picks: Bool { only != nil || kind != .all }
    }

    struct Step: Equatable { let id: String; let label: String }
    struct Place: Equatable, Identifiable { let id: String; let label: String; var count = 0; var kids: [Place] = [] }
    /// A thread with its way, outermost level first.
    struct Placed { let thread: OrgThread; let steps: [Step]; var at: String { steps[steps.count - 1].id } }

    /// What this visit of the list knows: where each thread sat last (a write's answer brings a card back with no
    /// `where`), the order its places stand in, whether it has a key, and the cards that stay until he chooses again.
    final class Memory {
        fileprivate var choice: Choice?
        fileprivate var stayed: Set<String> = []
        fileprivate var his: Set<String> = []
        fileprivate var sat: [String: OrgThreadWhere] = [:]
        fileprivate var rank: [String: Int] = [:]
        fileprivate var seen: [String: Step] = [:]
        fileprivate var offered: Bool?
        private var read: (of: String, choice: Choice)?
        /// What he chose on an earlier visit, read once.
        func kept(_ taskId: String) -> Choice {
            if read?.of != taskId { read = (taskId, OrgThreadPlaces.kept(taskId)) }
            return read!.choice
        }
    }

    static func covers(_ place: String, _ at: String) -> Bool { at == place || at.hasPrefix(place + "/") }
    private static func isHidden(_ at: String, _ hidden: [String]) -> Bool { hidden.contains { covers($0, at) } }

    static func steps(_ t: OrgThread, at w: OrgThreadWhere?, viewer: Viewer, name: String) -> [Step] {
        var out: [Step] = []
        func add(_ key: String, _ label: String) { out.append(Step(id: (out.last.map { $0.id + "/" } ?? "") + key, label: label)) }
        if viewer == .main, let vp = w?.vp { add("vp:\(vp.id)", vp.title) }
        if viewer != .task, let project = w?.project?.trimmingCharacters(in: .whitespacesAndNewlines) {
            // A project's name is a person's: a "/" in it is no level.
            add("p:" + (project.lowercased().addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? project), project.isEmpty ? "Inbox" : project)
        }
        if let leader = w?.leader { add("t:\(leader.id)", leader.title) }
        guard out.isEmpty else {
            // A VP's own threads, as the CEO reads them: a level beside its projects.
            if viewer == .main, let vp = w?.vp, w?.project == nil { add("own", "Asked \(vp.title) directly") }
            return out
        }
        return [t.owner == nil ? Step(id: "own", label: "Asked \(name) directly") : Step(id: "gone", label: "A task below")]
    }

    static func placed(_ threads: [OrgThread], viewer: Viewer, name: String, memory: Memory) -> [Placed] {
        threads.map { t in
            let key = "\(t.owner?.taskId ?? "")/\(t.id)"
            if let w = t.where { memory.sat[key] = w }
            return Placed(thread: t, steps: steps(t, at: t.where ?? memory.sat[key], viewer: viewer, name: name))
        }
    }

    /// Whether a thread at `at` shows. A place he looks at shows though he hid it; what he hid inside it stays hidden.
    static func shows(_ at: String, _ c: Choice) -> Bool {
        guard let only = c.only else { return !isHidden(at, c.hidden) }
        return covers(only, at) && !c.hidden.contains { $0 != only && covers(only, $0) && covers($0, at) }
    }

    /// He decides on it, by the server's status; by its state from an older one.
    static func decides(_ t: OrgThread) -> Bool { t.status5.map { $0.thread == "decide" } ?? (t.state == "needs") }

    /// The threads of `placed` his choice leaves. `needs`: the ones that need him (To decide and To read are of those).
    static func shown(_ placed: [Placed], choice c: Choice, needs: Set<String>) -> [OrgThread] {
        placed.filter { shows($0, c, needs: needs) }.map(\.thread)
    }
    private static func shows(_ p: Placed, _ c: Choice, needs: Set<String>) -> Bool {
        shows(p.at, c) && (c.kind == .all || (needs.contains(p.thread.id) && decides(p.thread) == (c.kind == .decide)))
    }

    /// The list as his choice leaves it, and what the key, its sheet and the notes say of it.
    struct Now {
        var viewer: Viewer
        var choice: Choice
        var tree: [Place]
        var offered: Bool
        /// How many need him in all he has not hidden; of the place he looks at, the ones he decides and the ones he reads.
        var total: Int, decide: Int, read: Int
        /// How many his ticks leave out of what he looks at.
        var hiddenHere: Int
        var sections: OrgThreadModel.Sections
        /// The choice was changed to show the thread asked for: to be kept.
        var widened = false
        fileprivate var placed: [Placed]
        fileprivate var needs: Set<String>

        /// What is said of his choice where cards are missing for it, and the choice its key makes.
        struct Note: Equatable { let words: String; let key: String; let id: String; let choice: Choice }
        /// Nothing for him in what he chose: that and no more, and the way back. `waiting`: how many approvals wait on the cards below it.
        func emptyNote(waiting: Int) -> Note? {
            if choice.picks { return Note(words: noneWords(tree, choice, waiting: waiting), key: "Show all", id: "org.threads.places.none", choice: .init(hidden: choice.hidden)) }
            guard choice.narrows, hiddenHere == 0 else { return nil }
            return Note(words: waiting > 0 ? "\(OrgThreadApprovalsModel.waitingWords(waiting)) below." : "Nothing for you outside what you hid.",
                        key: waiting > 0 ? "Show what is hidden" : "Show it", id: "org.threads.places.none", choice: showHiddenHere(choice))
        }
        var hiddenNote: Note? {
            guard hiddenHere > 0 else { return nil }
            return Note(words: "\(hiddenHere) \(hiddenHere == 1 ? "thread" : "threads") hidden by you.", key: "Show them", id: "org.threads.places.hidden", choice: showHiddenHere(choice))
        }

        /// The cards that a choice of `c` brings.
        func brings(_ c: Choice) -> [String] {
            let had = Set(OrgThreadPlaces.shown(placed, choice: choice, needs: needs).map(\.id))
            return OrgThreadPlaces.shown(placed, choice: c, needs: needs).map(\.id).filter { !had.contains($0) }
        }
    }

    /// `sections`: every group of `threads`. `asked`: the thread a push or a link goes to. `his`: the threads his own words
    /// just went to. `greyed`: the cards he acknowledged, still drawn and no more counted.
    /// A card never leaves by itself: one shown under To decide or To read, or one he wrote on, stays until he chooses again.
    static func now(_ threads: [OrgThread], sections: OrgThreadModel.Sections, viewer: Viewer, name: String, choice kept: Choice,
                    asked: String? = nil, his: Set<String> = [], greyed: Set<String> = [], memory: Memory) -> Now {
        let placed = OrgThreadPlaces.placed(threads, viewer: viewer, name: name, memory: memory)
        let needs = Set((sections.open + sections.triage).map(\.id))
        var choice = kept
        // The CEO's list is chosen by place alone.
        if viewer == .main { choice.kind = .all }
        var widened = false
        if let asked, let p = placed.first(where: { $0.thread.id == asked }), !shows(p, choice, needs: needs) {
            choice = showing(choice, p.at)
            widened = true
        }
        if memory.choice != choice { memory.choice = choice; memory.stayed = []; memory.his = [] }
        memory.his.formUnion(his)
        let tree = OrgThreadPlaces.tree(placed, hidden: choice.hidden, needs: needs.subtracting(greyed), memory: memory)
        var ids: Set<String> = []
        for p in placed {
            let id = p.thread.id
            if shows(p, choice, needs: needs) { if choice.kind != .all { memory.stayed.insert(id) } }
            else if !memory.his.contains(id), !(memory.stayed.contains(id) && shows(p.at, choice)) { continue }
            ids.insert(id)
        }
        let open = placed.filter { $0.thread.closed == nil && needs.contains($0.thread.id) && !greyed.contains($0.thread.id) }
        func many(_ keep: (Placed) -> Bool) -> Int { Set(open.filter(keep).map(\.thread.id)).count }
        return Now(
            viewer: viewer, choice: choice, tree: tree, offered: offered(tree, placed: placed, choice: choice, memory: memory),
            total: many { shows($0.at, .init(hidden: choice.hidden)) },
            decide: many { shows($0.at, choice) && decides($0.thread) }, read: many { shows($0.at, choice) && !decides($0.thread) },
            hiddenHere: hiddenHere(open, choice, needs: needs),
            sections: choice.narrows ? sections.only { ids.contains($0.id) } : sections,
            widened: widened, placed: placed, needs: needs)
    }

    /// The places of `placed`, each with how many there need him, hidden ones left out of what holds them. A row keeps its
    /// place for the visit, though its last thread left; the first time the node's own come first, then the most.
    static func tree(_ placed: [Placed], hidden: [String], needs: Set<String>, memory: Memory) -> [Place] {
        var counts: [String: (shown: Set<String>, all: Set<String>)] = [:]
        for p in placed where p.thread.closed == nil {
            for s in p.steps {
                memory.seen[s.id] = s
                guard needs.contains(p.thread.id) else { continue }
                counts[s.id, default: ([], [])].all.insert(p.thread.id)
                if !isHidden(p.at, hidden) { counts[s.id]!.shown.insert(p.thread.id) }
            }
        }
        let byParent = Dictionary(grouping: memory.seen.values) { s in s.id.lastIndex(of: "/").map { String(s.id[..<$0]) } ?? "" }
        func level(_ parent: String) -> [Place] {
            let all = (byParent[parent] ?? []).map { s in
                let c = counts[s.id]
                return Place(id: s.id, label: s.label, count: c.map { $0.shown.isEmpty ? $0.all.count : $0.shown.count } ?? 0)
            }
            func own(_ p: Place) -> Int { p.id == "own" || p.id.hasSuffix("/own") ? 0 : 1 }
            let new = all.filter { memory.rank[$0.id] == nil }
                .sorted { (own($0), -$0.count, $0.label) < (own($1), -$1.count, $1.label) }
            for p in new { memory.rank[p.id] = memory.rank.count }
            return all.sorted { memory.rank[$0.id]! < memory.rank[$1.id]! }.map { p in var p = p; p.kids = level(p.id); return p }
        }
        return level("")
    }

    static func find(_ tree: [Place], _ id: String) -> Place? {
        for p in tree {
            if p.id == id { return p }
            if covers(p.id, id) { return find(p.kids, id) }
        }
        return nil
    }

    /// It opens: its places, past each level that holds only one, are two or more.
    static func opens(_ p: Place) -> Bool {
        var kids = p.kids
        while kids.count == 1 { kids = kids[0].kids }
        return kids.count > 1
    }

    enum Tick { case all, some, none }
    static func tick(_ p: Place, hidden: [String]) -> Tick {
        if isHidden(p.id, hidden) { return .none }
        let kids = Set(p.kids.map { tick($0, hidden: hidden) })
        return kids.isEmpty || kids == [.all] ? .all : kids == [.none] ? .none : .some
    }

    /// His press on a place's tick. A place he looks at that he hides is no longer looked at.
    static func ticked(_ c: Choice, _ tree: [Place], _ id: String) -> Choice {
        guard let place = find(tree, id) else { return c }
        var out = c
        if tick(place, hidden: c.hidden) == .all {
            out.hidden = c.hidden.filter { !covers(id, $0) } + [id]
            if let only = c.only, covers(id, only) { out.only = nil }
            return out
        }
        // Shown again: out of the list, and out of what holds it, whose other places stay hidden.
        out.hidden = c.hidden.filter { !covers(id, $0) && !covers($0, id) }
        for h in c.hidden where h != id && covers(h, id) {
            var at = find(tree, h)
            while let p = at, p.id != id {
                out.hidden += p.kids.filter { !covers($0.id, id) }.map(\.id)
                at = p.kids.first { covers($0.id, id) }
            }
        }
        return out
    }

    /// The choice that brings a thread at `at` into view, changed as little as can be: a push or a link goes to it.
    static func showing(_ c: Choice, _ at: String) -> Choice {
        var out = c
        out.kind = .all
        out.only = nil
        if !shows(at, out) { out.only = at }
        return out
    }

    /// What he hid of the place he looks at shown again; the rest stays hidden.
    static func showHiddenHere(_ c: Choice) -> Choice {
        var out = c
        out.hidden = c.only.map { only in c.hidden.filter { !covers(only, $0) && !covers($0, only) } } ?? []
        return out
    }

    /// How many threads that need him his ticks leave out of the place he looks at.
    static func hiddenHere(_ placed: [Placed], _ c: Choice, needs: Set<String>) -> Int {
        Set(placed.filter { p in
            p.thread.closed == nil && needs.contains(p.thread.id) && isHidden(p.at, c.hidden) && !shows(p.at, c)
                && c.only.map { covers($0, p.at) } ?? true
        }.map(\.thread.id)).count
    }

    /// How many of the places he hid are here now.
    static func hiddenCount(_ tree: [Place], _ c: Choice) -> Int { c.hidden.filter { find(tree, $0) != nil }.count }

    /// What the key says: the place he looks at, else what he left out.
    static func words(_ tree: [Place], _ c: Choice) -> String {
        let kind = c.kind == .all ? [] : [c.kind == .decide ? "To decide" : "To read"]
        let hidden = hiddenCount(tree, c)
        let place = c.only.map { [find(tree, $0)?.label ?? "One place"] } ?? (hidden > 0 && kind.isEmpty ? ["\(hidden) hidden"] : [])
        let all = place + kind
        return all.isEmpty ? "Filter" : all.joined(separator: ", ")
    }

    /// What an empty choice says: where, and what he looks for there; `waiting` approvals on cards in the folds, that.
    static func noneWords(_ tree: [Place], _ c: Choice, waiting: Int) -> String {
        let what = waiting > 0 ? OrgThreadApprovalsModel.waitingWords(waiting) : c.kind == .decide ? "Nothing to decide" : c.kind == .read ? "Nothing to read" : "Nothing for you"
        return c.only.map { "\(what) in \(find(tree, $0)?.label ?? "that place") now." } ?? "\(what) now."
    }

    /// The list has a key: there is something to choose. Settled as he comes to it, so no row comes up over the cards he
    /// reads; a copy kept from before the server said where its threads sit settles nothing.
    static func offered(_ tree: [Place], placed: [Placed], choice: Choice, memory: Memory) -> Bool {
        let fits = choice.narrows || tree.count > 1 || (tree.first.map(opens) ?? false)
        if memory.offered == nil, !memory.sat.isEmpty || !placed.contains(where: { $0.thread.owner != nil }) { memory.offered = fits }
        if choice.narrows { memory.offered = true }
        return memory.offered ?? false
    }

    // MARK: - Kept on the phone, per node

    private static func key(_ taskId: String) -> String { "org.threads.places.\(taskId)" }
    static func kept(_ taskId: String, in d: UserDefaults = .standard) -> Choice {
        d.data(forKey: key(taskId)).flatMap { try? JSONDecoder().decode(Choice.self, from: $0) } ?? .none
    }
    static func keep(_ c: Choice, _ taskId: String, in d: UserDefaults = .standard) {
        if c == .none { d.removeObject(forKey: key(taskId)) } else if let data = try? JSONEncoder().encode(c) { d.set(data, forKey: key(taskId)) }
    }
}
