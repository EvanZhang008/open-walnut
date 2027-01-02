import SwiftUI
import UIKit

/// Where he is on the lighter Threads page and what it shows of that (`OrgLight` holds the rules). Its views tell it their
/// frames and the list its scroll; what comes of it goes to `look`, which only the few small views over the list read and which
/// is written after a layout and only when it changed: nothing here draws a card again.
@MainActor
final class OrgLightPage {
    @MainActor @Observable
    final class Look {
        fileprivate(set) var replies: [OrgLight.Reply] = []
        /// The card whose heading is pinned.
        fileprivate(set) var pinned: String?
        fileprivate(set) var tail = OrgLight.tail(rest: nil, height: 0, head: 0)
        /// The part of the page between its bar and its end.
        fileprivate(set) var height: CGFloat = 0
        /// Moves when a card has to be drawn again for something the page remembers of it.
        fileprivate(set) var turn = 0
        /// The reply the page took him to: a screen reader's focus goes to its title.
        fileprivate(set) var arrived: String?
        /// The first of what came since he looks that he has not had on his screen: the page's "New" key goes to it.
        fileprivate(set) var news: String?
        /// The list of what he watches, over the page (`OrgLightWatched`).
        var watchOpen = false
    }
    let look = Look()

    weak var window: OrgCardWindow? {
        didSet { if window !== oldValue { window?.moved = { [weak self] in self?.pinned(); self?.settleSoon() } } }
    }
    weak var feed: OrgThreadFeedHold?
    var visit = OrgListVisit()

    // MARK: - The cards

    @MainActor private final class Made {
        let boxes = OrgThreadCardMemo()
        var input: OrgLightCard.Input?
        var card = OrgLightCard()
        /// Every message it was drawn with in this look (`OrgLightCard.thing`); nil: not drawn yet. `came`: those after the first draw.
        var known: Set<String>?
        var came: Set<String> = []
        /// When he was through with each reply that stands, by its box.
        var done: [String: Date] = [:]
        /// What waits to be drawn, each with its Request.
        var waits: [String: String] = [:]
        /// The card's name among the drafts.
        var drafts = ""
        /// His message whose answer is being written on it ("": none), while it is: that stands there already, so saved it is not held.
        var writes: String?
        func holdsWords(_ box: String) -> Bool { OrgLight.hasWords(OrgThreadFollowUpDraft.boxKey(card: drafts, box: box)) }
    }
    private var made: [String: Made] = [:]
    private var visits: [String: OrgLightCard.Visit] = [:]
    /// The cards that stand open among the rows of a group, for as long as he looks at it.
    private var standing: Set<String> = []
    private var replies: [OrgLight.Reply] = []
    /// The cards of the list's open part, in this visit's order.
    private(set) var order: [String] = []
    /// The order the next draw keeps.
    private var kept: [String]?

