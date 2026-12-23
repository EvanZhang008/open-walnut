import XCTest

/// Each live box of a thread card has its own Follow up field (experiment threads_box_input,
/// 2026-12-07, the user: "every small card should have its own input box ... each one is self
/// contained"). The card draws no field of its own; a box's field is slim at rest (no Send until
/// it is used); a send names its box (`threadRe`, and `threadReAt` the time its Acknowledge drew);
/// that box greys in place saying "Followed up" while the other box keeps its Acknowledge; his new
/// question comes as a new box with its own field, and the focus goes there. A server that does not
/// say it takes a box (`sendCapabilities`) is never sent one: the box says why and keeps his words.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsBoxInputUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()
    private var app: XCUIApplication?

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let boxed = "th-7e0000e1"

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let times: [String: String] = ["q1": iso(40), "a1": iso(39), "q2": iso(30), "a2": iso(29)]

    /// The sends the page made, and what the fixture now holds of them.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var sends: [[String: Any]] = []
        var takesBox = true
        /// The card has one box only: his words read its last unread box (the node's turn then).
        var oneBox = false
        func add(_ json: [String: Any]) { lock.lock(); defer { lock.unlock() }; sends.append(json) }
        func all() -> [[String: Any]] { lock.lock(); defer { lock.unlock() }; return sends }
    }

    private func threads() -> [[String: Any]] {
        func message(_ id: String, _ q: String, _ ask: String, _ a: String, _ answer: String) -> [String: Any] {
            ["id": id, "at": Self.times[q]!, "text": ask, "via": "chat", "answer": ["text": answer, "at": Self.times[a]!]]
        }
        var m1 = message("tm-e10101", "q1", "How long a hose for the back beds?", "a1", "Twenty-five metres reaches the far bed.")
        var m2 = message("tm-e10202", "q2", "Which reel holds it?", "a2", "The wall reel by the shed takes thirty metres.")
        m2["readsNothing"] = true
        var messages = state.oneBox ? [m1] : [m1, m2]
        var row: [String: Any] = ["id": Self.boxed, "title": "Garden hose", "state": "answered",
                                  "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a2"]!, "shown": true, "counted": true]
        // His Follow up from the first box, filed as the server files it: that box read, his question waiting.
        if let sent = state.all().first(where: { $0["threadRe"] as? String == "tm-e10101" }) {
            m1["readAt"] = (sent["threadReAt"] as? String) ?? Self.times["a1"]!
            let words: [String: Any] = ["id": "tm-e1f000", "at": Self.iso(0), "text": sent["text"] as? String ?? "", "via": "chat",
                                        "re": "tm-e10101", "inBox": true, "notLive": true, "readsNothing": true]
            messages = state.oneBox ? [m1, words] : [m1, m2, words]
            // Its last unread box read by his words: the node's turn (server boxFollowUpOn), not his.
            if state.oneBox { row["state"] = "working"; row["group"] = "working"; row["shown"] = false }
        }
        row["messages"] = messages
        return [row]
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring move", phase: "IN_PROGRESS")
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
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_close_motion": true, "threads_ack_stays": true,
                    "threads_box_input": true,
                ]], "sendCapabilities": state.takesBox ? ["thread-box-v1"] : [String]()])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                return (200, ["threads": self?.threads() ?? [], "closed_count": 0, "shown_count": 1])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                state.add(json)
                return (200, ["messageId": json["messageId"] as? String ?? "m-1"])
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
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.boxed)"])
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

    private func bringAboveKeyboard(_ app: XCUIApplication, _ el: XCUIElement, avoiding field: XCUIElement? = nil) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            var top = list.upperBound
            if let keys = keyboardTop(app) { top = min(top, keys - 8) }
            if box.exists { top = min(top, box.frame.minY - boxClearance) }
            return list.lowerBound...max(list.lowerBound + 1, top)
        }
        if let field { return scrollList(app, el, band: band, avoiding: field) { distanceIntoBand($0, band()) } && el.isHittable }
        return scrollList(app, el, band: band) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func hasFocus(_ el: XCUIElement) -> Bool { (el.value(forKey: "hasKeyboardFocus") as? Bool) == true }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// A loaded runner takes seconds per app snapshot: every wait gets several reads (ElementWaits).
    private func poll(_ ok: () -> Bool) -> Bool { pollUntil(timeout: 15, ok) }

    /// The app at one moment (OneMoment.swift): the card's box fields, its keys and its greyed words.
    private struct Moment {
        let root: XCUIElementSnapshot
        var card: XCUIElementSnapshot? { root.first(id: "org.thread.\(ThreadsBoxInputUITests.boxed)") }
        func has(_ id: String) -> Bool { card?.first(id: id) != nil }
        var fields: [String] { card.map { $0.allNodes.map(\.identifier).filter { $0.hasPrefix("org.thread.boxFollowUp.\(ThreadsBoxInputUITests.boxed).") && $0.hasSuffix(".input") } } ?? [] }
        var keys: Int { card.map { $0.allNodes.filter { $0.identifier == "org.thread.box.ack" }.count } ?? -1 }
        var pills: [String] { card.map { $0.allNodes.filter { $0.identifier == "org.thread.acked" }.map(\.label) } ?? [] }
    }
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    func testEachBoxHasItsOwnFollowUpAndASendNamesItsBox() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let card = element(app, "org.thread.\(Self.boxed)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the garden hose")
        XCTAssertTrue(poll { (try? self.moment())?.fields.count == 2 }, "the card's two boxes have not each their own field")
        XCTAssertTrue(poll { (try? self.moment()).map { $0.keys == 2 && $0.pills.isEmpty } == true },
                      "at rest each box has its own Acknowledge and none is greyed")
        let rest = try moment()
        XCTAssertFalse(rest.has("org.thread.followUp.\(Self.boxed).input"), "the card still draws its own one field")
        XCTAssertFalse(rest.has("org.thread.boxFollowUp.\(Self.boxed).tm-e10101.send"), "a field at rest shows its Send")
        shot(app, "9-box-fields-at-rest")

        // He asks a follow-up from the first box.
        let input = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.input")
        XCTAssertTrue(bringAboveKeyboard(app, input), "the first box's field is not in sight")
        input.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard for the box's field")
        input.typeText("Is it rated for hot water?")
        XCTAssertTrue(waitForValue(input, "Is it rated for hot water?"), "his words are not in the box's field")
        let send = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.send")
        XCTAssertTrue(bringAboveKeyboard(app, send, avoiding: input), "the box's Send is not in sight above the keyboard (top \(keyboardTop(app) ?? -1))")
        shot(app, "10-box-field-in-use")
        send.tap()

        // The send names the box, and the time its Acknowledge drew.
        XCTAssertTrue(poll { !self.state.all().isEmpty }, "the box's Follow up was not sent")
        let body = try XCTUnwrap(state.all().first)
        XCTAssertEqual(body["threadId"] as? String, Self.boxed)
        XCTAssertEqual(body["threadRe"] as? String, "tm-e10101")
        XCTAssertEqual(body["threadReAt"] as? String, Self.times["a1"])

        // That box greys in place, saying so; the other keeps its Acknowledge; his question is a new box.
        XCTAssertTrue(poll { (try? self.moment()).map { $0.pills == ["Followed up"] && $0.keys == 1 } == true },
                      "the box he followed up did not grey saying \"Followed up\", the other box keeping its Acknowledge")
        let newField = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e1f000.input")
        XCTAssertTrue(newField.waitForExistence(timeout: 8), "his new question has no box with its own field")
        XCTAssertTrue(poll { self.hasFocus(newField) }, "the focus did not go to his new question's field")
        shot(app, "11-box-followed-up")
    }

    func testWordsFromTheLastBoxGreyThatBoxAloneAndTheCardKeepsItsPlaceWithHisNewQuestionLive() throws {
        state.oneBox = true
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(element(app, "org.thread.\(Self.boxed)").waitForExistence(timeout: 45), "no card for the garden hose")
        XCTAssertTrue(poll { (try? self.moment()).map { $0.fields.count == 1 && $0.keys == 1 } == true }, "the card's one box has no field of its own")
        let input = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.input")
        XCTAssertTrue(bringAboveKeyboard(app, input), "the box's field is not in sight")
        input.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard for the box's field")
        input.typeText("Is it rated for hot water?")
        XCTAssertTrue(waitForValue(input, "Is it rated for hot water?"), "his words are not in the box's field")
        let send = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.send")
        XCTAssertTrue(bringAboveKeyboard(app, send, avoiding: input), "the box's Send is not in sight above the keyboard")
        send.tap()
        XCTAssertTrue(poll { !self.state.all().isEmpty }, "the box's Follow up was not sent")

        // That box greys saying "Followed up"; the card is never greyed whole, never "Acknowledged".
        XCTAssertTrue(poll { (try? self.moment()).map { $0.pills == ["Followed up"] } == true },
                      "the last box he followed up did not grey alone saying \"Followed up\": \((try? self.moment())?.pills ?? [])")
        // His new question is a live box with its own field and the focus, at once.
        let newField = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e1f000.input")
        XCTAssertTrue(newField.waitForExistence(timeout: 8), "his new question has no live box with its own field")
        XCTAssertTrue(poll { self.hasFocus(newField) }, "the focus did not go to his new question's field")
        // The server made it the node's turn: the card still stands in Needs you, Working has nothing.
        let held = try moment()
        XCTAssertEqual(held.pills, ["Followed up"], "the card greyed whole as the list read the server's move")
        let readHead = try XCTUnwrap(held.root.first(id: "org.threads.group.needs"), "the card left Needs you at his words")
        let card = try XCTUnwrap(held.card)
        XCTAssertGreaterThan(card.frame.minY, readHead.frame.minY, "the card is not under Needs you's head")
        XCTAssertNil(held.root.first(id: "org.threads.fold.working"), "the card went to Working before the timer")
        XCTAssertNil(held.root.first(id: "org.threads.fold.waiting"), "the card went to Waiting before the timer")
        XCTAssertFalse(held.root.allNodes.contains { $0.label.contains("Moved to") }, "a notice says the card moved while it stands in its place")
        shot(app, "12-last-box-followed-up")
    }

    func testAServerThatTakesNoBoxIsNeverSentOneAndTheBoxSaysWhy() throws {
        state.takesBox = false
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let card = element(app, "org.thread.\(Self.boxed)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the garden hose")
        let input = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.input")
        XCTAssertTrue(input.waitForExistence(timeout: 10), "the first box has no field")
        XCTAssertTrue(bringAboveKeyboard(app, input), "the first box's field is not in sight")
        input.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard for the box's field")
        input.typeText("Is it rated for hot water?")
        XCTAssertTrue(waitForValue(input, "Is it rated for hot water?"), "his words are not in the box's field")
        let send = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.send")
        XCTAssertTrue(bringAboveKeyboard(app, send, avoiding: input), "the box's Send is not in sight above the keyboard (top \(keyboardTop(app) ?? -1))")
        send.tap()
        let failed = element(app, "org.thread.boxFollowUp.\(Self.boxed).tm-e10101.failed")
        XCTAssertTrue(failed.waitForExistence(timeout: 8), "the box did not say it was not sent")
        XCTAssertTrue(poll { failed.label == "Not sent: Walnut is updating. Try again in a minute." }, "the box's line says why: \(failed.label)")
        XCTAssertTrue(waitForValue(input, "Is it rated for hot water?"), "his words left the box")
        XCTAssertTrue(state.all().isEmpty, "a server that takes no box was sent one")
        XCTAssertTrue(poll { (try? self.moment())?.pills.isEmpty == true }, "a box not sent stayed greyed")
        shot(app, "12-box-not-sent")
    }
}
