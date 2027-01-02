import Foundation

/// One card of the lighter Threads page (`OrgLight`) as its views draw it: its Requests, each with every reply of it, what each
/// asks of him or how it ended, and which of them stand behind a line of handled ones (`OrgLightRequests.swift`). The page makes
/// one for every card before any is built, so what it counts and where it goes never waits for a view.
///
/// It judges nothing itself: which replies there are is `OrgThreadBoxes`, what each asks is the server's word
/// (`OrgKeysBelow.status`), what he pressed is `OrgAckStay`, and what was in front of him stays by `OrgDrawnOpen`. Pure.
struct OrgLightCard: Equatable {
    /// A question put to him: its choices, and the one the card waits on or one before it.
    struct Decision: Equatable {
        var options: [OrgThread.Option]
        /// The one the card waits on, never an older one that still waits.
        var cards = true
        var question: String? = nil
        /// What his answer names.
        var asked = OrgThreadAsked()
    }

    enum Undo: Equatable {
        /// His Acknowledge of what this names.
        case press(String)
        /// His Snooze of this reply.
        case snooze
        /// His choice on this question, or his Acknowledge of it, not sent yet (`OrgDecisionAcks`).
        case decision
        /// What he did to the card.
        case card
    }

    struct Ended: Equatable {
        /// "Acknowledged", "Replied", "Chose <option>", "Snoozed until ...".
        var word: String
        /// The choice he took.
        var chosen: String? = nil
        /// Those he ticked together, where he took several.
        var ticked: [String] = []
        /// He took another after it, which did not go.
        var refused = false
        var undo: Undo? = nil
        /// A reply put aside, still his to come back to: it is not folded with the ones he is through with.
        var snoozed = false
        /// What the send of his choice waits for, while it does: it has no row of its own to say it.
        var note: String? = nil
    }

    enum State: Equatable {
        /// Reply and Acknowledge.
        case reads(OrgThreadAckSeen)
        /// Its choices and his own answer.
        case decides
        case ended(Ended)
        /// His words, with nothing of the agent's after them.
        case words
        /// The agent's words that ask nothing of him.
        case plain
        /// A question that asks him no more, with nothing he did on it: what it says of that.
        case over(String)

        var waits: Bool { if case .reads = self { return true }; return self == .decides }
        var ended: Ended? { if case .ended(let e) = self { return e }; return nil }
    }

    struct Row: Equatable, Identifiable {
        let box: OrgThreadBoxes.Box
        var state: State
        /// Drawn as a question with its choices, answered or not.
        var decision: Decision? = nil
        /// Where another of its choices goes, while that can still be his (`OrgThreadRepick`).
        var change: OrgThreadBoxes.Ref? = nil
        /// Its Request's heading, where it is the first of it.
        var titled: OrgThreadRequestTitle.Drawn
        /// The headings over his later messages in it, of other Requests.
        var later: [String: OrgThreadHeadings.Heading] = [:]
        /// What a message of his in it replies to, by its id, where that does not stand right over it.
        var replyTo: [String: String] = [:]
        /// What it is called for a screen reader and in the Card view.
        var name: String
        /// `name` is the first of its words: nothing gave it a title yet.
        var untitled = false
        /// The Request it is of, by its place in the thread's list.
        var request: Int? = nil
        /// Its words cut, where they are long.
        var long: OrgLight.Long? = nil
        /// He is through with it: grey, and behind the line of its Request once the page folds it.
        var settled = false
        /// It stands behind that line.
        var folded = false
        /// Its question has the row where he writes his own answer, which is then its Request's box.
        var own = false
        /// His words it answers, where these stand behind that line.
        var over: [OrgThreadMessage] = []

        var id: String { box.drawnId }

        /// The question's own words, whatever else on the card says them too.
        func asks(on t: OrgThread) -> String? {
            let words = box.kind == .decision && t.state == "needs" ? t.ask : OrgLightCard.reply(box, t)?.ask ?? box.question
            return state == .decides && words?.isEmpty == false ? words : nil
        }
    }

