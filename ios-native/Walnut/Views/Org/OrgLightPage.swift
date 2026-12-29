import SwiftUI
import UIKit

/// What he writes in the one writing sheet: a reply, his own answer to a question, or words to the thread.
struct OrgLightWriting: Identifiable, Equatable {
    enum What: Equatable { case reply, answer, thread }
    let what: What
    let card: String
    /// The reply it is written on; nil for the thread.
    var box: String? = nil
    /// Which reply that box drew as he began (`OrgLightCard.drawn`).
    var reply: String? = nil
    /// The words he answers, or the thread's title.
    let title: String
    /// The question he answers, as the thread has it, and what his answer names.
    var asked: String? = nil
    var names: OrgThreadAsked? = nil
    /// The agent's question, over his own answer to it.
    var question: String? = nil
    let draftKey: String
    var id: String { draftKey }

    var heading: String {
        switch what {
        case .reply: return "Write a reply"
        case .answer: return OrgLight.ownAnswer
        case .thread: return "Reply to thread"
        }
    }
}

/// Where he is on the lighter Threads page and what it shows of that (`OrgLight` holds the rules). Its views tell it their
/// frames and the list its scroll; what comes of it goes to `look`, which only the few small views over the list read and which
/// is written after a layout and only when it changed: nothing here draws a card again.
@MainActor
final class OrgLightPage {
    @MainActor @Observable
    final class Look {
        fileprivate(set) var replies: [OrgLight.Reply] = []
        /// The reply he is at.
        fileprivate(set) var present: String?
        fileprivate(set) var key = OrgLight.Key.none
        /// How much taller the strip under the key stands (`OrgLight.strip`).
        fileprivate(set) var strip: CGFloat = 0
        /// The card whose heading is pinned.
        fileprivate(set) var pinned: String?
        fileprivate(set) var tail = OrgLight.tail(rest: nil, height: 0, head: 0)
        /// The part of the page between its bar and the floating key's edge.
        fileprivate(set) var height: CGFloat = 0
        /// Moves when a card has to be drawn again for something the page remembers of it.
        fileprivate(set) var turn = 0
        /// The reply the page took him to: a screen reader's focus goes to its title.
        fileprivate(set) var arrived: String?
        /// The drafts whose words did not go after he had closed the sheet they were sent from.
        fileprivate(set) var unsent: Set<String> = []
        var listOpen = false { didSet { if listOpen { watchOpen = false } } }
        /// The list of what he watches, over the page (`OrgLightWatched`): one of the two at a time.
        var watchOpen = false { didSet { if watchOpen { listOpen = false } } }
        var writing: OrgLightWriting?
    }
    let look = Look()

    weak var window: OrgCardWindow? {
        didSet { if window !== oldValue { window?.moved = { [weak self] in self?.settleSoon() } } }
    }
    weak var feed: OrgThreadFeedHold?
    var visit = OrgListVisit()

    // MARK: - The cards

