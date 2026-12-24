import XCTest
@testable import Walnut

/// A reply he has not read keeps a working or waiting card in his sight (experiment
/// threads_reply_is_card, server `hasUnreadReply`, live 2026-12-04): the server draws it in `read`
/// with `stands`, the word its card reads; holding words that say more than that someone is on it
/// have their own Acknowledge (`ack_answers`), and a turn that handed his request on (`handedTo`)
/// says who has it instead of reading as an answer.
final class OrgThreadUnreadReplyTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-04T03:00:00Z")!
    /// Long enough to say more than that someone is on it (server BARE_HOLD_MAX = 120).
    private static let substance = String(repeating: "The test is fixed and merged; production still runs the old build. ", count: 2)

    private func thread(_ json: String) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    /// One working thread, his one message answered by `answer` (a JSON object).
    private func working(answer: String, state: String = "working", extra: String = "", delivery: String = "") throws -> OrgThread {
        try thread(#"{"id":"th-1","title":"T","state":"\#(state)","createdAt":"2026-12-04T01:00:00Z","updatedAt":"2026-12-04T01:21:30Z","messages":[{"id":"tm-1","at":"2026-12-04T01:19:50Z","text":"why is it on?","via":"chat"\#(delivery),"answer":\#(answer)}]\#(extra)}"#)
    }

    private func held(_ text: String, handedTo: String? = nil) -> String {
        #"{"text":"\#(text)","at":"2026-12-04T01:21:30Z","part":true,"interim":true\#(handedTo.map { #","handedTo":\#($0)"# } ?? "")}"#
    }

    func testOnlyAPartWithWordsForHimIsAReplyToRead() {
        typealias A = OrgThreadMessage.Answer
        let at = "2026-12-04T01:21:30Z"
        XCTAssertTrue(OrgThreadEntries.answerForHim(A(text: "short result", at: at, part: true)))
        XCTAssertFalse(OrgThreadEntries.answerForHim(A(text: "short result", at: at)), "an answer written before the switch never counts")
        XCTAssertFalse(OrgThreadEntries.answerForHim(A(text: String(repeating: "x", count: 119), at: at, part: true, interim: true)))
        XCTAssertTrue(OrgThreadEntries.answerForHim(A(text: String(repeating: "x", count: 120), at: at, part: true, interim: true)))
        XCTAssertFalse(OrgThreadEntries.answerForHim(A(text: Self.substance, at: at, part: true, interim: true, handedTo: ["t-a"])),
                       "a row that says it was handed on is never a reply")
        // Characters, not bytes: 60 CJK characters are bare.
        XCTAssertFalse(OrgThreadEntries.answerForHim(A(text: String(repeating: "\u{8FD9}", count: 60), at: at, part: true, interim: true)))
    }

    func testTheServersReadGroupDrawsAWorkingCardForHimReadingWhereItsWorkStands() throws {
        // The live shape (VP thread th-156daa92ef28, 2026-12-04): pending, a 654-character part, read, stands working.
        let t = try working(answer: #"{"text":"\#(Self.substance)","at":"2026-12-04T01:21:30Z","part":true}"#, state: "pending",
                            extra: #","shown":true,"counted":true,"group":"read","stands":"working""#)
        XCTAssertEqual(t.stands, "working")
        XCTAssertEqual(OrgThreadModel.group(t, inView: true, now: Self.now), .read)
        XCTAssertEqual(OrgThreadTriage.tagLabel(t, inView: true, now: Self.now), "WIP", "never Done while the work goes on")
        XCTAssertTrue(OrgThreadModel.sections([t], now: Self.now).open.contains { $0.id == "th-1" })
        // Its answer is an entry with its own Acknowledge: the card at work has none of its own.
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.entries.count, 1)
        XCTAssertTrue(OrgThreadEntries.entryAcknowledges(body.entries[0], thread: t, entries: 1, holding: 0))
        // Read: back with the work in progress at once, the phone's own rule until the next read.
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswer(id: "tm-1", at: "2026-12-04T01:21:30Z")), now: Self.now)
        XCTAssertNil(after.group)
        XCTAssertNil(after.stands)
        XCTAssertEqual(after.shown, false)
        XCTAssertNotEqual(OrgThreadModel.group(after, inView: false, now: Self.now), .read)
        // A server read with a word the phone does not know still draws the card under Done's word.
        let odd = try working(answer: #"{"text":"r","at":"2026-12-04T01:21:30Z","part":true}"#, extra: #","shown":true,"group":"read","stands":"later""#)
        XCTAssertEqual(OrgThreadTriage.tagLabel(odd, inView: true, now: Self.now), OrgThreadModel.Group.read.label)
    }

    func testHoldingWordsWithSubstanceHaveTheirOwnAcknowledgeThatLeavesTheQuestionWaiting() throws {
        let t = try working(answer: held(Self.substance), extra: #","shown":true,"counted":true,"group":"read","stands":"working""#)
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertTrue(body.entries.isEmpty)
        XCTAssertEqual(body.holding.count, 1)
        let h = body.holding[0]
        XCTAssertTrue(OrgThreadEntries.holdAcknowledges(h, thread: t, entries: 0, holding: 1))
        let edit = try XCTUnwrap(OrgThreadEntries.holdAckEdit(h))
        XCTAssertEqual(edit, .ackHeld(id: "tm-1", at: "2026-12-04T01:21:30Z"))
        // The write names that message with the time of its words, as one `ack_answers` item.
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(edit.body)) as? [String: Any]
        XCTAssertEqual(sent?.keys.sorted(), ["ack_answers"])
        XCTAssertEqual(sent?["ack_answers"] as? [[String: String]], [["id": "tm-1", "at": "2026-12-04T01:21:30Z"]])

        let after = OrgThreadModel.optimistic(t, .edit(edit), now: Self.now)
        // Read as of its words, never the tap: the result that replaces them is unread again.
        XCTAssertEqual(after.messages[0].readAt, "2026-12-04T01:21:30Z")
        let left = OrgThreadEntries.body(after, shared: [], now: Self.now)
        XCTAssertEqual(left.holding.count, 1, "the question still waits for its answer")
        XCTAssertFalse(OrgThreadEntries.holdAcknowledges(left.holding[0], thread: after, entries: 0, holding: 1))
        XCTAssertEqual(after.shown, false)
        XCTAssertNil(after.closed)
        // The result that comes later is a reply to read again.
        var later = after
        later.messages[0].answer = .init(text: "the result", at: "2026-12-04T02:00:00Z", part: true)
        XCTAssertEqual(OrgThreadEntries.body(later, shared: [], now: Self.now).entries.map(\.text), ["the result"])
    }

    func testBareHoldingWordsAndWordsAnAgentSentInHisPlaceHaveNoAcknowledge() throws {
        let bare = try working(answer: held("On it, back shortly."))
        let b = OrgThreadEntries.body(bare, shared: [], now: Self.now)
        XCTAssertFalse(OrgThreadEntries.holdAcknowledges(b.holding[0], thread: bare, entries: 0, holding: 1))
        let relayed = try working(answer: held(Self.substance), delivery: #","delivery":{"state":"delivered","by":"mvm0-lead"}"#)
        let r = OrgThreadEntries.body(relayed, shared: [], now: Self.now)
        XCTAssertFalse(OrgThreadEntries.holdAcknowledges(r.holding[0], thread: relayed, entries: 0, holding: 1))
        // A delivery with no writer is his own words (the live shape has none).
        let own = try working(answer: held(Self.substance), delivery: #","delivery":{"state":"delivered","via":"t-x"}"#)
        XCTAssertTrue(OrgThreadEntries.unreadReplyOf(OrgThreadEntries.body(own, shared: [], now: Self.now).holding[0]))
    }

    func testAHandedOnRowSaysWhoHasItAndIsNoAnswer() throws {
        let t = try working(answer: held("Handed to the iOS team.", handedTo: #"["t-a","t-b"]"#))
        let h = try XCTUnwrap(OrgThreadEntries.body(t, shared: [], now: Self.now).holding.first)
        let a = try XCTUnwrap(h.answer)
        XCTAssertEqual(a.handedTo, ["t-a", "t-b"])
        XCTAssertFalse(OrgThreadEntries.holdAcknowledges(h, thread: t, entries: 0, holding: 1))
        let titles: [String: (title: String, working: Bool)] = ["t-a": ("iOS app", true), "t-b": ("Server", false)]
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: a, taskOf: { titles[$0] }), "Waiting for the result from iOS app, Server")
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: a, taskOf: { titles[$0].map { ($0.title, false) } }),
                       "Handed to iOS app, Server, no longer working")
        // A task not loaded here reads by its id, and nobody known stopped.
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: a, taskOf: { _ in nil }), "Waiting for the result from t-a, t-b")
        var none = a
        none.handedTo = []
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: none, taskOf: { _ in nil }), "Waiting for the result")
        // Not handed on: it still waits, "working on it" only on a card at work.
        none.handedTo = nil
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: none, taskOf: { _ in nil }), "Still waiting for its answer \u{00B7} working on it")
        let pending = try working(answer: held("On it."), state: "pending")
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: pending, answer: none, taskOf: { _ in nil }), "Still waiting for its answer")
    }

    func testAHandedToThatIsNotAListOfIdsIsDroppedAndTheThreadStillReads() throws {
        let t = try working(answer: held("Handed on.", handedTo: #""t-a""#))
        XCTAssertNil(t.messages[0].answer?.handedTo)
        XCTAssertEqual(t.messages[0].answer?.text, "Handed on.")
    }

    func testAReplyAfterHisAcknowledgeIsDrawnForHimNotAsAcknowledged() throws {
        // He asked at 00:50 and acknowledged the card at 01:00; the reply to his words came at 01:21
        // (server: a reply written after his Acknowledge is unread too).
        let t = try thread(#"{"id":"th-1","title":"T","state":"pending","createdAt":"2026-12-04T00:40:00Z","updatedAt":"2026-12-04T01:21:30Z","shown":true,"counted":true,"group":"read","stands":"waiting","ackedAt":"2026-12-04T01:00:00Z","messages":[{"id":"tm-1","at":"2026-12-04T00:50:00Z","text":"why is it on?","via":"chat","answer":{"text":"\#(Self.substance)","at":"2026-12-04T01:21:30Z","part":true}}]}"#)
        XCTAssertTrue(OrgThreadModel.isKnown(t))
        XCTAssertEqual(OrgThreadModel.group(t, inView: true, now: Self.now), .read)
        XCTAssertEqual(OrgThreadTriage.tagLabel(t, inView: true, now: Self.now), "Snoozed")
        XCTAssertEqual(OrgThreadEntries.body(t, shared: [], now: Self.now).entries.count, 1, "the reply since is on the card")
        // Without the server's word it stays Acknowledged, as before.
        var plain = t
        plain.group = nil
        XCTAssertEqual(OrgThreadModel.group(plain, inView: true, now: Self.now), .known)
    }

    func testReadingTheResultOfAnAnsweredCardWithAQuestionStillOnHoldingWordsSendsItBackToWork() throws {
        let t = try thread(#"{"id":"th-1","title":"T","state":"answered","shown":true,"createdAt":"2026-12-04T01:00:00Z","updatedAt":"2026-12-04T01:30:00Z","messages":[{"id":"tm-1","at":"2026-12-04T01:00:00Z","text":"q1","via":"chat","readsNothing":true,"answer":{"text":"a1","at":"2026-12-04T01:05:00Z","part":true}},{"id":"tm-2","at":"2026-12-04T01:10:00Z","text":"q2","via":"chat","readsNothing":true,"answer":{"text":"On it.","at":"2026-12-04T01:12:00Z","part":true,"interim":true}}]}"#)
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswer(id: "tm-1", at: "2026-12-04T01:05:00Z")), now: Self.now)
        XCTAssertNil(after.closed, "a question still waits")
        XCTAssertEqual(after.state, "working", "the node owes him (server ackLeavesOwed)")
        XCTAssertEqual(after.shown, false)
    }

    func testReadingAnAnswerOnACardListedForAnotherReasonLeavesItsPlaceToTheServer() throws {
        // A working card shown for being overdue (no `read` group): the phone does not guess it away.
        let t = try working(answer: #"{"text":"r","at":"2026-12-04T01:21:30Z","part":true}"#, extra: #","shown":true,"counted":true"#)
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswer(id: "tm-1", at: "2026-12-04T01:21:30Z")), now: Self.now)
        XCTAssertEqual(after.shown, true)
    }

    func testACardTheServerKeepsForHimNeverFoldsUnderWaiting() throws {
        // `shown` stale (false) beside `read`: the group is the server's word for where it stands.
        let t = try working(answer: #"{"text":"r","at":"2026-12-04T01:21:30Z","part":true}"#, state: "pending",
                            extra: #","shown":false,"group":"read","stands":"working""#)
        let s = OrgThreadModel.sections([t], now: Self.now)
        XCTAssertEqual(s.open.map(\.id), ["th-1"])
        XCTAssertFalse(s.waiting.contains { $0.id == "th-1" })
        XCTAssertFalse(s.working.contains { $0.id == "th-1" })
    }

    func testADeliveryWithAnEmptyWriterIsHisOwnWords() throws {
        let t = try working(answer: held(Self.substance), delivery: #","delivery":{"by":""}"#)
        XCTAssertTrue(OrgThreadEntries.personsReply(t.messages[0]))
    }
}
