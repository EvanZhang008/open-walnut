import XCTest

/// A task's ask that carries its thread, answered on its board row as before (server experiment
/// `ask_threads`, 2026-12-01: the `ask` item in `user_status.actions[]` gains `threadId`, the thread
/// that holds the question; the phone answers the item as it always has). Against a fixture server
/// the test runner hosts itself (`ChatPlaceFixtureServer`): one task asks one thing with two options
/// and its thread key. The row shows the question, its why, its options and its words box; a tap on
/// an option, or words typed in the box, reach the session as `Answer to "<summary>": <words>` at
/// `POST /api/v1/sessions/<id>/messages` with no thread in the body; the server then serves the task
/// as no longer asking and the card is gone.
final class AskThreadRowUITests: XCTestCase {
    private static let taskID = "task-garden-beans"
    private static let sessionID = "sess-garden-beans"
    private static let itemID = "ask:bean-trellis"
    private static let threadID = "th-5b1e0c2a9d7f4e3b8a6c1d0e"
    private static let summary = "Bamboo or metal for the bean trellis?"
    private static let why = "Bamboo is cheaper and lasts two seasons; metal lasts ten years. I recommend bamboo for this year."
    private static let messagesPath = "/api/v1/sessions/\(sessionID)/messages"

    private var fixture: ChatPlaceFixtureServer?
    /// The fixture answers on its own queue: what it holds is read and written under this lock.
    private let lock = NSLock()
    /// Bodies the app posted to the session's messages, in order.
    private var posts: [[String: Any]] = []
    /// Set once an answer came: the task is served as no longer asking.
    private var answered = false
    /// What a close left for the user, each a box of its own: the words that name its id end it and no other.
    private var held: [(hold: String, summary: String)] = []

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
        let server = try ChatPlaceFixtureServer()
        server.extraRoutes = { [weak self] method, target, body in
            guard let self else { return nil }
            let path = String(target.split(separator: "?").first ?? "")
            self.lock.lock()
            defer { self.lock.unlock() }
            switch (method, path) {
            case ("GET", "/api/v1/tasks"):
                let list: [String: Any] = ["tasks": [Self.task(asking: !self.answered, held: self.held)], "syncedAt": "2026-12-01T04:00:00.000Z"]
                return (200, list)
            case ("GET", "/api/v1/tasks/\(Self.taskID)"):
                let one: [String: Any] = ["task": Self.task(asking: !self.answered, held: self.held)]
                return (200, one)
            case ("GET", "/api/v1/focus/tasks"):
                // The board lists pinned work: the task is pinned in Focus.
                let pins: [String: Any] = [
                    "pinned_tasks": [Self.taskID], "focus_tasks": [Self.taskID], "satellite_tasks": [] as [Any],
                    "wait_tasks": [] as [Any], "custom_tier_tasks": [:] as [String: Any],
                ]
                return (200, pins)
            case ("GET", "/api/v1/focus/tiers"):
                let tiers: [String: Any] = ["tiers": [] as [Any]]
                return (200, tiers)
            case ("POST", Self.messagesPath):
                let sent = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                self.posts.append(sent)
                self.held.removeAll { $0.hold == sent["threadAsk"] as? String }
                if self.held.isEmpty { self.answered = true }
                let accepted: [String: Any] = ["messageId": "qm-garden-\(self.posts.count)"]
                return (200, accepted)
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        UITestLaunch.terminate()
        super.tearDown()
    }

    /// The task as the server sends it with `ask_threads` on (server tests/e2e/ask-threads.test.ts):
    /// asking, its `ask` item with its form, options and `threadId`; once answered, working.
    private static func task(asking: Bool, held: [(hold: String, summary: String)] = []) -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the bean bed", phase: "IN_PROGRESS")
        row["status"] = "in_progress"
        row["project"] = "Garden"
        row["session_ids"] = [sessionID]
        row["pinned"] = true
        guard asking else {
            let working: [String: Any] = ["state": "working", "now": "Ordering the trellis", "at": "2026-12-01T04:05:00.000Z"]
            row["user_status"] = working
            return row
        }
        if let first = held.first {
            row["user_status"] = [
                "state": "needs", "source": "session", "ask": first.summary, "category": "decide",
                "at": "2026-12-01T04:00:00.000Z", "checkedAt": "2026-12-01T04:00:00.000Z", "askBy": "self", "askSessionId": sessionID,
                "actions": held.map { h -> [String: Any] in
                    ["kind": "ask", "id": "ask:\(h.hold)", "summary": h.summary, "sessionId": sessionID, "hold": h.hold, "left": true, "at": "2026-12-01T04:00:00.000Z"]
                },
            ] as [String: Any]
            return row
        }
        let options: [[String: Any]] = [["id": "o1", "label": "Bamboo", "recommended": true], ["id": "o2", "label": "Metal"]]
        let form: [String: Any] = ["summary": summary, "more": why, "kind": "single", "options": options]
        let item: [String: Any] = [
            "kind": "ask", "id": itemID, "summary": summary, "detail": why, "sessionId": sessionID,
            "form": form,
            "options": options, "at": "2026-12-01T04:00:00.000Z", "threadId": threadID,
        ]
        let needs: [String: Any] = [
            "state": "needs", "source": "session", "ask": summary, "category": "decide",
            "at": "2026-12-01T04:00:00.000Z", "checkedAt": "2026-12-01T04:00:00.000Z",
            "askBy": "self", "askSessionId": sessionID, "actions": [item],
        ]
        row["user_status"] = needs
        return row
    }

