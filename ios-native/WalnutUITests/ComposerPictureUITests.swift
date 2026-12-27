import UIKit
import XCTest

/// A picture attached and not sent yet opens full screen on a tap (2026-12-24), in the chat's
/// composer and in a reply box (`ComposerPicture`, the one thumbnail every box draws). A tap on the
/// picture, a tap beside it and a drag down each close it, and the picture and the words stay.
/// On LetterReplyUITests for its stub and its letters.
extension LetterReplyUITests {

    @MainActor
    func testAPictureInTheReplyBoxOpensAndClosesAndTheWordsStay() async throws {
        let stub = try await prepared()
        let app = try launchPaired()
        openLetter(app, Self.letterA)
        let words = "Does this look right?"
        enter(words, app)

        UIPasteboard.general.image = Self.madeUpPicture()
        element(app, "inbox.letter.reply.attach").tap()
        let paste = element(app, "inbox.letter.reply.paste")
        XCTAssertTrue(paste.waitForExistence(timeout: 10), "no Paste Image in the menu")
        paste.tap()
        allowPicturePaste()
        try await opensAndCloses(app, stub, thumbnail: element(app, "inbox.letter.reply.picture"), "letter") {
            self.fieldText(self.replyField(app)) == words
        }
    }

    @MainActor
    func testAPictureInTheChatComposerOpensAndClosesAndTheWordsStay() async throws {
        let stub = try await prepared()
        // The composer's own camera on: in the simulator it takes a drawn whiteboard. The system's
        // photo picker is no way in for a test: its Add did nothing on CI (iOS 26.5, 2026-12-24).
        let kept = try JSONSerialization.data(withJSONObject: [
            "server": stub.base.absoluteString, "showAll": false, "experimental": ["camera_capture": true],
        ])
        let hex = kept.map { String(format: "%02x", $0) }.joined()
        let app = try launchPaired(["-walnut.showWalnutAdditions.v1", "<\(hex)>"])
        // The app opens on the Chat page. Another page put back from a run before: its tab, which a wide
        // phone draws at the side, no tab bar.
        let field = element(app, "chat.composer")
        if !field.waitForExistence(timeout: 60), app.tab(.chat).exists { app.tab(.chat).tap() }
        XCTAssertTrue(field.waitForExistence(timeout: 30), "no composer on the Chat page")
        let words = "Does this look right?"
        field.tap()
        field.typeWhole(words)

        element(app, "chat.plus").tap()
        let camera = element(app, "chat.camera")
        XCTAssertTrue(camera.waitForExistence(timeout: 10), "no Camera in the menu")
        camera.tap()
        let shutter = element(app, "camera.shutter")
        XCTAssertTrue(shutter.waitForExistence(timeout: 30), "the composer's camera did not open")
        XCTAssertTrue(element(app, "camera.on").waitForExistence(timeout: 30), "the camera shows no picture")
        shutter.tap()
        XCTAssertTrue(element(app, "camera.added").waitForExistence(timeout: 15), "the photo was not added")
        element(app, "camera.close").tap()
        XCTAssertTrue(shutter.waitForNonExistence(timeout: 10), "the camera did not close")
        try await opensAndCloses(app, stub, thumbnail: element(app, "chat.image"), "chat") {
            (field.value as? String) == words
        }
    }

    @MainActor
    private func opensAndCloses(
        _ app: XCUIApplication, _ stub: LetterStub, thumbnail: XCUIElement, _ name: String, wordsStay: () -> Bool
    ) async throws {
        XCTAssertTrue(thumbnail.waitForExistence(timeout: 20), "the picture never reached the box")
        let viewer = element(app, "image.viewer")
        let screen = app.windows.firstMatch
        let closes: [(String, () -> Void)] = [
            ("a tap on the picture", { screen.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }),
            ("a tap beside it", { screen.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.93)).tap() }),
            ("a drag down", {
                screen.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
                    .press(forDuration: 0.05, thenDragTo: screen.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)))
            }),
        ]
        for (i, (how, close)) in closes.enumerated() {
            thumbnail.tap()
            XCTAssertTrue(viewer.waitForExistence(timeout: 10), "a tap on the thumbnail opened nothing")
            XCTAssertGreaterThan(viewer.frame.width, 300, "the picture is not shown large")
            if i == 0 { try await stub.screenshot(app, "\(name)-picture-open") }
            close()
            XCTAssertTrue(viewer.waitForNonExistence(timeout: 10), "\(how) did not close it")
            XCTAssertTrue(thumbnail.waitForExistence(timeout: 10), "\(how) took the picture out of the box")
            XCTAssertTrue(wordsStay(), "\(how) changed the words")
        }
        try await stub.screenshot(app, "\(name)-picture-closed")
    }

    private static func madeUpPicture() -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 900, height: 600)).image { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 900, height: 600))
            UIColor.white.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 300, y: 150, width: 300, height: 300))
        }
    }

    /// SpringBoard asks before the app reads what this runner copied; the app is never queried
    /// meanwhile (WalnutConnectLiveUITests says why).
    @MainActor
    private func allowPicturePaste() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            for button in [springboard.alerts.buttons["Allow Paste"], springboard.buttons["Allow Paste"]] where button.exists {
                button.tap()
                return
            }
            Thread.sleep(forTimeInterval: 0.5)
        }
    }
}
