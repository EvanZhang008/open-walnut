import XCTest

/// The one X of every card and notice (`NoticeCloseButton`), seen on the screens the demo opens, in
/// light and dark: each X on screen is a finger's square, and a screenshot of every stop is kept as
/// an attachment (2026-11-29: the X shipped on unit tests alone; nobody had looked at it).
///
/// OPT-IN like the other demo tests: "Try the demo" saves the demo pairing over the simulator's,
/// `TEST_RUNNER_WALNUT_UITEST_MAY_ERASE_APP_DATA=1`.
final class NoticeCloseTourUITests: XCTestCase {
    private static let demoURL = "https://demo.walnut.invalid"
    private static let optInVariable = "WALNUT_UITEST_MAY_ERASE_APP_DATA"

    override func setUpWithError() throws {
        continueAfterFailure = true
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment[Self.optInVariable] == "1",
            "The demo pairing replaces this simulator's; set TEST_RUNNER_\(Self.optInVariable)=1 to run it"
        )
    }

    override func tearDown() {
        XCUIDevice.shared.appearance = .light
        super.tearDown()
    }

    func testCloseButtonsLight() { tour(.light, name: "light") }

    func testCloseButtonsDark() { tour(.dark, name: "dark") }

    // MARK: - The tour

    private func tour(_ appearance: XCUIDevice.Appearance, name: String) {
        XCUIDevice.shared.appearance = appearance
        let app = UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL])
        let tryDemo = app.buttons["setup.tryDemo"]
        if tryDemo.waitForExistence(timeout: 15) { tryDemo.tap() }
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "the demo never opened")

        var seen: [String] = []
        // The board first (the Tasks tab's drawer, open on a fresh demo), once its rows are in.
        let firstRow = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'board.row.'")).firstMatch
        _ = firstRow.waitForExistence(timeout: 20)
        keep(app, "\(name)-board")
        seen += checkCloses(app, at: "\(name) board")
        for tab in [AppTab.tasks, .inbox, .chat, .notes] {
            // An open Tasks drawer hides the tab bar (as the Chat drawer does): close it first.
            let scrim = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'tasks.drawer.scrim'")).firstMatch
            if scrim.exists {
                scrim.tap()
                _ = scrim.waitForNonExistence(timeout: 5)
            }
            let button = app.tab(tab)
            XCTAssertTrue(button.waitForExistence(timeout: 20), "no \(tab.rawValue) tab")
            guard button.exists else { continue }
            button.tap()
            sleep(4)
            keep(app, "\(name)-\(tab.rawValue.lowercased())")
            seen += checkCloses(app, at: "\(name) \(tab.rawValue)")
        }
        // The demo's plain screens show only the demo banner's X (2026-12-01 run): open the two
        // notices the demo has data for, the Inbox filter line and a letter's decision card.
        seen += inboxNotices(app, name: name)
        print("[close-tour] \(name): \(Set(seen).sorted().joined(separator: ", "))")
        XCTAssertTrue(seen.contains("inbox.filterOn.close"), "the Inbox filter line has no X (\(name))")
        XCTAssertTrue(seen.contains("inbox.letter.decision.close"), "the decision card has no X (\(name))")

        // The demo's own banner: its X hides it.
        let demoClose = closeButton(app, "demo.banner.close")
        if demoClose.waitForExistence(timeout: 3), demoClose.isHittable {
            keep(app, "\(name)-demo-banner")
            demoClose.tap()
            XCTAssertTrue(waitGone(demoClose), "the demo banner's X did not hide it (\(name))")
            keep(app, "\(name)-demo-banner-closed")
        }
    }

    /// The Inbox's own notices: the line a filter shows ("Showing Unread only"), and the decision
    /// card of the demo's action letter. Each X is checked, kept in a screenshot, tapped, and must
    /// hide its notice.
    private func inboxNotices(_ app: XCUIApplication, name: String) -> [String] {
        var seen: [String] = []
        let inbox = app.tab(.inbox)
        guard inbox.waitForExistence(timeout: 10) else { XCTFail("no Inbox tab (\(name))"); return seen }
        inbox.tap()

        let unread = element(app, "inbox.filter.unread")
        if unread.waitForExistence(timeout: 10) {
            unread.tap()
            let close = closeButton(app, "inbox.filterOn.close")
            if close.waitForExistence(timeout: 10) {
                keep(app, "\(name)-inbox-filter")
                seen += checkCloses(app, at: "\(name) Inbox filter")
                close.tap()
                XCTAssertTrue(waitGone(element(app, "inbox.filterOn")), "the filter line's X did not hide it (\(name))")
                keep(app, "\(name)-inbox-filter-closed")
            } else { XCTFail("Unread showed no filter line (\(name))") }
            let all = element(app, "inbox.filter.all")
            if all.exists { all.tap() }
        } else { XCTFail("no Unread filter (\(name))") }

        let row = element(app, "inbox.row.l-headline")
        if row.waitForExistence(timeout: 10) {
            row.tap()
            let close = closeButton(app, "inbox.letter.decision.close")
            if close.waitForExistence(timeout: 10) {
                keep(app, "\(name)-letter-decision")
                seen += checkCloses(app, at: "\(name) letter")
                close.tap()
                XCTAssertTrue(element(app, "inbox.letter.decision.folded").waitForExistence(timeout: 5),
                              "the decision card's X did not fold it (\(name))")
                keep(app, "\(name)-letter-decision-folded")
            } else { XCTFail("the action letter showed no decision card (\(name))") }
            app.navigationBars.buttons.firstMatch.tap()
        } else { XCTFail("no demo action letter in the Inbox (\(name))") }
        return seen
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    // MARK: - Checking the X

    /// Every X on screen (the identifiers `NoticeCloseButton` is given): a 44 pt square at least,
    /// the demo banner's excepted in height (its band is 24 pt, `NoticeCloseButton.height`).
    private func checkCloses(_ app: XCUIApplication, at stop: String) -> [String] {
        let query = app.descendants(matching: .button).matching(NSPredicate(
            format: "identifier ENDSWITH '.close' OR identifier BEGINSWITH 'action.fold.' OR identifier BEGINSWITH 'routines.rowErrorDismiss.'"))
        var ids: [String] = []
        for i in 0..<min(query.count, 40) {
            let x = query.element(boundBy: i)
            guard x.exists, x.isHittable else { continue }
            let id = x.identifier
            let f = x.frame
            ids.append(id)
            XCTAssertGreaterThanOrEqual(drawnPoints(f.width), 44, "\(stop): \(id) is \(f.width) pt wide")
            if id != "demo.banner.close" {
                XCTAssertGreaterThanOrEqual(drawnPoints(f.height), 44, "\(stop): \(id) is \(f.height) pt tall")
            }
        }
        return ids
    }

    private func closeButton(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .button).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    private func waitGone(_ element: XCUIElement) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        return XCTWaiter().wait(for: [gone], timeout: 5) == .completed
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
