import XCTest

/// Voice mode on a session page while the person looks elsewhere: a panel over the page, another
/// session, another tab, another app, the lock screen. Against the in-app demo server; the
/// microphone is a recorded sentence (`talkReplayFile`), so nothing is played or heard.
final class VoiceModeAwayUITests: VoiceModeUITestBase {
    private var app: XCUIApplication!

    /// A panel hides the voice bar: its foot says voice mode is on, and nothing about listening changes.
    @MainActor
    func testUnderAPanelItListensAndSends() throws {
        try openTheSession(handsFree: true)
        listen()
        app.buttons["session.menu"].tap()
        let controls = app.buttons["session.controls"]
        XCTAssertTrue(controls.waitForExistence(timeout: 10), "no Session Controls in the menu")
        controls.tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10), "the panel did not open")
        sleep(1)
        assertStrip("panel-1-just-opened")
        sleep(14)
        assertStrip("panel-2-after-the-pause")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "the panel did not close")
        XCTAssertTrue(turnOff.waitForNonExistence(timeout: 5), "the strip outlived its panel")
        XCTAssertTrue(said.waitForExistence(timeout: 2), "what he said under the panel was not sent")
        attach(app, "panel-3-closed")
    }

    /// One tap in a panel turns it off: the strip says so in its place, nothing in the panel moves, and
    /// what he was saying waits in the session's box.
    @MainActor
    func testAPanelTurnsItOffInOneTap() throws { try turnItOffInAPanel("off") }

    @MainActor
    func testAPanelTurnsItOffInOneTapInLargeType() throws {
        try turnItOffInAPanel("off-large", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM"])
    }

    @MainActor
    private func turnItOffInAPanel(_ name: String, _ arguments: [String] = []) throws {
        try openTheSession(handsFree: true, arguments)
        listen()
        openPanel("session.controls")
        XCTAssertTrue(turnOff.waitForExistence(timeout: 10), "nothing says voice mode is on")
        let strip = element(app, "voicePanel.strip")
        let before = strip.frame
        // On a slow machine his pause has sent the sentence by now.
        let talking = stripStatus.label == "Listening"
        turnOff.tap()
        XCTAssertNotNil(waitForLabel(stripStatus, containing: ["Voice is off"], timeout: 5), "it does not say it is off")
        XCTAssertEqual(strip.frame.minY, before.minY, accuracy: 1, "the panel jumped")
        XCTAssertFalse(turnOff.exists, "it offers to turn off what is off")
        attach(app, "\(name)-1-turned-off")
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(strip.waitForNonExistence(timeout: 10), "the strip outlived its panel")
        if talking {
            assertOffAndKept("\(name)-2-back")
        } else {
            attach(app, "\(name)-2-back")
            XCTAssertFalse(status.exists, "voice mode is on again by itself")
            XCTAssertTrue(said.waitForExistence(timeout: 5), "what he said is neither sent nor kept")
        }
        // The next panel says nothing of a voice mode that is off.
        openPanel("session.controls")
        sleep(1)
        XCTAssertFalse(strip.exists, "voice mode is off")
    }

    /// Every panel of the session page, the drawer, a panel over a panel and one with the keyboard up.
    @MainActor
    func testEveryPanelSaysItIsOn() throws {
        try openTheSession(handsFree: true)
        try walkThePanels("light")
    }

    /// In one walk: the colours do not depend on the size, nor the places on the colours.
    @MainActor
    func testEveryPanelSaysItIsOnInTheDarkInLargeType() throws {
        try openTheSession(handsFree: true, ["-walnut.debug.dark", "YES", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        try walkThePanels("dark-large")
    }

    @MainActor
    private func walkThePanels(_ look: String) throws {
        for panel in ["controls", "queue", "plan"] {
            openPanel("session.\(panel)")
            assertStrip("\(look)-\(panel)")
            closePanel()
        }
        openPanel("session.changes")
        assertStrip("\(look)-changes")
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "changes.file.")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 15), "no changed file")
        file.tap()
        XCTAssertTrue(element(app, "diff.line.n1").waitForExistence(timeout: 20), "the changed file did not open")
        assertStrip("\(look)-changes-one-file")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(file.waitForExistence(timeout: 10), "no way back to the changed files")
        closePanel()
        openPanel("session.files")
        assertStrip("\(look)-files")
        closePanel()
        openPanel("session.taskDetails")
        assertStrip("\(look)-task")
        let project = element(app, "task.prop.project")
        let strip = element(app, "voicePanel.strip")
        let band = { [app = app!] in app.navigationBars.allElementsBoundByIndex.last!.frame.maxY...(strip.frame.minY - 8) }
        let last = element(app, "task.delete")
        // A finger's quick swipe scrolls from anywhere, a row that is a menu too.
        let top = element(app, "task.statusToggle")
        let from = top.frame.minY
        element(app, "task.detail.scroll").swipeUp()
        waitStill(top, timeout: 5)
        XCTAssertTrue(!top.exists || top.frame.minY < from - 40, "a quick swipe on the rows does not scroll the task page")
        // Slow drags in the margin, where a touch reaches for the row beside it: they open nothing (2026-12-28).
        XCTAssertTrue(scrollList(app, last, band: band, x: 8) { distanceIntoBand($0, band()) }, "the panel's last row does not come up over the strip")
        attach(app, "\(look)-task-last-row")
        XCTAssertTrue(scrollList(app, project, up: true, band: band, x: 8) { distanceIntoBand($0, band()) }, "no way back up to the project")
        project.tap()
        let search = element(app, "task.project.search")
        XCTAssertTrue(search.waitForExistence(timeout: 10), "no project picker")
        assertStrip("\(look)-task-second-panel")
        search.tap()
        XCTAssertTrue(keyboardComes(app), "no keyboard")
        sleep(1)
        assertStrip("\(look)-task-second-panel-keyboard")
        XCTAssertLessThanOrEqual(turnOffInFront.frame.maxY, keyboardTop(app) ?? 0, "the keyboard covers it")
        let lastProject = element(app, "task.project.picker").staticTexts["Travel"].firstMatch
        let listed = { [self] in search.frame.maxY...(turnOffInFront.frame.minY - 14) }
        XCTAssertTrue(scrollList(app, lastProject, band: listed) { distanceIntoBand($0, listed()) }, "the last project does not come up over the strip")
        attach(app, "\(look)-task-second-panel-last-row")
        app.navigationBars.buttons["Cancel"].firstMatch.tap()
        sleep(1)
        closePanel()
        openDrawer()
        assertStrip("\(look)-drawer")
        element(app, "tasks.drawer.scrim").tap()
        XCTAssertTrue(status.waitForExistence(timeout: 10), "voice mode ended on the way")
        attach(app, "\(look)-back-on-the-page")
    }

    /// Another session takes the page: voice mode is off, and what he said is with the session he
    /// said it to: waiting in its box, or sent when he paused before the other one opened.
    @MainActor
    func testAnotherSessionTurnsItOffAndKeepsTheTake() throws {
        try openTheSession(handsFree: true)
        listen()
        openDrawer()
        attach(app, "switch-1-drawer-over-the-page")
        open("release", titled: "Write release notes")
        attach(app, "switch-2-other-session")
        XCTAssertFalse(status.exists, "voice mode came along to another session")
        sleep(8)
        XCTAssertFalse(said.exists, "his words went to a session he did not say them to")
        openDrawer()
        open("pricing", titled: "Redesign the pricing page")
        let kept = element(app, "chat.voicePendingRow").waitForExistence(timeout: 15)
        attach(app, "switch-3-back")
        XCTAssertFalse(status.exists, "voice mode is on again by itself")
        XCTAssertTrue(kept || said.exists, "what he said is neither sent nor offered")
    }

    /// Another tab: the same.
    @MainActor
    func testAnotherTabTurnsItOffAndKeepsTheTake() throws {
        try openTheSession(handsFree: true)
        listen()
        app.tab(.inbox).tap()
        sleep(8)
        attach(app, "tab-1-inbox")
        app.tab(.tasks).tap()
        assertOffAndKept("tab-2-back")
    }

    /// With hands-free and talk-over both on, voice mode keeps working behind another app: it listens, sends, and reads the answer.
    @MainActor
    func testWithAnotherAppInFrontItListensSendsAndReads() throws {
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomSaysLeft", "4"])
        listen()
        attach(app, "left-1-listening-in-front")
        XCUIDevice.shared.press(.home)
        sleep(2)
        shotOfThePhone("left-2-another-app")
        sleep(22)
        shotOfThePhone("left-3-another-app-later")
        app.activate()
        XCTAssertTrue(status.waitForExistence(timeout: 10), "voice mode was gone after another app")
        attach(app, "left-4-back")
        XCTAssertTrue(said.exists, "what he said with another app in front was not sent: \(status.label)")
        XCTAssertFalse(element(app, "voiceMode.sendAgain").exists, "his words were kept unsent")
        XCTAssertFalse(status.label.contains("Paused"), "it paused by itself: \(status.label)")
        listen(timeout: 60)
    }

    /// Others talk near him on a street, too softly to be him: the page asks for a moment, in the line that says
    /// it listens, moves nothing, and does not ask again within the minute.
    @MainActor
    func testASoftVoiceIsAskedAboutForAMoment() throws {
        // Bare, a value that starts with a dash is read as the next key.
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomOthersDB", "<real>-34</real>"])
        listen()
        attach(app, "soft-1-before")
        let mic = element(app, "voiceMode.mic").frame
        XCTAssertNotNil(waitForLabel(status, containing: ["Heard a soft voice"], timeout: 30), "nothing is asked: \(status.label)")
        let asked = Date()
        attach(app, "soft-2-asked")
        XCTAssertEqual(element(app, "voiceMode.mic").frame.midY, mic.midY, accuracy: 24, "the page moved for it")
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk"], timeout: 20), "it stays: \(status.label)")
        print("SOFT asked for \(String(format: "%.1f", -asked.timeIntervalSinceNow)) s")
        attach(app, "soft-3-gone")
        XCTAssertNil(waitForLabel(status, containing: ["Heard a soft voice"], timeout: 25), "it asks again at once")
    }

    /// On the lock screen its card says it listens, follows what it does, and turns it off.
    @MainActor
    func testOnTheLockScreenTheCardSaysItListensAndTurnsItOff() throws {
        // He talks 8 s after each time it is locked.
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomSaysLeft", "8"])
        listen()
        lock()
        // The first card a fresh simulator draws took 12 s to come (run 52251613819), and iOS asks once whether
        // Walnut may show them.
        XCTAssertTrue(springboard.buttons["Turn off voice"].waitForExistence(timeout: 40), "no card on the lock screen")
        shotOfThePhone("lock-0-the-first-card")
        let allow = springboard.buttons["Allow"]
        if allow.exists, allow.isHittable { allow.tap() }
        app.activate()
        listen(timeout: 90)
        lock()
        print("CARD locked and lit \(ISO8601DateFormatter().string(from: Date()))")
        XCTAssertTrue(onThePhone("Listening").waitForExistence(timeout: 10), "the lock screen does not say it listens")
        print("CARD says Listening \(ISO8601DateFormatter().string(from: Date()))")
        shotOfThePhone("lock-1-listening")
        XCTAssertTrue(onThePhone("Speaking").waitForExistence(timeout: 25), "the answer was not read with the phone locked")
        shotOfThePhone("lock-2-reads-the-answer")
        printWhatTheCardWasTold()
        turnOffOnTheCard("lock-3")
    }

    /// Earphones taken out while the answer is read: the page says it is not read aloud, and one tap reads on.
    @MainActor
    func testEarphonesOutIsSaidOnThePageAndOneTapReadsOn() throws {
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomSaysLeft", "1", "-walnut.debug.silentRoomEarphonesOut", "1"])
        listen()
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.activate()
        let key = app.buttons["voiceMode.readAloud"]
        XCTAssertTrue(key.waitForExistence(timeout: 60), "nothing says it is not read aloud: \(status.label)")
        listen()
        attach(app, "earphones-1-out-on-the-page")
        XCTAssertEqual(element(app, "voiceMode.notAloud").label, "Not reading aloud: earphones are out")
        openPanel("session.controls")
        XCTAssertTrue(element(app, "voicePanel.notAloud").waitForExistence(timeout: 5), "the strip does not say it")
        assertStrip("earphones-2-out-under-a-panel")
        closePanel()
        key.tap()
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 10), "it did not read on: \(status.label)")
        XCTAssertTrue(key.waitForNonExistence(timeout: 5), "it still says it is not read aloud")
        attach(app, "earphones-3-reads-on")
    }

    /// The same with the phone locked, on the card.
    @MainActor
    func testEarphonesOutIsSaidOnTheLockScreenAndOneTapReadsOn() throws {
        // He talks soon: with no open microphone iOS lets Walnut run about half a minute behind the lock, and a
        // slow machine has spent 13 s of it on the lock and the light alone.
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomSaysLeft", "2", "-walnut.debug.silentRoomEarphonesOut", "1"])
        listen()
        lock()
        let key = springboard.buttons["Read aloud"]
        XCTAssertTrue(key.waitForExistence(timeout: 60), "the lock screen does not offer Read aloud")
        let allow = springboard.buttons["Allow"]
        if allow.exists, allow.isHittable { allow.tap() }
        XCTAssertTrue(onThePhone("Not reading aloud").exists, "the lock screen does not say why it is silent")
        shotOfThePhone("earphones-lock-1-out")
        let pressed = Date()
        key.tap()
        // iOS starts the first press of a card's button slowly on a simulator (2 to 20 s): see `turnOffOnTheCard`.
        let reads = onThePhone("Speaking").waitForExistence(timeout: 60)
        print("earphones-lock: pressed \(pressed), reads on \(reads) after \(Int(-pressed.timeIntervalSinceNow)) s")
        printWhatTheCardWasTold()
        XCTAssertTrue(reads, "it did not read on")
        XCTAssertFalse(key.exists)
        shotOfThePhone("earphones-lock-2-reads-on")
    }

    /// The same button with another app in front: the card is in the list pulled down from the top.
    @MainActor
    func testWithAnotherAppInFrontTheCardTurnsItOff() throws {
        try openTheSession(handsFree: true, talkOver: true, ["-walnut.debug.silentRoomSaysLeft", "2"])
        listen()
        XCUIDevice.shared.press(.home)
        sleep(2)
        // Beside the Dynamic Island, which a drag from the middle would press.
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.005))
            .press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7)))
        let allow = springboard.buttons["Allow"]
        XCTAssertTrue(springboard.buttons["Turn off voice"].waitForExistence(timeout: 40), "no card in the list")
        if allow.exists, allow.isHittable { allow.tap() }
        sleep(2)
        turnOffOnTheCard("list")
    }

    /// Presses the card's button until the card goes. iOS runs the button in Walnut's own process, and the
    /// first one on a fresh simulator is slow, so what it took is printed.
    private func turnOffOnTheCard(_ name: String) {
        let off = springboard.buttons["Turn off voice"]
        XCTAssertTrue(off.waitForExistence(timeout: 5), "no way to turn it off on the card")
        shotOfThePhone("\(name)-before")
        let pressed = Date()
        var presses = 0
        repeat {
            off.tap()
            presses += 1
        } while !off.waitForNonExistence(timeout: 20) && presses < 3
        print("\(name): the card after \(presses) presses and \(Int(-pressed.timeIntervalSinceNow)) s: \(off.exists ? "still up" : "gone")")
        shotOfThePhone("\(name)-after")
        XCTAssertFalse(off.exists, "the card stayed")
        app.activate()
        XCTAssertTrue(status.waitForNonExistence(timeout: 15), "voice mode is still on: \(status.label)")
        attach(app, "\(name)-back-off")
        // While the session still answers, Stop has the key's place.
        XCTAssertTrue(element(app, "chat.voiceMode").waitForExistence(timeout: 60), "voice mode is off, and nothing turns it on again")
    }

    /// When Walnut told the card each thing, beside when the lock screen shows it: from its log, which stays on
    /// the disk while Walnut is behind.
    private func printWhatTheCardWasTold() {
        let apps = URL(fileURLWithPath: NSHomeDirectory()).deletingLastPathComponent()
        let files = FileManager.default.enumerator(at: apps, includingPropertiesForKeys: nil)?.compactMap { $0 as? URL } ?? []
        for file in files where file.pathExtension == "jsonl" {
            for line in ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n") where line.contains("the card was told") {
                print("CARD \(line)")
            }
        }
    }

    /// Locked, and its screen lit.
    private func lock() {
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(2)
        XCUIDevice.shared.press(.home)
    }

    private var springboard: XCUIApplication { XCUIApplication(bundleIdentifier: "com.apple.springboard") }

    private func onThePhone(_ words: String) -> XCUIElement {
        springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func shotOfThePhone(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Without the microphone open over the voice it cannot go on from behind: it stops, and listens again
    /// on the way back.
    @MainActor
    func testAnotherAppOrTheLockScreenPausesIt() throws {
        try openTheSession(handsFree: true)
        listen()
        XCUIDevice.shared.press(.home)
        sleep(8)
        app.activate()
        XCTAssertTrue(status.waitForExistence(timeout: 10), "voice mode was gone after another app")
        attach(app, "away-1-back-from-another-app")
        listen(timeout: 60)
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(8)
        XCUIDevice.shared.press(.home)
        sleep(2)
        attach(app, "away-2-lock-screen")
        app.activate()
        XCTAssertTrue(status.waitForExistence(timeout: 15), "voice mode was gone after the lock screen")
        attach(app, "away-3-back-from-the-lock-screen")
        listen(timeout: 60)
    }

    /// With a tap for each take, leaving ends the take he opened; its words wait for his tap.
    @MainActor
    func testLeavingEndsATakeOpenedWithATapAndKeepsItsWords() throws {
        try openTheSession(handsFree: false)
        element(app, "voiceMode.mic").tap()
        listen()
        sleep(2)
        XCUIDevice.shared.press(.home)
        sleep(5)
        app.activate()
        XCTAssertTrue(element(app, "voiceMode.sendAgain").waitForExistence(timeout: 20), "his words are not offered: \(status.label)")
        attach(app, "tap-1-back-with-his-words")
        XCTAssertFalse(status.label.contains("Listening"), "it was still recording: \(status.label)")
        element(app, "voiceMode.sendAgain").tap()
        XCTAssertTrue(element(app, "voiceMode.sendAgain").waitForNonExistence(timeout: 15), "it was not sent")
        XCTAssertTrue(said.waitForExistence(timeout: 15), "Send again sent nothing")
    }

    // MARK: - Steps

    private var status: XCUIElement { element(app, "voiceMode.status") }
    private var stripStatus: XCUIElement { element(app, "voicePanel.status") }
    private var turnOff: XCUIElement { app.buttons["voicePanel.turnOff"].firstMatch }
    /// The strip of the panel in front: the one under it has its own, covered.
    private var turnOffInFront: XCUIElement {
        app.buttons.matching(identifier: "voicePanel.turnOff").allElementsBoundByIndex.last { $0.isHittable } ?? turnOff
    }

    /// The foot of what is in front says what voice mode does, whole and in reach.
    @MainActor
    private func assertStrip(_ shot: String) {
        XCTAssertTrue(turnOff.waitForExistence(timeout: 10), "\(shot): nothing says voice mode is on")
        sleep(1)
        attach(app, shot)
        let off = turnOffInFront
        XCTAssertTrue(off.isHittable, "\(shot): Turn off voice is out of reach")
        XCTAssertGreaterThanOrEqual(drawnPoints(off.frame.height), 44, "\(shot): the button is small")
        // A covered panel's strip is in the tree too.
        let rows = app.descendants(matching: .any).matching(identifier: "voicePanel.status").allElementsBoundByIndex.map(\.frame.midY)
        XCTAssertTrue(rows.contains { abs($0 - off.frame.midY) < 8 }, "\(shot): the strip takes two rows")
        XCTAssertTrue(app.frame.contains(off.frame), "\(shot): the button is cut")
        let words = ["Listening", "Sending", "Working on it", "Waiting for you", "Speaking", "Voice is paused"]
        XCTAssertTrue(words.contains(stripStatus.label), "\(shot): it says \(stripStatus.label)")
    }

    @MainActor
    private func openPanel(_ item: String) {
        app.buttons["session.menu"].tap()
        let row = app.buttons[item]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no \(item) in the menu")
        // The menu is still opening when its rows appear: a swipe then lands on one of them.
        XCTAssertTrue(waitStill(row), "the menu did not hold still")
        // Large type: the menu is longer than its room.
        if !row.isHittable {
            app.swipeUp()
            XCTAssertTrue(waitStill(row), "the menu did not hold still")
        }
        XCTAssertTrue(waitToMatch(row, "isHittable == true", timeout: 10), "no \(item) in reach in the menu")
        row.tap()
        sleep(1)
    }

    @MainActor
    private func closePanel() {
        app.navigationBars.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(turnOff.waitForNonExistence(timeout: 10), "the panel did not close, or its strip outlived it")
    }

    /// The sentence the demo hears in every take, as a message: a bubble is a text view, while the
    /// words waiting on the bar are static texts.
    private var said: XCUIElement {
        app.textViews.matching(NSPredicate(format: "label CONTAINS[c] %@", "counter quotes")).firstMatch
    }

    @MainActor
    private func openTheSession(handsFree: Bool, talkOver: Bool = false, _ arguments: [String] = []) throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken, "-walnut.debug.showTouches", "YES",
        ] + (handsFree ? ["-walnut.debug.demoExperiments", "voice_conversation" + (talkOver ? ",voice_talk_over" : ""), "-walnut.debug.talkReplayFile", audio] : [])
            + (talkOver ? ["-walnut.debug.silentRoom", audio] : []) + arguments)
        XCTAssertTrue(app.tab(.tasks).waitForExistence(timeout: 60), "the demo never opened")
        app.tab(.tasks).tap()
        if !element(app, "tasks.drawer.scrim").waitForExistence(timeout: 3) { openDrawer() }
        open("pricing", titled: "Redesign the pricing page")
        let voice = element(app, "chat.voiceMode")
        XCTAssertTrue(voice.waitForExistence(timeout: 20), "no voice mode button on the session's composer")
        // The page reads the server's switches when it appears.
        sleep(2)
        voice.tap()
        XCTAssertTrue(status.waitForExistence(timeout: 10), "voice mode did not start")
    }

    @MainActor
    private func listen(timeout: TimeInterval = 30) {
        // "Listening…" alone is shown with no microphone open too.
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk", "Pause and it sends", "Tap to send"], timeout: timeout), "it does not listen: \(status.label)")
    }

    @MainActor
    private func openDrawer() {
        // The drawer shuts, and its search ends, before it opens again.
        sleep(1)
        app.buttons["tasks.menu"].tap()
        XCTAssertTrue(element(app, "tasks.drawer.scrim").waitForExistence(timeout: 10), "the drawer did not open")
    }

    @MainActor
    private func open(_ words: String, titled title: String) {
        let search = app.searchFields["Search tasks & sessions"]
        XCTAssertTrue(search.waitForExistence(timeout: 30), "no search on the board")
        search.tap()
        search.typeWhole(words)
        let hit = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", title)).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 20), "no hit for \(words)")
        // Large type: the keyboard and the voice row over it leave half of the hit in sight.
        let searchKey = app.keyboards.buttons["Search"].firstMatch
        if searchKey.waitForExistence(timeout: 3) {
            searchKey.tap()
            XCTAssertTrue(searchKey.waitForNonExistence(timeout: 10), "the keyboard stayed")
        }
        XCTAssertTrue(waitStill(hit), "the hit did not hold still")
        hit.tap()
        XCTAssertTrue(element(app, "tasks.drawer.scrim").waitForNonExistence(timeout: 20), "the drawer stayed open")
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 20), "the hit opened no session")
    }

    @MainActor
    private func assertOffAndKept(_ shot: String) {
        let row = element(app, "chat.voicePendingRow")
        let kept = row.waitForExistence(timeout: 15)
        attach(app, shot)
        XCTAssertFalse(status.exists, "voice mode is on again by itself")
        XCTAssertTrue(kept, "what he was saying is offered nowhere")
        XCTAssertFalse(said.exists, "it was sent though he had left")
    }
}