    /// In the order of their first message.
    var requests: [Request] = []
    /// The card's own Acknowledge, for words no reply of it can read by itself.
    var ack: State? = nil
    /// The approvals its work waits on, over its replies.
    var approvals: [Approval] = []
    /// The thread is closed, though the page draws the card as it stood at his press: nothing to watch.
    var over = false
    /// The boxes it was made of, for what the card's older parts ask of them.
    var boxes: OrgThreadBoxes.Boxes? = nil

    /// The card's own Acknowledge among the replies of the page.
    static let ackKey = "\nack"

    struct Approval: Equatable, Identifiable {
        let id: String
        let name: String
        /// Its row among the replies of the page.
        var key: String { "\napproval\n\(id)" }
    }

    /// What came while the card was in front of him and is not drawn yet (`Visit.held`), as the page counts it.
    var held: [OrgLight.Reply] = []

    /// Every reply that stands on it, and the Requests he was through with before he came.
    var rows: [Row] { requests.flatMap(\.standing) }
    var past: [Request] { requests.filter { !$0.live } }
    var live: [Request] { requests.filter(\.live) }

    var waits: Bool { ack?.waits == true || !approvals.isEmpty || !held.isEmpty || rows.contains { $0.state.waits } }
    /// Something he handled stands on it still.
    var handled: Bool { ack?.ended != nil || rows.contains { $0.state.ended?.snoozed == false } }

    // MARK: - Made

    struct Input: Equatable {
        let thread: OrgThread
        /// The thread as it is, where `thread` is drawn as it stood at a press of his.
        var live: OrgThread? = nil
        let boxes: OrgThreadBoxes.Boxes?
        /// The card draws an Acknowledge of its own (`OrgThreadReads.cardAckDrawn`).
        var cardAck = false
        /// Something takes his words.
        var canReply = true
        let now: Date
        /// What he sent to it from here (`OrgThreadsStore.sent(on:)`).
        var sent: [OrgThreadSent] = []
        var approvals: [Approval] = []
        var place = OrgDrawnOpen.Boxes(lines: [], shown: [])
        var visit = Visit()
        var stay = Stay()
    }

    /// What he pressed and the page still holds (`OrgAckStay`).
    struct Stay: Equatable {
        /// The card whole: his Snooze of it, or its own Acknowledge.
        var whole = false
        var snoozed: String? = nil
        var undoCard = false
        /// By what each reply's Acknowledge reads.
        var boxes: Set<String> = []
        var followed: Set<String> = []
        var undo: Set<String> = []
        /// What he answered the card's decision with.
        var chose: String? = nil
        /// The questions he acknowledged that the server has not answered for yet (`OrgDecisionAcks.stages`).
        var acks: [String: OrgDecisionAcks.Stage] = [:]
        /// And the choices he made (`OrgDecisionAcks.picks`).
        var picks: [String: OrgDecisionAcks.Pick] = [:]
    }

    /// What the page itself remembers of one card for as long as he looks at it, by reply.
    struct Visit: Equatable {
        /// The questions it drew, each by the reply it is (`drawn`): one he answered keeps its choices where they stood.
        var asked: [String: Decision] = [:]
        /// This look at the page: what he did in it stands till he comes back.
        var id = UUID()
        /// Replies that hold words of his he has not sent.
        var drafts: Set<String> = []
        /// The questions whose changed pick did not go (`drawn`).
        var refused: Set<String> = []
        /// The replies that folded in this look at it, by their box: he handled them, and none was on the screen, or he folded them.
        var folded: Set<String> = []
        /// What came since he looks and would move what he sees (`thing`): a key says so till it is drawn.
        var held: Set<String> = []
        /// His messages that came with one of those: they wait with it.
        var heldWords: Set<String> = []
    }

    /// The replies of `boxes` with nothing for him now (`OrgDrawnOpen.draw`'s quiet ones).
    static func quiet(_ x: Input) -> Set<String> {
        guard let boxes = x.boxes else { return [] }
        return Set(boxes.open.filter { b in
            !x.stay.whole && !x.stay.boxes.contains(OrgAckStay.stayKey(b)) && !x.visit.drafts.contains(b.key)
                && OrgKeysBelow.quiet(b, status: status(b, x)) && older(b, x) == nil
        }.map(\.key))
    }

