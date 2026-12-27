import XCTest

/// The actual Threads entry, the Follow up box on a thread's card and its Send. No microphone, audio
/// session or playback: the DEBUG simulator hook runs the real recorder state.
final class ThreadFollowUpVoiceUITests: ThreadPushUITestCase {
    override var shotPrefix: String { "VOICE" }
    private let spoken = "Please keep the compact inbox layout and add voice input"
    private let lock = NSLock()
    private var bodies: [[String: Any]] = []

    override func tearDown() {
        UITestLaunch.terminate()
        super.tearDown()
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        bodies = []
        fixture?.extraRoutes = { [weak self] method, path, data in
            guard let self else { return nil }
            if method == "PATCH", path == "/api/v1/sessions/\(OrgThreadsFixture.vpSessionID)" { return (200, ["ok": true]) }
            guard method == "POST", path == "/api/v1/sessions/\(OrgThreadsFixture.vpSessionID)/messages" else { return nil }
            let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            self.lock.lock()
            self.bodies.append(body)
            self.lock.unlock()
            return (202, ["ok": true, "messageId": "voice-follow-up-fixture"])
        }
    }

    private var sent: [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        return bodies
    }

    /// The thread whose card's box the test works in (`openFollowUp`).
    private var current = 0

    /// An element of the current card's Follow up box (several cards each have one).
    private func box(_ id: String) -> XCUIElement {
        card(ids[current]).descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Brings thread `index`'s card box into view: it is there with no tap (no button, no sheet).
    private func openFollowUp(_ index: Int = 0) {
        current = index
        XCTAssertFalse(card(ids[index]).buttons["org.thread.followUp"].exists, "no Follow up button: the box is on the card")
        let follow = box(ThreadFollowUpID.of(ids[current], "input"))
        XCTAssertTrue(follow.waitForExistence(timeout: 15), "the card has no Follow up box")
        reachFollowUp(ids[index])
        let mic = box("voice-mic.thread-follow-up")
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        XCTAssertTrue(mic.isHittable)
        XCTAssertGreaterThanOrEqual(drawnPoints(mic.frame.width), 44)
        XCTAssertGreaterThanOrEqual(drawnPoints(mic.frame.height), 44)
    }

    private func start(_ extra: [String] = []) throws {
        app = try launchPaired([
            "-walnut.debugThreadPush", "\(vp) \(ids[0])",
            "-walnut.debug.dictationText", spoken,
            "-walnut.debug.dictationDelay", "1",
            "-walnut.debug.showTouches", "YES"
        ] + extra)
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 60))
        openFollowUp()
    }

    private func record() {
        box("voice-mic.thread-follow-up").tap()
        XCTAssertTrue(box("voice.thread-follow-up.voiceStop").waitForExistence(timeout: 10))
        XCTAssertTrue(box("voice.thread-follow-up.voiceStop").isHittable)
    }

    func testFollowUpDictationAppendsAndSendsOnce() throws {
        try start()
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeWhole("Typed first.")
        shot("before-mic")
        record()
        shot("recording")
        box("voice.thread-follow-up.voiceStop").tap()
        XCTAssertTrue(poll(20) { (input.value as? String) == "Typed first. " + self.spoken })
        XCTAssertEqual(sent.count, 0, "Stop only inserts words, never sends")
        shot("words-in-follow-up")
        box(ThreadFollowUpID.of(ids[current], "send")).tap()
        XCTAssertTrue(poll(20) { self.sent.count == 1 })
        XCTAssertTrue(poll(15) { ((input.value as? String) ?? "").isEmpty }, "the box empties once its words were taken")
        XCTAssertTrue((sent[0]["text"] as? String ?? "").contains("Typed first. " + spoken))
        XCTAssertEqual(sent[0]["threadId"] as? String, ids[0], "the send stays filed under the selected thread")
        XCTAssertEqual(sent.count, 1)
        shot("sent")
        openFollowUp()
        XCTAssertEqual(box(ThreadFollowUpID.of(ids[current], "input")).value as? String, "", "accepted words are not offered for a second Send")
    }

    func testSendStopsRecordingAndWaitsForItsWords() throws {
        try start(DictationHold.arguments)
        record()
        let send = box(ThreadFollowUpID.of(ids[current], "send"))
        XCTAssertTrue(send.isEnabled, "Send must be pressable with an empty box while recording")
        send.tap()
        XCTAssertTrue(poll(5) { send.label == "Waiting for your words, tap to cancel" })
        shot("send-waits")
        XCTAssertEqual(sent.count, 0, "Send waits while the words are still coming")
        DictationHold.release()
        XCTAssertTrue(poll(20) { self.sent.count == 1 })
        XCTAssertTrue((sent[0]["text"] as? String ?? "").contains(spoken))
        XCTAssertTrue(poll(15) { ((self.box(ThreadFollowUpID.of(ids[current], "input")).value as? String) ?? "").isEmpty })
    }

    func testCancelWaitKeepsSpokenWordsUnsent() throws {
        try start(DictationHold.arguments)
        record()
        let send = box(ThreadFollowUpID.of(ids[current], "send"))
        send.tap()
        XCTAssertTrue(poll(5) { send.label == "Waiting for your words, tap to cancel" })
        send.tap()
        DictationHold.release()
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        XCTAssertTrue(poll(20) { input.value as? String == self.spoken })
        XCTAssertEqual(sent.count, 0)
        // The words stay in the card's box until he sends them.
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        XCTAssertEqual(input.value as? String, spoken, "a cancelled wait keeps the dictated draft")
        XCTAssertEqual(sent.count, 0)
    }

    func testFailedTranscriptionKeepsTypedDraftAndRetryRecovers() throws {
        try start(["-walnut.debug.dictationFailOnce", "YES"])
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeWhole("Keep this")
        record()
        box(ThreadFollowUpID.of(ids[current], "send")).tap()
        let retry = box("voice.thread-follow-up.voiceRetry")
        XCTAssertTrue(retry.waitForExistence(timeout: 20), "failed take must offer Retry")
        XCTAssertEqual(input.value as? String, "Keep this")
        XCTAssertEqual(sent.count, 0)
        shot("saved-take-in-a-card")
        retry.tap()
        XCTAssertTrue(poll(20) { input.value as? String == "Keep this " + self.spoken })
        XCTAssertEqual(sent.count, 0, "recovered words need review before Send")
    }

    /// The whole way of a take no engine could hear, over the network: it is uploaded, the server
    /// says it was not transcribed, the page says so and offers Retry, the app is closed and opened
    /// again with the take still there, and Retry sends the same recording and gets its words.
    func testATakeTheServerCouldNotHearOutlivesTheAppAndIsHeardOnRetry() throws {
        let server = TakeServer(words: spoken)
        let others = fixture?.extraRoutes
        fixture?.extraRoutes = { method, target, body in server.answer(method, target, body) ?? others?(method, target, body) }
        func open() throws {
            app = try launchPaired([
                "-walnut.debugThreadPush", "\(vp) \(ids[0])", "-walnut.debug.dictationNoPrompt", "YES", "-walnut.debug.showTouches", "YES"
            ])
            XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 60))
            openFollowUp()
        }
        try open()
        record()
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        box("voice.thread-follow-up.voiceStop").tap()
        let retry = box("voice.thread-follow-up.voiceRetry")
        XCTAssertTrue(retry.waitForExistence(timeout: 30), "a take that was not transcribed offers no Retry")
        let said = box("voice.thread-follow-up.voiceError")
        XCTAssertTrue(said.label.hasSuffix("Transcription is unavailable. Recording saved."), "it does not say the recording is saved: \(said.label)")
        shot("server-could-not-hear-it")
        let first = server.uploads
        XCTAssertEqual(first.count, 1)
        XCTAssertGreaterThan(first.first?.value.count ?? 0, 10_000, "no recording reached the server")

        UITestLaunch.terminate()
        server.forgetUploads()
        try open()
        XCTAssertTrue(retry.waitForExistence(timeout: 30), "the take is gone after the app was closed")
        shot("still-there-after-a-relaunch")
        server.hears = true
        retry.tap()
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        XCTAssertTrue(poll(30) { input.value as? String == self.spoken }, "Retry gave no words")
        XCTAssertTrue(retry.waitForNonExistence(timeout: 10), "Retry is still offered for a take that was heard")
        XCTAssertEqual(server.uploads, first, "Retry sent another recording than the one he made")
        XCTAssertEqual(sent.count, 0, "recovered words need review before Send")
        shot("heard-on-retry")
    }

    func testLateWordsStayWithTheThreadTheyWereSpokenInto() throws {
        try start(DictationHold.arguments)
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeWhole("First thread")
        record()
        box("voice.thread-follow-up.voiceStop").tap()
        openFollowUp(1)
        let other = box(ThreadFollowUpID.of(ids[current], "input"))
        touch(other)
        other.typeText("Other thread")
        XCTAssertTrue(poll(5) { other.value as? String == "Other thread" }, "he writes here while the first take's words are held")
        // The first recorder is its own card's; its words go to the first thread's box, never
        // to the box he writes in now.
        DictationHold.release()
        XCTAssertTrue(poll(20) { self.box("voice-mic.thread-follow-up").isHittable })
        openFollowUp()
        XCTAssertTrue(poll(10) { input.value as? String == "First thread " + self.spoken })
        XCTAssertEqual(sent.count, 0)
        openFollowUp(1)
        XCTAssertEqual(other.value as? String, "Other thread")
        XCTAssertEqual(sent.count, 0)
    }

    func testTypingDuringTranscriptionKeepsTheLatestDraft() throws {
        try start(DictationHold.arguments)
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeWhole("Original")
        record()
        box("voice.thread-follow-up.voiceStop").tap()
        input.tap()
        input.typeText(" and newer words")
        XCTAssertTrue(poll(5) { input.value as? String == "Original and newer words" }, "he types while the words are held")
        DictationHold.release()
        XCTAssertTrue(poll(20) { input.value as? String == "Original and newer words " + self.spoken })
        XCTAssertEqual(sent.count, 0)
    }

    func testLargestTextKeepsMicAndStopAboveTheKeyboard() throws {
        try start(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeText("A long existing follow up that stays editable while voice input is running.")
        let mic = box("voice-mic.thread-follow-up")
        XCTAssertTrue(mic.isHittable)
        if let top = keyboardTop(app) { XCTAssertLessThanOrEqual(mic.frame.maxY, top + 1) }
        record()
        let stop = box("voice.thread-follow-up.voiceStop")
        XCTAssertTrue(stop.isHittable)
        if let top = keyboardTop(app) { XCTAssertLessThanOrEqual(stop.frame.maxY, top + 1) }
        shot("largest-type-recording")
        stop.tap()
        XCTAssertTrue(poll(20) { (input.value as? String ?? "").hasSuffix(self.spoken) })
        XCTAssertEqual(sent.count, 0)
    }

    func testNativeTaskSearchKeepsItsSharedMicAboveTheKeyboard() throws {
        app = try launchPaired([
            "-walnut.debug.dictationText", "Growth",
            "-walnut.debug.dictationDelay", "1"
        ])
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 60))
        tasks.tap()
        let search = app.searchFields["Search tasks & sessions"]
        if !search.waitForExistence(timeout: 5) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            menu.tap()
        }
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        search.tap()
        let mic = el("voice-mic.tasks-search")
        XCTAssertTrue(mic.waitForExistence(timeout: 10))
        XCTAssertTrue(mic.isHittable)
        XCTAssertGreaterThanOrEqual(drawnPoints(mic.frame.width), 44)
        if let top = keyboardTop(app) { XCTAssertLessThanOrEqual(mic.frame.maxY, top + 1) }
        mic.tap()
        let stop = el("voice.tasks-search.voiceStop")
        XCTAssertTrue(stop.waitForExistence(timeout: 10))
        XCTAssertTrue(stop.isHittable)
        stop.tap()
        XCTAssertTrue(poll(15) { search.value as? String == "Growth" })
        XCTAssertEqual(sent.count, 0)
        shot("native-task-search-voice")
    }

    func testRenamePromptUsesTheSameMicAndConfirmsSpokenWords() throws {
        app = try launchPaired([
            "-walnut.debugThreadPush", "\(vp) \(ids[0])",
            "-walnut.debug.dictationText", spoken,
            "-walnut.debug.dictationDelay", "1",
            "-walnut.debug.showTouches", "YES"
        ])
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 60))
        back()
        sessionMenu("Session")
        let rename = app.buttons["Rename"]
        XCTAssertTrue(rename.waitForExistence(timeout: 10))
        rename.tap()
        let input = el("session.rename.field")
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        clear(input)
        let mic = el("voice-mic.session-rename")
        XCTAssertTrue(mic.isHittable)
        mic.tap()
        let stop = el("voice.session-rename.voiceStop")
        XCTAssertTrue(stop.waitForExistence(timeout: 10))
        stop.tap()
        XCTAssertTrue(poll(15) { input.value as? String == self.spoken })
        shot("rename-spoken")
        el("session.rename.confirm").tap()
        XCTAssertTrue(input.waitForNonExistence(timeout: 15))
        XCTAssertEqual(sent.count, 0, "renaming never sends a chat message")
    }

    func testDeniedMicrophoneKeepsEditingAvailable() throws {
        try start(["-walnut.debug.dictationDenied", "YES"])
        box("voice-mic.thread-follow-up").tap()
        XCTAssertTrue(box("voice.thread-follow-up.voiceError").waitForExistence(timeout: 10))
        let input = box(ThreadFollowUpID.of(ids[current], "input"))
        input.tap()
        input.typeText("Typed without voice")
        XCTAssertTrue(waitForValue(input, "Typed without voice"), "the field does not read what was typed: \(input.value ?? "nil")")
        XCTAssertEqual(sent.count, 0)
    }
}

