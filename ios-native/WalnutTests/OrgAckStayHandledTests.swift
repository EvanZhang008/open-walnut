import XCTest
@testable import Walnut

/// A group head says his greyed cards as the web's does (web ThreadGroupHead.tsx groupStayed and
/// stayedWords, pinned by tests/web/node-close-stay.test.ts): his Acknowledge is "acknowledged", a
/// choice or reply that greys a card whole is "handled" (2026-12-13: the phone said every greyed card
/// "acknowledged", a reply's too).
final class OrgAckStayHandledTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func row(_ id: String) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Seedling light","state":"answered","createdAt":"2026-12-09T09:00:00.000Z","updatedAt":"2026-12-09T09:01:00.000Z",
         "messages":[{"id":"tm-1","at":"2026-12-09T09:00:00.000Z","text":"More light?","via":"chat","answer":{"text":"A grow lamp.","at":"2026-12-09T09:01:00.000Z"}}]}
        """.utf8))
    }

    func testTheWordsJoinWhatThereIs() {
        XCTAssertEqual(OrgAckStay.stayedWords(.init(acked: 2)), "2 acknowledged")
        XCTAssertEqual(OrgAckStay.stayedWords(.init(handled: 1)), "1 handled")
        XCTAssertEqual(OrgAckStay.stayedWords(.init(acked: 2, handled: 1)), "2 acknowledged, 1 handled")
        XCTAssertEqual(OrgAckStay.stayedWords(.init()), "")
    }

    func testAChoiceThatGreysTheCardWholeIsHandledAndAnAcknowledgeIsNot() throws {
        var s = OrgAckStay.Stays()
        s.press(try row("th-a"), at: t0)
        s.choose(try row("th-c"), word: "Replied", owed: false, at: t0.addingTimeInterval(1))
        // A choice that leaves another box waiting greys only its box: not greyed whole, so not counted.
        s.choose(try row("th-o"), word: "Chose Oak", owed: true, at: t0.addingTimeInterval(2))
        XCTAssertEqual(s.greyedIDs, ["th-a", "th-c"])
        XCTAssertEqual(s.handledIDs, ["th-c"])
        // His Acknowledge on a card his choice holds keeps it handled (the web counts it by its word).
        s.press(try row("th-o"), at: t0.addingTimeInterval(3))
        XCTAssertEqual(s.handledIDs, ["th-c", "th-o"])
    }
}
