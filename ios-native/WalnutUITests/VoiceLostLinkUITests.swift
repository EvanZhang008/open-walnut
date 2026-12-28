import XCTest

/// HANDS-FREE VOICE MODE WHILE THE LINK TO THE MAC GOES AND COMES BACK, on the real app against a real server.
///
/// He talks to a session while he walks: the network changes under him, the phone is locked, the Mac does
/// not answer for a while. What he said must reach the session exactly once, and "Stop." alone never. The
/// unit tests (`VoiceLostLinkTests`) pin the controller with a stand-in network; here "once" is read from
/// what the server took, never from the screen.
///
/// THE SERVER IS REAL, THE LINK IS STAGED: `ios-native/tests/ui/send-once-server.ts` with its `mac-gate.ts`,
/// which drops connections (`cut`), lets requests fail and then hang (`away`), and hears the words a test
/// sets in place of a voice engine. He is a recorded sentence in a room made of numbers (`SilentRoom`), so
/// nothing sounds. To the app a drop is every connection lost: the simulator's own network path stays up, so
/// this does not show iOS moving from Wi-Fi to cellular (`LinkWatch.moves`), nor a locked phone's microphone.
///
/// Run it with `ios-native/tests/ui/run-send-once-ui.sh -only-testing:WalnutUITests/VoiceLostLinkUITests`,
/// or on a GitHub runner with `--server send-once`; without that harness it skips. A voice run: no Mac of
/// the fleet takes it (ios-fleet-test.sh).
final class VoiceLostLinkUITests: VoiceModeUITestBase {
    struct Seeded: Decodable { let sessionId: String; let taskId: String }
    struct Config: Decodable { let token: String; let sessions: [String: Seeded] }
    struct Post: Decodable {
        let conversationId: String, text: String, messageId: String?, step: String
        let status: Int?
        let forwarded: Bool
    }
    /// What became of one request of the phone (`LinkEvent`, mac-gate.ts).
    struct Request: Decodable { let at: String, method: String, path: String, how: String, said: String? }
    struct State: Decodable { let posts: [Post]; let link: String; let requests: [Request] }
    struct Rows: Decodable { let user: Int; let assistant: Int }
    struct AppLog: Decodable { let lines: [[String: String]] }

    private static let experiments = ["voice_conversation", "voice_talk_over", "voice_stop_word", "voice_answer_beside"]

    private var app: XCUIApplication!
    private var isLocked = false
    private var server = ""
    private var config: Config!
    /// The harness's sessions outlive one run: the words name this one.
    private let tag = String(UUID().uuidString.prefix(6)).lowercased()

    override func setUpWithError() throws {
        try super.setUpWithError()
        guard let raw = ProcessInfo.processInfo.environment["WALNUT_UITEST_SERVER"], !raw.isEmpty else {
            throw XCTSkip("no WALNUT_UITEST_SERVER: run ios-native/tests/ui/run-send-once-ui.sh")
        }
        server = UITestLaunch.pairedServer(raw)
        guard let data = http("GET", "/__uitest/config"), let parsed = try? JSONDecoder().decode(Config.self, from: data) else {
            throw XCTSkip("no send-once harness at \(server): run ios-native/tests/ui/run-send-once-ui.sh")
        }
        config = parsed
        control("reset", [:])
        control("experiments", Dictionary(uniqueKeysWithValues: Self.experiments.map { ($0, true) }))
    }

    override func tearDown() {
        // Behind the lock screen it goes on listening, and its take would reach the next test's harness.
        app?.terminate()
        if config != nil {
            for path in ["state", "applog"] {
                guard let data = http("GET", "/__uitest/\(path)") else { continue }
                let seen = XCTAttachment(string: String(decoding: data, as: UTF8.self))
                seen.name = "harness-\(path)"
                seen.lifetime = .keepAlways
                add(seen)
            }
            control("reset", [:])
            control("experiments", Dictionary(uniqueKeysWithValues: Self.experiments.map { ($0, false) }))
        }
        super.tearDown()
    }

    // MARK: - The network drops, the phone is locked

