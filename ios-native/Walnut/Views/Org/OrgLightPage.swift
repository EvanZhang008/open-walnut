import SwiftUI
import UIKit

/// What he writes in the one writing sheet: a reply, his own answer to a question, or words to the thread.
struct OrgLightWriting: Identifiable, Equatable {
    enum What: Equatable { case reply, answer, thread }
    let what: What
    let card: String
    /// The reply it is written on; nil for the thread.
    var box: String? = nil
    /// The words he answers, or the thread's title.
    let title: String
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
        var listOpen = false
        var writing: OrgLightWriting?
    }
    let look = Look()

    weak var window: OrgCardWindow?
    weak var feed: OrgThreadFeedHold?
    var visit = OrgListVisit()

    // MARK: - The cards

    @MainActor private final class Made { let boxes = OrgThreadCardMemo(); var input: OrgLightCard.Input?; var card = OrgLightCard() }
    private var made: [String: Made] = [:]
    private var visits: [String: OrgLightCard.Visit] = [:]
    private var replies: [OrgLight.Reply] = []
    /// The cards of the list's open part, in this visit's order.
    private(set) var order: [String] = []
    /// The order the next draw keeps.
    private var kept: [String] = []

    /// Card `t` as it is drawn now. Worked out again only when something it is made of changed.
    func card(_ t: OrgThread, reads: OrgThreadReads, sent: [OrgThreadSent], stay: OrgLightCard.Stay, canReply: Bool, drafts: String,
              byReply: Bool, drawn: OrgDrawnOpen) -> OrgLightCard {
        let m = made[t.id] ?? Made()
        made[t.id] = m
        let boxes = m.boxes.boxes(.init(thread: t, shared: reads.shared, now: reads.now, decision: reads.waitsOnHim, bodyless: reads.bodyless, byReply: byReply, sent: sent)) {
            reads.boxes(byReply: byReply, sent: sent)
        }
        if !drawn.has(t.id), let boxes {
            // Words he left on a reply keep it, and so its card, whole.
            let holds = (boxes.open + boxes.earlier).map(\.key).filter { OrgLight.hasWords(OrgThreadFollowUpDraft.boxKey(card: drafts, box: $0)) }
            if !holds.isEmpty { visits[t.id, default: .init()].drafts.formUnion(holds) }
        }
        var x = OrgLightCard.Input(thread: t, boxes: boxes, canReply: canReply, now: reads.now, visit: visits[t.id] ?? .init(), stay: stay)
        x.cardAck = reads.cardAckDrawn(boxes, entries: boxes == nil ? reads.entries() : nil) != nil
        if let boxes {
            let open = ([boxes.decision].compactMap { $0 } + boxes.open).map(\.key) + x.visit.drafts
            x.place = drawn.draw(t.id, open: open + sent.compactMap(\.filed), quiet: OrgLightCard.quiet(x))
        }
        if m.input == x { return m.card }
        m.input = x
        m.card = OrgLightCard.of(x)
        for r in m.card.rows where r.state == .decides { visits[t.id, default: .init()].asked[r.box.key] = r.decision }
        return m.card
    }

    /// The cards of the list's open part as this draw has them.
    func draws(_ cards: [(OrgThread, OrgLightCard)], keeps: Bool) {
        let now = cards.flatMap { $1.replies(of: $0) }
        order = cards.map(\.0.id)
        kept = keeps ? order : []
        guard now != replies else { return }
        replies = now
        settleSoon()
    }

    /// The visit's own order of the cards: new ones after those he has in front of him.
    func ordered(_ cards: [OrgThread]) -> [OrgThread] {
        let by = Dictionary(cards.map { ($0.id, $0) }) { a, _ in a }
        return OrgLight.order(cards.map(\.id), kept: kept).compactMap { by[$0] }
    }
    /// He put these away: what was handled folds.
    func putAway(_ ids: Set<String>) { for id in ids { visits[id] = nil }; look.turn += 1 }

    /// His words on reply `box`, gone as the message `sent` (nil: they were not sent, and it is his again).
    func said(_ words: String?, as sent: String?, card: String, box: String) {
        visits[card, default: .init()].said[box] = words
        visits[card]?.sent[box] = sent
        look.turn += 1
    }
    /// The choice he took on an older question, gone as the message `sent`.
    func picked(_ label: String?, as sent: String?, card: String, box: String) {
        visits[card, default: .init()].picked[box] = label
        visits[card]?.sent[box] = sent
        look.turn += 1
    }

    /// Card `id` as it was last drawn, and one reply of it.
    func card(_ id: String) -> OrgLightCard? { made[id]?.card }
    func row(_ box: String, on id: String) -> OrgLightCard.Row? {
        made[id].flatMap { m in (m.card.rows + m.card.past.flatMap(\.rows)).first { $0.box.key == box } }
    }

    // MARK: - Frames

    enum Part: Hashable { case box, keys, choice(String) }
    private var parts: [String: [Part: CGRect]] = [:]
    private var heads: [String: CGRect] = [:]
    private var end: CGFloat = 0
    private var view: OrgLight.View?
    private var bottom: CGFloat = 0
    private var held: OrgLight.Held?
    private var going: String?
    private var due = false

    func laid(_ id: String, _ part: Part, _ frame: CGRect?) {
        parts[id, default: [:]][part] = frame
        if parts[id]?.isEmpty == true { parts[id] = nil }
        settleSoon()
    }
    func laid(card id: String, _ frame: CGRect?) { heads[id] = frame; settleSoon() }
    /// The list's rows end at `y`.
    func laid(end y: CGFloat) { end = y; settleSoon() }

    /// The list's keeper moved the scroll by `dy` as something above took another height: he did not.
    func shifted(by dy: CGFloat) { if let h = held { held = .init(id: h.id, at: h.at + dy) } }
    /// How tall the pinned heading and the floating key's strip are at his text size.
    func measured(head: CGFloat? = nil, strip: CGFloat? = nil) {
        if let head { headHeight = head }
        if let strip { stripHeight = strip }
        if let v = view { scrolled(v.top ... max(v.top, bottom)) }
    }
    private var headHeight = OrgLight.View().head
    private var stripHeight: CGFloat = 52

    func scrolled(_ seen: ClosedRange<CGFloat>) {
        bottom = seen.upperBound
        let v = OrgLight.View(top: seen.lowerBound, free: max(seen.lowerBound, seen.upperBound - stripHeight), head: headHeight)
        guard v != view else { return }
        view = v
        settleSoon()
    }

    private func frame(_ id: String) -> OrgLight.Frame? {
        guard let p = parts[id], let box = p[.box], box.height > 0 else { return nil }
        let rows = p.filter { $0.key != .box && $0.value.height > 0 }.values.map { $0.minY ... $0.maxY }
        return OrgLight.Frame(id: id, top: box.minY, bottom: box.maxY, keys: rows.map(\.lowerBound).min() ?? box.maxY,
                              end: rows.map(\.upperBound).max() ?? box.maxY, rows: rows)
    }

    /// Once after a layout or a frame of his scroll, never inside it.
    private func settleSoon() {
        guard !due else { return }
        due = true
        Task { @MainActor in due = false; settle() }
    }

    private func settle() {
        guard let v = view else { return }
        let frames = replies.compactMap { frame($0.id) }
        if let h = held, going == nil, !h.holds(v.top) { held = nil }
        let present = OrgLight.present(frames, in: v, held: held, going: going)
        let cards = order.compactMap { id in heads[id].map { (id: id, top: $0.minY, bottom: $0.maxY) } }
        let pinned = OrgLight.pinned(cards, in: v)
        let last = replies.last { $0.waits }.flatMap { frame($0.id) }
        left = present.flatMap { id in
            guard v.top > 1 || replies.contains(where: { $0.id == id && $0.waits }) else { return nil }
            return frame(id).map { .init(id: id, y: $0.top - v.top) }
        }
        set(\.replies, replies)
        set(\.present, present)
        set(\.pinned, pinned)
        set(\.key, OrgLight.key(replies, frames, in: v, present: present, going: going, pinned: pinned != nil))
        set(\.strip, look.key == .none ? 0 : OrgLight.strip(frames, in: v))
        set(\.height, max(0, bottom - v.top))
        // It never shrinks in front of him: the page would drop under him as he handles its last reply.
        set(\.tail, max(OrgLight.tail(rest: last.map { end - $0.top }, height: bottom - v.top, head: v.head), min(look.tail, (bottom - end).rounded(.up))))
    }
    private func set<V: Equatable>(_ path: ReferenceWritableKeyPath<Look, V>, _ value: V) { if look[keyPath: path] != value { look[keyPath: path] = value } }

    // MARK: - Where he goes

    enum End { case start, keys }
    private var ride: Task<Void, Never>?
    /// He scrolled or pressed since the page opened: it never opens again under him.
    private(set) var his = false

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
        ride?.cancel()
        ride = nil
        going = nil
        if look.listOpen { look.listOpen = false }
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
        guard let window, let feed, let v = view, let scroll = window.scroll else { return }
        ride?.cancel()
        his = true
        going = id
        held = nil
        if look.arrived != nil { look.arrived = nil }
        window.keep(String(id.prefix { $0 != "\n" }))
        settleSoon()
        let still = UIAccessibility.isReduceMotionEnabled, visit = visit
        ride = Task { @MainActor [weak self] in
            var top = v.head + OrgLight.View.gap
            if to == .keys, let f = self?.frame(id) { top = v.free - v.top - OrgLight.View.gap - (f.bottom - f.top) }
            guard let self, let place = self.place(id, top: top) else { return }
            if !still {
                let screen = v.free - v.top
                let y = scroll.contentOffset.y + scroll.adjustedContentInset.top
                if let f = window.at(place), abs(f - y) > screen, let near = self.place(id, top: top + (f > y ? 0.6 : -0.6) * screen) {
                    await visit.comeBack(to: near, window, feed, rests: 1) {}
                }
                guard !Task.isCancelled else { return }
                if let f = window.at(place), abs(f - (scroll.contentOffset.y + scroll.adjustedContentInset.top)) > 1 {
                    feed.pageScrolls(0.5)
                    let y = window.offset(f)
                    scroll.setContentOffset(CGPoint(x: 0, y: y), animated: true)
                    let start = Date()
                    while !Task.isCancelled, abs(scroll.contentOffset.y - y) > 0.5, Date().timeIntervalSince(start) < 0.5 { try? await Task.sleep(for: .milliseconds(16)) }
                }
            }
            guard !Task.isCancelled else { return }
            await visit.comeBack(to: place, window, feed) {}
            guard !Task.isCancelled else { return }
            self.arrived(id)
        }
    }

    private func arrived(_ id: String) {
        going = nil
        ride = nil
        if let v = view { held = .init(id: id, at: v.top) }
        look.arrived = id
        settleSoon()
    }

    /// Where the page opens, over the replies of its first draw; nil: at its top.
    func opening(_ left: OrgLight.Left?) -> (id: String, place: OrgListPlace)? {
        guard case .reply(let id, let y) = OrgLight.opening(replies, left: left), let place = place(id, top: y ?? headHeight + OrgLight.View.gap) else { return nil }
        return (id, place)
    }
    func opened(at id: String?) {
        if let id, let v = view { held = .init(id: id, at: v.top) }
        settleSoon()
    }

    /// Where he leaves it: the reply he is at. Nil: at the page's top with that one handled, where it opens as if anew.
    private(set) var left: OrgLight.Left?
}

extension EnvironmentValues {
    @Entry var orgLightPage: OrgLightPage? = nil
}

/// Tells the page where a piece of a reply is laid out.
struct OrgLightMark: ViewModifier {
    let id: String
    let part: OrgLightPage.Part
    @Environment(\.orgLightPage) private var page
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(OrgThreadFeedHold.space)) } action: { page?.laid(id, part, $0) }
            .onDisappear { page?.laid(id, part, nil) }
    }
}
