import XCTest
@testable import Walnut

/// "One reply is one thing" on the phone: the server's own verdicts on the shared cases
/// (`tests/fixtures/thread-one-thing/cases.json`, pinned on the server by
/// `tests/core/org/thread-one-thing-parity.test.ts`), field for field: which entry the summary is
/// (`reply_of`), whether it is unread, whether an answered card is listed for him, the card's
/// entries, which held questions are still owed, which exchanges are known, and the summary a client
/// is sent beside its earlier note. A rule changed on one side alone fails here or there.
final class OrgThreadOneThingParityTests: XCTestCase {
    private struct Entry: Decodable, Equatable { let kind: String; let key: String; var ackId: String? = nil }
    private struct Drawn: Decodable, Equatable { let reply: String?; let replyEarlier: String? }
    private struct BoxCount: Decodable, Equatable { let open: Int; let earlierNew: Int }
    private struct Seen: Decodable { let id: String; let at: String }
    /// His Acknowledge of what the card draws: the card closes, or stays and goes to `state`.
    private struct Press: Decodable { let seen: [Seen]; let now: String; let closes: Bool; let state: String }
    private struct Expected: Decodable {
        let reply_of: String?
        let summaryUnread: Bool
        let listed: Bool
        let entries: [Entry]
        let heldOpen: [Bool]
        let known: [Bool]
        let drawn: Drawn
        /// The boxed card: its open boxes (the decision box not counted) and the entries behind Earlier he has not read.
        let boxes: BoxCount
        /// His messages still waiting for an answer, by their own times (server answeredUpTo), where a case gives them.
        var asks: [String]? = nil
        var press: Press? = nil
    }
    private struct Case: Decodable { let name: String; let thread: OrgThread; let expected: Expected }
    private struct File: Decodable { let now: String; let cases: [Case] }

    private func file() throws -> File {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/thread-one-thing/cases.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    }

