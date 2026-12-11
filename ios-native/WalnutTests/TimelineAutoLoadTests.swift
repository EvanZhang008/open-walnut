import XCTest
@testable import Walnut

/// The older page loads by itself as the reader scrolls up (2026-12-11 field report: in a long
/// session, scrolling up reached the top of what was loaded and nothing more came; only a tap
/// on the row at the very top loaded more).
final class TimelineAutoLoadTests: XCTestCase {
    func testAReaderScrollingUpWithinAScreenAndAHalfOfTheTopAsksForTheOlderPage() {
        XCTAssertTrue(TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: 0, viewportHeight: 800, scrollingUp: true))
        XCTAssertTrue(TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: 1_200, viewportHeight: 800, scrollingUp: true))
    }

    func testFartherDownOrHeadingDownItDoesNot() {
        XCTAssertFalse(TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: 1_201, viewportHeight: 800, scrollingUp: true))
        XCTAssertFalse(TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: 100, viewportHeight: 800, scrollingUp: false))
        XCTAssertFalse(TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: 0, viewportHeight: 0, scrollingUp: true))
    }
}
