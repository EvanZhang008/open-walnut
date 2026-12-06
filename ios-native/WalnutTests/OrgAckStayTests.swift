import XCTest
@testable import Walnut

/// A card he acknowledges stays greyed until the list's one timer (threads_ack_stays, 2026-12-06;
/// the web's `web/src/components/org/ack-stay.ts`): drawn as it stood at his press while the list
/// reads it acknowledged, 180 s from the latest press that counted, news drawing it as the list
/// holds it, a refused write taking its time back, a press that took no card forgotten.
final class OrgAckStayTests: XCTestCase {
    private typealias S = OrgAckStay.Stays
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private var hold: TimeInterval { OrgAckStay.holdSeconds }

    private func thread(_ id: String = "th-1", answerAt: String = "2026-12-04T09:01:00.000Z", more: Bool = false) throws -> OrgThread {
        let second = more ? #", {"id":"tm-2","at":"2026-12-04T09:05:00.000Z","text":"Which lamp?","via":"chat"}"# : ""
        return try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"answered","createdAt":"2026-12-04T09:00:00.000Z","updatedAt":"2026-12-04T09:01:00.000Z",
         "messages":[{"id":"tm-1","at":"2026-12-04T09:00:00.000Z","text":"More light?","via":"chat",
                      "answer":{"text":"A grow lamp.","at":"\(answerAt)"}}\(second)]}
        """.utf8))
    }

    /// The thread as the server holds it once his Acknowledge is filed.
    private func filed(_ t: OrgThread) -> OrgThread {
        var c = t
        c.closed = .init(how: "acked", at: "2026-12-04T09:10:00.000Z", by: "human")
        c.messages[0].readAt = "2026-12-04T09:10:00.000Z"
        return c
    }

    func testTheCardIsDrawnAsItStoodOnceTheListReadsItAcknowledged() throws {
        let row = try thread()
        var s = S()
        s.press(row, at: t0)
        // Before the list shows his write: drawn as it is.
        XCTAssertFalse(s.greyed(row.id, live: row))
        XCTAssertEqual(s.drawn([row]), [row])
        // The very read that shows it acknowledged keeps it in place, as it stood.
        let done = filed(row)
        XCTAssertTrue(s.greyed(row.id, live: done))
        XCTAssertEqual(s.drawn([done]), [row])
        XCTAssertEqual(s.greyedIDs([done]), [row.id])
        s.settle([done], now: t0.addingTimeInterval(1))
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
        // A read that brings the answer whole or cut, or marks it read, is no news.
        var whole = done
        whole.messages[0].answer = .init(text: "A grow lamp, set on a timer for twelve hours a day.", at: "2026-12-04T09:01:00.000Z")
        s.settle([whole], now: t0.addingTimeInterval(30))
        XCTAssertTrue(s.greyed(row.id, live: whole))
    }

    func testOneTimerRestartedByEachPressAndARefusedPressTakesItsTimeBack() throws {
        let a = try thread("th-a"), b = try thread("th-b")
        var s = S()
        s.press(a, at: t0)
        s.press(b, at: t0.addingTimeInterval(40))
        s.settle([filed(a), filed(b)], now: t0.addingTimeInterval(41))
        XCTAssertEqual(s.end, t0.addingTimeInterval(40 + hold), "a further Acknowledge restarts the one timer")
        s.refuse(b.id)
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "a refused write takes back the time its press added")
        XCTAssertFalse(s.greyed(b.id, live: filed(b)))
        s.release([a.id])
        XCTAssertTrue(s.isEmpty)
        XCTAssertNil(s.end)
    }

    func testNewsDrawsTheCardAsTheListHoldsItAndItsPressStillCounts() throws {
        let a = try thread("th-a"), b = try thread("th-b")
        var s = S()
        s.press(a, at: t0)
        s.press(b, at: t0.addingTimeInterval(60))
        s.settle([filed(a), filed(b)], now: t0.addingTimeInterval(61))
        // A new answer on b: news; a's timer is still the one b's press set.
        var news = filed(b)
        news.messages[0].answer = .init(text: "A grow lamp, 12 hours a day.", at: "2026-12-04T09:20:00.000Z")
        s.settle([filed(a), news], now: t0.addingTimeInterval(100))
        XCTAssertFalse(s.greyed(b.id, live: news))
        XCTAssertTrue(s.greyed(a.id, live: filed(a)))
        XCTAssertEqual(s.end, t0.addingTimeInterval(60 + hold), "news on one card cut the others' time")
        // A new message, the thread gone, a reopen: news too.
        for live in [[filed(try thread("th-a", more: true))], [], [a]] {
            var t = S()
            t.press(a, at: t0)
            t.settle([filed(a)], now: t0)
            t.settle(live, now: t0.addingTimeInterval(5))
            XCTAssertTrue(t.isEmpty, "\(live.map(\.messages.count))")
        }
    }

    func testAPressThatTookNoCardIsForgottenWithItsTime() throws {
        let a = try thread("th-a"), b = try thread("th-b")
        var s = S()
        s.press(a, at: t0)
        s.settle([filed(a), b], now: t0)
        // b's press read one answer of several: the card is still open, changed.
        s.press(b, at: t0.addingTimeInterval(50))
        var read = b
        read.messages[0].readAt = "2026-12-04T09:12:00.000Z"
        s.settle([filed(a), read], now: t0.addingTimeInterval(51))
        XCTAssertFalse(s.greyed(b.id, live: read))
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "a press that greyed nothing restarted the timer")
        // A press the list never shows is forgotten once its wait is over.
        var t = S()
        t.press(a, at: t0)
        t.settle([a], now: t0.addingTimeInterval(OrgAckStay.pressSeconds + 1))
        XCTAssertTrue(t.isEmpty)
    }

    /// A card back for him keeps the `ackedAt` of an older Acknowledge: that mark greys nothing.
    func testAnOldAcknowledgeMarkGreysNothingAndAnotherRefusedWriteKeepsThePress() throws {
        var old = try thread("th-a")
        old.ackedAt = "2026-12-03T09:00:00.000Z"
        var s = S()
        s.press(old, at: t0)
        var read = old
        read.messages[0].readAt = "2026-12-04T09:12:00.000Z"
        XCTAssertFalse(s.greyed(old.id, live: read), "a mark the card carried before his press greyed it")
        var known = read
        known.ackedAt = "2026-12-04T09:12:00.000Z"
        XCTAssertTrue(s.greyed(old.id, live: known))
        // News drew the card back; then another write of his on it (a snooze) is refused: the press still counts.
        let b = try thread("th-b")
        var t = S()
        t.press(b, at: t0.addingTimeInterval(60))
        t.press(try thread("th-c"), at: t0)
        t.settle([filed(b), filed(try thread("th-c"))], now: t0.addingTimeInterval(61))
        t.settle([b, filed(try thread("th-c"))], now: t0.addingTimeInterval(70))
        t.refuse(b.id)
        XCTAssertEqual(t.end, t0.addingTimeInterval(60 + hold))
    }

    func testWhatCountsAsAnAcknowledge() {
        XCTAssertTrue(OrgAckStay.isAcknowledge(.acknowledge))
        XCTAssertTrue(OrgAckStay.isAcknowledge(.ackAnswer(id: "tm-1", at: "x")))
        XCTAssertTrue(OrgAckStay.isAcknowledge(.ackAnswers([])))
        XCTAssertFalse(OrgAckStay.isAcknowledge(.snooze("")))
        XCTAssertFalse(OrgAckStay.isAcknowledge(.reopen))
        XCTAssertFalse(OrgAckStay.isAcknowledge(.ackHeld(id: "tm-1", at: "x")), "holding words read send the card back to its work")
        XCTAssertFalse(OrgAckStay.isAcknowledge(nil))
    }

    func testThePieStartsOneStepDownMovesInTwelveStepsAndIsEmptyAtTheEnd() {
        let end = t0.addingTimeInterval(hold)
        let step = hold / 12
        XCTAssertEqual(OrgAckStay.pieShare(now: t0, end: end), 11.0 / 12, accuracy: 1e-9)
        XCTAssertEqual(OrgAckStay.pieShare(now: t0.addingTimeInterval(step - 0.1), end: end), 11.0 / 12, accuracy: 1e-9)
        XCTAssertEqual(OrgAckStay.pieShare(now: t0.addingTimeInterval(step), end: end), 10.0 / 12, accuracy: 1e-9)
        XCTAssertEqual(OrgAckStay.pieShare(now: end.addingTimeInterval(-1), end: end), 0)
        XCTAssertEqual(OrgAckStay.pieShare(now: end, end: end), 0)
    }
}
