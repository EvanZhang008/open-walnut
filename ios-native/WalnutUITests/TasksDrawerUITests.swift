import XCTest

/// The Tasks tab as a person drives it: the page is a SESSION, the board is the drawer on
/// its left, a task tap lands in its conversation, and "Recently opened" is a page of the
/// drawer.
///
/// Every launch is in the in-app demo (`DemoMode`): its board, its sample history and its
/// sessions are what these tests read, and a launch in the demo starts them again from the
/// sample data. They used to pair with `WALNUT_UITEST_SERVER`, which the runner defaults to a
/// dead port, so the app showed whatever board an earlier run had left in its cache ("Offline:
/// tasks are read-only from cache") and a relaunch kept that run's history (2026-11-10). The
/// demo server lives in the app's memory: nothing here writes to any server.
final class TasksDrawerUITests: XCTestCase {

    private static let demoURL = "https://demo.walnut.invalid"
    private static let demoToken = "walnut-demo-token"

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func launchDemo(_ extra: [String] = []) -> XCUIApplication {
        UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken,
        ] + extra)
    }

    // MARK: - Helpers

    /// The drawer is OPEN exactly while its scrim (the closer beside it) exists. Not the
    /// board's list: the drawer stays mounted while shut (folded to one element, off
    /// screen), so the list's identifier is in the tree either way.
    private func board(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["tasks.drawer.scrim"]
    }

    /// The Tasks tab with its drawer open, and the board's rows once it has three.
    private func openBoard(_ app: XCUIApplication) throws -> XCUIElementQuery {
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 30), "the tab bar never appeared")
        tasks.tap()
        if !board(app).waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10), "no board button on the Tasks page")
            menu.tap()
        }
        XCTAssertTrue(board(app).waitForExistence(timeout: 10), "the board drawer did not open")
        let rows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'board.row.'"))
        let deadline = Date().addingTimeInterval(45)
        while rows.count < 3, Date() < deadline {
            _ = rows.firstMatch.waitForExistence(timeout: 2)
        }
        guard rows.count >= 3 else {
            attach(app, "board-not-ready")
            throw XCTSkip("the board has fewer than three rows (\(rows.count))")
        }
        return rows
    }

    private func recentsPage(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["tasks.recents.page"]
    }

    private func recentRows(_ app: XCUIApplication) -> XCUIElementQuery {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'tasks.recents.row.'"))
    }

    /// From the board: the clock pushes Recently opened inside the drawer.
    private func openRecents(_ app: XCUIApplication) {
        let clock = app.buttons["tasks.recents"]
        XCTAssertTrue(clock.waitForExistence(timeout: 10), "no Recently opened button")
        clock.tap()
        XCTAssertTrue(recentsPage(app).waitForExistence(timeout: 5), "Recently opened did not open")
    }

    /// Back from Recently opened to the board, inside the drawer.
    private func backToBoard(_ app: XCUIApplication) {
        let back = app.navigationBars["Recently opened"].buttons.element(boundBy: 0)
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        waitGone(recentsPage(app), "Back did not leave Recently opened")
    }

    private func closeWithScrim(_ app: XCUIApplication) {
        let scrim = board(app)
        XCTAssertTrue(scrim.waitForExistence(timeout: 5))
        scrim.tap()
        waitGone(scrim, "the scrim did not close the drawer")
    }

    private func waitGone(_ element: XCUIElement, _ message: String) {
        XCTAssertTrue(waitToMatch(element, "exists == false", timeout: 5), message)
    }

    /// A drag from the screen's very left edge, at the height of `y`.
    private func edgeSwipe(_ app: XCUIApplication, atY y: CGFloat) {
        let window = app.windows.firstMatch
        let from = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: 3, dy: y))
        let to = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: 280, dy: y))
        from.press(forDuration: 0.05, thenDragTo: to)
    }

    private func taskId(of row: XCUIElement) -> String {
        row.identifier.replacingOccurrences(of: "board.row.", with: "")
    }

    /// The tab switch is still settling when the rows first exist; a press then is refused.
    private func waitHittable(_ element: XCUIElement) {
        XCTAssertTrue(waitToMatch(element, "isHittable == true", timeout: 10),
                      "\(element.identifier) never became hittable")
    }

    /// Open the task's details through the row's long-press menu, then close the sheet.
    private func openDetails(_ app: XCUIApplication, row: XCUIElement) {
        waitHittable(row)
        longPress(row, 1.0)
        let details = app.buttons["Details, dates & priority"]
        XCTAssertTrue(details.waitForExistence(timeout: 5), "no Details item in the row menu")
        details.tap()
        let title = app.navigationBars["Task"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the task sheet did not open")
        title.buttons["Done"].tap()
        waitGone(title, "the task sheet did not close")
    }

    /// Tap rows until one opens a conversation; returns that row's task id. A row with
    /// no session opens a New Session draft instead, which is cancelled untouched, and
    /// the drawer is opened again for the next try.
    private func openSomeSession(_ app: XCUIApplication, rows: XCUIElementQuery, skipping: Set<String>) -> String? {
        for index in 0..<min(rows.count, 8) {
            let row = rows.element(boundBy: index)
            let id = taskId(of: row)
            guard !skipping.contains(id) else { continue }
            waitHittable(row)
            row.tap()
            if app.buttons["session.menu"].waitForExistence(timeout: 12) {
                waitGone(board(app), "opening a session left the drawer open over it")
                return id
            }
            let cancel = app.buttons["Cancel"].firstMatch
            if cancel.waitForExistence(timeout: 3) {
                cancel.tap()
                waitGone(cancel, "the New Session draft did not close")
            }
            if !board(app).exists { app.buttons["tasks.menu"].tap() }
        }
        return nil
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    // MARK: - A task tap is a session tap

    /// The whole point of the shape: a board row lands in its conversation, on the tab's
    /// page, with the drawer out of the way; the task's details are the session's title.
    func testABoardRowOpensItsSessionAndTheTitleOpensTheTask() throws {
        let app = launchDemo()
        let rows = try openBoard(app)
        guard openSomeSession(app, rows: rows, skipping: []) != nil else {
            throw XCTSkip("no board row near the top has a session to open")
        }
        attach(app, "session-on-the-page")
        let title = app.buttons["session.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the session title is not a button")
        title.tap()
        let sheet = app.navigationBars["Task"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the title did not open the task")
        sheet.buttons["Done"].tap()
        waitGone(sheet, "the task sheet did not close")
        XCTAssertTrue(app.buttons["session.menu"].exists, "closing the task left the session")
    }

    // MARK: - Recently opened

    func testWhatWasOpenedIsListedNewestFirstAndReopens() throws {
        let app = launchDemo()
        let rows = try openBoard(app)
        // The demo's sample history, as every launch of the demo starts it.
        openRecents(app)
        XCTAssertTrue(recentRows(app).firstMatch.waitForExistence(timeout: 5), "the demo has no sample history")
        let sample = recentRows(app).allElementsBoundByIndex.map(\.identifier)
        backToBoard(app)
        // The list has no Clear (it is one synced list on every surface, and a union merge
        // brings a removed row back): what this test opens goes on top of the sample.

        // 1. A task's details.
        let detailsRow = rows.element(boundBy: 0)
        let detailsId = taskId(of: detailsRow)
        openDetails(app, row: detailsRow)

        // 2. A conversation, opened from the board.
        guard let sessionId = openSomeSession(app, rows: rows, skipping: [detailsId]) else {
            throw XCTSkip("no board row near the top has a session to open")
        }

        // 3. The edge swipe opens the drawer over the session; the clock lists, newest first.
        edgeSwipe(app, atY: app.windows.firstMatch.frame.height * 0.55)
        XCTAssertTrue(board(app).waitForExistence(timeout: 5), "the edge swipe did not open the board")
        openRecents(app)
        let listed = recentRows(app)
        let listedCount = listed.count
        XCTAssertGreaterThanOrEqual(listedCount, 2)
        XCTAssertEqual(listed.element(boundBy: 0).identifier, "tasks.recents.row.\(sessionId)")
        XCTAssertEqual(listed.element(boundBy: 1).identifier, "tasks.recents.row.\(detailsId)")
        attach(app, "recents-two-rows")

        // 4. The conversation's row goes back to the conversation, and the drawer closes.
        listed.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 12),
                      "the row did not reopen its conversation")
        // The scrim, not the page: a shut drawer folds to one element that still carries
        // the identifier of the page it was left on.
        waitGone(board(app), "the drawer stayed open over the conversation")

        // The drawer comes back on the board, where its calendar and + are: a session put
        // on the page leaves Recently opened, as it ends a search (UI QA, 2026-10-11).
        app.buttons["tasks.menu"].tap()
        XCTAssertTrue(board(app).waitForExistence(timeout: 5), "the board button did not open the drawer")
        waitGone(app.navigationBars["Recently opened"], "the drawer came back on Recently opened")
        XCTAssertTrue(app.buttons["tasks.calendar"].waitForExistence(timeout: 5), "the board's toolbar is not back")

        // …and the details row's long press opens the details.
        openRecents(app)
        longPress(app.descendants(matching: .any)["tasks.recents.row.\(detailsId)"], 1.0)
        let details = app.buttons["Task Details"]
        XCTAssertTrue(details.waitForExistence(timeout: 5), "no Task Details in the row's menu")
        details.tap()
        let sheet = app.navigationBars["Task"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the menu did not open the task")
        sheet.buttons["Done"].tap()
        waitGone(sheet, "the task sheet did not close")

        // 5. Reopening moved it to the top, still one row per task.
        XCTAssertEqual(recentRows(app).count, listedCount, "still one row per task")
        XCTAssertEqual(recentRows(app).element(boundBy: 0).identifier, "tasks.recents.row.\(detailsId)")
        closeWithScrim(app)

        // 6. A relaunch starts the demo again from its sample data, history included, and
        // the demo reopens nothing: the tab opens on the board. (Outside the demo a launch
        // reopens the newest session and the history survives: `RecentOpensTests`.)
        app.terminate()
        let again = launchDemo()
        let tasks = again.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 30))
        tasks.tap()
        XCTAssertTrue(board(again).waitForExistence(timeout: 15), "the demo's tab did not open on the board")
        XCTAssertFalse(again.buttons["session.menu"].exists, "the demo reopened a session")
        openRecents(again)
        _ = recentRows(again).firstMatch.waitForExistence(timeout: 5)
        XCTAssertEqual(recentRows(again).allElementsBoundByIndex.map(\.identifier), sample,
                       "a relaunch did not start the demo's history again")
    }

    // MARK: - Gestures inside the drawer

    /// A sideways drag on a chip rail that scrolls is the rail's, never a close. A rail
    /// whose chips all fit does not scroll (`.scrollBounceBehavior(.basedOnSize)`), so the
    /// same drag closes the drawer as a drag anywhere else does (`DrawerCloseExemption`).
    ///
    /// The demo's rail fits on a phone since Parked left the board (2026-11-12: All, Focus
    /// and Satellite); a narrow phone or a larger text size can still overflow it. The
    /// overflow case with real data runs on the Pin fixture
    /// (`testThePinnedChipRailStaysVisibleAfterVerticalAndDiagonalDrags`).
    func testADragOnTheChipRailIsTheRailsOnlyWhileItScrolls() throws {
        let app = launchDemo()
        _ = try openBoard(app)
        let bar = app.descendants(matching: .any)["board.bandBar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "no chip rail on the board")
        // Wait out the slide: the drag is aimed by the bar's frame, which moves with it.
        let deadline = Date().addingTimeInterval(5)
        while bar.frame.minX < 0, Date() < deadline { usleep(100_000) }
        let railFrame = bar.frame
        // A clipped chip still reports its full frame, so the chips' extent says whether
        // the rail has anything to scroll to.
        let chips = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'board.chip.'"))
        let all = app.buttons["board.chip.all"]
        XCTAssertTrue(all.waitForExistence(timeout: 5), "no All chip on the rail")
        let filters = app.buttons["board.filters"]
        let railEnd = filters.exists ? filters.frame.minX : railFrame.maxX
        let chipsEnd = chips.allElementsBoundByIndex.map(\.frame.maxX).max() ?? 0
        let scrolls = chipsEnd > railEnd + 1
        let allBefore = all.frame.minX
        let from = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -200, dy: 0)))
        if scrolls {
            XCTAssertTrue(board(app).waitForExistence(timeout: 2),
                          "a drag on the scrolling chip rail closed the drawer (rail at \(railFrame), chips to \(chipsEnd))")
            XCTAssertLessThan(all.frame.minX, allBefore - 30, "the drag did not scroll the rail")
        } else {
            waitGone(board(app),
                     "a drag on a chip rail that cannot scroll left the drawer open (rail at \(railFrame), chips to \(chipsEnd))")
        }
    }

    func testTheInlineChipRailStaysVisibleAcrossThePinHandoff() throws {
        let app = launchDemo()
        _ = try openBoard(app)
        let window = app.windows.firstMatch
        let filters = app.buttons["board.filters"]
        let all = app.buttons["board.chip.all"]
        XCTAssertTrue(filters.waitForExistence(timeout: 5))
        for round in 0..<3 {
            let inlineY = filters.frame.midY
            let up = window.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.7))
            up.press(forDuration: 0.05, thenDragTo: up.withOffset(CGVector(dx: 0, dy: -240)))
            XCTAssertLessThan(filters.frame.midY, inlineY - 20, "the board never crossed into its pinned layout")
            for dy: CGFloat in [-140, 140] {
                let start = window.coordinate(withNormalizedOffset: .zero)
                    .withOffset(CGVector(dx: 100, dy: filters.frame.midY))
                start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)))
                XCTAssertTrue(board(app).exists)
                XCTAssertTrue(all.isHittable, "round \(round): the inline/pinned handoff lost All")
                XCTAssertEqual(all.frame.midY, filters.frame.midY, accuracy: 2)
                attach(app, "rail-handoff-\(round)-\(Int(dy))")
            }
            let down = window.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.3))
            for _ in 0..<2 {
                down.press(forDuration: 0.05, thenDragTo: down.withOffset(CGVector(dx: 0, dy: 400)))
            }
            XCTAssertGreaterThan(filters.frame.midY, inlineY - 10, "the board never returned to its inline layout")
        }
    }

    func testThePinnedChipRailStaysVisibleAfterVerticalAndDiagonalDrags() throws {
        // Two built-ins fit on a small phone; a real custom tier exercises overflow.
        let environment = ProcessInfo.processInfo.environment
        guard let server = environment["WALNUT_UITEST_SERVER"],
              let url = URL(string: UITestLaunch.pairedServer(server)), url.host == "127.0.0.1",
              let port = url.port, port != 3456, port != 3457,
              let token = environment["WALNUT_UITEST_TOKEN"], !token.isEmpty,
              let customTier = environment["WALNUT_UITEST_ROW_QUERY"], customTier.hasPrefix("ct_") else {
            throw XCTSkip("requires the isolated Pin fixture with a custom tier")
        }
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, url.absoluteString, "-walnut.deviceToken", token,
        ])
        // View choices survive process launches; the preceding custom Pin walk left
        // this board scoped to its two custom pins. Start the density walk in All.
        let tasksTab = app.tab(.tasks)
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 30))
        tasksTab.tap()
        if !board(app).waitForExistence(timeout: 3) { app.buttons["tasks.menu"].tap() }
        let allScope = app.buttons["board.chip.all"]
        XCTAssertTrue(allScope.waitForExistence(timeout: 10))
        if !allScope.isHittable {
            let rail = app.buttons["board.chip.\(customTier)"]
            rail.swipeRight()
        }
        allScope.tap()
        _ = try openBoard(app)
        let window = app.windows.firstMatch
        let filters = app.buttons["board.filters"]
        let all = app.buttons["board.chip.all"]
        XCTAssertTrue(filters.waitForExistence(timeout: 5))
        XCTAssertTrue(all.waitForExistence(timeout: 5))
        for id in ["focus", "satellite", customTier] {
            XCTAssertTrue(app.buttons["board.chip.\(id)"].exists, "the fixture must include \(id) tasks")
        }
        XCTAssertFalse(app.buttons["board.chip.wait"].exists)
        XCTAssertFalse(app.buttons["board.chip.backlog"].exists)
        let inlineY = filters.frame.midY
        let listStart = window.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.7))
        listStart.press(forDuration: 0.05, thenDragTo: listStart.withOffset(CGVector(dx: 0, dy: -300)))
        let y = filters.frame.midY
        XCTAssertLessThan(y, inlineY - 20, "the board never reached its pinned layout")
        let satelliteBefore = app.buttons["board.chip.satellite"].frame.minX
        for round in 0..<3 {
            for dy: CGFloat in [-180, 180] {
                let start = window.coordinate(withNormalizedOffset: .zero)
                    .withOffset(CGVector(dx: 100, dy: y))
                start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)))
                XCTAssertTrue(board(app).exists)
                XCTAssertTrue(all.isHittable, "round \(round): vertical drag hid All")
                XCTAssertEqual(all.frame.midY, y, accuracy: 2, "vertical drag moved the chips")
                attach(app, "rail-vertical-\(round)-\(Int(dy))")
            }
        }
        let sideways = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: 230, dy: y))
        sideways.press(forDuration: 0.05, thenDragTo: sideways.withOffset(CGVector(dx: -180, dy: -12)))
        XCTAssertTrue(board(app).exists, "a diagonal rail drag closed the drawer")
        let custom = app.buttons["board.chip.\(customTier)"]
        XCTAssertTrue(custom.isHittable, "the rail no longer scrolls horizontally")
        XCTAssertLessThan(app.buttons["board.chip.satellite"].frame.minX, satelliteBefore - 30)
        XCTAssertEqual(custom.frame.midY, y, accuracy: 2)
        attach(app, "rail-diagonal")
        let reverse = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: 65, dy: y))
        reverse.press(forDuration: 0.05, thenDragTo: reverse.withOffset(CGVector(dx: 180, dy: 0)))
        let focus = app.buttons["board.chip.focus"]
        XCTAssertTrue(focus.isHittable)
        focus.tap()
        XCTAssertTrue(focus.isSelected, "Focus did not select")
        let satellite = app.buttons["board.chip.satellite"]
        XCTAssertTrue(satellite.isHittable)
        satellite.tap()
        XCTAssertTrue(satellite.isSelected, "Satellite did not select")
        closeWithScrim(app)
        app.buttons["tasks.menu"].tap()
        XCTAssertTrue(board(app).waitForExistence(timeout: 5))
        XCTAssertTrue(satellite.isHittable, "reopening the drawer lost its selected chip")
        XCTAssertTrue(satellite.isSelected, "reopening the drawer reset its tier")
        attach(app, "rail-reopened")
        let back = window.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: 65, dy: filters.frame.midY))
        back.press(forDuration: 0.05, thenDragTo: back.withOffset(CGVector(dx: 180, dy: 0)))
        XCTAssertTrue(all.isHittable)
        all.tap()
    }

    /// Pushing the drawer shut from a board row closes it, and neither opens nor swipes
    /// the row: a row's leading swipe COMPLETES its task, so a close drag that also
    /// swiped it would complete a task nobody meant to touch.
    func testDraggingTheDrawerShutFromARowLeavesTheRowAlone() throws {
        let app = launchDemo()
        let rows = try openBoard(app)
        let row = rows.element(boundBy: 1)
        let ring = app.descendants(matching: .any)["board.ring.\(taskId(of: row))"]
        XCTAssertTrue(ring.waitForExistence(timeout: 5))
        let ringLabel = ring.label
        // What the page showed before the drag (a restored session, or the empty page).
        let pageTitle = app.buttons["session.title"].exists ? app.buttons["session.title"].label : nil
        let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -240, dy: 0)))
        waitGone(board(app), "a leftward drag did not close the drawer")
        // Shut, the board is off screen and takes no touch. Its List rows stay in the
        // accessibility tree (the known gap `LeadingDrawerHost.keepsDrawerMounted` records).
        XCTAssertFalse(row.isHittable, "the shut drawer's row can still be touched")
        XCTAssertFalse(
            app.descendants(matching: .any)["newSessionChat.pathPill"].waitForExistence(timeout: 2),
            "the drag also opened the row's draft"
        )
        let after = app.buttons["session.title"].exists ? app.buttons["session.title"].label : nil
        XCTAssertEqual(after, pageTitle, "the drag also opened the row's session")
        app.buttons["tasks.menu"].tap()
        XCTAssertTrue(board(app).waitForExistence(timeout: 5))
        // Open again: rows and search field.
        XCTAssertTrue(ring.waitForExistence(timeout: 5), "the reopened board's rows are not in the accessibility tree")
        XCTAssertTrue(app.searchFields["Search tasks & sessions"].waitForExistence(timeout: 5), "the reopened board has no search field")
        XCTAssertEqual(ring.label, ringLabel, "the row's done state changed")
        XCTAssertFalse(app.buttons["Reopen"].exists || app.buttons["Done"].exists,
                       "a swipe action is showing on a board row")
    }

    /// Over the calendar (a page pushed over the session) the left edge is the page's back
    /// swipe, never the drawer.
    func testTheEdgeSwipeOnTheCalendarGoesBack() throws {
        try edgeSwipeOnTheCalendarGoesBack(launchDemo())
    }

    /// The same swipe while the app's main thread is busy as the finger lands, as on a loaded CI
    /// runner (run 48913276453): its moves reach the app together, the first one far from the
    /// edge, and the system's edge swipe either never begins (a scroll view under the finger took
    /// the drag) or begins and ends on that one late move (UIKit cancelled its pop); the page
    /// stayed both ways (`EdgeSwipeBack`). The launch argument holds the main thread half a second
    /// as a touch lands at the edge of a pushed page (`UITestTouchHitch`).
    func testTheEdgeSwipeOnTheCalendarGoesBackWhenTheAppIsBusyAsTheFingerLands() throws {
        try edgeSwipeOnTheCalendarGoesBack(launchDemo(["-walnut.uiTestTouchHitch"]))
    }

    private func edgeSwipeOnTheCalendarGoesBack(_ app: XCUIApplication) throws {
        _ = try openBoard(app)
        let calendar = app.buttons["tasks.calendar"]
        XCTAssertTrue(calendar.waitForExistence(timeout: 5), "no calendar button on the board")
        calendar.tap()
        let page = app.navigationBars["Calendar"]
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the calendar page did not open")
        waitGone(board(app), "the drawer stayed open over the calendar")
        let window = app.windows.firstMatch
        let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
            .withOffset(CGVector(dx: 1, dy: 0))
        // What a failure needs to tell "the finger never reached the page's edge gesture" from "the
        // page was still moving" and "the page started back and returned" (2026-12-02, CI run
        // 46841840074: the swipe was sent, the Calendar bar stayed at x 0 for all five looks, and
        // neither the page went back nor the drawer opened). Read before the swipe, so it adds no wait.
        let atSwipe = "page frame=\(page.frame) back hittable=\(app.buttons["BackButton"].isHittable) "
            + "scrim exists=\(board(app).exists) window=\(window.frame) finger down at \(start.screenPoint)"
        start.press(
            forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: 300, dy: 0)),
            withVelocity: 600, thenHoldForDuration: 0
        )
        let looks = PageLooks()
        // One snapshot a look: the page's `exists`, then its frame, failed the test when the page
        // left in between ("Failed to get matching snapshot").
        let wentBack = waitToMatch(page, NSPredicate { _, _ in
            let shown = readOnce(page)
            looks.note(shown?.frame.minX)
            return shown == nil
        }, timeout: 5)
        XCTAssertTrue(wentBack, "the edge swipe did not go back; at the swipe: \(atSwipe); "
            + "the page's left edge at each look (0 is at rest, a page going back leaves 0): \(looks.summary)")
        XCTAssertFalse(board(app).exists, "the edge swipe opened the drawer over a pushed page")
    }

    /// The pushed page's left edge at each look while its going back is awaited.
    private final class PageLooks: @unchecked Sendable {
        private var xs: [String] = []
        func note(_ minX: CGFloat?) { xs.append(minX.map { String(format: "%.1f", $0) } ?? "gone") }
        var summary: String { xs.isEmpty ? "no look" : xs.joined(separator: " ") }
    }
}
