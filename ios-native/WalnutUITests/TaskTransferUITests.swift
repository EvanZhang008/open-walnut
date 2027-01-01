import XCTest

/// Moving a task from its chat's menu: harness, host and how the conversation goes, on one sheet.
final class TaskTransferUITests: XCTestCase {
    private static let demoURL = "https://demo.walnut.invalid"

    override func setUpWithError() throws { continueAfterFailure = false }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func openBoard(_ app: XCUIApplication) {
        let tryDemo = app.buttons["setup.tryDemo"]
        if tryDemo.waitForExistence(timeout: 15) { tryDemo.tap() }
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "the demo never opened")
        app.tab(.tasks).tap()
        let scrim = app.descendants(matching: .any)["tasks.drawer.scrim"].firstMatch
        if !scrim.waitForExistence(timeout: 3) { app.buttons["tasks.menu"].tap() }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board did not open")
    }

    private func openTransfer(_ app: XCUIApplication, typing words: String? = nil) {
        openBoard(app)
        let search = app.searchFields["Search tasks & sessions"]
        XCTAssertTrue(search.waitForExistence(timeout: 30), "no search on the board")
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "no keyboard")
        search.typeWhole("pricing")
        let hit = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Redesign the pricing page")).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 20), "no hit for pricing")
        hit.tap()
        let menu = app.buttons["session.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 20), "the hit opened no session")
        if let words {
            let box = app.descendants(matching: .any)["chat.composer"].firstMatch
            XCTAssertTrue(box.waitForExistence(timeout: 20), "no message box")
            box.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "no keyboard")
            box.typeWhole(words)
        }
        menu.tap()
        let row = app.buttons["session.transfer"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no Transfer row in the session menu")
        shot(app, "1-menu")
        row.tap()
    }

    func testPicksAHostWithTheSummaryAsTheDefaultAndTransfers() throws {
        let app = UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL])
        let words = "Not sent yet"
        openTransfer(app, typing: words)

        let submit = app.buttons["transfer.submit"]
        let cloud = app.buttons["transfer.host.cloud"]
        XCTAssertTrue(cloud.waitForExistence(timeout: 20), "no hosts on the sheet")
        XCTAssertFalse(submit.isEnabled, "nothing is picked yet")
        cloud.tap()
        XCTAssertTrue(waitToMatch(submit, "isEnabled == true", timeout: 5))
        XCTAssertFalse(app.buttons["transfer.engine.codex"].isEnabled, "Codex cannot run on that host")
        shot(app, "2-host-picked")
        app.swipeUp()
        let summary = app.buttons["transfer.mode.brief"]
        XCTAssertTrue(summary.waitForExistence(timeout: 5), "no way to say how the conversation goes")
        XCTAssertTrue(summary.isSelected, "the summary is the default")
        shot(app, "3-start")
        app.buttons["transfer.mode.carry"].tap()
        XCTAssertTrue(waitToMatch(app.buttons["transfer.mode.carry"], "isSelected == true", timeout: 5))
        submit.tap()
        XCTAssertTrue(submit.waitForNonExistence(timeout: 15), "the sheet stayed open")
        let progress = app.descendants(matching: .any)["transfer.progress"].firstMatch
        XCTAssertTrue(progress.waitForExistence(timeout: 5), "nothing says the move goes on")
        shot(app, "4-moving")
        // A page still typed on stays, and its strip offers the new session.
        let open = app.buttons["transfer.open"]
        XCTAssertTrue(pollUntil(timeout: 30) { open.exists || !progress.exists }, "the move never ended")
        // A page nobody types on opens it by itself, with Open there for a moment before it does.
        if !progress.waitForNonExistence(timeout: 5), open.exists { open.tap() }
        XCTAssertTrue(progress.waitForNonExistence(timeout: 15), "the new session did not open")
        // The new session took the old one's place: the board's key is there, and the earlier chat is a tap away.
        XCTAssertTrue(app.buttons["tasks.menu"].waitForExistence(timeout: 15), "no way to the board from the new chat")
        XCTAssertTrue(app.buttons["transfer.earlier"].waitForExistence(timeout: 5), "no way to the earlier chat")
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 15), "no chat after the move")
        let held = NSPredicate(format: "value CONTAINS %@", words)
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "chat.composer").matching(held).firstMatch.waitForExistence(timeout: 10),
                      "what was typed before the move is not in the new session's box")
        shot(app, "5-new-session")
        XCTAssertFalse(app.alerts.firstMatch.exists)
    }

    func testAMoveThatFailsAfterItWasAcceptedSaysWhy() throws {
        let app = UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.demoTransferFails", "YES"])
        openTransfer(app)
        let host = app.buttons["transfer.host.devbox"]
        XCTAssertTrue(host.waitForExistence(timeout: 20), "no hosts on the sheet")
        host.tap()
        let submit = app.buttons["transfer.submit"]
        XCTAssertTrue(waitToMatch(submit, "isEnabled == true", timeout: 5))
        submit.tap()
        let alert = app.alerts["The transfer did not finish"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30), "the failure was never shown")
        XCTAssertTrue(alert.staticTexts["Dev box went offline. The task stays where it is."].waitForExistence(timeout: 5), "no reason in the alert")
        shot(app, "6-failed")
        alert.buttons["OK"].tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 10))
    }

    func testATaskWithNoSessionChoosesTheHostItStartsOn() throws {
        let app = UITestLaunch.launch([UITestLaunch.serverURLArgument, Self.demoURL])
        openBoard(app)
        app.buttons["tasks.recents"].tap()
        let row = app.descendants(matching: .any)["tasks.recents.row.t-quotes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the task is not in Recently opened")
        longPress(row)
        let details = app.buttons["Task Details"]
        XCTAssertTrue(details.waitForExistence(timeout: 5), "no Task Details in the row's menu")
        details.tap()
        let start = app.buttons["task.startHost"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "no host row on a task with no session")
        shot(app, "7-start-host-row")
        start.tap()
        let host = app.buttons["startHost.devbox"]
        XCTAssertTrue(host.waitForExistence(timeout: 15), "no hosts on the sheet")
        shot(app, "8-start-host-sheet")
        host.tap()
        XCTAssertTrue(host.waitForNonExistence(timeout: 15), "the sheet stayed open")
        XCTAssertTrue(waitToMatch(start, "label CONTAINS 'Starts on Dev box'", timeout: 5))
    }
}