    /// Card `t` as it is drawn now. Worked out again only when something it is made of changed.
    func card(_ t: OrgThread, reads: OrgThreadReads, sent: [OrgThreadSent], stay: OrgLightCard.Stay, approvals: [OrgLightCard.Approval], canReply: Bool,
              live: OrgThread? = nil, drafts: String, byReply: Bool, drawn: OrgDrawnOpen) -> OrgLightCard {
        let m = made[t.id] ?? Made()
        made[t.id] = m
        m.drafts = drafts
        let boxes = m.boxes.boxes(.init(thread: t, shared: reads.shared, now: reads.now, decision: reads.waitsOnHim, bodyless: reads.bodyless, byReply: byReply, sent: sent, aside: true, unlisted: reads.unlisted)) {
            reads.boxes(byReply: byReply, sent: sent, aside: true)
        }
        if !drawn.has(t.id), let boxes {
            // Words he left on a reply keep it, and so its card, whole.
            let holds = (boxes.open + boxes.earlier).map(\.key).filter(m.holdsWords)
            if !holds.isEmpty { visits[t.id, default: .init()].drafts.formUnion(holds) }
        }
        var x = OrgLightCard.Input(thread: t, boxes: boxes, canReply: canReply, now: reads.now, sent: sent, approvals: approvals, visit: visit(t.id), stay: stay)
        x.live = live
        x.cardAck = reads.cardAckDrawn(boxes, entries: boxes == nil ? reads.entries() : nil) != nil
        if let boxes {
            let open = ([boxes.decision].compactMap { $0 } + boxes.open).map(\.key) + x.visit.drafts
            x.place = drawn.draw(t.id, open: open + sent.compactMap(\.filed), quiet: OrgLightCard.quiet(x))
        }
        if m.input == x { return m.card }
        m.input = x
        var card = OrgLightCard.of(x)
        let more = comes(t, boxes, sent, card, m)
        if !more.isEmpty {
            m.waits.merge(more) { $1 }
            visits[t.id, default: .init()].held.formUnion(more.keys)
            // Words of his that came with it, and were not sent from here, would move what he sees as it does.
            let stood = m.card.requests.flatMap(\.rows).flatMap(\.box.messages).map(\.id) + sent.compactMap(\.filed)
            let its = ((boxes?.open ?? []) + (boxes?.earlier ?? []) + [boxes?.decision].compactMap { $0 }).filter { $0.kind != .waiting && more[OrgLightCard.thing($0, t)] != nil }
            visits[t.id]?.heldWords.formUnion(Set(its.flatMap(\.messages).map(\.id)).subtracting(stood))
            x.visit = visit(t.id)
            m.input = x
            card = OrgLightCard.of(x)
        }
        card.keepsPlaces(of: m.card)
        m.card = card
        let rows = card.requests.flatMap(\.rows)
        for r in rows where r.state == .decides || r.change != nil { visits[t.id, default: .init()].asked[OrgLightCard.drawn(r.box, t)] = r.decision }
        let now = Date(), waits = Set(rows.filter(\.state.waits).map(\.box.key))
        if let folded = visits[t.id]?.folded, !folded.isDisjoint(with: waits) { visits[t.id]?.folded.subtract(waits) }
        let was = m.done
        m.done = [:]
        for r in rows where r.settled && !r.folded { m.done[r.box.key] = was[r.box.key] ?? now }
        return card
    }

    /// An answer grows on card `id`, to his message `his` ("": to none); nil: no more.
    func writes(_ his: String?, on id: String) { made[id]?.writes = his }

    /// When he was through with reply `box` of card `id`: its minute began then.
    func doneAt(_ box: String, on id: String) -> Date? { made[id]?.done[box] }

    // MARK: - What comes while he looks

    /// The new messages of card `t` that wait to be drawn: it is in front of him, and they would move something he sees. `card`:
    /// the card with them on it. Each with its Request.
    private func comes(_ t: OrgThread, _ boxes: OrgThreadBoxes.Boxes?, _ sent: [OrgThreadSent], _ card: OrgLightCard, _ m: Made) -> [String: String] {
        // His own words are his press: they show at once.
        var all: [OrgThreadBoxes.Box] = (boxes?.open ?? []) + (boxes?.earlier ?? [])
        if let own = boxes?.decision { all.append(own) }
        // And what stands there with the same words is nothing new, whatever the server calls it by now.
        let stood = Dictionary(m.card.requests.flatMap(\.rows).map { ($0.box.key, $0.box) }) { a, _ in a }
        all.removeAll { b in b.sending != nil || sent.contains { $0.filed == b.key || $0.row == b.key } || (b.text != nil && stood[b.key]?.text == b.text && stood[b.key]?.at == b.at) }
        let now = Set(all.map { OrgLightCard.thing($0, t) }), had = m.known, held = visits[t.id]?.held ?? []
        m.known = (had ?? []).union(now)
        // On a page still opening (the phone's own copy, before the first read) everything is there at once.
        guard kept != nil else { return [:] }
        guard let had else { m.came = now; return [:] }
        let new = now.subtracting(had).subtracting(held)
        guard !new.isEmpty else { return [:] }
        m.came.formUnion(new)
        var out: [String: String] = [:]
        for q in card.requests {
            let its = q.standing.map { OrgLightCard.thing($0.box, t) }.filter(new.contains)
            let grew = m.writes.map { his in card.writing(his)?.id == q.id } ?? false
            if !its.isEmpty, !grew, moves(q.id, on: t.id, m.card) { for one in its { out[one] = q.id } }
        }
        return out
    }

