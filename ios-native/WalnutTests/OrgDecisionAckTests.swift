import XCTest
@testable import Walnut

/// Acknowledge on a decision that waits for him (`OrgDecisionAck`): what goes and when, what the cards say meanwhile and
/// after, and that the words it goes as are drawn nowhere.
@MainActor
final class OrgDecisionAckTests: XCTestCase {
    private let task = "t-decision-ack", shop = "th-ad0000000001", words = "The library opens at nine."
    private var acks: OrgDecisionAcks { .shared }
    private var card: String { OrgThreadFollowUpDraft.key(nodeId: task, threadId: shop) }
    private var sent: [ChatCardAnswer] = []

    override func setUp() async throws { try knows(true) }
    override func tearDown() async throws {
        for key in acks.stages.keys { acks.undo(key) }
        try knows(false)
        ComposerDrafts.shared.clear(card)
    }

    private func knows(_ on: Bool) throws {
        let json = #"{"config":{},"sendCapabilities":["thread-box-v1"\#(on ? #","decision-ack-v1""# : "")]}"#
        ServerClientSettings.shared.adopt(try JSONDecoder().decode(ServerConfigInfo.self, from: Data(json.utf8)))
    }

    private func until(_ done: () -> Bool) async { for _ in 0..<300 where !done() { try? await Task.sleep(for: .milliseconds(10)) } }

    // MARK: - The words

    func testItsWordsAreKnownBareAndAsATasksAnswerAndNothingElseIs() {
        let t = OrgDecisionAck.text
        XCTAssertTrue(OrgDecisionAck.reads(t))
        XCTAssertTrue(OrgDecisionAck.reads("  \(t.replacingOccurrences(of: ". ", with: ".\n"))\n"))
        XCTAssertTrue(OrgDecisionAck.reads(ActionNeededModel.answerMessage(summary: "Which one: \"a\": b?", words: t)))
        for other in [nil, "", "I acknowledged this question", "Oak. \(t)", "\(t) Oak.", "Answer to \"Which?\": Oak. \(t)"] { XCTAssertFalse(OrgDecisionAck.reads(other), other ?? "nil") }
        XCTAssertEqual(OrgDecisionAck.said(t), "You acknowledged this without choosing.")
        XCTAssertEqual(OrgDecisionAck.said("Oak"), "Oak")
    }

    // MARK: - The wait

    func testUndoInsideTheTimeSendsNothing() async throws {
        let one = OrgDecisionAcks(wait: 0.06)
        var went = 0
        one.press("a") { went += 1 }
        XCTAssertEqual(one.stages["a"], .undoable)
        one.undo("a")
        XCTAssertNil(one.stages["a"])
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(went, 0)
        one.press("a") { went += 1 }
        one.press("a") { went += 10 }
        await until { one.stages["a"] == nil }
        XCTAssertEqual(went, 1, "pressed again it goes once")
    }

    func testLeavingWalnutSendsItAtOnceAndItCanBeTakenBackNoMore() async {
        let one = OrgDecisionAcks(wait: 600)
        var went = 0, comesBack: CheckedContinuation<Void, Never>?
        one.press("a") { went += 1; await withCheckedContinuation { comesBack = $0 } }
        one.suspendForBackground()
        XCTAssertEqual(one.stages["a"], .sending)
        await until { comesBack != nil }
        XCTAssertEqual(went, 1)
        one.undo("a")
        XCTAssertEqual(one.stages["a"], .sending, "it is on its way: nothing takes it back here")
        one.suspendForBackground()
        comesBack?.resume()
        await until { one.stages["a"] == nil }
        XCTAssertEqual(went, 1)
        XCTAssertNil(one.stages["a"])
    }

    func testNoKeyOnAServerThatDoesNotKnowIt() throws {
        XCTAssertNotNil(OrgDecisionAckKeys.of("a") {})
        try knows(false)
        XCTAssertNil(OrgDecisionAckKeys.of("a") {})
    }

    // MARK: - The lighter page

