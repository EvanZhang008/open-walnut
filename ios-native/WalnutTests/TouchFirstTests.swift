import XCTest
@testable import Walnut

/// Work nobody waits for holds just after a touch, never for good, and not at all without one.
final class TouchFirstTests: XCTestCase {
    private func left(_ sinceTouch: TimeInterval, waited: TimeInterval = 0) -> TimeInterval {
        TouchFirst.left(now: 100, lastTouch: 100 - sinceTouch, waited: waited)
    }

    func testItHoldsForAMomentAfterATouch() {
        XCTAssertEqual(left(0), TouchFirst.hold)
        XCTAssertEqual(left(0.4), TouchFirst.hold - 0.4, accuracy: 0.001)
        XCTAssertEqual(left(TouchFirst.hold), 0)
        XCTAssertEqual(left(3_600), 0)
        XCTAssertEqual(TouchFirst.left(now: 100, lastTouch: -.infinity, waited: 0), 0, "no touch yet: nothing to wait for")
    }

    func testTouchesWithoutEndHoldItOnlySoLong() {
        XCTAssertEqual(left(0, waited: TouchFirst.longest - 0.3), 0.3, accuracy: 0.001)
        XCTAssertEqual(left(0, waited: TouchFirst.longest), 0)
    }

    func testATouchAheadOfTheClockIsNone() {
        XCTAssertEqual(left(-5), 0)
    }
}
