import SwiftUI
import UIKit

/// Whether a reply has been on his screen since the app was started: the one judge of it, for the list of Threads, the lighter page, the
/// Card view and the cards in the chat (web had-on-screen.ts, whose rule this is). A reply counts once a line of its words stood in what
/// he sees for a moment. One the list holds a place for but has not drawn, by the height it works out, was on no screen.
///  - what draws a reply marks its words (`OrgSightMark`); a chat marks the rows of its cards (`TimelineCollectionController`);
///  - a key that reads several asks `had` and leaves the others out, in what it counts too;
///  - a reply's own Acknowledge reads it anyway, at the first press;
///  - on the lighter page, in the Card view and on the chat's cards in the new look, a reply is had with its last line, and his words on it
///    read it only then (`ref`);
///  - his words and his choice say which of the thread had not been there (`notHad`, `OrgDrew`), so these stay unread here and on the server;
///  - `OrgNewsKey` in a card's head says how many of them came since the card was drawn, and goes to them.
@MainActor
final class OrgHadOnScreen {
    static let shared = OrgHadOnScreen()
    /// What the list goes past on its way to his place, or in one fling, he has not had.
    nonisolated static let sight: Duration = .milliseconds(250)
    /// This much of the words, at least.
    nonisolated static let line: CGFloat = 20

    /// A reply for him to read, or a question he is asked. `ids`: every id it goes by, its copies' too.
    struct Reply: Equatable {
        let thread: String
        let ids: [String]
        let at: String
        var decides = false

        /// The reply box `b` draws; nil: nothing of it is his to do.
        init?(_ b: OrgThreadBoxes.Box, on thread: String) {
            let decides = b.kind == .decision || b.status == OrgKeysBelow.Status.decide.rawValue
            guard b.ack != nil || decides else { return nil }
            var named: [String] = b.ack?.ids ?? []
            if let n = b.named { named += [n.id].compactMap { $0 } + n.copies.flatMap(\.ids) }
            self.init(thread: thread, ids: named.isEmpty ? ["asks \(b.at)"] : named, at: b.ack?.at ?? b.at, decides: decides)
        }
        init(thread: String, ids: [String], at: String, decides: Bool = false) { (self.thread, self.ids, self.at, self.decides) = (thread, ids, at, decides) }
    }

    /// What he has had of one thread, by id, and up to when.
    @MainActor @Observable
    final class Card {
        fileprivate(set) var had: [String: String] = [:]
        /// Its replies are drawn somewhere, each marked: one that is not was on no screen.
        @ObservationIgnored fileprivate var isDrawn = false
    }
    private var cards: [String: Card] = [:]
    private func card(_ thread: String) -> Card {
        if let c = cards[thread] { return c }
        let c = Card()
        cards[thread] = c
        return c
    }
    func eraseAll() { cards = [:] }

    /// A box named by his message, or by the thread's own words, can come to say later ones under the same name.
    private func has(_ thread: String, _ id: String, _ at: String) -> Bool {
        guard let to = card(thread).had[id] else { return false }
        return id.hasPrefix("rp-") || OrgThreadItems.isReply(id) || at <= to
    }
    func had(_ r: Reply) -> Bool { r.ids.contains { has(r.thread, $0, r.at) } }
    /// Nothing of it is his to read: it is in no one's way.
    func had(_ b: OrgThreadBoxes.Box, on thread: String) -> Bool { Reply(b, on: thread).map(had) ?? true }

    /// His words on `b` read it, as a key for several does: he has had it to its last line. Of a thread no card of which marks its replies, it cannot be told.
    func reads(_ b: OrgThreadBoxes.Box, on thread: String) -> Bool {
        look(pressed: true)
        return !card(thread).isDrawn || had(b, on: thread)
    }
    /// What his words on `b` name. One that waits and that he has not had stays his to read: they name its place and no reply (`Ref.unread`),
    /// for the server reads what a send names. `waits`: it is his to read still.
    func ref(_ b: OrgThreadBoxes.Box, on thread: String, waits: Bool) -> OrgThreadBoxes.Ref {
        names(OrgLight.ref(b, reads: waits), b, on: thread, waits: waits)
    }
    /// The same of `ref`, which `b` goes by. `card`: when the chat's card he writes on was written.
    func names(_ ref: OrgThreadBoxes.Ref, _ b: OrgThreadBoxes.Box, on thread: String, waits: Bool, card: String? = nil) -> OrgThreadBoxes.Ref {
        !waits || reads(b, on: thread) ? ref : .unread(ref.re, card: card)
    }

    func draws(_ thread: String) { card(thread).isDrawn = true }
    func saw(_ r: Reply) {
        guard r.ids.contains(where: { !has(r.thread, $0, r.at) }) else { return }
        let c = card(r.thread)
        for id in r.ids { c.had[id] = max(c.had[id] ?? "", r.at) }
    }

