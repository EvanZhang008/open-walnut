import XCTest

/// A card he acknowledges stays greyed in place until the list's one timer runs out, then every
/// greyed card of the list leaves together (experiment threads_ack_stays, 2026-12-06: the user
/// picked "show it for three minutes, then it goes" over a grey box that leaves after three
/// seconds). The test shortens the timer to 20 s (`-walnut.debugAckStaySeconds`) so it sees it run
/// out; the rules are the same: one timer per list, restarted by each further Acknowledge, the
/// server told at once, nothing below moving while a card stands greyed.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data). The fixture keeps what he acknowledged, as the server does.
final class ThreadsAckStaysUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let hold: TimeInterval = 20
    /// Three cards with one answer each: Acknowledge on its one box takes the card from its group.
    private static let cards: [(id: String, title: String, ask: String, answer: String, minutesAgo: Double)] = [
        ("th-7e0000c1", "Seed order", "Did the seeds ship?", "They ship on Tuesday, two boxes.", 30),
        ("th-7e0000c2", "Fence paint", "Which colour for the fence?", "Sage green, two coats.", 50),
        ("th-7e0000c3", "Gutter clean", "When are the gutters cleaned?", "The crew comes on Friday at nine.", 70),
    ]

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let base: [String: (ask: String, answer: String)] = {
        var m: [String: (String, String)] = [:]
        for c in cards { m[c.id] = (iso(c.minutesAgo), iso(c.minutesAgo - 1)) }
        return m
    }()

    /// The thread writes the page sent, and the threads they acknowledged.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [(json: [String: Any], at: Date)] = []
        private var read: [String: String] = [:]
        func add(_ json: [String: Any]) {
            lock.lock()
            all.append((json, Date()))
            if let id = json["thread"] as? String { read[id] = ISO8601DateFormatter().string(from: Date()) }
            lock.unlock()
        }
        func writeAt(_ thread: String) -> Date? {
            lock.lock(); defer { lock.unlock() }
            return all.first { $0.json["thread"] as? String == thread }?.at
        }
        func readAt(_ id: String) -> String? { lock.lock(); defer { lock.unlock() }; return read[id] }
        func writes(_ thread: String) -> Int {
            lock.lock(); defer { lock.unlock() }
            return all.filter { $0.json["thread"] as? String == thread }.count
        }
    }

    private func thread(_ c: (id: String, title: String, ask: String, answer: String, minutesAgo: Double)) -> [String: Any] {
        let at = Self.base[c.id]!
        var m: [String: Any] = ["id": "tm-\(c.id.suffix(4))", "at": at.ask, "text": c.ask, "via": "chat",
                                "answer": ["text": c.answer, "at": at.answer]]
        var t: [String: Any] = ["id": c.id, "title": c.title, "state": "answered", "messages": [m],
                                "createdAt": at.ask, "updatedAt": at.answer, "shown": true, "counted": true]
        if let r = state.readAt(c.id) {
            m["readAt"] = r
            t["messages"] = [m]
            t["closed"] = ["how": "acked", "at": r, "by": "human"]
            t["shown"] = false
            t["counted"] = false
        }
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
                // The open read, then the closed one (`closed=1`): what he acknowledged is there, closed.
                let all = Self.cards.compactMap { self?.thread($0) }
                let open = all.filter { $0["closed"] == nil }
                let closed = all.filter { $0["closed"] != nil }
                return (200, ["threads": target.contains("closed=1") ? closed : open,
                              "closed_count": closed.count, "shown_count": open.count])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                var json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                json["thread"] = String(path.dropFirst("\(task)/threads/".count))
                state.add(json)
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
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.cards[0].id)"])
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

    /// The app at one moment (OneMoment.swift): a card, whether it stands greyed, and the head's word.
    private struct Moment {
        let root: XCUIElementSnapshot
        func card(_ id: String) -> XCUIElementSnapshot? { root.first(id: "org.thread.\(id)") }
        func greyed(_ id: String) -> Bool { card(id)?.first(id: "org.thread.acked") != nil }
        /// The Needs you head's words ("Needs you, 0, 1 acknowledged").
        var acked: String? { root.first(id: "org.threads.group.needs")?.label }
    }

    private var app: XCUIApplication?
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    private func sleep(until t: Date) { Thread.sleep(forTimeInterval: max(0, t.timeIntervalSinceNow)) }

    // MARK: - The test

    func testAcknowledgedCardsStayGreyedInPlaceUntilTheListsOneTimerThenLeaveTogether() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let (a, b, c) = (Self.cards[0].id, Self.cards[1].id, Self.cards[2].id)
        let cardA = element(app, "org.thread.\(a)")
        XCTAssertTrue(cardA.waitForExistence(timeout: 45), "no card for the seed order")
        XCTAssertTrue(poll(10) { inside(cardA, "org.thread.box.ack").count == 1 }, "the card has not its one Acknowledge")

        // 1. He acknowledges the first card: it greys where it is, the server hears at once.
        let ackA = inside(cardA, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ackA), "the first card's Acknowledge is not in sight")
        let before = try moment()
        let belowBefore = try XCTUnwrap(before.card(c)?.frame ?? before.card(b)?.frame, "no card under the first")
        let heightBefore = try XCTUnwrap(before.card(a)?.frame.height)
        // Where its Acknowledge stands: drawn hidden once the card greys, it is in no tree to tap by name.
        let ackAAt = ackA.frame
        let tappedA = Date()
        ackA.tap()
        XCTAssertTrue(poll(3) { state.writeAt(a) != nil }, "the Acknowledge was not sent at once")
        XCTAssertTrue(poll(3) { (try? self.moment())?.greyed(a) == true }, "the card did not grey in place")
        let first = try moment()
        XCTAssertNil(first.card(a)?.first(id: "org.thread.leaving"), "a striped grey box came instead of the greyed card")
        XCTAssertEqual(first.card(a)?.frame.height ?? -1, heightBefore, accuracy: 1, "the greyed card changed its height")
        let belowID = before.card(c) != nil ? c : b
        XCTAssertEqual(first.card(belowID)?.frame.minY ?? -1, belowBefore.minY, accuracy: 1, "a card below moved when the card greyed")
        XCTAssertTrue(first.acked?.contains("1 acknowledged") == true, "the group head does not say one is acknowledged: \(first.acked ?? "none")")
        shot(app, "1-one-greyed")

        // Its controls take no touch: a tap where its Acknowledge was sends nothing.
        XCTAssertFalse(ackA.exists, "the greyed card's hidden Acknowledge is still in the accessibility tree")
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: ackAAt.midX, dy: ackAAt.midY)).tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(state.writes(a), 1, "a tap on the greyed card sent a write")

        // 2. Past the old three seconds it still stands, greyed, with nothing below moved.
        sleep(until: tappedA.addingTimeInterval(4.5))
        let still = try moment()
        XCTAssertTrue(still.greyed(a), "the greyed card left before the list's timer")
        XCTAssertEqual(still.card(belowID)?.frame.minY ?? -1, belowBefore.minY, accuracy: 1, "a card below moved while the card stood greyed")

        // 3. A second Acknowledge restarts the one timer for both.
        let cardB = element(app, "org.thread.\(b)")
        let ackB = inside(cardB, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, ackB), "the second card's Acknowledge is not in sight")
        // The second press must come inside the first card's timer, or there is nothing to restart:
        // the slow steps (the head scrolled into sight, its picture) come after it (2026-12-07, main
        // CI: they took the second press 22 s past the first, the first card had left).
        let tappedB = Date()
        ackB.tap()
        XCTAssertTrue(poll(3) { (try? self.moment())?.greyed(b) == true }, "the second card did not grey in place")
        XCTAssertTrue(poll(3) { (try? self.moment())?.acked?.contains("2 acknowledged") == true }, "the head does not count two acknowledged")
        print("[evidence] second press \(Int(tappedB.timeIntervalSince(tappedA) * 1000)) ms after the first")
        shot(app, "2-two-greyed")

        // The head in sight: its count, "2 acknowledged" and the timer's pie (scrolling moves nothing out).
        let head = element(app, "org.threads.group.needs")
        if bringIntoSight(app, head) { shot(app, "2b-head-with-pie") }
        let scrolled = try moment()
        XCTAssertTrue(scrolled.greyed(a) && scrolled.greyed(b), "scrolling took a greyed card away")
        // Past the first card's own time: it waits for the timer the second press restarted.
        sleep(until: tappedA.addingTimeInterval(Self.hold + 1))
        if Date() < tappedB.addingTimeInterval(Self.hold - 0.5) {
            let later = try moment()
            XCTAssertTrue(later.greyed(a) && later.greyed(b), "a greyed card left before the restarted timer ran out")
        }

        // 4. The timer runs out: both leave together, the third stays.
        var seen: [(a: Bool, b: Bool)] = []
        let gone = poll(Self.hold + 8) {
            guard let m = try? self.moment() else { return false }
            let s = (m.card(a) != nil, m.card(b) != nil)
            seen.append(s)
            return !s.0 && !s.1
        }
        XCTAssertTrue(gone, "the greyed cards did not leave when the timer ran out")
        XCTAssertFalse(seen.contains { $0.a != $0.b }, "the greyed cards did not leave together: \(seen)")
        print("[evidence] the greyed cards left \(Int(Date().timeIntervalSince(tappedB) * 1000)) ms after the last Acknowledge")
        XCTAssertGreaterThan(Date().timeIntervalSince(tappedB), Self.hold - 0.5, "the greyed cards left before the timer ran out")
        // Once the glide has settled: the card left is where the two were.
        Thread.sleep(forTimeInterval: 1)
        let after = try moment()
        XCTAssertNotNil(after.card(c), "the card he did not acknowledge left too")
        XCTAssertFalse(after.acked?.contains("acknowledged") ?? false, "the head still says some are acknowledged")
        shot(app, "3-both-gone")
    }

    /// Above the chat box, which rides on the keyboard while it is up; drags never start on `field`.
    @discardableResult
    private func bringAboveKeyboard(_ app: XCUIApplication, _ el: XCUIElement, avoiding field: XCUIElement) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            var top = list.upperBound
            if let keys = keyboardTop(app) { top = min(top, keys - 8) }
            if box.exists { top = min(top, box.frame.minY - boxClearance) }
            return list.lowerBound...max(list.lowerBound + 1, top)
        }
        return scrollList(app, el, band: band, avoiding: field) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func hasFocus(_ el: XCUIElement) -> Bool { (el.value(forKey: "hasKeyboardFocus") as? Bool) == true }

    /// A card that greys lets go of the keyboard only when he was typing in it: words he is writing
    /// in another card's Follow up keep the keyboard and take what he types next.
    func testOnlyTheGreyedCardsOwnFollowUpLetsGoOfTheKeyboard() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let (a, b, c) = (Self.cards[0].id, Self.cards[1].id, Self.cards[2].id)
        let cardA = element(app, "org.thread.\(a)")
        XCTAssertTrue(cardA.waitForExistence(timeout: 45), "no card for the seed order")
        let keys = app.keyboards.element
        let composer = element(app, "chat.composer")

        // He writes in the first card's own Follow up and acknowledges that card: the keyboard goes.
        let inputA = element(app, "org.thread.followUp.\(a).input")
        XCTAssertTrue(bringIntoSight(app, inputA), "the first card's Follow up is not in sight")
        inputA.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 8), "no keyboard for the Follow up")
        inputA.typeText("Two boxes")
        let ackA = inside(cardA, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringAboveKeyboard(app, ackA, avoiding: inputA), "the first card's Acknowledge is not in sight above the keyboard")
        ackA.tap()
        // Which half failed, when one does (2026-12-15, main CI run 49497896566: "the card did not grey
        // in place", with no evidence of whether the tap reached the key).
        XCTAssertTrue(poll(3) { state.writeAt(a) != nil }, "the Acknowledge above the keyboard was not sent")
        XCTAssertTrue(poll(3) { (try? self.moment())?.greyed(a) == true }, "the card did not grey in place")
        XCTAssertTrue(poll(3) { !keys.exists }, "the greyed card's own Follow up kept the keyboard")
        shot(app, "4-own-box-let-go")

        // He writes in the third card's Follow up, then acknowledges the second card.
        let inputC = element(app, "org.thread.followUp.\(c).input")
        XCTAssertTrue(bringIntoSight(app, inputC), "the third card's Follow up is not in sight")
        inputC.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 8), "no keyboard for the Follow up")
        inputC.typeText("Paint first")
        // Where the box he types in stands once the keyboard is up (the chat box rides on it).
        print("[evidence] typing box bottom \(Int(inputC.frame.maxY)), chat box top \(composer.exists ? Int(composer.frame.minY) : -1), keyboard top \(Int(keyboardTop(app) ?? -1))")
        let cardB = element(app, "org.thread.\(b)")
        let ackB = inside(cardB, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringAboveKeyboard(app, ackB, avoiding: inputC), "the second card's Acknowledge is not in sight above the keyboard")
        ackB.tap()
        XCTAssertTrue(poll(3) { (try? self.moment())?.greyed(b) == true }, "the second card did not grey in place")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(keys.exists, "another card greying took the keyboard from the Follow up he was writing in")
        XCTAssertTrue(hasFocus(inputC), "the Follow up he was writing in lost the keyboard")
        inputC.typeText(" today")
        XCTAssertTrue(waitForValue(inputC, "Paint first today"), "what he typed next did not go on in his Follow up")
        shot(app, "5a-card-greyed-keyboard-up")
        // The box he is typing in, brought into sight: his words and the keyboard still there.
        XCTAssertTrue(bringAboveKeyboard(app, inputC, avoiding: inputC), "the Follow up he types in is not in sight above the keyboard")
        XCTAssertTrue(hasFocus(inputC), "scrolling to the Follow up took the keyboard")
        shot(app, "5b-typing-box-in-sight")
    }
}