    static func of(_ x: Input) -> OrgLightCard {
        guard let boxes = x.boxes else { return OrgLightCard(ack: ack(x), approvals: x.approvals) }
        let t = x.thread, behind = Set(boxes.earlier.map(\.key)), over = OrgThreadRepick.over(t), requests = OrgThreadHeadings.requests(of: t)
        var all = OrgBoxRow.byTime(boxes.open + [boxes.decision].compactMap { $0 }.filter { $0.at.isEmpty },
                                   earlier: boxes.earlier + [boxes.decision].compactMap { $0 }.filter { !$0.at.isEmpty }, in: t)
        let picked = over.union(pressed(all, x))
        if !picked.isEmpty { for i in all.indices { all[i].picked.formUnion(picked.intersection(all[i].messages.map(\.id))) } }
        all.removeAll(where: \.onlyPicked)
        var out = OrgLightCard(approvals: x.approvals, boxes: boxes)
        if !x.visit.held.isEmpty {
            out.held = all.filter { x.visit.held.contains(thing($0, t)) }.compactMap { b in asks(state(b, x), decision(b, x)).map { .init(card: t.id, box: b.key, name: t.title, cardTitle: t.title, asks: $0, held: true) } }
            all = all.compactMap { b in
                guard x.visit.held.contains(thing(b, t)) else { return b }
                // His words the answer is to stand as they stood.
                let his = b.messages.filter { !x.visit.heldWords.contains($0.id) }
                return his.isEmpty ? nil : .init(key: b.key, kind: .waiting, messages: his, text: nil, at: his[0].at, asked: b.asked)
            }
        }
        let places = OrgThreadHeadings.places(card: t.title, line: OrgThreadEntries.latestLine(t), all.map(\.drawn), in: requests)
        let rows = all.map { b in
            var r = row(b, x, place: places[b.key], in: requests, all: all)
            guard r.settled, !x.visit.drafts.contains(b.key) else { return r }
            r.folded = x.visit.folded.contains(b.key)
                || (behind.contains(b.key) ? !x.place.shown.contains(b.key) || x.place.lines.contains(b.key) : x.place.lines.contains(b.key))
            return r
        }
        out.requests = grouped(rows, sent: x.sent, in: requests)
        out.ack = ack(x)
        return out
    }

    private static func row(_ b: OrgThreadBoxes.Box, _ x: Input, place: OrgThreadHeadings.Place?, in requests: OrgRequests, all: [OrgThreadBoxes.Box]) -> Row {
        let t = x.thread, drawn = b.drawn, titled = OrgThreadRequestTitle.of(drawn, place: place), state = state(b, x), decision = decision(b, x), r = reply(b, t)
        var replyTo: [String: String] = [:]
        for m in b.messages where m.re != nil || m.replyTo != nil { replyTo[m.id] = OrgKeysBelow.repliesTo(m, in: t, drawn: all, folded: []) }
        let request = b.messages.lazy.compactMap { requests.place($0.id) }.first ?? requests.answer(b)
        // A question no one titled is called what it asks: that is what he decides.
        let asks = decision?.question ?? (r?.kind == "ask" ? r?.ask : nil), title = request.flatMap { requests.list[$0].title } ?? titled.title
        let words = title ?? asks ?? drawn.messages.first?.text ?? b.asks(on: t) ?? b.text ?? ""
        var out = Row(box: drawn, state: state, decision: decision, change: state.ended?.chosen == nil || decision == nil || held(b, x) != nil ? nil : change(b, x), titled: titled,
                      later: place?.later ?? [:], replyTo: replyTo, name: title == nil ? OrgKeysBelow.firstWords(words, 14) : words, untitled: title == nil, request: request)
        out.long = b.text.flatMap { OrgLight.long(MessageAboutTag.strip(CardTagLines.strip($0))) }
        switch state {
        case .reads, .decides: break
        case .ended(let e): out.settled = !e.snoozed
        case .over: out.settled = true
        // Words the server still works on, or calls unread, are not done with.
        case .words, .plain: out.settled = b.sending == nil && [.acknowledged, .done].contains(status(b, x))
        }
        return out
    }

