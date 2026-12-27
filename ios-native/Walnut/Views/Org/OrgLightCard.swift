import Foundation

/// One card of the lighter Threads page (`OrgLight`) as its views draw it: every reply that stands whole on it, each with
/// what it asks of him or how it ended, and the ones he was through with before he came, folded at its foot. The page makes
/// one for every card before any is built, so what it counts and where it goes never waits for a view.
///
/// It judges nothing itself: which replies there are is `OrgThreadBoxes`, what each asks is the server's word
/// (`OrgKeysBelow.status`), what he pressed is `OrgAckStay`, and what was in front of him stays by `OrgDrawnOpen`. Pure.
struct OrgLightCard: Equatable {
    /// A question put to him: its choices, and the one the card waits on or one before it.
    struct Decision: Equatable {
        var options: [OrgThread.Option]
        /// The one the card waits on. An older one that still waits is answered by words that name it (`answer`).
        var cards = true
        var question: String? = nil

        /// What a choice of an older question sends, in the words the server files it by (src/core/org card-answers).
        func answer(_ label: String) -> String {
            guard !cards, let q = question?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty else { return label }
            return "Answer to \"\(q)\": \(label)"
        }
    }

    enum Undo: Equatable {
        /// His Acknowledge of what this names.
        case press(String)
        /// His Snooze of this reply.
        case snooze
        /// What he did to the card.
        case card
    }

    struct Ended: Equatable {
        /// "Acknowledged", "Replied", "Chose <option>", "Snoozed until ...".
        var word: String
        /// What he wrote.
        var said: String? = nil
        /// The choice he took.
        var chosen: String? = nil
        var undo: Undo? = nil
        /// A reply put aside, still his to come back to: it is not folded with the ones he is through with.
        var snoozed = false
    }

    enum State: Equatable {
        /// Reply and Acknowledge.
        case reads(OrgThreadAckSeen)
        /// Its choices and his own answer.
        case decides
        case ended(Ended)
        /// His words, with no reply yet.
        case words
        /// The agent's words that ask nothing of him.
        case plain

        var waits: Bool { if case .reads = self { return true }; return self == .decides }
        var ended: Ended? { if case .ended(let e) = self { return e }; return nil }
    }

    struct Row: Equatable, Identifiable {
        let box: OrgThreadBoxes.Box
        var state: State
        /// Drawn as a question with its choices, answered or not.
        var decision: Decision? = nil
        /// Its heading, and the reply without the line that became it.
        var titled: OrgThreadRequestTitle.Drawn
        /// The headings over his later messages in it.
        var later: [String: OrgThreadHeadings.Heading] = [:]
        /// What it is called in the list and in its card's folded lines.
        var name: String
        /// The Request it is of, by its place in the thread's list.
        var request: Int? = nil

        var id: String { box.drawnId }
    }

    /// The replies of one Request he was through with before he came.
    struct Past: Equatable, Identifiable {
        var rows: [Row]
        var id: String { rows[0].id }
        var name: String { rows[0].name }
        /// How it ended, where that was more than an Acknowledge.
        var outcome: String? {
            rows.last { $0.state.ended.map { $0.word != OrgStatusWords.acknowledged } == true }?.state.ended?.word
        }
        var keys: [String] { rows.map(\.box.key) }
    }

    var rows: [Row] = []
    var past: [Past] = []
    /// The card's own Acknowledge, for words no reply of it can read by itself.
    var ack: State? = nil
    /// The boxes it was made of, for what the card's older parts ask of them.
    var boxes: OrgThreadBoxes.Boxes? = nil

    /// The card's own Acknowledge among the replies of the page.
    static let ackKey = "\nack"

    var waits: Bool { ack?.waits == true || rows.contains { $0.state.waits } }
    /// The Requests it shows: with one alone, "Reply to thread" is in the card's three dots, else at its foot.
    var requests: Int { rows.filter { $0.state != .words }.count + past.count }
    /// Something he handled stands on it still.
    var handled: Bool { ack?.ended != nil || rows.contains { $0.state.ended?.snoozed == false } }

    // MARK: - Made

