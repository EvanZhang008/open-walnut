import XCTest
@testable import Walnut

/// "The reply is the card" on the phone (experiment threads_reply_is_card): the port of the
/// server's `exchangesOf` read rules and `cardEntriesOf`, the per-answer Acknowledge and its write
/// (`OrgThreadEntries`). 2026-12-03, the user: q1, q2, q3 typed apart show a1, a2, a3, each to
/// acknowledge on its own, and the description is the answer's own words.
final class OrgThreadEntriesTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-03T12:00:00Z")!

    private func thread(state: String = "answered", messages: String, extra: String = "") throws -> OrgThread {
        let json = #"{"id":"th-1","title":"T","state":"\#(state)","messages":\#(messages),"createdAt":"2026-12-03T08:00:00Z","updatedAt":"2026-12-03T09:10:00Z"\#(extra)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    /// One message of his at `at`, with its answer `a` at `aAt` when given.
    private func msg(_ id: String, _ at: String, _ text: String = "question", answer: (String, String)? = nil,
                     readsNothing: Bool = false, readAt: String? = nil, interim: Bool = false, part: Bool = false) -> String {
        var s = #"{"id":"\#(id)","at":"\#(at)","text":"\#(text)","via":"chat""#
        if readsNothing { s += #","readsNothing":true"# }
        if let readAt { s += #","readAt":"\#(readAt)""# }
        if let (words, aAt) = answer {
            s += #","answer":{"text":"\#(words)","at":"\#(aAt)"\#(interim ? #","interim":true"# : "")\#(part ? #","part":true"# : "")}"#
        }
        return s + "}"
    }

    private func list(_ ms: String...) -> String { "[" + ms.joined(separator: ",") + "]" }

    /// q1, q2, q3 typed apart, a minute between them; each answered on its own.
    private func threeApart(readsNothing: Bool) -> String {
        list(msg("tm-1", "2026-12-03T09:00:00Z", "q1", answer: ("a1", "2026-12-03T09:00:30Z")),
             msg("tm-2", "2026-12-03T09:02:00Z", "q2", answer: ("a2", "2026-12-03T09:02:30Z"), readsNothing: readsNothing),
             msg("tm-3", "2026-12-03T09:04:00Z", "q3", answer: ("a3", "2026-12-03T09:04:30Z"), readsNothing: readsNothing))
    }

    func testThreeQuestionsAskedApartGiveThreeUnreadEntriesEachWithItsOwnKey() throws {
        let t = try thread(state: "working", messages: threeApart(readsNothing: true))
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.entries.map(\.text), ["a1", "a2", "a3"])
        XCTAssertEqual(body.entries.compactMap(\.ackId), ["tm-1", "tm-2", "tm-3"])
        // A card still at work has no Acknowledge of its own: every answer has its key.
        for e in body.entries {
            XCTAssertTrue(OrgThreadEntries.entryAcknowledges(e, thread: t, entries: 3, holding: 0))
        }
        // Without the mark the next message reads the answer before it, as before: only a3 is news.
        let plain = try thread(state: "working", messages: threeApart(readsNothing: false))
        XCTAssertEqual(OrgThreadEntries.body(plain, shared: [], now: Self.now).entries.map(\.text), ["a3"])
    }

    func testAMessageThatReadsNothingDoesNotReadTheAnswersBeforeIt() throws {
        func unread(_ readsNothing: Bool) throws -> Int {
            let t = try thread(messages: list(
                msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z")),
                msg("tm-2", "2026-12-03T09:05:00Z", "and also this", readsNothing: readsNothing)))
            return OrgThreadModel.unread(t, replyIsCard: true).count
        }
        XCTAssertEqual(try unread(true), 1)
        XCTAssertEqual(try unread(false), 0)
        // A message joined only for its timing is no reaction either way.
        let joined = try thread(messages: #"[{"id":"tm-1","at":"2026-12-03T09:00:00Z","text":"q","answer":{"text":"a1","at":"2026-12-03T09:00:30Z"}},{"id":"tm-2","at":"2026-12-03T09:05:00Z","text":"x","joined":"recent"}]"#)
        XCTAssertEqual(OrgThreadModel.unread(joined, replyIsCard: true).count, 1)
    }

    func testReadAtAfterTheAnswerReadsItAndBeforeItDoesNot() throws {
        let read = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z"), readAt: "2026-12-03T09:01:00Z"),
            msg("tm-2", "2026-12-03T09:02:00Z", answer: ("a2", "2026-12-03T09:02:30Z"), readsNothing: true)))
        XCTAssertEqual(OrgThreadEntries.body(read, shared: [], now: Self.now).entries.map(\.text), ["a2"])
        let early = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z"), readAt: "2026-12-03T09:00:10Z")))
        XCTAssertEqual(OrgThreadEntries.body(early, shared: [], now: Self.now).entries.map(\.text), ["a1"])
    }

    func testAMessageSecondsAfterALongAnswerHasNotReadIt() throws {
        let long = String(repeating: "word ", count: 120) // 600 characters: 24 s to read
        let quick = try thread(messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", answer: (long, "2026-12-03T09:00:30Z")),
            msg("tm-2", "2026-12-03T09:00:40Z", "next")))
        XCTAssertEqual(OrgThreadModel.unread(quick, replyIsCard: true).count, 1)
        // The same message after he could have read it does read it.
        let slow = try thread(messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", answer: (long, "2026-12-03T09:00:30Z")),
            msg("tm-2", "2026-12-03T09:01:30Z", "next")))
        XCTAssertEqual(OrgThreadModel.unread(slow, replyIsCard: true).count, 0)
        XCTAssertEqual(OrgThreadEntries.readMs("ab"), 2000)
        XCTAssertEqual(OrgThreadEntries.readMs(long), 24000)
    }

    func testAnInterimAnswerIsAHoldingRowWithNoAcknowledge() throws {
        let t = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", "q1", answer: ("a1 whole", "2026-12-03T09:00:30Z")),
            msg("tm-2", "2026-12-03T09:02:00Z", "q2", answer: ("on it", "2026-12-03T09:02:30Z"), readsNothing: true, interim: true)))
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.entries.map(\.text), ["a1 whole"])
        XCTAssertEqual(body.holding.map(\.id), ["tm-2"])
        // Holding words are never an unread answer.
        XCTAssertEqual(OrgThreadModel.unread(t, replyIsCard: true).map(\.id), ["tm-1"])
        // The answer beside it keeps its own key (the card's would close the card), even on an answered card.
        var answered = t
        answered.state = "answered"
        XCTAssertTrue(OrgThreadEntries.entryAcknowledges(body.entries[0], thread: answered, entries: 1, holding: 1))
        // Only holding words: no entry at all.
        let only = try thread(state: "answered", messages: list(msg("tm-1", "2026-12-03T09:00:00Z", answer: ("on it", "2026-12-03T09:00:30Z"), interim: true)))
        let b = OrgThreadEntries.body(only, shared: [], now: Self.now)
        XCTAssertTrue(b.entries.isEmpty)
        XCTAssertEqual(b.holding.count, 1)
    }

    func testTheAckAnswerBodyNamesTheMessageAndTheAnswersTimeAsDrawn() throws {
        let t = try thread(state: "working", messages: threeApart(readsNothing: true))
        let entry = try XCTUnwrap(OrgThreadEntries.body(t, shared: [], now: Self.now).entries.last)
        let edit = try XCTUnwrap(OrgThreadEntries.ackEdit(entry))
        XCTAssertEqual(edit, .ackAnswer(id: "tm-3", at: "2026-12-03T09:04:30Z"))
        let data = try JSONEncoder().encode(edit.body)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(json, ["ack_answer": "tm-3", "ack_answer_at": "2026-12-03T09:04:30Z"])
        // Its own write: no notice of where a card went while it stays, none of the card's own key.
        XCTAssertNotEqual(edit, .acknowledge)
    }

    func testAnOptimisticAckMarksOnlyThatExchangeRead() throws {
        var t = try thread(state: "working", messages: threeApart(readsNothing: true), extra: #","group":"working""#)
        t.shown = true
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswer(id: "tm-2", at: "2026-12-03T09:02:30Z")), now: Self.now)
        XCTAssertEqual(after.messages.map { $0.readAt != nil }, [false, true, false])
        XCTAssertEqual(OrgThreadEntries.body(after, shared: [], now: Self.now).entries.map(\.text), ["a1", "a3"])
        XCTAssertNil(after.group)
        XCTAssertNil(after.closed)
        XCTAssertEqual(after.shown, true)
        // The last one read on an answered card closes it, as the server does.
        var done = try thread(state: "answered", messages: list(msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z"))))
        done.shown = true
        let closed = OrgThreadModel.optimistic(done, .edit(.ackAnswer(id: "tm-1", at: "2026-12-03T09:00:30Z")), now: Self.now)
        XCTAssertEqual(closed.closed?.how, "acked")
        XCTAssertEqual(closed.shown, false)
        // Still at work: it stays open though nothing is left to read.
        var working = done
        working.state = "working"
        XCTAssertNil(OrgThreadModel.optimistic(working, .edit(.ackAnswer(id: "tm-1", at: "2026-12-03T09:00:30Z")), now: Self.now).closed)
    }

    func testSwitchOffReadsExactlyAsBefore() throws {
        // readsNothing and readAt change nothing: a later message of his is the old rule's reaction.
        let t = try thread(messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z")),
            msg("tm-2", "2026-12-03T09:05:00Z", "and also this", readsNothing: true)))
        XCTAssertEqual(OrgThreadModel.exchanges(t).map(\.known), [true, false])
        XCTAssertEqual(OrgThreadModel.exchanges(t, replyIsCard: true).map(\.known), [false, false])
        XCTAssertEqual(OrgThreadModel.exchanges(t), OrgThreadModel.exchanges(t, replyIsCard: false))
        // A holding answer is an answer to the old rule.
        let held = try thread(messages: list(msg("tm-1", "2026-12-03T09:00:00Z", answer: ("on it", "2026-12-03T09:00:30Z"), interim: true)))
        XCTAssertEqual(OrgThreadModel.unread(held).count, 1)
        XCTAssertEqual(OrgThreadModel.unread(held, replyIsCard: true).count, 0)
    }

    func testInForceNeedsTheExperimentAndTheOnesItNeeds() {
        XCTAssertFalse(OrgThreadEntries.inForce { _ in false })
        XCTAssertFalse(OrgThreadEntries.inForce { $0 == "threads_reply_is_card" })
        XCTAssertTrue(OrgThreadEntries.inForce { ["threads_reply_is_card", "threads_reply_tag", "threads_one_matter"].contains($0) })
    }

    func testTheDescriptionIsTheAnswersOwnWords() throws {
        let whole = "Part one for this thread.\\n\\nPart two for another thread."
        let json = #"{"id":"th-1","title":"T","state":"answered","reply":"Part one for this thread.","replyIs":"reply","latest":"Part one is done","latest_at":"2026-12-03T09:00:31Z","replyAt":"2026-12-03T09:00:30Z","messages":[{"id":"tm-1","at":"2026-12-03T09:00:00Z","text":"q","answer":{"text":"\#(whole)","at":"2026-12-03T09:00:30Z","part":true}}],"createdAt":"2026-12-03T08:00:00Z","updatedAt":"2026-12-03T09:10:00Z"}"#
        let t = try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
        XCTAssertEqual(t.replyIs, "reply")
        XCTAssertEqual(t.messages.first?.answer?.part, true)
        let entries = OrgThreadEntries.body(t, shared: [], now: Self.now).entries
        XCTAssertEqual(entries.count, 1)
        XCTAssertEqual(entries[0].text, "Part one for this thread.")
        XCTAssertTrue(entries[0].described)
        XCTAssertEqual(OrgThreadEntries.latestLine(t), "Part one is done")
        // A latest line written before the description is not shown.
        var older = t
        older.latest_at = "2026-12-03T09:00:00Z"
        XCTAssertNil(OrgThreadEntries.latestLine(older))
    }

    func testTheDescriptionAndItsEarlierNoteReadLikeTheServers() {
        XCTAssertEqual(OrgThreadEntries.replyKeyOf(nil), "811c9dc5")
        XCTAssertEqual(OrgThreadEntries.replyKeyOf("a"), "e40c292c")
        let (head, note) = OrgThreadEntries.splitEarlier("New words.\n\n**Earlier on this card:** the old result")
        XCTAssertEqual(head, "New words.")
        XCTAssertEqual(note, "the old result")
        XCTAssertEqual(OrgThreadEntries.splitEarlier("Just words.").note, nil)
        // The whole and the note count only beside the `reply` they were written with.
        var t = try? JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"a","title":"T","state":"answered","reply":"head…","replyWhole":"head and the rest","messages":[],"createdAt":"x","updatedAt":"x"}"#.utf8))
        XCTAssertEqual(t.map(OrgThreadEntries.descriptionOf), "head\u{2026}")
        t?.replyKey = OrgThreadEntries.replyKeyOf("head\u{2026}")
        XCTAssertEqual(t.map(OrgThreadEntries.descriptionOf), "head and the rest")
    }
}
