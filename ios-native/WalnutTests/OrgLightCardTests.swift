import XCTest
@testable import Walnut

/// A card of the lighter Threads page (`OrgLightCard`): what stands whole on it and what each asks, what a press leaves in its
/// place, and what is folded at its foot once he comes back.
final class OrgLightCardTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-23T10:00:00.000Z")!

    private func reply(_ n: String, _ name: String, _ at: String, _ text: String, kind: String = "answer", more: String = "") -> String {
        #"{"id":"rp-\#(n)","name":"\#(name)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","kind":"\#(kind)","from":"answer"\#(more)}"#
    }
    private func his(_ id: String, _ at: String, _ text: String, req: Int, _ replies: String...) -> String {
        #"{"id":"tm-\#(id)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","via":"chat","req":\#(req),"replies":[\#(replies.joined(separator: ","))]}"#
    }
    private func thread(_ state: String, _ status: String, _ served: [String: String], more: String = "", _ messages: [String]) throws -> OrgThread {
        let words = served.map { #""\#($0.key)":"\#($0.value)""# }.joined(separator: ",")
        let requests = #","requests":[{"ids":["tm-1"],"title":"Watering the beds"},{"ids":["tm-2"],"title":"Which posts to buy"},{"ids":["tm-3"],"title":"Netting the plums"}]"#
        let json = #"{"id":"th-1","title":"The kitchen garden","state":"\#(state)","one_card":true,"createdAt":"2026-12-23T08:00:00.000Z","updatedAt":"2026-12-23T09:50:00.000Z"\#(requests)\#(more),"messages":[\#(messages.joined(separator: ","))],"status5":{"thread":"\#(status)","boxes":{},"messages":{\#(words)}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    /// Two replies to read, the first one read before he came when `read`.
    private func two(read: Bool = false) throws -> OrgThread {
        try thread("answered", "read", ["rp-1": read ? "acknowledged" : "read", "rp-2": "read"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Twice a day.", more: read ? #","acted":{"at":"2026-12-23T09:20:00.000Z","how":"ack"}"# : "")),
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Chestnut ones.")),
        ])
    }

    /// The card's own question is the newer of two that wait; the older one is on a message before it.
    /// `ids`: each names its decision, and the card the one it waits on, as the server has it since it numbers them.
    private func questions(ids: Bool = false) throws -> OrgThread {
        func id(_ name: String) -> String { ids ? #","askId":"ask-\#(name)""# : "" }
        return try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"],
                   more: #"\#(id("posts")),"ask":"Which posts?","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Chestnut","recommended":true}]"#, [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask", more: #"\#(id("water")),"ask":"Morning or evening?","options":["Morning","Evening"]"#)),
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Oak lasts, chestnut is cheap.", kind: "ask", more: #"\#(id("posts")),"ask":"Which posts?","options":["Oak","Chestnut"]"#)),
        ])
    }

    private func input(_ t: OrgThread, first: Bool = false, sent: [OrgThreadSent] = [], _ change: (inout OrgLightCard.Input) -> Void = { _ in }) -> OrgLightCard.Input {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true, sent: sent, aside: true)
        var x = OrgLightCard.Input(thread: t, boxes: boxes, now: Self.now, sent: sent, visit: look)
        change(&x)
        let quiet = OrgLightCard.quiet(x)
        // As `OrgDrawnOpen.draw` has it: drawn first now, or drawn whole from before.
        x.place = .init(lines: first ? quiet : [], shown: Set(((boxes.decision.map { [$0] } ?? []) + boxes.open).map(\.key)))
        return x
    }

    /// His look at the page.
    private let look = OrgLightCard.Visit()

    /// What he sent from here on the reply in `box` of `t`; `filed`: the message of the thread it is by now.
    private func sent(_ text: String, on t: OrgThread, _ box: String, said: String? = nil, option: OrgThread.Option? = nil, filed: String? = nil) throws -> OrgThreadSent {
        let rows = OrgLightCard.of(input(t)).rows
        let row = try XCTUnwrap(rows.first { $0.box.key == box })
        var s = OrgThreadSent(text, on: t, ref: nil, says: OrgLightCard.on(row.box, of: t, said: said, option: option, visit: look.id), now: Self.now)
        s.filed = filed
        if filed != nil { s.message = nil }
        return s
    }

    func testEachReplyToReadStandsWholeUnderItsTitleWithItsOwnKeys() throws {
        let c = OrgLightCard.of(input(try two(), first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Watering the beds", "Which posts to buy"])
        XCTAssertEqual(c.rows.map(\.titled.title), ["Watering the beds", "Which posts to buy"])
        XCTAssertTrue(c.rows.allSatisfy { if case .reads = $0.state { return true } else { return false } })
        XCTAssertTrue(c.past.isEmpty)
        XCTAssertTrue(c.waits)
        XCTAssertEqual(c.requests, 2)
        XCTAssertEqual(c.replies(of: try two()).map(\.asks), [.acknowledge, .acknowledge])
    }

    /// The grey line about a Request stands under its title, unless the card's own line says it.
    func testTheLineAboutARequestStandsUnderItsTitle() throws {
        var t = try two()
        t.requests?.list[0].about = "How much water the beds need in July"
        t.requests?.list[1].about = "Which wood lasts"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.titled.about), ["How much water the beds need in July", "Which wood lasts"])
        t.latest = "Which wood lasts"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.titled.about), ["How much water the beds need in July", nil])
    }

    /// His message to an older reply names it where that does not stand right over it, once.
    func testHisMessageSaysWhatItRepliesTo() throws {
        var t = try two()
        t.messages[1].re = "tm-1"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.replyTo), [[:], [:]], "it stands right over it")
        t = try two(read: true)
        t.messages[1].re = "tm-1"
        XCTAssertEqual(OrgLightCard.of(input(t, first: true)).rows.map(\.replyTo), [["tm-2": "How often in the heat?"]], "folded, it is out of sight")
    }

    func testWhatHeReadBeforeHeCameIsFoldedAtTheFoot() throws {
        let t = try two(read: true), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Which posts to buy"])
        XCTAssertEqual(c.past.map(\.name), ["Watering the beds"])
        XCTAssertEqual(c.replies(of: t).map(\.folded), [false, true])
    }

    /// A question asked under his answer to another is of the Request that asked, though the server names his answer in none.
    func testAQuestionUnderHisAnswerIsOfTheRequestThatAsked() throws {
        let t = try thread("needs", "decide", ["rp-1": "acknowledged", "rp-2": "decide"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask", more: #","acted":{"at":"2026-12-23T09:10:00.000Z","how":"choice"}"#)),
            his("9", "09:10", "Evening", req: 9, reply("2", "A1", "09:15", "By hand or by hose?", kind: "ask")),
        ])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t)[0].ids, ["tm-1", "tm-9"])
        XCTAssertEqual(OrgLightCard.of(input(t, first: true)).replies(of: t).filter(\.waits).map(\.name), ["Watering the beds"])
    }

    /// What he answered under the first post, and the reply that is stored there, are of the Request the card was opened with.
    func testAReplyUnderTheFirstPostIsOfItsRequestAfterHisAnswerToo() throws {
        var t = try thread("answered", "read", ["rp-0": "acknowledged", "rp-2": "read"], more: #","opener":{"id":"rp-9","at":"2026-12-23T08:30:00.000Z","text":"The beds are dry.","from":"session","req":7,"replies":[\#(reply("0", "A1", "08:40", "Morning or evening?", kind: "ask", more: #","acted":{"at":"2026-12-23T09:10:00.000Z","how":"reply"}"#)),\#(reply("2", "A2", "09:15", "By hand then."))]}"#, [
            his("9", "09:10", "In the evening, by hand", req: 9),
        ])
        t.requests = .init([.init(ids: ["opener"], title: "The garden", first: true)])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t)[0].ids, ["opener", "description", "tm-9"])
        let c = OrgLightCard.of(input(t))
        XCTAssertEqual(Set((c.rows + c.past.flatMap(\.rows)).map(\.request)), [0])
        XCTAssertEqual(c.rows.filter(\.state.waits).map(\.name), ["The garden"], "what waits in the Request is not drawn in it")
    }

    /// The Request the agent opened the card with has the card's title, said once; the card's own question is of it.
    func testTheRequestTheAgentOpenedTheCardWithSaysNoTitleOfItsOwn() throws {
        var t = try thread("answered", "read", ["rp-0": "read", "rp-2": "read"], more: #","opener":{"id":"rp-9","at":"2026-12-23T08:30:00.000Z","text":"The beds are dry.","from":"session","req":7,"replies":[\#(reply("0", "A1", "08:40", "The hose leaks."))]}"#, [
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Chestnut ones.")),
        ])
        t.requests = .init([.init(ids: [], title: "The garden, all of it", first: true), .init(ids: ["tm-2"], title: "Which posts to buy")])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t)[0].ids, ["opener", "description"])
        let rows = OrgLightCard.of(input(t, first: true)).rows
        XCTAssertEqual(rows.map(\.titled.title), [nil, "Which posts to buy"])
        XCTAssertEqual(rows.map(\.name), ["The garden, all of it", "Which posts to buy"])
    }

    /// The card's own words, with no opening Request to be of, are a plain message in their place: no frame, no title. A
    /// message of his in none is a Request with no title yet, and keeps its box.
    func testTheCardsOwnWordsWithNoRequestAreAPlainMessage() throws {
        var t = try thread("answered", "read", ["rp-1": "read", "rp-2": "read"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Every evening.")),
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Chestnut ones.")),
        ])
        t.requests = .init([.init(ids: ["tm-1"], title: "Watering the beds")])
        t.reply = "You asked: is it dry?\nThe beds are dry."
        t.replyAt = "2026-12-23T09:07:00.000Z"
        t.status5?.unrecorded = ["description": "read"]
        let rows = OrgLightCard.of(input(t)).rows
        XCTAssertEqual(rows.map(\.plain), [false, true, false])
        XCTAssertNil(rows[1].titled.title)
        XCTAssertEqual(rows[1].titled.text, "You asked: is it dry?\nThe beds are dry.")
        t.requests = .init([.init(ids: ["opener"], title: "The garden", first: true)] + (t.requests?.list ?? []))
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.plain), [false, false, false], "words of the Request the card was opened with")
    }

    /// Three handled replies, the second of another Request: two lines, never one Request twice (the user, 2026-12-28).
    func testAHandledRequestIsOneLineHoweverItsRepliesFall() throws {
        let ack = #","acted":{"at":"2026-12-23T09:40:00.000Z","how":"ack"}"#
        var t = try thread("answered", "read", ["rp-1": "acknowledged", "rp-2": "acknowledged", "rp-3": "acknowledged", "rp-4": "read"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Twice a day.", more: ack)),
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Chestnut ones.", more: ack)),
            his("4", "09:20", "And when it rains?", req: 4, reply("3", "A1", "09:25", "Not at all.", more: ack)),
            his("3", "09:30", "And the plums?", req: 3, reply("4", "A1", "09:35", "Net them in May.")),
        ])
        t.requests?.list[0] = .init(ids: ["tm-1", "tm-4"], title: "Watering the beds")
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Netting the plums"])
        XCTAssertEqual(c.past.map(\.name), ["Watering the beds", "Which posts to buy"])
        XCTAssertEqual(c.past.map(\.rows.count), [2, 1])
    }

    func testAPressGreysItInPlaceWithItsUndo() throws {
        let t = try two()
        let c = OrgLightCard.of(input(t) { $0.stay.boxes = ["#1 A1"]; $0.stay.undo = ["#1 A1"] })
        XCTAssertEqual(c.rows.map(\.name), ["Watering the beds", "Which posts to buy"], "nothing moves and nothing folds")
        XCTAssertEqual(c.rows[0].state, .ended(.init(word: "Acknowledged", undo: .press("#1 A1"))))
        XCTAssertEqual(c.replies(of: t).map(\.waits), [false, true])
        XCTAssertTrue(c.handled)
    }

    func testReadElsewhereWhileHeLooksItStaysWhereItWasDrawn() throws {
        let c = OrgLightCard.of(input(try two(read: true)))
        var x = input(try two(read: true))
        x.place = .init(lines: [], shown: ["tm-1", "tm-2"])
        XCTAssertEqual(OrgLightCard.of(x).rows.map(\.name), ["Watering the beds", "Which posts to buy"])
        XCTAssertEqual(OrgLightCard.of(x).rows[0].state, .ended(.init(word: "Acknowledged")))
        XCTAssertEqual(c.past.count, 1, "not drawn before: at the foot")
    }

    func testHisReplySaysWhatHeWroteAndHisWordsAreNoRowOfTheirOwn() throws {
        var t = try two()
        let way = try sent("Start on Monday.", on: t, "tm-1", said: "Start on Monday."), filed = try sent("Start on Monday.", on: t, "tm-1", said: "Start on Monday.", filed: "tm-3")
        t.messages.append(OrgThreadMessage(id: "tm-3", at: "2026-12-23T09:40:00.000Z", text: "Start on Monday.", via: "follow-up", re: "tm-1", inBox: true))
        // On its way, and once the thread holds it.
        for (thread, one) in [(try two(), way), (t, filed)] {
            let c = OrgLightCard.of(input(thread, sent: [one]) { $0.stay.boxes = ["#1 A1"]; $0.stay.followed = ["#1 A1"] })
            XCTAssertEqual(c.rows.map(\.box.key), ["tm-1", "tm-2"], "no row of its own")
            XCTAssertEqual(c.rows[0].state, .ended(.init(word: "Replied", said: "Start on Monday.")))
        }
        // To the thread they stand as his message, with no reply yet.
        XCTAssertTrue(OrgLightCard.of(input(t)).rows.contains { $0.state == .words })
    }

    func testBothQuestionsOfACardHaveTheirChoices() throws {
        let t = try questions(), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.state), [.decides, .decides])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Morning", "Evening"], ["Chestnut", "Oak"]], "the recommended one first")
        XCTAssertEqual(c.rows.map { $0.decision?.cards }, [false, true])
        XCTAssertEqual(c.rows.map { $0.decision?.asked.to }, [.init(re: "tm-1", at: nil, reply: "A1"), nil], "the older one is answered where it was asked")
        XCTAssertEqual(c.replies(of: t).map(\.asks), [.decide(choices: 2), .decide(choices: 2)])
    }

    func testAPickMarksItsRowAndLeavesTheOtherQuestion() throws {
        let t = try questions()
        let own = OrgLightCard.of(input(t) { $0.stay.chose = "Chose Oak"; $0.stay.boxes = [OrgAckStay.decisionBox] })
        XCTAssertEqual(own.rows.map(\.state), [.decides, .ended(.init(word: "Chose Oak", chosen: "o1"))])
        XCTAssertEqual(own.rows[1].decision?.options.count, 2, "its choices stand where they stood")
        let older = OrgLightCard.of(input(t, sent: [try sent("Answer to \"Morning or evening?\": Evening", on: t, "tm-1", option: .init(id: "Evening", label: "Evening"))]))
        XCTAssertEqual(older.rows.map(\.state), [.ended(.init(word: "Chose Evening", chosen: "Evening")), .decides])
    }

    /// The same words twice: one says how he answered the first reply, the other is a message of its own on one he had handled.
    func testTheSameWordsTwiceStandOnceEach() throws {
        let t = try two(), one = try sent("Yes", on: t, "tm-1", said: "Yes")
        let other = OrgThreadSent("Yes", on: t, ref: .init(re: "tm-2", at: nil), now: Self.now)
        let c = OrgLightCard.of(input(t, sent: [one, other]) { $0.stay.boxes = ["#1 A1", "#2 A1"]; $0.stay.followed = ["#1 A1"] })
        XCTAssertEqual(c.rows.map(\.box.key), ["tm-1", "tm-2", other.row])
        XCTAssertEqual(c.rows[0].state.ended?.said, "Yes")
        XCTAssertNil(c.rows[1].state.ended?.said)
    }

    /// A picture alone, or words with a reference in them, are sent otherwise than they are said: the record tells, not the words.
    func testWordsSentOtherwiseThanTheyAreSaidAreNoRowOfTheirOwn() throws {
        let t = try two()
        for text in ["", "See <task-ref id=\"t-1\" label=\"the pump\"/>"] {
            let c = OrgLightCard.of(input(t, sent: [try sent(text, on: t, "tm-1", said: "A picture")]) { $0.stay.boxes = ["#1 A1"]; $0.stay.followed = ["#1 A1"] })
            XCTAssertEqual(c.rows.count, 2)
            XCTAssertEqual(c.rows[0].state.ended?.said, "A picture")
        }
    }

    /// Two choices that read alike: the one he pressed is marked.
    func testOfTwoChoicesThatReadAlikeTheOneHePressedIsMarked() throws {
        let long = "Water the beds by hand every morning before "
        var t = try questions()
        t.options = [.init(id: "o1", label: long + "eight"), .init(id: "o2", label: long + "nine")]
        let own = try sent(long + "nine", on: t, "tm-2", option: .init(id: "o2", label: long + "nine"))
        let c = OrgLightCard.of(input(t, sent: [own]) { $0.stay.chose = OrgAckStay.choseWord(long + "nine") })
        XCTAssertEqual(c.rows[1].state.ended?.chosen, "o2")
    }

    /// An older question that waits is offered as it was asked, so it stands as it is once it is the one the card waits on.
    func testAnOlderQuestionReadsAsItDoesOnceTheCardWaitsOnIt() throws {
        let choices = #"[{"label":"Morning","id":"o1"},{"label":"Evening","id":"o2","detail":"The soil keeps more","recommended":true}]"#
        func asked(_ choices: String, card: String) throws -> OrgLightCard.Decision {
            let t = try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"], more: card, [
                his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask", more: #","ask":"Morning or evening?","options":["Morning","Evening"]\#(choices)"#)),
                his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Oak lasts, chestnut is cheap.", kind: "ask", more: #","ask":"Which posts?","options":["Oak","Chestnut"]"#)),
            ])
            return try XCTUnwrap(OrgLightCard.of(input(t)).rows.first { $0.decision?.question == "Morning or evening?" }?.decision)
        }
        let posts = #","ask":"Which posts?","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Chestnut"}]"#
        let older = try asked(#","choices":\#(choices)"#, card: posts)
        XCTAssertFalse(older.cards)
        XCTAssertEqual(older.options.map(\.label), ["Evening", "Morning"], "the one it recommends first")
        XCTAssertEqual(older.options.map(\.recommended), [true, nil])
        XCTAssertEqual(older.options.map(\.detail), ["The soil keeps more", nil])
        XCTAssertEqual(older.asked.to, .init(re: "tm-1", at: nil, reply: "A1"))
        // An older server names them alone, and what cannot be read is none.
        for none in ["", #","choices":"both""#] { XCTAssertEqual(try asked(none, card: posts).options.map(\.label), ["Morning", "Evening"]) }
    }

    // MARK: A question no message of the thread holds (an older server's)

    private func loose(_ ask: String, at: String) throws -> OrgLightCard.Input {
        var t = try two()
        t.state = "needs"
        t.ask = ask
        t.options = [.init(id: "o1", label: "Oak"), .init(id: "o2", label: "Chestnut")]
        t.replyAt = at
        var b = OrgThreadBoxes.Box(key: OrgThreadBoxes.decisionKey, kind: .decision, messages: [], text: ask, at: at)
        // What the server says of the message before it, which is all it has for this one.
        b.status = "acknowledged"
        b.named = .init(re: "description", reply: nil)
        return OrgLightCard.Input(thread: t, boxes: .init(decision: b), now: Self.now, visit: look)
    }

    func testAQuestionNoMessageHoldsHasItsChoicesWhateverItsStatusSays() throws {
        let c = OrgLightCard.of(try loose("Which posts?", at: "2026-12-23T09:15:00.000Z"))
        XCTAssertEqual(c.rows.map(\.state), [.decides])
        XCTAssertEqual(c.rows[0].decision?.options.count, 2)
    }

    func testHisAnswerToOneQuestionIsNoneToTheNextInItsPlace() throws {
        var first = try loose("Which posts?", at: "2026-12-23T09:15:00.000Z")
        let row = OrgLightCard.of(first).rows[0]
        first.sent = [OrgThreadSent("Oak ones.", on: first.thread, ref: nil, says: OrgLightCard.on(row.box, of: first.thread, said: "Oak ones.", visit: look.id), now: Self.now)]
        XCTAssertEqual(OrgLightCard.of(first).rows[0].state, .ended(.init(word: "Replied", said: "Oak ones.")))
        var next = try loose("Which nails?", at: "2026-12-23T09:30:00.000Z")
        next.sent = first.sent
        XCTAssertEqual(OrgLightCard.of(next).rows.first { $0.box.kind == .decision }?.state, .decides)
    }

    /// The writing sheet stood open as the question changed: his words go to the one he began them on, or to the thread.
    func testHisWordsGoToWhatHeBeganThemOn() throws {
        func writing(_ x: OrgLightCard.Input, _ row: OrgLightCard.Row) -> OrgLightWriting {
            .init(what: .answer, card: "th-1", box: row.box.key, reply: OrgLightCard.drawn(row.box, x.thread), title: row.name, asked: row.decision?.question, draftKey: "d")
        }
        let first = try loose("Which posts?", at: "2026-12-23T09:15:00.000Z"), one = OrgLightCard.of(first), next = try loose("Which nails?", at: "2026-12-23T09:30:00.000Z")
        let w = writing(first, one.rows[0])
        XCTAssertEqual(one.takes(w, on: first.thread)?.box.key, OrgThreadBoxes.decisionKey)
        XCTAssertNil(OrgLightCard.of(next).takes(w, on: next.thread), "never the question that took its place")
        // It stands in a row of its own by now, before a newer one.
        let both = try questions()
        let moved = OrgLightWriting(what: .answer, card: "th-1", box: OrgThreadBoxes.decisionKey, reply: "Morning or evening?\n", title: "", asked: "Morning or evening?", draftKey: "d")
        XCTAssertEqual(OrgLightCard.of(input(both, first: true)).takes(moved, on: both)?.box.key, "tm-1")
        // Decided meanwhile: they are a reply to it.
        let own = writing(input(both, first: true), OrgLightCard.of(input(both, first: true)).rows[1])
        let decided = OrgLightCard.of(input(both) { $0.stay.chose = "Chose Oak" })
        XCTAssertEqual(decided.takes(own, on: both)?.state.ended?.word, "Chose Oak")
    }

    // MARK: What stands on the card besides its replies

    func testAnApprovalWaitsWithTheRepliesAndIsDecidedAtItsOwnKeys() throws {
        let t = try two()
        let c = OrgLightCard.of(input(t) { $0.approvals = [.init(id: "ap-1", name: "Order the posts")] })
        let all = c.replies(of: t)
        XCTAssertEqual(all.map(\.asks), [.approve, .acknowledge, .acknowledge])
        XCTAssertEqual(all.map(\.name).first, "Order the posts")
        XCTAssertEqual(OrgLight.count(all), "1 to decide \u{00B7} 2 to acknowledge")
        XCTAssertEqual(OrgLight.listed(all).first?.replies.map(\.id), [OrgLight.id("th-1", "\napproval\nap-1")])
        XCTAssertEqual(OrgLight.after(nil, in: all), OrgLight.id("th-1", "\napproval\nap-1"), "Next stops at it")
        XCTAssertEqual(OrgLight.Key.words(.approve), "Go to Approve")
        XCTAssertTrue(OrgLightCard.of(.init(thread: t, boxes: nil, now: Self.now, approvals: [.init(id: "ap-1", name: "Order the posts")])).waits)
    }

    /// Two replies of one Request are one Request: "Reply to thread" stays in the card's three dots.
    func testRequestsAreCountedOnceEach() throws {
        let t = try thread("answered", "read", ["rp-1": "read", "rp-2": "read"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Twice a day."), reply("2", "A2", "09:15", "And in the morning.")),
        ])
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.count, 2)
        XCTAssertEqual(c.requests, 1)
    }

    /// Put aside alone, the card's question keeps its place and its choices, and none of them goes to the one that waits
    /// beside it: his press there would answer the wrong question.
    func testAQuestionPutAsideKeepsItsRowAndItsChoices() throws {
        for ids in [false, true] {
            let t = try questions(ids: ids), aside = OrgThreadItems.snoozing(t, id: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
            let was = OrgLightCard.of(input(t)), now = OrgLightCard.of(input(aside))
            XCTAssertEqual(now.rows.map(\.box.key), was.rows.map(\.box.key))
            XCTAssertEqual(now.rows.map(\.decision), was.rows.map(\.decision))
            XCTAssertEqual(now.rows.map { $0.decision?.options.map(\.label) }, [["Morning", "Evening"], ["Chestnut", "Oak"]])
            XCTAssertEqual(now.rows[0].decision?.asked, .init(id: ids ? "ask-water" : nil, to: .init(re: "tm-1", at: nil, reply: "A1")), "his press names its own question")
            XCTAssertEqual(now.rows[1].state.ended?.undo, .snooze)
            XCTAssertEqual(now.replies(of: aside).map(\.waits), [true, false])
        }
    }

    /// The list of the count names a decision by what it asks where no one titled its Request, else by that title.
    func testAnUntitledDecisionIsNamedByItsQuestion() throws {
        var t = try questions()
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.name), ["Watering the beds", "Which posts to buy"])
        t.requests = nil
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.name), ["Morning or evening?", "Which posts?"])
    }

    /// The card can wait on the older of its questions (the newer one left open beside it): the server names it, and its
    /// choices are that one's alone.
    func testTheChoicesAreThoseOfTheQuestionTheCardNames() throws {
        var t = try questions(ids: true)
        t.ask = "Morning or evening?"
        t.askId = "ask-water"
        t.options = [.init(id: "a", label: "Morning"), .init(id: "b", label: "Evening")]
        let c = OrgLightCard.of(input(t))
        XCTAssertEqual(c.rows.map(\.box.key), ["tm-1", "tm-2"])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Morning", "Evening"], ["Oak", "Chestnut"]])
        XCTAssertEqual(c.rows.map { $0.decision?.cards }, [true, false])
    }

    /// Put aside, a question that says what the card's title says is on the card still.
    func testAQuestionInTheTitlesWordsIsPutAsideWhereItStands() throws {
        let t = try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"], more: #","askId":"ask-posts","options":[{"id":"o1","label":"Oak"}]"#, [
            his("1", "09:00", "Help me plan it.", req: 1,
                reply("1", "A1", "09:05", "Morning or evening?", kind: "ask", more: #","askId":"ask-water","options":["Morning","Evening"]"#),
                reply("2", "A2", "09:15", "The kitchen garden", kind: "ask", more: #","askId":"ask-posts","options":["Oak"]"#)),
        ])
        let aside = OrgThreadItems.snoozing(t, id: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(aside)).rows.map { $0.decision?.options.map(\.label) }, [["Morning", "Evening"], ["Oak"]])
    }

    /// He pressed on the card before: the list draws it as it stood then, and his Snooze of one reply shows on that too.
    func testASnoozeOfAReplyShowsOnACardHePressedOn() throws {
        let t = try two()
        var stays = OrgAckStay.Stays()
        _ = stays.acknowledge(t, ids: ["#1 A1"], card: false, takesAway: false, owes: true, place: "read", at: Self.now)
        stays.puts("th-1", reply: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        let row = try XCTUnwrap(stays.drawn([t]).first)
        XCTAssertEqual(OrgLightCard.of(input(row)).rows[1].state.ended?.undo, .snooze)
        stays.puts("th-1", reply: "rp-2", until: nil, now: "2026-12-23T10:01:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(try XCTUnwrap(stays.drawn([t]).first))).rows[1].state.waits, true)
    }

    func testAnAnsweredQuestionHeSawKeepsItsChoices() throws {
        let t = try thread("working", "wip", ["rp-1": "acknowledged"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask",
                more: #","ask":"Morning or evening?","options":["Morning","Evening"],"acted":{"at":"2026-12-23T09:20:00.000Z","how":"choice","pick":{"label":"Evening"}}"#)),
        ])
        var x = input(t) { $0.visit.asked = ["tm-1\nA1": .init(options: [.init(id: "o1", label: "Morning"), .init(id: "o2", label: "Evening")])] }
        x.place = .init(lines: [], shown: ["tm-1"])
        let c = OrgLightCard.of(x)
        XCTAssertEqual(c.rows.first?.state, .ended(.init(word: "Chose Evening", chosen: "o2")))
        XCTAssertEqual(c.rows.first?.decision?.options.count, 2)
        // Come back later it is folded, and opened it says how it ended.
        x.place = .init(lines: ["tm-1"], shown: [])
        x.visit = .init()
        XCTAssertEqual(OrgLightCard.of(x).past.first?.rows.first?.state.ended?.word, "Chose Evening")
    }

    func testWithNothingToTakeHisWordsAQuestionHasNoKeys() throws {
        let c = OrgLightCard.of(input(try questions(), first: true) { $0.canReply = false })
        XCTAssertFalse(c.rows.contains { $0.state == .decides })
        XCTAssertFalse(c.waits)
    }

    func testAReplyPutAsideSaysUntilWhenAndIsNotFolded() throws {
        let t = OrgThreadItems.snoozing(try two(), id: "rp-1", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.count, 2)
        let ended = try XCTUnwrap(c.rows[0].state.ended)
        XCTAssertTrue(ended.word.hasPrefix("Snoozed until"))
        XCTAssertEqual(ended.undo, .snooze)
        XCTAssertFalse(c.handled)
        let back = OrgThreadItems.snoozing(t, id: "rp-1", until: nil, now: "2026-12-23T10:01:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(back)).replies(of: back).map(\.waits), [true, true])
    }

    func testHisSnoozeOfTheCardGreysEveryReplyThatWaits() throws {
        let c = OrgLightCard.of(input(try two()) { $0.stay.whole = true; $0.stay.snoozed = "Snoozed until today, 6:00 PM"; $0.stay.undoCard = true })
        XCTAssertEqual(c.rows.compactMap(\.state.ended).map(\.undo), [.card, .card])
        XCTAssertNil(c.ack, "a Snooze is no Acknowledge of the card")
    }

    func testAReplyThatHoldsADraftIsNeverFolded() throws {
        let c = OrgLightCard.of(input(try two(read: true), first: true) { $0.visit.drafts = ["tm-1"] })
        XCTAssertEqual(c.rows.map(\.name), ["Watering the beds", "Which posts to buy"])
        XCTAssertTrue(c.past.isEmpty)
    }

    func testTheCardsOwnAcknowledgeIsOneOfTheRepliesThatWait() throws {
        let t = try two(read: true)
        var x = input(t, first: true)
        x.cardAck = true
        XCTAssertEqual(OrgLightCard.of(x).replies(of: t).map(\.box).contains(OrgLightCard.ackKey), true)
        x.stay.whole = true
        x.stay.undoCard = true
        XCTAssertEqual(OrgLightCard.of(x).ack, .ended(.init(word: "Acknowledged", undo: .card)))
    }

    // MARK: A long reply, and the card's own `reply` (as on today's page: OrgThreadItemsTests)

    private func one(_ words: String, more: String) throws -> OrgThread {
        try thread("answered", "read", ["rp-1": "read"], more: more, [his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:30", words))])
    }

    func testALongReplyStandsToItsLastWord() throws {
        let long = OrgThreadItemsTests.long
        for whole in [false, true] {
            let c = OrgLightCard.of(input(try one(long, more: OrgThreadItemsTests.summary(long, at: "09:30", whole: whole))))
            XCTAssertEqual(c.rows.map(\.titled.text), [long], "whole \(whole)")
            XCTAssertTrue(c.past.isEmpty)
            XCTAssertEqual(c.rows.map(\.box.cut), [false])
        }
        // Words no message holds, cut by the list read: the row says so, and the card reads its thread whole.
        var t = try one("Twice a day.", more: OrgThreadItemsTests.summary(long, at: "09:40", whole: false))
        t.status5?.unrecorded = ["description": "read"]
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.box.cut), [false, true])
        var read = try one("Twice a day.", more: OrgThreadItemsTests.summary(long, at: "09:40"))
        read.status5 = t.status5
        XCTAssertEqual(OrgLightCard.of(input(t.filled(from: read))).rows.map(\.titled.text), ["Twice a day.", long])
    }

    func testOldWordsInTheCardsReplyStandNowhereOnIt() throws {
        let c = OrgLightCard.of(input(try one("Mornings only, from today.", more: OrgThreadItemsTests.summary("Twice a day.", at: "09:10"))))
        XCTAssertEqual(c.rows.map(\.titled.text), ["Mornings only, from today."])
        XCTAssertTrue(c.past.isEmpty)
    }

    // MARK: The writing sheet's words

    func testTheSheetNamesTheFirstSentenceHeRepliesTo() {
        XCTAssertEqual(OrgLight.firstSentence("## Watering\n\nTwice a day. Mornings are best."), "Watering")
        XCTAssertEqual(OrgLight.firstSentence("**Twice** a day, 1.5 l each. Mornings are best."), "Twice a day, 1.5 l each.")
        XCTAssertEqual(OrgLight.firstSentence("- one\n- two"), "one")
        XCTAssertEqual(OrgLight.firstSentence("> * *Mornings* are best"), "Mornings are best")
        XCTAssertNil(OrgLight.firstSentence(" \n "))
    }

    func testTheSheetShowsTheQuestionHeAnswers() {
        XCTAssertEqual(OrgLight.question(in: "Oak lasts.\n\nWhich **posts** shall I buy?\n\nI can order today."), "Which posts shall I buy?")
        XCTAssertEqual(OrgLight.question(in: "Oak lasts.\n\nTell me the length."), "Tell me the length.")
        XCTAssertNil(OrgLight.question(in: ""))
    }

    func testSnoozingOneReplyIsAWriteOfItsOwn() throws {
        func json(_ e: OrgThreadEdit) throws -> String {
            let e2 = JSONEncoder(); e2.outputFormatting = .sortedKeys
            return String(decoding: try e2.encode(e.body), as: UTF8.self)
        }
        XCTAssertEqual(try json(.snoozeReply("rp-1", "2026-12-23T18:00:00Z")), #"{"snooze_replies":[{"for":"2026-12-23T18:00:00Z","id":"rp-1"}]}"#)
        XCTAssertEqual(try json(.snoozeReply("rp-1", nil)), #"{"snooze_replies":[{"for":null,"id":"rp-1"}]}"#)
    }
}
