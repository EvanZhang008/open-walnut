import XCTest

/// A SEND KEEPS THE PLACE A PERSON READS (experiment `chat_send_keeps_place`, SendKeepsPlace.swift).
///
/// 2026-12-15, the user: reading a point earlier in a conversation, writing about it, and the send
/// threw him to the newest message. With the experiment on, a message sent while reading earlier
/// leaves the conversation where it is, a round "Jump to newest message" button
/// (`timeline.jumpToNewest`) stands centred at the timeline's bottom meanwhile, and one tap
/// on it goes to the newest message. A send made at the end still follows. With the experiment off
/// nothing changes: the send goes to the end and the button never shows.
///
/// NO SERVER, NO STUB: the app is paired with the in-app demo (`https://demo.walnut.invalid`, answered
/// inside the app), as the voice tests are, so a bare `ui` run executes this and nothing skips. The
/// demo's sample conversation is only about ten rows, so a launch argument makes it long with made-up
/// rows (`-walnut.debug.demoLongChat 30`, DemoLongChat.swift; a Debug build only): row 03 and the
/// sample's own newest rows are far enough apart that the timeline scrolls well over a screen.
/// The experiment comes from `-walnut.debug.demoExperiments chat_send_keeps_place`
/// (DemoFixtures.debugExperiments), which the demo serves in its config.
///
/// What is read is what a person sees: a row is "on screen" when an element whose label holds its
/// words has a frame inside the timeline, between the navigation bar and the chat box.
final class SendKeepsPlaceUITests: XCTestCase {
    private static let demoURL = "https://demo.walnut.invalid"
    private static let demoToken = "walnut-demo-token"

    /// How many made-up rows the launch adds before the sample conversation's own.
    private static let longChatRows = "30"
    /// The start of made-up row 03 (DemoLongChat.text): an early row, far above the newest.
    private static let earlyRow = "Earlier note 03:"
    /// One of the sample conversation's own newest rows (DemoFixtureText, c-today): the user's
    /// "Yes, start a short draft." sits three rows above the end.
    private static let newestRow = "Yes, start a short draft."
    /// The words of the sample conversation's last row, which a fresh open shows.
    private static let lastRow = "Started a session on"

    /// Made-up words the demo's chat answers with its general reply: none of them names a topic the
    /// demo has a canned answer for (kitchen, crash, trip, calendar, plan, reminder), so each turn
    /// is the same short reply and ends in a few seconds.
    private static let firstWords = "Please list the amber ferry times"
    private static let secondWords = "Please list the copper bridge times"
    /// The last line of that general reply (DemoReplies): the conversation's newest words once a turn ended.
    private static let replyEnd = "Try asking what to focus on today"

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    // MARK: - Tests

