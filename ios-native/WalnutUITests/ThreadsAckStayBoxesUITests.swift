import XCTest

/// A box he acknowledges alone stays greyed in its card until the list's one timer runs out
/// (experiment threads_ack_stays, rules 11 to 14 of the web's rule for the phone, 2026-12-07): the
/// card keeps its height and nothing below moves; the box's "Acknowledged" takes its Acknowledge's
/// place; the head counts no card for it. His press on the card's last box greys the card whole, one
/// grey with no box greyed inside it, and the head counts it. At the timer the card leaves, the card
/// below it stays. The test shortens the timer to 20 s (`-walnut.debugAckStaySeconds`).
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data). The fixture keeps what he read, as the server does: a box read leaves the card, both read
/// close it.
final class ThreadsAckStayBoxesUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()
    private var app: XCUIApplication?

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let hold: TimeInterval = 20
    private static let boxed = "th-7e0000d1"
    private static let below = "th-7e0000d2"

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    /// One card with two questions, each answered (two boxes, each its own Acknowledge), and one card below.
    private static let times: [String: String] = [
        "q1": iso(40), "a1": iso(39), "q2": iso(30), "a2": iso(29), "q3": iso(60), "a3": iso(59),
    ]

    /// The message ids he read (`ack_answers`), and the thread writes the page sent.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var read: [String: String] = [:]
        private var writes: [String] = []
        private var followUps = 0
        /// A Follow up the page sent (its announce or the message itself).
        func followedUp() { lock.lock(); defer { lock.unlock() }; followUps += 1 }
        var followUpCount: Int { lock.lock(); defer { lock.unlock() }; return followUps }
        func add(_ thread: String, _ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            writes.append(thread)
            let now = ISO8601DateFormatter().string(from: Date())
            for s in json["ack_answers"] as? [[String: Any]] ?? [] { if let id = s["id"] as? String { read[id] = now } }
            if json["close"] != nil { read["close:\(thread)"] = now }
        }
        func readAt(_ id: String) -> String? { lock.lock(); defer { lock.unlock() }; return read[id] }
        func count(_ thread: String) -> Int { lock.lock(); defer { lock.unlock() }; return writes.filter { $0 == thread }.count }
    }

    private func message(_ id: String, _ q: String, _ ask: String, _ a: String, _ answer: String) -> [String: Any] {
        var m: [String: Any] = ["id": id, "at": Self.times[q]!, "text": ask, "via": "chat", "answer": ["text": answer, "at": Self.times[a]!]]
        if let r = state.readAt(id) { m["readAt"] = r }
        return m
    }

    private func threads() -> [[String: Any]] {
        let m1 = message("tm-d101", "q1", "How long a hose for the back beds?", "a1", "Twenty-five metres reaches the far bed.")
        var m2 = message("tm-d102", "q2", "Which reel holds it?", "a2", "The wall reel by the shed takes thirty metres.")
        // Typed before he read the first answer: it reads nothing, so both answers are his to read.
        m2["readsNothing"] = true
        var boxed: [String: Any] = ["id": Self.boxed, "title": "Garden hose", "state": "answered", "messages": [m1, m2],
                                    "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a2"]!, "shown": true, "counted": true]
        let readAll = m1["readAt"] != nil && m2["readAt"] != nil
        if readAll || state.readAt("close:\(Self.boxed)") != nil {
            boxed["closed"] = ["how": "acked", "at": ISO8601DateFormatter().string(from: Date()), "by": "human"]
            boxed["shown"] = false
            boxed["counted"] = false
        }
        let m3 = message("tm-d201", "q3", "When does the water come back on?", "a3", "The plumber turns it on at noon.")
        let below: [String: Any] = ["id": Self.below, "title": "Water main", "state": "answered", "messages": [m3],
                                    "createdAt": Self.times["q3"]!, "updatedAt": Self.times["a3"]!, "shown": true, "counted": true]
        return [boxed, below]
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
                let all = self?.threads() ?? []
                let open = all.filter { $0["closed"] == nil }
                let closed = all.filter { $0["closed"] != nil }
                return (200, ["threads": target.contains("closed=1") ? closed : open,
                              "closed_count": closed.count, "shown_count": open.count])
            case ("PUT", _) where path.contains("/follow-ups/"), ("POST", _) where path.hasSuffix("/messages"):
                // A Follow up: counted, then answered as the fixture answers any write.
                state.followedUp()
                return nil
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                state.add(String(path.dropFirst("\(task)/threads/".count)), json)
                return (200, ["ok": true])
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
                                       "-walnut.debugAckStaySeconds", "\(Int(Self.hold))",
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

    /// The app at one moment (OneMoment.swift): the boxed card, its live box keys and greyed words.
    private struct Moment {
        let root: XCUIElementSnapshot
        var card: XCUIElementSnapshot? { root.first(id: "org.thread.\(ThreadsAckStayBoxesUITests.boxed)") }
        var below: XCUIElementSnapshot? { root.first(id: "org.thread.\(ThreadsAckStayBoxesUITests.below)") }
        /// How many box Acknowledge keys the card still offers, and how many "Acknowledged" it shows.
        var keys: Int { card.map { $0.allNodes.filter { $0.identifier == "org.thread.box.ack" }.count } ?? -1 }
        var pills: Int { card.map { $0.allNodes.filter { $0.identifier == "org.thread.acked" }.count } ?? -1 }
        /// The pill's place: inside a box (the box greyed alone) or in the card's own control row.
        var pillInBox: Bool {
            guard let c = card else { return false }
            return c.allNodes.contains { n in n.identifier.hasPrefix("org.thread.box.") && n.first(id: "org.thread.acked") != nil }
        }
        var acked: String? { root.first(id: "org.threads.group.needs")?.label }
    }
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    func testABoxAcknowledgedAloneStaysGreyedInItsCardAndTheLastOneGreysTheCardWhole() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let card = element(app, "org.thread.\(Self.boxed)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the garden hose")
        XCTAssertTrue(poll(10) { (try? self.moment())?.keys == 2 }, "the card has not its two box keys")

        // 1. He acknowledges the first box alone: it greys in place, the card stays for him.
        let first = card.descendants(matching: .any).matching(identifier: "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, first), "the first box's Acknowledge is not in sight")
        let before = try moment()
        let height = try XCTUnwrap(before.card?.frame.height)
        let belowTop = before.below?.frame.minY ?? -1
        first.tap()
        XCTAssertTrue(poll(3) { self.state.readAt("tm-d101") != nil }, "the box's Acknowledge was not sent at once")
        XCTAssertTrue(poll(3) { (try? self.moment()).map { $0.pills == 1 && $0.keys == 1 } == true },
                      "the box did not grey in place with the other box still to acknowledge")
        let one = try moment()
        XCTAssertTrue(one.pillInBox, "the box's \"Acknowledged\" is not in its own foot")
        XCTAssertEqual(one.card?.frame.height ?? -1, height, accuracy: 1, "the card changed its height when the box greyed")
        XCTAssertEqual(one.below?.frame.minY ?? -1, belowTop, accuracy: 1, "the card below moved when the box greyed")
        XCTAssertFalse(one.acked?.contains("acknowledged") ?? false, "the head counted a card that is still for him")
        shot(app, "6-one-box-greyed")

        // 2. Past the old three seconds, after the list read the box as read: it still stands.
        Thread.sleep(forTimeInterval: 4.5)
        let still = try moment()
        XCTAssertEqual(still.pills, 1, "the greyed box left before the list's timer")
        XCTAssertEqual(still.card?.frame.height ?? -1, height, accuracy: 1, "the card changed its height while the box stood greyed")

        // 3. His last box: the card greys whole, one grey with no box greyed in it, and the head counts it.
        let last = card.descendants(matching: .any).matching(identifier: "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, last), "the second box's Acknowledge is not in sight")
        // Where its Acknowledge, the card's Follow up field and its Send stand, for the taps on the
        // greyed card below (each is hidden then, its room kept).
        let keyAt = last.frame
        let input = element(app, "org.thread.followUp.\(Self.boxed).input")
        let send = element(app, "org.thread.followUp.\(Self.boxed).send")
        XCTAssertTrue(input.exists && send.exists, "the card has no Follow up field")
        let inputAt = input.frame, sendAt = send.frame
        XCTAssertLessThan(sendAt.maxY, app.frame.maxY - 120, "the card's Follow up is not on screen with its last box")
        let tapped = Date()
        last.tap()
        XCTAssertTrue(poll(3) { self.state.readAt("tm-d102") != nil || self.state.readAt("close:\(Self.boxed)") != nil },
                      "the last box's Acknowledge was not sent at once")
        XCTAssertTrue(poll(3) { (try? self.moment()).map { $0.pills == 1 && !$0.pillInBox } == true },
                      "the card did not grey whole, as one grey")
        XCTAssertTrue(poll(3) { (try? self.moment())?.acked?.contains("1 acknowledged") == true }, "the head does not count the card")
        XCTAssertEqual((try moment()).card?.frame.height ?? -1, height, accuracy: 1, "the card changed its height when it greyed whole")
        shot(app, "7-card-greyed-whole")

        // 3b. Taps where the greyed card's hidden controls stand write nothing: its last box's
        // Acknowledge, its Follow up field (no keyboard comes) and its Send (2026-12-09 review).
        let writesGreyed = state.count(Self.boxed)
        let at = { (r: CGRect) in app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: r.midX, dy: r.midY)) }
        at(keyAt).tap()
        at(inputAt).tap()
        XCTAssertFalse(app.keyboards.element.waitForExistence(timeout: 2), "the greyed card's hidden Follow up field took the keyboard")
        at(sendAt).tap()
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(state.count(Self.boxed), writesGreyed, "a tap on the greyed card's hidden Acknowledge sent a write")
        XCTAssertEqual(state.followUpCount, 0, "a tap on the greyed card's hidden Follow up sent a Follow up")
        let hidden = try moment()
        XCTAssertEqual(hidden.keys, 0, "a hidden Acknowledge of the greyed card is still in the accessibility tree")
        XCTAssertEqual(hidden.card?.frame.height ?? -1, height, accuracy: 1, "the taps on the greyed card changed its height")
        print("[evidence] taps on the greyed card's hidden controls: writes \(state.count(Self.boxed) - writesGreyed), follow-ups \(state.followUpCount)")

        // 4. The timer runs out: the card leaves, the card below stays.
        XCTAssertTrue(poll(Self.hold + 8) { (try? self.moment())?.card == nil }, "the greyed card did not leave when the timer ran out")
        XCTAssertGreaterThan(Date().timeIntervalSince(tapped), Self.hold - 0.5, "the card left before the timer ran out")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertNotNil((try moment()).below, "the card below left too")
        XCTAssertEqual(state.count(Self.boxed), 2, "a tap on a greyed part sent a write")
        shot(app, "8-card-gone")
    }
}
