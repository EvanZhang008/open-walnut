import XCTest
@testable import Walnut

/// Sent words stand on a card from the press on (`OrgThreadSent`): one row, which the thread's own copy takes over
/// once, even when the same words are sent twice. The field empties at Send, so the words must show without a gap.
@MainActor
final class OrgThreadSentTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-26T10:00:00.000Z")!

    /// A question answered and read, one still waiting, then `more`.
    private func thread(_ more: String...) throws -> OrgThread {
        let first = #"{"id":"tm-aaaa01","at":"2026-12-26T09:10:00.000Z","text":"How long a hose?","req":1,"replies":[{"id":"rp-0000000001","name":"A1","at":"2026-12-26T09:12:00.000Z","text":"Twenty metres.","kind":"answer","from":"summary"}]}"#
        let json = #"{"id":"th-1","title":"T","state":"answered","createdAt":"2026-12-26T09:00:00.000Z","updatedAt":"2026-12-26T09:50:00.000Z","messages":[\#(([first] + more).joined(separator: ","))],"status5":{"thread":"read","messages":{"rp-0000000001":"read"}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private func filed(_ id: String, _ text: String, key: String? = nil, extra: String = "") -> String {
        #"{"id":"\#(id)","at":"2026-12-26T10:00:02.000Z","text":"\#(text)","req":2\#(key.map { #","key":"\#($0)""# } ?? "")\#(extra)}"#
    }
    private func boxes(_ t: OrgThread, _ sent: [OrgThreadSent] = []) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(OrgThreadSent.drawn(t, sent), shared: [], decision: false, now: Self.now, byReply: true, sent: sent)
    }

    func testHisWordsStandAtOnceWhereTheFiledMessageWill() throws {
        let before = try thread(), after = try thread(filed("tm-aaaa02", "And for the front?", key: "k-1"))
        var s = OrgThreadSent("And for the front?", on: before, ref: nil, now: Self.now)
        s.key = "k-1"
        let row = try XCTUnwrap(boxes(before, [s]).open.last), own = try XCTUnwrap(boxes(after).open.last)
        XCTAssertEqual(row.messages.map(\.text), ["And for the front?"])
        XCTAssertEqual(row.sending, .sending)
        XCTAssertEqual(row.sending?.word, "Sending")
        XCTAssertEqual(boxes(before, [s]).open.map(\.kind), boxes(after).open.map(\.kind))
        XCTAssertEqual(own.messages.map(\.text), row.messages.map(\.text))
        XCTAssertNil(own.sending)
        XCTAssertNil(OrgThreadBoxes.ref(row), "nothing can be sent on a message the server does not have")
        s.takenAt = Self.now
        XCTAssertEqual(boxes(before, [s]).open.last?.sending, .taken, "taken, not filed yet")
        XCTAssertNil(OrgThreadSent.Stage.taken.word, "it says what any question of his says")
        // On a card that was over it is whole and at work too, never a line that says Acknowledged.
        var over = before
        over.closed = .init(how: "acked", at: "2026-12-26T09:20:00.000Z", by: "human")
        let there = try XCTUnwrap(boxes(over, [s]).open.last)
        XCTAssertEqual(there.messages.map(\.text), ["And for the front?"])
        XCTAssertEqual(OrgKeysBelow.status(there, earlier: false, closed: true), .wip)
    }

    /// Two questions in a row are one box, filed or on their way.
    func testASecondQuestionStandsUnderTheFirst() throws {
        let t = try thread(filed("tm-aaaa02", "And for the front?"))
        let row = try XCTUnwrap(boxes(t, [OrgThreadSent("The blue one?", on: t, ref: nil, now: Self.now)]).open.last)
        XCTAssertEqual(row.messages.map(\.text), ["And for the front?", "The blue one?"])
        XCTAssertEqual(row.key, "tm-aaaa02", "the box he saw keeps its place")
        XCTAssertEqual(OrgThreadBoxes.ref(row)?.re, "tm-aaaa02")
    }

    /// Words sent under an answered question must not stand in the box of the next one, not answered yet.
    func testWordsUnderAnotherQuestionAreABoxOfTheirOwn() throws {
        let hot = filed("tm-aaaa02", "Is it rated for hot water?")
        let own = #"{"id":"tm-aaaa03","at":"2026-12-26T10:00:04.000Z","text":"And for the front?","req":3,"re":"tm-aaaa01","inBox":true,"replyTo":{"id":"rp-0000000001"}}"#
        let before = try thread(hot), after = try thread(hot, own)
        let ref = OrgThreadBoxes.Ref(re: "tm-aaaa01", at: nil, reply: "A1")
        let sent = OrgThreadSent("And for the front?", on: before, ref: ref, now: Self.now)
        for (b, stage) in [(boxes(before, [sent]), OrgThreadSent.Stage?.some(.sending)), (boxes(after), nil)] {
            let two = b.open.suffix(2)
            XCTAssertEqual(two.map { $0.messages.map(\.text) }, [["Is it rated for hot water?"], ["And for the front?"]])
            XCTAssertEqual(two.map(\.kind), [.waiting, .waiting])
            XCTAssertEqual(two.map(\.sending), [nil, stage], "only the one on its way says so")
            XCTAssertEqual(two.last?.asked, two.last?.messages.first?.at, "its own time")
        }
        // "Thanks" there never goes to the other question either, though the server files it as a reaction.
        let thanks = try thread(hot, own.replacingOccurrences(of: #""req":3"#, with: #""reactsTo":{}"#))
        XCTAssertEqual(boxes(thanks).open.first { $0.messages.first?.id == "tm-aaaa02" }?.messages.count, 1)
        // Two in a row under that question are one box, and so are words typed on a question still waiting.
        let again = OrgThreadSent("The blue one?", on: after, ref: ref, now: Self.now)
        XCTAssertEqual(boxes(after, [again]).open.last?.messages.map(\.text), ["And for the front?", "The blue one?"])
        let more = OrgThreadSent("At sixty degrees?", on: before, ref: .init(re: "tm-aaaa02", at: nil), now: Self.now)
        XCTAssertEqual(boxes(before, [more]).open.last?.messages.map(\.text), ["Is it rated for hot water?", "At sixty degrees?"])
        // An older server numbered it with the question before it: the box he wrote in still decides.
        let old = try thread(hot, own.replacingOccurrences(of: #""req":3"#, with: #""req":2"#))
        XCTAssertEqual(boxes(old).open.suffix(2).map(\.messages.count), [1, 1])
    }

    func testItNamesTheReplyHeWroteItOnAndIsTheNewestWhateverThePhonesClockSays() throws {
        let t = try thread()
        let s = OrgThreadSent("Good", on: t, ref: .init(re: "tm-aaaa01", at: nil, reply: "A1"), now: WalnutTask.parseISO("2026-12-26T08:00:00.000Z")!)
        XCTAssertEqual(s.message?.replyTo?.id, "rp-0000000001")
        XCTAssertEqual(s.message?.at, "2026-12-26T09:12:00.000Z")
    }

    /// The row goes once, as the thread's own message comes: by the send's id, never by the words.
    func testTheFiledMessageTakesTheRowsPlaceOnce() throws {
        let before = try thread()
        var a = OrgThreadSent("Yes", on: before, ref: nil, now: Self.now), b = OrgThreadSent("Yes", on: before, ref: nil, now: Self.now)
        a.key = "k-1"
        b.key = "k-2"
        func rows(_ t: OrgThread, live: OrgThread? = nil, _ all: [OrgThreadSent]) -> [String?] {
            OrgThreadSent.standing(all, on: t, live: live ?? t).map(\.filed)
        }
        XCTAssertEqual(rows(before, [a, b]), [nil, nil])
        let one = try thread(filed("tm-aaaa02", "Yes", key: "k-1"))
        XCTAssertEqual(rows(one, [a, b]), ["tm-aaaa02", nil], "the same words sent twice are two messages")
        XCTAssertEqual(rows(before, live: one, [a]), [nil], "read, and not on the card as drawn yet: the row stays")

        // Found once, then moved to another card: no row comes back for it.
        a.filed = "tm-aaaa02"
        XCTAssertEqual(rows(before, live: one, [a]), [nil])
        XCTAssertEqual(rows(before, [a]), [])
        // Drawn there, its words are kept no longer; the row it is drawn in is.
        let first = try XCTUnwrap(a.read(asked: Self.now, live: one, drawn: before)), then = try XCTUnwrap(first.read(asked: Self.now, live: one, drawn: one))
        XCTAssertEqual(first.message?.text, "Yes")
        XCTAssertNil(then.message)
        XCTAssertEqual(OrgThreadSent.drawn(one, [then]).messages.last?.drawnId, a.row)
        XCTAssertEqual(rows(before, live: one, [then]), [], "nothing left to draw on an older copy")
    }

    /// Its row on the card is the one it stood in: the same view, though the server's calls name the message's own id.
    func testTheFiledMessageIsDrawnInTheRowItTookOver() throws {
        let before = try thread(), after = try thread(filed("tm-aaaa02", "And for the front?", key: "k-1"))
        var s = OrgThreadSent("And for the front?", on: before, ref: nil, now: Self.now)
        s.key = "k-1"
        let row = try XCTUnwrap(boxes(before, [s]).open.last)
        let own = try XCTUnwrap(boxes(after, OrgThreadSent.standing([s], on: after, live: after)).open.last)
        XCTAssertEqual(own.drawnId, row.drawnId)
        XCTAssertEqual(own.messages.map(\.drawnId), row.messages.map(\.drawnId))
        XCTAssertEqual(OrgBoxRow.one(own, read: false).id, OrgBoxRow.one(row, read: false).id)
        XCTAssertEqual(own.key, "tm-aaaa02")
        XCTAssertEqual(own.messages.map(\.id), ["tm-aaaa02"])
        XCTAssertEqual(OrgThreadBoxes.ref(own)?.re, "tm-aaaa02")
        XCTAssertEqual(boxes(after).open.last?.drawnId, "tm-aaaa02", "one he did not send from here has its own")
        // He types a Reply in it as its answer comes: the same row, so the same field.
        let answered = try thread(filed("tm-aaaa02", "And for the front?", key: "k-1", extra: #","replies":[{"id":"rp-0000000002","name":"A2","at":"2026-12-26T10:01:00.000Z","text":"Ten metres.","kind":"answer","from":"summary"}]"#))
        let box = try XCTUnwrap(boxes(answered, OrgThreadSent.standing([s], on: answered, live: answered)).open.last)
        XCTAssertEqual(box.kind, .answer)
        XCTAssertEqual(box.text, "Ten metres.")
        XCTAssertEqual(box.drawnId, row.drawnId)
        XCTAssertEqual(box.key, "tm-aaaa02")
    }

    /// A server that keeps no send id on a message: nothing is guessed, and the row goes at the first read begun
    /// after the server took it.
    func testWithNoSendIdNothingIsGuessed() throws {
        let before = try thread(), after = try thread(filed("tm-aaaa02", "Yes"))
        var s = OrgThreadSent("Yes", on: before, ref: nil, now: Self.now)
        XCTAssertNil(s.filedAs(after))
        s.key = "k-1"
        XCTAssertNil(s.filedAs(after))
        XCTAssertTrue(s.waits(read: Self.now), "on its way: no read says anything of it")
        s.takenAt = Self.now
        XCTAssertNil(s.filedAs(after))
        XCTAssertTrue(s.waits(read: Self.now.addingTimeInterval(-1)), "that read began before")
        XCTAssertFalse(s.waits(read: Self.now.addingTimeInterval(1)))
    }

    /// The Mac is away and the server holds it: the row stays, after a restart too, till it is filed or let go.
    func testOneHeldForTheMacStandsTillItIsKnownWhatBecameOfIt() throws {
        HeldSessionSends.eraseAll()
        defer { HeldSessionSends.eraseAll() }
        let t = try thread(), key = OrgThreadFollowUpDraft.key(nodeId: "node-1", threadId: "th-1")
        let row = try XCTUnwrap(OrgThreadSent("Good", on: t, ref: .init(re: "tm-aaaa01", at: nil, reply: "A1"), now: Self.now).message)
        HeldSessionSends.expect(messageId: "k-1", origin: .thread(draftKey: OrgThreadFollowUpDraft.boxKey(card: key, box: "tm-aaaa01"), row: row))
        HeldSessionSends.note(sessionId: "s-1", messageId: "k-1", text: "Good", pictures: false)
        let kept = try XCTUnwrap(HeldSessionSends.all().first)
        guard case .thread(let draft, let again?)? = kept.origin else { return XCTFail("the row is not kept") }
        XCTAssertEqual(again, row, "with the message he wrote it on")
        XCTAssertEqual(OrgThreadFollowUpDraft.threadId(of: draft, nodeId: "node-1"), "th-1")
        XCTAssertNil(OrgThreadFollowUpDraft.threadId(of: draft, nodeId: "node-2"))
        let s = OrgThreadSent(held: again, key: kept.messageId)
        XCTAssertEqual(boxes(t, [s]).open.last?.sending?.word, "Waiting for your Mac")
        XCTAssertTrue(s.waits(read: Self.now.addingTimeInterval(9_000)))
        // Known by what the queue says of it, no read needed.
        XCTAssertEqual(OrgThreadSent.settled([s], key: "k-1", delivered: false, now: Self.now), [], "let go: its words are in the field again")
        XCTAssertEqual(OrgThreadSent.settled([s], key: "k-2", delivered: false, now: Self.now), [s])
        XCTAssertEqual(OrgThreadSent.settled([s], key: "k-1", delivered: true, now: Self.now).map(\.stage), [.taken], "the next read has it")
        XCTAssertEqual(s.filedAs(try thread(filed("tm-aaaa02", "Good", key: "k-1"))), "tm-aaaa02")
    }

    /// A record an earlier version kept has no row.
    func testARecordWithNoRowStillReads() throws {
        let old = try JSONDecoder().decode(HeldSessionSends.Origin.self, from: Data(#"{"thread":{"draftKey":"k"}}"#.utf8))
        XCTAssertEqual(old, .thread(draftKey: "k"))
    }

    /// Queued, Walnut ended before its field let go of the words, and he sends them again: the same send, one row.
    func testTheSameSendTriedAgainIsTheRowThatStandsForIt() throws {
        let t = try thread()
        let old = OrgThreadSent(held: try XCTUnwrap(OrgThreadSent("Good", on: t, ref: nil, now: Self.now).message), key: "k-1")
        let again = OrgThreadSent("Good", on: t, ref: nil, now: Self.now)
        let same = OrgThreadSent.named([old, again], row: again.row, key: "k-1")
        XCTAssertEqual(same.row, old.row)
        XCTAssertEqual(same.all.map(\.row), [old.row])
        XCTAssertEqual(same.all.map(\.stage), [.sending])
        let other = OrgThreadSent.named([old, again], row: again.row, key: "k-2")
        XCTAssertEqual(other.row, again.row)
        XCTAssertEqual(other.all.map(\.key), ["k-1", "k-2"])
        XCTAssertNil(OrgThreadSent.named([old], row: nil, key: "k-1").row, "an option he pressed has none")
    }

    /// The log leaves the phone: which field and which message, never what he wrote.
    func testTheLogOfAHeldSendHasNoneOfHisWords() throws {
        let row = try XCTUnwrap(OrgThreadSent("The seed list is under the pot", on: try thread(), ref: nil, now: Self.now).message)
        XCTAssertEqual(HeldSessionSends.Origin.thread(draftKey: "thread-follow-up:n/th-1", row: row).logged, "thread-follow-up:n/th-1")
        XCTAssertEqual(HeldSessionSends.Origin.talk.logged, "talk")
    }

    /// He types in the card's field and presses an option that takes none of it: that field is not the one sending.
    func testOnlyTheFieldWhoseWordsGoIsSending() {
        let sends = OrgThreadFollowUpSends()
        XCTAssertTrue(sends.begin("card", from: nil))
        XCTAssertFalse(sends.takes("card", of: "card"), "an option alone")
        XCTAssertFalse(sends.begin("card", from: "card"), "one at a time for a card")
        XCTAssertFalse(sends.takes("card", of: "card"))
        sends.end("card")
        XCTAssertTrue(sends.begin("card", from: "card"))
        XCTAssertTrue(sends.takes("card", of: "card"))
        sends.end("card")
        XCTAssertFalse(sends.takes("card", of: "card"))
    }

    /// The words leave their field once, at the receipt; its owner's answer after it finds nothing left to do.
    func testWhatWentLeavesItsDraftOnce() {
        let drafts = ComposerDrafts.shared, key = "sent-\(UUID().uuidString)"
        var settled = 0
        drafts.sends(key) { settled += 1 }
        drafts.taken(key)
        drafts.taken(key)
        XCTAssertEqual(settled, 1)
        drafts.sends(key) { settled += 1 }
        drafts.sends(key, whenTaken: nil)
        drafts.taken(key)
        XCTAssertEqual(settled, 1, "not taken: the words stay")
    }
}