    private func reply(_ id: String, _ at: String, _ ask: String, _ options: String, more: String = "") -> String {
        #"{"id":"rp-\#(id)","name":"A1","at":"2026-12-23T\#(at):00.000Z","text":"\#(ask)","kind":"ask","from":"answer","askId":"ask-\#(id)","ask":"\#(ask)","options":[\#(options)]\#(more)}"#
    }
    private func his(_ id: String, _ at: String, _ text: String, _ req: Int?, _ replies: String = "") -> String {
        #"{"id":"tm-\#(id)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","via":"chat"\#(req.map { #","req":\#($0)"# } ?? ""),"replies":[\#(replies)]}"#
    }
    /// Two questions wait: the card's own (Which posts?) and one before it.
    private func questions(closed: Bool = false) throws -> OrgThread {
        let acted = closed ? #","acted":{"at":"2026-12-23T09:30:00.000Z","how":"close","ended":true}"# : ""
        let json = #"{"id":"th-1","title":"The rose garden","state":"\#(closed ? "answered" : "needs")","one_card":true,"askId":"ask-2","ask":"Which posts?","createdAt":"2026-12-23T08:00:00.000Z","#
            + #""updatedAt":"2026-12-23T09:50:00.000Z","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Chestnut","recommended":true}],"status5":{"thread":"decide","messages":{"rp-1":"decide","rp-2":"\#(closed ? "acknowledged" : "decide")"}},"#
            + #""messages":[\#(his("1", "09:00", "How often?", 1, reply("1", "09:05", "Morning or evening?", #""Morning","Evening""#))),"#
            + #"\#(his("2", "09:10", "And the posts?", 2, reply("2", "09:15", "Which posts?", #""Oak","Chestnut""#, more: acted)))\#(closed ? "," + his("3", "09:30", OrgDecisionAck.text, nil) : "")]}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private func light(_ t: OrgThread, sent: [OrgThreadSent] = [], look: OrgLightCard.Visit = .init(), _ stay: OrgLightCard.Stay = .init()) -> OrgLightCard {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Date(), byReply: true, sent: sent, aside: true)
        return OrgLightCard.of(.init(thread: t, boxes: boxes, now: Date(), sent: sent, visit: look, stay: stay))
    }

    func testOnlyTheQuestionHeAcknowledgedReadsSoFromHisPressOn() throws {
        let t = try questions()
        for (name, at) in [("ask-1", 0), ("ask-2", 1)] {
            for (stage, undo) in [(OrgDecisionAcks.Stage.undoable, OrgLightCard.Undo.decision as OrgLightCard.Undo?), (.sending, nil)] {
                let rows = light(t, OrgLightCard.Stay(acks: [name: stage])).rows
                XCTAssertEqual(rows[at].state, .ended(.init(word: "Acknowledged", undo: undo)))
                XCTAssertEqual(rows[1 - at].state, .decides)
                XCTAssertNotNil(rows[at].decision, "its choices stand where they were")
            }
        }
        XCTAssertEqual(light(t).rows.map(\.state), [.decides, .decides], "taken back, or not sent, both wait")
    }

    func testEachQuestionIsNamedAsWordsForItNameIt() throws {
        let rows = light(try questions()).rows
        let own = try XCTUnwrap(rows[1].decision?.asked), older = try XCTUnwrap(rows[0].decision?.asked)
        XCTAssertEqual(own.press(nil), OrgThreadPress(ask: "ask-2", pick: nil))
        XCTAssertNil(own.to)
        XCTAssertNil(older.press(nil), "one before it goes to the reply that asks it")
        XCTAssertEqual(older.to, .init(re: "tm-1", at: nil, reply: "A1"))
        XCTAssertNotEqual(OrgDecisionAck.name(own, nil), OrgDecisionAck.name(older, nil))
    }

    func testOnceItWentTheCardSaysAcknowledgedAndNeverDrawsItsWords() throws {
        let t = try questions(), row = light(t).rows[1], look = OrgLightCard.Visit()
        // On its way: the row the send keeps is no message of his.
        let going = OrgThreadSent(OrgDecisionAck.text, on: t, ref: nil, says: OrgLightCard.on(row.box, of: t, visit: look.id), now: Date())
        let during = light(t, sent: [going], look: look)
        XCTAssertEqual(during.rows.map { $0.state.ended?.word }, [nil, "Acknowledged"])
        XCTAssertFalse(during.rows.flatMap(\.box.messages).contains { OrgDecisionAck.reads($0.text) })
        XCTAssertEqual(light(t, OrgLightCard.Stay(chose: OrgStatusWords.acknowledged)).rows[1].state, .ended(.init(word: "Acknowledged")))
        // As the server has it then.
        let after = light(try questions(closed: true))
        let all = after.rows + after.past.flatMap(\.rows)
        XCTAssertFalse(all.flatMap(\.box.messages).contains { OrgDecisionAck.reads($0.text) })
        XCTAssertEqual(all.first { $0.box.text == "Which posts?" }?.state.ended?.word, "Acknowledged")
    }

