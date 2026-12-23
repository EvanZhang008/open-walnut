import XCTest
@testable import Walnut

/// A thread card with the keys of each conversation at its bottom (threads_keys_below): what each
/// conversation and the card say of themselves, what "Acknowledge n replies" reads, what a Reply
/// names, and which conversation the card's one field files his words under.
@MainActor
final class OrgKeysBelowTests: XCTestCase {
    private typealias Box = OrgThreadBoxes.Box
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func seen(_ id: String) -> OrgThreadAckSeen { OrgThreadAckSeen(id: id, at: "2026-12-04T09:01:00.000Z") }

    private func box(_ key: String, _ kind: OrgThreadBoxes.Kind = .answer, ack: Bool = true, waits: Bool = true) -> Box {
        var b = Box(key: key, kind: kind, messages: [], text: "Words", at: "2026-12-04T09:01:00.000Z")
        if ack { b.ack = seen(key) }
        b.waits = waits
        return b
    }

    private func boxes(_ open: [Box], decision: Box? = nil) -> OrgThreadBoxes.Boxes {
        var b = OrgThreadBoxes.Boxes()
        b.open = open
        b.decision = decision
        return b
    }

    /// Two questions, each answered; `status5` as the server serves it.
    private func thread(_ status5: String) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"th-1","title":"Seedling light","state":"answered","createdAt":"2026-12-04T09:00:00.000Z","updatedAt":"2026-12-04T09:06:00.000Z"\(status5),
         "messages":[{"id":"tm-aaaa01","at":"2026-12-04T09:00:00.000Z","text":"How much light?","via":"chat","answer":{"text":"Fourteen hours.","at":"2026-12-04T09:01:00.000Z"}},
                     {"id":"tm-aaaa02","at":"2026-12-04T09:05:00.000Z","text":"Which lamp?","via":"chat","readsNothing":true,"answer":{"text":"The tall one.","at":"2026-12-04T09:06:00.000Z"}}]}
        """.utf8))
    }

    func testInForceNeedsTheBoxedCard() {
        XCTAssertTrue(OrgKeysBelow.inForce { _ in true })
        XCTAssertFalse(OrgKeysBelow.inForce { $0 != OrgKeysBelow.experimentID })
        XCTAssertFalse(OrgKeysBelow.inForce { $0 == OrgKeysBelow.experimentID }, "a card drawn without boxes has no conversation to put keys in")
    }

    func testAConversationAsksToBeReadExactlyWhenItHasTheKey() {
        for kind in [OrgThreadBoxes.Kind.answer, .holding, .waiting, .update, .opener] {
            for ack in [true, false] {
                for earlier in [true, false] {
                    let s = OrgKeysBelow.status(box("tm-aaaa01", kind, ack: ack), earlier: earlier, closed: false)
                    XCTAssertEqual(s == .read, ack && !earlier, "\(kind) ack \(ack) earlier \(earlier): \(s)")
                    XCTAssertNotEqual(s, .decide, "only the decision asks him to decide")
                }
            }
        }
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", .waiting, ack: false), earlier: false, closed: false), .wip)
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", .waiting, ack: false, waits: false), earlier: false, closed: false), .acknowledged,
                       "the server marked it answered past")
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01"), earlier: false, closed: false, writing: true), .wip, "still being written")
        XCTAssertEqual(OrgKeysBelow.status(box("decision", .decision, ack: false), earlier: false, closed: false), .decide)
        XCTAssertEqual(OrgKeysBelow.status(box("decision", .decision, ack: false), earlier: false, closed: true), .acknowledged)
    }

    func testOnlyWhatAsksHimIsNotGrey() {
        XCTAssertEqual(OrgKeysBelow.Status.allCases.filter(\.asksHim), [.decide, .read])
    }

    func testTheCardsStatusAgreesWithItsConversations() {
        func head(_ served: String?, _ b: OrgThreadBoxes.Boxes?, closed: Bool = false, snoozed: Bool = false, key: Bool = false) -> OrgKeysBelow.Status? {
            OrgKeysBelow.headStatus(served: served, boxes: b, closed: closed, snoozed: snoozed, cardKey: key)
        }
        let unread = boxes([box("tm-aaaa01")]), read = boxes([box("tm-aaaa01", ack: false)])
        XCTAssertNil(head(nil, unread), "a server with no statuses: the card keeps its old word")
        XCTAssertNil(head("some_new_word", unread), "a status this build does not know")
        XCTAssertEqual(head("wip", unread), .read)
        XCTAssertEqual(head("read", read), .wip, "nothing on it to read: never a card asking for what it does not show")
        XCTAssertEqual(head("read", read, closed: true), .done)
        XCTAssertEqual(head("read", read, key: true), .read, "its own Acknowledge is there to press")
        XCTAssertEqual(head("read", boxes([box("tm-aaaa01")], decision: box("decision", .decision, ack: false))), .decide)
        XCTAssertEqual(head("wait", unread, snoozed: true), .wait, "he snoozed it himself")
        XCTAssertEqual(head("wait", unread), .read)
        XCTAssertEqual(head("done", read), .done)
    }

    func testAcknowledgeNRepliesReadsOnlyWhatHeReadToItsEnd() {
        let three = boxes([box("tm-aaaa01"), box("tm-aaaa02"), box("tm-aaaa03"), box("tm-aaaa04", .waiting, ack: false)])
        func all(_ b: OrgThreadBoxes.Boxes?, greyed: Set<String> = [], read: Set<String>, closed: Bool = false) -> OrgKeysBelow.AckAll? {
            OrgKeysBelow.ackAll(b, closed: closed, greyed: greyed) { read.contains($0.id) }
        }
        XCTAssertNil(all(three, read: []), "nothing read yet: no key")
        XCTAssertEqual(all(three, read: ["tm-aaaa01", "tm-aaaa03"]), .reads([seen("tm-aaaa01"), seen("tm-aaaa03")]))
        XCTAssertEqual(all(three, greyed: ["tm-aaaa01"], read: ["tm-aaaa01", "tm-aaaa03"]), .reads([seen("tm-aaaa03")]))
        XCTAssertEqual(all(three, greyed: ["tm-aaaa01", "tm-aaaa02", "tm-aaaa03"], read: []), .done, "the key stays in its place, off")
        XCTAssertNil(all(boxes([box("tm-aaaa01")]), read: ["tm-aaaa01"]), "one conversation has its own key")
        XCTAssertNil(all(three, read: ["tm-aaaa01"], closed: true))
        XCTAssertNil(all(nil, read: []))
        XCTAssertEqual(OrgKeysBelow.ackAllLabel(1), "Acknowledge 1 reply")
        XCTAssertEqual(OrgKeysBelow.ackAllLabel(4), "Acknowledge 4 replies")
    }

    func testAnAnswerIsReadOnceItsStartAndItsEndWereOnScreen() {
        let r = OrgReadToEnd()
        let a = seen("tm-aaaa01")
        r.saw("th-1", a, .last)
        r.saw("th-1", a, .last)
        XCTAssertFalse(r.isRead("th-1", a), "its end alone")
        r.saw("th-1", a, .first)
        XCTAssertTrue(r.isRead("th-1", a))
        XCTAssertFalse(r.isRead("th-2", a), "another thread")
        XCTAssertFalse(r.isRead("th-1", OrgThreadAckSeen(id: a.id, at: "2026-12-04T10:00:00.000Z")), "the answer written again")
    }

    func testAReplyNamesItsConversationAndNeverTheDecision() {
        let b = box("tm-aaaa01")
        XCTAssertEqual(OrgKeysBelow.replyRef(b, reads: true).at, OrgThreadBoxes.ref(b)?.at)
        XCTAssertNotNil(OrgThreadBoxes.ref(b)?.at)
        XCTAssertEqual(OrgKeysBelow.replyRef(b, reads: false), .init(re: "tm-aaaa01", at: nil), "nothing left there to read")
        for key in ["decision", "h-3"] {
            XCTAssertEqual(OrgKeysBelow.replyRef(box(key, .decision, ack: false), reads: true), .init(re: "description", at: nil))
        }
    }

    /// The words in the card's field go where he meant when he began them, whatever comes while he types.
    func testTheCardsFieldKeepsTheTargetHeBeganFor() throws {
        let two = OrgThreadBoxes.of(try thread(""), shared: [], decision: false, now: now)
        func go(_ b: OrgThreadBoxes.Boxes?, open: String? = nil, lock: String?, greyed: Set<String> = []) -> (String, reads: Bool) {
            switch OrgKeysBelow.fieldTarget(b, open: open, lock: lock, greyed: greyed) {
            case .decision: return ("decision", false)
            case .card: return ("card", false)
            case .conversation(let b, let ref): return (b.key, ref.at != nil)
            }
        }
        let ask = OrgKeysBelow.decisionLock("Which colour?")
        XCTAssertTrue(go(two, lock: nil) == ("tm-aaaa02", true), "the newest")
        XCTAssertTrue(go(two, lock: "tm-aaaa01") == ("tm-aaaa01", true), "a newer one never takes them")
        XCTAssertTrue(go(two, lock: "tm-aaaa01", greyed: ["tm-aaaa01"]) == ("tm-aaaa01", false), "acknowledged meanwhile")
        XCTAssertTrue(go(two, lock: "tm-ffff09") == ("tm-aaaa02", false), "gone: the newest, which they were not begun for, is not read")

        var behind = two
        behind.earlier = [behind.open.removeFirst()]
        XCTAssertTrue(go(behind, lock: "tm-aaaa01") == ("tm-aaaa01", false), "behind Earlier it is still that one")

        // A question opens while he types to the first: his words never answer it.
        var deciding = two
        deciding.decision = box("decision", .decision, ack: false)
        XCTAssertTrue(go(deciding, open: ask, lock: "tm-aaaa01") == ("tm-aaaa01", true))
        XCTAssertTrue(go(deciding, open: ask, lock: nil) == ("decision", false))
        XCTAssertTrue(go(deciding, open: ask, lock: ask) == ("decision", false))
        XCTAssertTrue(go(deciding, open: OrgKeysBelow.decisionLock("Which size?"), lock: ask) == ("tm-aaaa02", false), "another question: no answer to it")
        XCTAssertTrue(go(two, lock: ask) == ("tm-aaaa02", false), "answered elsewhere: a reply, no answer")
        // The answer to the first comes as the question itself: the box is the decision, under the same key.
        var turned = two
        turned.open.removeFirst()
        turned.decision = box("tm-aaaa01", .decision, ack: false)
        XCTAssertTrue(go(turned, open: ask, lock: "tm-aaaa01") == ("tm-aaaa01", false))
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: ask, lock: "tm-aaaa01"), "typed under it before it asked")
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: ask, lock: OrgKeysBelow.decisionLock("Which size?")), "begun for another question")
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: nil, lock: nil))
        XCTAssertTrue(OrgKeysBelow.answersDecision(open: ask, lock: ask))
        deciding.open = []
        XCTAssertEqual(OrgKeysBelow.fieldTarget(deciding, open: ask, lock: "tm-ffff09", greyed: []),
                       .conversation(try XCTUnwrap(deciding.decision), ref: .init(re: "description", at: nil)), "nothing else to name: still no answer")
        XCTAssertTrue(go(nil, open: ask, lock: nil) == ("decision", false))
        XCTAssertTrue(go(nil, lock: nil) == ("card", false))
    }

    func testTheLineUnderTheFieldSaysWhereHisWordsGo() throws {
        let two = OrgThreadBoxes.of(try thread(""), shared: [], decision: false, now: now)
        func line(_ lock: String?, open: String? = nil) -> String? {
            OrgKeysBelow.fieldLine(OrgKeysBelow.fieldTarget(two, open: open, lock: lock, greyed: []), lock: lock, newest: "tm-aaaa02",
                                   question: "Which colour for the fence by the road?")
        }
        let ask = OrgKeysBelow.decisionLock("Which colour?")
        XCTAssertNil(line(nil), "an empty field says nothing")
        XCTAssertEqual(line("tm-aaaa02"), "Reply to the newest message")
        XCTAssertEqual(line("tm-aaaa01"), "Reply to: How much light?")
        XCTAssertEqual(line(ask, open: ask), "Answers: Which colour for the fence by\u{2026}")
        XCTAssertEqual(line(ask), "That question is no longer open: this goes as a reply to the newest message")
    }

    func testWhereHisWordsGoIsKeptWithTheirDraft() {
        let card = "thread-follow-up:test/\(UUID().uuidString)"
        XCTAssertNil(OrgThreadFollowUpDraft.lock(card: card))
        OrgThreadFollowUpDraft.setLock("tm-aaaa01", card: card)
        XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: card), "tm-aaaa01")
        OrgThreadFollowUpDraft.setLock(nil, card: card)
        XCTAssertNil(OrgThreadFollowUpDraft.lock(card: card))
    }

    func testTheServersStatusIsReadAndNeverBreaksAThread() throws {
        XCTAssertEqual(try thread(#","status5":{"thread":"read","messages":{"tm-aaaa01":"read"}}"#).status5?.thread, "read")
        XCTAssertNil(try thread("").status5)
        XCTAssertNil(try thread(#","status5":{}"#).status5?.thread)
    }
}