    /// The network drops and comes back, he locks the phone and says one more sentence. The server takes it
    /// and its answer is lost on the way, so the phone cannot know: it asks again under the same id, still
    /// locked, and the session gets the sentence once.
    @MainActor
    func testWithThePhoneLockedAfterADropOneMoreSentenceArrivesOnce() throws {
        let entry = try XCTUnwrap(config.sessions["b"], "the harness seeded no session b")
        let words = "Move the design review to Thursday \(tag)"
        control("hears", ["words": words])
        control("arm", ["marker": tag, "plan": ["lost"]])
        try openVoiceMode(entry, ["-walnut.debug.silentRoomSaysLeft", "4"])

        control("link", ["to": "cut"])
        XCTAssertTrue(wait(40) { self.state.requests.contains { $0.how == "cut" } }, "the app asked for nothing while the network was down")
        attach(app, "drop-1-network-down")
        let before = state.requests.count
        control("link", ["to": "up"])
        XCTAssertTrue(
            wait(90) { self.state.requests.dropFirst(before).contains { $0.how == "passed" && $0.path.hasSuffix("/\(entry.sessionId)/stream") } },
            "the session page never came back to the server after the drop: \(state.requests.suffix(8))")
        listens("it does not listen after the drop")
        XCTAssertEqual(sent(words).count, 0, "something was sent before he spoke")

        lock()
        XCTAssertTrue(wait(45) { self.sent(words).count >= 2 },
                      "with the phone locked the sentence did not go out and again after its lost answer: \(sent(words))")
        XCTAssertTrue(card.exists, "the phone was not locked: this says nothing of a locked phone")
        shotOfThePhone("drop-2-sent-locked")
        XCTAssertEqual(sent(words).first?.step, "lost", "the first answer was not lost: \(sent(words))")
        assertOnce(words, in: entry)
    }

    /// He says it while the network is down and the phone locked. It comes back once his recording failed to
    /// go up, and the sentence goes out by itself, once, with the phone still locked.
    @MainActor
    func testASentenceSaidLockedWithNoNetworkGoesOnceWhenItIsBack() throws {
        let entry = try XCTUnwrap(config.sessions["a"], "the harness seeded no session a")
        let words = "Ask the printer for a second sample \(tag)"
        control("hears", ["words": words])
        try openVoiceMode(entry, ["-walnut.debug.silentRoomSaysLeft", "4"])
        control("link", ["to": "cut", "upAfterUploads": 2])
        lock()
        XCTAssertTrue(wait(40) { self.state.link == "up" }, "his recording was never tried while the network was down: \(state.requests.suffix(8))")
        XCTAssertTrue(wait(40) { !self.sent(words).isEmpty }, "the sentence did not go out by itself with the network back: \(state.requests.suffix(8))")
        XCTAssertTrue(card.exists, "the phone was not locked: this says nothing of a locked phone")
        shotOfThePhone("no-network-1-sent-locked")
        assertOnce(words, in: entry)
        XCTAssertEqual(sent(words).count, 1, "the phone sent it again though it was answered: \(sent(words))")
        XCTAssertTrue(wait(30) { self.logged("a take waits for the link") != nil }, "the sentence was not lost to the drop, so this run says nothing of one")
    }

    // MARK: - The Mac does not answer while an answer is read

    /// He talks over the answer. It stops at once, his words are kept while the Mac fails and then hangs, and
    /// they go out by themselves, once, when it answers again.
    @MainActor
    func testTalkingOverTheAnswerWhileTheMacIsAwayStopsItAndArrivesOnce() throws {
        let entry = try XCTUnwrap(config.sessions["a"], "the harness seeded no session a")
        let words = "Change the launch to Friday \(tag)"
        try talkOverAnAnswerWithTheMacAway(entry, hears: words, shot: "over")
        XCTAssertEqual(sent(words).count, 0, "sent with the Mac away: \(sent(words))")

        control("link", ["to": "up"])
        XCTAssertTrue(wait(60) { !self.sent(words).isEmpty }, "his words were not delivered once the Mac was back: \(state.requests.suffix(8))")
        assertOnce(words, in: entry)
        XCTAssertEqual(sent(words).count, 1, "the phone sent it again though it was answered: \(sent(words))")
        XCTAssertEqual(state.requests.filter { $0.said == words }.count, 1, "his recording was heard other than once")
        try assertItStoppedAtOnce()
        XCTAssertNotNil(logged("a take waits for the link"), "his words did not wait for the Mac, so this run says nothing of that")
    }

