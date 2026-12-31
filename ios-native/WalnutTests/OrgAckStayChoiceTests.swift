import XCTest
@testable import Walnut

/// A choice on a decision holds the card as at the press: the card greys in place like an
/// acknowledged one and leaves with the list's one timer, so the list does not move under the reader
/// (the web's `web/src/components/org/ack-stay.ts` stayChose, othersWait, refuseChoice, newerForHim).
/// Greyed whole, or only its decision box while another box drawn on it still waits; drawn as at the
/// choice whatever the server files of it; ended early only by something newer for the reader.
final class OrgAckStayChoiceTests: XCTestCase {
    private typealias S = OrgAckStay.Stays
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private var hold: TimeInterval { OrgAckStay.holdSeconds }

    /// A card waiting on a decision: the node's question, two options.
    private func decision(_ id: String = "th-d") throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Fence paint","state":"needs","one_card":true,"shown":true,"counted":true,
         "createdAt":"2026-12-09T09:00:00.000Z","updatedAt":"2026-12-09T09:01:00.000Z",
         "reply":"Which colour for the fence?","replyAt":"2026-12-09T09:01:00.000Z",
         "options":[{"id":"o1","label":"Sage green","recommended":true},{"id":"o2","label":"Slate grey"}],
         "messages":[{"id":"tm-a1","at":"2026-12-09T09:00:00.000Z","text":"Paint the fence?","via":"chat",
                      "answer":{"text":"Which colour for the fence?","at":"2026-12-09T09:01:00.000Z"}}]}
        """.utf8))
    }

    /// The row as the server files the choice: its words a new message waiting for an answer, the
    /// answers before them read, the card the node's turn and out of the reader's view.
    private func filed(_ t: OrgThread, words: String = "Sage green") -> OrgThread {
        var c = t
        c.messages[0].readAt = "2026-12-09T09:02:00.000Z"
        c.messages.append(OrgThreadMessage(id: "tm-b2", at: "2026-12-09T09:02:00.000Z", text: words, via: "follow-up"))
        c.state = "working"
        c.shown = false
        c.counted = false
        c.updatedAt = "2026-12-09T09:02:00.000Z"
        return c
    }

    func testAChoiceWithNothingElseWaitingGreysTheCardWholeDrawnAsAtHisChoice() throws {
        let row = try decision()
        var s = S()
        s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: false, at: t0)
        XCTAssertTrue(s.greyed(row.id))
        XCTAssertEqual(s.choseWord(row.id), "Chose Sage green")
        XCTAssertNil(s.choseWord(row.id, box: true), "greyed whole, the decision box says nothing of its own")
        XCTAssertEqual(OrgAckStay.stateWord(s.choseWord(row.id)!), "Chose", "the head says the stay's one word")
        XCTAssertEqual(s.end, t0.addingTimeInterval(hold))
        // The server files the words, marks the answer before them read and moves the card: no news.
        let after = filed(row)
        s.settle([after]) { _ in "working" }
        XCTAssertTrue(s.greyed(row.id), "the server filing his choice ended the stay")
        XCTAssertEqual(s.drawn([after]), [row], "the card is not drawn as at his choice")
        // Its row gone from the list (a lead's list without the thread once the choice is filed).
        s.settle([]) { _ in nil }
        XCTAssertTrue(s.greyed(row.id), "the row gone from the list ended the stay")
        XCTAssertEqual(s.drawn([]), [row], "the card gone from the list is not drawn where it stood")
        XCTAssertEqual(s.releasedIDs, [row.id], "it does not leave with the list's timer")
        s.release([row.id])
        XCTAssertTrue(s.isEmpty)
    }

    func testAnotherBoxStillWaitingGreysOnlyTheDecisionBox() throws {
        let row = try decision()
        var s = S()
        s.choose(row, word: OrgStatusWords.replied, owed: true, at: t0)
        XCTAssertFalse(s.greyed(row.id), "the card greyed whole with another box still waiting for him")
        XCTAssertEqual(s.greyedBoxes(row.id), [OrgAckStay.decisionBox])
        XCTAssertEqual(s.choseWord(row.id, box: true), "Replied")
        XCTAssertNil(s.choseWord(row.id))
        XCTAssertEqual(OrgAckStay.stateWord("Replied"), "Replied")
        XCTAssertEqual(s.drawn([filed(row, words: "Use the green")]), [row], "the card is not drawn as at his choice")
        // The other box is acknowledged: it greys in place too, the choice still held.
        s.pressBoxes(row, ids: ["description"], at: t0.addingTimeInterval(30))
        XCTAssertEqual(s.greyedBoxes(row.id), [OrgAckStay.decisionBox, "description"])
        XCTAssertTrue(s.heldByChoice(row.id))
        XCTAssertEqual(s.end, t0.addingTimeInterval(30 + hold), "the box press did not restart the one timer")
        // The card's own Acknowledge on a card held by a choice greys it whole, still as at the choice.
        s.press(row, at: t0.addingTimeInterval(40))
        XCTAssertTrue(s.greyed(row.id))
        XCTAssertEqual(s.choseWord(row.id), "Replied")
        XCTAssertEqual(s.drawn([filed(row)]), [row])
    }

    func testWholeOrDecisionBoxIsReadFromTheBoxesTheCardDraws() {
        // An update box has no message, so no read mark to judge it by: it is drawn with its Acknowledge.
        var update = OrgThreadBoxes.Box(key: "description", kind: .update, messages: [], text: "The paint shop opens at nine.", at: "2026-12-09T09:01:30.000Z")
        update.ack = OrgThreadAckSeen(id: "description", at: update.at)
        let ask = OrgThreadBoxes.Box(key: "decision", kind: .decision, messages: [], text: "Which colour?", at: "2026-12-09T09:01:00.000Z")
        let boxes = OrgThreadBoxes.Boxes(decision: ask, open: [update])
        XCTAssertEqual(OrgAckStay.othersWait(boxes, greyed: []), true, "an update drawn with its Acknowledge did not hold the card")
        XCTAssertEqual(OrgAckStay.othersWait(boxes, greyed: ["description"]), false, "a box he greyed in this stay still counted")
        XCTAssertEqual(OrgAckStay.othersWait(OrgThreadBoxes.Boxes(decision: ask), greyed: []), false, "the decision itself counted as another box")
        XCTAssertNil(OrgAckStay.othersWait(nil, greyed: []), "a card with no boxes drawn has no answer from them")
        XCTAssertEqual(OrgAckStay.stayKey(ask), OrgAckStay.decisionBox)
        XCTAssertEqual(OrgAckStay.stayKey(update), "description")
    }

    func testTheStayEndsEarlyOnNewerNodeWordsButNeverOnHisOwn() throws {
        let row = try decision()
        var s = S()
        s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: false, at: t0)
        var after = filed(row)
        s.settle([after]) { _ in "working" }
        XCTAssertTrue(s.greyed(row.id), "his own words ended the stay")
        // The node answers the choice: something newer for the reader, drawn live.
        after.messages[1].answer = .init(text: "Sage green it is, ordered for Friday.", at: "2026-12-09T09:03:00.000Z")
        s.settle([after]) { _ in "read" }
        XCTAssertFalse(s.greyed(row.id), "the node's answer after his choice did not end the stay")
        XCTAssertTrue(s.isEmpty)
        XCTAssertEqual(s.drawn([after]), [after])
        // A node update after the choice (a newer summary) ends it too.
        var t = S()
        t.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: false, at: t0)
        var updated = filed(row)
        updated.reply = "Ordering the green."
        updated.replyAt = "2026-12-09T09:04:00.000Z"
        t.settle([updated]) { _ in "working" }
        XCTAssertTrue(t.isEmpty, "a node update after his choice did not end the stay")
    }

    func testARefusedWriteUndoesTheGreyAndTakesItsTimeBack() throws {
        let row = try decision()
        var s = S()
        let k = s.choose(row, word: OrgAckStay.choseWord("Slate grey"), owed: false, at: t0)
        s.refuseChoice(row.id, was: nil, press: k)
        XCTAssertTrue(s.isEmpty, "a refused choice left the card greyed")
        XCTAssertNil(s.end)
        // With a box greyed before it: put back as it was, that box still greyed, the choice's time taken back.
        var t = S()
        t.pressBoxes(row, ids: ["description"], at: t0)
        let was = t.stays[row.id]
        let kc = t.choose(row, word: OrgAckStay.choseWord("Slate grey"), owed: false, at: t0.addingTimeInterval(50))
        XCTAssertTrue(t.greyed(row.id))
        t.refuseChoice(row.id, was: was, press: kc)
        XCTAssertFalse(t.greyed(row.id))
        XCTAssertFalse(t.heldByChoice(row.id))
        XCTAssertEqual(t.greyedBoxes(row.id), ["description"])
        XCTAssertEqual(t.end, t0.addingTimeInterval(hold), "the refused choice's time was not taken back")
        // Only the decision box greyed, a box greyed since: the card live again, that box kept.
        var u = S()
        let ku = u.choose(row, word: OrgStatusWords.replied, owed: true, at: t0)
        u.pressBoxes(row, ids: ["description"], at: t0.addingTimeInterval(10))
        u.refuseChoice(row.id, was: nil, press: ku)
        XCTAssertFalse(u.heldByChoice(row.id))
        XCTAssertEqual(u.greyedBoxes(row.id), ["description"])
    }

    func testTheCardsOwnAcknowledgeOnAHeldChoiceGreysItWholeAsTheListRoutesIt() throws {
        let row = try decision()
        var s = S()
        s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: true, at: t0)
        // A box's own Acknowledge (one ack id, not the card's key): that box alone, the card as at the choice.
        let box = s.acknowledge(row, ids: ["description"], card: false, takesAway: true, at: t0.addingTimeInterval(10))
        XCTAssertFalse(box.whole, "a box press greyed the card held by his choice whole")
        XCTAssertEqual(s.greyedBoxes(row.id), [OrgAckStay.decisionBox, "description"])
        // The card's own key, as "Acknowledge all · 2" sends it (every entry named): the card greys whole.
        let all = s.acknowledge(row, ids: ["tm-a1", "description"], card: true, takesAway: false, at: t0.addingTimeInterval(20))
        XCTAssertTrue(all.whole, "the card's own Acknowledge all did not grey the held card whole")
        XCTAssertTrue(s.greyed(row.id))
        XCTAssertEqual(s.choseWord(row.id), "Chose Sage green")
        XCTAssertEqual(OrgAckStay.stateWord(s.choseWord(row.id)!), "Chose", "the head does not say Chose")
        XCTAssertEqual(s.drawn([filed(row)]), [row], "the card is not drawn as at his choice")
        XCTAssertEqual(s.end, t0.addingTimeInterval(20 + hold))
        // Refused, the card's grey goes and the decision box alone is greyed again.
        s.refuse(row.id, press: all.key!)
        XCTAssertFalse(s.greyed(row.id))
        XCTAssertEqual(s.choseWord(row.id, box: true), "Chose Sage green")
        // Off a held choice the route is unchanged: a press that takes the card greys it whole, else its boxes.
        let other = try decision("th-o")
        var t = S()
        XCTAssertTrue(t.acknowledge(other, ids: [], card: true, takesAway: true, at: t0).whole)
        XCTAssertFalse(t.acknowledge(try decision("th-p"), ids: ["description"], card: false, takesAway: false, at: t0).whole)
    }

    func testAnOlderChoicesRefusalNeverUndoesANewerOne() throws {
        let row = try decision()
        var s = S()
        let first = s.choose(row, word: OrgAckStay.choseWord("Sage green"), owed: false, at: t0)
        let was = s.stays[row.id]
        s.choose(row, word: OrgStatusWords.replied, owed: false, at: t0.addingTimeInterval(30))
        s.refuseChoice(row.id, was: was, press: first)
        XCTAssertTrue(s.greyed(row.id), "an older choice's refusal undid the newer one")
        XCTAssertEqual(s.choseWord(row.id), "Replied")
        XCTAssertEqual(s.end, t0.addingTimeInterval(30 + hold), "the newer choice's time was taken back")
    }

    func testTheFocusGoesOnToTheNextAcknowledgeWhenOnlyTheDecisionBoxGreys() {
        var update = OrgThreadBoxes.Box(key: "description", kind: .update, messages: [], text: "The paint shop opens at nine.", at: "2026-12-09T09:01:30.000Z")
        update.ack = OrgThreadAckSeen(id: "description", at: update.at)
        let ask = OrgThreadBoxes.Box(key: "tm-a1", kind: .decision, messages: [], text: "Which colour?", at: "2026-12-09T09:01:00.000Z")
        XCTAssertEqual(OrgThreadBoxStack.focusAfterGrey([ask, update], pressed: OrgAckStay.decisionBox, greyed: [OrgAckStay.decisionBox]),
                       "description", "the focus stayed on the hidden options")
        XCTAssertNil(OrgThreadBoxStack.focusAfterGrey([ask, update], pressed: OrgAckStay.decisionBox, greyed: [OrgAckStay.decisionBox, "description"]))
    }

    func testTheWordsMatchTheWeb() throws {
        XCTAssertEqual(OrgAckStay.choseWord("  Sage   green "), "Chose Sage green")
        XCTAssertEqual(OrgAckStay.choseWord(""), "Chose")
        let long = String(repeating: "a", count: 38) + " bcd"
        XCTAssertEqual(OrgAckStay.choseWord(long), "Chose " + String(repeating: "a", count: 38) + "\u{2026}", "a long label is not cut as the web cuts it")
        XCTAssertEqual(OrgAckStay.stateWord("Chose Slate grey"), "Chose")
        // A card that draws no boxes: its row's unread answers decide (holding words are none).
        var row = try decision()
        XCTAssertTrue(OrgAckStay.unreadAnswerLeft(row))
        row.messages[0].readAt = "2026-12-09T09:02:00.000Z"
        XCTAssertFalse(OrgAckStay.unreadAnswerLeft(row))
    }
}
