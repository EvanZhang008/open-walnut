import CoreGraphics
import Foundation

/// How he looks at a node's Threads.
enum OrgThreadsLook: String {
    case list, card
    /// The web's own switch of its Card view.
    static let cardExperimentID = "threads_card_view"

    /// The look that is drawn. Off: the list, whatever he looked at last.
    func drawn(_ isOn: (String) -> Bool) -> OrgThreadsLook { isOn(Self.cardExperimentID) ? self : .list }
}

/// The Card view of Threads: one thing in front of him with its options under it, and the next one in its place as soon as he
/// decided it. Here is every rule it asks: what there is to do and in which order, what stands in front, what comes after each
/// press, and what comes back. What waits, and what each asks, is the page's own word (`OrgLightCard`). The order, and what moves it,
/// are the web's (card-queue.ts, one-card-things.ts). Pure.
struct OrgCardFlow: Equatable {
    /// One thing is one Request, or a whole thread with all its Requests that wait.
    enum Unit: String, CaseIterable {
        case request, thread
        var label: String { self == .request ? "Request" : "Thread" }
    }

    /// One Request that waits for him: its replies he has not read, and the question it asks if it asks one.
    struct Part: Equatable, Identifiable {
        /// `ack`: the card's own Acknowledge, for words no reply of it can read by itself. `words`: his own, not sent, in the field of
        /// this draft of a thread that was closed since.
        enum Kind: Equatable { case request, approval(String), ack, words(String) }
        /// The same for as long as the same reply or question waits, also in another box of its card, and for a question also once
        /// the replies before it are read (`OrgCardFlow.named`).
        fileprivate(set) var id: String
        /// As it was when it was read: a send says how far he saw it.
        let thread: OrgThread
        var rows: [OrgLightCard.Row] = []
        var kind = Kind.request
        let name: String
        /// What tells it from another question of its Request, which has the same name.
        var called: String? = nil
        /// What is said of it where it is not on the screen.
        var says: String { called ?? name }

        /// The draft of `Kind.words`.
        var unsent: String? { if case .words(let key) = kind { key } else { nil } }
        var question: OrgLightCard.Row? { rows.first { $0.state == .decides } }
        var untitled: Bool { rows.first?.untitled == true }
        var decides: Bool { if case .approval = kind { true } else { question != nil } }
        /// What it asks, in its own words.
        var asks: String? { question?.asks(on: thread) }
        /// The Request of its thread, by its place there. Nil: none.
        var request: Int? { rows.first?.request }
        /// It as the kept place: the question it asks, else its newest reply. What stands before that may be read elsewhere meanwhile.
        fileprivate var place: String { kind == .request ? (question ?? rows.last).map(spot) ?? id : id }
        private func spot(_ r: OrgLightCard.Row) -> String { "\(thread.id)\n\(OrgLightCard.thing(r.box, thread))" }
        fileprivate func isAt(_ kept: String) -> Bool { id == kept || kind == .request && rows.contains { spot($0) == kept } }

        /// What was said on it, and when: another one is news.
        var said: [String] { rows.map { "\($0.box.key)@\($0.box.at)\n\($0.decision?.question ?? "")" } }

        /// The same words, which the list had cut, whole.
        fileprivate func filled(by new: Part) -> Part {
            rows.contains(where: \.box.cut) && new.rows.map(\.box.key) == rows.map(\.box.key) ? new : self
        }
    }

    // MARK: - What there is to do

    /// THE order, in one place: the threads with something to decide, with all they hold, then those only to read, each group as the
    /// page has its cards; in a thread its approvals, then the older question first. `held`: what of a thread he answered with a send the server
    /// keeps for his Mac (`OrgLightCard.thing`), which waits for him no more. `unsent`: the drafts of a closed thread
    /// that hold words of his, each with the reply they stand under, so they are never out of his sight.
    static func parts(_ cards: [(thread: OrgThread, card: OrgLightCard)], held: (String) -> Set<String> = { _ in [] },
                      unsent: (OrgThread, OrgLightCard) -> [(draft: String, row: OrgLightCard.Row?)] = { _, _ in [] }) -> [Part] {
        let all = cards.map { x in
            parts(of: x.thread, x.card, held(x.thread.id)) + (x.thread.closed == nil ? [] : unsent(x.thread, x.card).map { w in
                Part(id: "\(x.thread.id)\nwords\n\(w.draft)", thread: x.thread, rows: [w.row].compactMap { $0 }, kind: .words(w.draft), name: x.thread.title)
            })
        }
        return (all.filter { $0.contains(where: \.decides) } + all.filter { !$0.contains(where: \.decides) }).flatMap { $0 }
    }

