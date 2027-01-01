import XCTest

/// The phone's Threads match the web's three ways (experiments threads_close_settled and
/// threads_done_group, and threads_reply_is_card): a result he still has to look at reads
/// "Needs you" too, in the one group for him; a thread its agent marked done waits in its own
/// Done fold, folded until he opens it; and a card that draws several answers reads them all at
/// once with "Acknowledge all · N", written as one `ack_answers` naming each answer as drawn.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data). The task is in Threads only, so its session page is its Threads view.
final class ThreadsDoneGroupUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let writes = Writes()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let at = "2026-12-04T10:00:00.000Z"
    private static let reviewID = "th-7d0000a1"
    private static let doneID = "th-7d0000a2"
    private static let pairID = "th-7d0000a3"
    private static let pairQuestions = ["tm-d2a1", "tm-d2a2"]
    private static let pairAnswerAts = ["2026-12-04T10:00:30.000Z", "2026-12-04T10:03:30.000Z"]

    /// The thread writes the page sent, as sent.
    final class Writes: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [[String: Any]] = []
        func add(_ json: [String: Any]) { lock.lock(); all.append(json); lock.unlock() }
        var list: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return all }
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

    // MARK: - The fixture

    /// A result for him to look at.
    private static let review: [String: Any] = [
        "id": reviewID, "title": "Seedling light", "state": "answered",
        "reply": "A grow lamp on a timer would double the light.",
        "messages": [[
            "id": "tm-d1a1", "at": "2026-12-04T09:00:00.000Z", "text": "The seedlings need more light.", "via": "chat",
            "answer": ["text": "A grow lamp on a timer would double it.", "at": "2026-12-04T09:01:00.000Z"],
        ]],
        "createdAt": at, "updatedAt": "2026-12-04T09:01:00.000Z", "shown": true, "counted": true,
    ]

    /// Its agent said done and nothing came since: the server counts it for nothing (`shown` false).
    private static let done: [String: Any] = [
        "id": doneID, "title": "Paint the fence", "state": "answered",
        "reply": "The fence is painted.",
        "messages": [[
            "id": "tm-d3a1", "at": "2026-12-04T08:00:00.000Z", "text": "Paint the fence.", "via": "chat",
            "answer": ["text": "The fence is painted.", "at": "2026-12-04T08:30:00.000Z"],
        ]],
        "doneAt": "2026-12-04T08:31:00.000Z",
        "createdAt": at, "updatedAt": "2026-12-04T08:31:00.000Z", "shown": false, "counted": false,
    ]

    /// Two questions asked apart, each answered on its own: two entries on one card.
    private static let pair: [String: Any] = [
        "id": pairID, "title": "Garden plan", "state": "answered",
        "messages": (0..<2).map { i -> [String: Any] in
            var m: [String: Any] = [
                "id": pairQuestions[i], "at": "2026-12-04T10:0\(i * 3):00.000Z", "text": "Question \(["one", "two"][i])", "via": "chat",
                "answer": ["text": "Answer \(["one", "two"][i])", "at": pairAnswerAts[i]],
            ]
            if i > 0 { m["readsNothing"] = true }
            return m
        },
        "createdAt": at, "updatedAt": "2026-12-04T10:03:31.000Z", "shown": true, "counted": true,
    ]

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring garden", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    private func startFixture() throws {
        let server = try ChatPlaceFixtureServer()
        let writes = self.writes
        server.extraRoutes = { method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    // Every switch `OrgThreadEntries.inForce` needs.
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    // Every group folds, Needs you open at first (OrgThreadGroupFolds).
                    "threads_fold_by_state": true,
                ]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.at])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                return (200, ["threads": [Self.pair, Self.review, Self.done], "closed_count": 0, "shown_count": 2])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                var json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                json["thread"] = String(path.dropFirst("\(task)/threads/".count))
                writes.add(json)
                return (200, ["ok": true])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    /// Opened as a push to `thread` opens (a reveal opens that card's group for the visit).
    /// `keeps`: opened again within the test, with what he folded kept.
    private func launchPaired(thread: String = reviewID, keeps: Bool = false) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(thread)"] + (keeps ? [UITestLaunch.keepViewsArgument, "YES"] : []))
        app.pairIfAsked(token)
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Scroll until the element is in sight and not under the page's box.
    @discardableResult
    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            guard box.exists else { return list }
            return list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, box.frame.minY - boxClearance))
        }
        return scrollIntoSight(app, el, band: band) && el.isHittable
    }

    /// A run that stopped mid-test may have kept Needs you folded on this simulator: open it first.
    private func openToReview(_ app: XCUIApplication) {
        let head = element(app, "org.threads.group.needs")
        guard head.waitForExistence(timeout: 45), head.value as? String == "Hidden" else { return }
        head.tap()
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // MARK: - The test

    func testToReviewTheDoneFoldAndAcknowledgeAllMatchTheWeb() throws {
        try startFixture()
        let app = try launchPaired()
        openToReview(app)
        let review = element(app, "org.thread.\(Self.reviewID)")
        XCTAssertTrue(review.waitForExistence(timeout: 45), "no card for the result to review")

        // 1. A result to read is in Needs you, the one group for him, and its card says it is to read.
        let head = element(app, "org.threads.group.needs")
        XCTAssertTrue(head.exists, "no head over the results for him")
        XCTAssertTrue(head.label.hasPrefix(OrgWord.needs), "the head reads \(head.label)")
        let tag = review.descendants(matching: .any).matching(NSPredicate(format: "label == %@", OrgWord.toRead)).firstMatch
        XCTAssertTrue(tag.exists, "the result's card does not say it is to read")
        XCTAssertFalse(element(app, "org.threads.group.read").exists, "a second group for him")
        shot(app, "1-needs-you")

        // 2. The done thread waits in its own Done fold, folded until he opens it.
        let fold = element(app, "org.threads.fold.finished")
        XCTAssertTrue(bringIntoSight(app, fold), "the Done fold is not in sight")
        XCTAssertTrue(fold.label.hasPrefix("Done"), "the fold reads \(fold.label)")
        XCTAssertEqual(fold.value as? String, "Hidden", "the Done fold should start folded")
        // A folded group's cards are rows (`org.thread.row`), named by their title.
        let doneRow = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "org.thread.row", "Paint the fence")).firstMatch
        XCTAssertFalse(doneRow.exists, "the done thread is drawn while its fold is folded")
        fold.tap()
        XCTAssertTrue(doneRow.waitForExistence(timeout: 10), "the opened fold shows no done thread")
        XCTAssertEqual(fold.value as? String, "Shown")
        shot(app, "2-done-fold-open")

        // 3. A card drawing two answers reads both at once: one write naming each as it was drawn.
        let pair = element(app, "org.thread.\(Self.pairID)")
        XCTAssertTrue(pair.waitForExistence(timeout: 10), "no card for the two answers")
        // The page opened on another card: the key names the answers that were on the screen, and is there from the first of them.
        for words in ["Answer one", "Answer two"] {
            XCTAssertTrue(bringIntoSight(app, pair.staticTexts[words].firstMatch), "\(words) is not in sight")
        }
        let ack = pair.buttons.matching(identifier: "org.thread.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "the card's Acknowledge is not in sight")
        XCTAssertEqual(ack.label, "Acknowledge all \u{00B7} 2")
        shot(app, "3-acknowledge-all")
        ack.tap()
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, writes.list.isEmpty { Thread.sleep(forTimeInterval: 0.2) }
        let sent = try XCTUnwrap(writes.list.first, "Acknowledge all sent no write")
        XCTAssertEqual(writes.list.count, 1, "the tap should send exactly one write")
        XCTAssertEqual(sent["thread"] as? String, Self.pairID)
        XCTAssertNil(sent["close"], "Acknowledge all sends the answers read, not a close")
        let items = try XCTUnwrap(sent["ack_answers"] as? [[String: String]], "no ack_answers in \(sent)")
        XCTAssertEqual(items, zip(Self.pairQuestions, Self.pairAnswerAts).map { ["id": $0, "at": $1] })
    }

    /// Every group folds under its head (2026-12-06): Needs you
    /// starts open; a tap folds it, its cards go and its head carries the one unread dot (its name
    /// says "unread") while a card inside has news for him; the choice is kept over a relaunch; a
    /// tap opens it again. The Done fold below starts folded.
    func testEveryGroupFoldsAndKeepsHisChoiceWithTheUnreadDot() throws {
        try startFixture()
        var app = try launchPaired()
        openToReview(app)
        let review = element(app, "org.thread.\(Self.reviewID)")
        XCTAssertTrue(review.waitForExistence(timeout: 45), "no card for the result to review")
        let head = element(app, "org.threads.group.needs")
        XCTAssertTrue(head.exists, "no head over the results for him")
        XCTAssertEqual(head.value as? String, "Shown", "Needs you is not open at first")
        XCTAssertFalse(head.label.contains("unread"), "an open head says unread: \(head.label)")
        let fold = element(app, "org.threads.fold.finished")
        XCTAssertTrue(bringIntoSight(app, fold), "the Done fold is not in sight")
        XCTAssertEqual(fold.value as? String, "Hidden", "the Done fold is not folded at first")
        // Its card is one the server does not show him (shown false): no dot, its unread answer too.
        XCTAssertFalse(fold.label.contains("unread"), "the Done fold says unread for a card that is not his: \(fold.label)")
        shot(app, "g1-open-at-first")

        XCTAssertTrue(bringIntoSight(app, head), "the Needs you head is not in sight")
        head.tap()
        XCTAssertTrue(review.waitForNonExistence(timeout: 5), "Needs you did not fold")
        XCTAssertFalse(element(app, "org.thread.\(Self.pairID)").exists, "a card of the folded group is still drawn")
        XCTAssertEqual(head.value as? String, "Hidden")
        XCTAssertTrue(head.label.hasPrefix("\(OrgWord.needs), 2"), "the folded head lost its name or count: \(head.label)")
        XCTAssertTrue(head.label.hasSuffix(", unread"), "the folded head does not carry the unread dot: \(head.label)")
        shot(app, "g2-folded-with-dot")

        // Kept: a relaunch shows it folded (a push to the Done card: one to a card of Needs you
        // would open Needs you for that visit).
        UITestLaunch.terminate()
        app = try launchPaired(thread: Self.doneID, keeps: true)
        let again = element(app, "org.threads.group.needs")
        XCTAssertTrue(again.waitForExistence(timeout: 45), "no Needs you head after the relaunch")
        XCTAssertEqual(again.value as? String, "Hidden", "his fold was not kept")
        XCTAssertFalse(element(app, "org.thread.\(Self.reviewID)").exists, "the kept fold draws its cards")

        // Opened again (and kept so for the next test).
        again.tap()
        XCTAssertTrue(element(app, "org.thread.\(Self.reviewID)").waitForExistence(timeout: 5), "Needs you did not open again")
        XCTAssertEqual(again.value as? String, "Shown")
        shot(app, "g3-open-again")
    }
}

/// The words the list reads (OrgThreadModel.Group, OrgThreadDoneKind.toReadLabel, which a UI test cannot import).
enum OrgWord {
    static let needs = "Needs you"
    static let toRead = "Needs you"
}
