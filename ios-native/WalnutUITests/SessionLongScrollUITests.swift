import XCTest
import UIKit

/// A LONG SESSION, READ ON THE PHONE WHILE THE MAC IS AWAY: SCROLLING UP REACHES ITS START.
///
/// Field report (2026-12-11, the owner's phone, a 355 MB session on a dev host): scrolling up
/// went a little way and the conversation ended. There was no Load earlier row, and scrolling
/// up loaded nothing. The companion answered the newest page from a fixed 512 KB tail that
/// said it was neither cut nor pageable, and older history loaded only on a tap.
///
/// The box is `tests/ui/mid-turn-stub-server.mjs` in its session-replica mode with `&whale=1`
/// (a session whose transcript pages as the route does; WALNUT_STUB_WHALE_ROWS points it at a
/// local copy of a real session's rows) and the leader away, so every page says what the
/// companion reading the session's host says: `rich: false, pageable: true`. The test only
/// scrolls (ListScroll.swift's `scrollList`, up toward the session's first row): it never taps the
/// Load earlier row. What it checks is what a person sees and what
/// the server was asked: older pages are asked for while scrolling, each once, and the page
/// reaches the session's start, where the row goes away.
///
/// RUN IT with the stub running and WALNUT_UITEST_SERVER pointed at it (see
/// `MidTurnQueueUITests` for why a bare `xcodebuild` skips every case here).
final class SessionLongScrollUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private struct State: Decodable {
        let pageReads: [String]
        let transcriptRows: Int
        let firstProbe: String?
    }

    @MainActor
    func testScrollingUpALongSessionWithTheMacAwayLoadsItAllTheWayBack() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/session-replica?on=1&whale=1")
        try await stub.call("POST", "__stub/session-leader?away=1")
        let app = try launchPaired()
        try openSessionPage(app)
        try await Task.sleep(for: .seconds(3))
        attach(app, "long-scroll-01-opened")

        let list = app.collectionViews.firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 20), "no timeline on the session page")
        let loadEarlier = element(app, "timeline.loadEarlier")
        // Read before the assertion: its autoclosure cannot await.
        let opened = try await state(stub)
        let probe = try XCTUnwrap(opened.firstProbe, "the stub's session has no text row")
        // The row's cell, never its text view: one scrolled above the screen reports no frame.
        let first = list.cells.containing(NSPredicate(format: "value CONTAINS %@", probe)).firstMatch
        // Up toward the session's first row, which only an older page brings: each drag goes about a
        // screen, and the pages load as the list nears its top (no tap on Load earlier).
        let reached = scrollList(app, first, up: true, tries: 8, searches: 400) { distanceIntoBand($0, listBand(app)) }
        let reads = try await state(stub).pageReads
        attach(app, "long-scroll-02-at-the-start")
        print("[evidence] older pages asked: \(reads)")
        XCTAssertTrue(reached, "scrolling up never reached the session's first row (\(probe)) after \(reads.count) older pages")
        XCTAssertGreaterThanOrEqual(reads.count, 3, "scrolling up asked for \(reads.count) older pages")
        XCTAssertEqual(Set(reads).count, reads.count, "an older page was asked for twice: \(reads)")
        XCTAssertEqual(reads, reads.sorted(by: >), "each older page is older than the one before it")
        XCTAssertFalse(loadEarlier.exists, "the Load earlier row is still there at the session's start")
    }

    /// At the start stands the message that started the session, in its own words whoever sent it:
    /// a dozen lines of them, and "Show more" opens the rest in place. One received later folds
    /// with its work. Seen 2026-12-22: the message that started the session was missing.
    @MainActor
    func testTheMessageThatStartedTheSessionShowsItsWords() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/session-replica?on=1&opening=1")
        let app = try launchPaired()
        try openSessionPage(app)

        let words = app.textViews.matching(NSPredicate(format: "value CONTAINS 'why are the notes so long?'")).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 30), "the message that started the session does not show its words")
        let head = element(app, "chat.peerMessage")
        XCTAssertTrue(bringIntoSight(app, head, up: true), "the sender's line is not at the top")
        XCTAssertEqual(head.label, "Docs lead: Tidy the release notes")
        XCTAssertFalse((words.value as? String ?? "").contains("The last line of the hand-over."), "a long message is cut")
        XCTAssertLessThan(words.frame.height, app.frame.height * 0.5, "a long message fills the screen")
        let later = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message' AND label CONTAINS 'Ran 1 tool'"))
        XCTAssertTrue(later.firstMatch.waitForExistence(timeout: 10), "a message received later no longer folds")
        XCTAssertEqual(later.count, 1)
        attach(app, "opening-01-closed")

        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show more'")).firstMatch
        XCTAssertTrue(bringIntoSight(app, more), "Show more cannot be tapped")
        let top = words.frame.minY
        more.tap()
        let end = app.textViews.matching(NSPredicate(format: "value CONTAINS 'The last line of the hand-over.'")).firstMatch
        XCTAssertTrue(end.waitForExistence(timeout: 10), "Show more did not open the rest")
        // The words stay where they were and grow down: the reader goes on from the line they were at.
        waitStill(words)
        XCTAssertEqual(words.frame.minY, top, accuracy: 2, "the words moved under the reader")
        attach(app, "opening-02-open")

        let less = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show less'")).firstMatch
        XCTAssertTrue(bringIntoSight(app, less), "Show less cannot be tapped")
        less.tap()
        XCTAssertTrue(more.waitForExistence(timeout: 10), "Show less did not close it")
        XCTAssertFalse(app.debugDescription.contains("<walnut-message"), "the envelope shows")
        attach(app, "opening-03-closed-again")
    }

    // MARK: - Helpers (as SessionLeaderAwayUITests drives the app)

    /// Scrolls the chat until `el` can be tapped: under the bar, and clear of the box.
    @MainActor
    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement, up: Bool = false) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            return list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, box.frame.minY - boxClearance))
        }
        return scrollList(app, el, up: up, band: band) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func state(_ stub: StormStub) async throws -> State {
        try JSONDecoder().decode(State.self, from: try await stub.call("GET", "__stub/session-state"))
    }

    @MainActor
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Tasks tab → the work task's row → its session page, waiting for the composer.
    @MainActor
    private func openSessionPage(_ app: XCUIApplication) throws {
        let tasksTab = app.tab(.tasks)
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasksTab.tap()
        let scrim = element(app, "tasks.drawer.scrim")
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            menu.tap()
        }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board drawer did not open")
        let row = element(app, "board.row.task-stub-work")
        XCTAssertTrue(row.waitForExistence(timeout: 45), "the board never showed the work task")
        XCTAssertTrue(waitToMatch(row, "isHittable == true", timeout: 10), "the task row never became hittable")
        row.tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 30), "the task did not open its session")
        XCTAssertTrue(element(app, "chat.composer").waitForExistence(timeout: 30), "no composer on the session page")
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", identifier))
            .firstMatch
    }

    private func launchPaired() throws -> XCUIApplication {
        let (server, token) = try pairing()
        return UITestLaunch.launch([
            "-walnut.serverUrl", UITestLaunch.pairedServer(server), "-walnut.deviceToken", token,
            "-walnut.sessionStreamResumeIDs", "",
        ])
    }

    private func pairing() throws -> (server: String, token: String) {
        guard
            let server = ProcessInfo.processInfo.environment["WALNUT_UITEST_SERVER"],
            let token = ProcessInfo.processInfo.environment["WALNUT_UITEST_TOKEN"],
            !server.isEmpty, !token.isEmpty
        else {
            throw XCTSkip(
                "no pairing reached the test runner: run this through ios-native/tests/ui/run-ui-tests.sh "
                    + "with WALNUT_UITEST_SERVER pointed at a running tests/ui/mid-turn-stub-server.mjs"
            )
        }
        return (server, token)
    }

    private func stubUnderTest() async throws -> StormStub {
        let (server, _) = try pairing()
        guard let base = URL(string: server) else { throw XCTSkip("unusable server URL \(server)") }
        let stub = StormStub(base: base)
        do {
            _ = try await stub.call("GET", "__stub/state")
        } catch {
            throw XCTSkip("\(server) is not the UI stub (no /__stub/state: \(error)); this test never runs against a real Walnut")
        }
        return stub
    }
}
