import XCTest

/// The new-task sheet of the experiment `project_first_start` (v6): two mode tiles, Project and
/// Where, the one line under them, the Where sheet, and a composer that never moves.
///
/// Every launch is in the in-app demo (`DemoMode`); `-walnut.demoProjectFirst YES` turns the
/// experiment on there and gives the demo projects their code sources (`DemoProjectStart`):
/// Pebble makes a git worktree on the Mac, Acme Website a "Package workspace" on the build box.
/// The demo server lives in the app's memory: nothing here writes to any server.
final class ProjectFirstStartUITests: XCTestCase {

    private static let demoURL = "https://demo.walnut.invalid"
    private static let demoToken = "walnut-demo-token"

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", identifier)).firstMatch
    }

    private func launch(experiment: Bool) -> XCUIApplication {
        var args = [UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken]
        if experiment { args += ["-walnut.demoProjectFirst", "YES"] }
        return UITestLaunch.launch(args)
    }

    /// The Tasks tab with its board drawer open, then New task.
    private func openNewTask(_ app: XCUIApplication) {
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasks.tap()
        let scrim = app.descendants(matching: .any)["tasks.drawer.scrim"]
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10), "no board button on the Tasks page")
            menu.tap()
        }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board drawer did not open")
        app.buttons["sessions.new"].tap()
    }

    /// The composer's frame, once it holds still.
    private func composerFrame(_ app: XCUIApplication) -> CGRect {
        let composer = element(app, "chat.composer")
        XCTAssertTrue(composer.waitForExistence(timeout: 15), "no composer")
        waitStill(composer)
        return composer.frame
    }

    private func assertSameFrame(_ a: CGRect, _ b: CGRect, _ step: String) {
        XCTAssertEqual(a.minY, b.minY, accuracy: 1, "the composer moved: \(step)")
        XCTAssertEqual(a.height, b.height, accuracy: 1, "the composer changed height: \(step)")
    }

    private func button(_ app: XCUIApplication, label prefix: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    /// With the experiment off the draft is today's: the folder pill, no tiles.
    func testWithTheExperimentOffTheDraftIsUnchanged() throws {
        let app = launch(experiment: false)
        openNewTask(app)
        XCTAssertTrue(element(app, "newSessionChat.projectPill").waitForExistence(timeout: 15), "the draft did not open")
        XCTAssertFalse(element(app, "newTask.tiles").exists, "the tiles show with the experiment off")
        XCTAssertFalse(element(app, "newTask.where").exists)
    }

    /// The newest project comes back where it ran last; Where opens with Auto first and ticked;
    /// Quick chat takes the group's place; the composer never moves.
    func testTheSheetRestoresTheNewestProjectAndTheComposerHoldsStill() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        XCTAssertTrue(element(app, "newTask.tiles").waitForExistence(timeout: 15), "no mode tiles")
        let projectRow = element(app, "newTask.project")
        let whereRow = element(app, "newTask.where")
        let line = element(app, "newTask.line")
        XCTAssertTrue(waitToMatch(projectRow, "label == 'Project: Pebble'"), projectRow.label)
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Mac, Auto · New worktree'"), whereRow.label)
        XCTAssertTrue(waitToMatch(line, "label BEGINSWITH 'Last used: Auto on Mac'"), line.label)
        XCTAssertTrue(element(app, "newSessionChat.modePill").label.hasPrefix("Permission mode:"))
        let start = composerFrame(app)

        // Where: the host on top, Auto first and ticked, then this host's folders.
        whereRow.tap()
        XCTAssertTrue(element(app, "where.sheet").waitForExistence(timeout: 10), "no Where sheet")
        XCTAssertTrue(waitToMatch(element(app, "where.host"), "label == 'Host: Mac'"))
        let auto = element(app, "where.auto")
        XCTAssertTrue(auto.waitForExistence(timeout: 10), "no Auto row")
        XCTAssertTrue(auto.label.hasPrefix("Auto · New worktree"), auto.label)
        XCTAssertTrue(auto.isSelected, "Auto is not ticked")
        XCTAssertTrue(element(app, "where.folder").waitForExistence(timeout: 10), "no folders on the Mac")
        element(app, "where.done").tap()
        XCTAssertTrue(element(app, "where.sheet").waitForNonExistence(timeout: 10))
        assertSameFrame(start, composerFrame(app), "after the Where sheet")

        // Quick chat: the block in the group's place, two things to try, the same composer.
        element(app, "newTask.tile.chat").tap()
        XCTAssertTrue(element(app, "newTask.quickBlock").waitForExistence(timeout: 10), "no Quick chat block")
        XCTAssertTrue(whereRow.waitForNonExistence(timeout: 10), "the group stayed in Quick chat")
        XCTAssertTrue(button(app, label: "Find a task").waitForExistence(timeout: 10), "no Try chips")
        XCTAssertTrue(waitToMatch(element(app, "chat.send"), "label == 'Ask Walnut'"))
        assertSameFrame(start, composerFrame(app), "after Quick chat")

        element(app, "newTask.tile.task").tap()
        XCTAssertTrue(whereRow.waitForExistence(timeout: 10), "the group did not come back")
        XCTAssertTrue(waitToMatch(element(app, "chat.send"), "label == 'Start task'"))
        assertSameFrame(start, composerFrame(app), "back in Start task")
    }

    /// A Recent chip restores the folder the project ran in last; Back to Auto; a host that
    /// cannot make the project's workspace says so, Start is off, and Run on fixes it.
    func testAHostThatCannotMakeTheWorkspaceSaysSoAndOffersItsOwnHost() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(whereRow.waitForExistence(timeout: 15), "the sheet did not open")
        let start = composerFrame(app)

        let acme = app.buttons.matching(NSPredicate(format: "identifier == 'newTask.chip' AND label == 'Acme Website'")).firstMatch
        XCTAssertTrue(acme.waitForExistence(timeout: 10), "no Acme Website chip")
        acme.tap()
        let line = element(app, "newTask.line")
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Build box, infra'"), whereRow.label)
        XCTAssertTrue(waitToMatch(line, "label BEGINSWITH 'Last used: infra'"), line.label)
        assertSameFrame(start, composerFrame(app), "after a Recent chip")

        let back = element(app, "newTask.line.secondary")
        XCTAssertTrue(waitToMatch(back, "label == 'Back to Auto'"), back.label)
        back.tap()
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Build box, Auto · New Package workspace'"), whereRow.label)

        // The Mac cannot make one: the Auto row is greyed with its reason and the way out.
        whereRow.tap()
        XCTAssertTrue(element(app, "where.sheet").waitForExistence(timeout: 10), "no Where sheet")
        element(app, "where.host").tap()
        let mac = button(app, label: "Mac")
        XCTAssertTrue(mac.waitForExistence(timeout: 10), "no Mac in the host menu")
        mac.tap()
        let auto = element(app, "where.auto")
        XCTAssertTrue(waitToMatch(auto, "label CONTAINS 'not available' AND label CONTAINS 'Mac cannot make one.'"), auto.label)
        XCTAssertTrue(element(app, "where.autoWayOut").waitForExistence(timeout: 10), "no way out to the build box")
        element(app, "where.done").tap()
        XCTAssertTrue(element(app, "where.sheet").waitForNonExistence(timeout: 10))

        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Mac, No Package workspace'"), whereRow.label)
        XCTAssertTrue(waitToMatch(line, "label == 'Mac cannot make a Package workspace.'"), line.label)
        assertSameFrame(start, composerFrame(app), "on a host that cannot start")

        let runOn = element(app, "newTask.line.primary")
        XCTAssertTrue(waitToMatch(runOn, "label == 'Run on Build box'"), runOn.label)
        runOn.tap()
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Build box, Auto · New Package workspace'"), whereRow.label)
    }

    /// A typed path: one that is a project's folder names the project, one that is not there
    /// says so and cannot be used.
    func testATypedPathNamesItsProjectOrSaysItIsMissing() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(whereRow.waitForExistence(timeout: 15), "the sheet did not open")
        whereRow.tap()
        let search = element(app, "where.search")
        XCTAssertTrue(search.waitForExistence(timeout: 10), "no search field")
        search.tap()
        search.typeText("/Users/demo/code/pebble")
        XCTAssertTrue(waitForValue(search, "/Users/demo/code/pebble"))
        let use = element(app, "where.useTyped")
        XCTAssertTrue(waitToMatch(use, "label CONTAINS 'Project: Pebble (detected)'"), use.label)
        XCTAssertTrue(element(app, "where.crumbs").exists, "no crumbs for the typed path")

        element(app, "where.clear").tap()
        search.tap()
        search.typeText("/Users/demo/nothing")
        XCTAssertTrue(waitForValue(search, "/Users/demo/nothing"))
        XCTAssertTrue(waitToMatch(use, "label CONTAINS 'Folder not found on Mac'"), use.label)
        XCTAssertTrue(waitToMatch(use, "isEnabled == false"), "a missing folder can be used")
    }

    /// Start task from a project: the server makes the workspace first, the sheet says so, and
    /// the new session opens once it is there.
    func testAStartFromAProjectPreparesTheWorkspaceThenOpensTheSession() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Mac, Auto · New worktree'"), whereRow.label)
        let composer = element(app, "chat.composer")
        composer.tap()
        composer.typeText("Tidy the photo grid code")
        let send = element(app, "chat.send")
        XCTAssertTrue(waitToMatch(send, "isEnabled == true"), "Start task is off")
        send.tap()
        XCTAssertTrue(whereRow.waitForNonExistence(timeout: 60), "the sheet stayed up after Start task")
        let title = app.buttons["session.title"]
        XCTAssertTrue(waitToMatch(title, "label CONTAINS[c] 'photo grid'", timeout: 30), "the new session is not on the page")
    }
}
