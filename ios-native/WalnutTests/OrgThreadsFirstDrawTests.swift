import XCTest
@testable import Walnut

/// The Threads list's first draw, a few cards a frame (`OrgThreadsFirstDraw`): which cards each
/// draw lays out, that a card the page was opened on is always in, and that a list drawn whole
/// stays whole.
final class OrgThreadsFirstDrawTests: XCTestCase {
    private func ids(_ n: Int) -> [String] { (0..<n).map { "t\($0)" } }

    func testFirstBatchIsAPrefixOfTheDisplayOrder() {
        let d = OrgThreadsFirstDraw().draw(ids(36), focus: nil)
        XCTAssertEqual(d.only, Set(ids(OrgThreadsFirstDraw.firstBatch)))
        XCTAssertEqual(d.reach, OrgThreadsFirstDraw.firstBatch)
        XCTAssertEqual(d.total, 36)
        XCTAssertFalse(d.whole)
        XCTAssertTrue(d.shows("t0"))
        XCTAssertFalse(d.shows("t\(OrgThreadsFirstDraw.firstBatch)"))
    }

    func testAFocusNearTheTopStillHasAScreenBelowIt() {
        let d = OrgThreadsFirstDraw().draw(ids(36), focus: "t1")
        XCTAssertEqual(d.only, Set(ids(max(OrgThreadsFirstDraw.firstBatch, 2 + OrgThreadsFirstDraw.pastFocus))))
    }

    func testFocusBeyondTheFirstBatchIsReachedWithAScreenMore() {
        let p = OrgThreadsFirstDraw.pastFocus
        let d = OrgThreadsFirstDraw().draw(ids(40), focus: "t20")
        XCTAssertEqual(d.reach, 21 + p)
        XCTAssertEqual(d.only, Set(ids(21 + p)))
        XCTAssertTrue(d.shows("t20"))
        XCTAssertTrue(d.shows("t\(20 + p)"))
        XCTAssertFalse(d.shows("t\(21 + p)"))
    }

    func testFocusNearTheEndDrawsEveryCard() {
        let d = OrgThreadsFirstDraw().draw(ids(36), focus: "t\(36 - OrgThreadsFirstDraw.pastFocus)")
        XCTAssertNil(d.only)
        XCTAssertEqual(d.reach, 36)
    }

    func testFocusNotOnTheListIsIgnored() {
        let d = OrgThreadsFirstDraw().draw(ids(36), focus: "elsewhere")
        XCTAssertEqual(d.reach, OrgThreadsFirstDraw.firstBatch)
    }

    func testFewerCardsThanABatchDrawEveryCardAndTheNextFrameIsWhole() {
        var first = OrgThreadsFirstDraw()
        let d = first.draw(ids(3), focus: nil)
        XCTAssertNil(d.only)
        XCTAssertFalse(d.whole)
        first.grow(after: d)
        XCTAssertTrue(first.whole)
        XCTAssertTrue(first.draw(ids(3), focus: nil).whole)
    }

    func testADrawWithNoCardsSpendsNothingAndTheFirstBatchWaitsForCards() {
        // An empty copy, or every group folded: the server's read that follows still batches.
        var first = OrgThreadsFirstDraw()
        let empty = first.draw([], focus: nil)
        XCTAssertEqual(empty.total, 0)
        XCTAssertFalse(empty.fills)
        XCTAssertNil(first.noteStep(empty))
        first.grow(after: empty)
        XCTAssertFalse(first.whole)
        let d = first.draw(ids(36), focus: nil)
        XCTAssertTrue(d.fills)
        XCTAssertEqual(d.only, Set(ids(OrgThreadsFirstDraw.firstBatch)))
        XCTAssertEqual(first.noteStep(d), "firstBatch")
    }

