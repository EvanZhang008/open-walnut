import XCTest

/// The new-task sheet of the experiment `project_first_start`: two mode tiles, the places used
/// before (Recent / Most used, Browse folders), Where and Repo or package on the composer with the
/// one line over them, the Where sheet, and a composer that never moves.
///
/// Every launch is in the in-app demo (`DemoMode`); `-walnut.demoProjectFirst YES` turns the
/// experiment on there and gives the demo projects their code sources (`DemoProjectStart`):
/// Pebble makes a git worktree on the Mac, Acme Website a "Package workspace" on the build box;
/// three more folders of no project make six places, so Recent and Most used show different fives.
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

    private func launch(experiment: Bool, _ more: [String] = []) -> XCUIApplication {
        var args = [UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken]
        if experiment { args += ["-walnut.demoProjectFirst", "YES"] }
        return UITestLaunch.launch(args + more)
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

    /// The place rows of the sheet's list, and the one named `name` (its label starts "<name>.").
    private func places(_ app: XCUIApplication) -> XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "identifier == 'newTask.place'"))
    }

    private func place(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == 'newTask.place' AND label BEGINSWITH %@", "\(name).")).firstMatch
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
    /// Quick chat takes the Where block's place; the composer never moves.
    func testTheSheetRestoresTheNewestProjectAndTheComposerHoldsStill() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        XCTAssertTrue(element(app, "newTask.tiles").waitForExistence(timeout: 15), "no mode tiles")
        let projectRow = element(app, "newTask.project")
        let whereRow = element(app, "newTask.where")
        let line = element(app, "newTask.line")
        XCTAssertTrue(waitToMatch(projectRow, "label == 'Repo or package: Pebble'"), projectRow.label)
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
        XCTAssertTrue(waitForLabelMatching(auto) { $0.hasPrefix("Auto · New worktree") }, auto.label)
        XCTAssertTrue(auto.isSelected, "Auto is not ticked")
        XCTAssertTrue(element(app, "where.folder").waitForExistence(timeout: 10), "no folders on the Mac")
        element(app, "where.done").tap()
        XCTAssertTrue(element(app, "where.sheet").waitForNonExistence(timeout: 10))
        assertSameFrame(start, composerFrame(app), "after the Where sheet")

        // Quick chat: the block in the Where block's place, two things to try instead of the
        // places, the same composer. The send key's words are its spoken name only.
        element(app, "newTask.tile.chat").tap()
        XCTAssertTrue(element(app, "newTask.quickBlock").waitForExistence(timeout: 10), "no Quick chat block")
        XCTAssertTrue(whereRow.waitForNonExistence(timeout: 10), "the Where block stayed in Quick chat")
        XCTAssertTrue(button(app, label: "Find a task").waitForExistence(timeout: 10), "no Try chips")
        XCTAssertFalse(element(app, "newTask.places").exists, "the places stayed in Quick chat")
        XCTAssertTrue(waitToMatch(element(app, "chat.send"), "label == 'Ask Walnut'"))
        assertSameFrame(start, composerFrame(app), "after Quick chat")

        element(app, "newTask.tile.task").tap()
        XCTAssertTrue(whereRow.waitForExistence(timeout: 10), "the group did not come back")
        XCTAssertTrue(waitToMatch(element(app, "chat.send"), "label == 'Start task'"))
        assertSameFrame(start, composerFrame(app), "back in Start task")
    }

    /// A place row restores the folder the project ran in last; Back to Auto; a host that
    /// cannot make the project's workspace says so, Start is off, and Run on fixes it.
    func testAHostThatCannotMakeTheWorkspaceSaysSoAndOffersItsOwnHost() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(whereRow.waitForExistence(timeout: 15), "the sheet did not open")
        let start = composerFrame(app)

        let acme = place(app, "Acme Website")
        XCTAssertTrue(acme.waitForExistence(timeout: 10), "no Acme Website row")
        XCTAssertTrue(waitForLabelMatching(acme) { $0.hasPrefix("Acme Website. Build box, ~/infra.") }, acme.label)
        acme.tap()
        let line = element(app, "newTask.line")
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Build box, infra'"), whereRow.label)
        XCTAssertTrue(waitToMatch(line, "label BEGINSWITH 'Last used: infra'"), line.label)
        assertSameFrame(start, composerFrame(app), "after a place row")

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

    /// Five places used before: Recent and Most used show their own five, one kept choice the
    /// Where sheet follows too (Browse folders opens it); a pick puts the draft there and reads
    /// picked; the composer never moves.
    func testThePlacesSwitchBetweenRecentAndMostUsedAndBrowseFolders() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Mac, Auto · New worktree'"), whereRow.label)
        let start = composerFrame(app)

        // Recent: the newest first, Pebble picked (the draft is where its pick puts it).
        let order = element(app, "newTask.placeOrder")
        XCTAssertTrue(order.waitForExistence(timeout: 10), "no Recent / Most used switch")
        XCTAssertTrue(order.buttons["Recent"].isSelected, "the list does not open on Recent")
        XCTAssertTrue(waitToMatch(places(app).element(boundBy: 0), "label BEGINSWITH 'Pebble. Mac, Auto · New worktree.'"))
        XCTAssertEqual(places(app).count, 5, "not five places")
        XCTAssertTrue(place(app, "Pebble").isSelected, "the place in use is not picked")
        XCTAssertTrue(place(app, "Acme Website").exists, "Acme Website is not among the recent")
        XCTAssertFalse(place(app, "scripts").exists, "the oldest place shows in Recent")

        // Most used: the most starts first, with the starts said.
        order.buttons["Most used"].tap()
        XCTAssertTrue(waitToMatch(places(app).element(boundBy: 0), "label BEGINSWITH 'notes. Mac, ~/notes. 60 starts'"))
        XCTAssertEqual(places(app).count, 5)
        XCTAssertTrue(place(app, "scripts").exists, "scripts (30 starts) is not among the most used")
        XCTAssertFalse(place(app, "Acme Website").exists, "the least used place shows in Most used")
        assertSameFrame(start, composerFrame(app), "after Most used")

        // Browse folders: the Where sheet, in the same order; switching it there is the same choice.
        element(app, "newTask.browseFolders").tap()
        XCTAssertTrue(element(app, "where.sheet").waitForExistence(timeout: 10), "Browse folders opened no Where sheet")
        let sheetOrder = element(app, "where.placeOrder")
        XCTAssertTrue(sheetOrder.waitForExistence(timeout: 10), "the Where sheet's folders have no switch")
        XCTAssertTrue(sheetOrder.buttons["Most used"].isSelected, "the Where sheet does not follow the list's choice")
        sheetOrder.buttons["Recent"].tap()
        element(app, "where.done").tap()
        XCTAssertTrue(element(app, "where.sheet").waitForNonExistence(timeout: 10))
        XCTAssertTrue(waitToMatch(order.buttons["Recent"], "isSelected == true"), "the list did not follow the Where sheet")
        XCTAssertTrue(waitToMatch(places(app).element(boundBy: 0), "label BEGINSWITH 'Pebble.'"))

        // A pick: the folder is used as it is, its row reads picked, the composer holds still.
        order.buttons["Most used"].tap()
        let notes = place(app, "notes")
        XCTAssertTrue(notes.waitForExistence(timeout: 10), "no notes row")
        notes.tap()
        XCTAssertTrue(waitToMatch(whereRow, "label == 'Where: Mac, notes'"), whereRow.label)
        XCTAssertTrue(waitToMatch(place(app, "notes"), "isSelected == true"), "the picked place does not read picked")
        XCTAssertFalse(place(app, "Pebble").isSelected, "two places read picked")
        assertSameFrame(start, composerFrame(app), "after a place pick")
    }

    /// The largest text size: the composer keeps only its box and pills, and the places, their
    /// Recent / Most used switch and the Where block scroll on the page above it, each reachable and
    /// none under the composer (UI audit, 2026-12-02: the stacked Where block on the composer filled
    /// the screen and covered the switch).
    func testAtTheLargestTypeThePlacesAndWhereScrollAboveTheComposer() throws {
        let app = launch(experiment: true, ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        openNewTask(app)
        let composer = composerFrame(app)
        XCTAssertTrue(element(app, "newTask.tiles").waitForExistence(timeout: 15), "no mode tiles")
        // The page scrolls between the navigation bar and the composer, which stays put.
        let band = listBand(app).lowerBound...(composer.minY - 1)
        /// Scrolls the page until `target` lies whole above the composer (the closed-loop helper).
        func reach(_ target: XCUIElement, _ name: String) {
            XCTAssertTrue(target.waitForExistence(timeout: 15), "no \(name)")
            XCTAssertTrue(scrollList(app, target, band: { band }) { distanceIntoBand($0, band, margin: 4) },
                          "\(name) never came clear of the composer")
            XCTAssertTrue(target.isHittable, "\(name) is not hittable")
        }
        let order = element(app, "newTask.placeOrder")
        reach(order, "the Recent / Most used switch")
        order.buttons["Most used"].tap()
        XCTAssertTrue(waitToMatch(order.buttons["Most used"], "isSelected == true"), "Most used did not take the tap")
        let whereRow = element(app, "newTask.where")
        reach(whereRow, "the Where field")
        reach(element(app, "newTask.project"), "the Repo or package field")
        assertSameFrame(composer, composerFrame(app), "after scrolling the page")
        // Browse folders reads whole: beside the switch it was a narrow column that broke its
        // words mid-word ("Brows / e / folders"), taller than wide (largest-type run, 2026-12-04).
        let browse = element(app, "newTask.browseFolders")
        reach(browse, "Browse folders")
        XCTAssertGreaterThan(browse.frame.width, browse.frame.height,
                             "Browse folders is squeezed into a column: \(browse.frame)")
        browse.tap()
        XCTAssertTrue(element(app, "where.search").waitForExistence(timeout: 10), "Browse folders did not open the Where sheet")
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

    /// Tasks like the one being typed: from three characters of the first line, the open task whose
    /// title holds them, then the finished ones only the search finds (the demo's four crash fixes
    /// of weeks ago, three of them inline); the × hides the list until the line changes; a tap opens
    /// the task's session and the sheet goes. The composer never moves.
    func testTasksLikeTheOneTypedShowAndATapOpensIt() throws {
        let app = launch(experiment: true)
        openNewTask(app)
        let whereRow = element(app, "newTask.where")
        XCTAssertTrue(whereRow.waitForExistence(timeout: 15), "the sheet did not open")
        let composer = element(app, "chat.composer")
        composer.tap()
        composer.typeText("cr")
        XCTAssertTrue(waitForValue(composer, "cr"))
        let list = element(app, "newTask.matches")
        XCTAssertFalse(list.exists, "two characters searched")
        let start = composerFrame(app)

        composer.typeText("ash")
        XCTAssertTrue(waitForValue(composer, "crash"))
        let open = element(app, "newTask.match.t-crash")
        XCTAssertTrue(open.waitForExistence(timeout: 15), "the open crash task is not listed")
        XCTAssertTrue(waitForLabelMatching(open) { $0.hasPrefix("Fix the shared album crash") }, open.label)
        // The search answers: the finished fixes the phone's list does not carry join under it.
        let found = element(app, "newTask.match.t-upload-crash")
        XCTAssertTrue(found.waitForExistence(timeout: 20), "the search's finished crash fix never came")
        XCTAssertTrue(waitForLabelMatching(found) { $0.hasSuffix("Done") }, found.label)
        XCTAssertTrue(open.frame.minY < found.frame.minY, "the literal hit moved under the search's")
        XCTAssertFalse(element(app, "newTask.match.t-widget-crash").exists, "a fourth finished fix shows inline")
        XCTAssertTrue(list.frame.maxY <= start.minY + 1, "the list is not over the composer (\(list.frame), \(start))")
        // In the places' slot: no mode tile under it (with the keyboard up the page is too short
        // for both, and the tiles step out of sight whole), and the first row whole inside it.
        for id in ["newTask.tile.task", "newTask.tile.chat"] {
            let tile = element(app, id)
            if tile.exists { XCTAssertFalse(tile.frame.intersects(list.frame), "the list covers \(id)") }
        }
        XCTAssertTrue(list.frame.contains(open.frame), "the first row is cut (\(open.frame) in \(list.frame))")
        assertSameFrame(start, composerFrame(app), "with the list up")

        // The × hides it until the first line changes.
        element(app, "newTask.matches.close").tap()
        XCTAssertTrue(waitOffScreen(list, timeout: 10), "the × did not hide the list")
        composer.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(waitForValue(composer, "cras"))
        XCTAssertTrue(open.waitForExistence(timeout: 15), "the list did not come back for a changed line")
        // Back to the hidden line: hidden no more, the × held only until the line changed.
        composer.typeText("h")
        XCTAssertTrue(waitForValue(composer, "crash"))
        // The list is up already for "cras": give a wrongly kept × the moment it needs to hide it.
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(open.exists, "the list hid again for a line he had changed since")

        // With the keyboard still up the card holds what fits whole and says how many more wait
        // below; its "N more" brings the next one into sight, and that one opens: the finished
        // fix has no session, so its task's page takes the sheet's place.
        let more = element(app, "newTask.matches.more")
        XCTAssertTrue(more.waitForExistence(timeout: 15), "nothing says more matches wait below the card")
        XCTAssertTrue(waitForLabelMatching(more) { $0.contains("more") }, more.label)
        XCTAssertTrue(found.waitForExistence(timeout: 20), "the search's finished crash fix is gone")
        more.tap()
        XCTAssertTrue(waitToMatch(found, "hittable == true"), "the second match never came into reach")
        waitStill(found)
        XCTAssertTrue(list.frame.contains(found.frame), "the second match is cut (\(found.frame) in \(list.frame))")
        found.tap()
        XCTAssertTrue(waitOffScreen(whereRow, timeout: 30), "the sheet stayed up after opening a task")
        let title = app.buttons["task.title"]
        XCTAssertTrue(waitToMatch(title, "label CONTAINS[c] 'weak signal'", timeout: 30), "the second match's task did not open")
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
        composer.typeWhole("Tidy the photo grid code")
        let send = element(app, "chat.send")
        XCTAssertTrue(waitToMatch(send, "isEnabled == true"), "Start task is off")
        send.tap()
        XCTAssertTrue(whereRow.waitForNonExistence(timeout: 60), "the sheet stayed up after Start task")
        let title = app.buttons["session.title"]
        XCTAssertTrue(waitToMatch(title, "label CONTAINS[c] 'photo grid'", timeout: 30), "the new session is not on the page")
    }
}