    struct Input: Equatable {
        let thread: OrgThread
        let boxes: OrgThreadBoxes.Boxes?
        /// The card draws an Acknowledge of its own (`OrgThreadReads.cardAckDrawn`).
        var cardAck = false
        /// Something takes his words.
        var canReply = true
        let now: Date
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
    }

    /// What the page itself remembers of one card for as long as he looks at it, by reply.
    struct Visit: Equatable {
        /// The questions it drew: one he answered keeps its choices where they stood.
        var asked: [String: Decision] = [:]
        /// What he wrote on each from here.
        var said: [String: String] = [:]
        /// The message each of those, and each choice, went as: it stands on its reply, never as a row of its own too.
        var sent: [String: String] = [:]
        /// The choice he took on an older question.
        var picked: [String: String] = [:]
        /// Replies that hold words of his he has not sent.
        var drafts: Set<String> = []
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
        guard let boxes = x.boxes else { return OrgLightCard(ack: ack(x)) }
        let behind = Set(boxes.earlier.map(\.key))
        let all = OrgBoxRow.byTime(boxes.open + [boxes.decision].compactMap { $0 }.filter { $0.at.isEmpty },
                                   earlier: boxes.earlier + [boxes.decision].compactMap { $0 }.filter { !$0.at.isEmpty })
        let sent = Set(x.visit.sent.values.map(OrgThreadEntries.flat)), t = x.thread
        func folds(_ b: OrgThreadBoxes.Box) -> Bool {
            guard b.kind != .decision, older(b, x) == nil, !x.visit.drafts.contains(b.key) else { return false }
            if behind.contains(b.key) { return !x.place.shown.contains(b.key) || x.place.lines.contains(b.key) }
            return x.place.lines.contains(b.key) && status(b, x) == .acknowledged
        }
        /// His words that stand on the reply he wrote them on.
        func stands(_ b: OrgThreadBoxes.Box) -> Bool {
            b.kind == .waiting && b.drawn.messages.allSatisfy { $0.re != "description" && sent.contains(OrgThreadEntries.flat($0.text)) }
        }
        let shown = all.filter { !$0.onlyPicked && !stands($0) }
        let whole = shown.filter { !folds($0) }, folded = shown.filter(folds)
        let requests = t.requests?.list ?? []
        let places = OrgThreadHeadings.places(card: t.title, line: nil, whole.map(\.drawn), in: requests)
        var at: [String: Int] = [:]
        for (i, r) in requests.enumerated() { for id in r.ids where at[id] == nil { at[id] = i } }
        func row(_ b: OrgThreadBoxes.Box, place: OrgThreadHeadings.Place?) -> Row {
            let request = (b.messages.map(\.id) + [b.named?.re].compactMap { $0 }).lazy.compactMap { at[$0] }.first
            let drawn = b.drawn, titled = OrgThreadRequestTitle.of(drawn, place: place)
            let words = request.map { requests[$0].title } ?? titled.title ?? drawn.messages.first?.text ?? b.asks(on: t) ?? b.text ?? ""
            return Row(box: drawn, state: state(b, x), decision: decision(b, x), titled: titled, later: place?.later ?? [:],
                       name: request == nil && titled.title == nil ? OrgKeysBelow.firstWords(words, 14) : words, request: request)
        }
        var out = OrgLightCard(boxes: boxes)
        out.rows = whole.map { row($0, place: places[$0.key]) }
        for r in folded.map({ row($0, place: nil) }) {
            // His line that waits for nothing ("ok, thanks") goes with what it was said under.
            if let last = out.past.indices.last, r.request == nil ? r.box.kind == .waiting : out.past[last].rows[0].request == r.request {
                out.past[last].rows.append(r)
            } else { out.past.append(Past(rows: [r])) }
        }
        out.ack = ack(x)
        return out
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

    /// The reply `b` draws, as it is stored.
    static func reply(_ b: OrgThreadBoxes.Box, _ t: OrgThread) -> OrgThreadReply? {
        guard let named = b.named, let name = named.reply else { return nil }
        let kept = named.re == "opener" ? t.opener?.replies : t.messages.first { $0.id == named.re }?.replies
        return kept?.list.first { $0.name == name }
    }