    /// Something new at the end of Request `q` of card `id` would move what he sees. `card`: as it is drawn.
    private func moves(_ q: String, on id: String, _ card: OrgLightCard) -> Bool {
        guard let sees, let f = window?.frame(of: id), f.maxY > sees.lowerBound, f.minY < sees.upperBound else { return false }
        // At the end of its Request; a new one at the end of them all; one that was handled whole comes back anywhere under the head.
        let live = card.live, at = live.first { $0.id == q } ?? (card.requests.contains { $0.id == q } ? nil : live.last)
        let last = at?.standing.last?.box.key ?? OrgLightCard.headKey
        guard let place = window?.frame(of: OrgLight.id(id, last)) else { return true }
        return place.maxY < sees.upperBound
    }

    /// What waited on card `id` is drawn. False: nothing did.
    @discardableResult
    private func shows(_ id: String) -> Bool {
        guard visits[id]?.held.isEmpty == false else { return false }
        visits[id]?.held = []
        visits[id]?.heldWords = []
        made[id]?.waits = [:]
        look.turn += 1
        return true
    }

    /// What he handled of `q` on card `id` goes behind its line now: he pressed the word beside it.
    func folds(_ q: String, on id: String) {
        guard let m = made[id], let q = m.card.requests.first(where: { $0.id == q }) else { return }
        let done = goes(q, m, on: id)
        guard !done.isEmpty else { return }
        // What stands under it stays where it is, so the line he is left with is there too, however tall the answer was.
        var gone = Set(done.map(\.box.key))
        if done.count == q.standing.count { gone.formUnion([q.headKey, q.writeKey]) }
        let here = m.card.live.flatMap { one in [one.headKey, one.writeKey] + one.standing.map(\.box.key) } + [OrgLightCard.footKey]
        let under = here.filter { !gone.contains($0) }.map { OrgLight.id(id, $0) } + order.filter { $0 != id }
        if let scroll = window?.scroll, let low = done.compactMap({ window?.frame(of: OrgLight.id(id, $0.box.key))?.maxY }).max() {
            let places = under.compactMap { key in window?.frame(of: key).map { (key: key, y: $0.minY) } }.filter { $0.y >= low - 1 }.sorted { $0.y < $1.y }
            pin = Pin(card: id, places: places, from: scroll.contentOffset.y, till: Date().addingTimeInterval(1))
        }
        fold(done, on: id)
    }
    /// What of `q` may go behind its line: nothing where he is in a box of it or left words in one, no choice that waits to go, nor what the server has as unread.
    private func goes(_ q: OrgLightCard.Request, _ m: Made, on id: String) -> [OrgLightCard.Row] {
        guard !q.inUse(visit.card(id), holds: m.holdsWords) else { return [] }
        let served = (m.input?.live ?? m.input?.thread)?.status5?.messages ?? [:]
        return q.standing.filter { r in
            r.settled && r.state.ended?.note == nil && !(r.box.named?.id.flatMap { served[$0] }.map { [OrgKeysBelow.Status.read.rawValue, OrgKeysBelow.Status.decide.rawValue].contains($0) } ?? false)
        }
    }
    private func fold(_ rows: [OrgLightCard.Row], on id: String) {
        visits[id, default: .init()].folded.formUnion(rows.map(\.box.key))
        visits[id]?.drafts.subtract(rows.map(\.box.key))
        look.turn += 1
    }

