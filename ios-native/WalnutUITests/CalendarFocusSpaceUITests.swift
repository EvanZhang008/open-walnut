import XCTest

/// The phone's Calendar in a focus space (experiment `focus_workspace`): it opens fresh there, and
/// Main's view comes back on leaving. Paired to the stub (`tests/ui/mid-turn-stub-server.mjs`,
/// `/__stub/focus`), which holds the focus as the server does; the app reads it again on each
/// return to the foreground.
final class CalendarFocusSpaceUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testTheCalendarStartsFreshInAFocusSpaceAndMainsComesBack() async throws {
        let (server, token) = try pairing()
        guard let base = URL(string: server) else { throw XCTSkip("unusable server URL \(server)") }
        let stub = StormStub(base: base)
        do { _ = try await stub.call("GET", "__stub/state") } catch {
            throw XCTSkip("\(server) is not the UI stub: \(error)")
        }
        // Its own space each run: what a run keeps stays on the simulator.
        let space = "fs-\(UUID().uuidString.prefix(8).lowercased())"
        try await stub.call("POST", "__stub/reset")
        try await stub.call("POST", "__stub/work-session?on=1")
        try await stub.call("POST", "__stub/focus?space=")

        let app = UITestLaunch.launch([
            "-walnut.serverUrl", UITestLaunch.pairedServer(server), "-walnut.deviceToken", token,
            "-walnut.sessionStreamResumeIDs", "",
        ])
        openCalendar(app)
        choose("Month", in: app)
        XCTAssertTrue(id("calendar.grid", in: app).waitForExistence(timeout: 10))
        attach("1-main-month")

        try await stub.call("POST", "__stub/focus?space=\(space)")
        comeBack(to: app)
        XCTAssertTrue(id("calendar.timeline", in: app).waitForExistence(timeout: 30), "fresh in the space: the day view")
        XCTAssertFalse(id("calendar.grid", in: app).exists)
        attach("2-space-fresh")
        choose("List", in: app)
        XCTAssertTrue(id("calendar.list", in: app).waitForExistence(timeout: 10))
        attach("3-space-list")

        try await stub.call("POST", "__stub/focus?space=")
        comeBack(to: app)
        XCTAssertTrue(id("calendar.grid", in: app).waitForExistence(timeout: 30), "Main's month came back")
        attach("4-main-again")

        try await stub.call("POST", "__stub/focus?space=\(space)")
        comeBack(to: app)
        XCTAssertTrue(id("calendar.list", in: app).waitForExistence(timeout: 30), "the space's list came back")
    }

    @MainActor
    private func openCalendar(_ app: XCUIApplication) {
        let tab = app.tab(.tasks)
        XCTAssertTrue(tab.waitForExistence(timeout: 45), "no Tasks tab")
        tab.tap()
        let calendar = app.buttons["tasks.calendar"]
        if !calendar.waitForExistence(timeout: 5) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            menu.tap()
        }
        XCTAssertTrue(calendar.waitForExistence(timeout: 15), "no calendar button on the board")
        calendar.tap()
        XCTAssertTrue(id("calendar.viewMenu", in: app).waitForExistence(timeout: 15), "the calendar did not open")
    }

    @MainActor
    private func choose(_ title: String, in app: XCUIApplication) {
        let menu = id("calendar.viewMenu", in: app)
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        let entry = app.buttons[title]
        if !entry.waitForExistence(timeout: 5) { menu.tap() }
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "the view menu should offer \(title)")
        entry.tap()
    }

    @MainActor
    private func comeBack(to app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
    }

    @MainActor
    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    private func id(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func pairing() throws -> (server: String, token: String) {
        guard
            let server = ProcessInfo.processInfo.environment["WALNUT_UITEST_SERVER"],
            let token = ProcessInfo.processInfo.environment["WALNUT_UITEST_TOKEN"],
            !server.isEmpty, !token.isEmpty
        else { throw XCTSkip("no pairing: run with --stub (scripts/ios-fleet-test.sh)") }
        return (server, token)
    }
}
