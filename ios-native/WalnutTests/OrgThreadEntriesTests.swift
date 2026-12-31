import XCTest
@testable import Walnut

/// "The reply is the card" on the phone (experiment threads_reply_is_card): the port of the
/// server's `exchangesOf` read rules and `cardEntriesOf`, the per-answer Acknowledge and its write
/// (`OrgThreadEntries`). Questions sent separately each show their own answer, acknowledged
/// one by one, and the description is taken verbatim from the answer.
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
        // Nor does a message of his read the answer before it where the server says nothing of that.
        let plain = try thread(state: "working", messages: threeApart(readsNothing: false))
        XCTAssertEqual(OrgThreadEntries.body(plain, shared: [], now: Self.now).entries.map(\.text), ["a1", "a2", "a3"])
    }

    /// Read is what a record says. That he wrote later says nothing of what he read, whatever the time between and however short the words.
    func testHisLaterWordsReadNoAnswerBeforeThem() throws {
        for readsNothing in [true, false] {
            for later in ["2026-12-03T09:00:31Z", "2026-12-03T09:05:00Z", "2026-12-20T09:00:00Z"] {
                let t = try thread(messages: list(
                    msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z")),
                    msg("tm-2", later, "and also this", readsNothing: readsNothing)))
                XCTAssertEqual(OrgThreadModel.unread(t).map(\.id), ["tm-1"], later)
            }
        }
        // Nor does it read the first post.
        let opened = #","opener":{"text":"The gate is shut.","at":"2026-12-03T08:30:00Z","from":"task","by":"task:lead"}"#
        let t = try thread(messages: list(msg("tm-1", "2026-12-03T09:00:00Z", "ok")), extra: opened)
        XCTAssertEqual(OrgThreadModel.exchanges(t).map(\.known), [false, false])
    }

    /// Each record that reads an answer, and what an older server leaves out: not seen.
    func testOnlyARecordReadsAnAnswer() throws {
        func known(_ extra: String, readAt: String? = nil) throws -> Bool? {
            try OrgThreadModel.exchanges(thread(messages: list(msg("tm-1", "2026-12-03T09:00:00Z", answer: ("a1", "2026-12-03T09:00:30Z"), readAt: readAt)), extra: extra)).first?.known
        }
        XCTAssertEqual(try known(""), false, "an older server says nothing")
        XCTAssertEqual(try known("", readAt: "2026-12-03T09:01:00Z"), true)
        XCTAssertEqual(try known(#","ackedAt":"2026-12-03T09:01:00Z""#), true)
        XCTAssertEqual(try known(#","ackedAt":"2026-12-03T09:00:00Z""#), false, "acknowledged before the answer came")
        XCTAssertEqual(try known(#","known":{"through":"tm-1","at":"2026-12-03T09:01:00Z"}"#), true)
        XCTAssertEqual(try known(#","closed":{"how":"acked","at":"2026-12-03T09:01:00Z","by":"human"}"#), true)
        XCTAssertEqual(try known(#","closed":{"how":"done","at":"2026-12-03T09:01:00Z","by":"node"}"#), false)
    }

    /// The first post: read by its own mark, his Acknowledge after it, or his answer to what it asks.
    func testOnlyARecordReadsTheFirstPost() throws {
        func known(_ extra: String = "", replies: String = "") throws -> Bool? {
            let opener = #","opener":{"text":"Oak or pine?","at":"2026-12-03T08:30:00Z","from":"task","by":"task:lead"\#(replies)}"#
            return try OrgThreadModel.exchanges(thread(messages: "[]", extra: opener + extra)).first?.known
        }
        func ask(_ acted: String) -> String {
            #","replies":[{"id":"rp-1","name":"A1","at":"2026-12-03T08:30:00Z","text":"Oak or pine?","kind":"ask"\#(acted)}]"#
        }
        XCTAssertEqual(try known(), false)
        XCTAssertEqual(try known(#","entriesRead":{"opener":"2026-12-03T08:30:00Z"}"#), true)
        XCTAssertEqual(try known(#","ackedAt":"2026-12-03T08:40:00Z""#), true)
        XCTAssertEqual(try known(replies: ask("")), false)
        XCTAssertEqual(try known(replies: ask(#","acted":{"how":"choice","at":"2026-12-03T08:40:00Z"}"#)), true)
    }

    /// The summary: read by its own mark or his press after it, never by words he wrote later.
    func testOnlyARecordReadsTheSummary() throws {
        func unread(_ extra: String = "") throws -> Bool {
            let summary = #","reply":"The beds are planted.","replyAt":"2026-12-03T09:00:00Z""#
            return OrgThreadEntries.descriptionUnread(try thread(messages: list(msg("tm-1", "2026-12-03T09:30:00Z", "and the hedge?")), extra: summary + extra))
        }
        XCTAssertTrue(try unread())
        XCTAssertFalse(try unread(#","ackedAt":"2026-12-03T09:10:00Z""#))
        XCTAssertFalse(try unread(#","known":{"through":"tm-1","at":"2026-12-03T09:10:00Z","by":"human"}"#))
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

    func testAnInterimAnswerIsAHoldingRowWithNoAcknowledge() throws {
        let t = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-03T09:00:00Z", "q1", answer: ("a1 whole", "2026-12-03T09:00:30Z")),
            msg("tm-2", "2026-12-03T09:02:00Z", "q2", answer: ("on it", "2026-12-03T09:02:30Z"), readsNothing: true, interim: true)))
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.entries.map(\.text), ["a1 whole"])
        XCTAssertEqual(body.holding.map(\.id), ["tm-2"])
        // Holding words are never an unread answer.
        XCTAssertEqual(OrgThreadModel.unread(t).map(\.id), ["tm-1"])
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
