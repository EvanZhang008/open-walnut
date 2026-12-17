import XCTest

/// Threads off as a whole (the experiment `threads`, 2026-12-16: off unless chosen, the user: "the
/// thread thing should be disable for public customer"): the CEO's chat and page draw no Threads,
/// and where they were a row says they are off and his are kept, until he hides it. A server that
/// does not name the switch (an older one) keeps them: `OrgLargeTypeUITests` runs on that fixture.
///
/// Paired to `ChatPlaceFixtureServer`, a loopback server this runner hosts, whose Main is an org
/// node, so it runs with no Walnut and nobody's data. Nothing here sends a message.
final class OrgThreadsOffUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    /// The thread reads the page made: Threads off, it makes none.
    private let reads = Counter()

    final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func add() { lock.lock(); n += 1; lock.unlock() }
        var count: Int { lock.lock(); defer { lock.unlock() }; return n }
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
        let server = try ChatPlaceFixtureServer()
        let reads = self.reads
        server.extraRoutes = { method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": ["threads": false, "threads_modes": false]]])
            case ("GET", "/api/v1/threads-kept"):
                return (200, ["on": false, "kept": 3])
            case ("GET", _) where path.hasSuffix("/threads"):
                reads.add()
                return (200, ["threads": [], "shown_count": 0, "closed_count": 0, "off": true])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func launchPaired() throws -> XCUIApplication {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testTheCEOsChatAndPageDrawNoThreadsAndSayWhereTheyWent() throws {
        let app = try launchPaired()
        app.openMainOrgChat()
        let tasks = element(app, "org.bar.tasks")
        XCTAssertTrue(tasks.waitForExistence(timeout: 20), "no org bar over the CEO's chat")
        // The bar has no Threads button.
        XCTAssertFalse(element(app, "org.bar.threads").exists, "the bar still shows Threads")
        attach(app, "threads-off-ceo-chat")

        // The page opens on Tasks, with no Threads view to pick, and the row says they are off.
        tasks.tap()
        let picker = element(app, "org.node.tabs")
        XCTAssertTrue(picker.waitForExistence(timeout: 15), "the node page did not open")
        let note = element(app, "org.threadsOff.note")
        XCTAssertTrue(note.waitForExistence(timeout: 10), "no row saying Threads are off")
        XCTAssertTrue(app.staticTexts["Threads are off"].exists)
        XCTAssertFalse(element(app, "org.threads").exists, "the page drew a Threads view")
        attach(app, "threads-off-ceo-page")
        picker.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == 'Brief'")).firstMatch.waitForExistence(timeout: 5), "the picker's menu did not open")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Threads'")).firstMatch.exists, "the picker offers Threads")
        attach(app, "threads-off-picker")
        app.buttons.matching(NSPredicate(format: "label == 'Tasks'")).firstMatch.tap()

        // Hide: the row goes.
        let hide = element(app, "org.threadsOff.hide")
        XCTAssertTrue(hide.waitForExistence(timeout: 5), "no Hide on the row")
        hide.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: note)
        wait(for: [gone], timeout: 5)
        attach(app, "threads-off-hidden")
        print("[evidence] thread reads while Threads are off: \(reads.count)")
    }
}
