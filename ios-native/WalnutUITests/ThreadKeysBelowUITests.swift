import XCTest

/// A thread card with the keys of each conversation at its bottom (experiment threads_keys_below):
/// each conversation says its own status and carries Reply and Acknowledge in its last row, whatever
/// its status; the card has one field and "Acknowledge n replies".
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
    private static let shed = "th-7e0000f3"
    private static let garden = "th-7e0000f4"
    private static let gate = "th-7e0000f5"
    private static let options: [[String: Any]] = [["id": "o1", "label": "Sage green", "recommended": true], ["id": "o2", "label": "Slate grey"]]

    fileprivate static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static let times: [String: String] = ["q1": iso(40), "a1": iso(39), "q2": iso(30), "a2": iso(29), "q3": iso(20)]

    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var sends: [[String: Any]] = []
        private var acked: [String] = []
        private var description: String?
        private var came = 0
        /// What has come to the hose while he types in it: 1, two long answers; 2, a decision too.
        var comes: Int {
            get { lock.lock(); defer { lock.unlock() }; return came }
            set { lock.lock(); defer { lock.unlock() }; came = newValue }
        }
        /// Each Acknowledge as the server records it, for its Undo.
        private var records: [[String: Any]] = []
        func send(_ json: [String: Any]) { lock.lock(); defer { lock.unlock() }; sends.append(json) }
        func write(_ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            if let words = json["description"] as? String { description = words }
            if let at = (json["unack"] as? [String: Any])?["at"] as? String, let i = records.firstIndex(where: { $0["at"] as? String == at }) {
                let boxes = records.remove(at: i)["boxes"] as? [String] ?? []
                acked.removeAll(where: boxes.contains)
            }
            let seen = ((json["ack_answers"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
            guard !seen.isEmpty else { return }
            acked += seen
            records.append(["at": ThreadKeysBelowUITests.iso(0), "boxes": seen])
        }
        var allSends: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return sends }
        func filed(_ id: String) -> [[String: Any]] {
            lock.lock(); defer { lock.unlock() }
            return records.filter { ($0["boxes"] as? [String] ?? []).contains(id) }
        }
        var described: String? { lock.lock(); defer { lock.unlock() }; return description }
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
        if state.comes > 0 {
            hose[2]["answer"] = ["text": Self.paragraphs(6, "Up to sixty degrees"), "at": Self.iso(0)]
            hose.append(["id": "tm-f10404", "at": Self.iso(0), "text": "And a spare washer?", "via": "chat", "readsNothing": true,
                         "answer": ["text": Self.paragraphs(6, "Two in the drawer"), "at": Self.iso(0)]])
        }
        for i in hose.indices where state.allAcked.contains(hose[i]["id"] as? String ?? "") { hose[i]["readAt"] = Self.iso(0) }
        // What he sent under one of its conversations stands last, naming that one (`re`), as the server keeps it.
        for (i, s) in state.allSends.enumerated() where s["threadId"] as? String == Self.hose {
            guard let re = s["threadRe"] as? String else { continue }
            hose.append(["id": "tm-f109\(10 + i)", "at": Self.iso(0), "text": s["text"] as? String ?? "", "via": "follow-up", "readsNothing": true, "re": re, "inBox": true])
        }
        let ask = "Which colour for the fence?"
        let fence = [
            Self.message("tm-f20101", "q1", "Paint the fence?", answer: ("a1", ask)),
            Self.message("tm-f20202", "q2", "When does the paint shop open?", answer: ("a2", "The paint shop opens at nine on Saturday.")),
        ]
        var shed = [Self.message("tm-f30101", "q1", "Is the felt for the roof in?", answer: ("a1", "Ordered; the shop has it on Friday."))]
        shed[0]["readAt"] = Self.times["a2"]!
        var hoseRow: [String: Any] = [
            "id": Self.hose, "title": "Garden hose", "state": "answered", "messages": hose, "status5": ["thread": "read"],
            "description": state.described ?? "",
            "createdAt": Self.times["q1"]!, "updatedAt": Self.times["q3"]!, "shown": true, "counted": true]
        if state.comes > 1 {
            hoseRow.merge(["state": "needs", "one_card": true, "options": Self.options, "reply": "Which colour for the hose?",
                           "replyAt": Self.iso(0), "status5": ["thread": "decide"]]) { $1 }
        }
        return [
            ["id": Self.fence, "title": "Fence", "state": "needs", "one_card": true, "options": Self.options, "reply": ask,
             "replyAt": Self.times["a1"]!, "messages": fence, "status5": ["thread": "decide"],
             "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a2"]!, "shown": true, "counted": true],
            hoseRow,
            // Everything on it read, and it waits on the shop.
            ["id": Self.shed, "title": "Shed roof", "state": "pending", "messages": shed, "status5": ["thread": "wait"],
             "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a1"]!, "shown": false, "counted": false],
        ] + (long ? [gardenThread()] : []) + (past ? [Self.gateThread()] : [])
    }

    private static func paragraphs(_ n: Int, _ words: String) -> String {
        (1...n).map { "\($0). \(words), as the shop wrote it down for the whole of the summer." }.joined(separator: "\n\n")
    }

    /// Six conversations he has read, behind Earlier, under a new answer that runs past the screen.
    private static func gateThread() -> [String: Any] {
        var all: [[String: Any]] = []
        for i in 1...6 {
            let answer: [String: Any] = ["text": paragraphs(8, "Gate answer \(i)"), "at": iso(59.5 - Double(i))]
            all.append(["id": "tm-f5010\(i)", "at": iso(60 - Double(i)), "text": "Gate question \(i)?", "via": "chat", "readsNothing": true,
                        "readAt": iso(30), "answer": answer])
        }
        all.append(["id": "tm-f50107", "at": iso(6), "text": "Does the gate shut?", "via": "chat", "readsNothing": true,
                    "answer": ["text": paragraphs(20, "It shuts"), "at": iso(5)]])
        return ["id": gate, "title": "Gate", "state": "answered", "messages": all, "status5": ["thread": "read"],
                "createdAt": iso(60), "updatedAt": iso(5), "shown": true, "counted": true]
    }

    /// One answer that runs past the screen; once he acknowledged it the server judges the thread done.
    private func gardenThread() -> [String: Any] {
        var beds = Self.message("tm-f40101", "q1", "Which beds first?",
                                answer: ("a1", (1...40).map { "Bed \($0): dig it over, feed it and leave it a week before planting anything in it." }.joined(separator: "\n\n")))
        let read = state.allAcked.contains("tm-f40101")
        if read { beds["readAt"] = Self.iso(0) }
        return ["id": Self.garden, "title": "Garden plan", "state": read ? "pending" : "answered", "messages": [beds],
                "status5": ["thread": read ? "done" : "read"], "ackUndo": state.filed("tm-f40101"),
                "createdAt": Self.times["q1"]!, "updatedAt": Self.times["a1"]!, "shown": !read, "counted": !read]
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring planting", phase: "IN_PROGRESS")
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
                    "threads_card_boxes": true, "threads_ack_stays": true,
                    "threads_box_input": true, "threads_keys_below": true, "threads_feed_stable": true,
                    "threads_conversation_status": true, "threads_ack_clear": true,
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
                if path.hasSuffix(Self.garden), let self { return (200, ["task_id": Self.taskID, "thread": self.gardenThread()]) }
                return (200, ["ok": true])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private var long = false
    private var past = false

    private func launch(at thread: String, _ more: [String] = []) throws -> XCUIApplication {
        try startFixture()
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(thread)"] + more)
        app.pairIfAsked(token)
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
        return scrollIntoSight(app, el, avoiding: field, band: band) && el.isHittable
    }

    private func reply(_ app: XCUIApplication, _ thread: String, to question: String) -> XCUIElement {
        element(app, "org.thread.\(thread)").buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "org.thread.box.reply", question)).firstMatch
    }

    /// Types `words` in the field `id` and sends them; the send as the server got it.
    private func send(_ app: XCUIApplication, _ words: String, in id: String, holds: String? = nil, shot name: String) throws -> [String: Any] {
        let input = element(app, "\(id).input"), before = state.allSends.count
        XCTAssertTrue(input.waitForExistence(timeout: 8), "no field \(id)")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "Reply gave the field no keyboard")
        XCTAssertTrue(poll { (input.value(forKey: "hasKeyboardFocus") as? Bool) == true }, "the keyboard is not the field's")
        if !words.isEmpty { input.typeText(words) }
        XCTAssertTrue(waitForValue(input, holds ?? words), "his words are not in the field")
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

    /// Each conversation says its own status, and one key acknowledges the two he read. Then, on the same card, he adds a
    /// Description, and answers the newest message in the card's field.
    func testEachConversationSaysItsStatusOneKeyAcknowledgesWhatHeReadAndTheCardTakesHisWords() throws {
        let app = try launch(at: Self.hose)
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.box.status") == ["Needs you", "Needs you"] },
                      "the conversations say \(labels(app, Self.hose, "org.thread.box.status"))")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.status"), ["Needs you"], "the card's own status")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.waits"), ["No reply yet"], "his question nobody answered says nothing of it")
        // The one at work is whole too: he looks for its answer there.
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.line"), [])
        // The last one's words go in the card's own field, right under it.
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.reply").count, 2)
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.ack").count, 2)
        shot(app, "1-three-conversations")

        // One key for the two answers.
        let all = element(app, "org.thread.ackAll")
        XCTAssertTrue(all.isThere(within: 8), "no key for the replies he has read")
        XCTAssertTrue(bringIntoSight(app, all), "the key is not in sight")
        XCTAssertTrue(poll { all.label == "Acknowledge 2 replies" }, "the key says \(all.label)")
        let field = element(app, "org.thread.followUp.\(Self.hose).input")
        XCTAssertTrue(field.exists, "the card's one field")
        XCTAssertLessThan(field.frame.minY, all.frame.minY, "the key is under the field")
        shot(app, "2-card-keys")
        let card = element(app, "org.thread.\(Self.hose)")
        let height = card.frame.height
        all.tap()
        XCTAssertTrue(poll { Set(self.state.allAcked) == ["tm-f10101", "tm-f10202"] }, "it read \(state.allAcked)")
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.acked") == ["Acknowledged", "Acknowledged"] },
                      "the two are not greyed in place: \(labels(app, Self.hose, "org.thread.acked"))")
        XCTAssertEqual(card.frame.height, height, accuracy: 2, "his press pulled up what is under the card")
        shot(app, "3-both-acknowledged")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.ackAll.off"), [], "All acknowledged, with a question of his unanswered")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.waits"), ["No reply yet"])
        XCTAssertEqual(labels(app, Self.hose, "org.thread.box.line"), [], "his press folded one")
        XCTAssertEqual(labels(app, Self.hose, "org.thread.boxes.earlier"), [], "his press put one away")

        heAddsADescription(app)
        try theCardsFieldAnswersTheNewest(app)
    }

    /// A card with no Description offers one; his words are saved under its name, folded, and open whole.
    private func heAddsADescription(_ app: XCUIApplication) {
        let card = element(app, "org.thread.\(Self.hose)")
        let add = card.buttons["org.thread.description.add"].firstMatch
        XCTAssertTrue(bringIntoSight(app, add), "no Add description")
        add.tap()
        let field = card.descendants(matching: .any)["org.thread.description.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 8), "no field for it")
        XCTAssertTrue(poll { keyboardTop(app) != nil }, "the field did not take the keyboard")
        field.typeWhole("A hose that reaches the back beds")
        shot(app, "4-writing-a-description")
        card.buttons["org.thread.description.send"].firstMatch.tap()
        let row = card.buttons["org.thread.description"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 8), "his words made no Description row")
        XCTAssertTrue(poll { self.state.described == "A hose that reaches the back beds" }, "not saved: \(state.described ?? "none")")
        XCTAssertTrue(bringIntoSight(app, row), "the row is out of sight")
        let words = card.descendants(matching: .any)["org.thread.description.text"].firstMatch
        XCTAssertTrue(words.isThere(within: 8), "what he just wrote folded out of his sight")
        shot(app, "5-the-description-open")
        row.tap()
        XCTAssertTrue(poll { !words.exists }, "his own fold did not fold it")
    }

    /// The newest one's reply uses the card's field, and a line says where the words go.
    private func theCardsFieldAnswersTheNewest(_ app: XCUIApplication) throws {
        XCTAssertFalse(reply(app, Self.hose, to: "Is it rated").exists, "a Reply stands right over the field that takes it")
        let id = "org.thread.followUp.\(Self.hose)", field = element(app, "\(id).input")
        XCTAssertTrue(bringIntoSight(app, field), "the card's field is not in sight")
        field.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the field got no keyboard")
        field.typeText("Up to ")
        let line = element(app, "org.thread.fieldLine")
        XCTAssertTrue(line.waitForExistence(timeout: 8), "nothing says where the words go")
        XCTAssertEqual(line.label, "Reply to the newest message")
        field.typeText("sixty degrees?")
        XCTAssertTrue(waitForValue(field, "Up to sixty degrees?"))
        shot(app, "6-the-cards-field")
        element(app, "\(id).send").tap()
        XCTAssertTrue(poll { self.state.allSends.count == 1 }, "the words were not sent once")
        let sent = try XCTUnwrap(state.allSends.first)
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f10303")
        XCTAssertTrue(poll { !line.exists }, "the line stays under an empty field")
    }

    func testAReplyNamesTheConversationItIsUnderAndAGreyedOneStillTakesIt() throws {
        let app = try launch(at: Self.hose)
        // The first conversation is not the one the card's field serves: its Reply opens a field under it.
        let first = reply(app, Self.hose, to: "How long a hose")
        XCTAssertTrue(bringIntoSight(app, first), "the first conversation's Reply is not in sight")
        let ack = element(app, "org.thread.\(Self.hose)").buttons.matching(identifier: "org.thread.box.ack").firstMatch
        let at = first.frame.minX
        ack.tap()
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.acked") == ["Acknowledged"] }, "the first did not grey in place")
        XCTAssertTrue(bringIntoSight(app, first), "a greyed conversation has no Reply")
        XCTAssertEqual(first.frame.minX, at, accuracy: 2, "Reply slid to where he pressed")
        shot(app, "1-greyed-with-reply")
        first.tap()
        let sent = try send(app, "And for the front bed?", in: "org.thread.boxReply.\(Self.hose).tm-f10101", shot: "2-reply-under-a-greyed-one")
        XCTAssertEqual(sent["threadId"] as? String, Self.hose)
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f10101")
        XCTAssertNil(sent["threadReAt"], "greyed already: nothing left there to read")
        XCTAssertTrue(poll { !self.element(app, "org.thread.boxReply.\(Self.hose).tm-f10101.input").exists }, "the field stays open after the send")
        // It stands after two other conversations: it says which one it replies to.
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.box.replyTo") == ["Reply to: How long a hose for the\u{2026}"] },
                      "his reply names \(labels(app, Self.hose, "org.thread.box.replyTo"))")
        // Not in the box of the question before it, which waits for an answer of its own.
        XCTAssertTrue(poll { self.labels(app, Self.hose, "org.thread.box.waits") == ["No reply yet", "No reply yet"] },
                      "it shares a box with another question: \(labels(app, Self.hose, "org.thread.box.waits"))")
        shot(app, "3-sent")
    }

    /// Each question of his has its input box standing at its bottom, Acknowledge at its right: a touch puts the
    /// caret there and nothing on the card moves, and a box left empty is as it was.
    func testAnInputBoxStandsUnderEachQuestionAndATouchMovesNothing() throws {
        let spoken = "Is ten metres enough?"
        let app = try launch(at: Self.hose, ["-walnut.debug.dictationText", spoken])
        let box = reply(app, Self.hose, to: "How long a hose"), card = element(app, "org.thread.\(Self.hose)")
        XCTAssertTrue(bringIntoSight(app, box), "no input box under the first question")
        let ack = card.buttons.matching(identifier: "org.thread.box.ack").firstMatch
        XCTAssertEqual(ack.frame.midY, box.frame.midY, accuracy: 4, "Acknowledge is not beside the box")
        XCTAssertGreaterThan(box.frame.width, ack.frame.width, "the box is no wider than a key")
        shot(app, "1-boxes-at-rest")
        let tall = card.frame.height, was = box.frame.minY - card.frame.minY
        box.tap()
        let input = element(app, "org.thread.boxReply.\(Self.hose).tm-f10101.input")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "a touch gave no keyboard")
        XCTAssertTrue(input.exists)
        XCTAssertEqual(input.frame.minY - card.frame.minY, was, accuracy: 2, "the field is not where the box stood")
        XCTAssertEqual(card.frame.height, tall, accuracy: 2, "the card changed its height under his touch")
        XCTAssertTrue(ack.exists, "Acknowledge went away")
        shot(app, "2-touched")
        // Another field takes the keyboard: this one, with nothing in it, is as it stood.
        let other = element(app, "org.thread.followUp.\(Self.hose).input")
        XCTAssertTrue(bringIntoSight(app, other), "the card's field is not in sight")
        other.tap()
        XCTAssertTrue(poll { !input.exists && box.exists }, "the empty field stayed open")
        XCTAssertEqual(card.frame.height, tall, accuracy: 2, "the card did not come back to its height")
        XCTAssertTrue(bringIntoSight(app, box))
        // Its mic shows with nothing pressed, and one press records: no keyboard until the words are in.
        let mic = card.buttons.matching(identifier: "org.thread.box.reply.mic").firstMatch
        XCTAssertTrue(mic.isHittable, "the box at rest has no mic")
        mic.tap()
        let stop = element(app, "voice.thread-box-follow-up.voiceStop")
        XCTAssertTrue(stop.waitForExistence(timeout: 8), "one press on the mic did not record")
        XCTAssertFalse(app.keyboards.element.exists, "the mic brought the keyboard")
        shot(app, "3-recording")
        stop.tap()
        XCTAssertTrue(waitForValue(input, spoken), "the spoken words are not in the field")
        let sent = try send(app, "", in: "org.thread.boxReply.\(Self.hose).tm-f10101", holds: spoken, shot: "4-spoken")
        XCTAssertEqual(sent["threadRe"] as? String, "tm-f10101")
    }

    /// A field near the top of the list must grow downward: a second line must not push the first up under the bar.
    func testAFieldNearTheTopGrowsDownward() throws {
        long = true
        let app = try launch(at: Self.hose)
        let first = reply(app, Self.hose, to: "How long a hose")
        XCTAssertTrue(bringIntoSight(app, first), "the first conversation's Reply is not in sight")
        let bar = app.navigationBars.firstMatch.frame.maxY
        let from = first.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -0.3))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: bar + 12 - first.frame.minY)), withVelocity: .slow, thenHoldForDuration: 0.4)
        XCTAssertLessThan(first.frame.minY, bar + 60, "its Reply did not come to the top")
        first.tap()
        let input = element(app, "org.thread.boxReply.\(Self.hose).tm-f10101.input")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the field got no keyboard")
        input.typeText("And for")
        let was = input.frame
        XCTAssertGreaterThan(was.minY, bar - 1, "it opened under the bar")
        input.typeText(" the front bed, which gets the sun all afternoon and dries out first?")
        XCTAssertTrue(poll { input.frame.height > was.height + 15 }, "it did not grow")
        XCTAssertEqual(input.frame.minY, was.minY, accuracy: 2, "its first line slid away as it grew")
        shot(app, "1-grown-near-the-top")
    }

    /// The field stays in place during typing, whatever comes to the very card he types in (seen 2026-12-23:
    /// it disappeared mid-typing).
    func testTheCardsFieldStaysAsHeTypesWhateverComesToTheCard() throws {
        let app = try launch(at: Self.hose)
        let input = element(app, "org.thread.followUp.\(Self.hose).input")
        XCTAssertTrue(bringIntoSight(app, input), "the card's field is not in sight")
        input.tap()
        try staysWhateverComes(app, input)

        // The question stands at the card's top, over what he sees: the dot takes him there, his words kept.
        let dot = element(app, "org.threads.feedTopDot")
        XCTAssertTrue(dot.isThere(within: 5), "nothing says a question came")
        XCTAssertEqual(dot.label, "Go to new question")
        dot.tap()
        let option = element(app, "org.thread.option.o1")
        XCTAssertTrue(poll { option.isHittable }, "the dot did not take him to the question")
        XCTAssertTrue(poll { !dot.exists }, "the dot stayed")
        shot(app, "5-at-the-question")
        // He types on: his field comes back over the keyboard.
        app.typeText(" now")
        XCTAssertTrue(poll { input.exists && input.frame.maxY <= (keyboardTop(app) ?? 0) && input.frame.minY > app.navigationBars.element(boundBy: 0).frame.maxY },
                      "he types out of sight at \(input.frame), the keyboard from y \(keyboardTop(app).map { "\($0)" } ?? "none")")
        XCTAssertTrue(waitForValue(input, "Fit it tonight now"))
        shot(app, "6-back-at-his-words")
    }

    func testAReplysFieldStaysAsHeTypesWhateverComesToTheCard() throws {
        let app = try launch(at: Self.hose)
        let first = reply(app, Self.hose, to: "How long a hose")
        XCTAssertTrue(bringIntoSight(app, first), "the first conversation's Reply is not in sight")
        first.tap()
        try staysWhateverComes(app, element(app, "org.thread.boxReply.\(Self.hose).tm-f10101.input"))
    }

    private func staysWhateverComes(_ app: XCUIApplication, _ input: XCUIElement) throws {
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the field got no keyboard")
        input.typeText("Fit it ")
        let was = try XCTUnwrap(rest(input), "the field never came to rest")
        shot(app, "1-typing")
        let stood = labels(app, Self.hose, "org.thread.box.reply").count
        for (comes, name) in [(1, "2-answers-came"), (2, "3-a-decision-came")] {
            state.comes = comes
            XCTAssertTrue(tellUntil { comes == 1 ? self.labels(app, Self.hose, "org.thread.box.reply").count > stood : self.labels(app, Self.hose, "org.thread.option.o1").count == 1 },
                          "\(name): not drawn")
            let now = try XCTUnwrap(rest(input), "\(name): his field is gone")
            shot(app, name)
            XCTAssertTrue(app.keyboards.element.exists, "\(name): the keyboard went away")
            XCTAssertEqual(now, was, accuracy: 2, "\(name): his field moved")
        }
        // The question came in over what he sees, whichever field he types in: said right under the bar, at the
        // right, on a row of its own, so on no word and no key.
        let dot = element(app, "org.threads.feedTopDot"), bar = app.navigationBars.element(boundBy: 0).frame
        XCTAssertTrue(dot.isThere(within: 5), "nothing says a question came")
        XCTAssertEqual(dot.frame.midY, bar.maxY + 18, accuracy: 8, "it lies on the list")
        XCTAssertGreaterThan(dot.frame.midX, app.frame.midX, "it is not at the right")
        // Typed to the app, never to the field: a tap of the test's own would hide a lost cursor.
        app.typeText("tonight")
        XCTAssertTrue(waitForValue(input, "Fit it tonight"), "his words read \(input.value ?? "nothing")")
        shot(app, "4-still-typing")
    }

    /// Where the element's top is once it has stood still; nil when it is not there.
    private func rest(_ el: XCUIElement) -> CGFloat? {
        var last: CGFloat?
        let still = poll {
            guard el.exists else { return false }
            let y = el.frame.minY
            defer { last = y }
            return last.map { abs($0 - y) < 0.5 } ?? false
        }
        return still ? last : nil
    }

    /// The server says the node's threads changed, again every few seconds until `done`.
    private func tellUntil(_ done: () -> Bool) -> Bool {
        var told = Date.distantPast
        return pollUntil(timeout: 30) {
            if Date().timeIntervalSince(told) > 3 {
                _ = fixture?.publishEvent("threads-changed", data: ["task_id": Self.taskID])
                told = Date()
            }
            return done()
        }
    }

    /// What he is done with is one line in its place, and opens under his finger: the page went along with it
    /// to the end of what it held (2026-12-23).
    func testWhatHeOpensOpensUnderHisFinger() throws {
        past = true
        let app = try launch(at: Self.gate)
        let card = element(app, "org.thread.\(Self.gate)")
        let done = card.buttons["org.thread.boxes.earlier"].firstMatch
        XCTAssertTrue(bringIntoSight(app, done), "the line of what he is done with is not in sight")
        XCTAssertTrue(waitForLabelMatching(done) { $0.hasPrefix("Acknowledged") }, "it says \(done.label)")
        let was = try XCTUnwrap(rest(done), "the line never came to rest"), tall = card.frame.height
        shot(app, "1-before")
        done.tap()
        XCTAssertTrue(poll { card.frame.height > tall + 40 }, "nothing opened")
        XCTAssertEqual(try XCTUnwrap(rest(done)), was, accuracy: 2, "the row he pressed moved")
        shot(app, "2-opened")
        done.tap()
        XCTAssertTrue(poll { abs(card.frame.height - tall) < 2 }, "it did not fold")
        XCTAssertEqual(try XCTUnwrap(rest(done)), was, accuracy: 2, "the row he pressed moved as it folded")
        shot(app, "3-folded")
    }

    /// He looks at the chat and comes back to the card where he left it; then he replies to the answer beside its decision.
    func testTheListComesBackToTheCardHeLeftAndAReplyBesideADecisionNeverAnswersIt() throws {
        let app = try launch(at: Self.fence)
        theListComesBackToTheCardHeLeft(app)
        XCTAssertTrue(poll { self.labels(app, Self.fence, "org.thread.box.status") == ["Needs you", "Needs you"] },
                      "the conversations say \(labels(app, Self.fence, "org.thread.box.status"))")
        XCTAssertEqual(labels(app, Self.fence, "org.thread.status"), ["Needs you"])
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

    /// He looks at the chat and comes back: the list is where he left it.
    private func theListComesBackToTheCardHeLeft(_ app: XCUIApplication) {
        let card = element(app, "org.thread.\(Self.fence)")
        // The push that opened the page takes the list to the card first.
        let opened = rest(card) ?? card.frame.minY
        app.swipeUp(velocity: .slow)
        XCTAssertTrue(poll { card.frame.minY < opened - 40 }, "the list did not scroll")
        shot(app, "0-where-he-was")
        element(app, "session.menu").tap()
        let chat = app.buttons["session.onlyChat"]
        XCTAssertTrue(chat.waitForExistence(timeout: 10), "the menu has no Show Chat")
        chat.tap()
        let back = element(app, "threadsOnly.chatBack")
        XCTAssertTrue(back.waitForExistence(timeout: 10), "Show Chat showed no chat")
        back.tap()
        let top = listBand(app).lowerBound
        XCTAssertTrue(poll { card.exists && card.frame.minY < top + 80 && card.frame.maxY > top }, "the list came back at \(card.exists ? card.frame.minY : -1), not at the card he left")
        shot(app, "0-back-at-the-same-card")
    }

    /// He types a condition, then presses an option: both go as one answer, and the field empties.
    func testAnOptionTakesTheWordsHeTypedWithIt() throws {
        let app = try launch(at: Self.fence)
        let id = "org.thread.followUp.\(Self.fence)", input = element(app, "\(id).input")
        XCTAssertTrue(input.isThere(within: 8), "the decision card has no field")
        XCTAssertTrue(bringIntoSight(app, input), "the card's field is not in sight")
        input.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the field got no keyboard")
        input.typeText("but only the front side")
        XCTAssertTrue(waitForValue(input, "but only the front side"), "his words are not in the field")
        // He is told before he presses, over the keyboard and the chat's box on it, not under them.
        let line = element(app, "org.thread.fieldLine"), chat = element(app, "chat.composer")
        let end = min(keyboardTop(app) ?? .infinity, chat.exists ? chat.frame.minY : .infinity)
        XCTAssertTrue(poll { line.exists && line.frame.maxY <= end }, "the line is at \(line.frame), what he sees ends at \(end)")
        shot(app, "1-words-typed")
        let option = element(app, "org.thread.option.o2")
        XCTAssertTrue(bringIntoSight(app, option, avoiding: input), "the option is not in sight above the keyboard")
        let card = element(app, "org.thread.\(Self.fence)"), tall = card.frame.height
        option.tap()
        XCTAssertTrue(poll { self.state.allSends.count == 1 }, "the answer was not sent once")
        let sent = try XCTUnwrap(state.allSends.last)
        XCTAssertEqual(sent["text"] as? String, "Slate grey\n\nbut only the front side")
        XCTAssertEqual(sent["threadId"] as? String, Self.fence)
        // Greyed with the card, they stand where he typed them: he sees what went with his choice.
        XCTAssertTrue(poll { readOnce(input)?.isEnabled == false }, "the field of an answered card still takes words")
        XCTAssertEqual(readOnce(input)?.value as? String, "but only the front side", "the words he sent are nowhere on the card")
        XCTAssertTrue(element(app, "org.thread.fieldLine").label.hasSuffix("Sent with your choice"), "nothing says they are sent: \(element(app, "org.thread.fieldLine").label)")
        XCTAssertTrue(labels(app, Self.fence, "org.thread.box.status").contains("Chose"), "his choice reads \(labels(app, Self.fence, "org.thread.box.status"))")
        XCTAssertEqual(card.frame.height, tall, accuracy: 2, "his press changed the card's height")
        // The options stay where they were, the one he took marked, and nothing asks him to decide any more.
        XCTAssertTrue(poll { self.labels(app, Self.fence, "org.thread.acked") == ["Chose Slate grey"] },
                      "the card says \(labels(app, Self.fence, "org.thread.acked"))")
        XCTAssertEqual(labels(app, Self.fence, "org.thread.option.left").count, 2, "the other option, or the row for his own answer, left its place")
        // The reply beside it is still his to read, so the card's own status goes on (`OrgKeysBelow.headStatus`: read, no more decide).
        XCTAssertEqual(labels(app, Self.fence, "org.thread.box.status"), ["Chose", "Needs you"], "answered, and it still asks him to decide")
        XCTAssertEqual(labels(app, Self.fence, "org.thread.status"), ["Needs you"])
        app.swipeDown()
        XCTAssertEqual(labels(app, Self.fence, "org.thread.acked"), ["Chose Slate grey"], "the decision he answered folded away")
        shot(app, "2-sent-as-one-answer")
    }

    /// Acknowledged replies fold away (seen 2026-12-25: they stayed in view). A card he opens with everything
    /// read shows one line for it, which opens in place.
    func testACardWithEverythingReadIsOneLineThatOpens() throws {
        let app = try launch(at: Self.shed)
        let done = element(app, "org.thread.\(Self.shed)").buttons["org.thread.boxes.earlier"].firstMatch
        XCTAssertTrue(done.isThere(within: 10), "no line for what he is done with")
        XCTAssertTrue(waitForLabelMatching(done) { $0.hasPrefix("Acknowledged") }, "it says \(done.label)")
        XCTAssertEqual(labels(app, Self.shed, "org.thread.box.text"), [], "words he acknowledged are open")
        shot(app, "1-one-line")
        XCTAssertTrue(bringIntoSight(app, done), "the line is not in sight")
        done.tap()
        XCTAssertTrue(poll { !self.labels(app, Self.shed, "org.thread.box.status").isEmpty }, "it did not open")
        XCTAssertEqual(labels(app, Self.shed, "org.thread.box.reply").count, 1, "its conversation takes a Reply")
        shot(app, "2-opened")
    }

    /// A push tapped with this task's threads already in front, and nothing new to read, did nothing (2026-12-23): it goes to
    /// its thread. Amid the long answer there its card's name, its last row and the card's field are all in sight, and they work.
    func testAPushForAPageAlreadyUpGoesToItsThreadAndTheRowsOfALongCardStayInSight() throws {
        long = true
        let app = try launch(at: Self.fence, ["-walnut.debugPins", "YES"])
        let last = element(app, "org.thread.lastReveal")
        XCTAssertTrue(poll { last.exists && last.label.contains(Self.fence) }, "the first push did not land")
        shot(app, "0-page-up")
        XCUIDevice.shared.system.open(URL(string: "walnut://debug-thread-push?task=\(Self.taskID)&thread=\(Self.garden)&n=\(UUID().uuidString)")!)
        XCTAssertTrue(poll { last.label.contains(Self.garden) }, "the push did nothing")
        shot(app, "0-at-its-thread")
        let card = element(app, "org.thread.\(Self.garden)")
        let title = card.descendants(matching: .any)["org.thread.title"].firstMatch
        let ack = card.buttons["org.thread.box.ack"].firstMatch
        let field = element(app, "org.thread.followUp.\(Self.garden).input")
        let answer = card.descendants(matching: .any)["org.thread.box.text"].firstMatch
        XCTAssertTrue(field.isThere(within: 10))
        // What the list shows: under the bar, over the chat's box.
        let bar = app.navigationBars.firstMatch.frame.maxY
        let end = element(app, "chat.composer").exists ? element(app, "chat.composer").frame.minY : app.frame.maxY
        func further(_ n: Int) {
            app.swipeUp(velocity: .slow)
            shot(app, "\(n)-amid-a-long-answer")
            XCTAssertTrue(poll { title.frame.minY > bar - 4 && title.frame.maxY < bar + 60 }, "the name is at \(title.frame), the bar ends at \(bar)")
            XCTAssertTrue(field.frame.maxY < end && field.frame.minY > end - 180, "the field is at \(field.frame), the list ends at \(end)")
            XCTAssertTrue(ack.frame.maxY < field.frame.minY && ack.frame.minY > field.frame.minY - 90, "Acknowledge is at \(ack.frame), the field at \(field.frame)")
        }
        further(1)
        further(2)
        further(3)
        // Typed there, amid the answer: the list does not run off, and the field stands on the keyboard.
        let words = answer.frame.minY
        field.tap()
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the pinned field took no tap")
        field.typeText("Start with bed two")
        XCTAssertTrue(waitForValue(field, "Start with bed two"))
        shot(app, "4-typing-in-the-pinned-field")
        XCTAssertTrue(poll { field.frame.maxY < (keyboardTop(app) ?? 0) + 1 }, "the field is under the keyboard")
        XCTAssertLessThan(abs(answer.frame.minY - words), app.frame.maxY - (keyboardTop(app) ?? 0) + 60, "the list ran off as he types")
        ack.tap()
        XCTAssertTrue(poll { self.state.allAcked == ["tm-f40101"] }, "the pinned Acknowledge took no tap")
        XCTAssertTrue(waitForValue(field, "Start with bed two"), "the words he has not sent went out of sight")
        shot(app, "5-acknowledged-from-the-pinned-row")
    }

    /// His Acknowledge of the last answer on a card only greys it: whole where it stands, with its Undo. His
    /// own fold makes it one line, and Show opens it again.
    func testTheLastAcknowledgeGreysTheCardWhereItStands() throws {
        long = true
        // The list's timer would run out within the wait below: with Clear all no clock takes the card.
        let app = try launch(at: Self.garden, ["-walnut.debugAckStaySeconds", "2"])
        let card = element(app, "org.thread.\(Self.garden)")
        let ack = card.buttons["org.thread.box.ack"].firstMatch
        XCTAssertTrue(bringIntoSight(app, ack), "Acknowledge is not in sight")
        let was = card.frame
        ack.tap()
        XCTAssertTrue(poll { !self.labels(app, Self.garden, "org.thread.acked").isEmpty }, "it does not say he acknowledged it")
        let line = card.buttons["org.thread.row"].firstMatch
        XCTAssertFalse(line.waitForExistence(timeout: 3), "his press folded the card")
        XCTAssertFalse(labels(app, Self.garden, "org.thread.acked").isEmpty, "the clock took the greyed card")
        XCTAssertEqual(card.frame.minY, was.minY, accuracy: 2, "his press moved the card")
        XCTAssertEqual(card.frame.height, was.height, accuracy: 2, "his press changed the card's height")
        shot(app, "1-greyed-where-it-stands")
        let undo = card.buttons["org.thread.ackUndo"].firstMatch
        XCTAssertTrue(bringIntoSight(app, undo), "no Undo in sight")
        let fold = card.buttons["org.thread.fold"].firstMatch
        XCTAssertTrue(bringIntoSight(app, fold), "no way to fold it himself")
        fold.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 8), "his own fold did not fold it")
        shot(app, "2-folded-by-him")
        undo.tap()
        XCTAssertTrue(poll { ack.exists }, "Undo on its line did not bring the card back")
        XCTAssertTrue(bringIntoSight(app, ack), "Acknowledge is not in sight again")
        ack.tap()
        XCTAssertTrue(poll { !self.labels(app, Self.garden, "org.thread.acked").isEmpty }, "it does not say he acknowledged it again")
        XCTAssertFalse(line.waitForExistence(timeout: 3), "the fold he took back came again with his press")
        XCTAssertTrue(bringIntoSight(app, fold), "no way to fold it himself")
        fold.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 8), "his own fold did not fold it")
        line.tap()
        XCTAssertTrue(poll { !line.exists }, "Show did not open it")
        shot(app, "3-shown-by-him")
    }

}