    /// "Stop." alone over the answer: it stops, and when the Mac is back and hears what it was, nothing is sent.
    @MainActor
    func testStopAloneOverTheAnswerWhileTheMacIsAwayStopsItAndIsNotSent() throws {
        let entry = try XCTUnwrap(config.sessions["b"], "the harness seeded no session b")
        try talkOverAnAnswerWithTheMacAway(entry, hears: "Stop.", shot: "stop")
        control("link", ["to": "up"])
        XCTAssertTrue(wait(60) { self.state.requests.contains { $0.said == "Stop." } }, "the Mac never heard the word: \(state.requests.suffix(8))")
        // Decided: whatever goes out of this take went before this line was sent.
        XCTAssertTrue(wait(40) { self.logged("only asked the voice to stop") != nil }, "the word was not taken as a stop: \(spokenPosts)")
        listens("it does not listen on after the word")
        attach(app, "stop-3-listens-on")
        XCTAssertEqual(spokenPosts.map(\.text), [], "the word was sent to the session")
        XCTAssertEqual(rows(entry, "Stop.")?.user, 0, "the session has the word")
        XCTAssertFalse(element(app, "voiceMode.sendAgain").exists, "the word is offered to be sent")
        XCTAssertFalse(element(app, "voiceMode.reading").exists, "the answer is read on")
        try assertItStoppedAtOnce()
    }

    // MARK: - The session runs a step

    /// A long step runs and the phone is locked. It listens meanwhile; what he says is answered beside the step,
    /// aloud and at once, and stands on the page as the session's words; the answer at the step's end follows.
    @MainActor
    func testLockedDuringAStepHeIsAnsweredBesideIt() throws {
        let entry = try XCTUnwrap(config.sessions["b"], "the harness seeded no session b")
        let words = "How far is the build \(tag)"
        let beside = "About two minutes more, and nothing has failed so far."
        let last = "The build \(tag) is done and every test passed."
        control("hears", ["words": words])
        try openVoiceMode(entry, ["-walnut.debug.silentRoomSaysLeft", "6"])
        control("step", ["session": "b", "first": "I am building it now.", "words": beside, "last": last])
        XCTAssertNotNil(waitForLabel(status, containing: ["Still working. You can talk."], timeout: 60),
                        "it does not listen while the session works: \(status.label)")
        attach(app, "beside-1-listens-while-it-works")

        lock()
        let sound = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            .descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Speaking'")).firstMatch
        XCTAssertTrue(sound.waitForExistence(timeout: 40), "nothing was said beside the step with the phone locked")
        shotOfThePhone("beside-2-said-locked")
        XCTAssertEqual(sent(words).count, 1, "his words went out other than once: \(sent(words))")
        XCTAssertEqual(asides, 1, "the session was asked beside its step other than once: \(state.requests.suffix(8))")

        app.activate()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", beside)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the words it said are not in the chat")
        attach(app, "beside-3-in-the-chat")
        XCTAssertNotNil(waitForLabel(status, containing: ["Still working. You can talk."], timeout: 30), "it does not listen on: \(status.label)")
        XCTAssertFalse(state.requests.contains { $0.path.hasSuffix("/voice/cut") }, "the session was told of a cut nobody made")