    private static func parts(of t: OrgThread, _ c: OrgLightCard, _ held: Set<String>) -> [Part] {
        var out = c.approvals.map { Part(id: "\(t.id)\n\($0.key)", thread: t, kind: .approval($0.id), name: $0.name) }
        let asked = c.rows.enumerated().map { (at: $1.box.asked ?? $1.box.at, place: $0, row: $1) }.sorted { ($0.at, $0.place) < ($1.at, $1.place) }
        for r in asked.map(\.row) where r.state.waits && !held.contains(OrgLightCard.thing(r.box, t)) {
            // What waits in one Request is one thing; two questions of it are two, for a choice answers one of them.
            if r.request != nil, let i = out.lastIndex(where: { $0.request == r.request }), r.state != .decides || out[i].question == nil {
                out[i].rows.append(r)
            } else {
                out.append(Part(id: "\(t.id)\n\(OrgLightCard.thing(r.box, t))", thread: t, rows: [r], name: r.name))
            }
        }
        for i in out.indices where out[i].request != nil && out.contains(where: { $0.id != out[i].id && $0.request == out[i].request }) {
            out[i].called = out[i].question?.decision?.question
        }
        if c.ack?.waits == true { out.append(Part(id: "\(t.id)\n\(OrgLightCard.ackKey)\n\(t.updatedAt)", thread: t, kind: .ack, name: t.title)) }
        return out
    }

    // MARK: - Where he is

    /// What he did, and how it is taken back.
    struct Done: Equatable, Identifiable {
        enum Way: Equatable {
            /// It waits under `key` till he can take it back no more (`OrgDecisionAcks`).
            case held(_ key: String)
            /// His Acknowledge of box `box`, or what he did to the card (nil): `OrgAckStay`'s Undo.
            case pressed(box: String?)
        }
        let part: Part
        /// "Chose <option>", "Replied", "Acknowledged", "Snoozed until ...".
        let said: String
        let way: Way
        /// What else that press ended: the rest of a thread he snoozed.
        var with: [Part] = []
        /// What he had done on it before, where this press changes that: it stands again if this one does not go.
        var was: [Done] = []
        /// It was put aside till then.
        var until: Date? = nil
        /// When the server had it. Nil: it waits here, or is on its way.
        var takenAt: Date? = nil
        /// The server keeps it till his Mac is back.
        var onItsWay = false
        /// He took it back, and the server has not said so yet.
        var undoing = false
        /// Why it could not be taken back.
        var note: String? = nil
        /// What stands beside its name.
        var words: String { undoing ? "Taking it back\u{2026}" : note ?? (onItsWay ? "\(said), on its way" : said) }
        var id: String { part.id }
        fileprivate var parts: [Part] { [part] + with }
    }

    private(set) var unit: Unit
    /// The things of this visit, fixed as it opened: what comes later is after them.
    private(set) var order: [String] = []
    /// What stands in front, as it was when it came: nothing that arrives changes it. Empty: nothing does.
    private(set) var front: [Part] = []
    /// The Requests of it on the screen now, by their ids.
    private(set) var page: [String] = []
    /// How many of them fit is settled (`lays`).
    private(set) var laid = true
    private(set) var done: [Done] = []
    /// Why a thing is back, by its id.
    private(set) var why: [String: String] = [:]
    /// The one he came back to, to change what he did on it: it asks nothing of him.
    private(set) var visited: Done?
    /// What was said on each thing of the threads in front as he came to them.
    private var seen: [String: [String]] = [:]
    /// The one he is on, which the phone keeps: the view opens there again.
    private(set) var place: String?
    /// The kept place was not read yet: another one stands in front till then.
    private var seeks = false
    /// What he took back that waits after the one he writes on, till he sees it.
    private var restored: Set<String> = []
    /// All that waits, as last read, and what he took back that the list does not say yet.
    private var now: [Part] = []
    private var back: [Part] = []
    private var isOpen = false

