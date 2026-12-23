import XCTest

/// OPENING A LARGE SESSION AGAIN PUTS ITS ROWS ON SCREEN WITHOUT WAITING FOR THE NETWORK.
///
/// 2026-12-18, the owner's phone on build 292: every open of a large session page waited for the
/// server before it drew a single row. Its first rows came 120 to 880 ms after the page's read
/// began, the fresh ones 520 to 1950 ms, against a budget of 0.3 s a tap. The page now draws the
/// rows it held when last left (`SessionPageCopy`) and the server's reads reconcile over them.
///
/// The guard counts the server's answers the rows waited for, never a clock: every transcript
/// read is held until the test lets it go, so the first open (nothing kept yet, the control)
/// can have no rows while they are held, and the open again must have its rows on screen with
/// none of them answered. A wall-clock budget here failed on GitHub's slower simulator (main CI
/// run 50339467460: 916 ms) with nothing waiting on the network. The time from the tap is still
/// measured (the app's `SessionOpenClock` line) and printed, for the phone's own budget.
///
/// Each run is a new fixture server on a new port, and the phone keeps its copies per server, so
/// the first open never finds a copy from an earlier test.
///
/// The session is the owner's in size and shape (synthetic text): 144 rows (user, replies with
/// tables and a reply of about 11,000 characters, thinking, tool calls) and 334 threads.
final class SessionOpenSpeedUITests: XCTestCase {
    /// The phone's budget from the tap to rows on screen (printed, not asserted: see above).
    static let budgetMs = 300

    private var fixture: ChatPlaceFixtureServer?
    private static let transcript = "/api/v1/sessions/\(BigSession.sessionID)/transcript"

