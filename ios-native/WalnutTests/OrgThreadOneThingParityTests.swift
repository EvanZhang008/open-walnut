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
    private struct Expected: Decodable {
        let reply_of: String?
        let summaryUnread: Bool
        let listed: Bool
        let entries: [Entry]
        let heldOpen: [Bool]
        let known: [Bool]
        let drawn: Drawn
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
        XCTAssertGreaterThanOrEqual(f.cases.count, 15)
        let now = try XCTUnwrap(WalnutTask.parseISO(f.now))
        for c in f.cases {
            let t = c.thread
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
        }
    }

    private func thread(_ name: String) throws -> OrgThread {
        try XCTUnwrap(file().cases.first { $0.name == name }).thread
    }

    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: false, now: WalnutTask.parseISO("2026-12-05T21:30:00.000Z")!)
    }

    /// The earlier note a write carried is never inside a box: unread, its own box directly before
    /// its summary's (the answer's box the summary is), with no Acknowledge and leaving with that box;
    /// read, one entry behind Earlier, after the folded exchanges.
    func testTheCarriedNoteIsItsOwnBoxBeforeItsSummarysAndLeavesWithIt() throws {
        let t = try thread("a summary that is the answer plus the earlier note a write carried, unread")
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.key), [OrgThreadBoxes.noteKey, "tm-0000000c0051"])
        let note = b.open[0]
        XCTAssertTrue(note.history)
        XCTAssertNil(note.ack)
        XCTAssertEqual(note.text, "The first plan put the beds along the fence.")
        XCTAssertEqual(note.before, t.replyAt)
        XCTAssertEqual(note.leavesWith, b.open[1].ack?.id)
        XCTAssertEqual(b.open[1].text, "By the shed now.")
        // One press on the summary's box reads both: neither is open after it, the note goes behind Earlier.
        let after = OrgThreadEntries.afterAckAnswer(t, id: "tm-0000000c0051", at: "2026-12-05T10:06:00.000Z", now: "2026-12-05T21:30:00.000Z")
        XCTAssertTrue(boxes(after).open.isEmpty)
        let read = boxes(try thread("a summary that is the answer plus the earlier note a write carried, read"))
        XCTAssertTrue(read.open.isEmpty)
        XCTAssertEqual(read.earlier.last?.key, OrgThreadBoxes.noteKey)
        XCTAssertNil(read.earlier.last?.ack)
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