/// The voice routes of a server whose engine is down until `hears`, with the recordings it was sent.
private final class TakeServer: @unchecked Sendable {
    private let words: String
    private let lock = NSLock()
    private var chunks: [String: [Int: Data]] = [:]
    private var up = false

    init(words: String) { self.words = words }

    var hears: Bool {
        get { lock.withLock { up } }
        set { lock.withLock { up = newValue } }
    }
    /// Each recording's bytes, by its id.
    var uploads: [String: Data] {
        lock.withLock { chunks.mapValues { take in take.keys.sorted().reduce(into: Data()) { $0.append(take[$1]!) } } }
    }
    func forgetUploads() { lock.withLock { chunks = [:] } }

    func answer(_ method: String, _ target: String, _ body: Data) -> (Int, Any)? {
        let path = target.split(separator: "?").first.map(String.init) ?? target
        let down: (Int, Any) = (503, ["error": [
            "code": "stt_unavailable", "message": "Transcription is unavailable; your recording remains saved",
        ]])
        guard path.hasPrefix("/api/v1/stt/") else { return nil }
        if path.hasSuffix("/draft") { return down }
        let parts = path.split(separator: "/").map(String.init)
        guard method == "POST", parts.count == 6, parts[3] == "recordings" else { return (200, ["ok": true, "recordings": [String]()]) }
        let id = parts[4], json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        lock.lock()
        defer { lock.unlock() }
        switch parts[5] {
        case "chunks":
            guard let index = json["index"] as? Int, let audio = (json["audio"] as? String).flatMap({ Data(base64Encoded: $0) }) else {
                return (400, ["error": ["code": "bad_request", "message": "Audio chunk required"]])
            }
            chunks[id, default: [:]][index] = audio
        case "commit": break
        case "transcribe":
            guard up else { return down }
            return (200, ["text": words, "recordingId": id, "primarySaved": true, "storage": "primary"])
        default: return (200, ["ok": true])
        }
        return (200, [
            "id": id, "createdAt": "2026-12-26T00:00:00Z", "format": "caf", "primarySaved": true, "storage": "primary",
            "audioSizeBytes": chunks[id]?.values.reduce(0) { $0 + $1.count } ?? 0, "state": "saved",
        ])
    }
}
