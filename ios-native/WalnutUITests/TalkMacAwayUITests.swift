import XCTest

/// TALK TO WALNUT WHILE THE MAC IS AWAY, on the real app.
///
/// 2026-11-25, the user: "when mac is unavilable, the action button send to COE thing jsut fail
/// and the request won't be save I can't retyr etc it jsut lost". The companion now keeps such a
/// send (202 `queued`, core/send-queue.ts) and gives it to the Mac when it is back. This walks the
/// way he uses it: Walnut closed, the Action Button's shortcut pressed, words, pressed again. The
/// Lock Screen card must say the CEO gets it when the Mac is back (it said "Sent to your CEO"
/// until 2026-12-02), the CEO's chat must not have it while the Mac is away, and once the Mac is
/// back the CEO gets it once and answers, shown once in Walnut's CEO chat.
///
/// THE SERVER IS REAL, THE ABSENCE IS STAGED: `ios-native/tests/ui/send-once-server.ts` (a real
/// Walnut in a throwaway home with the mock CLI, its CEO's chat seeded) behind a proxy whose
/// `bank` step answers as the companion does while the Mac is away, and whose `mac-back` hands
/// the kept send to the server under its own id. The take is silent (`AudioSilence`); its words
/// are the launch's `walnut.debug.dictationText`. Run it with
/// `ios-native/tests/ui/run-send-once-ui.sh -only-testing:WalnutUITests/TalkMacAwayUITests`;
/// without that harness it skips. A voice run: no Mac of the fleet takes it (ios-fleet-test.sh).
final class TalkMacAwayUITests: XCTestCase {
    struct Seeded: Decodable { let sessionId: String; let taskId: String }
    struct Config: Decodable { let token: String; let sessions: [String: Seeded] }
    struct Post: Decodable {
        let n: Int
        let conversationId: String
        let text: String
        let messageId: String?
        let step: String
        let status: Int?
        let forwarded: Bool
    }
    struct State: Decodable { let posts: [Post] }
    struct Rows: Decodable { let status: Int; let user: Int; let assistant: Int }

    private var server = ""
    private var config: Config!
    private let runTag = String(UUID().uuidString.prefix(6)).lowercased()
    private var frame = 0

    override func setUpWithError() throws {
        continueAfterFailure = true
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["WALNUT_UITEST_SERVER"], !raw.isEmpty else {
            throw XCTSkip("no WALNUT_UITEST_SERVER: run ios-native/tests/ui/run-send-once-ui.sh")
        }
        server = UITestLaunch.pairedServer(raw)
        guard let data = http("GET", "config"), let parsed = try? JSONDecoder().decode(Config.self, from: data) else {
            throw XCTSkip("no send-once harness at \(server): run ios-native/tests/ui/run-send-once-ui.sh")
        }
        config = parsed
    }