    /// Which reply box `b` draws: a box can come to draw another. A question no reply holds is told by its words and its time.
    static func drawn(_ b: OrgThreadBoxes.Box, _ t: OrgThread) -> String {
        if b.named?.reply == nil, b.kind == .decision { return "\(t.ask ?? "")\n\(t.replyAt ?? "")" }
        return "\(b.named?.re ?? "")\n\(b.named?.reply ?? "")"
    }
    /// What "Mark unread" of `row` names (`OrgThreadItems.handled`). None where its Undo still stands: that takes it back.
    static func handled(_ row: Row, on t: OrgThread) -> [String] {
        guard !row.state.waits, row.state.ended.map({ $0.undo == nil && !$0.snoozed }) ?? true, let r = reply(row.box, t) else { return [] }
        return OrgThreadItems.handled(r, in: OrgThreadItems.of(t) ?? [], first: t.opener?.id)
    }
    /// What he does on `b`, for the record of its send.
    static func on(_ b: OrgThreadBoxes.Box, of t: OrgThread, said: String? = nil, option: OrgThread.Option? = nil, visit: UUID) -> OrgThreadSent.On {
        .init(box: b.key, reply: drawn(b, t), said: said, option: option, visit: visit, id: reply(b, t).flatMap { OrgThreadItems.idOf($0, first: t.opener?.id) },
              thing: thing(b, t))
    }
    /// What `b` puts to him, told from everything else on the page: its question's id, else its reply's own; a server that names
    /// neither: the box, what it draws and when.
    static func thing(_ b: OrgThreadBoxes.Box, _ t: OrgThread) -> String {
        let r = reply(b, t), asks = b.kind == .decision ? t.askId : r?.kind == "ask" ? r?.askId : nil
        return asks ?? r.flatMap { OrgThreadItems.idOf($0, first: t.opener?.id) } ?? "\(b.key)\n\(b.at)\n\(drawn(b, t))"
    }
    /// The last he did on what `b` draws; one the server took and that left the question his (`asks`) is his to do again.
    private static func sent(_ b: OrgThreadBoxes.Box, _ x: Input) -> OrgThreadSent? {
        let reply = drawn(b, x.thread)
        return x.sent.last { $0.on?.box == b.key && $0.on?.reply == reply }
    }

    /// His messages that only say the choice he pressed here, while its question says it.
    private static func pressed(_ all: [OrgThreadBoxes.Box], _ x: Input) -> Set<String> {
        Set(x.sent.compactMap { s in
            guard let on = s.on, !s.asks, let id = s.onlyPick(on: x.thread),
                  let b = all.first(where: { $0.kind != .waiting && $0.key == on.box && drawn($0, x.thread) == on.reply }), state(b, x).ended != nil else { return nil }
            return id
        })
    }

    private static func change(_ b: OrgThreadBoxes.Box, _ x: Input) -> OrgThreadBoxes.Ref? {
        OrgThreadRepick.place(b.kind == .decision ? x.thread.askId : reply(b, x.thread)?.askId, on: x.live ?? x.thread)
    }

    private static func ack(_ x: Input) -> State? {
        guard x.cardAck || (x.stay.whole && x.stay.snoozed == nil) else { return nil }
        guard x.stay.whole else { return .reads(OrgThreadAckSeen(id: ackKey, at: x.thread.updatedAt)) }
        return .ended(Ended(word: x.stay.snoozed ?? OrgStatusWords.acknowledged, undo: x.stay.undoCard ? .card : nil))
    }

    private static func status(_ b: OrgThreadBoxes.Box, _ x: Input) -> OrgKeysBelow.Status {
        OrgKeysBelow.status(b, earlier: x.boxes?.earlier.contains { $0.key == b.key } == true, closed: x.thread.closed != nil,
                            served: x.thread.status5?.boxes, finished: x.thread.status5?.thread == "done")
    }

    /// Why an agent closed `t`, where it said so in more than the title's own words.
    static func closedWhy(_ t: OrgThread) -> String? {
        guard let c = t.closed, c.by != "human", c.settled == nil, let why = c.why?.trimmingCharacters(in: .whitespacesAndNewlines),
              !why.isEmpty, why.caseInsensitiveCompare(t.title) != .orderedSame else { return nil }
        return why
    }