    /// A question before the one the card waits on that still waits for its answer.
    private static func older(_ b: OrgThreadBoxes.Box, _ x: Input) -> Decision? {
        guard b.kind != .decision, b.status == OrgKeysBelow.Status.decide.rawValue, x.canReply, x.thread.closed == nil else { return nil }
        let r = reply(b, x.thread)
        return Decision(options: (r?.options ?? []).map { OrgThread.Option(id: $0, label: $0) }, cards: false,
                        question: r?.ask ?? b.question ?? b.text.map { OrgKeysBelow.firstWords($0, 12) })
    }

    private static func decision(_ b: OrgThreadBoxes.Box, _ x: Input) -> Decision? {
        if b.kind == .decision {
            guard x.canReply else { return nil }
            let all = x.thread.options ?? []
            return Decision(options: all.filter { $0.recommended == true } + all.filter { $0.recommended != true }, question: x.thread.ask)
        }
        return older(b, x) ?? x.visit.asked[b.key]
    }

    private static func state(_ b: OrgThreadBoxes.Box, _ x: Input) -> State {
        if b.kind == .waiting { return .words }
        let status = status(b, x), key = OrgAckStay.stayKey(b), said = x.visit.said[b.key]
        if b.kind == .decision, let word = x.stay.chose {
            let options = decision(b, x)?.options ?? []
            return .ended(Ended(word: word, said: said, chosen: options.first { OrgAckStay.choseWord($0.label) == word }?.id))
        }
        if let label = x.visit.picked[b.key] { return .ended(Ended(word: OrgAckStay.choseWord(label), chosen: label)) }
        if b.ack != nil, x.stay.boxes.contains(key) {
            let followed = x.stay.followed.contains(key)
            return .ended(Ended(word: followed ? OrgStatusWords.replied : OrgStatusWords.acknowledged, said: followed ? said : nil,
                                undo: !followed && x.stay.undo.contains(key) ? .press(key) : nil))
        }
        if status == .wait, b.snoozedUntil != nil {
            return .ended(Ended(word: OrgStatusWords.snoozedUntil(b.snoozedUntil, now: x.now), undo: .snooze, snoozed: true))
        }
        let asks = b.kind == .decision ? x.canReply && status == .decide : older(b, x) != nil
        if asks || (b.ack != nil && x.thread.closed == nil) {
            if x.stay.whole, let word = x.stay.snoozed { return .ended(Ended(word: word, undo: x.stay.undoCard ? .card : nil, snoozed: true)) }
            // He wrote on it from here, and the server has not said it took them.
            if asks { return said.map { .ended(Ended(word: OrgStatusWords.replied, said: $0)) } ?? .decides }
            return b.ack.map(State.reads) ?? .plain
        }
        guard status == .acknowledged else { return .plain }
        let r = reply(b, x.thread)
        switch b.did {
        case .chose(let label)?:
            let word = OrgAckStay.choseWord(label ?? "")
            return .ended(Ended(word: word, chosen: x.visit.asked[b.key]?.options.first { $0.label == label }?.id))
        case .replied?:
            return .ended(Ended(word: OrgStatusWords.replied, said: said ?? x.thread.messages.first { $0.at == r?.acted?.at }?.text))
        case nil: return .ended(Ended(word: OrgStatusWords.acknowledged))
        }
    }

    // MARK: - Told to the page

    /// The card's replies in the order they are drawn, for the page's rules (`OrgLight`).
    func replies(of t: OrgThread) -> [OrgLight.Reply] {
        func one(_ r: Row, folded: Bool) -> OrgLight.Reply {
            var out = OrgLight.Reply(card: t.id, box: r.box.key, name: r.name, cardTitle: t.title, folded: folded)
            switch r.state {
            case .reads: out.asks = .acknowledge
            case .decides: out.asks = .decide(choices: r.decision?.options.count ?? 0)
            case .ended(let e): out.ended = e.word; out.undo = e.undo != nil
            case .words, .plain: break
            }
            return out
        }
        var out = rows.map { one($0, folded: false) }
        if let ack {
            var own = OrgLight.Reply(card: t.id, box: Self.ackKey, name: t.title, cardTitle: t.title)
            if let e = ack.ended { own.ended = e.word; own.undo = e.undo != nil } else { own.asks = .acknowledge }
            out.append(own)
        }
        return out + past.flatMap(\.rows).map { one($0, folded: true) }
    }
}
