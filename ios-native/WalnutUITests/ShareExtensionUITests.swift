import XCTest

/// Sharing to Walnut from another app, the way a person does it: Photos, a picture, Share,
/// Walnut in the share sheet, then the Share extension's own sheet (to the CEO by default, or a
/// task picked in its list, with typed and dictated words), against a real Walnut server
/// (ios-native/tests/ui/share-server.ts: mock CLI, throwaway home, a proxy that records each
/// send and stands in for the speech engine). Run through ios-native/tests/ui/run-share-ui.sh.
///
/// The dictation is the silent test take (`ShareDebug`): no microphone opens and nothing plays
/// on the Mac the Simulator runs on; the take's audio still goes to `/stt/transcribe`.
final class ShareExtensionUITests: XCTestCase {
    struct Config: Decodable { let token: String; let taskId: String; let taskTitle: String; let words: String }
    struct Send: Decodable {
        let n: Int
        let to: String
        let text: String
        let images: Int
        let userUuid: String
        let resend: String?
        let status: Int?
        let dropped: Bool
        let answer: Answer?
        struct Answer: Decodable { let sessionId: String? }
    }
    struct State: Decodable { let sends: [Send] }
    struct Rows: Decodable { let user: Int; let withPictures: Int }

    private var server = ""
    private var config: Config!
    private var shot = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        let raw = ProcessInfo.processInfo.environment["WALNUT_UITEST_SHARE_SERVER"] ?? "http://127.0.0.1:38841"
        server = UITestLaunch.pairedServer(raw)
        guard let data = http("GET", "config"), let parsed = try? JSONDecoder().decode(Config.self, from: data) else {
            throw XCTSkip("no share harness at \(server): run ios-native/tests/ui/run-share-ui.sh")
        }
        config = parsed
        _ = http("POST", "offline?on=0")
    }

    func testShareFromPhotosToTheCeoToATaskAndWhileWalnutIsAway() throws {
        // Photos is an app the OS launched, and Walnut's extension and app come up from its share
        // sheet with no launch arguments: they run on whatever server this simulator is paired to.
        // `UITestLaunchRatchetTests` requires this gate around every such attach (the name is a
        // literal on purpose, for that text-reading ratchet). run-share-ui.sh sets it, paired to
        // its throwaway harness.
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH"] == "1",
            """
            skipped: this test drives Photos, an app the OS launched, whose share sheet brings up \
            Walnut's extension unpinned. Run it through ios-native/tests/ui/run-share-ui.sh, which \
            pairs the simulator to a throwaway harness and sets WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH=1.
            """
        )
        // The app pairs once: it hands its pairing to its extensions (ExtensionPairing).
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, server,
            "-walnut.deviceToken", config.token,
            "-walnut.share.silentDictation", "YES",
        ])
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        sleep(4)
        XCUIDevice.shared.press(.home)

        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")

        // 1. One picture to the CEO, with typed and dictated words.
        openNewestPhoto(photos)
        snap("photo-open")
        openWalnut(in: photos)
        let recipient = element(photos, "share.recipient")
        XCTAssertTrue(recipient.waitForExistence(timeout: 20), "the Share extension's sheet did not open")
        XCTAssertTrue(waitForLabelMatching(recipient) { $0.contains("CEO") }, "a share goes to the CEO unless the person picks: \(recipient.label)")
        XCTAssertTrue(element(photos, "share.image.0").exists, "the shared picture is not on the sheet")
        snap("sheet-to-ceo")
        let message = field(photos)
        message.tap()
        message.typeWhole("Which shelf labels go with this photo?")
        XCTAssertTrue(waitForValue(message, "Which shelf labels go with this photo?"))
        let mic = element(photos, "share.mic")
        mic.tap()
        XCTAssertTrue(element(photos, "share.recording").waitForExistence(timeout: 10), "the mic did not start")
        sleep(2)
        snap("dictating")
        mic.tap()
        let dictated = "Which shelf labels go with this photo? \(config.words)"
        XCTAssertTrue(waitForValue(message, dictated, timeout: 30), "the dictated words were not added: \(message.value ?? "")")
        snap("dictated")
        let sends0 = state().count
        element(photos, "share.send").tap()
        XCTAssertTrue(waitSentOrClosed(photos), "no Sent")
        snap("sent-to-ceo")
        let first = try XCTUnwrap(waitSends(sends0 + 1).last)
        XCTAssertEqual(first.to, "ceo")
        XCTAssertEqual(first.images, 1)
        XCTAssertEqual(first.text, dictated)
        XCTAssertEqual(first.status, 200)
        if let session = first.answer?.sessionId {
            let rows = waitRows(session, "long weekend")
            XCTAssertEqual(rows?.user, 1, "the CEO chat got the message \(rows?.user ?? -1) times")
            XCTAssertEqual(rows?.withPictures, 1, "the CEO chat's message names no picture")
        } else {
            XCTFail("the send named no session")
        }
        XCTAssertTrue(element(photos, "share.sent").waitForNonExistence(timeout: 10), "the sheet did not close after Sent")

        // 2. Two pictures to a task the person picks, by search.
        let picked = selectPhotos(photos, count: 2)
        openWalnut(in: photos)
        XCTAssertTrue(element(photos, "share.recipient").waitForExistence(timeout: 20))
        element(photos, "share.recipient").tap()
        let search = photos.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10), "the list of who to send to did not open")
        snap("picker")
        let row = element(photos, "share.picker.row.\(config.taskId)")
        if !row.waitForExistence(timeout: 5) {
            search.tap()
            search.typeWhole("groceries")
        }
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the task is not in the list")
        snap("picker-found")
        row.tap()
        XCTAssertTrue(waitToMatch(element(photos, "share.recipient"), NSPredicate(format: "label CONTAINS %@", config.taskTitle)), "the pick did not stick")
        let words = field(photos)
        words.tap()
        words.typeWhole("Recipes for these")
        XCTAssertTrue(waitForValue(words, "Recipes for these"))
        snap("sheet-to-task")
        let sends1 = state().count
        element(photos, "share.send").tap()
        XCTAssertTrue(waitSentOrClosed(photos), "no Sent")
        let second = try XCTUnwrap(waitSends(sends1 + 1).last)
        XCTAssertEqual(second.to, config.taskId)
        XCTAssertEqual(second.images, picked)
        XCTAssertEqual(second.text, "Recipes for these")
        XCTAssertEqual(second.status, 200)
        XCTAssertTrue(element(photos, "share.sent").waitForNonExistence(timeout: 10))

        // 3. Walnut away: the share is kept on the phone, and the app sends it when it opens.
        _ = http("POST", "offline?on=1")
        openNewestPhoto(photos)
        openWalnut(in: photos)
        let away = field(photos)
        XCTAssertTrue(away.waitForExistence(timeout: 20))
        away.tap()
        away.typeWhole("Sent while away")
        XCTAssertTrue(waitForValue(away, "Sent while away"))
        element(photos, "share.send").tap()
        XCTAssertTrue(element(photos, "share.kept").waitForExistence(timeout: 60), "no Kept while Walnut was away")
        snap("kept")
        element(photos, "share.done").tap()
        let dropped = try XCTUnwrap(state().last)
        XCTAssertTrue(dropped.dropped)
        XCTAssertEqual(dropped.text, "Sent while away")
        _ = http("POST", "offline?on=0")
        let before = state().count
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        let later = try XCTUnwrap(waitSends(before + 1, timeout: 60).last, "the app did not send the kept share")
        XCTAssertEqual(later.userUuid, dropped.userUuid, "the app's send is the kept share, under its own id")
        XCTAssertEqual(later.resend, "auto")
        XCTAssertEqual(later.status, 200)
        XCTAssertEqual(later.images, 1)
        snap("app-sent-kept")
    }

    // MARK: - Photos

    /// The library's pictures (Photos labels each "Photo, <date>"), oldest first.
    private func cells(_ photos: XCUIApplication) -> XCUIElementQuery {
        photos.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info' AND label BEGINSWITH 'Photo'"))
    }

    /// The library on screen, scrolled to its newest pictures: Photos started afresh, past its
    /// first-run sheet.
    private func backToLibrary(_ photos: XCUIApplication) {
        photos.terminate()
        photos.launch()
        let welcome = photos.buttons["Continue"]
        if welcome.waitForExistence(timeout: 3) { welcome.tap(); sleep(1) }
        XCTAssertTrue(cells(photos).firstMatch.waitForExistence(timeout: 20), "Photos shows no picture")
        sleep(1)
    }

    /// A tap at a picture's centre: the grid's newest row sits under Photos' translucent tab bar,
    /// which XCUITest counts as covering it.
    private func tapPhoto(_ photo: XCUIElement) {
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
    }

    /// The newest picture: the one the run added last (run-share-ui.sh), at the end of the grid.
    private func openNewestPhoto(_ photos: XCUIApplication) {
        backToLibrary(photos)
        let all = cells(photos)
        tapPhoto(all.element(boundBy: all.count - 1))
        sleep(1)
    }

    /// Select mode in the library: the newest `count` pictures. Returns how many it chose.
    private func selectPhotos(_ photos: XCUIApplication, count: Int) -> Int {
        backToLibrary(photos)
        let select = photos.buttons["Select"]
        XCTAssertTrue(select.waitForExistence(timeout: 10), "no Select in Photos")
        select.tap()
        sleep(1)
        let all = cells(photos)
        let n = all.count
        for i in 0..<min(count, n) { tapPhoto(all.element(boundBy: n - 1 - i)) }
        snap("photos-selected")
        return min(count, n)
    }

    /// Share, then Walnut in the share sheet's row of apps (or under More).
    private func openWalnut(in photos: XCUIApplication) {
        let share = photos.buttons["Share"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 10), "no Share button")
        share.tap()
        let walnut = photos.descendants(matching: .any).matching(NSPredicate(format: "label == 'Walnut'")).firstMatch
        if !walnut.waitForExistence(timeout: 8) {
            let apps = photos.collectionViews.firstMatch
            for _ in 0..<4 where !walnut.exists { apps.swipeLeft(); sleep(1) }
        }
        if !walnut.exists, photos.buttons["More"].exists { photos.buttons["More"].tap() }
        snap("share-sheet")
        XCTAssertTrue(walnut.waitForExistence(timeout: 10), "Walnut is not in the share sheet")
        walnut.tap()
    }

    // MARK: - The extension's sheet

    private func element(_ photos: XCUIApplication, _ id: String) -> XCUIElement {
        photos.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Sent shows for under a second before the sheet closes itself, which a slow accessibility
    /// read of Photos can miss: Sent on screen, or the sheet gone (the harness then shows the send).
    private func waitSentOrClosed(_ photos: XCUIApplication, timeout: TimeInterval = 30) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            if element(photos, "share.sent").exists || !element(photos, "share.send").exists { return true }
            usleep(200_000)
        } while Date() < end
        return false
    }

    private func field(_ photos: XCUIApplication) -> XCUIElement {
        let text = photos.textViews.matching(identifier: "share.message").firstMatch
        return text.exists ? text : photos.textFields.matching(identifier: "share.message").firstMatch
    }

    private func snap(_ name: String) {
        shot += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = String(format: "frame-%02d-%@", shot, name)
        a.lifetime = .keepAlways
        add(a)
    }

    // MARK: - The harness

    @discardableResult
    private func http(_ method: String, _ path: String) -> Data? {
        guard let url = URL(string: "\(server)/__uitest/\(path)") else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = method
        var out: Data?
        let done = expectation(description: path)
        URLSession(configuration: .ephemeral).dataTask(with: req) { data, _, _ in out = data; done.fulfill() }.resume()
        wait(for: [done], timeout: 20)
        return out
    }

    private func state() -> [Send] {
        guard let data = http("GET", "state"), let s = try? JSONDecoder().decode(State.self, from: data) else { return [] }
        return s.sends
    }

    private func waitSends(_ count: Int, timeout: TimeInterval = 30) -> [Send] {
        let end = Date().addingTimeInterval(timeout)
        var seen = state()
        while (seen.count < count || seen.last?.status == nil && seen.last?.dropped == false) && Date() < end {
            sleep(1)
            seen = state()
        }
        return seen
    }

    private func waitRows(_ session: String, _ text: String) -> Rows? {
        let q = text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let end = Date().addingTimeInterval(30)
        var rows: Rows?
        repeat {
            if let data = http("GET", "rows?session=\(session)&text=\(q)") { rows = try? JSONDecoder().decode(Rows.self, from: data) }
            if (rows?.user ?? 0) > 0 { return rows }
            sleep(1)
        } while Date() < end
        return rows
    }
}
