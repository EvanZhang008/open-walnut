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
    private func questions() throws -> OrgThread {
        try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"],
                   more: #","ask":"Which posts?","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Chestnut","recommended":true}]"#, [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask", more: #","ask":"Morning or evening?","options":["Morning","Evening"]"#)),
            his("2", "09:10", "And the posts?", req: 2, reply("2", "A1", "09:15", "Oak lasts, chestnut is cheap.", kind: "ask", more: #","ask":"Which posts?","options":["Oak","Chestnut"]"#)),
        ])
    }

    private func input(_ t: OrgThread, first: Bool = false, _ change: (inout OrgLightCard.Input) -> Void = { _ in }) -> OrgLightCard.Input {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true)
        var x = OrgLightCard.Input(thread: t, boxes: boxes, now: Self.now)
        change(&x)
        let quiet = OrgLightCard.quiet(x)
        // As `OrgDrawnOpen.draw` has it: drawn first now, or drawn whole from before.
        x.place = .init(lines: first ? quiet : [], shown: Set(((boxes.decision.map { [$0] } ?? []) + boxes.open).map(\.key)))
        return x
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

    func testWhatHeReadBeforeHeCameIsFoldedAtTheFoot() throws {
        let t = try two(read: true), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Which posts to buy"])
        XCTAssertEqual(c.past.map(\.name), ["Watering the beds"])
        XCTAssertNil(c.past[0].outcome, "an Acknowledge is no outcome of its own")
        XCTAssertEqual(c.replies(of: t).map(\.folded), [false, true])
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
        t.messages.append(OrgThreadMessage(id: "tm-3", at: "2026-12-23T09:40:00.000Z", text: "Start on Monday.", via: "follow-up", re: "tm-1", inBox: true))
        let c = OrgLightCard.of(input(t) {
            $0.stay.boxes = ["#1 A1"]; $0.stay.followed = ["#1 A1"]
            $0.visit.said = ["tm-1": "Start on Monday."]; $0.visit.sent = ["tm-1": "Start on Monday."]
        })
        XCTAssertEqual(c.rows[0].state, .ended(.init(word: "Replied", said: "Start on Monday.")))
        XCTAssertFalse(c.rows.contains { $0.state == .words })
        // To the thread they stand as his message, with no reply yet.
        XCTAssertTrue(OrgLightCard.of(input(t)).rows.contains { $0.state == .words })
    }

    func testBothQuestionsOfACardHaveTheirChoices() throws {
        let t = try questions(), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.state), [.decides, .decides])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Morning", "Evening"], ["Chestnut", "Oak"]], "the recommended one first")
        XCTAssertEqual(c.rows.map { $0.decision?.cards }, [false, true])
        XCTAssertEqual(c.rows[0].decision?.answer("Evening"), "Answer to \"Morning or evening?\": Evening")
        XCTAssertEqual(c.rows[1].decision?.answer("Oak"), "Oak")
        XCTAssertEqual(c.replies(of: t).map(\.asks), [.decide(choices: 2), .decide(choices: 2)])
    }

    func testAPickMarksItsRowAndLeavesTheOtherQuestion() throws {
        let t = try questions()
        let own = OrgLightCard.of(input(t) { $0.stay.chose = "Chose Oak"; $0.stay.boxes = [OrgAckStay.decisionBox] })
        XCTAssertEqual(own.rows.map(\.state), [.decides, .ended(.init(word: "Chose Oak", chosen: "o1"))])
        XCTAssertEqual(own.rows[1].decision?.options.count, 2, "its choices stand where they stood")
        let older = OrgLightCard.of(input(t) { $0.visit.picked = ["tm-1": "Evening"] })
        XCTAssertEqual(older.rows.map(\.state), [.ended(.init(word: "Chose Evening", chosen: "Evening")), .decides])
    }

    func testAnAnsweredQuestionHeSawKeepsItsChoices() throws {
        let t = try thread("working", "wip", ["rp-1": "acknowledged"], [
            his("1", "09:00", "How often in the heat?", req: 1, reply("1", "A1", "09:05", "Morning or evening?", kind: "ask",
                more: #","ask":"Morning or evening?","options":["Morning","Evening"],"acted":{"at":"2026-12-23T09:20:00.000Z","how":"choice","pick":{"label":"Evening"}}"#)),
        ])
        var x = input(t) { $0.visit.asked = ["tm-1": .init(options: [.init(id: "o1", label: "Morning"), .init(id: "o2", label: "Evening")])] }
        x.place = .init(lines: [], shown: ["tm-1"])
        let c = OrgLightCard.of(x)
        XCTAssertEqual(c.rows.first?.state, .ended(.init(word: "Chose Evening", chosen: "o2")))
        XCTAssertEqual(c.rows.first?.decision?.options.count, 2)
        // Come back later it is folded, and says how it ended.
        x.place = .init(lines: ["tm-1"], shown: [])
        x.visit = .init()
        XCTAssertEqual(OrgLightCard.of(x).past.first?.outcome, "Chose Evening")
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

    // MARK: The writing sheet's words

    func testTheSheetNamesTheFirstSentenceHeRepliesTo() {
        XCTAssertEqual(OrgLight.firstSentence("## Watering\n\nTwice a day. Mornings are best."), "Watering")
        XCTAssertEqual(OrgLight.firstSentence("**Twice** a day, 1.5 l each. Mornings are best."), "Twice a day, 1.5 l each.")
        XCTAssertEqual(OrgLight.firstSentence("- one\n- two"), "one")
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
