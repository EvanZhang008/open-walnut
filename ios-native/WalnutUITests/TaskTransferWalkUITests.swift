import XCTest

/// A walk through Transfer the way an impatient owner would, against a made-up server in this process.
/// It judges nothing itself: pictures and a log of what was read are its result.
///
/// OPT-IN, for someone who looks at the pictures: a continuous run skips it. By hand:
/// `scripts/ios-fleet-test.sh --github --video ui -- -only-testing:WalnutUITests/TaskTransferWalkUITests`.
final class TaskTransferWalkUITests: XCTestCase {
    private var world: TaskTransferWalkWorld!
    private var fixture: ChatPlaceFixtureServer!
    private var app: XCUIApplication!
    private var n = 0
    private var arguments: [String] = []
    private static let dark = ["-walnut.debug.dark", "YES"]

    override func setUpWithError() throws {
        continueAfterFailure = true
        try XCTSkipUnless(ProcessInfo.processInfo.environment["WALNUT_UITEST_MAY_ERASE_APP_DATA"] == "1", "A walk for its pictures, run by hand")
        executionTimeAllowance = 900
        n = 0
        world = TaskTransferWalkWorld()
        fixture = try ChatPlaceFixtureServer()
        fixture.extraRoutes = { [world] m, t, b in world!.answer(m, t, b) }
        fixture.answerDelay = { [world] m, p in world!.delay(m, p) }
        try fixture.start()
        XCUIDevice.shared.appearance = .light
    }

    override func tearDown() {
        guard let world else { return super.tearDown() } // skipped
        XCUIDevice.shared.appearance = .light
        let log = XCTAttachment(string: world.lines.joined(separator: "\n"))
        log.name = "\(tag)-log"; log.lifetime = .keepAlways; add(log)
        print("[walk] ==== \(name)\n" + world.lines.map { "[walk] " + $0 }.joined(separator: "\n"))
        app?.terminate()
        fixture.stop()
        super.tearDown()
    }

