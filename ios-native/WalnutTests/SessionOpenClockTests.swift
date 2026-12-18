import XCTest
@testable import Walnut

/// The open clock times a session page from the tap that opened it, each step once, and the
/// page's copy on this device stays bounded (2026-12-18: a large session waited for the network
/// before it drew a row; SessionOpenSpeedUITests is the speed guard itself).
@MainActor
final class SessionOpenClockTests: XCTestCase {
    private func clock() -> (SessionOpenClock, () -> [[String: String]]) {
        let clock = SessionOpenClock()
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
