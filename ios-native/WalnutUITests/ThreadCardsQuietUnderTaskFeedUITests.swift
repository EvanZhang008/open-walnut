import XCTest

/// The Threads page with two dozen cards stays still while other tasks change.
///
/// 2026-12-17: on a real account (825 tasks, about 40 task changes a minute from the live feed) the
/// Threads page lagged while he scrolled and typed: each card looked its chips' tasks up in the
/// store's whole list, so every change to any task redrew every card (measured on a copy of that
/// account: 321 card draws in 90 s, 36 after the fix; typing, 3 frames over 100 ms, then none).
///
/// Here: 800 tasks, a page of open threads whose cards each name some of them, and a task change
/// every second through the feed's own reducer (`-walnut.debugTasksTick`, DEBUG). The app counts its
/// own card draws (`debug.threadsPerf`); over 15 s of changes to tasks no card names, the cards must
/// not be drawn again and again. No test query runs while the changes come.
final class ThreadCardsQuietUnderTaskFeedUITests: XCTestCase {
    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let taskCount = 800
    private static let threadCount = 24
    private var fixture: ChatPlaceFixtureServer?

    /// The Threads switches a long-time account has on (product flags of `src/core/experimental.ts`).
    private static let flags: [String: Bool] = Dictionary(uniqueKeysWithValues: [
        "task_threads", "threads", "threads_modes", "threads_card_boxes", "threads_card_full", "threads_card_whole",
        "threads_card_reasons", "threads_box_input", "threads_ack_stays", "threads_ack_every_card", "threads_ack_clear",
        "threads_close_settled", "threads_done_group", "threads_fold_by_state", "threads_feed_stable", "threads_holding_ack",
        "threads_one_card", "threads_one_matter", "threads_reply_is_card", "threads_reply_tag", "threads_layers",
        "threads_chat_cards", "threads_chat_first", "threads_list_hidden", "thread_id_links", "ack_means_known",
    ].map { ($0, true) })

    private static func iso(_ minutes: Int) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(Double(minutes - 600) * 60))
    }

    private static func taskRow(_ id: String, title: String) -> [String: Any] {
        ["id": id, "title": title, "status": "todo", "phase": "IN_PROGRESS", "priority": "none", "project": "Work",
         "created_at": iso(0), "updated_at": iso(0)]
    }

    private static func nodeRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the vegetable garden", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    /// Open threads, each answered, each naming two of the last tasks of the list as its chips (the
    /// feed's changes walk the list from its start, so none of them is a task a card names).
    private static func threads() -> [String: Any] {
        let rows: [[String: Any]] = (0..<threadCount).map { i in
            let answer = "The \(i)th answer: the build ran, two checks passed and one waits on a review. " +
                String(repeating: "More words of the answer. ", count: 6)
            return [
                "id": String(format: "th-%06x", i), "title": "Thread \(i)", "state": ["answered", "needs", "working"][i % 3],
                "shown": true, "createdAt": iso(i), "updatedAt": iso(i + 300), "tasks": ["feed-\(taskCount - 1 - i * 2)", "feed-\(taskCount - 2 - i * 2)"],
                "messages": [["id": "tm-\(i)", "at": iso(i), "text": "Question \(i)?", "via": "chat",
                              "answer": ["text": answer, "at": iso(i + 1)]]],
            ]
        }
        return ["task_id": taskID, "threads": rows, "shown_count": threadCount, "closed_count": 0]
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        let server = try ChatPlaceFixtureServer()
        let tasks = [Self.nodeRow()] + (0..<Self.taskCount).map { Self.taskRow("feed-\($0)", title: "Feed task \($0)") }
        server.extraRoutes = { method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"): return (200, ["config": ["experimental": Self.flags]])
            case ("GET", "/api/v1/tasks"): return (200, ["tasks": tasks, "syncedAt": Self.iso(600)])
            case ("GET", task): return (200, ["task": Self.nodeRow()])
            case ("GET", "\(task)/threads"):
                if target.contains("closed=1") { return (200, ["task_id": Self.taskID, "threads": [] as [Any], "closed_count": 0]) }
                return (200, Self.threads())
            case ("GET", "/api/v1/sessions/\(Self.sessionID)/transcript"):
                return (200, ["sessionId": Self.sessionID, "messages": [] as [Any], "truncated": false])
            default: return nil
            }
        }
        try server.start()
        fixture = server
    }

    override func tearDown() { fixture?.stop(); fixture = nil }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func cardDraws(_ app: XCUIApplication) -> Int? {
        let label = element(app, "debug.threadsPerf").label
        return label.split(separator: " ").first { $0.hasPrefix("card=") }.flatMap { Int($0.dropFirst(5)) }
    }

    func testCardsAreNotRedrawnWhenOtherTasksChange() throws {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", fixture!.url, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadsPerf", "YES", "-walnut.debugTasksTick", "1"])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 3) { field.tap(); field.typeText(token); app.buttons["setup.connect"].tap() }
        let menu = app.buttons["chat.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        menu.tap()
        let picker = app.segmentedControls["chat.drawer.viewSwitch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "no drawer")
        if picker.buttons["Chats"].exists, !picker.buttons["Chats"].isSelected { picker.buttons["Chats"].tap() }
        let ask = app.buttons["chat.drawer.ask.\(Self.taskID)"]
        XCTAssertTrue(ask.waitForExistence(timeout: 30), "no ask in the drawer")
        ask.tap()
        let card = element(app, "org.thread.th-000000")
        XCTAssertTrue(card.waitForExistence(timeout: 40), "the Threads page drew no card")
        // The reads and the first draws settle.
        Thread.sleep(forTimeInterval: 6)
        let before = try XCTUnwrap(cardDraws(app), "no card count (a DEBUG build with -walnut.debugThreadsPerf)")
        // Fifteen changes to tasks no card names, with no test query in between.
        Thread.sleep(forTimeInterval: 15)
        let after = try XCTUnwrap(cardDraws(app))
        print("[measured] card draws over 15 s of other tasks' changes: \(after - before) (before \(before))")
        // Before the fix every change redrew every card on screen: 15 changes, several cards each.
        // A draw or two of a card for another reason (its clock) still passes.
        XCTAssertLessThan(after - before, 15, "the cards are drawn again on other tasks' changes")
    }
}
