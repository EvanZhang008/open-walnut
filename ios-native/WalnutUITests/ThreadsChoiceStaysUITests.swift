import XCTest

/// His choice on a decision holds the card as at his tap (2026-12-09: after he picks an option the
/// card no longer animates away a second later; it greys in place as an acknowledged card does and
/// leaves with the list's one timer). The test shortens the timer to 15 s
/// (`-walnut.debugAckStaySeconds`). The fixture files his choice as the server does (his words a new
/// message, the answer before them read, the card the node's turn and out of his view), so a card
/// redrawn from the server's row would move or vanish at once.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsChoiceStaysUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let hold: TimeInterval = 15
    /// The decision card with nothing else for him on it (his choice greys it whole).
    private static let alone = "th-7e0000d1"
    /// The decision card with another answer still waiting for him (his choice greys its decision box only).
    private static let owing = "th-7e0000d2"
    /// An ordinary card below them: it must not move.
    private static let below = "th-7e0000d3"

    fileprivate static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }
    private static let t30 = iso(30), t29 = iso(29), t20 = iso(20), t19 = iso(19), t50 = iso(50), t49 = iso(49)

    /// What the page sent: its follow-ups (his choice) and its thread writes.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var chose: [String: (text: String, at: String)] = [:]
        private var patches: [[String: Any]] = []
        func choose(_ thread: String, _ text: String) {
            let at = ThreadsChoiceStaysUITests.iso(0)
            lock.lock(); chose[thread] = (text, at); lock.unlock()
        }
        func choice(_ thread: String) -> (text: String, at: String)? { lock.lock(); defer { lock.unlock() }; return chose[thread] }
        func patch(_ json: [String: Any]) { lock.lock(); patches.append(json); lock.unlock() }
        func patches(_ thread: String) -> Int {
            lock.lock(); defer { lock.unlock() }
            return patches.filter { $0["thread"] as? String == thread }.count
        }
    }

    private static let options: [[String: Any]] = [
        ["id": "o1", "label": "Sage green", "recommended": true],
        ["id": "o2", "label": "Slate grey"],
    ]

    /// A card waiting on his decision; `extra`: a second answer on it he has not read yet.
    private func decision(_ id: String, title: String, extra: Bool) -> [String: Any] {
        let ask = "Which colour for the \(title.lowercased())?"
        var messages: [[String: Any]] = [["id": "tm-\(id.suffix(4))a", "at": Self.t30, "text": "Paint the \(title.lowercased())?", "via": "chat",
                                          "answer": ["text": ask, "at": Self.t29]]]
        if extra {
            messages.append(["id": "tm-\(id.suffix(4))b", "at": Self.t20, "text": "When does the paint shop open?", "via": "chat",
                             "answer": ["text": "The paint shop opens at nine on Saturday.", "at": Self.t19]])
        }
        var t: [String: Any] = ["id": id, "title": title, "state": "needs", "one_card": true, "options": Self.options,
                                "reply": ask, "replyAt": Self.t29, "messages": messages,
                                "createdAt": Self.t30, "updatedAt": extra ? Self.t19 : Self.t29, "shown": true, "counted": true]
        // Filed as the server files his choice: his words a new message, the answers before read, the node's turn.
        if let c = state.choice(id) {
            for i in messages.indices { messages[i]["readAt"] = c.at }
            messages.append(["id": "tm-\(id.suffix(4))c", "at": c.at, "text": c.text, "via": "follow-up"])
            t["messages"] = messages
            t["state"] = "working"
            t["shown"] = false
            t["counted"] = false
            t["updatedAt"] = c.at
            t.removeValue(forKey: "options")
        }
        return t
    }

    private func threads() -> [[String: Any]] {
        let b: [String: Any] = ["id": Self.below, "title": "Gutter clean", "state": "answered", "shown": true, "counted": true,
                                "createdAt": Self.t50, "updatedAt": Self.t49,
                                "messages": [["id": "tm-d3a1", "at": Self.t50, "text": "When are the gutters cleaned?", "via": "chat",
                                              "answer": ["text": "The crew comes on Friday at nine.", "at": Self.t49]]]]
        return [decision(Self.alone, title: "Fence", extra: false), decision(Self.owing, title: "Shed", extra: true), b]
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
                let open = all.filter { $0["shown"] as? Bool != false }
                return (200, ["threads": target.contains("closed=1") ? [] : all,
                              "closed_count": 0, "shown_count": open.count])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                // His choice, filed under its thread.
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                if let thread = json["threadId"] as? String, let text = json["text"] as? String { state.choose(thread, text) }
                return (200, ["messageId": json["messageId"] as? String ?? "m-fixture", "queued": false])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                var json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                json["thread"] = String(path.dropFirst("\(task)/threads/".count))
                state.patch(json)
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
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.below)"])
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

    /// The card's head in sight for a picture (after the frames were compared: scrolling moves it).
    private func showCard(_ app: XCUIApplication, _ card: XCUIElement) {
        let title = inside(card, "org.thread.title").firstMatch
        if title.exists { bringIntoSight(app, title) }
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

    /// The app at one moment (OneMoment.swift): a card, what its grey says, and its head's word.
    private struct Moment {
        let root: XCUIElementSnapshot
        func card(_ id: String) -> XCUIElementSnapshot? { root.first(id: "org.thread.\(id)") }
        /// The words of the greyed card's or box's pills ("Chose Sage green", "Acknowledged").
        func pills(_ id: String) -> [String] { card(id)?.allNodes.filter { $0.identifier == "org.thread.acked" && !$0.frame.isEmpty }.map(\.label) ?? [] }
        func stateWord(_ id: String) -> String? { card(id)?.first(id: "org.thread.state.stay")?.label }
    }

    private var app: XCUIApplication?
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    // MARK: - The tests

    func testHisChoiceGreysTheCardInPlaceSayingWhatHeChoseThenItLeavesWithTheTimer() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let (d, b) = (Self.alone, Self.below)
        let card = element(app, "org.thread.\(d)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the fence decision")
        let option = inside(card, "org.thread.option.o1").firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the decision has no option to tap")
        XCTAssertTrue(bringIntoSight(app, option), "the option is not in sight")
        let before = try moment()
        let frame = try XCTUnwrap(before.card(d)?.frame)
        let belowBefore = try XCTUnwrap(before.card(b)?.frame, "no card under the decisions")
        shot(app, "choice-0-before")

        let tapped = Date()
        option.tap()
        XCTAssertTrue(poll(5) { state.choice(d) != nil }, "his choice was not sent")
        XCTAssertTrue(poll(3) { (try? self.moment())?.pills(d).contains("Chose Sage green") == true }, "the card does not say what he chose")
        // The server's row of it now reads Working and out of his view: the card still stands as at his tap.
        Thread.sleep(forTimeInterval: 2.5)
        let held = try moment()
        XCTAssertNil(held.card(d)?.first(id: "org.thread.leaving"), "a striped grey box came instead of the greyed card")
        XCTAssertEqual(held.stateWord(d), "Chose", "the head does not say Chose")
        XCTAssertEqual(held.card(d)?.frame.minY ?? -1, frame.minY, accuracy: 1, "the greyed card moved")
        XCTAssertEqual(held.card(d)?.frame.height ?? -1, frame.height, accuracy: 1, "the greyed card changed its height")
        XCTAssertEqual(held.card(b)?.frame.minY ?? -1, belowBefore.minY, accuracy: 1, "a card below moved")
        let other = inside(card, "org.thread.option.o2").firstMatch
        XCTAssertFalse(other.exists && other.isHittable, "an option of the greyed card still takes a tap")
        XCTAssertNil(held.card(d)?.first(id: "org.thread.followUp.sent"), "a sent line was added to the card held as at his choice")
        print("[evidence] held \(Int(Date().timeIntervalSince(tapped) * 1000)) ms after his tap; pills \(held.pills(d))")
        showCard(app, card)
        shot(app, "choice-1-greyed-whole")

        // The timer runs out: the card leaves (drawn live, in Working, folded).
        let gone = poll(Self.hold + 10) { (try? self.moment())?.card(d) == nil }
        XCTAssertTrue(gone, "the greyed card did not leave when the timer ran out")
        XCTAssertGreaterThan(Date().timeIntervalSince(tapped), Self.hold - 0.5, "the greyed card left before the timer ran out")
        print("[evidence] left \(Int(Date().timeIntervalSince(tapped) * 1000)) ms after his tap")
        Thread.sleep(forTimeInterval: 1)
        shot(app, "choice-2-gone")
    }

    func testWithAnotherBoxWaitingOnlyTheDecisionBoxGreysAndTheOtherKeepsItsAcknowledge() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let d = Self.owing
        let card = element(app, "org.thread.\(d)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the shed decision")
        let option = inside(card, "org.thread.option.o2").firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the decision has no option to tap")
        XCTAssertTrue(bringIntoSight(app, option), "the option is not in sight")
        XCTAssertTrue(poll(5) { inside(card, "org.thread.box.ack").count == 1 }, "the other answer has not its Acknowledge")
        let frame = try XCTUnwrap(try moment().card(d)?.frame)

        let tapped = Date()
        option.tap()
        XCTAssertTrue(poll(5) { state.choice(d) != nil }, "his choice was not sent")
        XCTAssertTrue(poll(3) { (try? self.moment())?.pills(d).contains("Chose Slate grey") == true }, "the decision box does not say what he chose")
        Thread.sleep(forTimeInterval: 2.5)
        let held = try moment()
        XCTAssertNil(held.stateWord(d), "the head says Chose while another box still waits for him")
        // A card waiting on his decision draws no card-wide Acknowledge (2026-11-20 rule: Acknowledge is
        // for a card that asks no choice), and drawn as at his choice it still draws none: no
        // "Acknowledge all" to tap here; its route is pinned by OrgAckStayChoiceTests.
        XCTAssertEqual(inside(card, "org.thread.ack").count, 0, "a card-wide Acknowledge is drawn on the card held by his choice")
        XCTAssertEqual(held.card(d)?.frame.minY ?? -1, frame.minY, accuracy: 1, "the card moved")
        XCTAssertEqual(held.card(d)?.frame.height ?? -1, frame.height, accuracy: 1, "the card changed its height")
        // The picture as the screen stands: scrolling the head into sight for it took 7 s on CI and ran
        // the press below past the stay (run 48471761909: the card left 15 s after his choice, as it
        // should, before the box's Acknowledge was looked for). Pictures that move the list come after
        // the test's last press (tests/web/ios-ui-stay-press-budget-guard.test.ts).
        shot(app, "choice-3-decision-box-only")

        // The other box keeps its Acknowledge and a tap greys it in place, inside the stay his choice started.
        let ack = inside(card, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "the other box's Acknowledge is not in sight")
        let spent = Date().timeIntervalSince(tapped)
        XCTAssertLessThan(spent, Self.hold - 2, "the test reached the box's Acknowledge \(Int(spent)) s after his choice: the \(Int(Self.hold)) s stay was over, so the card had left")
        ack.tap()
        XCTAssertTrue(poll(3) { state.patches(d) == 1 }, "the box's Acknowledge was not sent")
        XCTAssertTrue(poll(3) { (try? self.moment())?.pills(d).contains("Acknowledged") == true }, "the other box did not grey in place")
        let after = try moment()
        XCTAssertEqual(after.card(d)?.frame.height ?? -1, frame.height, accuracy: 1, "the card changed its height when the box greyed")
        XCTAssertTrue(after.pills(d).contains("Chose Slate grey"), "the decision box lost its word")
        showCard(app, card)
        shot(app, "choice-4-both-boxes-greyed")
    }
}
