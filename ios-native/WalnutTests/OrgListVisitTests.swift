import XCTest
@testable import Walnut

/// The Threads list left for the chat and come back to (2026-12-25: it stood at its top, and the messages he
/// had opened were folded again).
@MainActor
final class OrgListVisitTests: XCTestCase {
    private func laid(_ key: String, card: String? = "th-1", _ y: CGFloat, _ height: CGFloat) -> OrgListPlace.Laid {
        .init(key: key, thread: "th-1", card: card, frame: CGRect(x: 0, y: y, width: 300, height: height))
    }
    private func box(_ y: CGFloat, _ height: CGFloat) -> CGRect { CGRect(x: 0, y: y, width: 300, height: height) }
    /// Every row found at its frame in `now`; the others are gone.
    private func y(_ place: OrgListPlace, _ now: [String: CGRect]) -> CGFloat? { place.y { now[$0.key].map { .at($0) } ?? .gone }?.y }

    func testTheMessageHeReadIsHeldWhenWhatStoodAboveItFolds() {
        let place = OrgListPlace.of([laid("th-1", card: nil, 100, 2000), laid("a", 160, 700), laid("b", 868, 900), laid("c", 1776, 200)], seen: 800...1500)
        XCTAssertEqual(place.rows.first, .init(key: "b", thread: "th-1", card: "th-1", top: 68))
        // "a" is one line now: "b" stands 656 points higher in the list, and at the same height on his screen.
        XCTAssertEqual(y(place, ["th-1": box(100, 1344), "a": box(160, 44), "b": box(212, 900)]), 144)
    }

    func testAMessageLongerThanTheScreenIsHeldWhereHeReadInIt() {
        let place = OrgListPlace.of([laid("th-1", card: nil, 100, 3000), laid("a", 160, 2500)], seen: 1000...1700)
        XCTAssertEqual(place.rows.first, .init(key: "a", thread: "th-1", card: "th-1", top: -840))
        XCTAssertEqual(y(place, ["a": box(160, 2500)]), 1000)
        XCTAssertEqual(y(place, ["a": box(160, 44)]), 160, "folded to its line, the line is at the top")
    }

    func testWhatIsGoneGivesWayToTheNextOne() {
        let place = OrgListPlace.of([laid("th-1", card: nil, 0, 3000), laid("a", 160, 1600), laid("b", 1768, 900)], seen: 900...1600)
        XCTAssertEqual(y(place, ["b": box(300, 900)]), 256, "the message after it, a line's room over it")
        XCTAssertEqual(y(place, ["th-1": box(40, 60)]), 40, "else its card")
        XCTAssertNil(y(place, [:]))
    }

    /// Deep in a long list its card is an empty space at first: he goes there and it is built, never to a
    /// neighbour that happens to be laid out.
    func testAMessageInACardNotBuiltYetIsReachedThroughItsCard() throws {
        let place = OrgListPlace.of([laid("th-1", card: nil, 4000, 3000), laid("a", 4100, 700), laid("b", 4900, 900)], seen: 4800...5500)
        XCTAssertEqual(place.rows.first?.key, "b")
        let far = try XCTUnwrap(place.y { $0.card == nil ? .at(self.box(9000, 900)) : .inside(self.box(9000, 900)) })
        XCTAssertEqual(far.y, 9000)
        XCTAssertFalse(far.there, "it has not come back yet")
        let built = try XCTUnwrap(place.y { $0.key == "b" ? .at(self.box(9800, 900)) : .gone })
        XCTAssertEqual(built.y, 9700)
        XCTAssertTrue(built.there)
    }

    /// The list's own look-up: a message in a card that is an empty space, one folded in a line, one gone.
    func testTheListFindsAMessageInsideAnEmptySpaceAndInAFoldedLine() {
        let list = OrgCardWindow(), visits = (0..<4).map { _ in OrgCardWindow.Visit() }
        // The list holds a view weakly, as the page's own views do: they stay until every look-up is done.
        defer { withExtendedLifetime(visits) {} }
        list.opens = true
        for (i, id) in ["th-1", "th-2", "th-3"].enumerated() {
            let slot = list.slot(id, thread: id, shows: 0, view: visits[i])
            list.laidOut(slot, by: visits[i], frame: box(CGFloat(i) * 912, 900), shows: 0)
        }
        func row(_ box: String, of card: String) -> OrgListPlace.Row { .init(key: "\(card)\n\(box)", thread: card, card: card, top: 0) }
        XCTAssertEqual(list.find(row("a", of: "th-3")), .inside(box(1824, 900)), "past the first cards: not built yet")
        XCTAssertEqual(list.find(row("a", of: "th-1")), .gone)
        list.laidOut(line: "a", card: "th-1", .init(keys: ["a", "b"], frame: box(60, 44)))
        XCTAssertEqual(list.find(row("b", of: "th-1")), .at(box(60, 44)), "folded in a line, it is that line")
        XCTAssertEqual(list.find(row("b", of: "th-2")), .gone, "another card's line")
        let slot = list.slot("th-1\nb", thread: "th-1", shows: 0, card: "th-1", view: visits[3])
        list.laidOut(slot, by: visits[3], frame: box(120, 300), shows: 0)
        XCTAssertEqual(list.find(row("b", of: "th-1")), .at(box(120, 300)), "the line opened")
    }

    /// Whoever takes over (his scroll, a push, his send) cancels the way back: the list is shown at once.
    func testAWayBackThatIsCancelledStillShowsTheList() async {
        let visit = OrgListVisit(), window = OrgCardWindow(), feed = OrgThreadFeedHold()
        let place = OrgListPlace(rows: [.init(key: "th-1", thread: "th-1", top: 0)])
        var shown = false
        let back = Task { @MainActor in await visit.comeBack(to: place, window, feed) { shown = true } }
        back.cancel()
        await back.value
        XCTAssertTrue(shown)
    }

    func testAtTheVeryTopThereIsNothingToGoBackTo() {
        XCTAssertEqual(OrgListPlace.of([laid("th-1", card: nil, 12, 300)], seen: 0...700).rows, [])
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
