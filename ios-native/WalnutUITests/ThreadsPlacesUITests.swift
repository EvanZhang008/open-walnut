import XCTest

/// The Filter key over a VP's Threads (experiment `threads_by_place`): a project alone, kept over a relaunch, one he does
/// not want to see left out, and each brought back with one press. Paired to `ChatPlaceFixtureServer` (a loopback server
/// this runner hosts; nobody's data).
final class ThreadsPlacesUITests: XCTestCase {
    private var fixture: ChatPlaceFixtureServer?
    private static let task = ChatPlaceFixtureServer.askTaskID, session = ChatPlaceFixtureServer.askSessionID
    private static let door = "th-7c0000a1", shelf = "th-7c0000a2", roses = "th-7c0000a3"

    private static let longVp = "Grounds, greenhouse and the two far allotments VP"

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    private static func thread(_ id: String, _ title: String, project: String, minute: Int, vp: String? = nil) -> [String: Any] {
        var place: [String: Any] = ["project": project, "leader": ["id": "lead-\(project)", "title": "\(project) work"]]
        if let vp { place["vp"] = ["id": String(vp.prefix(5)).lowercased(), "title": vp] }
        return ["id": id, "title": title, "state": "answered", "reply": "The team has a first plan for it.",
         "messages": [["id": "tm-\(id.suffix(4))", "at": "2026-12-04T09:0\(minute):00.000Z", "text": "How is it going?", "via": "chat",
                       "answer": ["text": "The team has a first plan for it.", "at": "2026-12-04T09:1\(minute):00.000Z"]]],
         "createdAt": "2026-12-04T09:00:00.000Z", "updatedAt": "2026-12-04T09:1\(minute):00.000Z", "shown": true, "counted": true,
         "owner": ["task_id": "task-\(id)"], "where": place]
    }

    private func start(ceo: Bool = false) throws {
        var row = ChatPlaceFixtureServer.taskRow(id: Self.task, title: "Home lead", phase: "IN_PROGRESS")
        row["session_ids"] = [Self.session]
        row["session_id"] = Self.session
        row["org_role"] = ceo ? "main" : "lead"
        row["threads_only"] = true
        let house = ceo ? "House VP" : nil, grounds = ceo ? Self.longVp : nil
        let threads = [Self.thread(Self.door, "Hang the oven door", project: "Kitchen", minute: 3, vp: house),
                       Self.thread(Self.shelf, "Spice shelf", project: ceo ? "Pantry" : "Kitchen", minute: 2, vp: house),
                       Self.thread(Self.roses, "Cut the roses", project: "Garden", minute: 1, vp: grounds)]
        let server = try ChatPlaceFixtureServer()
        server.extraRoutes = { [row] method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": ["threads_modes": true, "threads_by_place": true, "threads_card_view": true, "threads_fold_by_state": true]]])
            case ("GET", "/api/v1/tasks"): return (200, ["tasks": [row], "syncedAt": "2026-12-04T10:00:00.000Z"])
            case ("GET", "/api/v1/tasks/\(Self.task)"): return (200, ["task": row])
            case ("GET", "/api/v1/tasks/\(Self.task)/threads"): return (200, ["threads": threads, "closed_count": 0, "shown_count": 3])
            default: return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launch(_ thread: String, keeps: Bool = false) throws -> XCUIApplication {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.task) \(thread)"] + (keeps ? [UITestLaunch.keepViewsArgument, "YES"] : []))
        app.pairIfAsked(token)
        XCTAssertTrue(card(app, thread).waitForExistence(timeout: 45), "the card is not on the page")
        return app
    }

    private func card(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)["org.thread.\(id)"].firstMatch }