    /// The unread replies of `t`, and the questions it asks, that he has not had, by the ids the server has for them. `acts`: what he
    /// writes under or presses on now, by any name of it: that one stands before him.
    func notHad(_ t: OrgThread, acts: [String?] = []) -> [String] {
        look(pressed: true)
        guard card(t.id).isDrawn else { return [] }
        let here = Set(acts.compactMap { $0 })
        return (OrgThreadItems.of(t) ?? []).filter { i in
            guard i.status == "read" || i.status == "decide" else { return false }
            let all: [OrgThreadItems.Item] = [i] + i.copies
            let names: [String] = all.map(\.id) + all.compactMap(\.name)
            if let ask = i.reply?.askId, here.contains(ask) { return false }
            return here.isDisjoint(with: names) && !names.contains { has(t.id, $0, i.at) }
        }.flatMap { i in [i.id] + i.copies.map(\.id) }.filter(OrgDrew.names)
    }

    /// What the Acknowledge of `p` in the Card view reads: the replies of it that ask to be read, each as he saw it, and of several those he has had. It
    /// is their own, so one of them it always reads: the first, where none was. `beside`: the press is on the question of `p`, and reads
    /// of these only what he has had.
    func seen(of p: OrgCardFlow.Part, beside: Bool = false) -> [OrgThreadAckSeen] {
        let all = p.rows.compactMap { r in if case .reads(let s) = r.state { (box: r.box, seen: s) } else { nil } }
        guard beside || all.count > 1 else { return all.map(\.seen) }
        let had = all.filter { reads($0.box, on: p.thread.id) }
        return (had.isEmpty && !beside ? Array(all.prefix(1)) : had).map(\.seen)
    }

    /// The card's one key for all it draws reads, of several, those he has had; nil: none of them.
    func had(of key: OrgThreadEntries.CardAck, on thread: String) -> OrgThreadEntries.CardAck? {
        guard case .ackAnswers(let all) = key.edit, all.count > 1 else { return key }
        let seen = all.filter { had(.init(thread: thread, ids: $0.ids, at: $0.at)) }
        return seen.isEmpty ? nil : .init(edit: .ackAnswers(seen), count: seen.count)
    }

    /// Those of `boxes` that came since `first`, when the card was drawn, and that he has not had.
    func came(_ boxes: [OrgThreadBoxes.Box], on thread: String, since first: Set<String>) -> [(box: String, decides: Bool)] {
        boxes.compactMap { b in Reply(b, on: thread).flatMap { had($0) || first.contains(b.at) ? nil : (box: b.key, decides: $0.decides) } }
    }
    /// What the key in the card's head says (web news-later.ts newsWords).
    nonisolated static func words(_ n: Int, decide: Int) -> String {
        "\(n) new" + (decide == 0 ? "" : decide == n ? ", to decide" : ", \(decide) to decide")
    }
    /// When each reply of `t` was said.
    nonisolated static func said(_ t: OrgThread) -> Set<String> {
        var out = Set([t.opener?.at, t.replyAt].compactMap { $0 })
        out.formUnion((t.opener?.replies?.list ?? []).map(\.at))
        for m in t.messages {
            out.formUnion((m.replies?.list ?? []).map(\.at))
            if let a = m.answer { out.insert(a.at) }
        }
        return out
    }

    // MARK: - What stands in his sight

    private struct Watch {
        let sees: @MainActor () -> Bool
        /// He has it now. False: it is not known yet which reply that is.
        let had: @MainActor () -> Bool
    }
    private var watched: [ObjectIdentifier: Watch] = [:]
    private var sighted: Set<ObjectIdentifier> = []
    private var turns: Task<Void, Never>?

    func watch(_ view: AnyObject, sees: @escaping @MainActor () -> Bool, had: @escaping @MainActor () -> Bool) {
        watched[ObjectIdentifier(view)] = Watch(sees: sees, had: had)
        guard turns == nil else { return }
        turns = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.sight)
                guard let self, !self.watched.isEmpty else { break }
                self.look()
            }
            self?.turns = nil
        }
    }
    func leaves(_ view: ObjectIdentifier) {
        watched[view] = nil
        sighted.remove(view)
    }

    /// One look at them. What stood there at the look before too he has had; at his press, what stands there now (`pressed`).
    func look(pressed: Bool = false) {
        for (id, w) in watched {
            guard w.sees() else { sighted.remove(id); continue }
            if pressed || sighted.contains(id) { if w.had() { leaves(id) } } else { sighted.insert(id) }
        }
    }

    /// A line of `view` is in what its lists show of it: not under a bar, the keyboard, or what stands over the list's top (`covered`).
    static func sees(_ view: UIView, covered: CGFloat = 0) -> Bool {
        guard let window = view.window, UIApplication.shared.applicationState == .active else { return false }
        let own = view.convert(view.bounds, to: window)
        var shown = window.bounds, over = view.superview, inner = true
        while let v = over {
            if let list = v as? UIScrollView {
                var free = list.bounds.inset(by: list.adjustedContentInset)
                if inner { free.origin.y += covered; free.size.height -= covered; inner = false }
                shown = shown.intersection(list.convert(free, to: window))
            }
            over = v.superview
        }
        let there = own.intersection(shown)
        return !there.isNull && there.width > 0 && own.height > 0 && there.height >= min(line, own.height)
    }
}

