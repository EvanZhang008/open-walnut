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
}