    // MARK: - The two answers

    func testAnOptionAnswersTheAskAndTheCardGoes() throws {
        let app = launchOnBoard()
        let card = askCard(app)
        let option = card.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Metal")).firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the ask's options are not on its row")
        XCTAssertTrue(card.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Bamboo")).firstMatch.waitForExistence(timeout: 10),
                      "the ask's first option is not on its row")
        if !option.isHittable { revealInList(app, option) }
        shot(app, "1-option-before-tap")
        option.tap()

        let sent = try waitForPost()
        XCTAssertEqual(sent["text"] as? String, #"Answer to "Bamboo or metal for the bean trellis?": Metal"#)
        XCTAssertNil(sent["threadId"], "the answer carried the thread: \(sent)")
        assertCardGone(app, step: "2-option-after-fold")
    }

    func testWordsTypedInTheBoxAnswerTheAsk() throws {
        let app = launchOnBoard()
        let card = askCard(app)
        let field = element(app, "action.reply.\(Self.itemID).input")
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the ask's words box is not on its row")
        if !field.isHittable { revealInList(app, card) }
        shot(app, "3-words-before-typing")
        focus(field, app)
        clear(field)
        let words = "Bamboo now, metal next spring"
        field.typeText(words)
        XCTAssertTrue(waitForValue(field, words), "the box does not hold the words typed")
        let send = element(app, "action.reply.\(Self.itemID).send")
        XCTAssertTrue(waitToMatch(send, "isEnabled == true"), "Send never turned on")
        waitStill(send)
        shot(app, "4-words-before-send")
        send.tap()

        let sent = try waitForPost()
        XCTAssertEqual(sent["text"] as? String, #"Answer to "Bamboo or metal for the bean trellis?": Bamboo now, metal next spring"#)
        XCTAssertNil(sent["threadId"], "the answer carried the thread: \(sent)")
        assertCardGone(app, step: "5-words-after-fold")
    }

    /// Words typed, then an option pressed: one answer with both.
    func testAnOptionTakesTheWordsTypedInTheBox() throws {
        let app = launchOnBoard()
        let card = askCard(app)
        let field = element(app, "action.reply.\(Self.itemID).input")
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the ask's words box is not on its row")
        if !field.isHittable { revealInList(app, card) }
        focus(field, app)
        clear(field)
        field.typeText("only by the north wall")
        XCTAssertTrue(waitForValue(field, "only by the north wall"), "the box does not hold the words typed")
        let option = card.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Metal")).firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the ask's options are not on its row")
        if !option.isHittable { revealInList(app, option) }
        shot(app, "6-words-then-option")
        option.tap()

        let sent = try waitForPost()
        XCTAssertEqual(sent["text"] as? String, #"Answer to "Bamboo or metal for the bean trellis?": Metal. only by the north wall"#)
        assertCardGone(app, step: "7-words-then-option-after-fold")
    }

    /// Two things a close left: the words in one's box name it, and end it alone; the other still waits, and is answered by its own.
    func testWordsInTheBoxOfAThingACloseLeftNameItAndEndItAlone() throws {
        let soil = (hold: "hold-0a1b2c3d4e5f", summary: "Is the new soil deep enough?"), hose = (hold: "hold-5f4e3d2c1b0a", summary: "Who winds up the hose?")
        lock.withLock { held = [soil, hose] }
        let app = launchOnBoard()
        XCTAssertTrue(element(app, "board.row.actions.\(Self.taskID)").waitForExistence(timeout: 45), "the task's row shows no ask card")
        let next = element(app, "action.page.next.\(Self.taskID)")
        XCTAssertTrue(next.waitForExistence(timeout: 10), "the two things are not two pages")
        if !next.isHittable { revealInList(app, next) }
        next.tap()
        for (n, one) in [hose, soil].enumerated() {
            XCTAssertTrue(element(app, "action.summary.ask:\(one.hold)").waitForExistence(timeout: 10), "\(one.summary) has no box")
            let field = element(app, "action.reply.ask:\(one.hold).input")
            XCTAssertTrue(field.waitForExistence(timeout: 10), "\(one.summary) has no words box")
            if !field.isHittable { revealInList(app, field) }
            focus(field, app)
            clear(field)
            field.typeWhole("Yes, as it is")
            let send = element(app, "action.reply.ask:\(one.hold).send")
            XCTAssertTrue(waitToMatch(send, "isEnabled == true"), "Send never turned on")
            waitStill(send)
            shot(app, "\(8 + n)-left-thing-\(n + 1)-before-send")
            send.tap()
            XCTAssertTrue(waitUntil(timeout: 20) { self.lock.withLock { self.posts.count == n + 1 } }, "the words did not go once")
            let sent = try XCTUnwrap(lock.withLock { posts.last })
            XCTAssertEqual(sent["threadAsk"] as? String, one.hold, "the words do not name the thing they answer: \(sent)")
            XCTAssertNil(sent["threadId"], "the words name a thread: \(sent)")
            XCTAssertEqual(lock.withLock { held.map(\.hold) }, n == 0 ? [soil.hold] : [], "the words ended another thing")
            if n == 0 {
                XCTAssertTrue(waitUntil(timeout: 15) { self.fixture?.taskEventsConnected == true }, "no task feed")
                XCTAssertTrue(fixture?.publishTask(Self.task(asking: true, held: [soil])) == true)
                // Its page folds to what was said, and the arrows move with it.
                XCTAssertTrue(element(app, "action.answered.ask:\(one.hold)").waitForExistence(timeout: 10), "\(one.summary) does not say it was answered")
                let back = element(app, "action.page.prev.\(Self.taskID)")
                waitStill(back)
                XCTAssertTrue(back.exists, "no way back to the thing left")
                back.tap()
            }
        }
        XCTAssertTrue(waitOffScreen(element(app, "board.row.actions.\(Self.taskID)"), timeout: 10), "a card stayed with nothing left to answer")
    }

    // MARK: - Shared steps

    /// Paired to the fixture, on the Tasks board with every task shown.
    private func launchOnBoard() -> XCUIApplication {
        let app = UITestLaunch.launch(["-walnut.serverUrl", fixture?.url ?? "", "-walnut.deviceToken", "chat-place-fixture"])
        app.pairIfAsked("chat-place-fixture")
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 60), "the tab bar never appeared")
        tasks.tap()
        if !element(app, "board.chip.all").waitForExistence(timeout: 5) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10), "no board button on the Tasks page")
            menu.tap()
        }
        let all = element(app, "board.chip.all")
        XCTAssertTrue(all.waitForExistence(timeout: 45), "the board's chip rail never appeared")
        all.tap()
        return app
    }

    /// The row's ask card, with its question and its why shown whole.
    private func askCard(_ app: XCUIApplication) -> XCUIElement {
        let card = element(app, "board.row.actions.\(Self.taskID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "the task's row shows no ask card")
        let summary = element(app, "action.summary.\(Self.itemID)")
        XCTAssertTrue(summary.waitForExistence(timeout: 10), "the ask's question is not on its row")
        XCTAssertTrue(waitForLabelMatching(summary) { $0.contains("Bamboo or metal for the bean trellis") }, "the question reads: \(summary.label)")
        let detail = element(app, "action.detail.\(Self.itemID)")
        XCTAssertTrue(detail.waitForExistence(timeout: 10), "the ask's why is not on its row")
        XCTAssertTrue(waitForLabelMatching(detail) { $0.hasPrefix("Bamboo is cheaper") }, "the why reads: \(detail.label)")
        XCTAssertTrue(card.staticTexts["Ask"].waitForExistence(timeout: 5), "the item is not labelled as an ask")
        return card
    }

    /// The session's message, once it came.
    private func waitForPost() throws -> [String: Any] {
        XCTAssertTrue(waitUntil(timeout: 20) { self.lock.withLock { !self.posts.isEmpty } },
                      "nothing was posted to \(Self.messagesPath)")
        return try XCTUnwrap(lock.withLock { posts.first })
    }

    /// The card left the row at the answer and stays gone once the server serves the task as no
    /// longer asking (pushed on the task feed, as the server does); the row itself stays.
    private func assertCardGone(_ app: XCUIApplication, step: String) {
        let card = element(app, "board.row.actions.\(Self.taskID)")
        XCTAssertTrue(waitOffScreen(card, timeout: 10), "the answered ask's card stayed on its row")
        let server = fixture
        if waitUntil(timeout: 15, { server?.taskEventsConnected == true }) {
            XCTAssertTrue(server?.publishTask(Self.task(asking: false)) == true, "the task feed closed before the push")
        } else {
            // No feed open: a pull reads the task list again, which serves it answered too.
            app.swipeDown()
        }
        XCTAssertTrue(element(app, "board.row.\(Self.taskID)").waitForExistence(timeout: 15), "the task's row left the board")
        // Long enough for the push or the read to land and redraw the row.
        XCTAssertFalse(waitUntil(timeout: 4) { card.exists && !card.frame.isEmpty }, "the card came back after the server's answer")
        XCTAssertFalse(element(app, "action.folded.\(Self.taskID)").exists, "the card stayed as a folded line")
        XCTAssertEqual(lock.withLock { posts.count }, 1, "the answer went more than once")
        shot(app, step)
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id)).firstMatch
    }

    private func focus(_ field: XCUIElement, _ app: XCUIApplication) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        if !app.keyboards.element.waitForExistence(timeout: 10) {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 10), "the keyboard never came up")
        }
    }

    /// A box keeps its draft across launches: start from an empty one.
    private func clear(_ field: XCUIElement) {
        let words = (field.value as? String) ?? ""
        guard !words.isEmpty else { return }
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: words.count + 2))
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return condition()
    }
}