    /// Experiment on: a send from an earlier place stays there, the button takes the person to the
    /// newest message, and a send from the end follows.
    @MainActor
    func testASendFromAnEarlierPlaceStaysThereAndTheJumpButtonGoesToTheNewest() {
        let app = launchChat(experiment: true)
        let jump = element(app, "timeline.jumpToNewest")

        // 1-2. Read earlier: an early row on screen, the newest not, and the button there.
        let early = readEarlier(app)
        attach(app, "01-reading-earlier")
        XCTAssertTrue(jump.waitForExistence(timeout: 20), "no jump to newest button while reading earlier")
        XCTAssertTrue(shown(app, Self.newestRow).isEmpty, "the newest row is still on screen after scrolling up")
        print("[evidence] step 2: early row \(early.frame) on screen, newest row off screen, jump button \(jump.frame)")

        // 3. Send a message from here.
        send(app, Self.firstWords)
        // A moment for the turn (the demo answers in a few seconds); the chat box shows Stop while it runs.
        sleep(6)
        XCTAssertTrue(element(app, "chat.stop").waitForNonExistence(timeout: 40), "the turn never ended")

        // 4. The conversation stayed: the early row is still there and the sent words are not.
        XCTAssertTrue(waitShown(app, Self.earlyRow, timeout: 10), "the early row left the screen after the send")
        XCTAssertTrue(shown(app, Self.firstWords).isEmpty, "the sent words came on screen: the send left the place")
        XCTAssertTrue(jump.exists, "the jump to newest button went away though the place was kept")
        attach(app, "02-sent-stays")
        print("[evidence] step 4: early row \(shown(app, Self.earlyRow)) still on screen, sent words not on screen")

        // 5. One tap on the button: the newest message comes on screen and the button goes. The
        // newest is the reply to what was sent; with the keyboard up it can fill the timeline and
        // leave the sent words just above it (the first run on a hosted runner: it did).
        jump.tap()
        XCTAssertTrue(waitShown(app, Self.replyEnd, timeout: 20), "the jump never brought the newest message on screen")
        XCTAssertTrue(waitOffScreen(jump, timeout: 15), "the jump button stayed after it took the person to the newest message")
        XCTAssertTrue(shown(app, Self.earlyRow).isEmpty, "the early row is still on screen after the jump")
        attach(app, "03-jumped-to-newest")
        print("[evidence] step 5: the reply's end \(shown(app, Self.replyEnd)) on screen, early row gone, jump button gone")

        // 6. At the end a send follows: the new words are on screen right after.
        send(app, Self.secondWords)
        // The tap returns once the app is still, which was 7 s later on CI (run 52296213986): the whole reply was in by
        // then, and with the keyboard up it fills the timeline and leaves the words just above it, as at step 5.
        let wordsSeen = waitShown(app, Self.secondWords, timeout: 3)
        if !wordsSeen { XCTAssertTrue(waitShown(app, Self.replyEnd, timeout: 20), "a send from the end did not follow to the new message") }
        XCTAssertTrue(waitOffScreen(jump, timeout: 10), "the jump button came back after a send from the end")
        attach(app, "04-at-the-end-follows")
        // The reply on screen is the one to these words: they stand right over it.
        if !wordsSeen {
            scrollList(app, row(app, Self.secondWords), up: true, searches: 3, band: { self.timelineBand(app) }) { distanceIntoBand($0, self.timelineBand(app)) }
            XCTAssertTrue(waitShown(app, Self.secondWords, timeout: 10), "a send from the end stayed at the reply before it")
        }
        print("[evidence] step 6: second words \(shown(app, Self.secondWords)) on screen, jump button gone")
    }

    /// Experiment off: the same read and send goes to the end, as before, and the button never shows.
    @MainActor
    func testWithoutTheExperimentASendGoesToTheEndAndThereIsNoJumpButton() {
        let app = launchChat(experiment: false)
        let jump = element(app, "timeline.jumpToNewest")

        _ = readEarlier(app)
        attach(app, "off-01-reading-earlier")
        XCTAssertTrue(shown(app, Self.newestRow).isEmpty, "the newest row is still on screen after scrolling up")
        // Give a button that would draw its time to: the app has read its switches long ago by now.
        sleep(2)
        XCTAssertTrue(waitOffScreen(jump, timeout: 3), "the jump button showed with the experiment off")
        print("[evidence] off step 2: early row on screen, newest row off screen, no jump button")

        send(app, Self.firstWords)
        XCTAssertTrue(waitShown(app, Self.firstWords, timeout: 20), "the send did not go to the end with the experiment off")
        XCTAssertTrue(waitOffScreen(jump, timeout: 5), "the jump button showed after a send with the experiment off")
        attach(app, "off-02-sent-goes-to-end")
        print("[evidence] off step 3: sent words \(shown(app, Self.firstWords)) on screen, no jump button")
    }

    // MARK: - Driving

