import XCTest

/// His Undo on a box greyed by his Acknowledge (2026-12-08: what he acknowledged can be put back;
/// the web's slice 1). The fixture files each Acknowledge as the server does while threads_ack_stays
/// is on: the box read, and a record of the press (`ackUndo: [{ at, boxes }]`) in the write's answer.
/// His Undo sends `unack` naming that record; the fixture puts the box back unread and answers the
/// thread, or, once told so, refuses `409 undo_gone` as the server does for a press out of reach.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsAckUndoUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let card = "th-7e0000e1"
    private static let first = "tm-7e01a1"
    private static let second = "tm-7e01a2"

    fileprivate static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }
    private static let t40 = iso(40), t39 = iso(39), t30 = iso(30), t29 = iso(29)

    /// What the page wrote, what is read, the press records, and whether an Undo is refused.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var bodies: [[String: Any]] = []
        private var read: [String: String] = [:]
        private var records: [[String: Any]] = []
        private var refuseUndo = false
        func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
        func note(_ json: [String: Any]) { locked { bodies.append(json) } }
        var all: [[String: Any]] { locked { bodies } }
        func refuse(_ on: Bool) { locked { refuseUndo = on } }
        /// His Acknowledge of boxes: they are read and the press is recorded.
        func ack(_ ids: [String]) {
            let at = ThreadsAckUndoUITests.iso(0)
            locked {
                for id in ids { read[id] = at }
                records.append(["at": at, "boxes": ids])
            }
        }
        /// His Undo: refused, or the press's boxes unread again and its record gone.
        func undo(_ at: String, _ boxes: [String]) -> Bool {
            locked {
                guard !refuseUndo, let i = records.firstIndex(where: { $0["at"] as? String == at }) else { return false }
                records.remove(at: i)
                for b in boxes { read[b] = nil }
                return true
            }
        }
        func readAt(_ id: String) -> String? { locked { read[id] } }
        var filed: [[String: Any]] { locked { records } }
    }

    private func thread() -> [String: Any] {
        var m1: [String: Any] = ["id": Self.first, "at": Self.t40, "text": "Did the seeds ship?", "via": "chat",
                                 "answer": ["text": "They ship on Tuesday, two boxes.", "at": Self.t39]]
        // His second question is no receipt for the first answer (`readsNothing`): both answers are boxes of their own.
        var m2: [String: Any] = ["id": Self.second, "at": Self.t30, "text": "Which colour for the fence?", "via": "chat", "readsNothing": true,
                                 "answer": ["text": "Sage green, two coats.", "at": Self.t29]]
        if let r = state.readAt(Self.first) { m1["readAt"] = r }
        if let r = state.readAt(Self.second) { m2["readAt"] = r }
        var t: [String: Any] = ["id": Self.card, "title": "Spring garden", "state": "answered", "messages": [m1, m2],
                                "createdAt": Self.t40, "updatedAt": Self.t29, "shown": true, "counted": true]
        if !state.filed.isEmpty { t["ackUndo"] = state.filed }
        return t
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
                ]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                let open = target.contains("closed=1") ? [] : [self?.thread() ?? [:]]
                return (200, ["threads": open, "closed_count": 0, "shown_count": open.count])
            case ("PATCH", "\(task)/threads/\(Self.card)"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                state.note(json)
                if let unack = json["unack"] as? [String: Any] {
                    guard state.undo(unack["at"] as? String ?? "", unack["boxes"] as? [String] ?? []) else {
                        return (409, ["error": ["code": "undo_gone", "message": "Too late to undo: that Acknowledge can no longer be taken back."]])
                    }
                } else if let seen = json["ack_answers"] as? [[String: Any]] {
                    state.ack(seen.compactMap { $0["id"] as? String })
                }
                return (200, ["task_id": Self.taskID, "thread": self?.thread() ?? [:]])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launchPaired(_ extra: [String] = []) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugAckStaySeconds", "120",
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.card)"] + extra)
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

    private func inside(_ card: XCUIElement, _ id: String) -> XCUIElementQuery {
        card.descendants(matching: .any).matching(identifier: id)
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

    private func poll(_ seconds: TimeInterval, _ ok: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if ok() { return true }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return ok()
    }

    /// The card at one moment (OneMoment.swift): its live Acknowledges, its greyed boxes' words, its Undo keys.
    private struct Moment {
        let card: XCUIElementSnapshot?
        private func ids(_ id: String) -> [XCUIElementSnapshot] { card?.allNodes.filter { $0.identifier == id && !$0.frame.isEmpty } ?? [] }
        var acks: Int { ids("org.thread.box.ack").count }
        var pills: [String] { ids("org.thread.acked").map(\.label) }
        var undos: Int { ids("org.thread.ackUndo").count }
        /// The card's failure line's words (its icon is a node of its own, so every node of the line is read).
        /// The first box's height (the one he acknowledges).
        var firstBox: CGFloat? { ids("org.thread.box.answer").min { $0.frame.minY < $1.frame.minY }?.frame.height }
        var refused: String? {
            let line = ids("org.thread.refused").flatMap(\.allNodes).map(\.label)
            return line.first { $0.hasSuffix(".") } ?? line.first
        }
    }

    private var app: XCUIApplication?
    private func moment() throws -> Moment { Moment(card: try XCTUnwrap(app).snapshot().first(id: "org.thread.\(Self.card)")) }

    // MARK: - The test

    func testUndoPutsTheBoxBackLiveAndAPressOutOfReachSaysTooLate() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let card = element(app, "org.thread.\(Self.card)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the spring garden")
        XCTAssertTrue(poll(10) { (try? self.moment())?.acks == 2 }, "the card has not its two box Acknowledges")

        // 1. He acknowledges the first box: it greys in place with its Undo beside the word.
        let ack = inside(card, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "the first box's Acknowledge is not in sight")
        let height = try XCTUnwrap(try moment().card?.frame.height)
        ack.tap()
        XCTAssertTrue(poll(5) { (try? self.moment())?.undos == 1 }, "no Undo key beside the greyed box")
        let greyed = try moment()
        XCTAssertEqual(greyed.acks, 1, "the other box lost its Acknowledge")
        XCTAssertEqual(greyed.pills, ["Acknowledged"])
        XCTAssertEqual(greyed.card?.frame.height ?? -1, height, accuracy: 1, "the card changed its height when the box greyed")
        let record = try XCTUnwrap(state.filed.last?["at"] as? String)
        shot(app, "undo-1-box-greyed-with-undo")

        // 2. Undo: the patch names that press alone, and the box is live again with its Acknowledge.
        let undo = inside(card, "org.thread.ackUndo").firstMatch
        XCTAssertEqual(undo.label, "Undo")
        undo.tap()
        XCTAssertTrue(poll(5) { self.state.all.contains { $0["unack"] != nil } }, "no unack was sent")
        let sent = try XCTUnwrap(state.all.last)
        XCTAssertEqual(sent.keys.sorted(), ["unack"], "unack did not go alone: \(sent)")
        let unack = try XCTUnwrap(sent["unack"] as? [String: Any])
        XCTAssertEqual(unack["at"] as? String, record, "the Undo named another press")
        XCTAssertEqual(unack["boxes"] as? [String], [Self.first], "the Undo named other boxes")
        XCTAssertTrue(poll(5) { (try? self.moment()).map { $0.acks == 2 && $0.undos == 0 && $0.pills.isEmpty } == true },
                      "the box is not live again with its Acknowledge")
        XCTAssertNil(try moment().refused, "a failure line came with a taken Undo")
        shot(app, "undo-2-box-live-again")

        // 3. Acknowledged again, its Undo now out of reach: "Too late to undo.", the key gone, the grey kept.
        let again = inside(card, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, again), "the box's Acknowledge is not in sight again")
        again.tap()
        XCTAssertTrue(poll(5) { (try? self.moment())?.undos == 1 }, "no Undo key after the second Acknowledge")
        state.refuse(true)
        inside(card, "org.thread.ackUndo").firstMatch.tap()
        XCTAssertTrue(poll(5) { (try? self.moment())?.refused == "Too late to undo." }, "the card does not say it is too late: \(String(describing: try? moment().refused))")
        let late = try moment()
        XCTAssertEqual(late.undos, 0, "the Undo key stayed for a press the server no longer holds")
        XCTAssertEqual(late.pills, ["Acknowledged"], "the grey went with the refused Undo")
        XCTAssertEqual(late.acks, 1)
        shot(app, "undo-3-too-late")
    }

    /// At the largest text size before the accessibility ones, the box's last line holds its time and
    /// the Undo key beside "Acknowledged" in the room its Acknowledge had: the box keeps its height.
    func testAtALargeTextSizeTheBoxKeepsItsHeightWithItsUndo() throws {
        try startFixture()
        let app = try launchPaired(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"])
        self.app = app
        let card = element(app, "org.thread.\(Self.card)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the spring garden")
        XCTAssertTrue(poll(10) { (try? self.moment())?.acks == 2 }, "the card has not its two box Acknowledges")
        let ack = inside(card, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "the first box's Acknowledge is not in sight")
        let before = try moment()
        let box = try XCTUnwrap(before.firstBox), height = try XCTUnwrap(before.card?.frame.height)
        ack.tap()
        XCTAssertTrue(poll(5) { (try? self.moment())?.undos == 1 }, "no Undo key beside the greyed box")
        let after = try moment()
        print("[evidence] box \(box) -> \(after.firstBox ?? -1), card \(height) -> \(after.card?.frame.height ?? -1)")
        XCTAssertEqual(after.firstBox ?? -1, box, accuracy: 1, "the box changed its height when its Undo came")
        XCTAssertEqual(after.card?.frame.height ?? -1, height, accuracy: 1, "the card changed its height when the box greyed")
        XCTAssertEqual(after.pills, ["Acknowledged"], "the greyed box's word is not read as Acknowledged")
        shot(app, "undo-4-large-text")
    }
}