    /// Something of a card goes from above what he sees: the first of these places that moves by it stays where it is on his screen.
    private struct Pin {
        let card: String
        var places: [(key: String, y: CGFloat)]
        /// He pressed it away: where the scroll stood then. The list may come back to its own, shorter end by itself before or after the
        /// rows are laid out, so the place is put back where it was, not moved on by what changed.
        var from: CGFloat?
        let till: Date
    }
    private var pin: Pin?
    private func pinned() {
        guard let p = pin, let window else { return }
        guard Date() < p.till else { pin = nil; return }
        guard let (key, was, y) = p.places.lazy.compactMap({ p in window.frame(of: p.key).map { (p.key, p.y, $0.minY) } }).first(where: { abs($0.2 - $0.1) > 0.5 }) else { return }
        guard let from = p.from, let scroll = window.scroll else {
            pin?.places = [(key, y)]
            feed?.grewAbove(in: p.card, by: y - was)
            return
        }
        guard !scroll.isTracking else { pin = nil; return }
        let to = max(-scroll.adjustedContentInset.top, from + y - was)
        guard abs(scroll.contentOffset.y - to) > 0.5 else { return }
        feed?.pageScrolls(0.3)
        scroll.contentOffset.y = to
    }

    /// The reply in `box` is his to read again: its Request goes from among the handled ones to those that wait, and it stays where it
    /// is on his screen. For as long as the server may take to say so.
    func keeps(_ box: String, on id: String) {
        let key = OrgLight.id(id, box)
        guard let y = window?.frame(of: key)?.minY else { return }
        pin = Pin(card: id, places: [(key, y)], till: Date().addingTimeInterval(8))
    }