    /// The demo's chat, long, with the experiment on or off: launched as the voice tests launch the
    /// demo (the demo address and its token), then the Chat tab, which opens the sample conversation.
    private func launchChat(experiment: Bool) -> XCUIApplication {
        var arguments = [
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoLongChat", Self.longChatRows,
        ]
        if experiment { arguments += ["-walnut.debug.demoExperiments", "chat_send_keeps_place"] }
        let app = UITestLaunch.launch(arguments)
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        // The app opens on the Chat tab, and a tap on the tab already selected takes its chat to
        // the first row (the first run of this test: the chat opened on its newest row, then
        // this tap sent it to the top).
        if !chatTab.isSelected { chatTab.tap() }
        XCTAssertTrue(row(app, Self.lastRow).waitForExistence(timeout: 30), "the sample conversation never opened on its newest row")
        XCTAssertTrue(element(app, "chat.composer").waitForExistence(timeout: 20), "no chat box on the sample conversation")
        // The chat reads the server's switches when it appears (VoiceModeHandsFreeUITests waits the same).
        sleep(2)
        return app
    }

    /// Scrolls up, in real drags, until the early row is in the top of the timeline; the newest rows
    /// have left it by then. Returns the early row's element.
    private func readEarlier(_ app: XCUIApplication) -> XCUIElement {
        let early = row(app, Self.earlyRow)
        let reached = scrollList(app, early, up: true, tries: 12, searches: 60, band: { self.timelineBand(app) }) { frame in
            // The top of the band: when the chat box rises over the keyboard later, a row up there stays in sight.
            let band = self.timelineBand(app)
            return distanceIntoBand(frame, band.lowerBound...min(band.upperBound, band.lowerBound + 220))
        }
        XCTAssertTrue(reached, "scrolling up never brought \(Self.earlyRow) into the top of the timeline")
        XCTAssertTrue(waitShown(app, Self.earlyRow, timeout: 10), "the early row is not on screen after scrolling up")
        return early
    }

    /// Types `words` in the chat box and taps its Send button, as SendOnceUITests does.
    private func send(_ app: XCUIApplication, _ words: String) {
        let field = element(app, "chat.composer")
        XCTAssertTrue(field.waitForExistence(timeout: 30), "no chat box")
        field.tap()
        if !app.keyboards.element.waitForExistence(timeout: 8) {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = app.keyboards.element.waitForExistence(timeout: 8)
        }
        field.typeWhole(words)
        let sendButton = app.buttons["chat.send"]
        XCTAssertTrue(sendButton.waitForExistence(timeout: 10), "no Send button")
        sendButton.tap()
        print("[evidence] sent: \(words)")
    }

    // MARK: - Reading

    /// The timeline's band: from under the navigation bar to `clearance` above the chat box, clear
    /// of the scroll-edge pockets (`listBand`). The box rides on the keyboard, so the band follows it.
    private func timelineBand(_ app: XCUIApplication, clearance: CGFloat = boxClearance) -> ClosedRange<CGFloat> {
        let list = listBand(app)
        let box = element(app, "chat.composer")
        guard let drawn = readOnce(box), !drawn.frame.isEmpty else { return list }
        return list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, drawn.frame.minY - clearance))
    }

    /// The frames, inside the timeline, of what carries `words` in its label: one snapshot of the
    /// app. The chat box is left out, and so is anything off screen sideways (the chat drawer waits
    /// there with its conversation titles).
    private func shown(_ app: XCUIApplication, _ words: String) -> [CGRect] {
        guard let root = try? app.snapshot() else { return [] }
        let band = timelineBand(app, clearance: 0)
        return root.allNodes.compactMap { node in
            guard node.label.contains(words), node.identifier != "chat.composer",
                  node.elementType != .application, node.elementType != .window,
                  !node.frame.isEmpty, node.frame.minX < app.frame.maxX, node.frame.maxX > app.frame.minX,
                  node.frame.maxY > band.lowerBound, node.frame.minY < band.upperBound else { return nil }
            return node.frame
        }
    }

    /// True once `words` are on screen, within `timeout`.
    private func waitShown(_ app: XCUIApplication, _ words: String, timeout: TimeInterval) -> Bool {
        pollUntil(timeout: timeout) { !self.shown(app, words).isEmpty }
    }

    /// A row of the conversation by its words (a cell and the text in it both match; the first is the row).
    private func row(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", identifier)).firstMatch
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