    func testACardDrawnOnceStaysDrawnWhenTheOrderChangesUnderTheFill() {
        // Frame one draws t0...t5; then a group opens above them with five cards.
        var first = OrgThreadsFirstDraw()
        let list = ids(30)
        first.grow(after: first.draw(list, focus: nil))
        let above = (0..<5).map { "n\($0)" }
        let d = first.draw(above + list, focus: nil)
        for id in ids(OrgThreadsFirstDraw.firstBatch) { XCTAssertTrue(d.shows(id), "\(id) left the stack") }
        // The new reach still counts in display order: the cards above come in first.
        for id in above { XCTAssertTrue(d.shows(id)) }
        // A card that left the list is not kept for it.
        let gone = first.draw(Array(list.dropFirst()), focus: nil)
        XCTAssertFalse(gone.only?.contains("t0") ?? false)
    }

    func testDrawWholeDrawsEveryCardAtOnce() {
        var first = OrgThreadsFirstDraw()
        first.grow(after: first.draw(ids(30), focus: nil))
        first.drawWhole()
        XCTAssertTrue(first.whole)
        XCTAssertNil(first.draw(ids(30), focus: nil).only)
    }

    func testTheGroupOrderIsThePagesOrderBothWays() {
        XCTAssertEqual(OrgThreadGroupFolds.drawOrder(on: true),
                       ["needs", "read", "watching", "working", "waiting", "known", "finished", "closed", "archived", "triage"])
        XCTAssertEqual(OrgThreadGroupFolds.drawOrder(on: false),
                       ["triage", "watching", "needs", "read", "working", "waiting", "known", "finished", "closed", "archived"])
        // A folded group draws none of its cards.
        let order = OrgThreadsFirstDraw.order(foldsOn: true, isOpen: { $0 != "read" }) { ["\($0)-1"] }
        XCTAssertEqual(order.first, "needs-1")
        XCTAssertFalse(order.contains("read-1"))
        XCTAssertEqual(order.last, "triage-1")
    }

    func testACardDrawnTwiceCountsOnce() {
        // Watching's copy of a card, then the card in its own group.
        let d = OrgThreadsFirstDraw.draw(["a", "b", "a", "c", "d", "b", "e", "f", "g", "h"], focus: nil, limit: 6)
        XCTAssertEqual(d.total, 8)
        XCTAssertEqual(d.only, ["a", "b", "c", "d", "e", "f"])
    }

    func testEachFrameAddsABatchUntilWholeAndWholeStaysWhole() {
        var first = OrgThreadsFirstDraw()
        let b = OrgThreadsFirstDraw.batch, n = OrgThreadsFirstDraw.firstBatch
        let total = n + 2 * b + 1
        let list = ids(total)
        var reaches: [Int] = []
        var frames = 0
        while !first.whole, frames < 50 {
            let d = first.draw(list, focus: nil)
            reaches.append(d.reach)
            first.grow(after: d)
            frames += 1
        }
        XCTAssertTrue(first.whole)
        // Every reach grows by one batch from the first; the batch after the last reaches every
        // card, so the list is whole.
        XCTAssertEqual(reaches, [n, n + b, n + 2 * b])
        XCTAssertGreaterThanOrEqual((reaches.last ?? 0) + b, total)
        // Whole: every card of any later list draws, at once, and growing changes nothing.
        let later = first.draw(ids(80), focus: "t3")
        XCTAssertNil(later.only)
        XCTAssertTrue(later.whole)
        first.grow(after: later)
        XCTAssertTrue(first.whole)
    }

    func testTheFillGrowsFromWhereAFocusReached() {
        var first = OrgThreadsFirstDraw()
        let d = first.draw(ids(40), focus: "t20")
        first.grow(after: d)
        XCTAssertEqual(first.limit, d.reach + OrgThreadsFirstDraw.batch)
    }

    func testTheProbeNotesTheFirstBatchThenTheWholeListOnce() {
        var first = OrgThreadsFirstDraw()
        let d = first.draw(ids(2), focus: nil)
        XCTAssertEqual(first.noteStep(d), "firstBatch")
        XCTAssertNil(first.noteStep(d))
        first.grow(after: d)
        XCTAssertEqual(first.noteStep(d), "wholeList")
        XCTAssertNil(first.noteStep(d))
    }
}