    /// The reply `b` draws, as it is stored.
    static func reply(_ b: OrgThreadBoxes.Box, _ t: OrgThread) -> OrgThreadReply? {
        guard let named = b.named, let name = named.reply else { return nil }
        let kept = named.re == "opener" ? t.opener?.replies : t.messages.first { $0.id == named.re }?.replies
        return kept?.list.first { $0.name == name }
    }

    /// A question before the one the card waits on that still waits for its answer.
    private static func older(_ b: OrgThreadBoxes.Box, _ x: Input) -> Decision? {
        b.kind != .decision && b.status == OrgKeysBelow.Status.decide.rawValue ? question(b, x) : nil
    }

    private static func question(_ b: OrgThreadBoxes.Box, _ x: Input) -> Decision? {
        guard x.canReply, x.thread.closed == nil else { return nil }
        let r = reply(b, x.thread)
        // As they were offered, so it reads the same when it becomes the one the card waits on: his pick of that one moves nothing.
        return Decision(options: recommendedFirst(r.map(OrgThreadItems.offered) ?? []), cards: false,
                        question: r?.ask ?? b.question ?? b.text.map { OrgKeysBelow.firstWords($0, 12) },
                        asked: .init(id: r?.askId, to: b.named.map { .init(re: $0.re, at: nil, reply: $0.reply) }))
    }

    private static func decision(_ b: OrgThreadBoxes.Box, _ x: Input) -> Decision? {
        if b.kind == .decision {
            return x.canReply ? cards(x.thread, reply(b, x.thread)) : nil
        }
        // One that asks no more has no choices.
        if b.asksNoMore != nil { return nil }
        if let asked = older(b, x) ?? x.visit.asked[drawn(b, x.thread)] { return asked }
        // One he picked on before he came keeps its choices while another can be his.
        if case .chose? = b.did, change(b, x) != nil { return question(b, x) }
        // One he put aside is a question still, with its own choices.
        guard b.status == OrgKeysBelow.Status.wait.rawValue, let r = reply(b, x.thread), r.kind == "ask" else { return nil }
        return OrgThreadItems.isCards(r, x.thread) ? cards(x.thread, r) : question(b, x)
    }

    /// The question the card waits on, which `r` asks where one does.
    private static func cards(_ t: OrgThread, _ r: OrgThreadReply? = nil) -> Decision {
        Decision(options: recommendedFirst(t.options ?? []), question: t.ask, asked: .init(id: t.askId))
    }

    private static func recommendedFirst(_ all: [OrgThread.Option]) -> [OrgThread.Option] {
        all.filter { $0.recommended == true } + all.filter { $0.recommended != true }
    }

    /// The choice he made on the question of `b` that the server has not answered for yet.
    private static func held(_ b: OrgThreadBoxes.Box, _ x: Input) -> OrgDecisionAcks.Pick? {
        guard !x.stay.picks.isEmpty, let d = decision(b, x) else { return nil }
        return x.stay.picks[OrgHeldSend.pickKey(OrgDecisionAck.key(d.asked, on: x.thread))]
    }