    func testTheSharedCases() throws {
        let f = try file()
        XCTAssertGreaterThanOrEqual(f.cases.count, 22)
        XCTAssertGreaterThanOrEqual(f.cases.filter { $0.expected.press != nil }.count, 7)
        let now = try XCTUnwrap(WalnutTask.parseISO(f.now))
        for c in f.cases {
            var t = c.thread
            // The server marks such words as only acting on another message; the shared cases hold them without the mark.
            for i in t.messages.indices where t.messages[i].text == "thanks" { t.messages[i].reactsTo = .init() }
            let xs = OrgThreadEntries.exchanges(t)
            let e = c.expected
            XCTAssertEqual(OrgThreadEntries.summaryHost(t, xs, sharedToo: true)?.messages.first?.id, e.reply_of, "\(c.name): reply_of")
            XCTAssertEqual(OrgThreadEntries.descriptionUnread(t), e.summaryUnread, "\(c.name): summaryUnread")
            // The phone's listed rule is an answered card's (a card at work is listed by the server's `shown`).
            if t.state == "answered" { XCTAssertEqual(OrgThreadDoneKind.listed(t, shared: [], now: now), e.listed, "\(c.name): listed") }
            let entries = OrgThreadEntries.body(t, shared: [], now: now).entries.map { Entry(kind: $0.kind.rawValue, key: $0.key, ackId: $0.ackId) }
            XCTAssertEqual(entries, e.entries, "\(c.name): entries")
            XCTAssertEqual(t.messages.map { OrgThreadEntries.heldOpen(t, $0) }, e.heldOpen, "\(c.name): heldOpen")
            XCTAssertEqual(xs.map(\.known), e.known, "\(c.name): known")
            let d = OrgThreadEntries.drawnSummary(t)
            XCTAssertEqual(Drawn(reply: d.reply, replyEarlier: d.replyEarlier), e.drawn, "\(c.name): drawn")
            // As the web pins them (tests/web/thread-card-boxes.test.ts): no decision card.
            let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: now)
            XCTAssertEqual(BoxCount(open: b.open.count, earlierNew: b.earlierNew), e.boxes, "\(c.name): boxes")
            XCTAssertEqual(b.open.filter { $0.history && $0.ack == nil }.map(\.key), [], "\(c.name): a replaced summary is never a box with nothing to acknowledge")
            if let asks = e.asks {
                var shown = t
                shown.messages = OrgThreadEntries.cardMessages(t, now: now)
                XCTAssertEqual(OrgThreadBoxes.asks(shown, exchanges: OrgThreadEntries.exchanges(shown)).flatMap { $0.messages.map(\.id) }, asks, "\(c.name): asks")
            }
            if let p = e.press {
                let after = OrgThreadEntries.afterAckAnswers(t, seen: p.seen.map { OrgThreadAckSeen(id: $0.id, at: $0.at) }, now: p.now)
                XCTAssertEqual(after.closed != nil, p.closes, "\(c.name): the press closes the card")
                XCTAssertEqual(after.state, p.state, "\(c.name): the card's state after the press")
                // The card's own Acknowledge as the app sends it, through the app's prediction.
                let pressNow = try XCTUnwrap(WalnutTask.parseISO(p.now))
                let body = OrgThreadEntries.body(t, shared: [], now: pressNow)
                let ack = try XCTUnwrap(OrgThreadEntries.cardAck(body.isEmpty ? nil : body, owes: OrgThreadEntries.owesHim(t, now: pressNow)), "\(c.name): no Acknowledge on the card")
                let drawn = OrgThreadModel.optimistic(t, .edit(ack.edit), now: pressNow)
                XCTAssertEqual(drawn.closed != nil, p.closes, "\(c.name): the card's Acknowledge closes the card")
                XCTAssertEqual(drawn.state, p.state, "\(c.name): the card's state after its Acknowledge")
            }
        }
    }

    private func thread(_ name: String) throws -> OrgThread {
        try XCTUnwrap(file().cases.first { $0.name == name }).thread
    }

    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: false, now: WalnutTask.parseISO("2026-12-05T21:30:00.000Z")!)
    }

    /// The earlier note a write carried is never a box of its own, read or not (2026-12-06, one thing
    /// is one box): it is one entry behind Earlier, after the folded exchanges, with no Acknowledge,
    /// unread while its summary is; the summary's box reads both, and then nothing behind Earlier is
    /// unread. On a closed card it is never unread.
    func testTheCarriedNoteWaitsBehindEarlierUnreadWithItsSummary() throws {
        let t = try thread("a summary that is the answer plus the earlier note a write carried, unread")
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.key), ["tm-0000000c0051"])
        XCTAssertEqual(b.open[0].text, "By the shed now.")
        let note = try XCTUnwrap(b.earlier.last)
        XCTAssertEqual(note.key, OrgThreadBoxes.noteKey)
        XCTAssertTrue(note.history)
        XCTAssertTrue(note.unread)
        XCTAssertNil(note.ack)
        XCTAssertEqual(note.text, "The first plan put the beds along the fence.")
        XCTAssertEqual(note.before, t.replyAt)
        XCTAssertEqual(b.earlierNew, 1)
        // One press on the summary's box reads both: nothing open after it, nothing unread behind Earlier.
        let after = OrgThreadEntries.afterAckAnswer(t, id: "tm-0000000c0051", at: "2026-12-05T10:06:00.000Z", now: "2026-12-05T21:30:00.000Z")
        XCTAssertTrue(boxes(after).open.isEmpty)
        XCTAssertEqual(boxes(after).earlierNew, 0)
        let read = boxes(try thread("a summary that is the answer plus the earlier note a write carried, read"))
        XCTAssertTrue(read.open.isEmpty)
        XCTAssertEqual(read.earlier.last?.key, OrgThreadBoxes.noteKey)
        XCTAssertFalse(read.earlier.last?.unread ?? true)
        XCTAssertNil(read.earlier.last?.ack)
        var closed = t
        closed.closed = OrgThread.Closed(how: "acked", at: "2026-12-05T10:06:00.000Z", by: "human")
        XCTAssertEqual(boxes(closed).earlierNew, 0, "a closed card has nothing unread")
    }

    /// The Earlier row's name for a screen reader (the web's earlierName).
    func testTheEarlierRowSaysWhatIsUnread() {
        XCTAssertEqual(OrgThreadBoxStack.earlierName(1, unread: 1), "Earlier, 1 entry, 1 unread")
        XCTAssertEqual(OrgThreadBoxStack.earlierName(3, unread: 0), "Earlier, 3 entries")
    }

    /// An older summary under a newer answer he has not read is that summary's own box, with its own
    /// Acknowledge (the description's, as of its time), directly before the answer's box.
    func testAnOlderSummaryUnderANewerAnswerIsItsOwnBox() throws {
        let t = try thread("a summary older than the answer, the answer unread")
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.key), ["previous:tm-0000000c0041", "tm-0000000c0041"])
        XCTAssertTrue(b.open[0].history)
        XCTAssertEqual(b.open[0].ack, OrgThreadAckSeen(id: "description", at: "2026-12-04T10:42:00.000Z"))
        XCTAssertEqual(b.open[1].text, "The hose reaches the far row now.")
    }

    /// The server's `reply_of` names the host, whatever a compare of the copies the phone holds says.
    func testTheServersReplyOfNamesTheHost() throws {
        let c = try XCTUnwrap(file().cases.first { $0.expected.reply_of != nil })
        var t = c.thread
        let xs = OrgThreadEntries.exchanges(t)
        let other = try XCTUnwrap(xs.first { $0.answer != nil && $0.messages.first?.id != c.expected.reply_of })
        t.reply_of = other.messages.first?.id
        XCTAssertEqual(OrgThreadEntries.hostOf(t, xs)?.id, other.id)
    }
}