    @MainActor
    func testThePressWithWalnutClosedSaysItWaitsForTheMacAndTheCEOGetsItOnce() throws {
        guard let ceo = config.sessions["ceo"] else { return XCTFail("the harness seeded no CEO chat") }
        // What the silent take "heard"; the run's tag keeps it apart from other runs' words.
        let words = "Move the design review to Thursday \(runTag)"
        http("POST", "reset")
        arm(runTag, ["bank"])
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, server, "-walnut.deviceToken", config.token,
            "-walnut.debug.talkClearOutbox", "YES", "-walnut.debug.dictationText", words,
        ])
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "Walnut never opened")
        videoMark("begin")
        shot("walnut-open")
        XCUIDevice.shared.press(.home)
        let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
        shortcuts.launch()
        let press = tile(shortcuts)
        shot("shortcuts")
        XCTAssertNotEqual(app.state, .notRunning, "Walnut stopped: the press would start an unpinned one")

        videoMark("press")
        press.tap()
        // The take listens with Walnut closed; a second press sends it.
        let end = Date().addingTimeInterval(6)
        while Date() < end {
            shot("listening")
            XCTAssertNotEqual(app.state, .runningForeground, "the press opened Walnut")
            usleep(500_000)
        }
        videoMark("press-again")
        tile(shortcuts).tap()
        XCTAssertTrue(waitPosts(runTag, count: 1, timeout: 60), "the words never went out")

        // The Lock Screen's list, where the card shows with Walnut closed.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.005))
            .press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7)))
        let saved = labelled(springboard, "Saved for your CEO")
        videoMark("held")
        XCTAssertTrue(film("held-card", seconds: 12) { saved.exists }, "the card does not say the words wait for the Mac")
        XCTAssertTrue(labelled(springboard, "Your Mac is away").exists, "the card does not say why")
        XCTAssertFalse(labelled(springboard, "Sent to your CEO").exists, "the card says Sent while the Mac is away")
        _ = film("held-card-read", seconds: 4) { false }
        XCTAssertEqual(serverRows(ceo.sessionId, runTag)?.user, 0, "the CEO had the words while the Mac was away")
        XCUIDevice.shared.press(.home)

        videoMark("mac-back")
        http("POST", "mac-back")
        let answered = waitRows(ceo.sessionId, runTag, timeout: 90) { $0.user == 1 && $0.assistant >= 1 }
        XCTAssertTrue(answered, "the CEO never answered the words once the Mac was back")

        app.activate()
        app.tab(.chat).tap()
        let shown = labelled(app, runTag)
        XCTAssertTrue(film("ceo-chat", seconds: 30) { shown.exists }, "the CEO chat does not show the words")
        videoMark("delivered")
        _ = film("ceo-chat-read", seconds: 5) { false }
        // Once on the page: the person's row, never a second one (the CEO's answer quotes them).
        XCTAssertEqual(copies(app, words, excluding: "I processed your message"), 1, "the CEO chat shows the words other than once")

        let sent = posts(runTag)
        XCTAssertEqual(sent.count, 1, "the phone sent the words other than once: \(sent)")
        XCTAssertEqual(sent.first?.step, "bank")
        XCTAssertEqual(sent.first?.conversationId, ceo.sessionId, "the words went to a chat other than the CEO's")
        XCTAssertEqual(serverRows(ceo.sessionId, words)?.user, 1, "the CEO got the words other than once")
        videoMark("done")
    }

    // MARK: - The press

    /// The Shortcuts app's tile of the Action Button's shortcut, never its title or the search
    /// field's microphone (TalkRealServerUITests.tile).
    private func tile(_ shortcuts: XCUIApplication, _ name: String = "Talk to Walnut") -> XCUIElement {
        let matches = shortcuts.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name))
        if !matches.firstMatch.waitForExistence(timeout: 30) {
            shortcuts.terminate()
            shortcuts.launch()
        }
        XCTAssertTrue(matches.firstMatch.waitForExistence(timeout: 60), "\(name) is not in the Shortcuts app")
        let search = shortcuts.searchFields.firstMatch
        let searchFrame = search.exists ? search.frame : .null
        let around = shortcuts.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name))
        return around.allElementsBoundByIndex.first {
            $0.isHittable && $0.elementType != .staticText && !$0.frame.intersects(searchFrame)
        } ?? matches.firstMatch
    }

    /// How many rows of the conversation hold `words` (SendOnceUITests.copies): elements between
    /// the page's header and its composer whose label holds them and not `excluding`, a cell and
    /// the text inside it counted once (the same row within 14 pt).
    private func copies(_ app: XCUIApplication, _ words: String, excluding: String) -> Int {
        guard let root = try? app.snapshot() else { return -1 }
        var all: [(frame: CGRect, id: String, label: String, type: XCUIElement.ElementType)] = []
        func collect(_ s: XCUIElementSnapshot) {
            all.append((s.frame, s.identifier, s.label, s.elementType))
            for child in s.children { collect(child) }
        }
        collect(root)
        let headerBottom = all.filter { $0.id == "chat.menu" || $0.id == "tasks.menu" }.map(\.frame.maxY).max() ?? 0
        let composerTop = all.first { $0.id == "chat.composer" }?.frame.minY ?? app.frame.maxY
        var ys: [CGFloat] = []
        for e in all where e.frame.height > 0 && e.label.contains(words) && !e.label.contains(excluding)
            && e.type != .application && e.type != .window
            && e.frame.minY >= headerBottom && e.frame.maxY <= composerTop + 2 {
            if !ys.contains(where: { abs($0 - e.frame.minY) < 14 }) { ys.append(e.frame.minY) }
        }
        return ys.count
    }

    private func labelled(_ app: XCUIApplication, _ fragment: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", fragment)).firstMatch
    }

    private func shot(_ name: String) {
        frame += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = String(format: "frame-%04d-%@", frame, name)
        a.lifetime = .keepAlways
        add(a)
    }

    /// Screenshots every half second until `done` holds or `seconds` pass.
    private func film(_ name: String, seconds: Double, until done: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            shot(name)
            if done() { return true }
            usleep(500_000)
        }
        shot(name)
        return done()
    }

    // MARK: - The harness

    private func arm(_ marker: String, _ plan: [String]) {
        http("POST", "arm", body: try? JSONSerialization.data(withJSONObject: ["marker": marker, "plan": plan]))
    }

    private func posts(_ marker: String) -> [Post] {
        guard let data = http("GET", "state"), let state = try? JSONDecoder().decode(State.self, from: data) else { return [] }
        return state.posts.filter { $0.text.contains(marker) }
    }

    private func waitPosts(_ marker: String, count: Int, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if posts(marker).count >= count { return true }
            usleep(250_000)
        }
        return false
    }

    private func serverRows(_ sessionId: String, _ text: String) -> Rows? {
        var parts = URLComponents()
        parts.queryItems = [
            URLQueryItem(name: "kind", value: "session"), URLQueryItem(name: "id", value: sessionId),
            URLQueryItem(name: "text", value: text),
        ]
        guard let data = http("GET", "rows" + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")) else { return nil }
        return try? JSONDecoder().decode(Rows.self, from: data)
    }

    private func waitRows(_ sessionId: String, _ text: String, timeout: TimeInterval, _ ok: (Rows) -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let rows = serverRows(sessionId, text), ok(rows) { return true }
            usleep(500_000)
        }
        return false
    }

    /// A step for the proof video's captions (no-op without `WALNUT_UITEST_VIDEO_MARKS`).
    private func videoMark(_ event: String) {
        guard let base = ProcessInfo.processInfo.environment["WALNUT_UITEST_VIDEO_MARKS"], !base.isEmpty,
              let url = URL(string: base + "/mark?event=" + event) else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 35
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { _, _, _ in done.signal() }.resume()
        _ = done.wait(timeout: .now() + 40)
    }

    @discardableResult
    private func http(_ method: String, _ path: String, body: Data? = nil) -> Data? {
        guard let url = URL(string: server + "/__uitest/" + path) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        request.timeoutInterval = 30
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
