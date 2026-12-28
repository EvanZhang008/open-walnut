import XCTest

/// A finger that scrolls the task page opens nothing on it: every row there is a button or a menu, and a
/// drag that starts on one is a scroll. (2026-12-28: a slow drag opened the Due Date panel, and a session.)
final class TaskPageDragUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() { continueAfterFailure = true }

    /// Being measured: what each way of stopping the press does (`ScrollIsNoTap.swift`), printed as `DRAG` lines.
    @MainActor func testGuard0() throws { try walk(0) }
    @MainActor func testGuard1() throws { try walk(1) }
    @MainActor func testGuard2() throws { try walk(2) }
    @MainActor func testGuard3() throws { try walk(3) }
    @MainActor func testGuard4() throws { try walk(4) }
    @MainActor func testGuard5() throws { try walk(5) }

    @MainActor
    private func walk(_ fix: Int) throws {
        app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, "https://demo.walnut.invalid", "-walnut.deviceToken", "walnut-demo-token", "-walnut.debug.showTouches", "YES", "-walnut.debug.pressGuard", "\(fix)",
        ])
        XCTAssertTrue(app.tab(.tasks).waitForExistence(timeout: 60), "the demo never opened")
        app.tab(.tasks).tap()
        if !element("tasks.drawer.scrim").waitForExistence(timeout: 3) { app.buttons["tasks.menu"].tap() }
        let search = app.searchFields["Search tasks & sessions"]
        XCTAssertTrue(search.waitForExistence(timeout: 30), "no search on the board")
        search.tap()
        search.typeWhole("pricing")
        let hit = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Redesign the pricing page")).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 20), "no hit")
        hit.tap()
        openTheTaskPage()
        // Half height first: the drag also raises the sheet.
        drag("half, menu row", from: "task.prop.background", by: -110)
        openTheTaskPage()
        element("task.detail.scroll").swipeUp()
        for x in [CGFloat(0.5), 0.02] {
            for (row, by) in [("task.prop.due", CGFloat(-60)), ("task.prop.due", 60), ("task.prop.project", -60), ("task.prop.priority", 60)] {
                drag("full, x \(x)", from: row, by: by, x: x)
                drag("full, no hold, x \(x)", from: row, by: -by, x: x, hold: 0)
            }
        }
    }

    @MainActor
    private func openTheTaskPage() {
        if element("task.detail.scroll").exists { return }
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 20), "no session menu")
        app.buttons["session.menu"].tap()
        let row = app.buttons["session.taskDetails"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no task page in the menu")
        waitStill(row)
        row.tap()
        XCTAssertTrue(element("task.prop.due").waitForExistence(timeout: 20), "the task page did not open")
        sleep(1)
    }

    @MainActor
    private func drag(_ name: String, from id: String, by dy: CGFloat, x: CGFloat = 0.5, hold: TimeInterval = 0.5) {
        let row = element(id)
        guard row.exists, row.isHittable else { return print("DRAG \(self.name) \(name) \(id): not in reach, \(row.exists ? "\(row.frame)" : "gone")") }
        let was = row.frame
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * x, dy: was.midY))
        from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: .slow, thenHoldForDuration: hold)
        sleep(1)
        let opened = opened()
        print("DRAG \(self.name) \(name) \(id) by \(dy): from \(was) to \(row.exists ? "\(row.frame)" : "gone"), opened \(opened ?? "nothing")")
        guard opened != nil else { return }
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "\(name) \(id)"; shot.lifetime = .keepAlways; add(shot)
        if app.navigationBars.buttons["Cancel"].firstMatch.exists { app.navigationBars.buttons["Cancel"].firstMatch.tap() }
        else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap() }
        sleep(1)
    }

    @MainActor
    private func opened() -> String? {
        if app.navigationBars["Due Date"].exists { return "the due date" }
        if element("task.project.search").exists { return "the projects" }
        if app.collectionViews.buttons.firstMatch.exists, !element("task.prop.due").isHittable { return "a menu" }
        return nil
    }

    @MainActor
    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
}
