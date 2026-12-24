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
        let app = try launchPaired()
        XCTAssertTrue(app.tab(.chat).waitForExistence(timeout: 60), "the tab bar never appeared")
        app.tab(.chat).tap()
        let field = element(app, "chat.composer")
        XCTAssertTrue(field.waitForExistence(timeout: 30), "no composer on the Chat tab")
        let words = "Does this look right?"
        field.tap()
        field.typeText(words)

        element(app, "chat.plus").tap()
        let photos = element(app, "chat.photo")
        XCTAssertTrue(photos.waitForExistence(timeout: 10), "no Photos in the menu")
        photos.tap()
        let cell = app.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info'")).firstMatch
        XCTAssertTrue(cell.waitForExistence(timeout: 30), "the photo picker shows no picture")
        waitStill(cell)
        cell.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        // By its identifier: the composer's own `+`, behind the picker, is labelled "Add" too.
        let done = app.buttons.matching(identifier: "Add").firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "no Add in the photo picker")
        // The picker is another process's page: one press of it was lost on CI (2026-12-24), so by its
        // place once it holds still, and again while the picker stays up.
        for _ in 0..<4 where done.exists {
            waitStill(done)
            done.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if done.waitForNonExistence(timeout: 6) { break }
        }
        XCTAssertFalse(done.exists, "the photo picker never closed")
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