    private var tag: String { String(name.split(separator: " ").last?.dropLast().dropFirst(4).prefix(3) ?? "x") }
    private func say(_ s: String) { world.note("-- " + s) }
    private func shot(_ what: String) {
        n += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = "\(tag)-\(String(format: "%02d", n))-\(what)"; a.lifetime = .keepAlways; add(a)
        say("shot \(a.name!)")
    }
    private func el(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    private func rest(_ s: TimeInterval) { _ = pollUntil(timeout: s) { false } }

    private func launch(_ extra: [String] = []) {
        arguments = ["-walnut.serverUrl", fixture.url, "-walnut.deviceToken", "transfer-walk"] + extra
        app = UITestLaunch.launch(arguments)
        app.pairIfAsked("transfer-walk", deviceName: "lane-b")
        _ = app.tabBars.firstMatch.waitForExistence(timeout: 60)
    }
    private func openBoard() {
        for _ in 0..<4 where !app.tabBars.firstMatch.isHittable {
            if app.navigationBars.buttons.firstMatch.isHittable { app.navigationBars.buttons.firstMatch.tap() }
            rest(1)
        }
        if app.tab(.tasks).exists { app.tab(.tasks).tap() }
        // A new session's chat is a page over the old one: Back leads to the chat with the board's key.
        for _ in 0..<6 where !app.buttons["tasks.menu"].exists && !el("tasks.drawer.scrim").exists && app.navigationBars.buttons.firstMatch.isHittable {
            app.navigationBars.buttons.firstMatch.tap(); rest(1)
        }
        if !el("tasks.drawer.scrim").waitForExistence(timeout: 3), app.buttons["tasks.menu"].exists { app.buttons["tasks.menu"].tap() }
        _ = el("tasks.drawer.scrim").waitForExistence(timeout: 10)
    }
    private func openTask(_ id: String) {
        openBoard()
        let row = el("board.row.\(id)")
        _ = row.waitForExistence(timeout: 45); _ = waitToMatch(row, "isHittable == true", timeout: 10)
        row.tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 30), "no chat for \(id)")
        _ = el("chat.composer").waitForExistence(timeout: 20)
    }
    private func openSheet() {
        app.buttons["session.menu"].firstMatch.tap()
        let row = app.buttons["session.transfer"]
        _ = row.waitForExistence(timeout: 10)
        row.tap()
        _ = app.navigationBars["Transfer"].waitForExistence(timeout: 10)
    }
    private func pick(_ id: String) {
        let b = app.buttons[id]
        _ = b.waitForExistence(timeout: 15)
        _ = revealInList(app, b)
        b.tap()
    }
    private var box: XCUIElement { app.descendants(matching: .any).matching(identifier: "chat.composer").allElementsBoundByIndex.last { $0.isHittable } ?? el("chat.composer") }
    private var words: String { (try? box.snapshot())?.value as? String ?? "(no box)" }
    private var strip: String { (try? el("transfer.progress").snapshot())?.label ?? "(no strip)" }
    private func write(_ text: String) { box.tap(); _ = app.keyboards.firstMatch.waitForExistence(timeout: 8); box.typeWhole(text) }
    private func hideKeyboard() {
        guard app.keyboards.firstMatch.exists else { return }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        if app.keyboards.firstMatch.waitForNonExistence(timeout: 3) { return }
        app.swipeDown()
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 3)
    }
    private func alertText() -> String {
        let a = app.alerts.firstMatch
        return a.exists ? a.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " | ") : "(no alert)"
    }
    /// The bar's middle, buttons and header text: what the person sees they are in.
    private func whereAmI() -> String { "buttons: " + app.navigationBars.buttons.allElementsBoundByIndex.map(\.label).joined(separator: ", ") }
    private func waitLanded(_ s: TimeInterval) { _ = pollUntil(timeout: s) { !self.el("transfer.progress").exists || self.app.buttons["transfer.open"].exists }; rest(2) }

    // 1. Words in the box, keyboard down, both engine and host, the summary, the 8 s answer the real server gives.
    @MainActor func test01DraftKeyboardDown() {
        world.plan = .init(summaryFor: 14, movingFor: 5, answerAfter: 8)
        launch(); openTask(TaskTransferWalkWorld.one); shot("chat")
        write("Please also ask about the kayak and the spare oars"); shot("typed")
        openSheet(); rest(1); say("box before: \(words)"); shot("sheet")
        pick("transfer.engine.codex"); pick("transfer.host.buildbox"); shot("picked")
        let t = Date(); app.buttons["transfer.submit"].tap(); rest(2); shot("sending")
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20)
        say(String(format: "sheet closed %.1f s after the tap", Date().timeIntervalSince(t)))
        rest(1); say("strip: \(strip); box: \(words); keyboard \(app.keyboards.firstMatch.exists)"); shot("moving")
        hideKeyboard(); shot("keyboard-down"); say("strip: \(strip); box: \(words)")
        waitLanded(60); say("landed; box now: \(words); \(whereAmI())"); shot("landed")
        rest(3); shot("landed-2")
        // The earlier chat and back, and to the board and in again.
        if app.buttons["transfer.earlier"].exists { app.buttons["transfer.earlier"].tap() }; rest(3); say("earlier chat: box \(words)"); shot("earlier-chat")
        app.navigationBars.buttons.firstMatch.tap(); rest(2); let kept = words; say("after Back: box \(words)"); shot("after-back")
        openTask(TaskTransferWalkWorld.one); rest(2); say("opened from the board: box \(words)"); shot("from-board")
        XCTAssertEqual(words, kept, "the board's row opened another chat than the one on screen before")
        write("Second words"); rest(1); app.buttons["chat.send"].firstMatch.tap(); rest(3); shot("sent-second")
    }

    // 2. The keyboard is up as it lands.
    @MainActor func test02DraftKeyboardUp() {
        world.plan = .init(summaryFor: 6, movingFor: 12)
        launch(); openTask(TaskTransferWalkWorld.one)
        openSheet(); pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap()
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20)
        write("Half a thought about the"); shot("typing-while-moving"); say("strip \(strip)")
        _ = app.buttons["transfer.open"].waitForExistence(timeout: 40); say("strip \(strip); box \(words)"); shot("landed-keyboard-up")
        box.typeWhole(" ferry tickets"); say("box \(words)")
        app.buttons["transfer.open"].tap(); rest(3); say("after Open: box \(words); \(whereAmI())"); shot("after-open")
    }

    // 3. Send and scroll at once, while it moves; the send button pressed after it landed too.
    @MainActor func test03SendWhileMoving() {
        world.plan = .init(summaryFor: 12, movingFor: 10)
        launch(); openTask(TaskTransferWalkWorld.one)
        openSheet(); pick("transfer.engine.opencode"); pick("transfer.mode.carry"); shot("carry"); app.buttons["transfer.submit"].tap()
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20)
        write("Book six places on the ferry"); app.buttons["chat.send"].firstMatch.tap()
        app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); shot("sent-and-scrolled"); say("strip \(strip); box \(words)")
        app.swipeUp(velocity: .fast); app.swipeUp(velocity: .fast); app.swipeUp(velocity: .fast); rest(1); shot("back-at-end")
        hideKeyboard(); waitLanded(60); say("landed: \(whereAmI()); strip \(strip)"); shot("landed")
        say("sent words on the new page: \(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Book six places'")).count + app.textViews.matching(NSPredicate(format: "value CONTAINS 'Book six places'")).count)")
    }

    // 4. The sheet: closed half way, opened twice, button hit twice, rotated.
    @MainActor func test04SheetFidget() {
        world.plan = .init(summaryFor: 10, movingFor: 4, answerAfter: 3)
        launch(); openTask(TaskTransferWalkWorld.one)
        openSheet(); pick("transfer.engine.codex"); shot("picked-then-close")
        app.navigationBars["Transfer"].swipeDown(velocity: .fast)
        if !app.navigationBars["Transfer"].waitForNonExistence(timeout: 4) { app.buttons["Cancel"].firstMatch.tap() }
        openSheet(); rest(1); say("codex still picked: \(app.buttons["transfer.engine.codex"].isSelected)"); shot("reopened")
        app.buttons["Cancel"].firstMatch.tap(); rest(0.3)
        app.buttons["session.menu"].firstMatch.tap(); rest(0.5)
        let row = app.buttons["session.transfer"]; if row.waitForExistence(timeout: 5) { row.doubleTap() }
        rest(2); shot("double-opened")
        XCUIDevice.shared.orientation = .landscapeLeft; rest(2); shot("rotated"); XCUIDevice.shared.orientation = .portrait; rest(2)
        pick("transfer.engine.codex"); app.swipeUp(); shot("scrolled")
        app.buttons["transfer.submit"].doubleTap(); shot("double-tapped")
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20)
        say("transfer POSTs: \(world.count("POST /api/v1/tasks/t-harbour/transfer "))")
        rest(1); shot("strip"); openSheet(); rest(2); say("opened again during the move"); shot("second-sheet-while-moving")
        // It lands under the open sheet: the choices are read again, and the next move starts from where the task is now.
        XCTAssertTrue(pollUntil(timeout: 60) { !self.el("transfer.already").exists }, "the sheet never let go of the move that ended")
        XCTAssertTrue(app.buttons["transfer.engine.codex"].isSelected, "the sheet still shows the harness the task left"); shot("second-sheet-after-landing")
        pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap(); rest(5); shot("second-transfer")
        XCTAssertEqual(world.lastEngine, "codex", "the second move took the task back to its old harness")
        say("strip \(strip); \(alertText())")
        waitLanded(60); shot("end"); say("strip \(strip); \(whereAmI())")
    }

    // 5. The app put away in the middle, then killed in the middle.
    @MainActor func test05BackgroundAndKill() {
        world.plan = .init(summaryFor: 8, movingFor: 5)
        launch(); openTask(TaskTransferWalkWorld.one); write("Do not forget the sun cream")
        openSheet(); pick("transfer.host.buildbox"); app.buttons["transfer.submit"].tap()
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20)
        XCUIDevice.shared.press(.home); rest(18); app.activate(); rest(1); shot("back-1s"); rest(5); shot("back-6s"); say("strip \(strip); box \(words); \(whereAmI())")
        openTask(TaskTransferWalkWorld.two); write("Which desk is the quietest")
        openSheet(); pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap()
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20); rest(1)
        app.terminate(); rest(2)
        app = UITestLaunch.launch(arguments + [UITestLaunch.keepViewsArgument]); rest(4); shot("relaunched"); say("strip \(strip); \(whereAmI())")
        rest(14); shot("relaunched-later"); say("strip \(strip); \(whereAmI())")
        openTask(TaskTransferWalkWorld.two); rest(2); say("box \(words)"); shot("reopened-task")
    }

    // 6. Refused, one after another, on one open sheet; then no answer at all.
    @MainActor func test06Refusals() {
        launch(); openTask(TaskTransferWalkWorld.one); write("Keep these words please"); openSheet()
        pick("transfer.engine.codex"); pick("transfer.host.buildbox")
        let all: [(String, Int, String, String)] = [
            ("not-installed", 409, "engine_unavailable", "Codex is not available on buildbox: codex is not installed. Install it with: npm install -g @openai/codex"),
            ("host-offline", 502, "host_offline", "Walnut is not connected to buildbox right now"),
            ("companion", 501, "not_supported_cloud", "Transfers and host profile changes run on your Mac only"),
            ("server-error", 500, "http_error", "Internal Server Error"),
        ]
        for (what, status, code, why) in all {
            world.plan = .init(refuse: (status, code, why))
            app.buttons["transfer.submit"].tap(); _ = app.alerts.firstMatch.waitForExistence(timeout: 15); rest(1)
            say("\(what): \(alertText())"); shot(what)
            if app.alerts.buttons["OK"].exists { app.alerts.buttons["OK"].tap() }
            rest(1); say("can go on: submit \(app.buttons["transfer.submit"].exists && app.buttons["transfer.submit"].isEnabled)")
        }
        // The Mac is away as the button is pressed: kept on the phone.
        world.plan = .init(refuse: (503, "needs_leader", "Your Mac is not answering right now."))
        app.buttons["transfer.submit"].tap(); _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 15); rest(2)
        say("mac away: strip \(strip); box \(words)"); shot("mac-away-strip")
        if app.buttons["transfer.cancel"].exists { app.buttons["transfer.cancel"].tap(); rest(2) }
        say("after cancel: strip \(strip); box \(words)"); shot("mac-away-cancelled")
        // No answer, yet the server took it: the phone finds the move in the task's own record and follows it to its end.
        world.plan = .init(summaryFor: 45, answerAfter: 75)
        openSheet(); pick("transfer.host.cloud"); let t = Date(); app.buttons["transfer.submit"].tap(); rest(5); shot("no-answer-5s")
        _ = pollUntil(timeout: 80) { self.app.alerts.firstMatch.exists || !self.app.navigationBars["Transfer"].exists }; rest(1)
        say(String(format: "no answer, after %.0f s: %@ strip %@", Date().timeIntervalSince(t), alertText(), strip)); shot("no-answer-end")
        if app.alerts.buttons["OK"].exists { app.alerts.buttons["OK"].tap() }
        rest(8); say("found: strip \(strip)"); shot("no-answer-found")
        waitLanded(60)
        if app.buttons["transfer.open"].exists { say("Open was offered"); app.buttons["transfer.open"].tap() }
        rest(2); say("landed: \(whereAmI()); box \(words); moves asked for \(world.count("POST /api/v1/tasks/\(TaskTransferWalkWorld.one)/transfer"))"); shot("no-answer-landed")
        // The old chat is a tap away, says where the task goes on, and Open leads back there.
        if app.buttons["transfer.earlier"].exists { app.buttons["transfer.earlier"].tap() }; rest(3); say("old chat: \(el("transfer.wentOn").exists ? el("transfer.wentOn").label : "says nothing")"); shot("old-chat")
        if app.buttons["transfer.open"].exists { app.buttons["transfer.open"].tap(); rest(2); say("open: \(whereAmI())"); shot("old-chat-open") }
    }

    // 7. The sheet is closed while the server still thinks, then the server says no.
    @MainActor func test07ClosedBeforeTheNo() {
        world.plan = .init(answerAfter: 6, refuse: (502, "host_offline", "Walnut is not connected to buildbox right now"))
        launch(); openTask(TaskTransferWalkWorld.one)
        openSheet(); pick("transfer.host.buildbox"); app.buttons["transfer.submit"].tap(); rest(1)
        app.buttons["Cancel"].firstMatch.tap(); _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 5); shot("cancelled-while-sending")
        rest(9); say("the no came: \(alertText()); strip \(strip)"); shot("after-the-no")
        // And Cancel during the send of one the server accepts: does it move all the same?
        world.plan = .init(summaryFor: 6, movingFor: 4, answerAfter: 5)
        openSheet(); pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap(); rest(1)
        app.buttons["Cancel"].firstMatch.tap(); rest(2); shot("cancelled-accepted-early"); say("strip \(strip)")
        rest(6); shot("cancelled-accepted-later"); say("cancelled in the sheet, strip \(strip)")
        waitLanded(40); shot("cancelled-end"); say("end: \(whereAmI()); DELETEs \(world.count("DELETE"))")
    }

    // 8. Fails after it began; cancelled while it writes; cancelled too late; waits for the turn.
    @MainActor func test08FailCancel() {
        launch(); openTask(TaskTransferWalkWorld.two); write("A note on the oak top")
        world.plan = .init(summaryFor: 5, movingFor: 3, end: .fails("host_offline", "Build box went offline. The task stays where it is."))
        openSheet(); pick("transfer.host.buildbox"); app.buttons["transfer.submit"].tap()
        _ = app.alerts.firstMatch.waitForExistence(timeout: 40); rest(1); say("failed: \(alertText())"); shot("failed")
        app.alerts.buttons["Try Again"].tap(); rest(2)
        XCTAssertTrue(app.buttons["transfer.host.buildbox"].isSelected, "the next try forgot what was picked"); shot("try-again")
        app.buttons["Cancel"].firstMatch.tap(); rest(1); say("box \(words)"); shot("failed-after-cancel")
        world.plan = .init(pendingFor: 8, summaryFor: 20, movingFor: 12)
        openSheet(); pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap(); rest(5); shot("waits-for-turn"); say("strip \(strip)")
        rest(7); say("strip \(strip)"); shot("writing-summary")
        app.buttons["transfer.cancel"].tap(); rest(2); say("cancelled: strip \(strip); box \(words)"); shot("cancelled")
        world.plan = .init(summaryFor: 10, movingFor: 20)
        openSheet(); pick("transfer.host.cloud"); app.buttons["transfer.submit"].tap()
        _ = pollUntil(timeout: 30) { self.strip.hasPrefix("Writing") }
        // Pressed just as the summary ends: the phone reads every 3 s, so its Cancel can be out of date.
        _ = pollUntil(timeout: 12) { Date().timeIntervalSince1970 > 0 && self.strip.hasPrefix("Moving") }
        say("strip \(strip); cancel there: \(app.buttons["transfer.cancel"].exists)"); shot("too-late-to-cancel")
        // Leave the page: does anything say it goes on?
        openBoard(); rest(2); shot("board-while-moving")
        let row = el("board.row.\(TaskTransferWalkWorld.one)"); if row.exists { row.tap() }
        rest(18); shot("on-another-task-when-landed"); say("other task: strip \(strip); \(alertText())")
        openTask(TaskTransferWalkWorld.two); rest(3); shot("back-on-the-moved-task"); say("box \(words); strip \(strip)")
    }

    // 9. The largest text, dark.
    @MainActor func test09LargestDark() {
        world.many = true
        world.plan = .init(summaryFor: 12, movingFor: 8)
        launch(Self.dark + ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        openTask(TaskTransferWalkWorld.one); shot("chat"); app.buttons["session.menu"].firstMatch.tap(); rest(1); shot("menu")
        _ = revealInList(app, app.buttons["session.transfer"])
        app.buttons["session.transfer"].tap(); rest(2); shot("sheet")
        app.swipeUp(); rest(0.5); shot("sheet-scroll-1"); app.swipeUp(); rest(0.5); shot("sheet-scroll-2"); app.swipeUp(); rest(0.5); shot("sheet-scroll-3")
        _ = revealInList(app, app.buttons["transfer.engine.codex"], up: true)
        if app.navigationBars["Transfer"].exists { app.buttons["transfer.engine.codex"].tap(); shot("picked"); app.buttons["transfer.submit"].tap() }
        _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20); rest(4); say("strip \(strip)"); shot("strip")
        write("Large words"); shot("strip-keyboard"); hideKeyboard(); waitLanded(40); shot("landed")
        // The keyboard still up keeps the old chat on screen, and the menu would go with it as the new one comes.
        if app.buttons["transfer.open"].exists { app.buttons["transfer.open"].tap(); rest(3) }
        world.plan = .init(refuse: (409, "engine_unavailable", "Codex is not available on buildbox: codex is not installed. Install it with: npm install -g @openai/codex"))
        openSheetLarge(); pick("transfer.engine.claude"); app.buttons["transfer.submit"].tap(); _ = app.alerts.firstMatch.waitForExistence(timeout: 10); shot("refused")
    }
    private func openSheetLarge() {
        app.buttons["session.menu"].firstMatch.tap(); rest(1)
        _ = revealInList(app, app.buttons["session.transfer"])
        app.buttons["session.transfer"].tap(); rest(2)
    }

    // 10. The choices do not come.
    @MainActor func test10NoChoices() {
        launch(); openTask(TaskTransferWalkWorld.one)
        world.options = (500, ["error": "Internal Server Error"]); openSheet(); rest(2); shot("options-500"); say("words: \(el("transfer.loadError").label)")
        world.options = nil; if app.buttons["Retry"].exists { app.buttons["Retry"].tap() }; rest(2); shot("retried"); app.buttons["Cancel"].firstMatch.tap(); rest(1)
        world.options = (503, ["error": "Your Mac is not answering right now.", "code": "needs_leader"])
        openSheet(); rest(2); shot("mac-away-sheet"); pick("transfer.host.buildbox"); rest(1); shot("mac-away-picked"); app.swipeUp(); shot("mac-away-scrolled"); app.buttons["Cancel"].firstMatch.tap(); rest(1)
        world.options = nil; world.optionsDelay = 45; let t = Date()
        openSheet(); rest(3); shot("loading"); _ = pollUntil(timeout: 80) { self.el("transfer.loadError").exists || self.app.buttons["transfer.host.cloud"].exists }
        say(String(format: "options without an answer: after %.0f s: %@", Date().timeIntervalSince(t), el("transfer.loadError").exists ? el("transfer.loadError").label : "came")); shot("loading-end")
        app.buttons["Cancel"].firstMatch.tap(); rest(1); world.optionsDelay = 0
        fixture.setReachable(false); openSheet(); rest(8); shot("offline-sheet"); say("offline: \(el("transfer.loadError").exists ? el("transfer.loadError").label : "none") \(app.buttons["Retry"].exists)")
        fixture.setReachable(true)
    }

    // 11. How it looks with a real number of harnesses and hosts, light and dark.
    @MainActor func test11Density() {
        world.many = true
        launch(); openTask(TaskTransferWalkWorld.one); app.buttons["session.menu"].firstMatch.tap(); rest(1); shot("menu")
        app.buttons["session.transfer"].tap(); rest(2); shot("medium")
        pick("transfer.host.studio"); rest(1); shot("host-picked"); app.swipeUp(); rest(1); shot("bottom")
        app.swipeDown(); app.swipeDown(); rest(1); shot("top-again")
        // Dark by the app's own argument: the device's switch leaves it light on a GitHub runner.
        app.terminate(); launch(Self.dark); openTask(TaskTransferWalkWorld.one); shot("dark-chat"); openSheet(); rest(1); shot("dark"); app.swipeUp(); rest(1); shot("dark-bottom")
        pick("transfer.mode.brief"); shot("summary-only"); say("only the summary picked, submit \(app.buttons["transfer.submit"].isEnabled)")
    }

    // 12. Again and again: five moves on one task, each with a word typed first.
    @MainActor func test12FiveTimes() {
        world.plan = .init(summaryFor: 2, movingFor: 2)
        launch(); openTask(TaskTransferWalkWorld.two)
        for (i, id) in ["transfer.host.buildbox", "transfer.engine.codex", "transfer.host.cloud", "transfer.engine.claude", "transfer.host.__local__"].enumerated() {
            write("Draft number \(i + 1)"); openSheet(); pick(id); app.buttons["transfer.submit"].tap()
            _ = app.navigationBars["Transfer"].waitForNonExistence(timeout: 20); hideKeyboard(); waitLanded(40)
            if app.buttons["transfer.open"].exists { say("Open was offered"); app.buttons["transfer.open"].tap(); rest(2) }
            say("move \(i + 1): box \(words); \(whereAmI())"); shot("move-\(i + 1)")
            // What was typed goes on after the words the box already held.
            if i > 0, let now = words.range(of: "Draft number \(i + 1)"), let before = words.range(of: "Draft number \(i)") {
                XCTAssertLessThan(before.lowerBound, now.lowerBound, "the new words went in front of the kept ones")
            }
        }
        // Every chat leads to the one before it, and Back to where the task is.
        for i in 1...3 where app.buttons["transfer.earlier"].exists { app.buttons["transfer.earlier"].tap(); rest(3); say("earlier \(i): box \(words); \(whereAmI())"); if i == 1 { shot("earlier") } }
    }
}
