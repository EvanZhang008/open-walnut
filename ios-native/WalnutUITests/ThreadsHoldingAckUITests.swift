import XCTest

/// Holding words he can read get their own Acknowledge on the phone (experiment threads_holding_ack,
/// 2026-12-08, the user, paraphrased: whatever he is asked to do has a button, Acknowledge, a choice or a reply):
/// a working card the server lists for him (`group` "read") for words of the node he has not read
/// draws that box's Acknowledge and "Still working", never "No answer yet" with nothing to press;
/// his Acknowledge sends `ack_answers` for that box and the question stays owed, the card back with
/// its work.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsHoldingAckUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()
    private var app: XCUIApplication?

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let held = "th-7e0000f1"
    /// A hand-off of a few words (the one rule: words are words, whatever their length).
    private static let handed = "th-7e0000f2"
    private static let words = "Checked the three seed trays: two were only dry at the edges, the third needs the new heat mat, which the garden shop delivers on Thursday morning."

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let asked = iso(30)
    private static let answered = iso(20)
    private static let switchedOn = iso(24 * 60)

    /// The writes the page made.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var writes: [[String: Any]] = []
        func add(_ json: [String: Any]) { lock.lock(); defer { lock.unlock() }; writes.append(json) }
        func all() -> [[String: Any]] { lock.lock(); defer { lock.unlock() }; return writes }
    }

    private func threads() -> [[String: Any]] {
        var m: [String: Any] = ["id": "tm-f10101", "at": Self.asked, "text": "Why are the seedlings wilting?", "via": "chat",
                                "answer": ["text": Self.words, "at": Self.answered, "part": true, "interim": true]]
        let read = !state.all().isEmpty
        // After his Acknowledge, as the server files it: the words read, the question still owed, the card with its work.
        if read { m["readAt"] = Self.answered }
        let h: [String: Any] = ["id": "tm-f20202", "at": Self.asked, "text": "Is the pump fixed?", "via": "chat",
                                "answer": ["text": "Handed to the pump task.", "at": Self.answered, "interim": true, "handedTo": ["task-pump"]]]
        return [["id": Self.held, "title": "Seedlings wilting", "state": "working", "messages": [m],
                 "createdAt": Self.asked, "updatedAt": Self.answered,
                 "shown": !read, "counted": !read, "group": read ? "working" : "read"],
                ["id": Self.handed, "title": "Garden pump", "state": "pending", "messages": [h],
                 "createdAt": Self.asked, "updatedAt": Self.asked, "shown": true, "counted": true, "group": "read"]]
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring garden", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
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

    private func startFixture() throws {
        let server = try ChatPlaceFixtureServer()
        let state = self.state
        server.extraRoutes = { [weak self] method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": [
                    "experimental": [
                        "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                        "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                        "threads_card_boxes": true, "threads_holding_ack": true,
                    ],
                    "experimental_on": ["threads_holding_ack": Self.switchedOn],
                ], "sendCapabilities": ["thread-box-v1"]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                let read = !state.all().isEmpty
                return (200, ["threads": self?.threads() ?? [], "closed_count": 0, "shown_count": read ? 1 : 2])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                var json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                json["thread"] = String(path.dropFirst("\(task)/threads/".count))
                state.add(json)
                return (200, ["thread": self?.threads().first ?? [:]])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launchPaired() throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.held)"])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    @discardableResult
    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            guard box.exists else { return list }
            return list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, box.frame.minY - boxClearance))
        }
        return scrollList(app, el, band: band) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func poll(_ ok: () -> Bool) -> Bool { pollUntil(timeout: 15, ok) }

    /// The app at one moment (OneMoment.swift): the card's Acknowledges and its boxes' last lines.
    private struct Moment {
        let root: XCUIElementSnapshot
        var card: XCUIElementSnapshot? { root.first(id: "org.thread.\(ThreadsHoldingAckUITests.held)") }
        var keys: Int { card.map { $0.allNodes.filter { $0.identifier == "org.thread.box.ack" }.count } ?? -1 }
        var feet: [String] { card.map { $0.allNodes.filter { ["org.thread.box.time", "org.thread.box.noAnswer"].contains($0.identifier) }.map(\.label) } ?? [] }
        var noAnswer: Bool { card?.allNodes.contains { $0.identifier == "org.thread.box.noAnswer" } ?? false }
    }
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    func testHoldingWordsHeCanReadHaveTheirAcknowledgeAndItLeavesTheQuestionOwed() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let card = element(app, "org.thread.\(Self.held)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the seedlings")

        // Words of the node he has not read: their own Acknowledge, "Still working", never "No answer yet".
        XCTAssertTrue(poll { (try? self.moment()).map { $0.keys == 1 && !$0.noAnswer } == true },
                      "the box with words for him has no Acknowledge, or says No answer yet: \((try? self.moment())?.feet ?? [])")
        // A hand-off of four words: its own Acknowledge too, never "No answer yet".
        let other = element(app, "org.thread.\(Self.handed)")
        XCTAssertTrue(other.waitForExistence(timeout: 15), "no card for the pump")
        XCTAssertTrue(poll {
            guard let c = (try? self.moment())?.root.first(id: "org.thread.\(Self.handed)") else { return false }
            return c.allNodes.filter { $0.identifier == "org.thread.box.ack" }.count == 1
                && !c.allNodes.contains { $0.identifier == "org.thread.box.noAnswer" }
        }, "the short hand-off has no Acknowledge, or says No answer yet")
        let rest = try moment()
        XCTAssertTrue(rest.feet.contains { $0.hasPrefix("Still working") }, "the box's last line is not Still working: \(rest.feet)")
        XCTAssertNotNil(rest.root.first(id: "org.threads.group.read"), "the card is not under For your information")
        shot(app, "1-holding-words-with-acknowledge")

        // His Acknowledge reads that box: `ack_answers` naming his message and the words' time.
        let ack = card.descendants(matching: .any).matching(identifier: "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "the box's Acknowledge is not in sight")
        ack.tap()
        XCTAssertTrue(poll { !self.state.all().isEmpty }, "the Acknowledge was not sent")
        let write = try XCTUnwrap(state.all().first)
        XCTAssertEqual(write["thread"] as? String, Self.held)
        let seen = try XCTUnwrap(write["ack_answers"] as? [[String: Any]], "not an ack_answers write: \(write)")
        XCTAssertEqual(seen.first?["id"] as? String, "tm-f10101")
        XCTAssertEqual(seen.first?["at"] as? String, Self.answered)
        XCTAssertNil(write["close"], "his Acknowledge closed a card that still owes him an answer")

        // The question still owed: no Acknowledge left, and the card goes back with its work.
        XCTAssertTrue(poll { (try? self.moment()).map { $0.keys <= 0 } == true }, "the read box still draws its Acknowledge")
        // Working starts folded: the card leaves For your information for its head, the pump card stays.
        XCTAssertTrue(poll {
            guard let m = try? self.moment() else { return false }
            return m.card == nil && m.root.first(id: "org.threads.fold.working") != nil
                && m.root.first(id: "org.thread.\(Self.handed)") != nil
        }, "the read card stayed in For your information, or the pump card left with it")
        shot(app, "2-read-back-with-its-work")
    }
}
