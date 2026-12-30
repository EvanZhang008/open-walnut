import XCTest
import UIKit
@testable import Walnut

/// The open clock times a session page from the tap that opened it, each step once, and the
/// page's copy on this device stays bounded (2026-12-18: a large session waited for the network
/// before it drew a row; SessionOpenSpeedUITests is the speed guard itself).
@MainActor
final class SessionOpenClockTests: XCTestCase {
    private func clock() -> (SessionOpenClock, () -> [[String: String]]) {
        let clock = SessionOpenClock()
        clock.inBackground = { false }
        var reports: [[String: String]] = []
        clock.onReport = { reports.append($0) }
        return (clock, { reports })
    }

    func testAnOpenIsTimedFromTheTapThatOpenedIt() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        clock.pageAppeared("s1", at: 100.2)
        clock.reached(.open, "s1", at: 100.3)
        clock.reached(.firstRead, "s1", at: 100.35)
        clock.reached(.rows, "s1", rows: 77, at: 100.4)
        XCTAssertTrue(reports().isEmpty, "reported before its fresh read")
        clock.reached(.fresh, "s1", at: 101.0)
        let line = try? XCTUnwrap(reports().first)
        XCTAssertEqual(line?["from"], "tap")
        XCTAssertEqual(line?["pageMs"], "200")
        XCTAssertEqual(line?["openMs"], "300")
        XCTAssertEqual(line?["firstReadMs"], "350")
        XCTAssertEqual(line?["ms"], "400")
        XCTAssertEqual(line?["freshMs"], "1000")
        XCTAssertEqual(line?["rows"], "77")
    }

    /// The read begun as the page was built: the line says when it asked and when it was answered,
    /// from the tap like every other step, and an open without one of its own says so.
    func testTheLineSaysWhenTheEarlyReadAskedAndWasAnswered() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        clock.earlyRead("s1", asked: 100.06, answered: 100.15)
        clock.earlyRead("s2", asked: 40, answered: 41)
        for session in ["s1", "s2"] {
            clock.pageAppeared(session, at: 100.2)
            clock.reached(.rows, session, rows: 7, at: 100.3)
            clock.reached(.fresh, session, at: 100.6)
        }
        XCTAssertEqual(reports().first?["askMs"], "60")
        XCTAssertEqual(reports().first?["answerMs"], "150")
        XCTAssertEqual(reports().last?["askMs"], "-")
        XCTAssertEqual(reports().last?["answerMs"], "-")
    }

    /// A held copy (`SessionPageCopy.held`) draws in the page's first frame, which can be before
    /// its onAppear runs: those rows are the open's, not lost.
    func testRowsAHeldCopyDrewBeforeThePageAppearedCountForItsOpen() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        clock.rowsDrawn("s1", count: 40, at: 100.15)
        clock.pageAppeared("s1", at: 100.18)
        clock.reached(.rows, "s1", rows: 99, at: 100.4)
        clock.reached(.fresh, "s1", at: 100.6)
        XCTAssertEqual(reports().first?["from"], "tap")
        XCTAssertEqual(reports().first?["ms"], "150")
        XCTAssertEqual(reports().first?["rows"], "40")
    }

    func testRowsDrawnBeforeTheTapAreNotTheOpensRows() {
        let (clock, reports) = clock()
        // An earlier visit drew rows and never became an open (the app went away meanwhile).
        clock.rowsDrawn("s1", count: 40, at: 90.0)
        clock.fingerLifted(at: 100.0)
        clock.rowsDrawn("s1", count: 41, at: 100.12)
        clock.pageAppeared("s1", at: 100.2)
        clock.reached(.fresh, "s1", at: 100.6)
        clock.reached(.rows, "s1", rows: 41, at: 100.7)
        XCTAssertEqual(reports().first?["ms"], "120", "the open took rows drawn before its tap")
    }

    func testRowsDrawnJustBeforeAPageWithNoTapCountAtItsStart() {
        let (clock, reports) = clock()
        clock.rowsDrawn("s1", count: 5, at: 200.0)
        clock.pageAppeared("s1", at: 200.05)
        clock.reached(.fresh, "s1", at: 200.5)
        XCTAssertEqual(reports().first?["from"], "page")
        XCTAssertEqual(reports().first?["ms"], "0")
    }

    func testAPageASlowDeviceTakesSecondsToPutUpIsStillTimedFromItsTap() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        // The main thread built the page for 5 s (a large session, a slow device).
        clock.pageAppeared("s1", at: 105.0)
        clock.reached(.rows, "s1", rows: 3, at: 105.2)
        clock.reached(.fresh, "s1", at: 105.4)
        XCTAssertEqual(reports().first?["from"], "tap")
        XCTAssertEqual(reports().first?["pageMs"], "5000")
        XCTAssertEqual(reports().first?["ms"], "5200")
    }

    func testAPageThatAppearsLongAfterATapStartsItsOwnClock() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        // Past the tap window (2 s): the page opened on its own, not from that tap.
        clock.pageAppeared("s1", at: 100.0 + SessionOpenClock.tapWindow + 1)
        clock.reached(.rows, "s1", rows: 3, at: 100.0 + SessionOpenClock.tapWindow + 1.1)
        clock.reached(.fresh, "s1", at: 100.0 + SessionOpenClock.tapWindow + 1.5)
        XCTAssertEqual(reports().first?["from"], "page")
        XCTAssertEqual(reports().first?["ms"], "100")
    }

    func testOneTapTimesOnePageAndEachStepCountsOnce() {
        let (clock, reports) = clock()
        clock.fingerLifted(at: 100.0)
        clock.pageAppeared("s1", at: 100.1)
        // onAppear again while the page stays up: the same open.
        clock.pageAppeared("s1", at: 100.5)
        clock.reached(.rows, "s1", rows: 5, at: 100.2)
        clock.reached(.rows, "s1", rows: 9, at: 100.9)
        clock.reached(.fresh, "s1", at: 101.0)
        XCTAssertEqual(reports().count, 1)
        XCTAssertEqual(reports().first?["ms"], "200")
        XCTAssertEqual(reports().first?["rows"], "5")
        // A second page with no tap of its own is timed from itself.
        clock.pageAppeared("s2", at: 100.6)
        clock.reached(.rows, "s2", rows: 1, at: 100.7)
        clock.reached(.fresh, "s2", at: 100.8)
        XCTAssertEqual(reports().last?["from"], "page")
    }

    func testAPageLeftBeforeItsRowsReportsNothing() {
        let (clock, reports) = clock()
        clock.pageAppeared("s1", at: 10)
        clock.pageLeft("s1")
        clock.reached(.rows, "s1", rows: 4, at: 11)
        clock.reached(.fresh, "s1", at: 12)
        XCTAssertTrue(reports().isEmpty)
    }

    func testAPageThatAppearsWhileTheAppRunsInTheBackgroundStartsNoOpen() {
        let (clock, reports) = clock()
        var background = true
        clock.inBackground = { background }
        // A push woke the app and it put back the last session page.
        clock.pageAppeared("s1", at: 10)
        clock.reached(.rows, "s1", rows: 4, at: 11)
        clock.reached(.fresh, "s1", at: 12)
        XCTAssertTrue(reports().isEmpty)
        // In the foreground, the next appearance is an open.
        background = false
        clock.pageLeft("s1")
        clock.pageAppeared("s1", at: 20)
        clock.reached(.rows, "s1", rows: 4, at: 20.1)
        clock.reached(.fresh, "s1", at: 20.2)
        XCTAssertEqual(reports().count, 1)
    }

    func testAnOpenTheAppLeavesForTheBackgroundReportsNothing() {
        let notices = NotificationCenter()
        let clock = SessionOpenClock(notices: notices)
        clock.inBackground = { false }
        var lines: [[String: String]] = []
        clock.onReport = { lines.append($0) }
        let reports = { lines }
        clock.fingerLifted(at: 100.0)
        clock.pageAppeared("s1", at: 100.1)
        clock.reached(.open, "s1", at: 100.2)
        // The system's notice that the app went to the background ends it.
        notices.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        clock.reached(.rows, "s1", rows: 4, at: 300)
        clock.reached(.fresh, "s1", at: 301)
        XCTAssertTrue(reports().isEmpty)
        // The tap before it does not time a page that appears after it.
        clock.fingerLifted(at: 400.0)
        clock.appEnteredBackground()
        clock.pageAppeared("s2", at: 400.5)
        clock.reached(.rows, "s2", rows: 1, at: 400.6)
        clock.reached(.fresh, "s2", at: 400.7)
        XCTAssertEqual(reports().first?["from"], "page")
    }

    func testThePageCopyKeepsTheNewestRowsAndSaysOlderOnesExist() {
        func rows(_ n: Int) -> [ChatMessage] {
            (0..<n).map { ChatMessage(id: "m\($0)", role: "user", text: "row \($0)", createdAt: "2026-12-18T00:00:\(String(format: "%02d", $0 % 60))Z", kind: nil) }
        }
        XCTAssertNil(SessionPageCopy.of([], olderExists: true))
        let small = SessionPageCopy.of(rows(50), olderExists: false)
        XCTAssertEqual(small?.messages.count, 50)
        XCTAssertEqual(small?.olderExists, false)
        let big = SessionPageCopy.of(rows(SessionPageCopy.maxRows + 50), olderExists: false)
        XCTAssertEqual(big?.messages.count, SessionPageCopy.maxRows)
        XCTAssertEqual(big?.messages.last?.id, "m\(SessionPageCopy.maxRows + 49)")
        XCTAssertEqual(big?.olderExists, true)
    }

    func testAPageCopyIsKeptPerServerAndSessionUnderAKeyEveryRunAgreesOn() {
        let a = SessionPageCopy.key(server: "https://mac.example:3456", sessionId: "s1")
        XCTAssertEqual(a, SessionPageCopy.key(server: "https://mac.example:3456", sessionId: "s1"))
        XCTAssertNotEqual(a, SessionPageCopy.key(server: "https://other.example:3456", sessionId: "s1"))
        XCTAssertNotEqual(a, SessionPageCopy.key(server: "https://mac.example:3456", sessionId: "s2"))
        XCTAssertTrue(a.hasPrefix(SessionPageCopy.prefix))
        // FNV-1a of the address, fixed: a key that changed between runs would find no copy.
        XCTAssertEqual(SessionPageCopy.key(server: "", sessionId: "s"), SessionPageCopy.prefix + "cbf29ce484222325-s")
    }
}
