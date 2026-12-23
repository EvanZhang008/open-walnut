import XCTest

/// A thread card with the keys of each conversation at its bottom (experiment threads_keys_below,
/// 2026-12-22, the design the user picked): each conversation says its own status and carries Reply and
/// Acknowledge in its last row, whatever its status; the card has one field and "Acknowledge n replies".
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's
/// data), whose thread rows carry the server's `status5` and which records every send and write.
final class ThreadKeysBelowUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let hose = "th-7e0000f1"
    private static let fence = "th-7e0000f2"
    private static let options: [[String: Any]] = [["id": "o1", "label": "Sage green", "recommended": true], ["id": "o2", "label": "Slate grey"]]

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let times: [String: String] = ["q1": iso(40), "a1": iso(39), "q2": iso(30), "a2": iso(29), "q3": iso(20)]

    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var sends: [[String: Any]] = []
        private var acked: [String] = []
        func send(_ json: [String: Any]) { lock.lock(); defer { lock.unlock() }; sends.append(json) }
        func write(_ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            acked += ((json["ack_answers"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
        }
        var allSends: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return sends }
        var allAcked: [String] { lock.lock(); defer { lock.unlock() }; return acked }
    }

    private static func message(_ id: String, _ at: String, _ ask: String, answer: (String, String)? = nil) -> [String: Any] {
        var m: [String: Any] = ["id": id, "at": times[at]!, "text": ask, "via": "chat", "readsNothing": true]
        if let answer { m["answer"] = ["text": answer.1, "at": times[answer.0]!] }
        return m
    }

    /// The hose: two answers and a question at work. The fence: his decision, beside an answer of its own.
    private func threads() -> [[String: Any]] {
        var hose = [
            Self.message("tm-f10101", "q1", "How long a hose for the back beds?", answer: ("a1", "Twenty-five metres reaches the far bed.")),
            Self.message("tm-f10202", "q2", "Which reel holds it?", answer: ("a2", "The wall reel by the shed takes thirty metres.")),
            Self.message("tm-f10303", "q3", "Is it rated for hot water?"),
        ]
        for i in hose.indices where state.allAcked.contains(hose[i]["id"] as? String ?? "") { hose[i]["readAt"] = Self.iso(0) }
        let ask = "Which colour for the fence?"
        let fence = [
            Self.message("tm-f20101", "q1", "Paint the fence?", answer: ("a1", ask)),
            Self.message("tm-f20202", "q2", "When does the paint shop open?", answer: ("a2", "The paint shop opens at nine on Saturday.")),
        ]
        return [
            ["id": Self.fence, "title": "Fence", "state": "needs", "one_card": true, "options": Self.options, "reply": ask,
             "replyAt": Self.times["a1"]!, "messages": fence, "status5": ["thread": "decide"],
             "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a2"]!, "shown": true, "counted": true],
            ["id": Self.hose, "title": "Garden hose", "state": "answered", "messages": hose, "status5": ["thread": "read"],
             "createdAt": Self.times["q1"]!, "updatedAt": Self.times["q3"]!, "shown": true, "counted": true],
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
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_close_motion": true, "threads_ack_stays": true,
                    "threads_box_input": true, "threads_keys_below": true,
                ]], "sendCapabilities": ["thread-box-v1"]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                return (200, ["threads": target.contains("closed=1") ? [] : self?.threads() ?? [], "closed_count": 0, "shown_count": 2])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                state.send(json)
                return (200, ["messageId": json["messageId"] as? String ?? "m-1"])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                state.write(json)
                return (200, ["ok": true])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launch(at thread: String) throws -> XCUIApplication {
        try startFixture()
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(thread)"])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        XCTAssertTrue(element(app, "org.thread.\(thread)").waitForExistence(timeout: 45), "no card \(thread)")
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    /// The labels of every `id` inside the card, top to bottom, from one snapshot.
    private func labels(_ app: XCUIApplication, _ thread: String, _ id: String) -> [String] {
        guard let card = (try? app.snapshot())?.first(id: "org.thread.\(thread)") else { return [] }
        return card.allNodes.filter { $0.identifier == id && !$0.frame.isEmpty }.sorted { $0.frame.minY < $1.frame.minY }.map(\.label)
    }

    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement, avoiding field: XCUIElement? = nil) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            var end = list.upperBound
            if let keys = keyboardTop(app) { end = min(end, keys - 8) }
            if box.exists { end = min(end, box.frame.minY - boxClearance) }
            return list.lowerBound...max(list.lowerBound + 1, end)
        }
        if let field { return scrollList(app, el, band: band, avoiding: field) { distanceIntoBand($0, band()) } && el.isHittable }
        return scrollList(app, el, band: band) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func reply(_ app: XCUIApplication, _ thread: String, to question: String) -> XCUIElement {
        element(app, "org.thread.\(thread)").buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "org.thread.box.reply", question)).firstMatch
    }

    /// Types `words` in the field `id` and sends them; the send as the server got it.
    private func send(_ app: XCUIApplication, _ words: String, in id: String, shot name: String) throws -> [String: Any] {
        let input = element(app, "\(id).input"), before = state.allSends.count
        XCTAssertTrue(input.waitForExistence(timeout: 8), "no field \(id)")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "Reply gave the field no keyboard")
        XCTAssertTrue(poll { (input.value(forKey: "hasKeyboardFocus") as? Bool) == true }, "the keyboard is not the field's")
        input.typeText(words)
        XCTAssertTrue(waitForValue(input, words), "his words are not in the field")
        shot(app, name)
        let key = element(app, "\(id).send")
        XCTAssertTrue(bringIntoSight(app, key, avoiding: input), "Send is not in sight above the keyboard")
        key.tap()
        XCTAssertTrue(poll { self.state.allSends.count == before + 1 }, "the words were not sent once")
        return try XCTUnwrap(state.allSends.last)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func poll(_ ok: () -> Bool) -> Bool { pollUntil(timeout: 15, ok) }

    // MARK: - The tests

    func testEachConversationSaysItsStatusAndOneKeyAcknowledgesWhatHeRead() throws {
        let app = try launch(at: Self.hose)
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.box.status") == ["Need you to read", "Need you to read", "WIP"] },
                      "the conversations say \(labels(app, Self.hose, "org.thread.box.status"))")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.status"), ["Need you to read"], "the card's own status")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.reply").count, 3, "every conversation takes a Reply, the one at work too")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.ack").count, 2)
        shot(app, "1-three-conversations")

        // Both answers read to their end: one key for the two.
        let all = element(app, "org.thread.ackAll")
        XCTAssertTrue(all.waitForExistence(timeout: 8), "no key for the replies he has read")
        XCTAssertTrue(bringIntoSight(app, all), "the key is not in sight")
        XCTAssertTrue(poll { all.label == "Acknowledge 2 replies" }, "the key says \(all.label)")
        let field = element(app, "org.thread.followUp.\(Self.hose).input")
        XCTAssertTrue(field.exists, "the card's one field")
        XCTAssertLessThan(field.frame.minY, all.frame.minY, "the key is under the field")
        shot(app, "2-card-keys")
        all.tap()
        XCTAssertTrue(poll { Set(self.state.allAcked) == ["tm-f10101", "tm-f10202"] }, "it read \(state.allAcked)")
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.acked") == ["Acknowledged", "Acknowledged"] },
                      "the two are not greyed in place: \(labels(app, Self.hose, "org.thread.acked"))")
        shot(app, "3-both-acknowledged")
    }

    func testAReplyNamesTheConversationItIsUnderAndAGreyedOneStillTakesIt() throws {
        let app = try launch(at: Self.hose)
        // The first conversation is not the one the card's field serves: its Reply opens a field under it.
        let first = reply(app, Self.hose, to: "How long a hose")
        XCTAssertTrue(bringIntoSight(app, first), "the first conversation's Reply is not in sight")
        let ack = element(app, "org.thread.\(Self.hose)").buttons.matching(identifier: "org.thread.box.ack").firstMatch
        ack.tap()
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.acked") == ["Acknowledged"] }, "the first did not grey in place")
        XCTAssertTrue(bringIntoSight(app, first), "a greyed conversation has no Reply")
        shot(app, "1-greyed-with-reply")
        first.tap()
        let sent = try send(app, "And for the front bed?", in: "org.thread.boxReply.\(Self.hose).tm-f10101", shot: "2-reply-under-a-greyed-one")
        XCTAssertEqual(sent["threadId"] as? String, Self.hose)
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f10101")
        XCTAssertNil(sent["threadReAt"], "greyed already: nothing left there to read")
        XCTAssertTrue(poll { !self.element(app, "org.thread.boxReply.\(Self.hose).tm-f10101.input").exists }, "the field stays open after the send")
        shot(app, "3-sent")
    }

    func testTheNewestsReplyUsesTheCardsFieldAndALineSaysWhereTheWordsGo() throws {
        let app = try launch(at: Self.hose)
        let newest = reply(app, Self.hose, to: "Is it rated")
        XCTAssertTrue(bringIntoSight(app, newest), "the newest conversation's Reply is not in sight")
        newest.tap()
        let line = element(app, "org.thread.fieldLine")
        XCTAssertTrue(line.waitForExistence(timeout: 8), "nothing says where the words go")
        XCTAssertEqual(line.label, "Reply to the newest message")
        let sent = try send(app, "Up to sixty degrees?", in: "org.thread.followUp.\(Self.hose)", shot: "1-the-cards-field")
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f10303")
        XCTAssertTrue(poll { !line.exists }, "the line stays under an empty field")
    }

    func testAReplyBesideADecisionNeverAnswersIt() throws {
        let app = try launch(at: Self.fence)
        XCTAssertTrue(poll { self.labels(app, Self.fence, "org.thread.box.status") == ["Need you to decide", "Need you to read"] },
                      "the conversations say \(labels(app, Self.fence, "org.thread.box.status"))")
        XCTAssertEqual(labels(app, Self.fence, "org.thread.status"), ["Need you to decide"])
        shot(app, "1-decision-card")
        let shop = reply(app, Self.fence, to: "When does the paint shop")
        XCTAssertTrue(bringIntoSight(app, shop), "the answer beside the decision has no Reply in sight")
        shop.tap()
        let sent = try send(app, "And on Sunday?", in: "org.thread.boxReply.\(Self.fence).tm-f20202", shot: "2-reply-beside-the-decision")
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f20202", "the words name the answer, never the decision")
        XCTAssertEqual(sent["threadReAt"] as? String, Self.times["a2"])
        XCTAssertTrue(element(app, "org.thread.option.o1").exists, "the decision is still his to make")
        shot(app, "3-decision-still-open")
    }
}
