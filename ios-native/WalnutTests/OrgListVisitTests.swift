import XCTest
@testable import Walnut

/// The Threads list left for the chat and come back to (2026-12-25: it stood at its top, and the messages he
/// had opened were folded again).
@MainActor
final class OrgListVisitTests: XCTestCase {
    private func laid(_ key: String, card: Bool = false, _ y: CGFloat, _ height: CGFloat) -> OrgListPlace.Laid {
        .init(key: key, thread: "th-1", card: card, frame: CGRect(x: 0, y: y, width: 300, height: height))
    }

    func testTheMessageHeReadIsHeldWhenWhatStoodAboveItFolds() {
        let place = OrgListPlace.of([laid("th-1", card: true, 100, 2000), laid("a", 160, 700), laid("b", 868, 900), laid("c", 1776, 200)], seen: 800...1500)
        XCTAssertEqual(place.rows.first, .init(key: "b", thread: "th-1", top: 68))
        // "a" is one line now: "b" stands 656 points higher in the list, and at the same height on his screen.
        let now = ["th-1": CGRect(x: 0, y: 100, width: 300, height: 1344), "a": CGRect(x: 0, y: 160, width: 300, height: 44), "b": CGRect(x: 0, y: 212, width: 300, height: 900)]
        XCTAssertEqual(place.y { now[$0] }, 144)
    }

    func testAMessageLongerThanTheScreenIsHeldWhereHeReadInIt() {
        let place = OrgListPlace.of([laid("th-1", card: true, 100, 3000), laid("a", 160, 2500)], seen: 1000...1700)
        XCTAssertEqual(place.rows.first, .init(key: "a", thread: "th-1", top: -840))
        XCTAssertEqual(place.y { _ in CGRect(x: 0, y: 160, width: 300, height: 2500) }, 1000)
        XCTAssertEqual(place.y { _ in CGRect(x: 0, y: 160, width: 300, height: 44) }, 160, "folded to its line, the line is at the top")
    }

    func testWhatIsGoneGivesWayToTheNextOne() {
        let place = OrgListPlace.of([laid("th-1", card: true, 0, 3000), laid("a", 160, 1600), laid("b", 1768, 900)], seen: 900...1600)
        let now = ["b": CGRect(x: 0, y: 300, width: 300, height: 900)]
        XCTAssertEqual(place.y { now[$0] }, 256, "the message after it, a line's room over it")
        XCTAssertEqual(place.y { $0 == "th-1" ? CGRect(x: 0, y: 40, width: 300, height: 60) : nil }, 40, "else its card")
        XCTAssertNil(place.y { _ in nil })
    }

    func testAtTheVeryTopThereIsNothingToGoBackTo() {
        XCTAssertEqual(OrgListPlace.of([laid("th-1", card: true, 12, 300)], seen: 0...700).rows, [])
    }

    func testWhatHeOpenedStaysOpenAndClearAllFoldsIt() {
        let visit = OrgListVisit()
        visit.card("th-1").opened = true
        visit.card("th-1").set(["a", "b"], open: true)
        XCTAssertTrue(visit.card("th-1").isOpen(["z", "a", "b"]), "one more handled message joined the line he opened")
        XCTAssertFalse(visit.card("th-1").isOpen(["c"]))
        visit.card("watching|th-1")[.chips] = true
        visit.card("th-2")[.description] = true
        visit.putAway(["th-1"])
        XCTAssertNil(visit.card("th-1").opened)
        XCTAssertFalse(visit.card("th-1").isOpen(["a", "b"]))
        XCTAssertFalse(visit.card("watching|th-1")[.chips])
        XCTAssertTrue(visit.card("th-2")[.description], "no other card's")
        visit.startOver("node")
        XCTAssertFalse(visit.card("th-2")[.description])
    }
}
