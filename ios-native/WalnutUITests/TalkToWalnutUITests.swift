import XCTest

/// Talk to Walnut inside Walnut, with no server: Settings, Action Button offers Dictate and
/// keeps a dictation it could not transcribe, and the unsent rows stack at the
/// largest text sizes. The press from the Shortcuts app is `TalkShortcutUITests`.
///
/// The app is pinned at a closed local port, so nothing is sent anywhere.
final class TalkToWalnutUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func labelled(_ app: XCUIApplication, _ fragment: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", fragment)).firstMatch
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", identifier)).firstMatch
    }

    /// The Action Button page offers Dictate with a try of its own; one the server never
    /// transcribed waits in the list with Send and Copy, and is not copied or sent by itself.
    @MainActor
    func testTheSetupOffersDictationAndKeepsOneItCouldNotCopy() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, "http://127.0.0.1:9", "-walnut.deviceToken", "talk-ui-test",
            "-walnut.debug.talkReplayFile", audio, "-walnut.debug.talkClearOutbox", "YES",
        ])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "Walnut never opened")
        app.tab(.settings).tap()
        let row = element(app, "settings.talkToWalnut")
        for _ in 0..<6 where !row.isHittable { app.swipeUp() }
        row.tap()
        let intro = element(app, "talk.dictate.intro")
        let tryIt = element(app, "talk.dictate.try")
        for _ in 0..<4 where !tryIt.isHittable { app.swipeUp() }
        XCTAssertTrue(intro.exists, "the page does not explain Dictate")
        XCTAssertTrue(labelled(app, "send them to your CEO, or copy them").exists, "the page does not say Dictate sends or copies")
        XCTAssertTrue(labelled(app, "or **Dictate**").exists || labelled(app, "or Dictate to see").exists,
                      "the steps do not offer it for the Action Button")
        shot("d1-offered")
        tryIt.tap()
        let copy = element(app, "talk.dictate.done")
        XCTAssertTrue(copy.waitForExistence(timeout: 15), "Try Dictation did not start listening")
        XCTAssertEqual(settledLabel(copy, "Done"), "Done")
        XCTAssertFalse(element(app, "talk.send").exists, "the dictation offers Send")
        XCTAssertFalse(element(app, "talk.try").isEnabled, "the other try starts a second take")
        shot("d2-listening")
        sleep(6)
        copy.tap()
        // The server is unreachable: the recording is kept, with no page (it has no words).
        let open = element(app, "talk.unsentOpen")
        for _ in 0..<8 where !open.exists { app.swipeDown() }
        XCTAssertTrue(open.waitForExistence(timeout: 40), "the dictation that was not copied is not kept")
        XCTAssertFalse(element(app, "talk.review.text").exists, "a page with no words opened")
        XCTAssertTrue(labelled(app, "Dictations").exists, "the kept dictation is not listed as a dictation")
        shot("d3-not-copied")
        for _ in 0..<8 where !open.isHittable { app.swipeDown() }
        open.tap()
        let resend = element(app, "talk.unsent.resend")
        XCTAssertTrue(resend.waitForExistence(timeout: 10))
        XCTAssertEqual(settledLabel(resend, "Copy"), "Copy", "a kept dictation does not offer Copy")
        XCTAssertEqual(element(app, "talk.unsent.send").label, "Send to CEO", "a kept dictation does not offer Send")
        XCTAssertTrue(labelled(app, "or copy it").exists, "the list does not say how it goes on")
        shot("d4-list")
        resend.tap()
        XCTAssertTrue(element(app, "talk.unsent.triedAgain").waitForExistence(timeout: 30), "a failed Copy changed nothing on screen")
        shot("d5-tried-again")
        // Delete it: a take that needs the person opens its list on the next launch.
        element(app, "talk.unsent.delete").tap()
        let confirm = app.buttons["Delete Recording"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Delete did not ask first")
        XCTAssertTrue(labelled(app, "never sent or copied").waitForExistence(timeout: 5), "Delete does not say it was never sent or copied")
        confirm.tap()
        XCTAssertTrue(open.waitForNonExistence(timeout: 10) || !element(app, "talk.unsent.row").exists, "Delete left the dictation")
    }

    /// At the largest text sizes each Not Sent row stacks its reason and buttons,
    /// so no word breaks letter by letter.
    @MainActor
    func testTheUnsentRowStacksAtAccessibilityTextSizes() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, "http://127.0.0.1:9", "-walnut.deviceToken", "talk-ui-test",
            "-walnut.debug.talkReplayFile", audio,
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
        ])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "Walnut never opened")
        // A waiting take never pops a sheet: open the list from Settings,
        // making a take there first when none is kept (the server is unreachable).
        app.tab(.settings).tap()
        let row = element(app, "settings.talkToWalnut")
        for _ in 0..<12 where !row.isHittable { app.swipeUp() }
        row.tap()
        let open = element(app, "talk.unsentOpen")
        if !open.waitForExistence(timeout: 3) {
            // At this size Try It Now sits below the intro: the list draws it once scrolled to.
            let tryIt = element(app, "talk.try")
            for _ in 0..<8 where !tryIt.isHittable { app.swipeUp() }
            tryIt.tap()
            // It listens until the person sends (a pause never does), once the words have played.
            let send = element(app, "talk.send")
            XCTAssertTrue(send.waitForExistence(timeout: 15), "Try It Now did not start listening")
            sleep(6)
            send.tap()
            // The kept take's row comes first: back to the top for it.
            for _ in 0..<8 where !open.isHittable { app.swipeDown() }
        }
        XCTAssertTrue(open.waitForExistence(timeout: 40), "the failed take was not kept")
        for _ in 0..<8 where !open.isHittable { app.swipeDown() }
        open.tap()
        let resend = element(app, "talk.unsent.resend")
        XCTAssertTrue(resend.waitForExistence(timeout: 10))
        // The take retries by itself: while a send is in flight the row shows "Sending…" in place
        // of its reason, and after one it gains a "Tried again at" line that pushes both keys down.
        // Every frame below is read from ONE snapshot of the row held still with no send in flight
        // (CI run 46062235809 read Delete before that line came and Send Now after it).
        let held = stillSnapshot(app, ids: ["talk.unsent.resend", "talk.unsent.delete"], timeout: 30) {
            $0.first(id: "talk.unsent.resending") == nil
        }
        let tree = try XCTUnwrap(held, "the Not Sent row never held still with no send in flight")
        shot("ax-unsent-row")
        let width = app.windows.firstMatch.frame.width
        let resendFrame = try XCTUnwrap(tree.first(id: "talk.unsent.resend")).frame
        let deleteFrame = try XCTUnwrap(tree.first(id: "talk.unsent.delete")).frame
        XCTAssertGreaterThan(resendFrame.width, width * 0.6, "Resend is squeezed beside the reason")
        XCTAssertGreaterThan(deleteFrame.width, width * 0.6, "Delete is squeezed beside the reason")
        XCTAssertGreaterThanOrEqual(deleteFrame.minY, resendFrame.maxY - 1, "stacked, Resend comes first")
        // The reason (on the row, or once in the header when every row shares it)
        // wraps instead of ending in "…": at this size it needs two lines or more.
        let reason = tree.allNodes.first {
            !$0.frame.isEmpty && $0.label.range(of: "Walnut server unavailable", options: .caseInsensitive) != nil
        }
        XCTAssertNotNil(reason, "the reason is not shown")
        XCTAssertGreaterThan(reason?.frame.height ?? 0, 60, "the reason is cut to one line")
    }
}