    private var wake: Task<Void, Never>?
    /// How long what he handled stands where it is.
    var minute = OrgAckStay.holdSeconds
    /// A minute after he handled the last of a Request, what is handled of it folds, once none of what goes or comes with that is on
    /// his screen. Never where he writes.
    private func foldsHandled(_ v: OrgLight.View, bottom: CGFloat) {
        let now = Date()
        var soon: Date?
        for id in Set(order).union(opened) where feed?.isWriting(in: id) != true {
            guard let m = made[id], !m.done.isEmpty else { continue }
            func inSight(_ key: String) -> Bool { window?.frame(of: OrgLight.id(id, key)).map { $0.maxY > v.top && $0.minY < bottom } ?? false }
            for q in m.card.live {
                let done = goes(q, m, on: id)
                guard !done.isEmpty, let last = done.compactMap({ m.done[$0.box.key] }).max() else { continue }
                let due = last.addingTimeInterval(minute)
                guard due <= now else { soon = min(soon ?? due, due); continue }
                let whole = done.count == q.standing.count, live = m.card.live.count
                var parts = done.map(\.box.key)
                if whole { parts += [q.headKey, q.writeKey] } else if !q.folds { parts.append(q.headKey) }
                // Its first line of handled Requests comes under the card's head; its foot is another with fewer Requests.
                if whole, m.card.past.isEmpty { parts.append(OrgLightCard.headKey) }
                let rest = q.standing.filter { r in !done.contains { $0.id == r.id } }
                // Its own box comes where the row for his answer goes, and his words over the answer they still wait for.
                if q.hasOwnRow, !rest.contains(where: \.own) { parts += rest.suffix(1).map(\.box.key) }
                if done.contains(where: { !$0.box.messages.isEmpty }) { parts += rest.filter(\.box.messages.isEmpty).map(\.box.key) }
                if whole, live <= 2 { parts.append(OrgLightCard.footKey) }
                guard !parts.contains(where: inSight) else { continue }
                var stays = [OrgLightCard.headKey, OrgLightCard.footKey]
                for one in m.card.live { stays += [one.headKey, one.writeKey] + one.standing.map(\.box.key) }
                if let key = stays.first(where: { !parts.contains($0) && inSight($0) }), let y = window?.frame(of: OrgLight.id(id, key))?.minY {
                    pin = Pin(card: id, places: [(OrgLight.id(id, key), y)], till: now.addingTimeInterval(1))
                }
                fold(done, on: id)
                // One at a time: the next is looked at once the list is laid out again.
                return
            }
        }
        wake?.cancel()
        wake = soon.map { at in
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(max(0.1, at.timeIntervalSinceNow + 0.1)))
                if !Task.isCancelled { self?.settleSoon() }
            }
        }
    }

    /// What the page remembers of card `id` in this look at it.
    func visit(_ id: String) -> OrgLightCard.Visit {
        if let v = visits[id] { return v }
        let v = OrgLightCard.Visit()
        visits[id] = v
        return v
    }

    /// His change of the question `reply` of card `id` is on its way, or did not go (`refused`).
    func changes(_ id: String, _ reply: String, refused: Bool) {
        guard visit(id).refused.contains(reply) != refused else { return }
        if refused { visits[id]?.refused.insert(reply) } else { visits[id]?.refused.remove(reply) }
        look.turn += 1
    }

    /// The cards of the list's open part as this draw has them. `keeps`: the server's own, whose order stands.
    /// `rows`: those that stand open in the groups below.
    func draws(_ lead: [(OrgThread, OrgLightCard)], rows: [(OrgThread, OrgLightCard)], keeps: Bool) {
        let cards = lead + rows, now = cards.flatMap { $1.replies(of: $0) }
        order = cards.map(\.0.id)
        // The server's first read takes the place of the phone's own copy, which he may have begun to read.
        if keeps, kept == nil, isOpen { stood = left }
        kept = keeps ? lead.map(\.0.id) : nil
        guard now != replies else { return }
        replies = now
        settleSoon()
    }

    /// The visit's own order of the cards: new ones after those he has in front of him.
    func ordered(_ cards: [OrgThread]) -> [OrgThread] {
        let by = Dictionary(cards.map { ($0.id, $0) }) { a, _ in a }
        return OrgLight.order(cards.map(\.id), kept: kept ?? []).compactMap { by[$0] }
    }
    /// Card `id` of a group stands open where it is, never as a row alone: `now` it has something of his (words not sent, an
    /// approval, a write that was refused).
    func stands(_ id: String, now: Bool) -> Bool {
        if now { standing.insert(id) }
        return standing.contains(id)
    }
    /// He came back to the page: a new look at it. Those of `ids` keep what they show.
    func startOver(keeping ids: Set<String>) {
        visits = visits.filter { ids.contains($0.key) }
        for (id, m) in made where !ids.contains(id) { (m.known, m.came, m.done, m.waits) = (nil, [], [:], [:]) }
        standing = []
        kept = nil
        his = false
        isOpen = false
        stood = nil
        look.turn += 1
    }

    /// Card `id` as it was last drawn, and one reply of it.
    func card(_ id: String) -> OrgLightCard? { made[id]?.card }
    func row(_ box: String, on id: String) -> OrgLightCard.Row? {
        made[id]?.card.requests.lazy.flatMap(\.rows).first { $0.box.key == box }
    }

    /// His presses that put a reply aside or take that back, by its id.
    var puts = OrgLightPuts()
    /// What his choices and his words read beside what he pressed on.
    var besides = OrgLightBesides() { didSet { if besides != oldValue { look.turn += 1 } } }

    // MARK: - Frames

    /// The cards he opened among the rows of the groups.
    private var opened: Set<String> = []
    private var end: CGFloat = 0
    private var seen: ClosedRange<CGFloat>?
    private var held: OrgLight.Held?
    private var going: String?
    private var present: String?
    private var due = false

    func opens(_ id: String, _ on: Bool) {
        if on { opened.insert(id) } else { opened.remove(id) }
        settleSoon()
    }
    /// The list's rows end at `y`.
    func laid(end y: CGFloat) { end = y; settleSoon() }

    /// The list's keeper moved the scroll by `dy` as something above took another height: he did not.
    func shifted(by dy: CGFloat) { if let h = held { held = .init(id: h.id, at: h.at + dy) } }
    /// How tall the pinned heading is at his text size.
    func measured(head: CGFloat) { headHeight = head; settleSoon() }
    private var headHeight = OrgLight.View().head

    /// The list scrolled: `seen` is what of it he sees between its bars.
    func scrolled(_ seen: ClosedRange<CGFloat>) { self.seen = seen; settleSoon() }
    /// Asked of the list itself where there is one.
    private var sees: ClosedRange<CGFloat>? { window?.seen ?? seen }
    private var view: OrgLight.View? {
        sees.map { OrgLight.View(top: $0.lowerBound, free: $0.upperBound, head: headHeight) }
    }

    private func frame(_ id: String?) -> OrgLight.Frame? { replies.first { $0.id == id }.flatMap(frame) }
    /// Where a reply stands is the list's own word (`OrgCardWindow.frame`): it knows of those it draws as an empty space too, and of
    /// none whose view is gone.
    private func frame(_ r: OrgLight.Reply) -> OrgLight.Frame? {
        window?.frame(of: r.id).map { .init(id: r.id, top: $0.minY, bottom: $0.maxY) }
    }

    /// Once after a layout or a frame of his scroll, never inside it.
    private func settleSoon() {
        guard !due else { return }
        due = true
        Task { @MainActor in due = false; settle() }
    }

    private func settle() {
        pinned()
        guard let v = view, let bottom = sees?.upperBound else { return }
        let frames = replies.compactMap(frame)
        if let h = held, going == nil, !h.holds(v.top) { held = nil }
        present = OrgLight.present(frames, in: v, held: held, going: going)
        let ids: [String] = order + opened.subtracting(order)
        let cards: [(id: String, top: CGFloat, bottom: CGFloat)] = ids.compactMap { id in window?.frame(of: id).map { (id: id, top: $0.minY, bottom: $0.maxY) } }
        let pinned = OrgLight.pinned(cards, in: v)
        let last = replies.last { $0.waits }.flatMap(frame)
        left = present.flatMap { id in
            guard v.top > 1 || replies.contains(where: { $0.id == id && $0.waits }) else { return nil }
            return frame(id).map { .init(id: id, y: $0.top - v.top) }
        }
        set(\.replies, replies)
        set(\.pinned, pinned)
        window?.covered = pinned == nil ? 0 : v.head
        set(\.news, news)
        set(\.height, max(0, bottom - v.top))
        // It never shrinks in front of him: the page would drop under him as he handles its last reply.
        set(\.tail, max(OrgLight.tail(rest: last.map { end - $0.top }, height: bottom - v.top, head: v.head), min(look.tail, (bottom - end).rounded(.up))))
        // What waited on a card is drawn once nothing he sees moves by it.
        if going == nil { for (id, m) in made where !m.waits.isEmpty && !m.waits.values.contains(where: { moves($0, on: id, m.card) }) { shows(id) } }
        foldsHandled(v, bottom: bottom)
    }
    /// The first that came and waits for him, and that he has not had on his screen.
    private var news: String? {
        for id in order {
            guard let m = made[id], !m.came.isEmpty, let t = m.input?.thread else { continue }
            if let h = m.card.held.first { return h.id }
            if let r = m.card.rows.first(where: { $0.state.waits && m.came.contains(OrgLightCard.thing($0.box, t)) && !OrgHadOnScreen.shared.had($0.box, on: id) }) { return OrgLight.id(id, r.box.key) }
        }
        return nil
    }
    private func set<V: Equatable>(_ path: ReferenceWritableKeyPath<Look, V>, _ value: V) { if look[keyPath: path] != value { look[keyPath: path] = value } }

    // MARK: - Where he goes

    /// He scrolled or pressed since the page opened: it never opens again under him.
    private(set) var his = false
    /// It stands where it opened.
    private var isOpen = false
    /// Where he was in the phone's own copy as the first read took its place.
    private var stood: OrgLight.Left?
    /// It goes to a card someone asked for (a push): that is where it opens.
    func brought() { his = true }

    /// What he pressed on: he is at it till he scrolls on.
    func pressed(_ id: String) {
        his = true
        guard let v = view else { return }
        held = .init(id: id, at: v.top)
        settleSoon()
    }

    /// He scrolls himself: the page goes nowhere on its own any more.
    func touched() {
        his = true
        if look.watchOpen { look.watchOpen = false }
    }

    /// To the next one that waits for a decision, or only to be read.
    func next(decides: Bool) {
        if let id = OrgLight.next(present, in: replies, decides: decides, top: present.flatMap { window?.frame(of: start($0)) }?.minY, in: view ?? .init()) { go(to: id) }
    }

    /// Where he is taken for reply `id`: to its Request's title, where it is the first that stands under it, else to the reply itself.
    private func start(_ id: String) -> String {
        let p = id.split(separator: "\n", maxSplits: 1).map(String.init)
        guard p.count == 2, let q = made[p[0]]?.card.live.first(where: { $0.title != nil && $0.standing.first?.box.key == p[1] }) else { return id }
        return OrgLight.id(p[0], q.headKey)
    }
    /// `start`: the whole of it, from its title on.
    private func place(_ id: String, top: CGFloat, start whole: Bool = true) -> OrgListPlace? {
        let p = id.split(separator: "\n", maxSplits: 1).map(String.init)
        guard p.count == 2 else { return nil }
        return OrgListPlace(rows: [.init(key: whole ? start(id) : id, thread: p[0], card: p[0], top: top)])
    }

    /// Takes him to reply `id`: its start under the heading. From far it starts a little short of it, so he sees it come.
    func go(to id: String) {
        guard let window, let feed, view != nil, window.scroll != nil else { return }
        his = true
        pin = nil
        visit.ride.start(cut: { [weak self] in
            self?.going = nil
            self?.settleSoon()
        }) { [weak self, visit] in
            if await self?.ride(to: id, visit, window, feed) == true { self?.arrived(id) }
        }
        going = id
        held = nil
        if look.arrived != nil { look.arrived = nil }
        let card = String(id.prefix { $0 != "\n" })
        window.keep(card)
        shows(card)
        settleSoon()
    }

    /// False: another took over, or there is no such reply.
    private func ride(to id: String, _ visit: OrgListVisit, _ window: OrgCardWindow, _ feed: OrgThreadFeedHold) async -> Bool {
        guard let v = view, let scroll = window.scroll else { return false }
        let top = v.head + OrgLight.View.gap
        guard let place = place(id, top: top) else { return false }
        if !UIAccessibility.isReduceMotionEnabled {
            let screen = v.free - v.top, y = scroll.contentOffset.y + scroll.adjustedContentInset.top
            if let f = window.at(place), abs(f - y) > screen, let near = self.place(id, top: top + (f > y ? 0.6 : -0.6) * screen) {
                await visit.comeBack(to: near, window, feed, rests: 1) {}
            }
            guard !Task.isCancelled else { return false }
            if let f = window.at(place), abs(f - (scroll.contentOffset.y + scroll.adjustedContentInset.top)) > 1 {
                feed.pageScrolls(0.5)
                let y = window.offset(f), start = Date()
                scroll.setContentOffset(CGPoint(x: 0, y: y), animated: true)
                while !Task.isCancelled, abs(scroll.contentOffset.y - y) > 0.5, Date().timeIntervalSince(start) < 0.5 { try? await Task.sleep(for: .milliseconds(16)) }
            }
        }
        guard !Task.isCancelled else { return false }
        await visit.comeBack(to: place, window, feed) {}
        return !Task.isCancelled
    }

    private func arrived(_ id: String) {
        going = nil
        if let v = view { held = .init(id: id, at: v.top) }
        look.arrived = id
        settleSoon()
    }

    /// Where the page opens, over the replies of its first draw; nil: at its top. `left`: where he left it the last time.
    func opening(_ left: OrgLight.Left?) -> (id: String, place: OrgListPlace)? {
        let left = isOpen ? stood : left
        guard case .reply(let id, let y) = OrgLight.opening(replies, left: left), let place = place(id, top: y ?? headHeight + OrgLight.View.gap, start: y == nil) else { return nil }
        return (id, place)
    }
    /// Nil: its own top.
    func opened(at id: String?) {
        isOpen = true
        if let id, let v = view { held = .init(id: id, at: v.top) }
        settleSoon()
    }

    /// Where he leaves it: the reply he is at. Nil: at the page's top with that one handled, where it opens as if anew.
    private(set) var left: OrgLight.Left?
}
