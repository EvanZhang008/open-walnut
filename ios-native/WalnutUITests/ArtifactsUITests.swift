import XCTest

/// What a thread and a task hold (experiment artifacts_shown), walked by hand: the tag on a card and that its arrival moves
/// nothing, the list, a link added and taken off, a review's page, the card that has none, the task page, and a search for a
/// review's number. The threads are `WalkData`'s, the rows `ArtifactsData`'s, all invented.
final class ArtifactsUITests: ThreadStagesUITestCase {
    private typealias D = WalkData
    private let rows = ArtifactsData()

    /// The page of threads with two cards: `bike` holds three links, `boat` none.
    private func open(light: Bool, on: Bool = true, held: Bool = false) throws {
        let server = try D(light: light, keeps: [D.boat, D.bike]).serve()
        fixture = server
        rows.join(server, on: on)
        if held { server.holdAnswers { _, path in path == ArtifactsData.path } }
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", server.url, "-walnut.deviceToken", token, "-walnut.debugThreadPush", "\(D.taskID) \(D.bike)"])
        app.pairIfAsked(token)
        XCTAssertTrue(el("session.menu").waitForExistence(timeout: 45), "the task's chat did not open")
        XCTAssertTrue(element(D.bike).waitForExistence(timeout: 30), "the card is not on the page")
        rest(3)
    }

    private func tag(_ card: String) -> XCUIElement { element(card).descendants(matching: .any)["org.thread.artifacts"].firstMatch }
    private func named(_ id: String, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", id, words)).firstMatch
    }
    private func closesList() {
        press("artifacts.done")
        XCTAssertTrue(waitOffScreen(el("artifacts.add.field"), timeout: 10), "the list stayed up")
    }

    // MARK: - On the cards