    func testThePhonesOwnGuessClosesThatQuestionAlone() throws {
        let t = try questions(), now = Date()
        let own = OrgThreadModel.optimistic(t, .decisionAck(ask: "ask-2"), now: now)
        XCTAssertEqual(own.messages[1].replies?.list[0].acted?.how, "close")
        XCTAssertNil(own.messages[0].replies?.list[0].acted)
        XCTAssertEqual(own.state, "needs", "another question waits")
        let both = OrgThreadModel.optimistic(OrgThreadModel.optimistic(t, .decisionAck(ask: "ask-1"), now: now), .decisionAck(ask: "ask-2"), now: now)
        XCTAssertEqual(both.state, "answered", "never the agent's turn to work")
        XCTAssertNil(OrgThreadItems.reach(OrgDecisionAck.text, pick: nil, on: t), "it reads nothing else of the Request")
    }

    func testAQuestionAnsweredElsewhereMeanwhileIsClosedNoSecondTime() throws {
        XCTAssertTrue(OrgDecisionAck.waits(.init(id: "ask-2"), on: try questions()))
        XCTAssertTrue(OrgDecisionAck.waits(.init(id: "ask-1", to: .init(re: "tm-1", at: nil, reply: "A1")), on: try questions()))
        XCTAssertFalse(OrgDecisionAck.waits(.init(id: "ask-2"), on: try questions(closed: true)))
    }

    // MARK: - A letter's, and a Board's

    func testALettersAndABoardsQuestionAreClosedTheirOwnWay() {
        let l = OrgThreadHeld.letter(.init(id: "lt-1", task: "t-9", options: [])), c = OrgThreadHeld.choice(.init(board: "t-7", id: "c-1", options: []))
        XCTAssertEqual(l.way(OrgDecisionAck.text, pick: nil), .letterWords(id: "lt-1", text: OrgDecisionAck.text))
        XCTAssertEqual(c.way(OrgDecisionAck.text, pick: nil), .board(owner: "t-7", id: "c-1", option: nil, text: OrgDecisionAck.text))
    }