    init(_ unit: Unit = .request, at place: String? = nil) {
        self.unit = unit
        self.place = place
    }

    private func thing(_ p: Part) -> String { unit == .request ? p.id : p.thread.id }
    func isDone(_ id: String) -> Bool { visited?.id == id || done.contains { $0.parts.contains { $0.id == id } } }
    /// It was closed or handled elsewhere while it stood in front: greyed, till he goes on.
    func isOver(_ id: String) -> Bool { !isDone(id) && !waits(id) }
    /// All of what stands in front was.
    var over: Bool { left.isEmpty && front.contains { !isDone($0.id) } }
    /// What came to a thread in front since he came to it.
    var fresh: [Part] {
        let threads = Set(front.map(\.thread.id))
        return waiting.filter { p in
            guard threads.contains(p.thread.id), p.unsent == nil else { return false }
            // One with less of it left says nothing new.
            guard let was = seen[p.id] else { return true }
            return !p.said.allSatisfy(was.contains)
        }
    }
    var waiting: [Part] { (now + back).filter { !isDone($0.id) } }
    private func waits(_ id: String) -> Bool { !isDone(id) && (now + back).contains { $0.id == id } }
    /// The things still to do.
    private var still: Set<String> { Set(waiting.map(thing)) }
    var count: Int { still.count }
    /// Another can take the place of the one in front, or that one is over and he can go on.
    var canStep: Bool { at != nil && (left.isEmpty || still.contains { $0 != at }) }
    /// What stands in front, by its id; nil: nothing.
    var at: String? { front.first.map(thing) }
    /// What of it is still to do: he may have handled the rest, here or elsewhere.
    var left: [Part] { front.filter { waits($0.id) } }
    /// Those of them that are not on the screen.
    var rest: [Part] { left.filter { !page.contains($0.id) } }
    /// One that is back, with why where it did not go, while another is in front of him.
    var returned: Part? { waiting.first { (why[$0.id] != nil || restored.contains($0.id)) && !page.contains($0.id) } }

    /// The view is opened again: at the one he was on, with the last he did and all that has not gone yet (`held`), for its Undo.
    mutating func opensAgain(_ held: (Done) -> Bool) {
        let last = done.last?.id, did = done.filter { $0.id == last || $0.onItsWay || held($0) }
        self = OrgCardFlow(unit, at: place)
        done = did
    }

    /// He looks at another part of the threads from here on (`OrgThreadPlaces`): the next read is the order, as when the view opens, and
    /// the one in front stays where it is of that part. What he did, what waits for its Undo and what came back stay his.
    mutating func looksElsewhere() { isOpen = false }

    /// `d` needs him again by a read begun at `began`: that began after the server had what he did (it was asked again, his words did not
    /// answer it, or it was taken back on another screen), or what he put aside has had its time. One that is not there yet stays done.
    private static func again(_ d: Done, _ parts: [Part], _ began: Date?, _ time: Date) -> Bool {
        guard d.parts.contains(where: { p in parts.contains { $0.id == p.id } }) else { return false }
        if let until = d.until, until <= time { return true }
        guard let taken = d.takenAt, let began, !d.undoing, !d.onItsWay else { return false }
        return began >= taken
    }

    /// Each question under the id it had: that of a part goes by its first reply, which may be read before the question is answered. A new
    /// question that joined replies he is through with is one of its own.
    private func named(_ read: [Part]) -> [Part] {
        let did = ((visited.map { [$0] } ?? []) + done).flatMap(\.parts), known = did + front + back + now
        var out = read, ids = Set(read.map(\.id))
        for (i, p) in read.enumerated() {
            guard let q = p.question else { continue }
            let asks = OrgLightCard.thing(q.box, p.thread), was = known.first { k in k.thread.id == p.thread.id && k.rows.contains { OrgLightCard.thing($0.box, k.thread) == asks } }
            let id = was?.id ?? (did.contains { $0.id == p.id } ? "\(p.thread.id)\n\(asks)" : p.id)
            if ids.insert(id).inserted { out[i].id = id }
        }
        return out
    }