    func testTheTagItsListAndAReviewsPage() throws {
        try open(light: true, held: true)
        XCTAssertFalse(tag(D.bike).exists, "a tag before the server said what there is")
        shot("01-before-the-answer")
        let before = [D.bike, D.boat].map { element($0).frame }
        fixture?.releaseHeld()
        XCTAssertTrue(tag(D.bike).waitForExistence(timeout: 20), "no tag on the card")
        XCTAssertTrue(waitForLabelMatching(tag(D.bike)) { $0 == "3 artifacts" }, tag(D.bike).label)
        rest(1)
        shot("02-the-tag")
        for (was, card) in zip(before, [D.bike, D.boat]) {
            let now = element(card).frame
            XCTAssertEqual(now.minY, was.minY, accuracy: 1, "the tag moved a card: \(card)")
            XCTAssertEqual(now.height, was.height, accuracy: 1, "the tag changed a card's height: \(card)")
        }
        XCTAssertFalse(tag(D.boat).exists, "a card that holds nothing has a tag")
        XCTAssertEqual(rows.reads.filter { $0.contains("node=") }.count, 1, "more than one request for one task's threads: \(rows.reads)")

        // The list: by kind, each with who made it, a key to take it off only where the server lets one.
        tag(D.bike).tap()
        XCTAssertTrue(named("artifact.row", ArtifactsData.review).waitForExistence(timeout: 10), "the review is not in the list")
        XCTAssertTrue(named("artifact.row", "Made by \(ArtifactsData.maker)").waitForExistence(timeout: 5), "nothing says who made the review")
        XCTAssertTrue(named("artifact.row", "No record of who made it").waitForExistence(timeout: 5), "the ticket does not say that nothing is on record")
        for title in ["Reviews", "Tickets", "Documents"] {
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", title)).firstMatch.waitForExistence(timeout: 5), "no section \(title)")
        }
        XCTAssertEqual(app.buttons.matching(identifier: "artifact.off").count, 1, "a key to take off what stays")
        shot("03-the-list")

        // Refused: the server's own sentence, and the words stay, also through a close.
        rows.refusesNext()
        let field = el("artifacts.add.field")
        field.tap()
        field.typeWhole(ArtifactsData.added)
        press("artifacts.add")
        XCTAssertTrue(el("artifacts.refused").waitForExistence(timeout: 10), "nothing says it was refused")
        XCTAssertEqual(settledLabel(el("artifacts.refused"), ArtifactsData.refusal), ArtifactsData.refusal)
        shot("04-refused")
        closesList()
        tag(D.bike).tap()
        XCTAssertTrue(el("artifacts.add.field").waitForExistence(timeout: 10), "the list did not open again")
        XCTAssertTrue(waitForValue(el("artifacts.add.field"), ArtifactsData.added), "the words are gone")
        press("artifacts.add")
        XCTAssertTrue(named("artifact.row", ArtifactsData.addedName).waitForExistence(timeout: 10), "the added link is not in the list")
        XCTAssertFalse(el("artifacts.refused").exists, "the old refusal still stands")
        XCTAssertEqual(rows.adds, [ArtifactsData.added, ArtifactsData.added])
        shot("05-added")
        let off = app.buttons["Take \(ArtifactsData.addedName) off"].firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: 5), "the added link cannot be taken off")
        // Under the field at the end of the list a row reads as hittable, and the press goes to the field.
        let end = el("artifacts.add.field").frame.minY - 16
        scrollIntoSight(app, off) { (end - 244)...end }
        off.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { !self.named("artifact.row", ArtifactsData.addedName).exists }, "it is still there")
        XCTAssertEqual(rows.removes, [ArtifactsData.added])

        // The review's page, and back to the card by its thread.
        let review = named("artifact.row", ArtifactsData.review)
        if !review.isHittable { app.swipeDown() }
        review.tap()
        XCTAssertTrue(el("artifact.review.title").waitForExistence(timeout: 10), "the review's page did not open")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'In review 0/1'")).firstMatch.waitForExistence(timeout: 5), "where it is, is not said")
        XCTAssertTrue(named("artifact.fact.\(ArtifactsData.makerID)", ArtifactsData.maker).waitForExistence(timeout: 5), "who made it is not said")
        XCTAssertTrue(named("artifact.review.open", ArtifactsData.reviewURL).waitForExistence(timeout: 5), "its link is not there")
        shot("06-a-review")
        press("artifact.fact.\(D.bike)")
        XCTAssertTrue(waitOffScreen(el("artifact.review.title"), timeout: 10), "its thread did not lead back to the card")

        // The card that holds none adds the first from its three dots.
        XCTAssertTrue(toCard(D.boat), "the other card is not on the page")
        rest(1)
        tap(try XCTUnwrap(dots(), "no three dots by the heading"))
        let adds = app.buttons["Add an artifact"].firstMatch
        XCTAssertTrue(adds.waitForExistence(timeout: 5), "the three dots add none")
        shot("07-the-three-dots")
        adds.tap()
        XCTAssertTrue(el("artifacts.none").waitForExistence(timeout: 10), "an empty list does not say so")
        shot("08-none-yet")
        closesList()

        // A file opens from the machine that has it: a press asks where it is.
        XCTAssertTrue(toCard(D.bike), "the first card is not on the page")
        // The last card of the page: brought to the top its tag lies under the pinned heading, which takes the press.
        scrollIntoSight(app, tag(D.bike)) { 244...600 }
        tag(D.bike).tap()
        let file = named("artifact.row", "Sample file A")
        XCTAssertTrue(file.waitForExistence(timeout: 10), "the file is not in the list")
        file.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.rows.looked.contains { $0.contains("sample-a.md") } }, "the file did not open: \(rows.looked)")
        rest(2)
        shot("09-a-file")
    }

    /// The card as it is before the lighter one, and the switch off.
    func testTheOtherCardHasTheTagAndOffThereIsNothing() throws {
        try open(light: false)
        XCTAssertTrue(tag(D.bike).waitForExistence(timeout: 20), "no tag on the card")
        shot("11-the-tag")
        tag(D.bike).tap()
        XCTAssertTrue(named("artifact.row", ArtifactsData.review).waitForExistence(timeout: 10), "the list did not open")
        closesList()
        fixture?.stop()
        UITestLaunch.terminate()

        let asked = rows.reads.count
        try open(light: false, on: false)
        XCTAssertFalse(tag(D.bike).exists, "off, the tag is drawn")
        XCTAssertFalse(element(D.bike).descendants(matching: .any)["org.thread.more"].firstMatch.exists, "off, the card has three dots")
        XCTAssertEqual(rows.reads.count, asked, "off, the phone asked")
        shot("12-off")
    }

    // MARK: - The task page and the search

    func testTheTaskPageAndASearchForAReview() throws {
        try open(light: true)
        press("session.menu")
        let details = app.buttons["session.taskDetails"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 10), "the menu has no Task Details")
        details.tap()
        XCTAssertTrue(app.buttons["task.title"].waitForExistence(timeout: 30), "the task page did not open")
        let row = el("task.prop.artifacts")
        XCTAssertTrue(inSight(row), "the task page has no artifacts")
        XCTAssertTrue(waitForLabelMatching(row) { $0.contains("1 artifact") }, row.label)
        shot("21-the-task-page")
        row.tap()
        XCTAssertTrue(named("artifact.row", ArtifactsData.review).waitForExistence(timeout: 10), "the task's list did not open")
        shot("22-its-list")
        closesList()
        app.navigationBars["Task"].buttons["Done"].tap()
        XCTAssertTrue(waitOffScreen(app.buttons["task.title"], timeout: 10), "the task page stayed up")

        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 20))
        tasks.tap()
        let search = app.searchFields.firstMatch
        if !search.waitForExistence(timeout: 10) { app.swipeDown() }
        XCTAssertTrue(search.waitForExistence(timeout: 15), "no search field")
        search.tap()
        search.typeWhole(ArtifactsData.review)
        XCTAssertTrue(named("search.link.name", ArtifactsData.review).waitForExistence(timeout: 20), "the search does not name the review")
        XCTAssertTrue(named("artifact.fact.\(ArtifactsData.makerID)", ArtifactsData.maker).waitForExistence(timeout: 20), "the search does not say who made it")
        shot("23-the-search")
    }
}