    private static func state(_ b: OrgThreadBoxes.Box, _ x: Input) -> State {
        if b.kind == .waiting { return .words }
        if let p = held(b, x) { return .ended(Ended(word: OrgAckStay.choseWord(p.option.label), chosen: p.option.id, undo: p.stage == .undoable ? .decision : nil)) }
        let status = status(b, x), key = OrgAckStay.stayKey(b), last = sent(b, x), again = last?.asks == true, sent = again ? nil : last, did = sent?.on
        /// He chose, in `word`: the one he pressed last here till the card holds that send, else the one that reads so, itself
        /// where he pressed it here (two can read alike).
        func chose(_ word: String) -> State {
            let all = decision(b, x)?.options ?? [], pressed = did?.option
            let took = pressed.flatMap { (sent?.filed == nil && did?.visit == x.visit.id) || OrgAckStay.choseWord($0.label) == word ? $0 : nil }
            let one = all.first { $0.id == took?.id } ?? all.first { OrgAckStay.choseWord($0.label) == word }
            return .ended(Ended(word: took.map { OrgAckStay.choseWord($0.label) } ?? word, chosen: one?.id ?? took?.id, ticked: one == nil ? all.filter { b.ticked.contains($0.label) }.map(\.id) : [],
                                refused: x.visit.refused.contains(drawn(b, x.thread)),
                                note: sent.flatMap { $0.held && $0.onlyPick(on: x.thread) != nil ? $0.stage.word : nil }))
        }
        if !x.stay.acks.isEmpty, let d = b.kind == .decision ? cards(x.thread) : older(b, x), let stage = x.stay.acks[OrgDecisionAck.key(d.asked, on: x.thread)] {
            return .ended(Ended(word: OrgStatusWords.acknowledged, undo: stage == .undoable ? .decision : nil))
        }
        if b.kind == .decision, !again, let word = x.stay.chose {
            if word == OrgStatusWords.acknowledged { return .ended(Ended(word: word)) }
            return word == OrgStatusWords.replied ? .ended(Ended(word: word)) : chose(word)
        }
        if b.ack != nil, x.stay.boxes.contains(key) {
            let followed = x.stay.followed.contains(key)
            return .ended(Ended(word: followed ? OrgStatusWords.replied : OrgStatusWords.acknowledged,
                                undo: !followed && x.stay.undo.contains(key) ? .press(key) : nil))
        }
        if status == .wait, b.snoozedUntil != nil {
            return .ended(Ended(word: OrgStatusWords.snoozedUntil(b.snoozedUntil, now: x.now), undo: .snooze, snoozed: true))
        }
        let asks = b.kind == .decision ? x.canReply : older(b, x) != nil
        if asks || (b.ack != nil && x.thread.closed == nil) {
            if x.stay.whole, let word = x.stay.snoozed { return .ended(Ended(word: word, undo: x.stay.undoCard ? .card : nil, snoozed: true)) }
            // He answered it from here, and the server has not said so.
            if asks, let did, did.visit == x.visit.id {
                return did.option.map { chose(OrgAckStay.choseWord($0.label)) } ?? .ended(Ended(word: did.said == nil ? OrgStatusWords.acknowledged : OrgStatusWords.replied))
            }
            if asks { return .decides }
            return b.ack.map(State.reads) ?? .plain
        }
        guard status == .acknowledged else { return .plain }
        switch b.did {
        case .chose(let label)?: return chose(OrgAckStay.choseWord(label ?? ""))
        case .replied?: return .ended(Ended(word: OrgStatusWords.replied))
        case .over(let why)?: return .over(why)
        case nil: return .ended(Ended(word: OrgStatusWords.acknowledged))
        }
    }

    /// The row his words go to: the one he began them on, while it draws the same reply; a question that has
    /// stood in another row since, by its words, never the question that took its place, though it reads the same. Nil: they go to the thread.
    func takes(_ w: OrgLightWriting, on t: OrgThread) -> Row? {
        let all = requests.flatMap(\.rows).filter { r in
            guard w.what == .answer, let his = w.names?.id, let its = r.decision?.asked.id else { return true }
            return his == its
        }
        if let r = all.first(where: { $0.box.key == w.box && Self.drawn($0.box, t) == w.reply }) { return r }
        guard w.what == .answer, let asked = w.asked else { return nil }
        return all.first { $0.state == .decides && $0.decision?.question == asked }
    }

    // MARK: - Told to the page

    private static func asks(_ s: State, _ d: Decision?) -> OrgLight.Asks? {
        switch s {
        case .reads: return .acknowledge
        case .decides: return .decide(choices: d?.options.count ?? 0)
        default: return nil
        }
    }

    /// The card's replies in the order they are drawn, for the page's rules (`OrgLight`).
    func replies(of t: OrgThread) -> [OrgLight.Reply] {
        func one(_ r: Row) -> OrgLight.Reply { .init(card: t.id, box: r.box.key, name: r.name, cardTitle: t.title, asks: Self.asks(r.state, r.decision), folded: r.folded) }
        var out = approvals.map { OrgLight.Reply(card: t.id, box: $0.key, name: $0.name, cardTitle: t.title, asks: .approve) }
        for q in past + live { out += q.rows.map(one) }
        out += held
        if let ack { out.append(.init(card: t.id, box: Self.ackKey, name: t.title, cardTitle: t.title, asks: ack.waits ? .acknowledge : nil)) }
        return out
    }
}
