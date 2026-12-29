import XCTest
@testable import Walnut

/// The Undo on a card or box greyed by an Acknowledge, so that an acknowledged item can be put
/// back (same rule as the web's `web/src/components/org/ack-stay.ts` and `useAckStay.tsx` filedPress):
/// the record of each press is the last one its write answered, naming exactly what it sent; the
/// Undo ends the stay for that press only; a press the server no longer holds keeps its grey with no
/// Undo key; nothing offers an Undo the web does not.
@MainActor
final class OrgAckStayUndoTests: XCTestCase {
    private typealias S = OrgAckStay.Stays
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private var hold: TimeInterval { OrgAckStay.holdSeconds }

    /// Two answers on one card, each its own box.
    private func twoAnswers(_ id: String = "th-u1") throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"answered","createdAt":"2026-12-09T09:00:00.000Z","updatedAt":"2026-12-09T09:06:00.000Z",
         "messages":[{"id":"tm-1","at":"2026-12-09T09:00:00.000Z","text":"More light?","via":"chat","answer":{"text":"A grow lamp.","at":"2026-12-09T09:01:00.000Z"}},
                     {"id":"tm-2","at":"2026-12-09T09:05:00.000Z","text":"Which lamp?","via":"chat","answer":{"text":"The tall one.","at":"2026-12-09T09:06:00.000Z"}}]}
        """.utf8))
    }

    private func rec(_ at: String, _ boxes: [String]) -> OrgThreadAckPress { .init(at: at, boxes: boxes) }

    func testThePressRecordIsTheLastOneNamingExactlyWhatItSent() {
        let a = rec("2026-12-09T09:10:00.000Z", ["tm-1"]), b = rec("2026-12-09T09:11:00.000Z", ["tm-2", "tm-1"])
        XCTAssertEqual(OrgAckStay.filedPress([a, b], boxes: ["tm-1", "tm-2"]), b, "the same boxes in another order are the same press")
        XCTAssertNil(OrgAckStay.filedPress([b, a], boxes: ["tm-1", "tm-2"]), "an earlier record was taken for this press")
        XCTAssertNil(OrgAckStay.filedPress([a], boxes: ["tm-2"]))
        XCTAssertNil(OrgAckStay.filedPress([], boxes: []), "an older server's answer (no records) offered an Undo")
        XCTAssertEqual(OrgAckStay.filedPress([rec("2026-12-09T09:12:00.000Z", [])], boxes: []), rec("2026-12-09T09:12:00.000Z", []),
                       "the card's own Acknowledge (no boxes) found no record")
    }

    /// The lighter page: Undo stands from the press on. One he presses before the server has answered goes once it has.
    func testAnUndoPressedBeforeTheAnswerWaitsForIt() throws {
        let row = try twoAnswers()
        var s = S()
        let k1 = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0)), k2 = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-2"], at: t0))
        XCTAssertTrue(s.boxesOut(row.id).isEmpty, "a list that says nothing of its sends offered one")
        s.sends(row.id, boxes: ["tm-1"], whole: false, key: k1)
        s.sends(row.id, boxes: ["tm-2"], whole: false, key: k2)
        XCTAssertEqual(s.boxesOut(row.id), ["tm-1", "tm-2"])
        XCTAssertFalse(s.cardOut(row.id))
        XCTAssertEqual(s.unanswered, [row.id], "a page he comes back to lets go of a press on its way")
        XCTAssertTrue(s.undoesLater(row.id, box: "tm-2"))
        XCTAssertFalse(s.undoesLater(row.id, box: "tm-3"))
        XCTAssertNil(s.answered(k1), "the Undo was of the other press")
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-2"]), key: k2)
        XCTAssertEqual(s.answered(k2)?.box, "tm-2")
        XCTAssertEqual(s.undoOf(row.id, box: "tm-2")?.at, "2026-12-09T09:10:00.000Z", "it goes now")
        XCTAssertFalse(s.undoesLater(row.id, box: "tm-2"))
        XCTAssertTrue(s.unanswered.isEmpty)
        // The card itself, by its own Acknowledge or his Snooze of it.
        let k3 = s.snooze(row, word: "Snoozed until 6 PM", was: "", at: t0)
        s.sends(row.id, boxes: [], whole: true, key: k3)
        XCTAssertTrue(s.cardOut(row.id))
        XCTAssertTrue(s.undoesLater(row.id, box: nil))
        XCTAssertEqual(s.answered(k3), .init(card: row.id, boxes: [], whole: true, undo: true))
    }

    /// Two Undos, one right after the other: the second goes once the first is answered, taken or not.
    func testAnUndoPressedWhileAnotherIsOnItsWayGoesAfterIt() throws {
        let row = try twoAnswers()
        for first in ["taken", "gone", "failed"] {
            var s = S()
            for (box, at) in [("tm-1", "2026-12-09T09:10:00.000Z"), ("tm-2", "2026-12-09T09:11:00.000Z")] {
                let k = try XCTUnwrap(s.pressBoxes(row, ids: [box], at: t0))
                s.pressFiled(row.id, rec(at, [box]), key: k)
            }
            let one = try XCTUnwrap(s.undoOf(row.id, box: "tm-1")), two = try XCTUnwrap(s.undoOf(row.id, box: "tm-2"))
            XCTAssertTrue(s.undoes(row.id, .init(press: one, box: "tm-1")))
            XCTAssertFalse(s.undoes(row.id, .init(press: two, box: "tm-2")), "both at once")
            XCTAssertFalse(s.undoes(row.id, .init(press: two, box: "tm-2")), "pressed again, it goes once")
            switch first {
            case "taken": s.undone(row.id, one)
            case "gone": s.pressGone(row.id, one)
            default: s.undoFailed(row.id)
            }
            XCTAssertEqual(s.nextUndo(row.id), .init(press: two, box: "tm-2"), "\(first): his second Undo is dropped")
            XCTAssertTrue(s.isUndoing(row.id))
            s.undone(row.id, two)
            XCTAssertNil(s.nextUndo(row.id), first)
            XCTAssertFalse(s.greyedBoxes(row.id).contains("tm-2"), first)
        }
    }

    func testABoxUndoEndsThatPressOnlyAndTakesItsTimeBack() throws {
        let row = try twoAnswers()
        var s = S()
        let k1 = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0))
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: k1)
        let k2 = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-2"], at: t0.addingTimeInterval(30)))
        XCTAssertNil(s.undoOf(row.id, box: "tm-2"), "a press not filed yet offered an Undo")
        s.pressFiled(row.id, rec("2026-12-09T09:10:30.000Z", ["tm-2"]), key: k2)
        XCTAssertEqual(s.undoBoxes(row.id), ["tm-1", "tm-2"])
        XCTAssertNil(s.undoOf(row.id), "a card greyed by boxes only offered the card's Undo")
        let press = try XCTUnwrap(s.undoOf(row.id, box: "tm-2"))
        XCTAssertEqual(press.at, "2026-12-09T09:10:30.000Z")
        s.beginUndo(row.id)
        XCTAssertTrue(s.isUndoing(row.id))
        // While it goes, a read that shows the box unread changes nothing.
        var unread = row
        unread.messages[1].answer = .init(text: "The tall one.", at: "2026-12-09T09:06:00.000Z")
        s.settle([unread])
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1", "tm-2"])
        s.undone(row.id, press)
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"], "the Undo did not end that press only")
        XCTAssertEqual(s.undoBoxes(row.id), ["tm-1"])
        XCTAssertFalse(s.isUndoing(row.id))
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold), "the time the undone press added was not taken back")
    }

    func testACardUndoEndsItsWholeGreyAndTheBoxesGreyedBeforeStay() throws {
        let row = try twoAnswers()
        var s = S()
        let kb = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0))
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: kb)
        let kc = s.press(row, place: "open", read: ["tm-2"], at: t0.addingTimeInterval(20))
        var closed = row
        closed.closed = .init(how: "acked", at: "2026-12-09T09:10:20.000Z", by: "human")
        s.landed(row.id, press: kc, live: closed, place: "closed")
        s.pressFiled(row.id, rec("2026-12-09T09:10:20.000Z", ["tm-2"]), key: kc)
        XCTAssertTrue(s.greyed(row.id))
        let press = try XCTUnwrap(s.undoOf(row.id), "the card greyed whole offers no Undo")
        XCTAssertEqual(s.undoBoxes(row.id), [], "a card greyed whole drew a box's Undo too")
        s.beginUndo(row.id)
        // The server's answer puts the card back where it stood: no reopen ends the stay meanwhile.
        s.settle([row]) { _ in "open" }
        XCTAssertTrue(s.greyed(row.id), "a read while the Undo was out ended the whole stay")
        s.undone(row.id, press)
        XCTAssertFalse(s.greyed(row.id), "the card is still greyed whole after its Undo")
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"], "the box greyed by an earlier press did not stay greyed")
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
    }

    func testAPressTheServerNoLongerHoldsKeepsItsGreyWithNoUndo() throws {
        let row = try twoAnswers()
        var s = S()
        let k = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0))
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: k)
        let press = try XCTUnwrap(s.undoOf(row.id, box: "tm-1"))
        s.beginUndo(row.id)
        s.pressGone(row.id, press)
        XCTAssertEqual(s.greyedBoxes(row.id), ["tm-1"], "the grey went with the refused Undo")
        XCTAssertNil(s.undoOf(row.id, box: "tm-1"), "the Undo key stayed for a press the server no longer holds")
        XCTAssertFalse(s.isUndoing(row.id))
        // An Undo that did not go at all keeps both.
        var t = S()
        let kt = try XCTUnwrap(t.pressBoxes(row, ids: ["tm-1"], at: t0))
        t.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: kt)
        t.beginUndo(row.id)
        t.undoFailed(row.id)
        XCTAssertNotNil(t.undoOf(row.id, box: "tm-1"))
        // The stay ended: no Undo.
        t.release([row.id])
        XCTAssertNil(t.undoOf(row.id, box: "tm-1"))
    }

    func testNoUndoForHisChoiceHisWordsOrAPressStillOut() throws {
        let row = try twoAnswers()
        var s = S()
        let kc = s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: false, at: t0)
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", []), key: kc)
        XCTAssertNil(s.undoOf(row.id), "a card greyed by his choice offered an Undo")
        var t = S()
        let kf = try XCTUnwrap(t.pressFollowed(row, id: "tm-1", last: false, at: t0))
        t.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: kf)
        XCTAssertNil(t.undoOf(row.id, box: "tm-1"), "a box his words greyed offered an Undo")
        var u = S()
        let kw = u.press(row, at: t0)
        u.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", []), key: kw)
        XCTAssertNil(u.undoOf(row.id), "a whole press still on its way offered an Undo")
        var v = S()
        let ko = v.choose(row, word: OrgStatusWords.replied, owed: true, at: t0)
        v.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", [OrgAckStay.decisionBox]), key: ko)
        XCTAssertNil(v.undoOf(row.id, box: OrgAckStay.decisionBox), "the decision box offered an Undo")
    }

    func testHisChoiceAfterABoxPressKeepsThatBoxsUndoAndAnUndoOnItsWay() throws {
        let row = try twoAnswers()
        var s = S()
        let k = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0))
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: k)
        s.beginUndo(row.id)
        // He picks an option while the other box still waits: the decision box greys, the card stays.
        s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: true, at: t0.addingTimeInterval(10))
        XCTAssertNotNil(s.undoOf(row.id, box: "tm-1"), "his choice took the Undo of the box he acknowledged before it")
        XCTAssertTrue(s.isUndoing(row.id), "his choice dropped the guard of the Undo on its way")
        let press = try XCTUnwrap(s.undoOf(row.id, box: "tm-1"))
        s.undone(row.id, press)
        XCTAssertEqual(s.greyedBoxes(row.id), [OrgAckStay.decisionBox], "the Undo did not put the box back live under his choice")
        XCTAssertTrue(s.heldByChoice(row.id), "the Undo of a box took his choice too")
    }

    func testARefusedChoiceKeepsWhatHappenedToItsBoxesMeanwhile() throws {
        let row = try twoAnswers()
        // The Undo of a box came back before the choice's refusal: that box stays live, nothing waits on an Undo.
        var s = S()
        let k = try XCTUnwrap(s.pressBoxes(row, ids: ["tm-1"], at: t0))
        s.pressFiled(row.id, rec("2026-12-09T09:10:00.000Z", ["tm-1"]), key: k)
        s.beginUndo(row.id)
        let was = s.stays[row.id]
        let kc = s.choose(row, word: OrgStatusWords.replied, owed: true, at: t0.addingTimeInterval(10))
        s.undone(row.id, try XCTUnwrap(s.undoOf(row.id, box: "tm-1")))
        s.refuseChoice(row.id, was: was, press: kc)
        XCTAssertFalse(s.isUndoing(row.id), "the refused choice brought back an Undo that had come back already")
        XCTAssertTrue(s.isEmpty, "the refused choice greyed again the box his Undo had put back")
        // A box he acknowledged under his choice keeps its Undo when the choice is refused.
        var t = S()
        let kt = t.choose(row, word: OrgStatusWords.replied, owed: true, at: t0)
        let kb = try XCTUnwrap(t.pressBoxes(row, ids: ["tm-2"], at: t0.addingTimeInterval(5)))
        t.pressFiled(row.id, rec("2026-12-09T09:10:05.000Z", ["tm-2"]), key: kb)
        t.refuseChoice(row.id, was: nil, press: kt)
        XCTAssertEqual(t.greyedBoxes(row.id), ["tm-2"])
        XCTAssertNotNil(t.undoOf(row.id, box: "tm-2"), "the refused choice took the Undo of a box pressed under it")
    }

    func testTheUnackPatchAndTheAnswerAsTheServerSendsThem() throws {
        let body = try JSONEncoder().encode(OrgThreadEdit.unack(at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"]).body)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json.keys.sorted(), ["unack"], "unack goes alone")
        let unack = try XCTUnwrap(json["unack"] as? [String: Any])
        XCTAssertEqual(unack["at"] as? String, "2026-12-09T09:10:00.000Z")
        XCTAssertEqual(unack["boxes"] as? [String], ["tm-1"])
        // "Mark unread": exactly the replies it names, with no time.
        let again = try JSONSerialization.jsonObject(with: JSONEncoder().encode(OrgThreadEdit.unack(at: nil, boxes: ["#1 A1"]).body)) as? [String: [String: [String]]]
        XCTAssertEqual(again, ["unack": ["boxes": ["#1 A1"]]])
        // The write's answer: the thread with its records; one record of another shape is dropped, not the thread.
        let answer = try JSONDecoder().decode(OrgThreadWriteAnswer.self, from: Data("""
        {"task_id":"t-1","thread":{"id":"th-u1","title":"Seedling light","state":"answered","createdAt":"2026-12-09T09:00:00.000Z",
         "updatedAt":"2026-12-09T09:06:00.000Z","messages":[],
         "ackUndo":[{"at":"2026-12-09T09:10:00.000Z","boxes":["tm-1"]},{"at":7},{"at":"2026-12-09T09:11:00.000Z","boxes":[]}]}}
        """.utf8))
        XCTAssertEqual(answer.thread?.id, "th-u1")
        XCTAssertEqual(answer.ackUndo, [rec("2026-12-09T09:10:00.000Z", ["tm-1"]), rec("2026-12-09T09:11:00.000Z", [])])
        XCTAssertEqual(answer.thread?.ackUndo?.records.count, 2)
        // A thread this build cannot read whole still gives its records; an older server's answer none.
        let partial = try JSONDecoder().decode(OrgThreadWriteAnswer.self, from: Data(#"{"thread":{"id":"th-u1","ackUndo":[{"at":"2026-12-09T09:10:00.000Z","boxes":["tm-1"]}]}}"#.utf8))
        XCTAssertNil(partial.thread)
        XCTAssertEqual(partial.ackUndo.count, 1)
        XCTAssertEqual(try JSONDecoder().decode(OrgThreadWriteAnswer.self, from: Data(#"{"ok":true}"#.utf8)).ackUndo, [])
    }

    func testTheStoresUndoSaysTooLateForAPressTheServerNoLongerHolds() async throws {
        let row = try twoAnswers("th-u9")
        var answered = OrgThreadWriteAnswer()
        var refusal: Error?
        var sent: [OrgThreadEdit] = []
        let store = OrgThreadsStore(taskId: "node-undo", threads: [row], cache: nil,
                                    read: { OrgThreadsRead(threads: [row], shownCount: 1, closedCount: 0) },
                                    answered: { _, edit in
                                        sent.append(edit)
                                        if let refusal { throw refusal }
                                        return answered
                                    })
        refusal = APIError.server(status: 409, code: "undo_gone", message: "Too late to undo: ...", serverHash: nil, serverContent: nil)
        let gone = await store.undo(row.id, at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(gone, .gone)
        XCTAssertEqual(sent, [.unack(at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])])
        XCTAssertEqual(store.refusedThreadId, row.id)
        XCTAssertEqual(store.refusedWhy, "Too late to undo.")
        // A server that fails is asked again for a while, then he is told.
        store.pause = { _ in }
        refusal = APIError.server(status: 500, code: "http_error", message: "boom", serverHash: nil, serverContent: nil)
        let failed = await store.undo(row.id, at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(failed, .failed)
        XCTAssertNil(store.refusedWhy, "another refusal said it was too late")
        refusal = nil
        var back = row
        back.state = "needs"
        answered = OrgThreadWriteAnswer(thread: back)
        let done = await store.undo(row.id, at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(done, .done)
        XCTAssertNil(store.refusedThreadId)
        // Told on the answer, the thread drawn as the server returned it, before the list is read again
        // (this read still brings the old copy).
        XCTAssertEqual(store.threads?.first?.state, "needs", "the Undo was told after a list read, not on the server's answer")
    }

    /// An answer to two of his messages is read on both by one press; greyed in place, both stand as at that press.
    func testAnAnswerToTwoMessagesStaysWhereHePressedIt() throws {
        var was = try twoAnswers("th-u6")
        was.messages[0].answer = was.messages[1].answer
        var after = was
        for i in after.messages.indices { after.messages[i].readAt = "2026-12-09T09:10:00.000Z" }
        let drawn = OrgAckStay.asAtPress(after, was, boxes: [was.messages[1].id])
        XCTAssertEqual(drawn.messages.map(\.readAt), was.messages.map(\.readAt))
        XCTAssertEqual(OrgAckStay.asAtPress(after, was, boxes: ["tm-none"]).messages.map(\.readAt), after.messages.map(\.readAt))
    }

    /// 2026-12-25: his Acknowledge met a moment without the Mac, went back to Needs you and said "Try again".
    func testAPressGoesAgainByItselfWhileTheMacIsAwayAndARefusalIsFinal() async throws {
        let row = try twoAnswers("th-u7")
        let away = APIError.server(status: 503, code: "primary_only", message: "x", serverHash: nil, serverContent: nil)
        let lost = APIError.network(underlying: NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost))
        let read = APIError.server(status: 409, code: "already_read", message: "x", serverHash: nil, serverContent: nil)
        var errors: [Error] = []
        var sent = 0
        var waits: [TimeInterval] = []
        let store = OrgThreadsStore(taskId: "node-again", threads: [row], cache: nil,
                                    read: { OrgThreadsRead(threads: [row], shownCount: 1, closedCount: 0) },
                                    answered: { _, _ in
                                        sent += 1
                                        if !errors.isEmpty { throw errors.removeFirst() }
                                        return OrgThreadWriteAnswer()
                                    })
        store.pause = { waits.append($0) }
        let press = OrgThreadEdit.ackAnswers([OrgThreadAckSeen(id: "tm-1", at: "2026-12-09T09:01:00.000Z")])
        func go(_ e: [Error], _ edit: OrgThreadEdit) async -> (ok: Bool, sent: Int) {
            errors = e; sent = 0; waits = []
            let ok = await store.edit(row.id, edit)
            return (ok, sent)
        }
        var r = await go([away, away], press)
        XCTAssertTrue(r.ok); XCTAssertEqual(r.sent, 3); XCTAssertEqual(waits, [2, 4])
        XCTAssertNil(store.refusedThreadId, "it said a failure for a press that went through")
        // An older companion speaks for the Mac: "not a task that keeps Threads", of threads on his page.
        r = await go([APIError.server(status: 409, code: "not_org_node", message: "x", serverHash: nil, serverContent: nil)], press)
        XCTAssertTrue(r.ok); XCTAssertEqual(r.sent, 2)
        r = await go([lost, read], press)
        XCTAssertTrue(r.ok, "the try whose answer was lost had read them")
        r = await go([read], press)
        XCTAssertFalse(r.ok); XCTAssertEqual(r.sent, 1, "a refusal is not sent again")
        XCTAssertEqual(store.refusedThreadId, row.id)
        // So does his Undo. One whose answer never came may be done: then its press is gone by the second try, which is what he asked.
        errors = [lost]; sent = 0
        var undone = await store.undo(row.id, at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(undone, .done); XCTAssertEqual(sent, 2)
        errors = [lost, APIError.server(status: 409, code: "undo_gone", message: "x", serverHash: nil, serverContent: nil)]
        undone = await store.undo(row.id, at: "2026-12-09T09:10:00.000Z", boxes: ["tm-1"])
        XCTAssertEqual(undone, .done)
        r = await go(Array(repeating: away, count: 9), press)
        XCTAssertTrue(r.ok, "the Mac was away for minutes: his press sprang back"); XCTAssertEqual(r.sent, 10)
        XCTAssertEqual(waits.max(), SendRetryPolicy.maxDelay)
        XCTAssertNil(store.refusedThreadId)
        // An older companion's words for it may be a real refusal too: they are not tried for ever.
        let refused = APIError.server(status: 409, code: "not_org_node", message: "x", serverHash: nil, serverContent: nil)
        r = await go(Array(repeating: refused, count: 9), press)
        XCTAssertFalse(r.ok); XCTAssertEqual(r.sent, SendRetryPolicy.maxAttempts + 1)
        r = await go(Array(repeating: away, count: 9), .watch(true))
        XCTAssertTrue(r.ok, "every write waits for the Mac, not only what he read"); XCTAssertEqual(r.sent, 10)
    }

    /// A press that goes again does what he pressed for and nothing else: a card's own Acknowledge names no
    /// reply, so words filed while it waited are never read by it; an older change is not sent over a newer one.
    func testAPressThatGoesAgainReadsNothingNewAndUndoesNothingNewer() async throws {
        let row = try twoAnswers("th-u8")
        let away = APIError.server(status: 503, code: "primary_only", message: "x", serverHash: nil, serverContent: nil)
        var errors: [Error] = []
        var sent: [OrgThreadEdit] = []
        let store = OrgThreadsStore(taskId: "node-later", threads: [row], cache: nil,
                                    read: { OrgThreadsRead(threads: [row], shownCount: 1, closedCount: 0) },
                                    answered: { _, edit in
                                        sent.append(edit)
                                        if !errors.isEmpty { throw errors.removeFirst() }
                                        return OrgThreadWriteAnswer()
                                    })
        store.pause = { _ in }
        store.readOne = { _, _ in row }
        errors = [away]
        var ok = await store.edit(row.id, .acknowledge)
        XCTAssertTrue(ok); XCTAssertEqual(sent, [.acknowledge, .acknowledge], "the card holds what he saw: it goes again")

        var newer = row
        newer.replyAt = "2026-12-24T09:00:00.000Z"
        store.readOne = { [newer] _, _ in newer }
        errors = [away]; sent = []
        ok = await store.edit(row.id, .acknowledge)
        XCTAssertFalse(ok); XCTAssertEqual(sent, [.acknowledge], "it would have read words he never saw")

        // What the card holds now cannot be read: nothing is written blind.
        struct Gone: Error {}
        store.readOne = { _, _ in throw Gone() }
        errors = [away]; sent = []
        ok = await store.edit(row.id, .acknowledge)
        XCTAssertFalse(ok); XCTAssertEqual(sent, [.acknowledge])

        // Watch on waits, he takes it off meanwhile: the older "on" is not sent after it.
        errors = [away]; sent = []
        store.pause = { [weak store] _ in
            store?.pause = { _ in }
            _ = await store?.edit(row.id, .watch(false))
        }
        ok = await store.edit(row.id, .watch(true))
        XCTAssertTrue(ok); XCTAssertEqual(sent, [.watch(true), .watch(false)])
        XCTAssertNil(store.refusedThreadId)
    }

    /// Two presses on one card with the Mac away: both are on their way, and both stay drawn as he made them.
    /// (The card kept only his last one, so the first came back unread.) They go in the order he made them: the second one's
    /// turn comes with the first one's answer (`KeptWrites`).
    func testTwoPressesOnOneCardBothStandWhileTheyWait() async throws {
        let row = try twoAnswers("th-u9")
        let away = APIError.server(status: 503, code: "primary_only", message: "x", serverHash: nil, serverContent: nil)
        var isAway = true, went: [OrgThreadEdit] = []
        KeptWrites.eraseAll()
        let store = OrgThreadsStore(taskId: "node-two", threads: [row], cache: nil,
                                    read: { OrgThreadsRead(threads: [row], shownCount: 1, closedCount: 0) },
                                    answered: { _, edit in if isAway { throw away }; went.append(edit); return OrgThreadWriteAnswer() })
        let waiting = expectation(description: "the first press waits")
        waiting.assertForOverFulfill = false
        store.pause = { _ in waiting.fulfill(); while isAway { await Task.yield() } }
        let marks = { store.threads?.first?.messages.map { $0.readAt != nil } }
        XCTAssertEqual(marks(), [false, false])
        let edits = row.messages.map { m in OrgThreadEdit.ackAnswers([OrgThreadAckSeen(id: m.id, at: m.answer?.at ?? m.at)]) }
        let presses = edits.map { edit in Task { await store.edit(row.id, edit) } }
        await fulfillment(of: [waiting], timeout: 5)
        XCTAssertEqual(KeptWrites.all().count, 2)
        XCTAssertEqual(marks(), [true, true], "one of his two presses came back")
        isAway = false
        for p in presses { let ok = await p.value; XCTAssertTrue(ok) }
        XCTAssertEqual(went, edits)
        XCTAssertEqual(KeptWrites.all(), [])
        XCTAssertEqual(store.writing, [])
    }
}