    /// The list was read. `settled` false: it is the phone's own copy, whose order does not count yet. `began`: when the last read that
    /// the server answered was asked for. `answered`: the approvals he answered here. `whole`: they are all
    /// read by now. The kept place comes in front when it is read, unless he moved before that or is `writing`.
    mutating func take(_ read: [Part], settled: Bool = true, began: Date? = nil, answered: Set<String> = [], whole: Bool = true, writing: Bool = false, at time: Date = Date()) {
        let parts = named(read), began = settled ? began : nil
        done.removeAll { Self.again($0, parts, began, time) }
        if let v = visited, Self.again(v, parts, began, time) {
            visited = nil
            // Other words of it are said to be new, as on any other in front of him.
            seen[v.id] = v.part.said
        }
        now = parts
        back.removeAll { b in parts.contains { $0.id == b.id } }
        front = front.map { old in parts.first { $0.id == old.id }.map(old.filled) ?? old }
        if !isOpen {
            order = []
            if !front.contains(where: { p in parts.contains { $0.id == p.id } }) { front = [] }
        }
        sync()
        // An approval he answered is a press of his.
        let through = front.filter { p in if case .approval(let id) = p.kind { answered.contains(id) && !waits(p.id) } else { false } }.map(\.id)
        if !through.isEmpty, !front.allSatisfy({ isDone($0.id) }) { leave(through) }
        if !isOpen {
            isOpen = settled
            if front.isEmpty { opens() }
        }
        if seeks, !writing, let place, waiting.contains(where: { $0.isAt(place) }) { opens() }
        if seeks, writing || settled && whole { stays() }
    }

    /// The view opens on the kept place; where that is gone on another of its thread, else on the first.
    private mutating func opens() {
        guard let kept = place else { return come(nil) }
        let one = waiting.first { $0.isAt(kept) }
        if let p = one ?? waiting.first(where: { kept.hasPrefix("\($0.thread.id)\n") }) { show(p.id, keeps: true) } else { come(nil) }
        if one == nil { (place, seeks) = (kept, true) }
    }
    /// The one on the screen is the place from here on.
    private mutating func stays() {
        seeks = false
        if visited == nil { place = front.first { $0.id == page.first }?.place }
    }

    /// The things that are over go, but the one in front; the new ones stand at the end.
    private mutating func sync() {
        var ids: [String] = [], seen = Set<String>()
        for id in waiting.map(thing) where seen.insert(id).inserted { ids.append(id) }
        let had = Set(order)
        order = order.filter { seen.contains($0) || $0 == at } + ids.filter { !had.contains($0) }
    }

    /// The first thing comes in front: as the view opens, and at his press once nothing was left and something came.
    mutating func open() { come(nil) }

    /// `id` comes in front; nil: the first that waits, so nothing does only where nothing is left.
    private mutating func come(_ id: String?) {
        let was = front
        leavesVisited()
        if id == nil { front = []; sync() }
        let id = id ?? order.first
        front = id.map { id in waiting.filter { thing($0) == id } } ?? []
        // He left it: one the list has no more is out.
        back.removeAll { b in was.contains { $0.id == b.id } && !front.contains { $0.id == b.id } }
        sync()
        sees()
        turn(to: front.first?.id)
    }
    /// He goes on from the one he came back to: it is as he did it.
    private mutating func leavesVisited() {
        guard let v = visited else { return }
        visited = nil
        done.append(v)
    }
    private mutating func sees() {
        let threads = Set(front.map(\.thread.id))
        seen = Dictionary(waiting.filter { threads.contains($0.thread.id) }.map { ($0.id, $0.said) }) { a, _ in a }
    }

    /// Request `id` of the thing in front, and those after it that fit.
    mutating func turn(to id: String?) {
        page = id.map { [$0] } ?? []
        stays()
        restored.subtract(page)
        laid = unit == .request || rest.isEmpty
    }

    /// `count` Requests of the thread fit the screen whole, from the first one there.
    mutating func lays(_ count: Int) {
        guard !laid else { return }
        page = fitting.prefix(max(1, count)).map(\.id)
        restored.subtract(page)
        laid = true
    }
    /// The first Request of the page, though it is over by now, and those after it.
    var fitting: [Part] { front.drop { $0.id != page.first }.filter { $0.id == page.first || waits($0.id) } }