    func testALetterHeAcknowledgedSaysSoAndOneOnlyAKeySettlesHasNone() throws {
        func letter(_ more: String) throws -> Letter {
            let json = #"{"id":"lt-1","subject":"The counter","type":"action_required","bodyFormat":"markdown","createdAt":1766480000000,"read":true,"pinned":false,"archived":false,"taskRefs":[],"actions":[{"id":"a","label":"Oak"}]\#(more)}"#
            return try JSONDecoder().decode(Letter.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try letter("").takesAck(replyEnds: true))
        XCTAssertFalse(try letter("").takesAck(replyEnds: false), "words written back end none there")
        XCTAssertFalse(try letter(#","sender":{"pluginId":"p"}"#).takesAck(replyEnds: true))
        let closed = try letter(#","thread":[{"from":"human","text":"\#(OrgDecisionAck.text)","at":1766480100000}]"#)
        XCTAssertFalse(closed.takesAck(replyEnds: true))
        XCTAssertEqual(closed.endedWord, "Acknowledged")
    }

    // MARK: - The ask on a task

    func testOnlyADecisionOfATaskHasTheKey() {
        func takes(_ kind: String, board: String? = nil, session: Bool = true) -> Bool {
            ActionNeededModel.takesAck(.init(kind: kind, id: "i", summary: "Which?", board: board), hasSession: session)
        }
        XCTAssertTrue(takes("letter", session: false))
        XCTAssertTrue(takes("ask"))
        XCTAssertFalse(takes("ask", session: false))
        XCTAssertTrue(takes("choice", board: "t-7", session: false))
        for kind in ["approval", "permission", "question"] { XCTAssertFalse(takes(kind), kind) }
        XCTAssertTrue(OrgDecisionAck.reads(ActionNeededModel.sessionMessage(.sessionAnswer, summary: "Which?", text: OrgDecisionAck.text)))
    }

    // MARK: - The chat

    func testItsWordsAreNoBubbleInTheChat() async {
        let said = [OrgDecisionAck.text, "Oak"].enumerated().map { ChatMessage(id: "m\($0)", role: "user", text: $1, createdAt: "2026-12-29T09:00:00.000Z", kind: nil) }
        func rows(_ all: [ChatMessage]) async -> Int {
            await TimelineLayoutActor().buildSnapshot(TimelineInput(messages: all, streaming: false, liveText: "", liveTextTruncated: false, showLoadEarlier: false,
                                                                    width: 390, expandedRowIDs: [], listHidden: false, cards: nil)).rows.count
        }
        let one = await rows([said[1]]), both = await rows(said)
        XCTAssertEqual(both, one)
        XCTAssertGreaterThan(one, 0)
    }

    private func model(_ outcome: OrgThreadsStore.FollowUpOutcome) throws -> ChatCardsModel {
        let json = #"{"id":"\#(shop)","title":"Northwind workshop","state":"needs","one_card":true,"askId":"ask-1","ask":"Which colour do you want?","options":[{"id":"a","label":"Warm white","recommended":true}],"#
            + #""shown":true,"reply":"\#(words)","replyAt":"2026-12-29T09:00:00.000Z","messages":[{"id":"tm-aaaaaa","at":"2026-12-29T08:50:00.000Z","text":"When?","via":"chat","answer":{"text":"\#(words)","at":"2026-12-29T09:00:00.000Z"}}],"#
            + #""createdAt":"2026-12-29T08:50:00.000Z","updatedAt":"2026-12-29T09:05:00.000Z"}"#
        let list = [try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))]
        let store = OrgThreadsStore(taskId: task, threads: list, cache: nil, read: { OrgThreadsRead(threads: list, shownCount: nil) }, tasks: { nil }, askRead: {})
        return ChatCardsModel(taskId: task, sessionId: "s-decision-ack", threads: store) { [weak self] one in
            self?.sent.append(one)
            return outcome
        }
    }
    /// The chat's page as it is drawn now: the question of the card, whether Undo stands there, and the card's foot.
    private func drawn(_ m: ChatCardsModel) throws -> (choice: ChatCardFact.Choice, undo: Bool, foot: TimelineCardFoot) {
        var said = ChatMessage(id: "m", role: "assistant", text: words, createdAt: "2026-12-29T09:00:00.000Z", kind: nil)
        said.thread = ReplyThread(id: shop, title: "Northwind workshop")
        let cards = m.cards(messages: [said], liveText: ""), answer = try XCTUnwrap(cards.facts[shop]?.answers.first { $0.choice != nil })
        let key = TimelineCards.foldKey(shop, answer.key), choice = try XCTUnwrap(answer.choice)
        XCTAssertTrue(cards.acksDecisions)
        return (choice, cards.undoable.contains(key),
                TimelineCardFoot(card: "c", threadId: shop, title: "Northwind workshop", answer: answer.key, line: "", draftKey: OrgThreadFollowUpDraft.boxKey(card: card, box: answer.key),
                                 cardKey: card, said: words, rowAt: nil, asks: choice.word == nil ? choice : nil, key: .none, takesWords: true, stacked: false))
    }

    func testOnACardOfTheChatItGoesWithNoOptionAndNothingHeTyped() async throws {
        let m = try model(.taken)
        ComposerDrafts.shared.setDraft("Only for the workshop", key: card)
        m.act(.ackDecision(try drawn(m).foot))
        var now = try drawn(m)
        XCTAssertEqual(now.choice.word, "Acknowledged")
        XCTAssertTrue(now.undo)
        XCTAssertNil(OrgOptionButtons.taken(now.choice.options, answered: now.choice.word, picked: now.choice.picked), "no option reads as taken")
        // Taken back: nothing went, and it asks as before.
        await m.undo(now.foot)
        now = try drawn(m)
        XCTAssertNil(now.choice.word)
        XCTAssertTrue(sent.isEmpty)

        m.act(.ackDecision(now.foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        let one = try XCTUnwrap(sent.first)
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(one.text, OrgDecisionAck.text)
        XCTAssertEqual(one.asked.press(one.pick), OrgThreadPress(ask: "ask-1", pick: nil))
        XCTAssertTrue(one.images.isEmpty)
        XCTAssertEqual(ComposerDrafts.shared.draft(card), "Only for the workshop")
        XCTAssertNotEqual(one.draftKey, card)
        now = try drawn(m)
        XCTAssertEqual(now.choice.word, "Acknowledged")
        XCTAssertFalse(now.undo, "it went: it cannot be taken back here")
    }

    func testOneThatDidNotGoAsksAgainAndSaysSo() async throws {
        let m = try model(.notSent(nil)), foot = try drawn(m).foot
        m.act(.ackDecision(foot))
        acks.suspendForBackground()
        await until { acks.stages.isEmpty }
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(try drawn(m).choice.word, "it reads as closed")
        XCTAssertEqual(m.notes[foot.foldKey], OrgDecisionAck.notSent)
    }
}