    override func setUpWithError() throws {
        continueAfterFailure = false
        let server = try ChatPlaceFixtureServer()
        let task = "/api/v1/tasks/\(BigSession.taskID)"
        server.extraRoutes = { method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": ["phone_session_page_copy": true]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [BigSession.taskRow()], "syncedAt": ISO8601DateFormatter().string(from: Date())])
            case ("GET", task): return (200, ["task": BigSession.taskRow()])
            case ("GET", "\(task)/threads"):
                if target.contains("closed=1") { return (200, ["task_id": BigSession.taskID, "threads": [] as [Any], "closed_count": 0]) }
                return (200, BigSession.threads)
            case ("GET", Self.transcript): return (200, BigSession.transcript)
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"): return (200, ["ok": true])
            default: return nil
            }
        }
        try server.start()
        fixture = server
    }

    override func tearDown() { fixture?.stop(); fixture = nil }

    private func holdTranscripts() {
        fixture?.holdAnswers { method, path in method == "GET" && path.hasPrefix(Self.transcript) }
    }

    func testASessionOpenedBeforeShowsItsRowsWithNoServerAnswer() throws {
        let app = launchPaired()
        // First open, every transcript read held: nothing of it on this phone yet, so no rows.
        holdTranscripts()
        openTheSession(app)
        let first = try waitForOpens(1)[0]
        XCTAssertEqual(first["from"], "tap", "the first open was not timed from its tap: \(first)")
        // The control: the clock reports an open still short of its rows after `reportAfter`.
        XCTAssertEqual(first["ms"], "-", "the first open had rows with every transcript read held: \(first)")
        // Its rows arrive; leaving the page keeps them on the phone.
        fixture?.releaseHeld()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Question 23' OR label CONTAINS 'Where it stands (23)'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the first open's rows never came once the server answered")
        app.leaveChatPeerForTheChat()
        // Again, from the same row, every transcript read held: only rows the phone kept can show.
        holdTranscripts()
        openTheSession(app)
        let again = try waitForOpens(2)[1]
        fixture?.releaseHeld()
        print("[measured] open again: \(again["ms"] ?? "-") ms from the tap to rows on screen (budget \(Self.budgetMs) ms), no server answer yet: \(again)")
        XCTAssertEqual(again["from"], "tap", "the second open was not timed from its tap: \(again)")
        XCTAssertNotEqual(again["ms"], "-", "opening a session this phone had opened waited for the server to show its rows: \(again)")
        XCTAssertEqual(again["freshMs"], "-", "the server answered a held read: \(again)")
        XCTAssertGreaterThan(Int(again["rows"] ?? "") ?? 0, 0, "the second open showed no rows: \(again)")

        // The first open of a new run of the app: the copy is on disk only, and the app reads it
        // into memory as it comes to the front (`SessionPageCopy.holdRecent`). Left for the chat
        // first, so the new run does not start on the session itself.
        app.leaveChatPeerForTheChat()
        app.terminate()
        let relaunched = launchPaired()
        holdTranscripts()
        openTheSession(relaunched)
        let fresh = try waitForOpens(3)[2]
        fixture?.releaseHeld()
        print("[measured] first open after a launch: \(fresh["ms"] ?? "-") ms from the tap to rows on screen (budget \(Self.budgetMs) ms), no server answer yet: \(fresh)")
        XCTAssertEqual(fresh["from"], "tap", "the first open after a launch was not timed from its tap: \(fresh)")
        XCTAssertNotEqual(fresh["ms"], "-", "the first open after a launch waited for the server to show its rows: \(fresh)")
        XCTAssertEqual(fresh["freshMs"], "-", "the server answered a held read: \(fresh)")
        XCTAssertGreaterThan(Int(fresh["rows"] ?? "") ?? 0, 0, "the first open after a launch showed no rows: \(fresh)")
    }

    // MARK: - Driving the app

    private func launchPaired() -> XCUIApplication {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", fixture!.url, "-walnut.deviceToken", token])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 3) { field.tap(); field.typeText(token); app.buttons["setup.connect"].tap() }
        app.leaveChatPeerForTheChat()
        return app
    }

    /// The session from the chat sidebar's asks, as the owner opens it.
    private func openTheSession(_ app: XCUIApplication) {
        let menu = app.buttons["chat.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 30), "no sidebar button on the chat")
        // The chat settles first: a tap on a sidebar still sliding in can miss its row.
        Thread.sleep(forTimeInterval: 1)
        menu.tap()
        let picker = app.segmentedControls["chat.drawer.viewSwitch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the sidebar did not open")
        if picker.buttons["Chats"].exists, !picker.buttons["Chats"].isSelected { picker.buttons["Chats"].tap() }
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chat.drawer.ask.'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "the large session is not in the sidebar's asks")
        Thread.sleep(forTimeInterval: 0.5)
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat.composer"].firstMatch.waitForExistence(timeout: 40),
                      "the session page did not open")
    }

    /// The app's `perf: session open` lines of this test's session once there are `count` of them,
    /// each as its fields. Only its session's: the simulator's log also holds the lines of other
    /// runs on it (2026-12-21, lane B: `SessionOpenClockTests` ran first on the same simulator,
    /// and its clock's line for session "s1" was read as this test's first open).
    private func waitForOpens(_ count: Int, timeout: TimeInterval = 40) throws -> [[String: String]] {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            for line in UITestAppLog.shared.text().split(separator: "\n").map(String.init)
            where line.contains("perf: session open") && !openLines.contains(line) {
                let open = Self.fields(Substring(line))
                guard open["sessionId"] == BigSession.sessionID else { continue }
                openLines.append(line)
                opens.append(open)
            }
            if opens.count >= count { return opens }
            _ = UITestAppLog.shared.waitForBatch(after: Date(), timeout: 2)
        } while Date() < end
        XCTFail("the app logged \(opens.count) of \(count) session opens in \(Int(timeout)) s: \(opens)")
        throw MissingOpens()
    }

    private struct MissingOpens: Error {}

    /// Every open read so far, kept: the log hands out its last 400 lines only, and a relaunch
    /// logs enough to push the earlier opens out of them.
    private var openLines: [String] = []
    private var opens: [[String: String]] = []

    private static func fields(_ line: Substring) -> [String: String] {
        var out: [String: String] = [:]
        for word in line.split(separator: " ") {
            guard let eq = word.firstIndex(of: "=") else { continue }
            out[String(word[..<eq])] = String(word[word.index(after: eq)...])
        }
        return out
    }
}