    /// The place in the order of what stands in front.
    private var here: Int? { at.flatMap { id in order.firstIndex(of: id) } }

    // MARK: - What he presses

    /// He is through with `part`. The next one is in front at once: of the same thread while it has one, else the thing after it.
    mutating func finish(_ part: Part, _ said: String, _ way: Done.Way, with: [Part] = []) {
        done.removeAll { $0.id == part.id }
        var was: [Done] = []
        if var v = visited, v.id == part.id {
            v.was = []
            was = [v]
            visited = nil
        }
        done.append(Done(part: part, said: said, way: way, with: with, was: was))
        for p in [part] + with { why[p.id] = nil }
        leave([])
    }

    private mutating func leave(_ over: [String]) {
        guard let here = at else { return sync() }
        front.removeAll { over.contains($0.id) }
        page.removeAll(where: over.contains)
        guard left.isEmpty else {
            // One he handled stands greyed where it is while another of the screen waits.
            if !page.contains(where: waits) { turn(to: left[0].id) }
            return
        }
        let next = next(to: here)
        order.removeAll { $0 == here }
        come(next)
    }

    /// The thing still to do that comes after `here`, or before it.
    private func next(to here: String, by: Int = 1) -> String? {
        let i = order.firstIndex(of: here) ?? 0, round = Array(order[i...].dropFirst() + order[..<i]), ids = still
        return by > 0 ? round.first(where: ids.contains) : round.last(where: ids.contains)
    }

    /// Skip (1) and back (-1): it keeps its place and comes again after the others.
    mutating func step(_ by: Int) {
        guard canStep, let at else { return }
        come(next(to: at, by: by))
    }

    /// Part `id` is in front of him, and the one he was on comes right after it. `keeps`: each keeps its place.
    mutating func show(_ id: String, keeps: Bool = false) {
        guard let p = waiting.first(where: { $0.id == id }) else { return }
        let one = thing(p)
        if at == one, page.contains(id) { return }
        if !keeps, let at, at != one { puts(one, before: at) }
        come(one)
        turn(to: id)
    }
    private mutating func puts(_ one: String, before at: String?) {
        order.removeAll { $0 == one }
        order.insert(one, at: at.flatMap(order.firstIndex) ?? 0)
    }

    /// What came to the thread in front, at his press.
    mutating func showsFresh() {
        guard let x = fresh.first else { return }
        guard unit == .thread || x.id == at else {
            if over { step(1) }
            return show(x.id)
        }
        let all = waiting.filter { thing($0) == at }
        front = front.map { old in all.first { $0.id == old.id } ?? old } + all.filter { p in !front.contains { $0.id == p.id } }
        sees()
        turn(to: x.id)
    }

    /// He comes back to one that went, to see what he chose and to choose another.
    mutating func visit(_ id: String) {
        leavesVisited()
        guard let i = done.firstIndex(where: { $0.id == id }) else { return }
        let d = done.remove(at: i), one = thing(d.part), was = front
        visited = d
        if at != one { puts(one, before: at) }
        front = [d.part] + waiting.filter { thing($0) == one && $0.id != id }
        back.removeAll { b in was.contains { $0.id == b.id } && !front.contains { $0.id == b.id } }
        sync()
        sees()
        turn(to: id)
        laid = true
    }

    /// The first of card `id` that waits comes in front (a push named it). False: nothing of it does.
    mutating func go(toCard id: String) -> Bool {
        guard let p = waiting.first(where: { $0.thread.id == id }) else { return false }
        show(p.id, keeps: true)
        stays()
        return true
    }

    /// He took it back: it is in front again, and after it what that press ended with it. `writing`: he writes on the one in front,
    /// which stays there; it comes right after that. A change he took back leaves what he had chosen before.
    mutating func undo(_ id: String, writing: Bool = false) {
        if changesBack(id) {
            if !writing { visit(id) }
            return
        }
        guard writing, at != nil else {
            reopen(id, at: here ?? 0)
            return show(id, keeps: true)
        }
        if reopen(id, at: here.map { $0 + 1 } ?? 0) { restored.insert(id) }
    }

