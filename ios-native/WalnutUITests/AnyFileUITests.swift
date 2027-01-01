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
        // The dimmed page above the sheet, under the status bar (which takes a tap for itself).
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        if !sheet.waitForNonExistence(timeout: 5) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.59))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        }
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10), "the share sheet of \(name) does not close")
    }

    /// Letters are on the page: the viewer names a page's text before it has painted it, so the
    /// picture is read. `band` is the part of the screen that holds only the page.
    @MainActor private func paints(_ app: XCUIApplication, band: ClosedRange<Double>, timeout: TimeInterval = 20) async -> Bool {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            if let image = app.screenshot().image.cgImage, Self.darkPixels(image, band: band) > 150 { return true }
            try? await Task.sleep(for: .milliseconds(500))
        } while Date() < end
        return false
    }

    private static func darkPixels(_ image: CGImage, band: ClosedRange<Double>) -> Int {
        let width = image.width, height = image.height
        var gray = [UInt8](repeating: 255, count: width * height)
        let drawn = gray.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                          bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return 0 }
        let rows = Int(band.lowerBound * Double(height)) * width ..< Int(band.upperBound * Double(height)) * width
        return gray[rows].lazy.filter { $0 < 90 }.count
    }

    /// Opens in the system's viewer, paints its page, and goes to the share sheet with its bar still there.
    @MainActor private func opensAndShares(_ name: String) async throws {
        let app = try await openChat()
        tapFile(app, name)
        XCTAssertTrue(element(app, "session.file.preview").waitForExistence(timeout: 30), "\(name) did not open")
        let painted = await paints(app, band: 0.22 ... 0.9)
        shot(app, "open-\(name)")
        XCTAssertTrue(painted, "\(name) shows an empty page")
        // A tap on the page must not take the bar's Done and Share away.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)).tap()
        XCTAssertTrue(waitToMatch(element(app, "session.file.share"), "hittable == true", timeout: 5), "a tap on \(name) hid the bar")
        element(app, "session.file.share").tap()
        shareSheet(app, name)
        done(app)
    }

    @MainActor func testAPDFOpensAndCanBeSaved() async throws { try await opensAndShares("plan.pdf") }
    @MainActor func testAWordFileOpensAndCanBeSaved() async throws { try await opensAndShares("minutes.docx") }
    @MainActor func testASpreadsheetOpensAndCanBeSaved() async throws { try await opensAndShares("seeds.xlsx") }
    @MainActor func testAnArchiveOpensAndCanBeSaved() async throws { try await opensAndShares("photos.zip") }
    /// The system knows this ending and shows its name and size.
    @MainActor func testABinaryFileOpensAndCanBeSaved() async throws { try await opensAndShares("sensor.bin") }

    @MainActor func testAFileNoAppKnowsIsOfferedToSave() async throws {
        let app = try await openChat()
        tapFile(app, "readings.rec9")
        let offered = app.staticTexts["No preview for this file"].waitForExistence(timeout: 30)
        shot(app, "open-readings.rec9")
        XCTAssertTrue(offered)
        element(app, "session.file.save").tap()
        shareSheet(app, "readings.rec9")
        done(app)
    }

    @MainActor private func readsAndShares(_ name: String, _ words: String) async throws {
        let app = try await openChat()
        tapFile(app, name)
        let text = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 30), "\(name) did not open")
        element(app, "session.file.share").tap()
        shareSheet(app, name)
        done(app)
    }

    @MainActor func testATextFileIsSharedAsItsFile() async throws { try await readsAndShares("todo.txt", "water the beds") }
    @MainActor func testAWebPageIsSharedAsItsFile() async throws { try await readsAndShares("page.html", "Garden club page") }

    /// A note's only line names the file, so a tap on that line is a tap on the name.
    @MainActor private func openFileOfNote(_ note: String, _ name: String) async throws -> XCUIApplication {
        let app = try await openChat()
        app.tab(.notes).tap()
        let row = app.staticTexts[note]
        XCTAssertTrue(row.waitForExistence(timeout: 30), "\(note) is not in the Notes list"); row.tap()
        let editor = element(app, "note.editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "the note did not open")
        XCTAssertTrue(waitToMatch(editor, "hittable == true", timeout: 10))
        shot(app, "note-\(name)")
        editor.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 50, dy: 26)).tap()
        return app
    }

    @MainActor private func opensFromANote(_ note: String, _ name: String, paints band: ClosedRange<Double>) async throws {
        let app = try await openFileOfNote(note, name)
        XCTAssertTrue(element(app, "session.file.preview").waitForExistence(timeout: 30), "\(name) did not open from the note")
        let painted = await paints(app, band: band)
        shot(app, "note-open-\(name)")
        XCTAssertTrue(painted, "\(name) shows an empty page")
        element(app, "session.file.share").tap()
        shareSheet(app, name)
        done(app)
    }

    @MainActor func testARecordingInANoteOpensAndCanBeSaved() async throws {
        let app = try await openFileOfNote("Oven bell", "bell.wav")
        XCTAssertTrue(element(app, "session.media.player").waitForExistence(timeout: 30), "bell.wav did not open from the note")
        XCTAssertTrue(app.staticTexts["Preparing media\u{2026}"].waitForNonExistence(timeout: 30))
        shot(app, "note-open-bell.wav")
        XCTAssertTrue(app.buttons["Play"].firstMatch.exists || app.buttons["Play/Pause"].firstMatch.exists, "no play button for bell.wav")
        element(app, "session.media.share").tap()
        shareSheet(app, "bell.wav")
        // A file the player refuses takes the player away.
        XCTAssertTrue(element(app, "session.media.player").exists)
        XCTAssertFalse(element(app, "session.media.retry").exists)
        done(app)
    }
    @MainActor func testAPDFInANoteOpensAndCanBeSaved() async throws {
        try await opensFromANote("Club plan", "plan.pdf", paints: 0.22 ... 0.9)
    }
    @MainActor func testATextInANoteOpensAndCanBeSaved() async throws {
        try await opensFromANote("Watering list", "todo.txt", paints: 0.14 ... 0.9)
    }

    /// What an app build with no PDF viewer shows for the server's answer to it: the page view draws the PDF.
    @MainActor func testAPDFNamedAsAPageIsDrawnByThePageView() async throws {
        let app = try await openChat()
        tapFile(app, "for-older-app.pdf")
        XCTAssertTrue(element(app, "file.htmlPreview").waitForExistence(timeout: 30))
        // Where the words are on the page: under its "1 of 1" badge, above the spinner of a page that loads.
        let painted = await paints(app, band: 0.24 ... 0.45, timeout: 40)
        shot(app, "open-as-page")
        XCTAssertTrue(painted, "the page view shows an empty page")
        done(app)
    }
}