/// How far his act reads the card before him, one string in every send and every kept write (server box-ref.ts drewLess): the time up to
/// which the card was drawn, then the ids of the replies up to there that had not been on his screen, "<time> -rp-a,rp-b".
enum OrgDrew {
    private static let less = " -", most = 400
    static func time(_ drew: String) -> String { drew.components(separatedBy: less)[0] }
    static func not(_ drew: String?) -> Set<String> {
        guard let drew, let at = drew.range(of: less) else { return [] }
        return Set(drew[at.upperBound...].split(separator: ",").map(String.init))
    }
    static func less(_ drew: String?, _ ids: [String]) -> String? {
        drew.map { time($0) + (ids.isEmpty ? "" : less + ids.suffix(most).joined(separator: ",")) }
    }
    /// The server drops the whole field over one id of another shape.
    static func names(_ id: String) -> Bool { id.wholeMatch(of: #/rp-[A-Za-z0-9_-]{3,80}/#) != nil }
}

/// The words of reply `box`: watched till he has had them.
struct OrgSightMark: ViewModifier {
    let thread: String
    let reply: OrgHadOnScreen.Reply?
    init(_ thread: String, _ box: OrgThreadBoxes.Box) { (self.thread, reply) = (thread, .init(box, on: thread)) }
    init(_ thread: String, _ reply: OrgHadOnScreen.Reply?) { (self.thread, self.reply) = (thread, reply) }
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgOnlyMeasured) private var measured

    func body(content: Content) -> some View {
        content.background { if let reply, !measured { OrgSight(reply: reply, window: window).allowsHitTesting(false).accessibilityHidden(true) } }
            .onAppear { OrgHadOnScreen.shared.draws(thread) }
    }
}

extension EnvironmentValues {
    /// Drawn unseen, for its height alone.
    @Entry var orgOnlyMeasured = false
}

private struct OrgSight: UIViewRepresentable {
    let reply: OrgHadOnScreen.Reply
    let window: OrgCardWindow?

    final class Eye: UIView {
        var reply: OrgHadOnScreen.Reply? { didSet { if reply != oldValue { looks() } } }
        weak var list: OrgCardWindow?
        override func didMoveToWindow() { super.didMoveToWindow(); looks() }
        func looks() {
            let judge = OrgHadOnScreen.shared
            guard window != nil, let reply, !judge.had(reply) else { return judge.leaves(ObjectIdentifier(self)) }
            judge.watch(self, sees: { [weak self] in self.map { OrgHadOnScreen.sees($0, covered: $0.list?.covered ?? 0) } ?? false }, had: {
                judge.saw(reply)
                return true
            })
        }
    }
    func makeUIView(context: Context) -> Eye { Eye() }
    func updateUIView(_ eye: Eye, context: Context) { (eye.list, eye.reply) = (window, reply) }
    static func dismantleUIView(_ eye: Eye, coordinator: ()) { OrgHadOnScreen.shared.leaves(ObjectIdentifier(eye)) }
}

/// "1 new" in a card's head, with the red dot: replies came further down that he has not had on his screen. A press goes to the first.
/// It stands over the head's end and takes no room from it, so nothing moves as one comes.
struct OrgNewsKey<Ground: ShapeStyle>: View {
    let thread: OrgThread
    let boxes: [OrgThreadBoxes.Box]
    let his: OrgListVisit.Card
    let ground: Ground
    /// The lighter page; nil: the list goes there itself.
    @Environment(\.orgLightPage) private var page
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgCardWindowKey) private var windowKey
    @Environment(\.orgListVisit) private var visit
    @Environment(\.orgFeedHold) private var feed
    /// One that comes in his sight is had before this says it.
    @State private var shows = false

    var body: some View {
        let came = OrgHadOnScreen.shared.came(boxes, on: thread.id, since: his.drawnWith(thread))
        ZStack {
            Color.clear.frame(width: 0, height: 0)
            if shows, let first = came.first { key(came.count, decide: came.filter { $0.decides }.count, first.box) }
        }
        .task(id: came.isEmpty) {
            guard !came.isEmpty else { return shows = false }
            try? await Task.sleep(for: OrgHadOnScreen.sight * 2)
            if !Task.isCancelled { shows = true }
        }
    }

    private func key(_ n: Int, decide: Int, _ box: String) -> some View {
            Button { goes(to: box) } label: {
                HStack(spacing: 5) {
                    OrgUnreadDot().accessibilityHidden(true)
                    Text(OrgHadOnScreen.words(n, decide: decide)).font(.footnote.weight(.semibold)).foregroundStyle(Theme.tint).lineLimit(1)
                }
                .padding(.leading, 8)
                .background(ground)
                .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityHint("Goes to it")
            .accessibilityIdentifier("org.thread.news")
    }

    private func goes(to box: String) {
        OrgHisScroll.pressed()
        if let page { return page.go(to: OrgLight.id(thread.id, box)) }
        guard let window, let visit, let feed else { return }
        let place = OrgListPlace(rows: [.init(key: "\(windowKey)\n\(box)", thread: thread.id, card: windowKey, top: OrgLight.View.gap)])
        visit.ride.start { await visit.comeBack(to: place, window, feed) {} }
    }
}
