import XCTest

/// The unlink key on every team row, against a real server with one team (a leader and three
/// workers, `tests/ui/team-unlink-server.ts`, run by `tests/ui/run-team-unlink-ui.sh`). The
/// leader's page releases one worker from its Team section and one from its Workers list; a
/// worker's own page leaves its leader from its Leader row. Each key shows at rest, a released
/// row leaves at once, and the server holds no leader for it afterwards. Skips without a
/// pairing, like every paired UI test here.
final class TeamUnlinkUITests: XCTestCase {

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func env(_ name: String) -> String? {
        let value = ProcessInfo.processInfo.environment[name]
        return (value?.isEmpty ?? true) ? nil : value
    }

    private func launchPaired() throws -> XCUIApplication {
        guard let server = env("WALNUT_UITEST_SERVER"), let token = env("WALNUT_UITEST_TOKEN"),
              env("WALNUT_UITEST_TEAM_UNLINK") != nil
        else { throw XCTSkip("run through ios-native/tests/ui/run-team-unlink-ui.sh") }
        return UITestLaunch.launch([
            "-walnut.serverUrl", UITestLaunch.pairedServer(server),
            "-walnut.deviceToken", token,
        ])
    }

    private func openBoard(_ app: XCUIApplication) {
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 30), "the tab bar never appeared")
        tasks.tap()
        let scrim = app.descendants(matching: .any)["tasks.drawer.scrim"]
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10), "no board button on the Tasks page")
            menu.tap()
        }
    }

    /// Tap the task's board row: a task with no session opens its task page.
    private func openTaskPage(_ app: XCUIApplication, _ taskId: String) {
        let row = app.descendants(matching: .any).matching(identifier: "board.row.\(taskId)").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 45), "no board row for \(taskId)")
        waitStill(row)
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["task.detail.scroll"].waitForExistence(timeout: 20), "the task page never opened")
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Raise the sheet to its full height, then scroll the task page until `target` lies whole
    /// in view (the closed-loop helper, ListScroll.swift).
    private func reveal(_ app: XCUIApplication, _ target: XCUIElement, _ what: String) {
        XCTAssertTrue(target.waitForExistence(timeout: 20), "no \(what)")
        let grabber = app.buttons["Sheet Grabber"].firstMatch
        if grabber.exists, (grabber.value as? String) == "Half screen" {
            grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)))
            XCTAssertTrue(waitToMatch(grabber, "value != 'Half screen'", timeout: 15), "the sheet stayed at its half height")
        }
        XCTAssertTrue(revealInList(app, target), "the \(what) is not on screen to tap")
    }

    private func gone(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 10) {
        let left = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [left], timeout: timeout), .completed, "\(what) is still there")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// The leader each task has on the server now (`GET <control>/state`), "" for none.
    private func serverLeaders() throws -> [String: String] {
        guard let control = env("WALNUT_UITEST_TEAM_CONTROL"), let url = URL(string: control + "/state") else {
            throw XCTSkip("no fixture control")
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 15
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        URLSession.shared.dataTask(with: request) { data, _, _ in box.data = data; done.signal() }.resume()
        _ = done.wait(timeout: .now() + 20)
        let json = try JSONSerialization.jsonObject(with: try XCTUnwrap(box.data)) as? [String: Any]
        var out: [String: String] = [:]
        for t in json?["tasks"] as? [[String: Any]] ?? [] {
            if let id = t["id"] as? String { out[id] = t["parent_task_id"] as? String ?? "" }
        }
        return out
    }

    private final class Box: @unchecked Sendable { var data: Data? }

    func testALeaderReleasesWorkersFromItsTeamSectionAndItsWorkersList() throws {
        guard let leader = env("WALNUT_UITEST_TEAM_LEADER"), let first = env("WALNUT_UITEST_TEAM_FIRST"),
              let second = env("WALNUT_UITEST_TEAM_SECOND") else { throw XCTSkip("no fixture team") }
        let app = try launchPaired()
        openBoard(app)
        openTaskPage(app, leader)

        // The Team section: every worker's row ends with the key, at rest.
        let teamKey = element(app, "task.team.unlink.\(first)")
        reveal(app, teamKey, "unlink key on the first worker's Team row")
        XCTAssertTrue(element(app, "task.team.unlink.\(second)").exists, "the second worker's Team row has no key")
        XCTAssertEqual(teamKey.label, "Release Draft the release notes from Ship the spring release")
        shot(app, "1-leader-team-section")
        XCTAssertTrue(element(app, "task.relative.unlink.\(first)").exists, "the first worker's Workers row has no key")
        teamKey.tap()
        gone(teamKey, "the released worker's Team row")
        // It leaves the Workers list below too, not only the Team section.
        gone(element(app, "task.relative.unlink.\(first)"), "the released worker's Workers row")
        XCTAssertTrue(element(app, "task.team.unlink.\(second)").exists, "the other worker left with it")
        shot(app, "2-after-team-release")

        // The Workers list: its rows end with the key too.
        let listKey = element(app, "task.relative.unlink.\(second)")
        reveal(app, listKey, "unlink key on the second worker's Workers row")
        shot(app, "3-leader-workers-list")
        XCTAssertTrue(element(app, "task.team.unlink.\(second)").exists, "the second worker's Team row lost its key")
        listKey.tap()
        gone(listKey, "the released worker's Workers row")
        gone(element(app, "task.team.unlink.\(second)"), "the released worker's Team row")
        shot(app, "4-after-workers-release")

        // The server holds no leader for either, and the leader keeps its own place.
        var leaders: [String: String] = [:]
        for _ in 0..<10 {
            leaders = try serverLeaders()
            if leaders[first] == "", leaders[second] == "" { break }
            sleep(1)
        }
        XCTAssertEqual(leaders[first], "", "the server still has a leader for the first worker")
        XCTAssertEqual(leaders[second], "", "the server still has a leader for the second worker")
        XCTAssertEqual(leaders[leader], "")
    }

    func testAWorkerLeavesItsLeaderFromItsOwnPage() throws {
        guard let leader = env("WALNUT_UITEST_TEAM_LEADER"), let own = env("WALNUT_UITEST_TEAM_OWN") else {
            throw XCTSkip("no fixture team")
        }
        let app = try launchPaired()
        openBoard(app)
        openTaskPage(app, own)

        // The worker's page names its leader, and the row ends with the key, at rest.
        let key = element(app, "task.relative.unlink.\(own)")
        reveal(app, key, "unlink key on the Leader row")
        XCTAssertTrue(element(app, "task.relative.\(leader)").exists, "the Leader row is missing")
        XCTAssertTrue(app.staticTexts["Leader"].exists, "the leader's row has no Leader heading")
        XCTAssertEqual(key.label, "Leave Ship the spring release")
        shot(app, "5-worker-leader-row")
        key.tap()
        gone(key, "the Leader row's key")
        gone(element(app, "task.relative.\(leader)"), "the Leader row")
        shot(app, "6-after-leaving")

        var leaders: [String: String] = [:]
        for _ in 0..<10 {
            leaders = try serverLeaders()
            if leaders[own] == "" { break }
            sleep(1)
        }
        XCTAssertEqual(leaders[own], "", "the server still has a leader for the worker")
    }
}
