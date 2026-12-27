import XCTest

/// The segmented switches that sit in a form, list or card row keep a 44 pt touch
/// (`WalnutSegmentedPicker`, standard.md "Sizes"): each case taps 4 pt above or below a switch's
/// drawing (its accessibility frame, about 31 pt tall), over a segment that is not the picked one,
/// and expects that segment picked and still picked 1.5 s later (a band tap that flashed back
/// would fail). The Org page's and the chat drawer's switches are in TouchTargetOrgUITests.
///
/// A switch whose words do not fit its row collapses to one menu key (`WalnutSegmentedPicker`:
/// its words never cut): the New Session sheet's six Permission Modes do on a phone, and more at
/// the largest text size, where `SegmentedSwitchLargeTypeUITests` runs every case again. Such a key
/// is picked from its menu instead, and must then name the value picked.
///
/// Data: the in-app demo (no network) for the task page, its New Session sheet and the new task
/// page; the loopback `ChatPlaceFixtureServer` for Settings > Focus music (hidden in the demo) and
/// the calendar's create sheet on a project that syncs (the demo's projects are all local).
/// Nothing here starts a session or creates anything.
class SegmentedSwitchBandUITests: XCTestCase {
    private static let demoURL = "https://demo.walnut.invalid"
    private static let demoToken = "walnut-demo-token"
    private var fixture: ChatPlaceFixtureServer?
    /// The text size every launch takes (none: the simulator's default).
    var typeArguments: [String] { [] }
    /// Names the screenshots of this text size.
    var sizeName: String { "default" }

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
        shot.name = "\(name)-\(sizeName)"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func launchDemo(_ extra: [String] = []) -> XCUIApplication {
        UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken] + extra + typeArguments)
    }

    private func launchPaired(_ server: ChatPlaceFixtureServer) -> XCUIApplication {
        let token = "segmented-band-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server.url, "-walnut.deviceToken", token] + typeArguments)
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeWhole(token)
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
        if picker.elementType != .segmentedControl {
            return try XCTUnwrap(names.first { !picker.label.hasSuffix(": \($0)") }, "\(picker.identifier) names every value")
        }
        return try XCTUnwrap(names.first { picker.buttons[$0].exists && !picker.buttons[$0].isSelected },
                             "every segment of \(picker.identifier) is picked")
    }

    /// Pick `name` on `picker`: a tap past its drawing when it is a segmented switch (`tapPast`),
    /// else from the menu of the key it collapsed to, which must then name `name` (its words whole).
    /// At the default size a switch whose words fit (`fitsAtDefault`) must still be segmented: a
    /// key there would be a collapse with no cause.
    private func pick(_ picker: XCUIElement, _ name: String, above: Bool, fitsAtDefault: Bool = true, in app: XCUIApplication,
                      file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "no \(picker.identifier)", file: file, line: line)
        if typeArguments.isEmpty {
            XCTAssertEqual(picker.elementType == .segmentedControl, fitsAtDefault,
                           "\(picker.identifier) at the default size: \(fitsAtDefault ? "collapsed though its words fit" : "segmented though its words cannot fit")",
                           file: file, line: line)
        }
        if picker.elementType == .segmentedControl {
            tapPast(picker, name, above: above, in: app, file: file, line: line)
            return
        }
        print("[seg] \(picker.identifier) collapsed to a key: \(picker.label) frame \(picker.frame)")
        XCTAssertGreaterThanOrEqual(drawnPoints(picker.frame.height), 44, "\(picker.identifier)'s key is under a finger tall",
                                    file: file, line: line)
        picker.tap()
        // The menu's row, not a same-named button under it: the one on top that a tap reaches.
        let rows = app.buttons.matching(NSPredicate(format: "label == %@", name))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "\(picker.identifier)'s menu has no \(name)", file: file, line: line)
        let item = waitForReachable(rows)
        XCTAssertNotNil(item, "\(picker.identifier)'s menu row \(name) is not reachable", file: file, line: line)
        item?.tap()
        XCTAssertTrue(waitToMatch(picker, NSPredicate(format: "label ENDSWITH %@", ": \(name)"), timeout: 10),
                      "\(picker.identifier) does not name \(name) after picking it", file: file, line: line)
    }

    /// Scroll the new task page until `target` sits clear of the composer, with room for a tap 4 pt
    /// past it (the closed-loop helper): at the largest text sizes the places list is under the
    /// fold (the page scrolls, the composer stays put); at the default size it already is, and
    /// nothing moves.
    private func revealAboveComposer(_ target: XCUIElement, in app: XCUIApplication,
                                     file: StaticString = #filePath, line: UInt = #line) {
        let composer = element(app, "chat.composer")
        XCTAssertTrue(composer.waitForExistence(timeout: 15), "no composer on the new task page", file: file, line: line)
        let band = listBand(app).lowerBound...(composer.frame.minY - 8)
        XCTAssertTrue(scrollList(app, target, band: { band }) { distanceIntoBand($0, band, margin: 4) },
                      "\(target.identifier) stays under the composer", file: file, line: line)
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

    /// Where the New Session sheet's list shows (under its bar, over the keyboard while one is up):
    /// the band its drags start in, never the task page's under it.
    private func sheetBand(_ app: XCUIApplication, _ bar: XCUIElement) -> ClosedRange<CGFloat> {
        let top = bar.frame.maxY
        let bottom = min(app.frame.maxY - 34, keyboardTop(app) ?? .infinity) - 8
        // Clear of iOS 26's scroll-edge pockets too (`scrollPockets`, ListScroll.swift).
        let band = clearOfPockets(top...max(top + 1, bottom), scrollPockets(app))
        return band.lowerBound...max(band.lowerBound + 1, band.upperBound)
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
        if !status.waitForExistence(timeout: 10) {
            // At the largest sizes the row is the page's own label + value + menu (TaskPropertyLogic
            // .statusControl), never a segmented switch: its words are whole there.
            XCTAssertFalse(typeArguments.isEmpty, "no Status switch on the task page")
            let row = element(app, "task.prop.status")
            XCTAssertTrue(row.waitForExistence(timeout: 10), "no Status row on the task page")
            _ = revealInList(app, row, tries: 4)
            waitStill(row)
            keepScreenshot("band-status-row")
            try openNewSessionMode(app)
            return
        }
        let was = try XCTUnwrap(["To do", "In progress", "Done"].first { status.buttons[$0].isSelected },
                                "the task's Status picks no segment")
        let other = try unpicked(status, among: ["In progress", "To do", "Done"])
        tapPast(status, other, above: false, in: app)
        keepScreenshot("band-status-below")
        status.buttons[was].tap()
        XCTAssertTrue(waitToMatch(status.buttons[was], "isSelected == true", timeout: 10), "Status did not go back to \(was)")

        try openNewSessionMode(app)
    }

    /// The task page's New Session sheet, and its Permission Mode picked to another value.
    private func openNewSessionMode(_ app: XCUIApplication) throws {
        let newSession = app.buttons["task.newSession"]
        XCTAssertTrue(newSession.waitForExistence(timeout: 10), "no New Session key on the task page")
        // At the largest sizes every row of the page is a full-width menu, and a drag that starts on
        // one does not scroll the page; the tap itself scrolls the key into view there.
        if !revealInList(app, newSession, tries: 6) {
            XCTAssertFalse(typeArguments.isEmpty, "the New Session key stays out of view")
        }
        newSession.tap()
        let sheetBar = app.navigationBars["New Session for Task"]
        XCTAssertTrue(sheetBar.waitForExistence(timeout: 15), "the New Session sheet did not open")
        let mode = element(app, "newSession.mode")
        if !mode.waitForExistence(timeout: 5) || !mode.isHittable {
            // At the largest sizes the sheet opens half up, its Form built only as far as it shows:
            // lift it by its own bar (2026-12-03, lane B: a swipe on the first navigation bar, the
            // task page's under it, left the sheet half up and the drags then moved the task page).
            sheetBar.swipeUp()
            waitStill(sheetBar)
        }
        // The switch sits at the sheet's bottom edge, half cut off, or further down its Form: scroll
        // the sheet's own list until it is whole in view, so the pick can be seen.
        let shown = { self.sheetBand(app, sheetBar) }
        XCTAssertTrue(scrollList(app, mode, band: shown) { distanceIntoBand($0, shown()) },
                      "the Permission Mode switch never came whole into the New Session sheet")
        let value = try unpicked(mode, among: ["Plan", "Auto", "Accept Edits"])
        pick(mode, value, above: true, fitsAtDefault: false, in: app)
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
        revealAboveComposer(order, in: app)
        pick(order, "Most used", above: false, in: app)
        keepScreenshot("band-new-task-order-below")

        let browse = element(app, "newTask.browseFolders")
        XCTAssertTrue(browse.waitForExistence(timeout: 10), "no Browse folders on the new task page")
        revealAboveComposer(browse, in: app)
        browse.tap()
        XCTAssertTrue(element(app, "where.sheet").waitForExistence(timeout: 15), "the Where sheet did not open")
        let sheetOrder = element(app, "where.placeOrder")
        XCTAssertTrue(sheetOrder.waitForExistence(timeout: 15), "no Recent | Most used in the Where sheet")
        pick(sheetOrder, "Recent", above: true, in: app)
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
        let value = try unpicked(order, among: ["In order", "Shuffle", "Repeat one"])
        pick(order, value, above: false, in: app)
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
        // At the largest sizes the keyboard leaves the sheet a strip, and the project row is below it.
        if !pickAtlas.waitForExistence(timeout: 5) { _ = revealInList(app, pickAtlas, tries: 6) }
        if pickAtlas.exists {
            pickAtlas.tap()
        } else {
            let project = element(app, "calendar.create.project")
            XCTAssertTrue(project.waitForExistence(timeout: 10), "no project field on the create sheet")
            project.tap()
            project.typeText("Atlas")
        }
        let choice = element(app, "tasks.create.syncChoice")
        XCTAssertTrue(choice.waitForExistence(timeout: 15), "no Local | Tracker switch for a project that syncs")
        // The sheet opens with the title field's keyboard up, over the switch (a covered switch still
        // reads hittable): scroll it into the band clear of the keyboard. A key on the keyboard does
        // not reliably put it away (2026-12-02, CI run 46782389586: its Done left it up).
        XCTAssertTrue(revealInList(app, choice), "the Local | Tracker switch stays under the keyboard")
        pick(choice, "Local", above: true, in: app)
        keepScreenshot("band-sync-choice-above")
    }
}

/// Every case above at the largest text size: a switch whose words no longer fit its row is one
/// menu key naming its value, picked from its menu; one that still fits takes the band tap.
final class SegmentedSwitchLargeTypeUITests: SegmentedSwitchBandUITests {
    override var typeArguments: [String] { ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
    override var sizeName: String { "largest" }
}
