import XCTest

/// SAVE FOR LATER: WORDS PUT ASIDE FROM THE COMPOSER, NEVER SENT UNTIL THE PERSON SENDS THEM.
///
/// The experiment `chat_save_for_later` adds a "Save for later" capsule to a session's composer and a
/// strip above it that keeps what was put aside: a count and the first words when closed, one row per
/// message (send, edit, delete with Undo) and "Send all" when open. The box is
/// `tests/ui/mid-turn-stub-server.mjs`: its saved store for the lane session and its
/// `GET /api/v1/config`, both turned on by `POST /__stub/saved?on=1` BEFORE the launch (the app reads the
/// config when the session page appears).
///
/// The main test is one slow walk a screen recording can be read from, with a screenshot at each step.
/// What it proves is on the wire as much as on the screen: saving sends nothing (no message POST), a
/// sent saved message is a normal message POST carrying its claim, and the stub's store ends empty.
///
/// RUN IT with the stub running and WALNUT_UITEST_SERVER pointed at it (see `MidTurnQueueUITests`):
/// scripts/ios-fleet-test.sh --host __local__ ui --stub --video -- -only-testing:WalnutUITests/SavedMessagesUITests
final class SavedMessagesUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private static let sessionMessages = "/api/v1/sessions/sess-stub-lane/messages"
    private static let first = "let's recap for the interview,"
    private static let second = "then quiz me on idempotency keys"
    private static let third = "and the payments part too"
    private static let secondEdited = "then quiz me on idempotency keys and retries"

    // MARK: - The walk

    /// The strip sits right on the composer, as the approved stack design draws it: nothing but the
    /// card's own margin between them (2026-12-04: a modifier stretched it to all the room above, and
    /// its row floated mid-page, 136 pt over the box).
    @MainActor
    private func assertSitsOnComposer(_ app: XCUIApplication, _ when: String, file: StaticString = #filePath, line: UInt = #line) {
        let strip = element(app, "saved-strip")
        let field = element(app, "chat.composer")
        XCTAssertTrue(strip.waitForExistence(timeout: 10) && field.exists, "\(when): no strip or composer", file: file, line: line)
        let gap = field.frame.minY - strip.frame.maxY
        XCTAssertTrue((0...32).contains(gap), "\(when): the saved strip ends \(Int(gap)) pt above the composer's field (strip \(strip.frame), field \(field.frame))", file: file, line: line)
    }

    @MainActor
    func testSaveForLaterFromTheComposerToSendAll() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        try await stub.call("POST", "__stub/saved?on=1")
        try await stub.call("POST", "__stub/work-session?on=1")
        let app = try launchPaired()
        try openSessionPage(app)

        // 1. Words typed, then put aside: the field empties and nothing is sent.
        clearComposer(app)
        type(Self.first, into: element(app, "chat.composer"), of: app)
        let capsule = element(app, "save-for-later")
        XCTAssertTrue(capsule.waitForExistence(timeout: 30), "the Save for later capsule never appeared with words in the field")
        try await stub.screenshot(app, "saved-01-typed")
        try await beat()
        capsule.tap()
        XCTAssertTrue(waitOffScreen(capsule, timeout: 15), "the field kept its words after Save for later")
        try await expectStub("the server never kept the first saved message", timeout: 15) { try await self.savedTexts(stub).count == 1 }
        let row = element(app, "saved-strip-row")
        XCTAssertTrue(row.waitForExistence(timeout: 15), "no strip row after the first save")
        XCTAssertTrue(waitForCount(app, 1), "the strip does not count 1")
        let posts = try await lanePosts(stub)
        XCTAssertEqual(posts.count, 0, "saving for later sent a message: \(posts.map { $0.text })")
        assertSitsOnComposer(app, "one saved")
        try await stub.screenshot(app, "saved-02-one-saved")
        try await beat()

        // 2. Two more: the count follows.
        try await saveForLater(app, stub, Self.second, expecting: 2)
        try await stub.screenshot(app, "saved-03-two-saved")
        try await saveForLater(app, stub, Self.third, expecting: 3)
        let afterThree = try await lanePosts(stub)
        XCTAssertEqual(afterThree.count, 0, "saving sent a message: \(afterThree.map { $0.text })")
        assertSitsOnComposer(app, "three saved")
        try await stub.screenshot(app, "saved-04-three-saved")
        try await beat()

        // 3. Tap the row: it opens with the three messages, in full.
        dismissKeyboard(app)
        let strip = element(app, "saved-strip-row")
        waitStill(strip)
        strip.tap()
        // A loaded Mac can drop a tap that lands while the keyboard's lowering still moves the row.
        if !element(app, "saved-send-all").waitForExistence(timeout: 10), strip.exists { waitStill(strip); strip.tap() }
        XCTAssertTrue(element(app, "saved-send-all").waitForExistence(timeout: 30), "the strip did not open")
        XCTAssertTrue(waitUntil(timeout: 15) { self.rowCount(app) == 3 }, "the open strip does not list 3 rows: \(rowCount(app))")
        for (fragment, full) in [("recap for the interview,", Self.first), ("quiz me on idempotency keys", Self.second),
                                 ("payments part too", Self.third)] {
            let shown = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", fragment)).firstMatch
            XCTAssertTrue(shown.waitForExistence(timeout: 10), "\"\(fragment)\" is not listed")
            XCTAssertEqual(Self.plain(shown.label), Self.plain(full), "a row shows other words than were saved")
        }
        assertSitsOnComposer(app, "open")
        try await stub.screenshot(app, "saved-05-open")
        try await beat()

        // 4. Edit the second one in place.
        let edit = app.buttons.matching(identifier: "saved-edit").element(boundBy: 1)
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the second row has no edit button")
        waitStill(edit)
        edit.tap()
        let editor = element(app, "saved-edit-text")
        XCTAssertTrue(editor.waitForExistence(timeout: 15), "the editor did not open")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "the editor never took the keyboard")
        try await clear(editor, of: app, words: Self.second)
        editor.typeWhole(Self.secondEdited)
        try await stub.screenshot(app, "saved-06-editing")
        let save = element(app, "saved-edit-save")
        XCTAssertTrue(waitToMatch(save, "isEnabled == true"), "Save changes is not available")
        save.tap()
        XCTAssertTrue(waitOffScreen(editor, timeout: 15), "the editor stayed open after Save changes")
        try await expectStub("the stub never got the edited words", timeout: 15) { try await self.savedTexts(stub).map(Self.plain).contains(Self.plain(Self.secondEdited)) }
        let afterEdit = try await savedTexts(stub)
        XCTAssertEqual(afterEdit.count, 3, "an edit changed the number of saved messages")
        XCTAssertEqual(afterEdit.map(Self.plain)[1], Self.plain(Self.secondEdited), "the edit changed another message or its place")
        dismissKeyboard(app)
        try await stub.screenshot(app, "saved-07-edited")
        try await beat()

        // 5. Delete the third, then Undo it.
        let delete = app.buttons.matching(identifier: "saved-delete").element(boundBy: 2)
        XCTAssertTrue(delete.waitForExistence(timeout: 10), "the third row has no delete button")
        waitStill(delete)
        XCTAssertTrue(waitToMatch(delete, "isHittable == true"), "the third row's delete button is covered")
        delete.tap()
        let undo = app.buttons["saved-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "no Undo after the delete")
        XCTAssertTrue(waitForCount(app, 2), "the strip does not count 2 after the delete")
        try await expectStub("the stub still holds the deleted message", timeout: 15) { try await self.savedTexts(stub).count == 2 }
        try await stub.screenshot(app, "saved-08-deleted")
        try await beat()
        waitStill(undo)
        undo.tap()
        XCTAssertTrue(waitForCount(app, 3), "Undo did not bring the message back")
        try await expectStub("the stub never put the message back", timeout: 15) { try await self.savedTexts(stub).count == 3 }
        try await stub.screenshot(app, "saved-09-undone")
        try await beat()

        // 6. Send the first one: a normal message POST carrying its claim, and it leaves the list.
        let sendOne = app.buttons.matching(identifier: "saved-send-one").element(boundBy: 0)
        XCTAssertTrue(sendOne.waitForExistence(timeout: 10), "the first row has no send button")
        waitStill(sendOne)
        sendOne.tap()
        try await expectStub("the first message never reached the server", timeout: 30) { try await self.lanePosts(stub).count == 1 }
        let oneSent = try await lanePosts(stub)
        XCTAssertEqual(oneSent.map { Self.plain($0.text) }, [Self.plain(Self.first)], "the wrong words were sent")
        XCTAssertTrue(oneSent.allSatisfy { $0.claimed }, "the send did not carry the saved message's claim")
        XCTAssertTrue(waitForCount(app, 2), "the sent message is still counted")
        try await expectStub("the stub still holds the sent message", timeout: 15) { try await self.savedTexts(stub).count == 2 }
        try await stub.screenshot(app, "saved-10-sent-one")
        try await beat()

        // 7. Send all: the sheet lists what is left, one tap sends both, in order.
        let sendAll = element(app, "saved-send-all")
        XCTAssertTrue(waitToMatch(sendAll, "isEnabled == true"), "Send all stays off after a send")
        waitStill(sendAll)
        sendAll.tap()
        let confirm = element(app, "saved-confirm")
        XCTAssertTrue(confirm.waitForExistence(timeout: 15), "Send all did not ask first")
        XCTAssertTrue(waitUntil(timeout: 10) { self.confirmRowCount(app) == 2 }, "the confirm sheet does not list the 2 left: \(confirmRowCount(app))")
        let beforeConfirm = try await lanePosts(stub)
        XCTAssertEqual(beforeConfirm.count, 1, "Send all sent before it was confirmed")
        try await stub.screenshot(app, "saved-11-confirm")
        try await beat()
        waitStill(confirm)
        confirm.tap()
        try await expectStub("the rest never reached the server", timeout: 45) { try await self.lanePosts(stub).count == 3 }
        let all = try await lanePosts(stub)
        XCTAssertEqual(all.map { Self.plain($0.text) }, [Self.first, Self.secondEdited, Self.third].map(Self.plain),
                       "the messages did not go out in the order they were saved")
        XCTAssertTrue(all.allSatisfy { $0.claimed }, "a send did not carry its claim")
        XCTAssertTrue(waitOffScreen(element(app, "saved-strip"), timeout: 30), "the strip stayed after everything was sent")
        try await expectStub("the stub still holds saved messages", timeout: 15) { try await self.savedTexts(stub).isEmpty }
        try await stub.screenshot(app, "saved-12-all-sent")
        try await beat()
    }

    // MARK: - Off

    @MainActor
    func testNoSaveForLaterCapsuleWhileTheExperimentIsOff() async throws {
        let stub = try await stubUnderTest()
        try await stub.reset()
        // An explicit false, so a copy of an earlier run's true is replaced by the config read.
        try await stub.call("POST", "__stub/saved?on=0")
        try await stub.call("POST", "__stub/work-session?on=1")
        let app = try launchPaired()
        try openSessionPage(app)
        try await expectStub("the app never read the config", timeout: 30) { try await self.configReads(stub) > 0 }
        try await Task.sleep(for: .seconds(1))
        type("words that stay in the box", into: element(app, "chat.composer"), of: app)
        XCTAssertTrue(app.buttons["chat.send"].waitForExistence(timeout: 15), "the field with words offers no send")
        XCTAssertFalse(element(app, "save-for-later").waitForExistence(timeout: 3), "Save for later shows while the experiment is off")
        try await stub.screenshot(app, "saved-off-typed")
        // The draft outlives the run on this simulator: leave the box empty for the next test.
        clearComposer(app)
    }

    /// Empties the composer of a draft an earlier test left (drafts are kept per session).
    @MainActor
    private func clearComposer(_ app: XCUIApplication) {
        let field = element(app, "chat.composer")
        guard field.waitForExistence(timeout: 30) else { return }
        let words = (field.value as? String) ?? ""
        guard !words.isEmpty, words != field.placeholderValue else { return }
        field.tap()
        _ = app.keyboards.element.waitForExistence(timeout: 10)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: words.count + 2))
    }

    // MARK: - The stub's side

    /// The words of the saved messages the stub holds, in order.
    private func savedTexts(_ stub: StormStub) async throws -> [String] {
        let data = try await stub.call("GET", "__stub/saved")
        let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (object?["items"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }
    }

    /// The message POSTs to the lane session, in order: its words and whether it carried a saved claim.
    private func lanePosts(_ stub: StormStub) async throws -> [(text: String, claimed: Bool)] {
        try await requests(stub)
            .filter { ($0["method"] as? String) == "POST" && ($0["path"] as? String) == Self.sessionMessages }
            .map { (text: $0["text"] as? String ?? "", claimed: $0["savedClaim"] != nil) }
    }

    private func configReads(_ stub: StormStub) async throws -> Int {
        try await requests(stub).filter { ($0["method"] as? String) == "GET" && ($0["path"] as? String) == "/api/v1/config" }.count
    }

    private func requests(_ stub: StormStub) async throws -> [[String: Any]] {
        let data = try await stub.call("GET", "__stub/requests")
        return try JSONSerialization.jsonObject(with: data) as? [[String: Any]] ?? []
    }

    /// Fails with `message` unless `condition` holds within `timeout` seconds.
    private func expectStub(_ message: String, timeout: TimeInterval = 15, _ condition: () async throws -> Bool) async throws {
        let held = try await waitForStub(timeout, condition)
        XCTAssertTrue(held, message)
    }

    /// True once `condition` holds, asked of the stub every 300 ms for `timeout` seconds.
    private func waitForStub(_ timeout: TimeInterval, _ condition: () async throws -> Bool) async throws -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if try await condition() { return true }
            try await Task.sleep(for: .milliseconds(300))
        }
        return try await condition()
    }

    // MARK: - Reading and driving the page

    /// The words as the field kept them: the keyboard may capitalise the first letter and curl an apostrophe.
    private static func plain(_ text: String) -> String {
        text.replacingOccurrences(of: "\u{2019}", with: "'").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Type words, put them aside, and wait for the strip to count `expecting` messages.
    @MainActor
    private func saveForLater(_ app: XCUIApplication, _ stub: StormStub, _ words: String, expecting count: Int) async throws {
        type(words, into: element(app, "chat.composer"), of: app)
        let capsule = element(app, "save-for-later")
        XCTAssertTrue(capsule.waitForExistence(timeout: 15), "the capsule is missing for \"\(words)\"")
        try await beat(0.8)
        capsule.tap()
        XCTAssertTrue(waitOffScreen(capsule, timeout: 15), "the field kept \"\(words)\" after Save for later")
        XCTAssertTrue(waitForCount(app, count), "the strip does not count \(count)")
        try await expectStub("the stub does not hold \(count) messages", timeout: 15) { try await self.savedTexts(stub).count == count }
    }

    /// The strip's count badge reads `n`.
    @MainActor
    private func waitForCount(_ app: XCUIApplication, _ n: Int) -> Bool {
        waitToMatch(element(app, "saved-count"), NSPredicate(format: "label == %@", String(n)), timeout: 15)
    }

    @MainActor
    private func rowCount(_ app: XCUIApplication) -> Int {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", "saved-row")).count
    }

    @MainActor
    private func confirmRowCount(_ app: XCUIApplication) -> Int {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", "saved-confirm-row")).count
    }

    /// Empty the editor with delete keys; if the caret was not at its end, put it there and delete again.
    @MainActor
    private func clear(_ editor: XCUIElement, of app: XCUIApplication, words: String) async throws {
        let deletes = String(repeating: XCUIKeyboardKey.delete.rawValue, count: words.count + 4)
        editor.typeText(deletes)
        if !waitUntil(timeout: 5, { ((editor.value as? String) ?? "").isEmpty }) {
            waitStill(editor)
            editor.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.9)).tap()
            editor.typeText(deletes)
        }
        XCTAssertTrue(waitUntil(timeout: 10) { ((editor.value as? String) ?? "").isEmpty }, "the editor kept words after the delete keys")
    }

    /// A pause a recording can be read through.
    private func beat(_ seconds: Double = 1.4) async throws {
        try await Task.sleep(for: .seconds(seconds))
    }

    /// Tap the empty transcript: the page's tap-away ends editing and lowers the keyboard.
    @MainActor
    private func dismissKeyboard(_ app: XCUIApplication) {
        guard app.keyboards.firstMatch.exists else { return }
        // High on the page: above the saved strip, which a tap lower down would open.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.16)).tap()
        // An empty transcript takes no tap: put it away the way a thumb does, a drag down from there.
        if !waitUntil(timeout: 2, { !app.keyboards.firstMatch.exists }) {
            let window = app.windows.firstMatch
            let area = window.frame
            let field = element(app, "chat.composer")
            let startY = keyboardAwayDragY(app, in: area, avoiding: field, preferredY: area.minY + 0.16 * area.height)
            let origin = window.coordinate(withNormalizedOffset: .zero)
            origin.withOffset(CGVector(dx: area.midX, dy: startY))
                .press(forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: area.midX, dy: area.minY + 0.8 * area.height)))
        }
        // The stub's session has no transcript, which takes neither: the strip sits above the keyboard
        // anyway, so the walk goes on with it up.
        _ = waitUntil(timeout: 5) { !app.keyboards.firstMatch.exists }
        usleep(500_000)
    }

    /// Tasks tab, the board drawer's work task row, its session page, waiting for the composer.
    @MainActor
    private func openSessionPage(_ app: XCUIApplication) throws {
        let tasksTab = app.tab(.tasks)
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasksTab.tap()
        let scrim = element(app, "tasks.drawer.scrim")
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            menu.tap()
        }
        XCTAssertTrue(scrim.waitForExistence(timeout: 10), "the board drawer did not open")
        let row = element(app, "board.row.task-stub-work")
        XCTAssertTrue(row.waitForExistence(timeout: 45), "the board never showed the work task")
        XCTAssertTrue(waitToMatch(row, "isHittable == true", timeout: 10), "the task row never became hittable")
        row.tap()
        XCTAssertTrue(app.buttons["session.menu"].waitForExistence(timeout: 30), "the task did not open its session")
        XCTAssertTrue(element(app, "chat.composer").waitForExistence(timeout: 30), "no composer on the session page")
    }

    @MainActor
    private func type(_ text: String, into field: XCUIElement, of app: XCUIApplication) {
        XCTAssertTrue(field.waitForExistence(timeout: 30), "the composer never appeared")
        field.tap()
        if !app.keyboards.element.waitForExistence(timeout: 10) {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = app.keyboards.element.waitForExistence(timeout: 10)
        }
        field.typeText(text)
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", identifier))
            .firstMatch
    }

    private func waitUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(250_000)
        }
        return condition()
    }

    // MARK: - Pairing

    /// Paired at the stub, with the stored stream resume ids masked (see
    /// `SessionStreamStormUITests.launchPaired`).
    private func launchPaired() throws -> XCUIApplication {
        let (server, token) = try pairing()
        return UITestLaunch.launch([
            "-walnut.serverUrl", UITestLaunch.pairedServer(server), "-walnut.deviceToken", token,
            "-walnut.sessionStreamResumeIDs", "",
        ])
    }

    private func pairing() throws -> (server: String, token: String) {
        guard
            let server = ProcessInfo.processInfo.environment["WALNUT_UITEST_SERVER"],
            let token = ProcessInfo.processInfo.environment["WALNUT_UITEST_TOKEN"],
            !server.isEmpty, !token.isEmpty
        else {
            throw XCTSkip(
                "no pairing reached the test runner: run this through ios-native/tests/ui/run-ui-tests.sh "
                    + "with WALNUT_UITEST_SERVER pointed at a running tests/ui/mid-turn-stub-server.mjs"
            )
        }
        return (server, token)
    }

    private func stubUnderTest() async throws -> StormStub {
        let (server, _) = try pairing()
        guard let base = URL(string: server) else { throw XCTSkip("unusable server URL \(server)") }
        let stub = StormStub(base: base)
        do {
            _ = try await stub.call("GET", "__stub/state")
        } catch {
            throw XCTSkip("\(server) is not the UI stub (no /__stub/state: \(error)); this test never runs against a real Walnut")
        }
        return stub
    }
}