/// `/api/v1/artifacts` and the links of a search, laid over the routes of another fixture. All rows are invented.
final class ArtifactsData: @unchecked Sendable {
    static let path = "/api/v1/artifacts"
    static let review = "CR-1000001", reviewURL = "https://reviews.example.com/CR-1000001"
    static let maker = "Sample task A", makerID = "task-sample-a"
    static let added = "https://docs.example.com/sample-b", addedName = "sample-b"
    static let refusal = "A thread takes at most 20 links of its own. Take one off first."

    private let lock = NSLock()
    private var refuses = false
    private var asked: [String] = [], put: [String] = [], taken: [String] = [], located: [String] = []
    private var rows: [[String: Any]] = [
        ["target": reviewURL, "group": "review", "name": review, "title": "Sample change A", "how": "made", "by": ["id": makerID, "title": maker],
         "status": ["tone": "waiting", "text": "In review 0/1"], "at": "2026-01-05T12:00:00.000Z"],
        ["target": "https://tickets.example.com/T-1000001", "group": "ticket", "name": "T-1000001", "how": "linked", "who": "unknown"],
        ["target": "/tmp/sample/sample-a.md", "group": "doc", "name": "Sample file A", "how": "linked", "who": "user", "own": true, "off": true],
    ]

    private func locked<T>(_ body: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return body() }
    var reads: [String] { locked { asked } }
    var adds: [String] { locked { put } }
    var removes: [String] { locked { taken } }
    /// Where the app asked for a file.
    var looked: [String] { locked { located } }
    func refusesNext() { locked { refuses = true } }

    func join(_ server: ChatPlaceFixtureServer, on: Bool) {
        let before = server.extraRoutes
        server.extraRoutes = { [self] method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                guard on, let (status, answer) = before?(method, target, body), var all = answer as? [String: Any], var config = all["config"] as? [String: Any],
                      var switches = config["experimental"] as? [String: Any] else { return before?(method, target, body) }
                switches["artifacts_shown"] = true
                config["experimental"] = switches
                all["config"] = config
                return (status, all)
            case ("GET", Self.path):
                return (200, read(target))
            case ("POST", Self.path):
                return write((try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:])
            case ("GET", "/api/v1/files/locate"):
                locked { located.append(target) }
                return (200, ["found": false, "missing": true, "path": "/tmp/sample/sample-a.md", "checked": ["Local"]] as [String: Any])
            case ("GET", "/api/v1/search"):
                let maker: [String: Any] = ["id": Self.makerID, "title": Self.maker, "at": "2026-01-05T12:00:00.000Z"]
                let link: [String: Any] = ["target": Self.reviewURL, "kind": "cr", "made_by": maker,
                                           "threads": [["id": WalkData.bike, "title": "Sample thread A", "node": WalkData.taskID]]]
                return (200, ["results": [] as [Any], "links": target.contains("q=\(Self.review)&") ? [link] : []] as [String: Any])
            default:
                return before?(method, target, body)
            }
        }
    }

    private func read(_ target: String) -> [String: Any] {
        locked {
            asked.append(target)
            if target.contains("node="), !target.contains("thread=") { return ["threads": [WalkData.bike: rows, WalkData.boat: []]] }
            if target.contains("task=") {
                return ["artifacts": [rows[0]], "threads": [["id": WalkData.bike, "title": "Sample thread A", "node": WalkData.taskID]]]
            }
            return ["artifacts": target.contains(WalkData.bike) ? rows : []]
        }
    }

    private func write(_ json: [String: Any]) -> (Int, Any) {
        locked {
            if let add = json["add"] as? String {
                put.append(add)
                if refuses { refuses = false; return (409, ["error": ["code": "full", "message": Self.refusal]]) }
                rows.append(["target": add, "group": "doc", "name": Self.addedName, "how": "linked", "who": "user", "own": true, "off": true])
            } else if let off = json["remove"] as? String {
                taken.append(off)
                rows.removeAll { $0["target"] as? String == off }
            }
            return (200, ["artifacts": rows, "changed": true] as [String: Any])
        }
    }
}