    /// What became of one he did.
    mutating func change(_ id: String, _ change: (inout Done) -> Void) {
        if visited?.id == id { change(&visited!) } else if let i = done.firstIndex(where: { $0.id == id }) { change(&done[i]) }
    }

    /// What its card says of it, where it stands.
    mutating func says(_ id: String, _ words: String) { why[id] = words }

    /// It did not go: it comes right after the one he is at, and says why.
    mutating func fails(_ id: String, _ words: String) {
        if changesBack(id) { return change(id) { $0.note = words } }
        if reopen(id, at: here.map { $0 + 1 } ?? 0) { why[id] = words }
    }

    /// What he had done on it before the change is what stands. False: `id` was no change.
    private mutating func changesBack(_ id: String) -> Bool {
        if visited?.id == id { leavesVisited() }
        guard let i = done.firstIndex(where: { $0.id == id }), let was = done[i].was.first else { return false }
        done.remove(at: i)
        done.append(was)
        return true
    }

    @discardableResult
    private mutating func reopen(_ id: String, at place: Int) -> Bool {
        if visited?.id == id { leavesVisited() }
        guard let i = done.firstIndex(where: { $0.id == id }) else { return false }
        let parts = done.remove(at: i).parts
        back += parts.filter { p in !(now + back).contains { $0.id == p.id } }
        for p in parts { seen[p.id] = (now + back).first { $0.id == p.id }?.said }
        var ids: [String] = []
        for one in parts.map(thing) where !(order + ids).contains(one) { ids.append(one) }
        order.insert(contentsOf: ids, at: place)
        return true
    }

    /// He looks at them the other way: anew, from what he was at.
    mutating func looks(by unit: Unit) {
        guard unit != self.unit else { return }
        leavesVisited()
        let here = left.first { page.contains($0.id) } ?? left.first ?? waiting.first
        self.unit = unit
        front = []
        order = []
        sync()
        if let here { show(here.id, keeps: true) } else { page = [] }
    }

    /// How long after a press of his that brought the next one nothing of that one takes a press: the second of a double tap was
    /// meant for the one before. By the press, not by when the next one came.
    static let settle: TimeInterval = 0.4
    static func early(_ now: Date, dealtAt: Date) -> Bool { now.timeIntervalSince(dealtAt) < settle }

    /// What stands on one that was closed or handled elsewhere.
    static func overWords(closed: Bool) -> String { closed ? "Closed meanwhile" : "Handled elsewhere" }
}

/// Nothing of the Card view scrolls: words too long for the screen turn pages, and a thread shows the Requests that fit whole.
enum OrgCardPaging {
    /// What a page keeps of the one before it, and the least of an answer that is worth a page.
    static let overlap: CGFloat = 44, least: CGFloat = 92

    /// More is there: the words (`whole`) are taller than what shows of them.
    static func turns(whole: CGFloat, seen: CGFloat) -> Bool { whole > seen + 3 }
    static func atEnd(_ at: CGFloat, whole: CGFloat, seen: CGFloat) -> Bool { at + seen >= whole - 3 }

    /// Where More goes from `at`: a page on, from the last back to the first.
    static func next(_ at: CGFloat, whole: CGFloat, seen: CGFloat) -> CGFloat {
        atEnd(at, whole: whole, seen: seen) ? 0 : min(at + max(seen - overlap, seen / 2), whole - seen)
    }

    /// The options follow the words, on their last page: under them only a few lines of the words would be left. `rest`: what else
    /// stands with them in `room`.
    static func follows(words: CGFloat, options: CGFloat, rest: CGFloat, room: CGFloat) -> Bool {
        options > 0 && words + options + rest > room && room - options - rest < least
    }

    static func moreWords(end: Bool, follows: Bool) -> String {
        end ? "Back to the start" : follows ? "More, then your choices" : "More"
    }

    /// How many Requests of these heights fit in `room`, one at the least; `line`: what names the others takes.
    static func fits(_ heights: [CGFloat], room: CGFloat, line: CGFloat) -> Int {
        var sum: CGFloat = 0, count = 0
        for (i, h) in heights.enumerated() {
            sum += h
            guard sum + (i + 1 < heights.count ? line : 0) <= room else { continue }
            count = i + 1
        }
        return max(1, count)
    }
}