    @MainActor private final class Made { let boxes = OrgThreadCardMemo(); var input: OrgLightCard.Input?; var card = OrgLightCard() }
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
        let boxes = m.boxes.boxes(.init(thread: t, shared: reads.shared, now: reads.now, decision: reads.waitsOnHim, bodyless: reads.bodyless, byReply: byReply, sent: sent, aside: true, unlisted: reads.unlisted)) {
            reads.boxes(byReply: byReply, sent: sent, aside: true)
        }
        if !drawn.has(t.id), let boxes {
            // Words he left on a reply keep it, and so its card, whole.
            let holds = (boxes.open + boxes.earlier).map(\.key).filter { OrgLight.hasWords(OrgThreadFollowUpDraft.boxKey(card: drafts, box: $0)) }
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
        m.card = OrgLightCard.of(x)
        for r in m.card.rows + m.card.past.flatMap(\.rows) where r.state == .decides || r.change != nil { visits[t.id, default: .init()].asked[OrgLightCard.drawn(r.box, t)] = r.decision }
        return m.card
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
    /// He put these away: what was handled folds.
    func putAway(_ ids: Set<String>) { for id in ids { visits[id] = nil }; look.turn += 1 }
    /// He came back to the page: a new look at it. Those of `ids` keep what they show.
    func startOver(keeping ids: Set<String>) {
        visits = visits.filter { ids.contains($0.key) }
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
        made[id].flatMap { m in (m.card.rows + m.card.past.flatMap(\.rows)).first { $0.box.key == box } }
    }

    /// His presses that put a reply aside or take that back, by its id.
    var puts = OrgLightPuts()

    // MARK: - The writing sheet

    /// The sheet of `w` goes. One he opened since stays.
    func closes(_ w: OrgLightWriting) { if look.writing?.id == w.id { look.writing = nil } }
    /// The words of `w` are on their way.
    func sends(_ w: OrgLightWriting) { look.unsent.remove(w.draftKey) }
    /// They did not go. Where he closed their sheet meanwhile, the key they are kept under says it.
    func refused(_ w: OrgLightWriting) { if look.writing?.id != w.id { look.unsent.insert(w.draftKey) } }

    // MARK: - Frames

    /// `status`: the line over its choices, which is none of its keys.
    enum Part: Hashable { case box, keys, status, choice(String) }
    private struct Laid { let frame: CGRect; let by: ObjectIdentifier? }
    /// Where the keys of a reply stand in it. Where the cards and the replies themselves stand is the list's own word
    /// (`OrgCardWindow.frame`): it knows of those it draws as an empty space too, and of none whose view is gone.
    private var parts: [String: [Part: Laid]] = [:]
    /// The cards he opened among the rows of the groups.
    private var opened: Set<String> = []
    private var end: CGFloat = 0
    private var seen: ClosedRange<CGFloat>?
    private var held: OrgLight.Held?
    private var going: String?
    private var due = false

    /// `by`: the view it is of. A card that goes to another group is drawn by a new one while the old one leaves.
    func laid(_ id: String, _ part: Part, _ frame: CGRect?, by view: AnyObject? = nil) {
        let view = view.map(ObjectIdentifier.init)
        if frame == nil, parts[id]?[part]?.by != view { return }
        parts[id, default: [:]][part] = frame.map { Laid(frame: $0, by: view) }
        if parts[id]?.isEmpty == true { parts[id] = nil }
        settleSoon()
    }
    func opens(_ id: String, _ on: Bool) {
        if on { opened.insert(id) } else { opened.remove(id) }
        settleSoon()
    }
    /// The list's rows end at `y`.
    func laid(end y: CGFloat) { end = y; settleSoon() }

    /// The list's keeper moved the scroll by `dy` as something above took another height: he did not.
    func shifted(by dy: CGFloat) { if let h = held { held = .init(id: h.id, at: h.at + dy) } }
    /// How tall the pinned heading and the floating key's strip are at his text size.
    func measured(head: CGFloat? = nil, strip: CGFloat? = nil) {
        if let head { headHeight = head }
        if let strip { stripHeight = strip }
        settleSoon()
    }
    private var headHeight = OrgLight.View().head
    private var stripHeight: CGFloat = 52

    /// The list scrolled: `seen` is what of it he sees between its bars.
    func scrolled(_ seen: ClosedRange<CGFloat>) { self.seen = seen; settleSoon() }
    /// Asked of the list itself where there is one.
    private var sees: ClosedRange<CGFloat>? { window?.seen ?? seen }
    private var view: OrgLight.View? {
        sees.map { OrgLight.View(top: $0.lowerBound, free: max($0.lowerBound, $0.upperBound - stripHeight), head: headHeight) }
    }

    private func frame(_ id: String?) -> OrgLight.Frame? { replies.first { $0.id == id }.flatMap(frame) }
    private func frame(_ r: OrgLight.Reply) -> OrgLight.Frame? {
        // A folded one he opened is no row of the list's own.
        let p = parts[r.id] ?? [:]
        guard let box = (r.folded ? nil : window?.frame(of: r.id)) ?? p[.box]?.frame, box.height > 0 else { return nil }
        var rows: [ClosedRange<CGFloat>] = []
        for (part, laid) in p where part != .box && part != .status {
            let f: CGRect = laid.frame
            if f.height > 0, f.minY >= box.minY - 1, f.maxY <= box.maxY + 1 { rows.append(f.minY ... f.maxY) }
        }
        let first: CGFloat = rows.map { $0.lowerBound }.min() ?? box.maxY
        let last: CGFloat = rows.map { $0.upperBound }.max() ?? box.maxY
        let line: Laid? = r.line.flatMap { p[.choice($0)] } ?? p[.status] ?? p[.keys]
        return OrgLight.Frame(id: r.id, top: box.minY, bottom: box.maxY, keys: first, end: last, rows: rows, said: line?.frame.maxY)
    }

    /// Once after a layout or a frame of his scroll, never inside it.
    private func settleSoon() {
        guard !due else { return }
        due = true
        Task { @MainActor in due = false; settle() }
    }

    private func settle() {
        guard let v = view, let bottom = sees?.upperBound else { return }
        let frames = replies.compactMap(frame)
        if let h = held, going == nil, !h.holds(v.top) { held = nil }
        let present = OrgLight.present(frames, in: v, held: held, going: going)
        let ids: [String] = order + opened.subtracting(order)
        let cards: [(id: String, top: CGFloat, bottom: CGFloat)] = ids.compactMap { id in window?.frame(of: id).map { (id: id, top: $0.minY, bottom: $0.maxY) } }
        let pinned = OrgLight.pinned(cards, in: v)
        let last = replies.last { $0.waits }.flatMap(frame)
        left = present.flatMap { id in
            guard v.top > 1 || replies.contains(where: { $0.id == id && $0.waits }) else { return nil }
            return frame(id).map { .init(id: id, y: $0.top - v.top) }
        }
        set(\.replies, replies)
        set(\.present, present)
        set(\.pinned, pinned)
        window?.covered = pinned == nil ? 0 : v.head
        set(\.key, OrgLight.key(replies, frames, in: v, present: present, going: going, pinned: pinned != nil))
        set(\.strip, look.key == .none ? 0 : OrgLight.strip(frames, in: v))
        set(\.height, max(0, bottom - v.top))
        // It never shrinks in front of him: the page would drop under him as he handles its last reply.
        set(\.tail, max(OrgLight.tail(rest: last.map { end - $0.top }, height: bottom - v.top, head: v.head), min(look.tail, (bottom - end).rounded(.up))))
    }
    private func set<V: Equatable>(_ path: ReferenceWritableKeyPath<Look, V>, _ value: V) { if look[keyPath: path] != value { look[keyPath: path] = value } }

    // MARK: - Where he goes

    enum End { case start, keys }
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
        if look.listOpen { look.listOpen = false }
        if look.watchOpen { look.watchOpen = false }
    }

