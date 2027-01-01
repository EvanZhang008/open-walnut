import XCTest

/// EVERY FILE A MESSAGE NAMES OPENS, AND CAN BE SAVED: PDF, Office, an archive and a type no app
/// knows, beside text and a web page.
///
/// The box is `tests/ui/mid-turn-stub-server.mjs` with the files of `tests/ui/stub-files.mjs`; run
/// it with `ios-native/tests/ui/run-ui-tests.sh` and the stub (a bare `xcodebuild` skips it).
final class AnyFileUITests: XCTestCase {
    private struct FilesChat: Decodable { let conversationId: String }

    private var app: XCUIApplication?

    override func setUpWithError() throws { continueAfterFailure = false }

    override func tearDown() {
        if let app { shot(app, "final-screen") }
        app = nil
        UITestLaunch.terminate()
        super.tearDown()
    }

    @MainActor private func openChat() async throws -> XCUIApplication {
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["WALNUT_UITEST_SERVER"], let token = env["WALNUT_UITEST_TOKEN"] else {
            throw XCTSkip("run with the UI stub (run-ui-tests.sh)")
        }
        let server = UITestLaunch.pairedServer(raw)
        let stub = StormStub(base: try XCTUnwrap(URL(string: server)))
        do { _ = try await stub.call("POST", "__stub/reset") } catch {
            throw XCTSkip("\(server) is not the UI stub: \(error)")
        }
        let files = try await stub.call("POST", "__stub/files")
        let conversation = try JSONDecoder().decode(FilesChat.self, from: files).conversationId
        // As if the user had left the app in that chat (`ChatPlace`): a first launch starts on a new one.
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.activeConversation.general", conversation])
        self.app = app
        let chat = app.tab(.chat)
        XCTAssertTrue(chat.waitForExistence(timeout: 40)); chat.tap()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    @MainActor private func tapFile(_ app: XCUIApplication, _ name: String) {
        let link = app.links.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 30), "no link to \(name) in the chat")
        link.tap()
    }

    @MainActor private func done(_ app: XCUIApplication) {
        let button = app.buttons.matching(NSPredicate(format: "label == 'Done'")).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10)); button.tap()
        XCTAssertTrue(button.waitForNonExistence(timeout: 10))
    }

    /// The share sheet is up with this file in it, then closed.
    @MainActor private func shareSheet(_ app: XCUIApplication, _ name: String) {
        let sheet = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 20), "no share sheet for \(name)")
        let save = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10), "the share sheet cannot save \(name)")
        shot(app, "share-\(name)")
        let close = app.buttons.matching(NSPredicate(format: "label == 'Close' OR identifier == 'header.closeButton'")).firstMatch
        if close.exists { close.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap() }
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))
    }

    @MainActor func testDocumentsOpenAndCanBeSaved() async throws {
        let app = try await openChat()
        for name in ["plan.pdf", "minutes.docx", "seeds.xlsx", "photos.zip"] {
            tapFile(app, name)
            XCTAssertTrue(element(app, "session.file.preview").waitForExistence(timeout: 30), "\(name) did not open")
            XCTAssertFalse(app.staticTexts["Can't show this file"].exists)
            let words = ["plan.pdf": "Garden club plan", "minutes.docx": "Garden club minutes", "seeds.xlsx": "Tomato seeds"][name]
            if let words {
                let text = app.descendants(matching: .any).matching(NSPredicate(
                    format: "label CONTAINS %@ OR value CONTAINS %@", words, words)).firstMatch
                XCTAssertTrue(text.waitForExistence(timeout: 20), "\(name) shows no \(words)")
            }
            shot(app, "open-\(name)")
            // A tap on the page must not take the bar's Done and Share away.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)).tap()
            XCTAssertTrue(waitToMatch(element(app, "session.file.share"), "hittable == true", timeout: 5), "a tap on \(name) hid the bar")
            element(app, "session.file.share").tap()
            shareSheet(app, name)
            done(app)
        }
    }

    @MainActor func testAFileNoAppKnowsIsOfferedToSave() async throws {
        let app = try await openChat()
        tapFile(app, "sensor.bin")
        XCTAssertTrue(app.staticTexts["No preview for this file"].waitForExistence(timeout: 30))
        shot(app, "open-sensor.bin")
        element(app, "session.file.save").tap()
        shareSheet(app, "sensor.bin")
        done(app)
    }

    @MainActor func testTextAndAWebPageAreSharedAsTheirFiles() async throws {
        let app = try await openChat()
        for (name, words) in [("todo.txt", "water the beds"), ("page.html", "Garden club page")] {
            tapFile(app, name)
            let text = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
            XCTAssertTrue(text.waitForExistence(timeout: 30), "\(name) did not open")
            element(app, "session.file.share").tap()
            shareSheet(app, name)
            done(app)
        }
    }

    /// What an app build with no PDF viewer shows for the server's answer to it: the page view draws the PDF.
    @MainActor func testAPDFNamedAsAPageIsDrawnByThePageView() async throws {
        let app = try await openChat()
        tapFile(app, "for-older-app.pdf")
        XCTAssertTrue(element(app, "file.htmlPreview").waitForExistence(timeout: 30))
        let text = app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS 'Garden club plan' OR value CONTAINS 'Garden club plan'")).firstMatch
        let drawn = text.waitForExistence(timeout: 20)
        shot(app, "open-as-page")
        XCTAssertTrue(drawn, "the page view shows no PDF")
        done(app)
    }
}
