import XCTest

/// A thread card shows the session's reply for that thread while it is being written (experiment
/// threads_card_stream, 2026-12-05): the words come in the box of his question as the deltas land,
/// "Writing..." under them, the card's opening line never drawn; once the turn ended and the stored
/// answer is read, that answer takes the words' place in the same box, drawn once.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data). The task is in Threads only, so its session page is its Threads view, which holds the
/// session's stream; the test pushes the stream's frames itself (`publishSessionFrame`) and then
/// says the node's threads changed on the events feed (`threads-changed`), as the server does.
final class ThreadCardStreamUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let threadID = "th-7d0000c1"
    private static let questionID = "tm-c1a1"

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let askedAt = iso(3)

    /// The reply as the session writes it: the opening line, the words in four deltas (a list among
    /// them), and the end line the server reads the card from.
    private static let openLine = "<walnut-card open=\"\(threadID)\"/>\n"
    private static let chunks = [
        "The raised bed takes about 40 cm of soil, so plan for roughly 0.5 cubic metres. ",
        "You will want three layers:\n\n- **Base:** coarse compost to hold water.\n",
        "- **Middle:** a loam and compost mix.\n- **Top:** fine topsoil for the seeds.\n",
        "\nThe garden centre delivers on Thursdays.",
    ]
    private static let endLine = "\n<walnut-card thread=\"\(threadID)\" state=\"answered\" latest=\"Soil for the raised bed\"/>"
    /// The words the server stores as the answer: the reply between the two lines, trimmed.
    private static let words = chunks.joined().trimmingCharacters(in: .whitespacesAndNewlines)
    /// In the first chunk only: counts how many times the reply is drawn.
    private static let firstPhrase = "roughly 0.5 cubic metres"
    /// In the second chunk only: the words grew.
    private static let secondPhrase = "coarse compost to hold water"

    /// What the fixture serves: the session running or not, and whether the answer is stored.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var _running = false
        private var _answeredAt: String?
        var running: Bool {
            get { lock.lock(); defer { lock.unlock() }; return _running }
            set { lock.lock(); _running = newValue; lock.unlock() }
        }
        var answeredAt: String? {
            get { lock.lock(); defer { lock.unlock() }; return _answeredAt }
            set { lock.lock(); _answeredAt = newValue; lock.unlock() }
        }
    }

    // MARK: - The fixture

    /// One open thread: his question, no answer yet; once stored, the answer under it and the
    /// session's turn end counted in `cards_read`.
    private func thread() -> [String: Any] {
        var question: [String: Any] = ["id": Self.questionID, "at": Self.askedAt,
                                       "text": "How much soil do I need for the new raised bed?", "via": "chat"]
        var t: [String: Any] = [
            "id": Self.threadID, "title": "Soil for the raised bed", "state": "working",
            "createdAt": Self.askedAt, "updatedAt": Self.askedAt, "shown": true, "counted": true,
        ]
        if let at = state.answeredAt {
            question["answer"] = ["text": Self.words, "at": at]
            t["state"] = "answered"
            t["updatedAt"] = at
            t["cards_read"] = [Self.sessionID: 1]
        }
        t["messages"] = [question]
        return t
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the vegetable garden", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    private func startFixture(stream: Bool) throws {
        let server = try ChatPlaceFixtureServer()
        let state = self.state
        server.extraRoutes = { [weak self] method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_close_motion": true, "threads_card_stream": stream,
                ]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                return (200, ["threads": [self?.thread() ?? [:]], "closed_count": 0, "shown_count": 1])
            case ("GET", "\(task)/threads/\(Self.threadID)"):
                return (200, ["task_id": Self.taskID, "thread": self?.thread() ?? [:]])
            case ("GET", "/api/v1/sessions/\(Self.sessionID)"):
                // The record says running while the turn runs, so a detail read mid-turn never ends it.
                let status = state.running ? "running" : "idle"
                return (200, ["session": [
                    "claudeSessionId": Self.sessionID, "taskId": Self.taskID, "title": "Plan the vegetable garden",
                    "process_status": status, "host": "", "startedAt": Self.askedAt, "lastActiveAt": Self.askedAt,
                    "messageCount": 2,
                ], "pendingPermissions": [] as [Any]])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launchPaired() throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.threadID)"])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func inside(_ card: XCUIElement, _ id: String) -> XCUIElementQuery {
        card.descendants(matching: .any).matching(identifier: id)
    }

    private func labelled(_ root: XCUIElement, containing text: String) -> XCUIElementQuery {
        root.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text))
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func poll(_ seconds: TimeInterval, _ ok: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if ok() { return true }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return ok()
    }

    /// One frame on the session's stream; fails the test when the stream is not open.
    private func push(_ event: String, _ data: [String: Any] = [:], _ line: UInt = #line) throws {
        let sent = try XCTUnwrap(fixture).publishSessionFrame(event, data: data, session: Self.sessionID)
        XCTAssertTrue(sent, "the session's stream is not open for \(event)", line: line)
    }

    /// The card drawn as boxes with his question waiting, and the session's stream open; then the
    /// stream's attach (a snapshot of a session between turns) and a turn that starts.
    private func openCardAndStartTurn(_ app: XCUIApplication) throws -> XCUIElement {
        let card = element(app, "org.thread.\(Self.threadID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the thread")
        XCTAssertTrue(poll(15) { inside(card, "org.thread.box.bubble").count == 1 }, "the card is not drawn as boxes with his question")
        XCTAssertTrue(poll(15) { inside(card, "org.thread.box.noAnswer").count == 1 }, "his question is not drawn waiting")
        let server = try XCTUnwrap(fixture)
        XCTAssertTrue(poll(30) { server.sessionStreamConnected(Self.sessionID) }, "the session's stream never opened")
        try push("snapshot", ["blocks": [] as [Any], "isStreaming": false, "completedLen": 0, "processStatus": "idle"])
        state.running = true
        try push("status", ["processStatus": "running"])
        try push("turn-start")
        return card
    }

    // MARK: - The tests

    func testCardShowsTheReplyWhileWrittenThenTheStoredAnswerOnce() throws {
        try startFixture(stream: true)
        let app = try launchPaired()
        let card = try openCardAndStartTurn(app)
        let live = inside(card, "org.thread.box.live").firstMatch
        let writing = inside(card, "org.thread.box.writing").firstMatch
        let tag = labelled(app, containing: "walnut-card")

        // 1. The opening line, then the words in pieces: they show in his question's box as they come.
        try push("text-delta", ["delta": Self.openLine])
        try push("text-delta", ["delta": Self.chunks[0]])
        XCTAssertTrue(poll(10) { live.exists && live.label.contains(Self.firstPhrase) }, "the words being written are not on the card")
        XCTAssertTrue(writing.exists, "no Writing line under the words being written")
        XCTAssertEqual(tag.count, 0, "the card's opening line is drawn")
        XCTAssertFalse(live.label.contains(Self.secondPhrase))
        Thread.sleep(forTimeInterval: 0.5)
        try push("text-delta", ["delta": Self.chunks[1]])
        XCTAssertTrue(poll(10) { live.label.contains(Self.secondPhrase) }, "the words on the card do not grow")
        XCTAssertTrue(writing.exists, "the Writing line went while the words are still written")
        XCTAssertEqual(tag.count, 0, "the card's opening line is drawn")
        Thread.sleep(forTimeInterval: 0.5)
        try push("text-delta", ["delta": Self.chunks[2]])
        Thread.sleep(forTimeInterval: 0.5)
        try push("text-delta", ["delta": Self.chunks[3]])
        XCTAssertTrue(poll(10) { live.label.contains("delivers on Thursdays") }, "the last words are not on the card")
        XCTAssertEqual(inside(card, "org.thread.box.live").count, 1, "the words are drawn in more than one place")
        XCTAssertEqual(tag.count, 0, "the card's opening line is drawn")
        print("[evidence] live words label: \(live.label)")
        shot(app, "1-words-while-written")

        // 2. The end line and the turn's end; the server stores the answer and says the threads changed.
        try push("text-delta", ["delta": Self.endLine])
        try push("turn-end")
        state.running = false
        try push("status", ["processStatus": "idle"])
        XCTAssertTrue(poll(10) { !writing.exists }, "Writing stayed after the end line came")
        XCTAssertEqual(tag.count, 0, "the card's end line is drawn")
        state.answeredAt = Self.iso(0)
        let stored = Date()
        let server = try XCTUnwrap(fixture)
        var told = Date.distantPast
        // A box is no element of its own to XCUITest in every layout: the stored answer is the box's
        // own Acknowledge and its time under the words.
        let answer = inside(card, "org.thread.box.ack").firstMatch
        let tookOver = poll(30) {
            // Said again every few seconds until the read lands (a feed that reconnected missed it).
            if Date().timeIntervalSince(told) > 3 {
                _ = server.publishEvent("threads-changed", data: ["task_id": Self.taskID])
                told = Date()
            }
            return answer.exists && !live.exists
        }
        XCTAssertTrue(tookOver, "the stored answer did not take the words' place")
        // Taken over by the stored card itself, well before the words' own bound after the turn's end
        // (`OrgCardStream.endWaitMs`, about 25 s), which would drop them with no stored card at all.
        let swap = Date().timeIntervalSince(stored)
        print("[evidence] stored answer took over \(Int(swap * 1000)) ms after it was stored")
        XCTAssertLessThan(swap, 12, "the words left by their time bound, not because the stored answer came")

        // 3. The stored answer in the same box, its words once; nothing live or written is left.
        XCTAssertEqual(inside(card, "org.thread.box.ack").count, 1, "not one answer box with its Acknowledge")
        XCTAssertEqual(inside(card, "org.thread.box.time").count, 1, "the stored answer has no time under it")
        XCTAssertEqual(inside(card, "org.thread.box.noAnswer").count, 0, "his question still reads as waiting")
        XCTAssertFalse(writing.exists, "a Writing line under the stored answer")
        let texts = inside(card, "org.thread.box.text")
        XCTAssertEqual(texts.allElementsBoundByIndex.filter { $0.label.contains(Self.firstPhrase) }.count, 1,
                       "the stored answer's words are not drawn once")
        XCTAssertTrue(texts.allElementsBoundByIndex.contains { $0.label.contains(Self.secondPhrase) }, "the stored answer is not whole")
        // Across the whole screen: no second copy of the words anywhere, and no live copy beside the stored one.
        let copies = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", Self.firstPhrase)).allElementsBoundByIndex
        XCTAssertLessThanOrEqual(copies.count, 1, "the reply is drawn more than once on the screen: "
                                 + copies.map { "\($0.identifier) at \($0.frame)" }.joined(separator: "; "))
        XCTAssertFalse(element(app, "org.thread.box.live").exists, "live words are left on the screen")
        XCTAssertEqual(tag.count, 0, "a card line is drawn")
        // And it stays so: the words never come back after the swap.
        Thread.sleep(forTimeInterval: 1.0)
        XCTAssertFalse(live.exists, "the live words came back")
        shot(app, "2-stored-answer-once")
    }

    /// Two answers of one turn, an update and then the result, stand under that turn's question, each once
    /// (2026-12-23: the later one took the earlier one's place).
    func testTwoAnswersOfOneTurnStandUnderItsQuestion() throws {
        try startFixture(stream: true)
        let app = try launchPaired()
        let card = try openCardAndStartTurn(app)
        // By their words: a finished piece is no longer the box's live text.
        func drawn(_ words: String) -> Int { labelled(app, containing: words).count }
        func line(_ state: String) -> String { "\n<walnut-card thread=\"\(Self.threadID)\" state=\"\(state)\" latest=\"Soil\"/>" }
        try push("text-delta", ["delta": Self.openLine + "Measuring the bed first." + line("working")])
        XCTAssertTrue(poll(10) { drawn("Measuring the bed first.") > 0 }, "the update is not on the card")
        try push("tool", ["toolUseId": "toolu_fixture1", "name": "Bash", "detail": "Measure the bed"])
        try push("text-delta", ["delta": Self.openLine + "It takes " + Self.firstPhrase + "."])
        XCTAssertTrue(poll(10) { drawn(Self.firstPhrase) > 0 }, "the result is not on the card")
        XCTAssertGreaterThan(drawn("Measuring the bed first."), 0, "the result took the update's place")
        XCTAssertEqual(inside(card, "org.thread.box.bubble").count, 1, "they are not under his one question")
        shot(app, "1-two-answers-of-one-turn")
    }

    /// A thread push taken before the server's flags arrive opens the task's Threads sheet; once they
    /// say Threads only, the page is the threads, and the sheet over it would draw the card twice
    /// (CI run 49105992644: two copies of the answer, the sheet's and the page's). The flags are held
    /// here, so the push always comes first: the sheet goes and the card is drawn once.
    func testAPushTakenBeforeTheFlagsDrawsTheCardOnceUnderThreadsOnly() throws {
        try startFixture(stream: true)
        let server = try XCTUnwrap(fixture)
        server.holdAnswers { method, path in method == "GET" && path == "/api/v1/config" }
        let app = try launchPaired()
        let card = element(app, "org.thread.\(Self.threadID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the thread")
        // The push came first: its sheet is up and the page is not Threads only yet (else this
        // test would pass with nothing to show).
        let sheet = element(app, "task.threads.sheet")
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the push opened no sheet before the flags")
        XCTAssertFalse(element(app, "threadsOnly.view").exists, "the page was Threads only before the flags")
        server.releaseHeld()
        XCTAssertTrue(poll(20) { element(app, "threadsOnly.view").exists }, "the page never turned Threads only")
        XCTAssertTrue(poll(10) { !sheet.exists }, "the push's sheet stays over the Threads only page")
        let question = NSPredicate(format: "label CONTAINS %@", "How much soil do I need")
        XCTAssertTrue(poll(10) { app.staticTexts.matching(question).count == 1 },
                      "the card is not drawn once: \(app.staticTexts.matching(question).count) copies")
        shot(app, "push-before-flags-one-card")
    }

    func testWithTheSwitchOffTheCardDrawsNoLiveWords() throws {
        try startFixture(stream: false)
        let app = try launchPaired()
        let card = try openCardAndStartTurn(app)
        try push("text-delta", ["delta": Self.openLine])
        for chunk in Self.chunks {
            try push("text-delta", ["delta": chunk])
            Thread.sleep(forTimeInterval: 0.5)
        }
        // Two reads of the stream's moment at least: no live words, his question still waiting.
        XCTAssertFalse(poll(3) { inside(card, "org.thread.box.live").firstMatch.exists }, "live words with the switch off")
        XCTAssertFalse(inside(card, "org.thread.box.writing").firstMatch.exists, "a Writing line with the switch off")
        XCTAssertEqual(inside(card, "org.thread.box.noAnswer").count, 1, "his question no longer reads as waiting")
        XCTAssertEqual(labelled(card, containing: Self.firstPhrase).count, 0, "the reply's words are on the card")
        shot(app, "switch-off-no-live-words")
    }
}