        control("step", ["over": true])
        let end = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", last)).firstMatch
        XCTAssertTrue(end.waitForExistence(timeout: 30), "the answer at the step's end never came")
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 20), "it was not read: \(status.label)")
        listens("it does not listen after the answer")
        // The transcript has its own row now, and draws it as the session's words.
        sleep(3)
        attach(app, "beside-4-the-answer-after-it")
        XCTAssertTrue(row.exists, "the words it said left the chat")
        XCTAssertEqual(rows(entry, words)?.user, 1, "the session got his words other than once")
    }

    private var asides: Int { state.requests.filter { $0.path.hasSuffix("/voice/aside") }.count }

    /// An answer is read, the Mac goes away under it, he talks over it, and his recording has failed and waits.
    @MainActor
    private func talkOverAnAnswerWithTheMacAway(_ entry: Seeded, hears words: String, shot: String) throws {
        // Two sentences of 8 s each in the silent room; he talks 5 s into the first.
        let last = "The team meets again on Monday morning to go through what is left, and the notes of the last meeting are in the shared folder for everyone who missed it."
        let answer = "I read the launch plan \(tag) next to the design notes and the dates still hold, the landing page is ready, "
            + "and the only open part is the table with the prices. " + last
        control("hears", ["words": words])
        try openVoiceMode(entry, ["-walnut.debug.silentRoomTalksOver", "5"])
        // Away 1.5 s after the whole answer is on the phone: he has not begun to talk by then.
        control("link", ["to": "away", "when": ["text": tag, "afterMs": 1500]])
        ask(entry, "snapshot-clean-turn:" + answer)
        let reading = element(app, "voiceMode.reading")
        XCTAssertTrue(reading.waitForExistence(timeout: 40), "the answer was never read: \(status.label)")
        attach(app, "\(shot)-1-reading")
        XCTAssertTrue(reading.waitForNonExistence(timeout: 30), "he talked over it and it was read on")
        let stopped = element(app, "voiceMode.stoppedReading")
        XCTAssertTrue(stopped.waitForExistence(timeout: 5), "nothing shows where he stopped it: it was read to its end")
        let word = (stopped.value as? String) ?? ""
        XCTAssertTrue(!word.isEmpty && answer.contains(word), "the word it was stopped at is not shown: \(word)")
        attach(app, "\(shot)-2-stopped")

        // Failed at once twice, then asked again 5 s later (`linkRetryAfter`) and left hanging. The backup of
        // recordings may ask for the same one right after the failure: that one is not the take's own.
        XCTAssertTrue(wait(60) { self.triedAgain }, "his recording was not tried again while the Mac was away: \(state.requests.suffix(8))")
        let seen = state
        XCTAssertEqual(seen.link, "away", "the Mac came back too early")
        XCTAssertFalse(seen.requests.contains { $0.how == "answered" }, "something he said was heard before the Mac went away: \(seen.requests.filter { $0.how == "answered" })")
    }

    // MARK: - What the server got

    /// The session has the words once, however often the phone sent them, and still does once Walnut is in
    /// front again, the answer was read, and it listens for the next sentence.
    @MainActor
    private func assertOnce(_ words: String, in entry: Seeded, line: UInt = #line) {
        XCTAssertTrue(wait(60) { (self.rows(entry, words)?.assistant ?? 0) >= 1 }, "the session never answered his words", line: line)
        if isLocked {
            XCUIDevice.shared.press(.home)
            app.activate()
        }
        listens("it does not listen again after the answer", line: line)
        attach(app, "end-listens-again")
        let all = sent(words)
        XCTAssertTrue(all.allSatisfy { $0.messageId != nil } && Set(all.compactMap(\.messageId)).count == 1, "not one id: \(all)", line: line)
        XCTAssertTrue(all.allSatisfy { $0.conversationId == entry.sessionId }, "sent to another session: \(all)", line: line)
        XCTAssertEqual(spokenPosts.count, all.count, "something else was sent: \(spokenPosts)", line: line)
        XCTAssertEqual(rows(entry, words)?.user, 1, "the session got his words other than once", line: line)
        for left in ["voiceMode.sendAgain", "voiceMode.voicePendingRow", "chat.retryFailed"] {
            XCTAssertFalse(element(app, left).exists, "\(left): the page still offers words the session has", line: line)
        }
    }

    /// From the app's own log: the voice was silent while he still talked over it, not after he was done.
    @MainActor
    private func assertItStoppedAtOnce() throws {
        XCTAssertTrue(wait(30) { self.logged("the person talked over the voice") != nil }, "the app never noticed him over the voice")
        let noticed = try XCTUnwrap(logged("the person talked over the voice"))
        let silent = try XCTUnwrap(logged("heard under the voice", after: noticed), "the voice never stopped")
        let done = try XCTUnwrap(logged("take ended", after: noticed), "what he said over it was not recorded")
        print("the voice stopped \(Int(silent.timeIntervalSince(noticed) * 1000)) ms after it noticed him")
        XCTAssertLessThan(silent, done, "the voice went on until he was done talking")
    }

    /// An upload of his recording hangs, asked for 4 s or more after the last one that failed.
    private var triedAgain: Bool {
        let uploads = state.requests.filter { $0.path.hasSuffix("/chunks") }
        guard let failed = uploads.last(where: { $0.how == "cut" }).flatMap({ Self.date($0.at) }) else { return false }
        return uploads.contains { $0.how == "held" && (Self.date($0.at) ?? failed).timeIntervalSince(failed) >= 4 }
    }

    private static func date(_ text: String) -> Date? {
        let parse = ISO8601DateFormatter()
        parse.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parse.date(from: text)
    }

    private func sent(_ words: String) -> [Post] { state.posts.filter { $0.text.contains(words) } }
    /// Every message but the test's own question.
    private var spokenPosts: [Post] { state.posts.filter { !$0.text.hasPrefix("snapshot-clean-turn:") } }

    private var state: State {
        http("GET", "/__uitest/state").flatMap { try? JSONDecoder().decode(State.self, from: $0) } ?? State(posts: [], link: "unreadable", requests: [])
    }

    private func rows(_ entry: Seeded, _ text: String) -> Rows? {
        var query = URLComponents()
        query.queryItems = [URLQueryItem(name: "kind", value: "session"), URLQueryItem(name: "id", value: entry.sessionId), URLQueryItem(name: "text", value: text)]
        return http("GET", "/__uitest/rows?" + (query.percentEncodedQuery ?? "")).flatMap { try? JSONDecoder().decode(Rows.self, from: $0) }
    }

    /// When the app logged `message`, the first time after `after`. Its lines come every few seconds.
    private func logged(_ message: String, after: Date = .distantPast) -> Date? {
        guard let data = http("GET", "/__uitest/applog"), let log = try? JSONDecoder().decode(AppLog.self, from: data) else { return nil }
        return log.lines.filter { $0["message"] == message }.compactMap { $0["ts"].flatMap(Self.date) }.first { $0 >= after }
    }

    // MARK: - Driving

    private var status: XCUIElement { element(app, "voiceMode.status") }

    @MainActor
    private func listens(_ otherwise: String, line: UInt = #line) {
        XCTAssertNotNil(waitForLabel(status, containing: ["Just talk", "Pause and it sends"], timeout: 90),
                        "\(otherwise): \(status.exists ? status.label : "voice mode is off")", line: line)
    }

    /// The session's page through the board's drawer, by its task's row, with hands-free voice mode listening.
    @MainActor
    private func openVoiceMode(_ entry: Seeded, _ arguments: [String]) throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, server, "-walnut.deviceToken", config.token,
            "-walnut.debug.silentRoom", audio, "-walnut.debug.talkReplayFile", audio,
        ] + arguments)
        XCTAssertTrue(app.tab(.tasks).waitForExistence(timeout: 60), "Walnut never opened")
        app.tab(.tasks).tap()
        let row = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'board.row.' AND identifier CONTAINS %@", entry.taskId)).firstMatch
        let ways = [app.buttons["tasks.empty.openBoard"], app.buttons["tasks.menu"]]
        // The row is laid out while the drawer is closed too, so in reach is what counts.
        let open = wait(90) {
            if row.exists, row.isHittable { return true }
            ways.first { $0.exists && $0.isHittable }?.tap()
            return waitToMatch(row, "isHittable == true", timeout: 5)
        }
        XCTAssertTrue(open, "the session's row is not on the board")
        row.tap()
        let voice = element(app, "chat.voiceMode")
        XCTAssertTrue(voice.waitForExistence(timeout: 45), "no voice mode button on the session's composer")
        XCTAssertTrue(wait(30) { self.state.requests.contains { $0.path == "/api/v1/config" && $0.how == "passed" } }, "the app never read the server's switches")
        voice.tap()
        listens("voice mode does not listen on its own")
    }

    private func lock() {
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        // Not `app.state`: on iOS 26 it stays in front for a locked phone while Walnut goes on by voice.
        XCTAssertTrue(card.waitForExistence(timeout: 20), "the phone did not lock")
        // Lit: a dimmed lock screen keeps an old picture of the card in the recording.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(card.waitForExistence(timeout: 10), "lighting the screen unlocked it")
        isLocked = true
    }

    /// Voice mode's card on the lock screen: Walnut's own page has no such button.
    private var card: XCUIElement { XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Turn off voice"] }

    private func shotOfThePhone(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func wait(_ seconds: TimeInterval, until done: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        repeat {
            if done() { return true }
            usleep(250_000)
        } while Date() < deadline
        return done()
    }

    // MARK: - The harness

    private func control(_ path: String, _ body: [String: Any], line: UInt = #line) {
        let answer = http("POST", "/__uitest/\(path)", body: body).map { String(decoding: $0, as: UTF8.self) } ?? "no answer"
        XCTAssertTrue(answer.contains("\"ok\":true"), "the harness refused \(path): \(answer)", line: line)
    }

    /// A message to the session that is not from this phone: its answer is new on the page, so it is read.
    private func ask(_ entry: Seeded, _ text: String) {
        let id = "qm-uitest-\(tag)"
        let answer = http("POST", "/api/v1/sessions/\(entry.sessionId)/messages", body: ["text": text, "messageId": id])
        XCTAssertTrue(answer.map { String(decoding: $0, as: UTF8.self) }?.contains(id) == true, "the session did not take the question")
    }

    @discardableResult
    private func http(_ method: String, _ path: String, body: [String: Any]? = nil) -> Data? {
        guard let url = URL(string: server + path) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 30
        if let config { request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        var out: Data?
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, _, _ in
            out = data
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 35)
        return out
    }
}
