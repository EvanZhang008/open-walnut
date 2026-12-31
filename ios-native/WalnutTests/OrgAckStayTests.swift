import XCTest
@testable import Walnut

/// A card he acknowledges stays greyed until the list's one timer (threads_ack_stays, 2026-12-06;
/// the web's `web/src/components/org/ack-stay.ts`): drawn as it stood at his press, 300 s from the
/// latest press that counted, news drawing it as the list holds it, a refused write taking its time
/// back, a whole press the server kept the card on greying as the boxes it read; a box he acknowledges alone greys in its card.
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

    /// Two answers on one card, each its own box: the second message's answer too.
    private func twoAnswers(_ id: String = "th-2") throws -> OrgThread {
        var t = try thread(id, more: true)
        t.messages[1].answer = .init(text: "The tall one by the shed.", at: "2026-12-04T09:06:00.000Z")
        return t
    }

    func testAPressThatTakesTheCardGreysItAtOnceDrawnAsItStood() throws {
        let row = try thread()
        var s = S()
        let k = s.press(row, place: "open", at: t0)
        XCTAssertTrue(s.greyed(row.id))
        let done = filed(row)
        XCTAssertEqual(s.drawn([done]), [row], "the greyed card is drawn as it stood")
        XCTAssertEqual(s.greyedIDs, [row.id])
        s.settle([done]) { _ in "closed" }
        s.landed(row.id, press: k, live: done, place: "closed")
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
        // A read that brings the answer whole or cut, or marks it read, is no news.
        var whole = done
        whole.messages[0].answer = .init(text: "A grow lamp, set on a timer for twelve hours a day.", at: "2026-12-04T09:01:00.000Z")
        s.settle([whole]) { _ in "closed" }
        XCTAssertTrue(s.greyed(row.id))
        // Moved to another group (a card that still owes him, back to Working) counts as taken too.
        var t = S()
        let kw = t.press(row, place: "open", at: t0)
        var working = row
        working.state = "working"
        t.settle([working]) { _ in "working" }
        t.landed(row.id, press: kw, live: working, place: "working")
        XCTAssertTrue(t.greyed(row.id))
        // Then back where it stood for him (a reopen, though its old Acknowledge mark stays): news.
        t.settle([filed(row)]) { _ in "open" }
        XCTAssertTrue(t.isEmpty)
    }

    func testOneTimerRestartedByEachPressAndARefusedPressTakesItsTimeBack() throws {
        let a = try thread("th-a"), b = try thread("th-b")
        var s = S()
        s.press(a, at: t0)
        let kb = s.press(b, at: t0.addingTimeInterval(40))
        s.settle([filed(a), filed(b)])
        XCTAssertEqual(s.end, t0.addingTimeInterval(40 + hold), "a further Acknowledge restarts the one timer")
        // b's write refused: the store put it back before it says so; its grey holds until then.
        s.settle([filed(a), b])
        XCTAssertTrue(s.greyed(b.id), "the card back while its own write is on its way is not news")
        s.refuse(b.id, press: kb)
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "a refused write takes back the time its press added")
        XCTAssertFalse(s.greyed(b.id))
        s.release([a.id])
        XCTAssertTrue(s.isEmpty)
        XCTAssertNil(s.end)
    }

    func testNewsDrawsTheCardAsTheListHoldsItAndItsPressStillCounts() throws {
        let a = try thread("th-a"), b = try thread("th-b")
        var s = S()
        s.press(a, at: t0)
        let kb = s.press(b, at: t0.addingTimeInterval(60))
        s.settle([filed(a), filed(b)])
        // A new answer on b: news; a's timer is still the one b's press set.
        var news = filed(b)
        news.messages[0].answer = .init(text: "A grow lamp, 12 hours a day.", at: "2026-12-04T09:20:00.000Z")
        s.settle([filed(a), news])
        XCTAssertFalse(s.greyed(b.id))
        XCTAssertTrue(s.greyed(a.id))
        XCTAssertEqual(s.end, t0.addingTimeInterval(60 + hold), "news on one card cut the others' time")
        // A refusal that comes after news took the card back still takes its time back.
        s.refuse(b.id, press: kb)
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
        // A new message, the thread gone, a reopen after the list showed it filed: news too.
        for live in [[filed(try thread("th-a", more: true))], [], [a]] {
            var t = S()
            let ka = t.press(a, at: t0)
            t.settle([filed(a)])
            t.landed(a.id, press: ka, live: filed(a), place: nil)
            t.settle(live)
            XCTAssertTrue(t.isEmpty, "\(live.map(\.messages.count))")
        }
    }

    func testAWholePressTheServerKeptTheCardOnGreysAsTheBoxesItRead() throws {
        let row = try twoAnswers()
        var s = S()
        let k = s.press(row, place: "open", read: ["tm-1", "tm-2"], at: t0)
        // The list predicted it gone; the server kept it for him (it owes him more).
        s.settle([filed(row)]) { _ in "closed" }
        var kept = row
        kept.messages[0].readAt = "2026-12-04T09:10:00.000Z"
        kept.messages[1].readAt = "2026-12-04T09:10:00.000Z"
        s.settle([kept]) { _ in "open" }
        XCTAssertTrue(s.greyed(row.id), "its own write is still on its way")
        s.landed(row.id, press: k, live: kept, place: "open")
        XCTAssertFalse(s.greyed(row.id))
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1", "tm-2"], "the boxes he read stay greyed in the card")
        XCTAssertNil(s.drawn([kept])[0].messages[0].readAt, "drawn with his reads undone, the boxes in place")
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "the press still counts")
        // A whole press that read no box, kept: nothing greys, its time goes.
        var t = S()
        let ka = t.press(try thread("th-a"), place: "open", at: t0)
        t.landed("th-a", press: ka, live: try thread("th-a"), place: "open")
        XCTAssertTrue(t.isEmpty)
        XCTAssertNil(t.end)
    }

    /// A question of his still waits on it: what he read greys, the card is not done and stays live in its place.
    func testACardThatOwesHimAnAnswerIsNeverGreyedWhole() throws {
        let row = try thread(more: true)
        var s = S()
        let r = s.acknowledge(row, ids: ["tm-1"], card: false, takesAway: true, owes: true, place: "open", at: t0)
        XCTAssertFalse(r.whole)
        XCTAssertFalse(s.greyed(row.id))
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        var working = row
        working.state = "working"
        working.messages[0].readAt = "2026-12-04T09:10:00.000Z"
        s.settle([working]) { _ in "working" }
        s.landed(row.id, press: try XCTUnwrap(r.key), live: working, place: "working")
        XCTAssertFalse(s.greyed(row.id), "the server moving it is no Acknowledge of the card")
        XCTAssertEqual(s.drawn([working]).first?.state, row.state, "it keeps its place")
        var t = S()
        XCTAssertTrue(t.acknowledge(row, ids: ["tm-1"], card: false, takesAway: true, place: "open", at: t0).whole)
    }

    /// His Snooze greys the card where it stands, drawn as it stood, till he puts it away or takes it back.
    func testASnoozeGreysTheCardWhereItStands() throws {
        let row = try thread()
        var s = S()
        let k = s.snooze(row, word: "Snoozed until today, 2:15 PM", was: "", at: t0)
        var later = row
        later.snoozed = .init(until: "2026-12-04T22:15:00.000Z", at: "2026-12-04T19:15:00.000Z")
        s.settle([later]) { _ in "snoozed" }
        s.landed(row.id, press: k, live: later, place: "snoozed")
        XCTAssertTrue(s.greyed(row.id))
        XCTAssertEqual(s.drawn([later]), [row])
        XCTAssertEqual(s.stays[row.id]?.snoozed?.word, "Snoozed until today, 2:15 PM")
        XCTAssertEqual(s.handledIDs, [row.id], "handled, not acknowledged")
        s.release([row.id])
        XCTAssertEqual(s.drawn([later]), [later])
    }

    /// Its time over, the card is his again without leaving the page; not while the server has not heard of the Snooze.
    func testASnoozeEndsWithItsTime() throws {
        let row = try thread(), until = t0.addingTimeInterval(3600)
        var s = S()
        let k = s.snooze(row, word: "Snoozed", was: "", until: until, at: t0)
        s.settle([row], now: until.addingTimeInterval(1))
        XCTAssertTrue(s.greyed(row.id), "it is on its way")
        s.landed(row.id, press: k, live: row, place: "open")
        s.settle([row], now: until.addingTimeInterval(-1))
        XCTAssertTrue(s.greyed(row.id))
        s.settle([row], now: until.addingTimeInterval(1))
        XCTAssertFalse(s.greyed(row.id))
    }

    /// Taken back or refused, the card stands as before his Snooze: what he acknowledged on it stays greyed.
    func testASnoozeTakenBackPutsBackWhatStoodBeforeIt() throws {
        let row = try twoAnswers()
        var s = S()
        s.acknowledge(row, ids: ["tm-1"], card: false, takesAway: false, owes: true, place: "open", at: t0)
        let before = s.stays[row.id]
        for refused in [true, false] {
            let k = s.snooze(row, word: "Snoozed", was: "", at: t0)
            XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"], "it still says he read that one")
            if refused { s.refuse(row.id, press: k) } else {
                // Snoozed already: the card has moved nowhere, and still stands greyed.
                s.landed(row.id, press: k, live: row, place: "open")
                XCTAssertTrue(s.greyed(row.id))
                s.unsnoozed(row.id)
            }
            XCTAssertEqual(s.stays[row.id], before)
        }
    }

    /// A card back for him keeps the `ackedAt` of an older Acknowledge: that mark greys nothing.
    func testAnOldAcknowledgeMarkIsNotTheListShowingIt() throws {
        var old = try thread("th-a")
        old.ackedAt = "2026-12-03T09:00:00.000Z"
        var read = old
        read.messages[0].readAt = "2026-12-04T09:12:00.000Z"
        XCTAssertFalse(OrgAckStay.acked(read, since: old), "a mark the card carried before his press reads as filed")
        var known = read
        known.ackedAt = "2026-12-04T09:12:00.000Z"
        XCTAssertTrue(OrgAckStay.acked(known, since: old))
        // Another write of his refused (a snooze) on a card that is not greyed: the presses still count.
        let b = try thread("th-b")
        var t = S()
        t.press(b, at: t0.addingTimeInterval(60))
        t.settle([filed(b)])
        t.refuse("th-c", press: "th-c\n#9")
        XCTAssertEqual(t.end, t0.addingTimeInterval(60 + hold))
    }

    // MARK: - Boxes (rules 11 to 13)

    func testABoxPressGreysThatBoxInTheCardDrawnLiveWithHisReadsUndone() throws {
        let row = try twoAnswers()
        var s = S()
        s.pressBoxes(row, ids: ["tm-1"], at: t0)
        XCTAssertFalse(s.greyed(row.id), "a box press greys no card")
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "a box press restarts the one timer")
        // The list reads the box read: the card is drawn with that read undone, so the box stays.
        var live = row
        live.messages[0].readAt = "2026-12-04T09:10:00.000Z"
        XCTAssertNil(s.drawn([live])[0].messages[0].readAt)
        // News on ANOTHER part of the card is drawn at once, the greyed box stays.
        var news = live
        news.messages[1].answer = .init(text: "The tall one by the shed, on a timer.", at: "2026-12-04T09:20:00.000Z")
        s.settle([news])
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        XCTAssertEqual(s.drawn([news])[0].messages[1].answer?.text, "The tall one by the shed, on a timer.")
        // A new message that reads nothing (typed before he read them) is drawn as it comes; the box stays.
        var typed = news
        typed.messages.append(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-3","at":"2026-12-04T09:30:00.000Z","text":"and the tap?","via":"chat","readsNothing":true}"#.utf8)))
        s.settle([typed])
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        XCTAssertEqual(s.drawn([typed])[0].messages.count, 3)
        // His own reply on the card reads every answer on it: every greyed box of it ends (rule 13).
        var u = s
        var replied = typed
        replied.messages.append(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-4","at":"2026-12-04T09:31:00.000Z","text":"thanks, both","via":"chat"}"#.utf8)))
        u.settle([replied])
        XCTAssertTrue(u.isEmpty)
        // News on the greyed box's OWN question ends that box's grey only.
        var own = typed
        own.messages[0].answer = .init(text: "A grow lamp, now on a timer.", at: "2026-12-04T09:21:00.000Z")
        s.settle([own])
        XCTAssertTrue(s.isEmpty)
    }

    func testTheLastBoxPressGreysTheCardWholeAndARefusedCardPressPutsTheBoxBack() throws {
        let row = try twoAnswers()
        var s = S()
        s.pressBoxes(row, ids: ["tm-1"], at: t0)
        let drawn = s.drawn([row])[0]
        let k = s.press(drawn, place: "open", read: ["tm-2"], at: t0.addingTimeInterval(10))
        XCTAssertTrue(s.greyed(row.id))
        XCTAssertEqual(s.greyedBoxes(row.id), [], "one grey, never a box greyed in a greyed card")
        XCTAssertEqual(s.end, t0.addingTimeInterval(10 + hold))
        s.refuse(row.id, press: k)
        XCTAssertFalse(s.greyed(row.id))
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"], "a refused card press puts back the box's grey")
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
        // A refused box press un-greys THAT box and takes back its time, whichever press came last.
        var t = S()
        let k1 = try XCTUnwrap(t.pressBoxes(row, ids: ["tm-1"], at: t0))
        t.pressBoxes(row, ids: ["tm-2"], at: t0.addingTimeInterval(20))
        t.refuse(row.id, boxes: ["tm-1"], press: k1)
        XCTAssertEqual(t.greyedBoxes(row.id), ["tm-2"])
        XCTAssertEqual(t.end, t0.addingTimeInterval(20 + hold))
        // The timer: the box goes with the greyed cards of the list.
        var u = S()
        u.pressBoxes(row, ids: ["tm-1"], at: t0)
        u.press(try thread("th-a"), at: t0)
        XCTAssertEqual(u.greyedBoxKeys, ["th-2\ntm-1"])
        XCTAssertEqual(u.greyedIDs, ["th-a"])
        u.release(Set(u.stays.keys))
        XCTAssertTrue(u.isEmpty)
    }

    func testAPressRefusedAfterAnEarlierPressOnTheSameCardKeepsTheEarliersTime() throws {
        let row = try twoAnswers()
        var s = S()
        // A whole press the server kept the card on: its boxes greyed, its press counting.
        let k1 = s.press(row, place: "open", read: ["tm-1"], at: t0)
        s.landed(row.id, press: k1, live: row, place: "open")
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        // A second whole press on the same card, refused: the first press's time stays.
        let k2 = s.press(s.drawn([row])[0], place: "open", read: ["tm-2"], at: t0.addingTimeInterval(30))
        s.refuse(row.id, press: k2)
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "the greyed box keeps a timer, never greyed for good")
    }

    func testABoxPressTheServerClosedTheCardOnGreysTheCardWhole() throws {
        let row = try twoAnswers()
        var s = S()
        let k = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], place: "open", at: t0))
        s.landed(row.id, press: k, live: filed(row), place: "closed")
        XCTAssertTrue(s.greyed(row.id), "a card the server took greys whole where it stood")
        XCTAssertEqual(s.drawn([filed(row)]), [row])
        // A box press the server kept the card on stays a box.
        var t = S()
        let kt = try XCTUnwrap(t.pressBoxes(row, ids: ["tm-1"], place: "open", at: t0))
        t.landed(row.id, press: kt, live: row, place: "open")
        XCTAssertEqual(t.greyedBoxes(row.id), ["tm-1"])
    }

    func testAGreyedBoxIsNoNewsWhenARereadBringsItsAnswerCutOrWholeAndOnlyItsOwnReadIsUndone() throws {
        let row = try twoAnswers()
        var s = S()
        s.pressBoxes(row, ids: ["tm-1"], at: t0)
        var cut = row
        cut.messages[0].answer = .init(text: "A grow", at: "2026-12-04T09:01:00.000Z")
        cut.messages[0].readAt = "2026-12-04T09:10:00.000Z"
        cut.messages[1].readAt = "2026-12-04T09:11:00.000Z"
        s.settle([cut])
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"])
        let drawn = s.drawn([cut])[0]
        XCTAssertNil(drawn.messages[0].readAt, "the greyed box is drawn as at his press")
        XCTAssertEqual(drawn.messages[1].readAt, "2026-12-04T09:11:00.000Z", "a read he made elsewhere stands")
    }

    func testWhatAPressReadsAndWhereACardStands() throws {
        XCTAssertEqual(OrgAckStay.ackIDs(.ackAnswer(id: "tm-1", at: "x")), ["tm-1"])
        XCTAssertEqual(OrgAckStay.ackIDs(.ackAnswers([OrgThreadAckSeen(id: "description", at: "x")])), ["description"])
        XCTAssertEqual(OrgAckStay.ackIDs(.acknowledge), [])
        var sections = OrgThreadModel.Sections()
        sections.working = [try thread("th-w")]
        sections.watching = sections.working
        XCTAssertEqual(OrgAckStay.place("th-w", in: sections), "working")
        XCTAssertNil(OrgAckStay.place("th-x", in: sections))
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