    private func press(_ app: XCUIApplication, _ id: String) {
        let key = app.buttons["org.threads.places\(id)"].firstMatch
        XCTAssertTrue(key.waitForExistence(timeout: 10), "no key org.threads.places\(id)")
        if !key.isHittable { _ = scrollList(app, key, up: true, tries: 6, band: { listBand(app) }) { distanceIntoBand($0, listBand(app)) } }
        key.tap()
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func testAProjectAloneIsKeptAndOneLeftOutComesBack() throws {
        try start()
        var app = try launch(Self.roses)
        // A run that stopped halfway left its choice on this simulator.
        if app.buttons["org.threads.places.clear"].firstMatch.waitForExistence(timeout: 2) { press(app, ".clear") }
        XCTAssertTrue(app.buttons["org.threads.places"].firstMatch.waitForExistence(timeout: 10), "a VP with two projects has no Filter key")
        shot(app, "1-key")

        press(app, "")
        shot(app, "2-places")
        press(app, ".pick.p:kitchen")
        press(app, ".done")
        XCTAssertTrue(card(app, Self.roses).waitForNonExistence(timeout: 5), "a card of the other project is still drawn")
        XCTAssertTrue(card(app, Self.shelf).exists, "a card of the chosen project is gone")
        XCTAssertEqual(app.buttons["org.threads.places"].firstMatch.label, "Filter: Kitchen")
        shot(app, "3-kitchen")

        // The Card view, from the same row, goes through the chosen project alone.
        let look = app.buttons["org.threads.look"].firstMatch
        XCTAssertEqual(look.frame.midY, app.buttons["org.threads.places"].firstMatch.frame.midY, accuracy: 8, "the two keys are not on one row")
        look.tap()
        let left = app.descendants(matching: .any)["org.card.left"].firstMatch
        XCTAssertTrue(left.waitForExistence(timeout: 10), "no Card view")
        XCTAssertEqual(left.label, "2 left", "it goes through threads he left out")
        shot(app, "3-one-at-a-time")
        app.buttons["org.threads.look"].firstMatch.tap()
        XCTAssertTrue(card(app, Self.shelf).waitForExistence(timeout: 10), "the list did not come back")

        UITestLaunch.terminate()
        app = try launch(Self.door, keeps: true)
        XCTAssertEqual(app.buttons["org.threads.places"].firstMatch.label, "Filter: Kitchen", "his choice was not kept")
        XCTAssertFalse(card(app, Self.roses).exists, "the kept choice draws the other project")
        press(app, ".clear")
        XCTAssertTrue(card(app, Self.roses).waitForExistence(timeout: 5), "one press did not show everything again")

        press(app, "")
        press(app, ".ticks")
        press(app, ".tick.p:garden")
        shot(app, "4-hide-some")
        press(app, ".done")
        press(app, ".done")
        XCTAssertTrue(card(app, Self.roses).waitForNonExistence(timeout: 5), "a project he hid is still drawn")
        shot(app, "5-hidden")
        press(app, ".hidden")
        XCTAssertTrue(card(app, Self.roses).waitForExistence(timeout: 5), "Show them brought nothing back")
    }

    /// The CEO chooses a VP, then one of its projects; a long name is read whole, and the choice is kept.
    func testTheCEOChoosesAVPThenAProject() throws {
        try start(ceo: true)
        var app = try launch(Self.roses)
        if app.buttons["org.threads.places.clear"].firstMatch.waitForExistence(timeout: 2) { press(app, ".clear") }
        press(app, "")
        XCTAssertFalse(app.buttons["org.threads.places.decide"].exists, "the CEO's list offers To decide")
        let long = app.buttons["org.threads.places.pick.vp:groun"].firstMatch
        XCTAssertTrue(long.waitForExistence(timeout: 10), "the second VP is not listed")
        XCTAssertGreaterThan(long.frame.height, app.buttons["org.threads.places.pick.vp:house"].firstMatch.frame.height + 2, "a long name is cut to one line")
        XCTAssertFalse(app.buttons["org.threads.places.pick.vp:house/p:kitchen"].exists, "a VP's projects show before he opens it")
        shot(app, "ceo-1-vps")
        press(app, ".pick.vp:house")
        shot(app, "ceo-2-vp")
        press(app, ".pick.vp:house/p:pantry")
        press(app, ".done")
        XCTAssertTrue(card(app, Self.door).waitForNonExistence(timeout: 5), "a card of the VP's other project is still drawn")
        XCTAssertFalse(card(app, Self.roses).exists, "a card of the other VP is still drawn")
        XCTAssertTrue(card(app, Self.shelf).exists, "a card of the chosen project is gone")
        shot(app, "ceo-3-project")

        UITestLaunch.terminate()
        app = try launch(Self.shelf, keeps: true)
        XCTAssertEqual(app.buttons["org.threads.places"].firstMatch.label, "Filter: Pantry", "his choice was not kept")
        press(app, "")
        press(app, ".pick.vp:groun")
        press(app, ".done")
        XCTAssertTrue(card(app, Self.roses).waitForExistence(timeout: 5), "the other VP's card did not come")
        shot(app, "ceo-4-long-name")
        press(app, ".clear")
        XCTAssertTrue(card(app, Self.door).waitForExistence(timeout: 5), "one press did not show everything again")
    }
}