    func next() { if let id = OrgLight.after(look.present, in: replies) { go(to: id) } }
    func down() { if let id = look.present { go(to: id, .keys) } }

    private func place(_ id: String, top: CGFloat) -> OrgListPlace? {
        let p = id.split(separator: "\n", maxSplits: 1).map(String.init)
        guard p.count == 2 else { return nil }
        return OrgListPlace(rows: [.init(key: id, thread: p[0], card: p[0], top: top)])
    }

    /// Takes him to reply `id`: its start under the heading, or its keys above the floating key's edge. From far it starts a
    /// little short of it, so he sees it come.
    func go(to id: String, _ to: End = .start) {
        guard let window, let feed, view != nil, window.scroll != nil else { return }
        his = true
        visit.ride.start(cut: { [weak self] in
            self?.going = nil
            self?.settleSoon()
        }) { [weak self, visit] in
            if await self?.ride(to: id, to, visit, window, feed) == true { self?.arrived(id) }
        }
        going = id
        held = nil
        if look.arrived != nil { look.arrived = nil }
        window.keep(String(id.prefix { $0 != "\n" }))
        settleSoon()
    }

    /// False: another took over, or there is no such reply.
    private func ride(to id: String, _ to: End, _ visit: OrgListVisit, _ window: OrgCardWindow, _ feed: OrgThreadFeedHold) async -> Bool {
        guard let v = view, let scroll = window.scroll else { return false }
        var top = v.head + OrgLight.View.gap
        if to == .keys, let f = frame(id) { top = v.free - v.top - OrgLight.View.gap - (f.bottom - f.top) }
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
        guard case .reply(let id, let y) = OrgLight.opening(replies, left: left), let place = place(id, top: y ?? headHeight + OrgLight.View.gap) else { return nil }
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

extension EnvironmentValues {
    @Entry var orgLightPage: OrgLightPage? = nil
    /// Folds a card he opened from a row of a group, back to that row; nil for one that stands open by itself.
    @Entry var orgLightFold: (@MainActor () -> Void)? = nil
}

/// Tells the page where a piece of a reply is laid out.
struct OrgLightMark: ViewModifier {
    let id: String
    let part: OrgLightPage.Part
    @Environment(\.orgLightPage) private var page
    @State private var own = OrgCardWindow.Visit()
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(OrgThreadFeedHold.space)) } action: { page?.laid(id, part, $0, by: own) }
            .onDisappear { page?.laid(id, part, nil, by: own) }
    }
}
