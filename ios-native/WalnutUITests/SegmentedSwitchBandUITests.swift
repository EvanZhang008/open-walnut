import XCTest

/// The segmented switches that sit in a form, list or card row keep a 44 pt touch
/// (`WalnutSegmentedPicker`, standard.md "Sizes"): each case taps 4 pt above or below a switch's
/// drawing (its accessibility frame, about 31 pt tall), over a segment that is not the picked one,
/// and expects that segment picked and still picked 1.5 s later (a band tap that flashed back
/// would fail). The Org page's and the chat drawer's switches are in TouchTargetOrgUITests.
///
/// Data: the in-app demo (no network) for the task page, its New Session sheet and the new task
/// page; the loopback `ChatPlaceFixtureServer` for Settings > Focus music (hidden in the demo) and
/// the calendar's create sheet on a project that syncs (the demo's projects are all local).
/// Nothing here starts a session or creates anything.
final class SegmentedSwitchBandUITests: XCTestCase {
    private static let demoURL = "https://demo.walnut.invalid"
    private static let demoToken = "walnut-demo-token"
    private var fixture: ChatPlaceFixtureServer?

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    // MARK: - Helpers

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", identifier)).firstMatch
    }

    private func keepScreenshot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func launchDemo(_ extra: [String] = []) -> XCUIApplication {
        UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken] + extra)
    }

    private func launchPaired(_ server: ChatPlaceFixtureServer) -> XCUIApplication {
        let token = "segmented-band-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server.url, "-walnut.deviceToken", token])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "the paired app never opened")
        return app
    }

    /// The Tasks tab with its board drawer open.
    private func openBoard(_ app: XCUIApplication) {
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasks.tap()
        let scrim = element(app, "tasks.drawer.scrim")
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10), "no board button on the Tasks page")
            menu.tap()
        }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board drawer did not open")
    }

    /// The first switch matching `picker` that is on screen, with segments `names`: the first of them
    /// not picked now.
    private func unpicked(_ picker: XCUIElement, among names: [String]) throws -> String {
        try XCTUnwrap(names.first { picker.buttons[$0].exists && !picker.buttons[$0].isSelected },
                      "every segment of \(picker.identifier) is picked")
    }

    /// Tap `by` pt above (or below) the drawn switch, over segment `name`; that segment must be picked,
    /// and still be 1.5 s later.
    private func tapPast(_ picker: XCUIElement, _ name: String, above: Bool, by: CGFloat = 4, in app: XCUIApplication,
                         file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(waitToMatch(picker, "isHittable == true", timeout: 20), "\(picker.identifier) never became hittable",
                      file: file, line: line)
        waitStill(picker)
        let frame = picker.frame
        let segment = picker.buttons[name]
        XCTAssertTrue(segment.exists, "\(picker.identifier) has no \(name) segment", file: file, line: line)
        XCTAssertLessThan(drawnPoints(frame.height), 44, "\(picker.identifier) draws 44 pt tall already", file: file, line: line)
        XCTAssertFalse(segment.isSelected, "\(name) is picked already", file: file, line: line)
        let point = CGVector(dx: segment.frame.midX, dy: above ? frame.minY - by : frame.maxY + by)
        print("[seg] \(picker.identifier) frame \(frame), tap \(name) at \(point)")
        app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(point).tap()
        XCTAssertTrue(waitToMatch(segment, "isSelected == true", timeout: 10),
                      "a tap \(by) pt \(above ? "above" : "below") \(name) did not pick it", file: file, line: line)
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertTrue(segment.isSelected, "\(name) was picked and then flashed back", file: file, line: line)
    }

    /// The demo board's first task page, from the row's long-press Details.
    private func openTaskPage(_ app: XCUIApplication) throws {
        openBoard(app)
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'board.row.'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the demo board has no rows")
        XCTAssertTrue(waitToMatch(row, "isHittable == true", timeout: 10), "the row never became hittable")
        longPress(row, 1.0)
        let details = app.buttons["Details, dates & priority"]
        XCTAssertTrue(details.waitForExistence(timeout: 5), "no Details item in the row menu")
        details.tap()
        XCTAssertTrue(app.navigationBars["Task"].waitForExistence(timeout: 10), "the task page did not open")
        XCTAssertTrue(app.buttons["task.title"].waitForExistence(timeout: 10))
    }

    // MARK: - Cases

    /// The task page's Status (a card row) and its New Session sheet's Permission Mode (a Form row).
    func testTheTaskPagesStatusAndTheNewSessionModeTakeATapPastTheirDrawing() throws {
        let app = launchDemo()
        try openTaskPage(app)

        let status = app.segmentedControls.containing(NSPredicate(format: "label == %@", "In progress")).firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 10), "no Status switch on the task page")
        let was = try XCTUnwrap(["To do", "In progress", "Done"].first { status.buttons[$0].isSelected },
                                "the task's Status picks no segment")
        let other = try unpicked(status, among: ["In progress", "To do", "Done"])
        tapPast(status, other, above: false, in: app)
        keepScreenshot("band-status-below")
        status.buttons[was].tap()
        XCTAssertTrue(waitToMatch(status.buttons[was], "isSelected == true", timeout: 10), "Status did not go back to \(was)")

        let newSession = app.buttons["task.newSession"]
        XCTAssertTrue(revealInList(app, newSession), "no New Session key on the task page")
        newSession.tap()
        let mode = element(app, "newSession.mode")
        if !mode.waitForExistence(timeout: 15) || !mode.isHittable {
            app.navigationBars.firstMatch.swipeUp()
            _ = revealInList(app, mode)
        }
        XCTAssertTrue(mode.waitForExistence(timeout: 10), "no Permission Mode switch on the New Session sheet")
        // The sheet opens with the switch on the screen's bottom edge, half cut off: scroll it whole
        // into view, so the pick can be seen.
        XCTAssertTrue(revealInList(app, mode), "the Permission Mode switch stays cut off at the bottom")
        let pick = try unpicked(mode, among: ["Plan", "Auto", "Accept Edits"])
        tapPast(mode, pick, above: true, in: app)
        keepScreenshot("band-new-session-mode-above")
    }

    /// The new task page's Recent | Most used, and the same switch in its Where sheet's list header.
    func testTheNewTaskPagesPlaceOrderTakesATapPastItsDrawing() throws {
        let app = launchDemo(["-walnut.demoProjectFirst", "YES"])
        openBoard(app)
        let new = app.buttons["sessions.new"]
        XCTAssertTrue(new.waitForExistence(timeout: 10), "no New task on the board")
        new.tap()
        let order = element(app, "newTask.placeOrder")
        XCTAssertTrue(order.waitForExistence(timeout: 20), "no Recent | Most used on the new task page")
        tapPast(order, "Most used", above: false, in: app)
        keepScreenshot("band-new-task-order-below")

        let browse = element(app, "newTask.browseFolders")
        XCTAssertTrue(browse.waitForExistence(timeout: 10), "no Browse folders on the new task page")
        browse.tap()
        XCTAssertTrue(element(app, "where.sheet").waitForExistence(timeout: 15), "the Where sheet did not open")
        let sheetOrder = element(app, "where.placeOrder")
        XCTAssertTrue(sheetOrder.waitForExistence(timeout: 15), "no Recent | Most used in the Where sheet")
        tapPast(sheetOrder, "Recent", above: true, in: app)
        keepScreenshot("band-where-order-above")
        element(app, "where.done").tap()
    }

    /// Settings > Focus music's Plays switch (a List row); the demo hides the page, so it runs paired.
    func testFocusMusicsOrderTakesATapPastItsDrawing() throws {
        let server = try ChatPlaceFixtureServer()
        try server.start()
        fixture = server
        let app = launchPaired(server)
        app.tab(.settings).tap()
        let entry = app.buttons["settings.focusMusic"].firstMatch
        XCTAssertTrue(revealInList(app, entry), "no Focus music in Settings")
        entry.tap()
        let order = element(app, "focusMusic.order")
        XCTAssertTrue(order.waitForExistence(timeout: 15), "no Plays switch on Focus music")
        let pick = try unpicked(order, among: ["In order", "Shuffle", "Repeat one"])
        tapPast(order, pick, above: false, in: app)
        keepScreenshot("band-focus-music-below")
    }

    /// The calendar create sheet's Local | <service> (a Form row), shown for a project that syncs:
    /// the fixture serves one, Atlas, synced to "Tracker".
    func testTheCalendarSyncChoiceTakesATapPastItsDrawing() throws {
        var row = ChatPlaceFixtureServer.taskRow(id: "t-atlas", title: "Plan the Atlas launch")
        row["project"] = "Atlas"
        let server = try ChatPlaceFixtureServer(options: .init(tasks: [row]))
        server.extraRoute = { method, path in
            guard method == "GET", path.hasPrefix("/api/v1/projects") else { return nil }
            return (200, ["projects": [["name": "Atlas", "source": "fixture-tracker", "source_name": "Tracker"]]])
        }
        try server.start()
        fixture = server
        let app = launchPaired(server)
        openBoard(app)
        let calendarButton = app.buttons["tasks.calendar"]
        XCTAssertTrue(calendarButton.waitForExistence(timeout: 15), "no calendar button on the board")
        calendarButton.tap()
        XCTAssertTrue(app.navigationBars["Calendar"].waitForExistence(timeout: 15), "the calendar did not open")
        let add = element(app, "calendar.add")
        XCTAssertTrue(add.waitForExistence(timeout: 10), "no add key in the calendar header")
        add.tap()
        XCTAssertTrue(element(app, "calendar.create.title").waitForExistence(timeout: 15), "the create sheet did not open")
        let pickAtlas = element(app, "calendar.create.projectPick.Atlas")
        if pickAtlas.waitForExistence(timeout: 5) {
            pickAtlas.tap()
        } else {
            let project = element(app, "calendar.create.project")
            XCTAssertTrue(project.waitForExistence(timeout: 10), "no project field on the create sheet")
            project.tap()
            project.typeText("Atlas")
        }
        let choice = element(app, "tasks.create.syncChoice")
        XCTAssertTrue(choice.waitForExistence(timeout: 15), "no Local | Tracker switch for a project that syncs")
        // The sheet opens with the title field's keyboard up, over the switch: its return key puts it away.
        let done = app.keyboards.buttons.matching(NSPredicate(format: "label IN %@", ["Return", "return", "Done", "done"])).firstMatch
        if app.keyboards.element.exists, done.exists { done.tap() }
        XCTAssertTrue(app.keyboards.element.waitForNonExistence(timeout: 5), "the keyboard stayed up over the switch")
        if !choice.isHittable { _ = revealInList(app, choice) }
        tapPast(choice, "Local", above: true, in: app)
        keepScreenshot("band-sync-choice-above")
    }
}