/// A session the owner's size and shape, in made-up words.
private enum BigSession {
    static let taskID = ChatPlaceFixtureServer.askTaskID
    static let sessionID = ChatPlaceFixtureServer.askSessionID

    static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Large session", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        return row
    }

    private static func at(_ minutesAgo: Int) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date(timeIntervalSince1970: 1_797_000_000).addingTimeInterval(-Double(minutesAgo) * 60))
    }

    /// Mixed scripts, as his messages are (test data only).
    private static let cjk = "\u{6253}\u{5F00}\u{5927}\u{4F1A}\u{8BDD}\u{65F6}\u{4E3B}\u{7EBF}\u{7A0B}\u{5728}\u{6392}\u{6587}\u{5B57}"

    private static func table(_ n: Int) -> String {
        var rows = ["| Step | What it waits on | Time (ms) | \(cjk) |", "|---|---|---|---|"]
        for r in 0..<6 { rows.append("| \(r + 1) | the reply of read \(n)-\(r), then its rows | \(120 + r * 35) | \(cjk) \(r) |") }
        return rows.joined(separator: "\n")
    }

    private static func reply(_ i: Int) -> String {
        var text = "**Where it stands (\(i)).** The page opened and \(cjk). Each step below names what it waited on.\n\n"
        if i % 3 == 0 { text += table(i) + "\n\n" }
        text += String(repeating: "A longer paragraph that wraps over several lines on a phone, with words of \(cjk) between. ", count: 3)
        // One reply as long as his longest (about 11,000 characters).
        if i == 13 { text += String(repeating: "\n\nAnother section of a long report, line after line, \(cjk).", count: 150) }
        return text
    }

    static let transcript: [String: Any] = {
        var messages: [[String: Any]] = []
        var minute = 600
        func add(_ row: [String: Any]) {
            var row = row
            row["timestamp"] = at(minute)
            minute -= 1
            messages.append(row)
        }
        // 29 turns: the user's message, thinking and tool calls, then a reply (27 of them).
        for i in 0..<29 {
            add(["role": "user", "text": "Question \(i): why did \(cjk)? Please check it.", "sentBy": "person"])
            for j in 0..<2 where messages.count < 144 {
                add(["role": "assistant", "kind": "thinking", "text": "Thinking about step \(j) of question \(i)."])
                add(["role": "assistant", "kind": "tool", "text": "Bash", "detail": "read the log for question \(i), step \(j)",
                     "resultPreview": "line one of its output\nline two of its output"])
            }
            if i < 27 { add(["role": "assistant", "text": reply(i)]) }
        }
        return ["sessionId": sessionID, "exportedAt": at(0), "truncated": false, "rich": true, "pageable": false,
                "messages": Array(messages.prefix(144))]
    }()

    static let threads: [String: Any] = {
        let list: [[String: Any]] = (0..<334).map { i in
            [
                "id": "th-big\(String(format: "%05d", i))", "title": "Thread \(i): \(cjk)",
                "state": i % 5 == 0 ? "working" : "answered",
                "reply": "**Latest:** step \(i) is done. \(cjk). " + String(repeating: "Background for this thread. ", count: 6),
                "latest": "step \(i) done", "latest_at": at(i),
                "messages": [["id": "tm-big\(i)", "at": at(i + 2), "text": "Where are we on step \(i)?", "via": "chat"]],
                "createdAt": at(i + 2), "updatedAt": at(i), "shown": i < 18,
            ]
        }
        return ["task_id": taskID, "threads": list, "shown_count": 18, "closed_count": 0]
    }()
}
