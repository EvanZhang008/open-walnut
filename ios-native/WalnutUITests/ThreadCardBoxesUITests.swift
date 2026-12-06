import XCTest

/// The phone's thread cards as the user picked them on the web (experiments threads_card_boxes and
/// threads_close_motion, 2026-12-04 and 12-05): one box per follow-up, his words and its answer,
/// each answer once with its own Acknowledge and no "Acknowledge all"; one reply the list read cut
/// is never drawn twice; and what he acknowledges turns into a striped grey box in its place for
/// about three seconds, then fades, an answer inside its card and the whole card alike.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data). The task is in Threads only, so its session page is its Threads view. The fixture keeps
/// what he acknowledged, as the server does, so a read after the write agrees with the phone.
final class ThreadCardBoxesUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let dupID = "th-7d0000b1"
    private static let pairID = "th-7d0000b2"
    private static let updateID = "th-7d0000b3"
    private static let pairQuestions = ["tm-b2a1", "tm-b2a2"]
    private static let noteID = "th-7d0000b4"
    private static let noteQuestions = ["tm-b4a1", "tm-b4a2"]

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    /// One time base for the run, so a read after a write draws the same times.
    private static let base: [String: String] = {
        var m: [String: String] = [:]
        for (k, v) in [("dupAsk", 9.0), ("dupHold", 6.0), ("p1", 40.0), ("p1a", 39.0), ("p2", 20.0), ("p2a", 19.0),
                       ("uAsk", 120.0), ("uAns", 110.0), ("uUpd", 30.0),
                       ("n1", 60.0), ("n2", 55.0), ("n1a", 50.0), ("n2a", 10.0)] { m[k] = iso(v) }
        return m
    }()

    /// The thread writes the page sent, and what they marked read.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [[String: Any]] = []
        private var read: [String: String] = [:]
        func add(_ json: [String: Any]) {
            lock.lock()
            all.append(json)
            for item in (json["ack_answers"] as? [[String: Any]]) ?? [] {
                if let id = item["id"] as? String { read[id] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(1)) }
            }
            lock.unlock()
        }
        var writes: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return all }
        func readAt(_ id: String) -> String? { lock.lock(); defer { lock.unlock() }; return read[id] }
    }

    // MARK: - The fixture

    private static let cfsWhole = "Okay, you asked me to check with the hall office on Monday: is the room free on the 14th, and does it seat sixty. "
        + "I handed it to the task that keeps the club calendar, with your words as you said them.\n\n"
        + "It will do three things:\n\n- **Draft:** write the booking request first and send it to you.\n- **Send:** on Monday morning, once the office opens.\n- **Report:** the booking and the reply back to you."

    /// His 13:45 screenshot: holding words the list read cut to 200 characters, and the node's update
    /// holding them whole. Drawn once.
    private static func dup() -> [String: Any] {
        let cut = String(cfsWhole.prefix(200)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
        return [
            "id": dupID, "title": "Book the hall for the spring fair?", "state": "answered",
            "reply": cfsWhole, "replyAt": base["dupHold"]!, "replyIs": "reply",
            "messages": [[
                "id": "tm-b1a1", "at": base["dupAsk"]!, "text": "Can we ask on Monday whether the hall is free on the 14th?", "via": "chat",
                "answer": ["text": cut, "at": base["dupHold"]!, "interim": true, "part": true, "clipped": true],
            ]],
            "createdAt": base["dupAsk"]!, "updatedAt": base["dupHold"]!, "shown": true, "counted": true,
        ]
    }

    /// Two questions asked apart, each answered: two boxes, each its own Acknowledge.
    private func pair() -> [String: Any] {
        let asks = ["Which week works for the move?", "And who brings the van?"]
        let answers = ["The second week of January: the lease ends on the 9th.", "The moving company has a van free on Saturday."]
        let ats = [(Self.base["p1"]!, Self.base["p1a"]!), (Self.base["p2"]!, Self.base["p2a"]!)]
        let messages = (0..<2).map { i -> [String: Any] in
            var m: [String: Any] = ["id": Self.pairQuestions[i], "at": ats[i].0, "text": asks[i], "via": "chat",
                                    "answer": ["text": answers[i], "at": ats[i].1]]
            if i > 0 { m["readsNothing"] = true }
            if let r = state.readAt(Self.pairQuestions[i]) { m["readAt"] = r }
            return m
        }
        var t: [String: Any] = [
            "id": Self.pairID, "title": "Rental plan", "state": "answered", "messages": messages,
            "createdAt": ats[0].0, "updatedAt": ats[1].1, "shown": true, "counted": true,
        ]
        if Self.pairQuestions.allSatisfy({ state.readAt($0) != nil }) {
            t["closed"] = ["how": "acked", "at": state.readAt(Self.pairQuestions[1])!, "by": "human"]
            t["shown"] = false
            t["counted"] = false
        }
        return t
    }

    /// Two answers, and a summary that is the newer one plus the earlier note a write carried into
    /// its end (one reply is one thing, 2026-12-06): the note is never a box of its own; it waits
    /// behind Earlier, unread until the summary's answer box is acknowledged.
    /// Both asked before either answer came, so his second message reads neither answer.
    private func noteCard() -> [String: Any] {
        let asks = ["Which soil for the beds?", "Where do the beds go?"]
        let answers = ["Two parts topsoil, one part compost.", "By the shed now."]
        let ats = [(Self.base["n1"]!, Self.base["n1a"]!), (Self.base["n2"]!, Self.base["n2a"]!)]
        let messages = (0..<2).map { i -> [String: Any] in
            var m: [String: Any] = ["id": Self.noteQuestions[i], "at": ats[i].0, "text": asks[i], "via": "chat",
                                    "answer": ["text": answers[i], "at": ats[i].1, "part": true]]
            if let r = state.readAt(Self.noteQuestions[i]) { m["readAt"] = r }
            return m
        }
        var t: [String: Any] = [
            "id": Self.noteID, "title": "Bed rows", "state": "answered", "replyIs": "reply",
            "reply": "By the shed now.\n\n**Earlier on this card:** The first plan put the beds along the fence.",
            "replyAt": ats[1].1, "messages": messages,
            "createdAt": ats[0].0, "updatedAt": ats[1].1, "shown": true, "counted": true,
        ]
        if Self.noteQuestions.allSatisfy({ state.readAt($0) != nil }) {
            t["closed"] = ["how": "acked", "at": state.readAt(Self.noteQuestions[1])!, "by": "human"]
            t["shown"] = false
            t["counted"] = false
        }
        return t
    }

    /// His 13:48 screenshot: an answer, and later the node's update in other words: two boxes.
    private static func update() -> [String: Any] {
        [
            "id": updateID, "title": "Porch light stays on", "state": "answered",
            "reply": "The home task says a power cut had reset the porch light's timer; it is set again.",
            "replyAt": base["uUpd"]!,
            "messages": [[
                "id": "tm-b3a1", "at": base["uAsk"]!, "text": "The porch light stays on all night.", "via": "chat",
                "answer": ["text": "Handed to the home task; it will find out why and try it once.", "at": base["uAns"]!],
            ]],
            "createdAt": base["uAsk"]!, "updatedAt": base["uUpd"]!, "shown": true, "counted": true,
        ]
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
                    "threads_card_boxes": true, "threads_close_motion": true,
                ]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                let pair = self?.pair() ?? [:]
                let note = self?.noteCard() ?? [:]
                let all = [Self.dup(), pair, Self.update(), note]
                let open = all.filter { $0["closed"] == nil }
                return (200, ["threads": open, "closed_count": all.count - open.count, "shown_count": open.count])
            case ("GET", "\(task)/threads/\(Self.dupID)"):
                // The thread read whole still carries the cut answer (an answer stored cut), so one box can
                // only come from the phone matching the cut head to the update: the guard of that rule.
                return (200, ["task_id": Self.taskID, "thread": Self.dup()])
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
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.pairID)"])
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

    /// The app at one moment while a grey box stands: the tree, the card `id` and the grey box, all
    /// from one snapshot (OneMoment.swift). The grey box is a box's, inside the card; with
    /// `cardLabel`, the whole card's, found by its label anywhere. Fails with `gone` when it has left.
    private func standing(_ app: XCUIApplication, _ id: String, cardLabel: String? = nil,
                          _ gone: String = "the grey box left at once",
                          file: StaticString = #filePath, line: UInt = #line)
        throws -> (root: XCUIElementSnapshot, card: XCUIElementSnapshot?, ghost: XCUIElementSnapshot) {
        let root = try app.snapshot()
        let card = root.first(id: "org.thread.\(id)")
        let ghost: XCUIElementSnapshot?
        if let cardLabel {
            ghost = root.allNodes.first { $0.identifier == "org.thread.leaving" && $0.label.hasPrefix(cardLabel) && !$0.frame.isEmpty }
        } else {
            ghost = card?.first(id: "org.thread.leaving")
        }
        return (root, card, try XCTUnwrap(ghost, gone, file: file, line: line))
    }

    private func poll(_ seconds: TimeInterval, _ ok: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if ok() { return true }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return ok()
    }

    // MARK: - The test

    func testBoxesDrawEachAnswerOnceAndWhatHeAcknowledgesTurnsGreyThenFades() throws {
        try startFixture()
        let app = try launchPaired()
        let pair = element(app, "org.thread.\(Self.pairID)")
        XCTAssertTrue(pair.waitForExistence(timeout: 45), "no card for the two answers")

        // 1. Two follow-ups, two boxes, each with its own Acknowledge; no card-wide "Acknowledge all".
        XCTAssertTrue(poll(10) { inside(pair, "org.thread.box.answer").count == 2 }, "the card does not draw two answer boxes")
        XCTAssertEqual(inside(pair, "org.thread.box.ack").count, 2, "each box has its own Acknowledge")
        XCTAssertEqual(inside(pair, "org.thread.box.bubble").count, 2, "his words are in their boxes")
        let all = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Acknowledge all")).firstMatch
        XCTAssertFalse(all.exists, "a boxed card draws no Acknowledge all")
        XCTAssertFalse(inside(pair, "org.thread.conversation").firstMatch.exists, "a boxed card has no Conversation toggle")
        shot(app, "1-two-boxes")

        // 2. The reply the list read cut, and the update holding it whole: one box, never two.
        let dup = element(app, "org.thread.\(Self.dupID)")
        XCTAssertTrue(bringIntoSight(app, dup), "the hall card is not in sight")
        // A box holding no control is no element of its own to XCUITest: read its words and footer instead.
        let texts = inside(dup, "org.thread.box.text")
        XCTAssertTrue(poll(10) { inside(dup, "org.thread.box.noAnswer").count == 1 }, "not one box for the holding words")
        XCTAssertEqual(inside(dup, "org.thread.box.update").count, 0, "the same words are drawn twice")
        let opening = texts.allElementsBoundByIndex.filter { $0.label.contains("check with the hall office on Monday") }
        XCTAssertEqual(opening.count, 1, "the reply's words are drawn once")
        XCTAssertTrue(poll(5) { texts.allElementsBoundByIndex.contains { $0.label.contains("Report") } },
                      "the one box reads the reply whole, not the list read's cut head")
        shot(app, "2-one-reply-one-box")

        // 3. An answer and a later update in other words: two boxes, each its own key.
        let upd = element(app, "org.thread.\(Self.updateID)")
        XCTAssertTrue(bringIntoSight(app, upd), "the porch light card is not in sight")
        XCTAssertEqual(inside(upd, "org.thread.box.answer").count, 1)
        XCTAssertEqual(inside(upd, "org.thread.box.update").count, 1)
        XCTAssertEqual(inside(upd, "org.thread.box.ack").count, 2)
        shot(app, "3-answer-and-update")

        // 4. One answer acknowledged: its box turns into the grey box, stays about three seconds, fades.
        XCTAssertTrue(bringIntoSight(app, pair), "the two-answer card is not in sight")
        let firstAck = inside(pair, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, firstAck), "the first box's Acknowledge is not in sight")
        // Read before the tap: the card's own height and the card below it.
        let below = upd.frame
        let cardBefore = pair.frame
        let tapped = Date()
        firstAck.tap()
        let ghost = inside(pair, "org.thread.leaving").firstMatch
        XCTAssertTrue(poll(1.5) { ghost.exists }, "no grey box where the answer was")
        let seen = Date()
        // The grey box leaves on its own clock, so what must hold while it stands is read from ONE
        // snapshot that holds it (`standing`): a frame read in a query of its own on a slow runner (each
        // query half a second) came after the box had gone and the card had closed up (CI run
        // 47677519449: the card below read 96 pt higher, the height of the box that had just left).
        let now = try standing(app, Self.pairID)
        XCTAssertEqual(now.ghost.label, "Acknowledged")
        XCTAssertNil(now.card?.first(id: "org.thread.boxes.earlier"), "the Earlier row came up under the grey box")
        XCTAssertEqual(now.card?.frame.height ?? -1, cardBefore.height, accuracy: 1, "the card changed its height while the grey box stood")
        XCTAssertEqual(now.root.first(id: "org.thread.\(Self.updateID)")?.frame.minY ?? -1, below.minY, accuracy: 1,
                       "a card below moved while the grey box stood")
        Thread.sleep(forTimeInterval: max(0, 2.0 - Date().timeIntervalSince(tapped)))
        let later = try standing(app, Self.pairID, "the grey box left before about three seconds")
        XCTAssertEqual(later.card?.frame.height ?? -1, cardBefore.height, accuracy: 1, "the card changed its height while the grey box stood")
        XCTAssertEqual(later.root.first(id: "org.thread.\(Self.updateID)")?.frame.minY ?? -1, below.minY, accuracy: 1,
                       "a card below moved while the grey box stood")
        XCTAssertTrue(poll(2.5) { !ghost.exists }, "the grey box stood much longer than about three seconds")
        print("[evidence] box grey box stood \(Int(Date().timeIntervalSince(seen) * 1000)) ms after it was first seen")
        shot(app, "4-box-grey-gone")
        XCTAssertTrue(poll(5) { inside(pair, "org.thread.box.answer").count == 1 }, "the acknowledged box is still open")
        XCTAssertTrue(inside(pair, "org.thread.boxes.earlier").firstMatch.exists, "no Earlier row for what he read")
        let first = try XCTUnwrap(state.writes.first { $0["thread"] as? String == Self.pairID }, "the box's Acknowledge sent no write")
        let items = try XCTUnwrap(first["ack_answers"] as? [[String: String]])
        XCTAssertEqual(items.map { $0["id"] }, [Self.pairQuestions[0]], "the write names the box he acknowledged")
        shot(app, "5-box-gone")

        // 5. The last answer acknowledged: the whole card turns grey with its title, then leaves.
        let lastAck = inside(pair, "org.thread.box.ack").firstMatch
        XCTAssertTrue(bringIntoSight(app, lastAck), "the last box's Acknowledge is not in sight")
        let under = upd.frame
        let tapped2 = Date()
        lastAck.tap()
        let cardGhost = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND label BEGINSWITH %@",
                                                                              "org.thread.leaving", "Acknowledged \u{00B7} Rental plan")).firstMatch
        XCTAssertTrue(poll(1.5) { cardGhost.exists }, "the card did not turn into the grey box")
        let seen2 = Date()
        Thread.sleep(forTimeInterval: max(0, 2.0 - Date().timeIntervalSince(tapped2)))
        // As above: the card below, read in the one snapshot that still holds the card's grey box.
        let held = try standing(app, Self.pairID, cardLabel: "Acknowledged \u{00B7} Rental plan",
                                "the card's grey box left before about three seconds")
        XCTAssertEqual(held.root.first(id: "org.thread.\(Self.updateID)")?.frame.minY ?? -1, under.minY, accuracy: 1,
                       "a card below moved while the card's grey box stood")
        shot(app, "6-card-grey")
        XCTAssertTrue(poll(3) { !cardGhost.exists }, "the card's grey box stood much longer than about three seconds")
        XCTAssertTrue(poll(3) { !pair.exists }, "the acknowledged card is still on the list")
        print("[evidence] card grey box stood \(Int(Date().timeIntervalSince(seen2) * 1000)) ms after it was first seen")
        shot(app, "7-card-gone")
        // The cards around it stayed: the other two are still there.
        XCTAssertTrue(dup.exists && upd.exists, "a card that was not acknowledged left too")
    }

    /// The earlier note a write carried with the summary is never a box of its own (2026-12-06, one
    /// thing is one box): the card draws its two answers' boxes, and the note is one entry behind
    /// Earlier, "<name>'s earlier update" with "before <time>". While its summary is unread the folded
    /// Earlier row carries the one unread dot (its name says "1 unread"); opened, the entry carries it.
    /// One press on the summary's box reads both: that box alone turns grey and leaves, and the dot goes.
    func testTheEarlierUpdateWaitsBehindEarlierWithTheUnreadDot() throws {
        try startFixture()
        let app = try launchPaired()
        let card = element(app, "org.thread.\(Self.noteID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the beds")
        XCTAssertTrue(poll(10) { inside(card, "org.thread.box.ack").count == 2 }, "the two answers do not have their Acknowledge")
        XCTAssertEqual(inside(card, "org.thread.box.history").count, 0, "the earlier update is a box of its own")
        let open = inside(card, "org.thread.box.text").allElementsBoundByIndex.map(\.label)
        XCTAssertFalse(open.contains { $0.contains("along the fence") }, "the earlier note is drawn among the open boxes")
        let row = inside(card, "org.thread.boxes.earlier").firstMatch
        XCTAssertTrue(bringIntoSight(app, row), "the Earlier row is not in sight")
        XCTAssertEqual(row.label, "Earlier, 1 entry, 1 unread", "the folded Earlier row does not say what is unread")
        shot(app, "1-one-box-earlier-dot")

        row.tap()
        let head = inside(card, "org.thread.box.head").matching(NSPredicate(format: "label ENDSWITH %@", "earlier update")).firstMatch
        XCTAssertTrue(head.waitForExistence(timeout: 5), "no entry for the earlier update behind Earlier")
        XCTAssertTrue(bringIntoSight(app, head), "the earlier update is not in sight")
        XCTAssertTrue(inside(card, "org.thread.box.unread").firstMatch.exists, "the unread entry has no dot")
        let texts = inside(card, "org.thread.box.text").allElementsBoundByIndex.map(\.label)
        XCTAssertEqual(texts.filter { $0.contains("along the fence") }.count, 1, "the earlier note is drawn once")
        XCTAssertFalse(texts.contains { $0.contains("By the shed now") && $0.contains("along the fence") }, "the note is inside the summary's box")
        let times = inside(card, "org.thread.box.time").allElementsBoundByIndex.map(\.label)
        XCTAssertTrue(times.contains { $0.hasPrefix("before ") }, "the earlier update says when it was: \(times)")
        XCTAssertEqual(inside(card, "org.thread.box.ack").count, 2, "opening Earlier changed what he can acknowledge")
        XCTAssertEqual(row.label, "Earlier, 1 entry, 1 unread", "the open Earlier row stopped naming the unread entry")
        shot(app, "2-earlier-open")
        row.tap()
        XCTAssertTrue(poll(3) { !head.exists }, "Earlier did not fold")

        let ack = inside(card, "org.thread.box.ack").element(boundBy: 1)
        XCTAssertTrue(bringIntoSight(app, ack), "the summary box's Acknowledge is not in sight")
        let tapped = Date()
        ack.tap()
        let ghosts = inside(card, "org.thread.leaving")
        XCTAssertTrue(poll(1.5) { ghosts.count == 1 }, "not one grey box: \(ghosts.count)")
        XCTAssertEqual(ghosts.firstMatch.label, "Acknowledged")
        shot(app, "3-one-grey")
        Thread.sleep(forTimeInterval: max(0, 2.0 - Date().timeIntervalSince(tapped)))
        XCTAssertEqual(ghosts.count, 1, "the grey box left before about three seconds")
        XCTAssertTrue(poll(2.5) { ghosts.count == 0 }, "the grey box stood much longer than about three seconds")
        print("[evidence] the grey box left \(Int(Date().timeIntervalSince(tapped) * 1000)) ms after the tap")
        XCTAssertEqual(inside(card, "org.thread.box.ack").count, 1, "the other answer's box left too, or did not stay")
        XCTAssertTrue(poll(5) { row.exists && !row.label.contains("unread") }, "the dot stayed after the summary was read: \(row.label)")
        XCTAssertFalse(inside(card, "org.thread.box.unread").firstMatch.exists, "an entry still says unread")
        let write = try XCTUnwrap(state.writes.first { $0["thread"] as? String == Self.noteID }, "the Acknowledge sent no write")
        let items = try XCTUnwrap(write["ack_answers"] as? [[String: String]])
        XCTAssertEqual(items.map { $0["id"] }, [Self.noteQuestions[1]], "the write names the summary's answer only")
        shot(app, "4-read")
    }
}
