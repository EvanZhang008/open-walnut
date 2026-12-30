import XCTest

/// The Chat page's voice key with `voice_central` on, against the in-app demo server: it opens the CEO's own
/// session listening, reads a task's report that comes in front, keeps those that come while Walnut is left
/// under one key, and says when the CEO is busy. The microphone and the voice are numbers (`SilentRoom`), so
/// nothing sounds and no permission is asked. Pictures of each state are kept with the run.
final class VoiceCentralUITests: VoiceModeUITestBase {
    private var app: XCUIApplication!
    private var status: XCUIElement { element(app, "voiceMode.status") }
    private var reports: XCUIElement { app.buttons["voiceMode.reports"].firstMatch }

    @MainActor
    private func openFromChat(_ arguments: [String]) throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL, "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_central,voice_conversation,voice_talk_over",
            "-walnut.debug.talkReplayFile", audio, "-walnut.debug.silentRoom", audio,
        ] + arguments)
        XCTAssertTrue(app.tab(.chat).waitForExistence(timeout: 60), "the demo never opened")
        app.tab(.chat).tap()
        let key = element(app, "chat.voiceMode")
        XCTAssertTrue(key.waitForExistence(timeout: 20), "no voice key on the Chat composer")
        // The chat reads the server's switches when it appears.
        sleep(3)
        key.tap()
        XCTAssertTrue(status.waitForExistence(timeout: 20), "voice mode did not start")
        XCTAssertFalse(element(app, "voiceAsk.page").exists, "the key started a new voice ask")
        XCTAssertTrue(text("looks after the pricing page").waitForExistence(timeout: 20), "this is not the CEO's conversation")
    }

    private func text(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
    }

    @MainActor
    func testTheChatKeyOpensTheCeoAndReportsWaitForATapAfterAWalk() throws {
        try openFromChat(["-walnut.debug.demoCentral", "reports"])
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk"], timeout: 30), "it does not listen: \(status.label)")
        attach(app, "ceo-1-listening")

        // A task is done with Walnut in front: the CEO's words about it are read.
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 40), "the report was not read: \(status.label)")
        attach(app, "ceo-2-a-report-is-read")
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk"], timeout: 60), "it did not listen again: \(status.label)")
        XCTAssertFalse(reports.exists, "a report that was read is kept too")

        // Two more while another app is in front: nothing is read on the return, one key says so.
        XCUIDevice.shared.press(.home)
        sleep(14)
        app.activate()
        XCTAssertTrue(reports.waitForExistence(timeout: 20), "nothing says that reports came: \(status.label)")
        XCTAssertEqual(reports.label, "2 reports. Tap to read.")
        XCTAssertFalse(status.label.contains("Reading"), "it read them by itself")
        attach(app, "ceo-3-two-reports-wait")
        XCTAssertTrue(reports.isHittable, "the key is out of reach")
        reports.tap()
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 15), "the key read nothing: \(status.label)")
        attach(app, "ceo-4-both-are-read")
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk"], timeout: 60), "it did not listen after them: \(status.label)")
        XCTAssertFalse(reports.exists, "the key stayed")
        attach(app, "ceo-5-listening-again")
        element(app, "voiceAsk.close").tap()
        XCTAssertTrue(element(app, "chat.voiceMode").waitForExistence(timeout: 20), "Close did not lead back to Chat")
    }

    @MainActor
    func testBusyTheCeoSaysTheWordsAreQueuedAndAnswersThemAfter() throws {
        try openFromChat(["-walnut.debug.demoCentral", "busy", "-walnut.debug.silentRoomSaysLeft", "2"])
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk"], timeout: 30), "it does not listen: \(status.label)")
        // The CEO starts on a VP's question as Walnut is left, and what is said then waits behind it.
        XCUIDevice.shared.press(.home)
        sleep(9)
        app.activate()
        XCTAssertNotNil(waitForLabel(status, containing: ["The CEO is busy"], timeout: 15), "nothing says that it waits: \(status.label)")
        attach(app, "ceo-6-busy-and-queued")
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 60), "what was said was not answered: \(status.label)")
        attach(app, "ceo-7-then-the-answer")
        XCTAssertTrue(text("search guide to the Docs VP").waitForExistence(timeout: 20), "the answer is not on the page")
    }
}
