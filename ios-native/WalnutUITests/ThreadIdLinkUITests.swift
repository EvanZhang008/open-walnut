import XCTest

/// A thread id an agent writes in a chat (`th-0a1b2c3d4e5f`) is a link while the server's switch
/// thread_id_links is on: a tap asks the server which task holds the thread and shows that card on
/// the task's Threads page. An id no thread has says so in a notice, and the chat stays.
final class ThreadIdLinkUITests: XCTestCase {
    private static let known = "th-0a1b2c3d4e5f"
    private static let unknown = "th-1b2c3d4e5f60"
    private static let holder = "task-garden-plan"
    private static let holderSession = "sess-garden-plan"
    private static let at = "2026-12-15T08:00:00.000Z"
    private var fixture: ChatPlaceFixtureServer?

    private static let holderRow: [String: Any] = {
        var row = ChatPlaceFixtureServer.taskRow(id: holder, title: "Plan the vegetable garden", phase: "IN_PROGRESS")
        row["threads_on"] = true
        row["session_ids"] = [holderSession]
        row["session_id"] = holderSession
        return row
    }()
    private static let threads: [String: Any] = [
        "task_id": holder, "shown_count": 1, "closed_count": 0,
        "threads": [["id": known, "title": "Which pump to buy", "state": "answered", "shown": true, "createdAt": at, "updatedAt": at,
                     "messages": [["id": "tm-1", "at": at, "text": "Which pump?", "via": "chat",
                                   "answer": ["text": "The small one is enough.", "at": at]]]]] as [Any],
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
        var options = ChatPlaceFixtureServer.Options()
        options.history[ChatPlaceFixtureServer.askSessionID] = [ChatPlaceFixtureServer.historyRow(
            role: "assistant", text: "The pump is settled in \(Self.known) already.\n\nThe old one was \(Self.unknown) before.", at: Self.at)]
        options.history[Self.holderSession] = [ChatPlaceFixtureServer.historyRow(role: "assistant", text: "The beds are planned.", at: Self.at)]
        let server = try ChatPlaceFixtureServer(options: options)
        server.extraRoutes = { method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": ["threads": true, "task_threads": true, "thread_id_links": true]]])
            case ("GET", "/api/v1/tasks"): return (200, ["tasks": [Self.holderRow], "syncedAt": Self.at])
            case ("GET", "/api/v1/sessions/\(Self.holderSession)"):
                return (200, ChatPlaceFixtureServer.sessionDetail(Self.holderSession, task: Self.holder, title: "Plan the vegetable garden"))
            case ("GET", "/api/v1/tasks/\(Self.holder)"): return (200, ["task": Self.holderRow])
            case ("GET", "/api/v1/tasks/\(Self.holder)/threads"): return (200, Self.threads)
            case ("GET", "/api/v1/threads/\(Self.known)/holder"):
                return (200, ["thread_id": Self.known, "task_id": Self.holder, "title": "Which pump to buy", "closed": false])
            case ("GET", "/api/v1/threads/\(Self.unknown)/holder"):
                return (404, ["error": ["code": "no_thread", "message": "no thread has this id"]])
            default: return nil
            }
        }
        try server.start()
        fixture = server
    }

    override func tearDown() { fixture?.stop(); fixture = nil }

    func testATappedThreadIdOpensItsCardAndAnUnknownOneSaysSo() throws {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", fixture!.url, "-walnut.deviceToken", token])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 3) { field.tap(); field.typeText(token); app.buttons["setup.connect"].tap() }
        let menu = app.buttons["chat.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        menu.tap()
        let picker = app.segmentedControls["chat.drawer.viewSwitch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "no drawer")
        if picker.buttons["Chats"].exists, !picker.buttons["Chats"].isSelected { picker.buttons["Chats"].tap() }
        let ask = app.buttons["chat.drawer.ask.\(ChatPlaceFixtureServer.askTaskID)"]
        XCTAssertTrue(ask.waitForExistence(timeout: 30), "no ask in the drawer")
        ask.tap()

        let gone = app.links.matching(NSPredicate(format: "label CONTAINS %@", Self.unknown)).firstMatch
        XCTAssertTrue(gone.waitForExistence(timeout: 30), "the id in the chat is no link")
        gone.tap()
        let notice = app.descendants(matching: .any)["thread.link.note"].firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "an id no thread has said nothing")
        shot(app, "1-no-thread-notice")

        let link = app.links.matching(NSPredicate(format: "label CONTAINS %@", Self.known)).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 10), "the known id is no link")
        link.tap()
        let card = app.descendants(matching: .any)["org.thread.\(Self.known)"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 20), "the tap did not show the thread's card")
        // A plain task's Threads are on its session's page, under the task's name (a lead's have a page of their own).
        let title = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "session.title", "Plan the vegetable garden")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the card is not on its task's page")
        shot(app, "2-the-card")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
