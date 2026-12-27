import XCTest

/// Voice mode on a session page while the person looks elsewhere: a panel over the page, another
/// session, another tab, another app, the lock screen. Against the in-app demo server; the
/// microphone is a recorded sentence (`talkReplayFile`), so nothing is played or heard.
final class VoiceModeAwayUITests: VoiceModeUITestBase {
    private var app: XCUIApplication!

    /// A panel hides the voice bar, and nothing about listening changes under it.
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
        attach(app, "panel-1-just-opened")
        sleep(14)
        attach(app, "panel-2-after-his-pause")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "the panel did not close")
        XCTAssertTrue(said.waitForExistence(timeout: 2), "what he said under the panel was not sent")
        attach(app, "panel-3-closed")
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

    /// Another app, then the lock screen: it stops, and listens again on the way back.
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

    /// The sentence the demo hears in every take, as a message: a bubble is a text view, while the
    /// words waiting on the bar are static texts.
    private var said: XCUIElement {
        app.textViews.matching(NSPredicate(format: "label CONTAINS[c] %@", "counter quotes")).firstMatch
    }

    @MainActor
    private func openTheSession(handsFree: Bool) throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken,
        ] + (handsFree ? ["-walnut.debug.demoExperiments", "voice_conversation", "-walnut.debug.talkReplayFile", audio] : []))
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
