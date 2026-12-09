import XCTest
@testable import Walnut

/// Holding words he can read get their own Acknowledge on the phone (experiment threads_holding_ack,
/// `OrgHoldingAck`), as the server and the web read them (swift-holdack-1207.md rules 1 to 8).
/// 2026-12-08, the user, paraphrased: whatever he is asked to do has a button. A box of a card in For your information with words of the node on it he has not
/// read draws its Acknowledge, never "No answer yet" with nothing to press.
final class OrgHoldingAckTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-08T09:00:00Z")!
    private static let moment = "2026-12-08T06:00:00.000Z"
    /// Holding words that say more than that someone is on it (at least 120 characters).
    private static let held = "Checked the three tomato beds: two were only short of water, the third needs the new soil mix that the garden shop delivers on Thursday."
    private static let bare = "On it, back shortly."

    override func setUp() {
        super.setUp()
        OrgHoldingAck.since = Self.moment
    }

    override func tearDown() {
        OrgHoldingAck.since = nil
        OrgHoldingAck.readFrom = nil
        super.tearDown()
    }

    private func thread(state: String = "working", messages: String) throws -> OrgThread {
        let json = #"{"id":"th-1","title":"T","state":"\#(state)","messages":\#(messages),"createdAt":"2026-12-08T06:30:00Z","updatedAt":"2026-12-08T07:10:00Z"}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func msg(_ id: String, _ at: String, words: String, answerAt: String, part: Bool = true,
                     handedTo: [String]? = nil, filedAt: String? = nil, interim: Bool = true) -> String {
        var a = #"{"text":"\#(words)","at":"\#(answerAt)""#
        if interim { a += #","interim":true"# }
        if part { a += #","part":true"# }
        if let handedTo { a += #","handedTo":[\#(handedTo.map { "\"\($0)\"" }.joined(separator: ","))]"# }
        if let filedAt { a += #","filedAt":"\#(filedAt)""# }
        return #"{"id":"\#(id)","at":"\#(at)","text":"why are the tomato leaves yellow?","via":"chat","answer":\#(a)}}"#
    }

    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now)
    }

    private func foot(_ b: OrgThreadBoxes.Box, state: String) -> String {
        OrgThreadBoxes.foot(b, earlier: false, state: state) { "T(\($0))" }
    }

    // MARK: - When it is in force

    /// The flags alone are not enough: the server's recorded moment is (rule "When it is in force").
    func testInForceOnlyWithItsSwitchesAndTheServersRecordedMoment() {
        let all: Set<String> = ["threads_holding_ack", "threads_card_boxes", "threads_reply_is_card", "threads_reply_tag", "threads_one_matter"]
        let on = { (id: String) in all.contains(id) }
        XCTAssertEqual(OrgHoldingAck.moment(on, onAt: ["threads_holding_ack": Self.moment]), Self.moment)
        XCTAssertNil(OrgHoldingAck.moment(on, onAt: [:]), "no moment: the server has not read the switch yet")
        XCTAssertNil(OrgHoldingAck.moment(on, onAt: ["threads_holding_ack": "soon"]), "only a time is a moment")
        for needed in all {
            XCTAssertNil(OrgHoldingAck.moment({ $0 != needed && all.contains($0) }, onAt: ["threads_holding_ack": Self.moment]), "\(needed) off")
        }
    }

    /// The config read keeps the recorded moments, and drops one that is not a string.
    func testTheConfigReadKeepsTheRecordedMomentsAndDropsANonString() throws {
        let json = #"{"experimental":{"threads_holding_ack":true},"experimental_on":{"threads_holding_ack":"2026-12-04T23:00:00.000Z","other":5}}"#
        let p = try JSONDecoder().decode(ServerConfigInfo.Payload.self, from: Data(json.utf8))
        XCTAssertEqual(p.experimentalOn, ["threads_holding_ack": "2026-12-04T23:00:00.000Z"])
        XCTAssertEqual(p.experimental?["threads_holding_ack"], true)
        let old = try JSONDecoder().decode(ServerConfigInfo.Payload.self, from: Data(#"{"experimental":{}}"#.utf8))
        XCTAssertNil(old.experimentalOn, "an older server says nothing: off")
    }

    /// A read that brings the moment sets the observed one; only the app's own copy hands it to the rules.
    @MainActor
    func testTheSettingsKeepTheMomentAndOnlyTheAppsCopyHandsItToTheRules() async {
        OrgHoldingAck.since = nil
        let on = ["threads_holding_ack", "threads_card_boxes", "threads_reply_is_card", "threads_reply_tag", "threads_one_matter"]
        let defaults = UserDefaults(suiteName: "holding-ack-\(UUID().uuidString)")!
        let s = ServerClientSettings(defaults: defaults, fetch: {
            ServerConfigInfo.ClientSettings(experimental: Dictionary(uniqueKeysWithValues: on.map { ($0, true) }),
                                            experimentalOn: ["threads_holding_ack": Self.moment])
        }, currentServer: { "http://fixture.invalid" })
        XCTAssertNil(s.holdingAckSince)
        await s.refresh()
        XCTAssertEqual(s.holdingAckSince, Self.moment)
        XCTAssertNil(OrgHoldingAck.since, "a copy other than the app's handed the switch to the rules")
    }

    // MARK: - The box

    /// Rules 1 to 3: words he can read on holding words have their own Acknowledge and say "Still working".
    func testHoldingWordsHeCanReadHaveTheirOwnAcknowledgeAndSayStillWorking() throws {
        let t = try thread(messages: "[" + msg("tm-a10001", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z") + "]")
        let b = try XCTUnwrap(boxes(t).open.first)
        XCTAssertEqual(b.kind, .holding)
        XCTAssertEqual(b.ack, OrgThreadAckSeen(id: "tm-a10001", at: "2026-12-08T07:05:00Z"), "the box has no Acknowledge of its own")
        XCTAssertNil(b.seen, "an Acknowledge to press, never a seen mark")
        XCTAssertEqual(foot(b, state: "working"), "Still working \u{00B7} T(2026-12-08T07:05:00Z)")
        XCTAssertEqual(foot(b, state: "pending"), "Still waiting \u{00B7} T(2026-12-08T07:05:00Z)")
        XCTAssertEqual(OrgThreadBoxes.ref(b), OrgThreadBoxes.Ref(re: "tm-a10001", at: "2026-12-08T07:05:00Z"), "its field reads the words as its Acknowledge does")
        XCTAssertTrue(OrgThreadBoxes.inputBoxes(boxes(t)).contains { $0.key == b.key }, "the box has no Follow up field")
    }

    /// A hand-off's words: their Acknowledge, and the time alone under its "Waiting for the result from" line.
    func testAHandOffWithWordsHasItsAcknowledgeAndOnlyItsTimeUnderItsLine() throws {
        let t = try thread(state: "pending", messages: "[" + msg("tm-a10002", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z", handedTo: ["task-pump"]) + "]")
        let b = try XCTUnwrap(boxes(t).open.first)
        XCTAssertNotNil(b.ack)
        XCTAssertEqual(b.handedTo, ["task-pump"])
        XCTAssertEqual(foot(b, state: "pending"), "T(2026-12-08T07:05:00Z)")
        // A hand-off that names no task: "Still waiting".
        let none = try thread(messages: "[" + msg("tm-a10003", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z", handedTo: []) + "]")
        XCTAssertEqual(foot(try XCTUnwrap(boxes(none).open.first), state: "working"), "Still waiting \u{00B7} T(2026-12-08T07:05:00Z)")
    }

    /// The one rule (2026-12-08): words are words. "On it." and holding words with no part have their
    /// Acknowledge; only a box with no words of the node says "No answer yet" (a hand-off with no
    /// words: its line and the time); words filed before the moment read as read.
    func testAnyWordsOfTheNodeHaveTheirAcknowledgeAndOnlyNoWordsSayNoAnswerYet() throws {
        let bare = try thread(messages: "[" + msg("tm-a10004", "2026-12-08T07:00:00Z", words: Self.bare, answerAt: "2026-12-08T07:05:00Z") + "]")
        let b = try XCTUnwrap(boxes(bare).open.first)
        XCTAssertNotNil(b.ack, "short holding words have no Acknowledge")
        XCTAssertEqual(foot(b, state: "working"), "Still working \u{00B7} T(2026-12-08T07:05:00Z)")
        let noPart = try thread(messages: "[" + msg("tm-a10005", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z", part: false) + "]")
        XCTAssertNotNil(try XCTUnwrap(boxes(noPart).open.first).ack, "holding words with no part have no Acknowledge")
        let blank = try thread(messages: "[" + msg("tm-a10010", "2026-12-08T07:00:00Z", words: "  ", answerAt: "2026-12-08T07:05:00Z") + "]")
        let e = try XCTUnwrap(boxes(blank).open.first)
        XCTAssertNil(e.ack, "a box with no words of the node has an Acknowledge")
        XCTAssertEqual(foot(e, state: "working"), "No answer yet \u{00B7} T(2026-12-08T07:00:00Z)")
        let handed = try thread(state: "pending", messages: "[" + msg("tm-a10011", "2026-12-08T07:00:00Z", words: "", answerAt: "2026-12-08T07:05:00Z", handedTo: ["task-pump"]) + "]")
        let h = try XCTUnwrap(boxes(handed).open.first)
        XCTAssertNil(h.ack, "a hand-off with no words has an Acknowledge")
        XCTAssertEqual(foot(h, state: "pending"), "T(2026-12-08T07:05:00Z)", "under a hand-off's line: the time alone")
        let old = try thread(messages: "[" + msg("tm-a10006", "2026-12-08T05:00:00Z", words: Self.held, answerAt: "2026-12-08T05:30:00Z") + "]")
        XCTAssertTrue(OrgThreadEntries.exchanges(old).first?.known == true, "words filed before the switch came on read as read")
        XCTAssertNil(try XCTUnwrap(boxes(old).open.first, "the old question is not drawn").ack, "an old box brings back an Acknowledge")
    }

    /// Rule 7: as instants, the later of the words' time and their filing time.
    func testWordsAreOldByTheLaterOfTheirTimesComparedAsInstants() {
        func answer(_ at: String, filed: String? = nil) -> OrgThreadMessage.Answer {
            OrgThreadMessage.Answer(text: Self.held, at: at, part: true, interim: true, filedAt: filed)
        }
        OrgHoldingAck.since = "2026-12-08T06:00:00Z"
        XCTAssertFalse(OrgHoldingAck.heldBefore(answer("2026-12-08T06:00:00.500Z")), "half a second after is after")
        XCTAssertTrue(OrgHoldingAck.heldBefore(answer("2026-12-08T05:59:59.900Z")))
        XCTAssertFalse(OrgHoldingAck.heldBefore(answer("2026-12-08T05:00:00Z", filed: "2026-12-08T06:10:00Z")), "filed after the moment")
        XCTAssertTrue(OrgHoldingAck.heldBefore(answer("soon")), "a time that does not parse is old")
    }

    /// Off: as before, the seen mark and "No answer yet".
    func testOffReadsAsBefore() throws {
        OrgHoldingAck.since = nil
        let t = try thread(messages: "[" + msg("tm-a10007", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z") + "]")
        let b = try XCTUnwrap(boxes(t).open.first)
        XCTAssertNil(b.ack)
        XCTAssertNotNil(b.seen)
        XCTAssertTrue(foot(b, state: "working").hasPrefix("No answer yet"))
        let handed = try thread(messages: "[" + msg("tm-a10008", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z", handedTo: ["task-pump"]) + "]")
        XCTAssertNil(try XCTUnwrap(boxes(handed).open.first).seen, "a hand-off's row is never for him with the switch off")
    }

    // MARK: - After his Acknowledge

    /// Rule 4: read, the question still owed: Waiting when every owed question went to another task,
    /// Working when the node is on one; never closed.
    func testHisAcknowledgeLeavesTheQuestionOwedInWaitingOrWorking() throws {
        func after(_ state: String, handedTo: [String]?) throws -> OrgThread {
            let t = try thread(state: state, messages: "[" + msg("tm-a10009", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z", handedTo: handedTo) + "]")
            let seen = try XCTUnwrap(boxes(t).open.first?.ack)
            return OrgThreadModel.optimistic(t, .edit(.ackAnswers([seen])), now: Self.now)
        }
        let handed = try after("answered", handedTo: ["task-pump"])
        XCTAssertEqual(handed.state, "pending")
        XCTAssertNil(handed.closed, "his Acknowledge closed a card that still owes him an answer")
        XCTAssertEqual(try after("working", handedTo: ["task-pump"]).state, "pending")
        XCTAssertEqual(try after("answered", handedTo: nil).state, "working")
        // Read as of the words' own time, never the tap's: the result that replaces them is unread again (rule 8).
        XCTAssertEqual(handed.messages.first?.readAt, "2026-12-08T07:05:00Z")
        let working = try after("working", handedTo: nil)
        XCTAssertEqual(working.state, "working")
        XCTAssertNil(working.closed)
        XCTAssertNil(boxes(working).open.first?.ack, "the box keeps its Acknowledge after it was read")
        XCTAssertTrue(foot(try XCTUnwrap(boxes(working).open.first), state: "working").hasPrefix("Still working"), "the box lost its time line")
    }

    // MARK: - Read only by his own act

    /// Holding words with real words, filed from the rule's moment on: only his own act reads them
    /// (server heldForHisAct). Bare holds, words from before the switch or before the rule read as before.
    func testHoldingWordsWithRealWordsAreHisToReadFromTheRulesMoment() {
        func answer(_ text: String, _ at: String, interim: Bool = true, filed: String? = nil) -> OrgThreadMessage.Answer {
            OrgThreadMessage.Answer(text: text, at: at, part: true, interim: interim, filedAt: filed)
        }
        XCTAssertEqual(OrgHoldingAck.readByHimFrom, "2026-12-09T00:00:00.000Z")
        XCTAssertTrue(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-09T00:00:00.000Z")), "from the fixed moment on")
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-08T23:59:59.000Z")), "before the rule's moment")
        XCTAssertTrue(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-08T23:00:00Z", filed: "2026-12-09T01:00:00Z")), "filed after the moment")
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.bare, "2026-12-09T08:00:00Z")), "a bare hold")
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-09T08:00:00Z", interim: false)), "a result")
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(nil))
        // A moment the server recorded for the rule wins over the fixed one.
        OrgHoldingAck.readFrom = "2026-12-10T00:00:00Z"
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-09T08:00:00Z")), "before the recorded moment")
        XCTAssertTrue(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-10T08:00:00Z")))
        OrgHoldingAck.readFrom = nil
        // Words filed before the switch came on: read, whatever the rule's moment.
        OrgHoldingAck.since = "2026-12-09T12:00:00Z"
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-09T08:00:00Z")), "before the switch")
        OrgHoldingAck.since = nil
        XCTAssertFalse(OrgHoldingAck.heldForHisAct(answer(Self.held, "2026-12-09T08:00:00Z")), "the switch off")
    }

    /// The config read keeps the rule's recorded moment; one that is not a time is none.
    func testTheRulesMomentIsTheServersRecordedOneWhenItIsATime() {
        XCTAssertEqual(OrgHoldingAck.readMoment(onAt: ["threads_held_read_by_him": "2026-12-09T03:00:00.000Z"]), "2026-12-09T03:00:00.000Z")
        XCTAssertNil(OrgHoldingAck.readMoment(onAt: ["threads_held_read_by_him": "soon"]))
        XCTAssertNil(OrgHoldingAck.readMoment(onAt: ["threads_holding_ack": Self.moment]))
    }

    /// A later message of his elsewhere, or the node's known mark, never reads such words: the box keeps
    /// its Acknowledge, and his own press on it reads them, on both read paths.
    func testALaterMessageOfHisOrTheNodesMarkNeverReadsThemOnlyHisPressDoes() throws {
        let tomorrow = try XCTUnwrap(WalnutTask.parseISO("2026-12-09T10:00:00Z"))
        let first = msg("tm-a20001", "2026-12-09T07:00:00Z", words: Self.held, answerAt: "2026-12-09T07:05:00Z")
        let later = #"{"id":"tm-a20002","at":"2026-12-09T08:30:00Z","text":"and the peppers?","via":"chat"}"#
        func known(_ t: OrgThread) throws -> (entries: Bool, model: Bool) {
            (try XCTUnwrap(OrgThreadEntries.exchanges(t).first { $0.messages.first?.id == "tm-a20001" }).known,
             try XCTUnwrap(OrgThreadModel.exchanges(t).first { $0.messages.first?.id == "tm-a20001" }).known)
        }
        // A later message of his alone.
        let byLater = try thread(messages: "[" + first + "," + later + "]")
        XCTAssertEqual(try known(byLater).entries, false, "a later message of his read words only he reads")
        XCTAssertEqual(try known(byLater).model, false, "the model's own read took the later message as reading them")
        // The node's known mark alone.
        var byMark = try thread(messages: "[" + first + "]")
        byMark.known = .init(through: "tm-a20001", at: "2026-12-09T09:00:00Z")
        XCTAssertEqual(try known(byMark).entries, false, "the node's mark read words only he reads")
        XCTAssertEqual(try known(byMark).model, false)
        let b = try XCTUnwrap(OrgThreadBoxes.of(byLater, shared: [], decision: false, now: tomorrow).open.first { $0.ack?.id == "tm-a20001" },
                              "the box lost its Acknowledge")
        // Before the rule's moment the same later message reads them, as ever.
        let old = try thread(messages: "[" + msg("tm-a20003", "2026-12-08T07:00:00Z", words: Self.held, answerAt: "2026-12-08T07:05:00Z")
                             + #",{"id":"tm-a20004","at":"2026-12-08T08:30:00Z","text":"and the peppers?","via":"chat"}]"#)
        XCTAssertTrue(try XCTUnwrap(OrgThreadEntries.exchanges(old).first { $0.messages.first?.id == "tm-a20003" }).known)
        // His press on the box reads them, on both paths, the question still owed.
        let pressed = OrgThreadModel.optimistic(byLater, .edit(.ackAnswers([try XCTUnwrap(b.ack)])), now: tomorrow)
        XCTAssertEqual(try known(pressed).entries, true, "his own Acknowledge did not read them")
        XCTAssertEqual(try known(pressed).model, true, "his own Acknowledge did not read them on the model's path")
    }

    /// A read mark reads words only from when he could first see them, the later of their time and
    /// their filing time (server seenFrom); his press marks them as of that moment.
    func testAReadMarkReadsWordsOnlyFromWhenTheyWereFiled() throws {
        let filed = msg("tm-a20005", "2026-12-09T07:00:00Z", words: Self.held, answerAt: "2026-12-09T07:05:00Z", filedAt: "2026-12-09T07:30:00Z")
        let early = filed.replacingOccurrences(of: #""via":"chat""#, with: #""via":"chat","readAt":"2026-12-09T07:10:00Z""#)
        let t = try thread(messages: "[" + early + "]")
        XCTAssertFalse(try XCTUnwrap(OrgThreadEntries.exchanges(t).first).known, "a mark from before the words were filed read them")
        let tomorrow = try XCTUnwrap(WalnutTask.parseISO("2026-12-09T10:00:00Z"))
        let seen = try XCTUnwrap(OrgThreadBoxes.of(t, shared: [], decision: false, now: tomorrow).open.first?.ack)
        let pressed = OrgThreadModel.optimistic(t, .edit(.ackAnswers([seen])), now: tomorrow)
        XCTAssertEqual(pressed.messages.first?.readAt, "2026-12-09T07:30:00Z", "his press marks holding words as of their filing")
        XCTAssertTrue(try XCTUnwrap(OrgThreadEntries.exchanges(pressed).first).known)
    }
}
