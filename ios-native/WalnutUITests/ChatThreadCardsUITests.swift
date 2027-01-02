import XCTest

/// "On, as cards" (experiment `threads_chat_cards`): the `+` menu's Threads row draws the part of a
/// reply that answers a thread as that thread's card, in its place in the chat. The card's box is there
/// at once with Acknowledge to its right, a send names the answer it stands under, a card acknowledged
/// greys where it stands with its Undo and is one line at the next visit, which opens on a tap. A decision
/// has its options on its card. The new look of these cards (`threads_light_card`) has its own walks, ChatThreadLightCardsUITests.swift.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ChatThreadCardsUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    let state = FixtureState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    static let hoseID = "th-7c5000a1"
    static let bulbsID = "th-7c5000a2"
    static let hoseWords = "Twenty-five metres reaches the far bed."
    static let bulbWords = "Plant them fifteen centimetres deep."
    private static let ownWords = "I looked at both."
    static let lastWords = "The rest of the plan stands."

    fileprivate static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }
    static let asked = iso(30), answered = iso(28)

    /// What the page wrote, and so what the fixture now says of its two threads.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        /// The hose's answer asks him to choose. Set before the start.
        var asks = false
        /// The new look of the cards is on. Set before the start.
        var light = false
        /// The record of each Acknowledge, by its message, and the Undos he pressed.
        private var records: [String: String] = [:]
        private var undone: [String] = []
        var filed: [String: String] { lock.lock(); defer { lock.unlock() }; return records }
        var undos: [String] { lock.lock(); defer { lock.unlock() }; return undone }
        func undo(_ json: [String: Any]) {
            let boxes = json["boxes"] as? [String] ?? []
            with { kept in boxes.forEach { kept.read[$0] = nil } }
            lock.lock(); defer { lock.unlock() }
            boxes.forEach { records[$0] = nil }
            undone.append(json["at"] as? String ?? "")
        }
        private var kept: (on: Bool, sends: [[String: Any]], read: [String: String], patches: [String]) = (false, [], [:], [])
        private func with<T>(_ body: (inout (on: Bool, sends: [[String: Any]], read: [String: String], patches: [String])) -> T) -> T {
            lock.lock(); defer { lock.unlock() }
            return body(&kept)
        }
        var on: Bool { with { $0.on } }
        var sends: [[String: Any]] { with { $0.sends } }
        /// The answers read, by their message: the time each was read at.
        var read: [String: String] { with { $0.read } }
        /// The task's own writes, as "on only".
        var patches: [String] { with { $0.patches } }
        func pick(_ json: [String: Any]) {
            let on = json["threads_on"] as? Bool == true, only = json["threads_only"] as? Bool == true
            with { $0.on = on; $0.patches.append("\(on) \(only)") }
        }
        func send(_ json: [String: Any]) {
            with {
                $0.sends.append(json)
                if let re = json["threadRe"] as? String, let at = json["threadReAt"] as? String { $0.read[re] = at }
            }
        }
        func acknowledge(_ json: [String: Any]) {
            for seen in json["ack_answers"] as? [[String: Any]] ?? [] {
                if let id = seen["id"] as? String, let at = seen["at"] as? String {
                    with { $0.read[id] = at }
                    lock.lock(); records[id] = ChatThreadCardsUITests.iso(0); lock.unlock()
                }
            }
        }
    }

    // MARK: - The fixture

    /// The saved reply as the server serves it: its words without the card lines, and where each thread's
    /// part is in them, in UTF-16 units.
    private static func reply() -> [String: Any] {
        let text = [ownWords, hoseWords, bulbWords, lastWords].joined(separator: "\n\n")
        var row = ChatPlaceFixtureServer.historyRow(role: "assistant", text: text, at: answered)
        row["cards"] = [(hoseID, hoseWords), (bulbsID, bulbWords)].map { thread, words -> [String: Any] in
            let part = (text as NSString).range(of: words)
            return ["thread": thread, "from": part.location, "to": part.location + part.length]
        }
        return row
    }

    private static func thread(_ id: String, _ title: String, message: String, ask: String, answer: String, state: FixtureState) -> [String: Any] {
        var first: [String: Any] = ["id": message, "at": asked, "text": ask, "via": "chat", "answer": ["text": answer, "at": answered]]
        if let at = state.read[message] { first["readAt"] = at }
        let more = state.sends.filter { $0["threadId"] as? String == id }.enumerated().map { i, sent -> [String: Any] in
            ["id": "\(message)-f\(i)", "at": iso(0), "text": sent["text"] as? String ?? "", "via": "chat",
             "re": message, "inBox": true, "notLive": true, "readsNothing": true]
        }
        var row: [String: Any] = ["id": id, "title": title, "state": more.isEmpty ? "answered" : "working", "createdAt": asked, "updatedAt": answered,
                                  "shown": true, "counted": more.isEmpty, "messages": [first] + more]
        if state.light { row["requests"] = [["ids": [message], "title": request(id)]] }
        if let at = state.filed[message] { row["ackUndo"] = [["at": at, "boxes": [message]]] }
        if state.asks, id == hoseID, more.isEmpty {
            row.merge(["state": "needs", "one_card": true, "askId": "ask-hose", "ask": answer, "reply": answer, "replyAt": answered,
                       "options": [["id": "o1", "label": "Twenty-five metres", "recommended": true], ["id": "o2", "label": "Thirty metres"]]]) { $1 }
        }
        return row
    }

    /// The title of a thread's one Request, in the new look.
    private static func request(_ id: String) -> String { id == hoseID ? "The longer of the two" : "The first of the two" }

    private static func hose(_ state: FixtureState) -> [String: Any] {
        thread(hoseID, "Garden hose", message: "tm-c50101", ask: "How long a hose for the back beds?", answer: hoseWords, state: state)
    }
    private static func bulbs(_ state: FixtureState) -> [String: Any] {
        thread(bulbsID, "Tulip bulbs", message: "tm-c50202", ask: "How deep do the bulbs go?", answer: bulbWords, state: state)
    }

    private static func taskRow(on: Bool) -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring garden", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = on
        return row
    }

    func startFixture() throws {
        var options = ChatPlaceFixtureServer.Options()
        var said = ChatPlaceFixtureServer.historyRow(role: "user", text: "How long a hose, and how deep do the bulbs go?", at: Self.asked)
        said["reactions"] = [["emoji": "\u{1F44D}", "at": Self.answered]]
        options.history[Self.sessionID] = [said, Self.reply()]
        let server = try ChatPlaceFixtureServer(options: options)
        let state = self.state
        server.extraRoutes = { method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_chat_cards": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_box_input": true, "threads_ack_stays": true,
                    "threads_light_card_phone_2": state.light, "threads_keys_below": state.light,
                ]], "sendCapabilities": ["thread-box-v1"]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow(on: state.on)], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow(on: state.on)])
            case ("PATCH", task):
                state.pick(json)
                return (200, ["task": Self.taskRow(on: state.on)])
            case ("GET", "\(task)/threads"):
                guard state.on else {
                    return (409, ["error": ["code": "threads_off", "message": "Threads are off for this task"]])
                }
                return (200, ["threads": [Self.hose(state), Self.bulbs(state)], "closed_count": 0, "shown_count": 2])
            case ("GET", "\(task)/threads/\(Self.bulbsID)"), ("GET", "\(task)/threads/\(Self.hoseID)"):
                return (200, ["task_id": Self.taskID, "thread": path.hasSuffix(Self.bulbsID) ? Self.bulbs(state) : Self.hose(state)])
            case ("PATCH", "\(task)/threads/\(Self.bulbsID)"), ("PATCH", "\(task)/threads/\(Self.hoseID)"):
                if let undo = json["unack"] as? [String: Any] { state.undo(undo) } else { state.acknowledge(json) }
                return (200, ["task_id": Self.taskID, "thread": path.hasSuffix(Self.bulbsID) ? Self.bulbs(state) : Self.hose(state)])
            case ("PUT", _) where path.hasPrefix("\(task)/threads/"):
                return (200, ["ok": true])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                state.send(json)
                return (202, ["messageId": json["messageId"] as? String ?? "m-1"])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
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

    // MARK: - Helpers

    /// The task's chat, opened the way a push tap opens it. `again`: he comes back to it, the app paired already.
    func openChat(again: Bool = false) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.hoseID)"])
        if !again { app.pairIfAsked(token) }
        XCTAssertTrue(element(app, "session.menu").waitForExistence(timeout: 45), "no chat opened for the task")
        // With Threads on, the push he taps brings them up over the chat: he goes back to the chat.
        if again {
            let done = element(app, "task.threads.done")
            XCTAssertTrue(done.waitForExistence(timeout: 30), "the push did not open the threads")
            waitStill(done)
            done.tap()
            XCTAssertTrue(done.waitForNonExistence(timeout: 10), "the threads stayed over the chat")
        }
        return app
    }

    func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Words of a reply, which the chat draws as text views.
    func words(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.textViews.matching(NSPredicate(format: "value CONTAINS %@", text)).firstMatch
    }

    func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func poll(_ ok: () -> Bool) -> Bool { pollUntil(timeout: 15, ok) }

    /// Scroll until the element is in sight, clear of the page's box and of the keyboard. A card stands
    /// above the chat's end, where the page opens, so the search goes up first.
    func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement, avoiding field: XCUIElement? = nil) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            var top = list.upperBound
            if let keys = keyboardTop(app) { top = min(top, keys - 8) }
            if box.exists { top = min(top, box.frame.minY - boxClearance) }
            return list.lowerBound...max(list.lowerBound + 1, top)
        }
        return scrollIntoSight(app, el, up: true, avoiding: field, band: band) && el.isHittable
    }

    /// The `+` menu's Threads row, then "On, as cards".
    func pickCards(_ app: XCUIApplication) {
        let plus = element(app, "chat.plus")
        XCTAssertTrue(plus.waitForExistence(timeout: 15), "no + key")
        plus.tap()
        let row = element(app, "session.threadsMode")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the + menu has no Threads row")
        XCTAssertTrue(waitForValue(row, "Off"), "the Threads row names the wrong mode")
        row.tap()
        // A menu item by its identifier, else by its name (a system menu may not carry the id).
        var option = app.buttons["session.threadsMode.cards"]
        if !option.waitForExistence(timeout: 4) {
            option = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "On, as cards")).firstMatch
        }
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the Threads row offers no cards")
        shot(app, "2-threads-choices")
        option.tap()
    }

    // MARK: - The walk

    func testARepliesPartsAreTheirThreadsCardsToAnswerAndAcknowledgeInTheChat() throws {
        try startFixture()
        var app = try openChat()
        XCTAssertTrue(words(app, Self.hoseWords).waitForExistence(timeout: 30), "the reply is not in the chat")
        XCTAssertFalse(element(app, "chat.card.title.\(Self.hoseID)").exists, "a card showed before he picked cards")
        // The emoji the agent put on his message hangs under his bubble.
        let reaction = element(app, "message.reactions")
        XCTAssertTrue(reaction.waitForExistence(timeout: 10), "his message shows no reaction")
        XCTAssertEqual(reaction.label, "Reacted with \u{1F44D}")
        shot(app, "1-plain-reply")

        // On, as cards: the mode is saved, and the chat stays in front with each part its thread's card.
        pickCards(app)
        XCTAssertTrue(poll { self.state.patches == ["true false"] }, "the pick saved \(state.patches), not Threads on")
        let hose = element(app, "chat.card.title.\(Self.hoseID)")
        let bulbs = element(app, "chat.card.title.\(Self.bulbsID)")
        XCTAssertTrue(hose.waitForExistence(timeout: 20), "the hose's part is no card")
        XCTAssertTrue(bulbs.isThere(within: 20), "the bulbs' part is no card")
        XCTAssertFalse(element(app, "task.threads.done").exists, "the Threads page came up over the chat he picked cards for")
        XCTAssertEqual(settledLabel(hose, "Needs you, Garden hose"), "Needs you, Garden hose")
        for text in [Self.ownWords, Self.hoseWords, Self.bulbWords, Self.lastWords] {
            XCTAssertTrue(words(app, text).waitForExistence(timeout: 10), "words of the reply went: \(text)")
        }
        // The box is there with nothing pressed, Acknowledge to its right on the same row.
        let stand = element(app, "chat.card.reply.\(Self.hoseID)")
        XCTAssertTrue(bringIntoSight(app, stand), "the hose card's box is not in sight")
        let root = try app.snapshot()
        let box = try XCTUnwrap(root.first(id: "chat.card.reply.\(Self.hoseID)")).frame
        let key = try XCTUnwrap(root.first(id: "chat.card.ack.\(Self.hoseID)"), "the hose card has no Acknowledge").frame
        XCTAssertLessThanOrEqual(box.maxX, key.minX, "Acknowledge is not to the right of the box")
        XCTAssertTrue(box.minY < key.midY && key.midY < box.maxY, "Acknowledge is not on the box's row: \(box) \(key)")
        shot(app, "3-two-cards")

        // He writes in the first card's box and sends: the send names that thread and that answer.
        stand.tap()
        let input = element(app, "chat.card.box.\(Self.hoseID).input")
        XCTAssertTrue(input.waitForExistence(timeout: 10), "the box did not open")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 10), "no keyboard for the card's box")
        input.typeWhole("Is it rated for hot water?")
        XCTAssertTrue(waitForValue(input, "Is it rated for hot water?"), "his words are not in the card's box")
        let send = element(app, "chat.card.box.\(Self.hoseID).send")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "the card's box has no Send")
        XCTAssertTrue(bringIntoSight(app, send, avoiding: input), "Send is not in sight above the keyboard (top \(keyboardTop(app) ?? -1))")
        shot(app, "4-writing-in-a-card")
        send.tap()
        XCTAssertTrue(poll { self.state.sends.count == 1 }, "the card's words were not sent")
        let sent = try XCTUnwrap(state.sends.first)
        XCTAssertEqual(sent["text"] as? String, "Is it rated for hot water?")
        XCTAssertEqual(sent["threadId"] as? String, Self.hoseID)
        XCTAssertEqual(sent["threadRe"] as? String, "tm-c50101")
        XCTAssertEqual(sent["threadReAt"] as? String, Self.answered)
        XCTAssertEqual(sent["threadDrewTo"] as? String, Self.answered, "the send says it read further than its card")
        XCTAssertTrue(input.waitForNonExistence(timeout: 15), "the box stayed open after his words went")
        XCTAssertTrue(waitToMatch(element(app, "chat.card.line.\(Self.hoseID)"), "label CONTAINS 'Sent'"), "the card does not say his words went")
        shot(app, "5-card-answered")

        // He acknowledges the other: it greys where it stands, its words still there.
        let ack = element(app, "chat.card.ack.\(Self.bulbsID)")
        XCTAssertTrue(ack.isThere(within: 10), "the bulbs card has no Acknowledge")
        XCTAssertTrue(bringIntoSight(app, ack), "the bulbs card's Acknowledge is not in sight")
        ack.tap()
        XCTAssertTrue(poll { self.state.read["tm-c50202"] == Self.answered }, "Acknowledge did not read the answer the card draws")
        XCTAssertEqual(settledLabel(bulbs, "Acknowledged, Tulip bulbs"), "Acknowledged, Tulip bulbs")
        XCTAssertTrue(ack.waitForNonExistence(timeout: 10), "a card acknowledged kept its key")
        XCTAssertFalse(element(app, "chat.card.folded.\(Self.bulbsID)").exists, "the card folded under his finger")
        XCTAssertTrue(words(app, Self.bulbWords).waitForExistence(timeout: 5), "the acknowledged card's words went")
        shot(app, "6-card-acknowledged")

        // He leaves and comes back: the choice holds, and that card is one line, which opens on a tap.
        app.terminate()
        app = try openChat(again: true)
        let line = element(app, "chat.card.folded.\(Self.bulbsID)")
        XCTAssertTrue(line.waitForExistence(timeout: 30), "the acknowledged card is not one line at the next visit")
        XCTAssertFalse(words(app, Self.bulbWords).exists, "the folded card still shows its words")
        XCTAssertTrue(bringIntoSight(app, line), "the folded card is not in sight")
        shot(app, "7-back-with-one-folded")
        line.tap()
        XCTAssertTrue(words(app, Self.bulbWords).waitForExistence(timeout: 10), "the folded card did not open")
        XCTAssertTrue(element(app, "chat.card.fold.\(Self.bulbsID)").waitForExistence(timeout: 10), "an opened card has no way to fold again")
        shot(app, "8-folded-card-opened")
    }

    /// A decision is answered on its card in his own words too: the box under its options, for that very question.
    func testADecisionIsAnsweredInHisOwnWordsOnTheCardInTheChat() throws {
        state.asks = true
        try startFixture()
        let app = try openChat()
        XCTAssertTrue(words(app, Self.hoseWords).waitForExistence(timeout: 30), "the reply is not in the chat")
        pickCards(app)
        let hose = element(app, "chat.card.title.\(Self.hoseID)")
        XCTAssertTrue(hose.waitForExistence(timeout: 20), "the hose's part is no card")
        let stand = element(app, "chat.card.reply.\(Self.hoseID)")
        XCTAssertTrue(stand.waitForExistence(timeout: 15), "the decision's card has no box")
        XCTAssertTrue(bringIntoSight(app, stand), "the decision's box is not in sight")
        let root = try app.snapshot()
        let last = try XCTUnwrap(root.first(id: "chat.card.option.\(Self.hoseID).o2"), "the decision has no options").frame
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(root.first(id: "chat.card.reply.\(Self.hoseID)")).frame.minY, last.maxY, "the box is not under the options")
        shot(app, "13-decision-box")
        stand.tap()
        let input = element(app, "chat.card.box.\(Self.hoseID).input")
        XCTAssertTrue(input.waitForExistence(timeout: 10), "the box did not open")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 10), "no keyboard for the decision's box")
        input.typeWhole("Forty, to reach the pond")
        XCTAssertTrue(waitForValue(input, "Forty, to reach the pond"), "his words are not in the decision's box")
        let send = element(app, "chat.card.box.\(Self.hoseID).send")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "the decision's box has no Send")
        XCTAssertTrue(bringIntoSight(app, send, avoiding: input), "Send is not in sight above the keyboard (top \(keyboardTop(app) ?? -1))")
        send.tap()
        XCTAssertTrue(poll { self.state.sends.count == 1 }, "his answer was not sent")
        let sent = try XCTUnwrap(state.sends.first)
        XCTAssertEqual(sent["text"] as? String, "Forty, to reach the pond")
        XCTAssertEqual(sent["threadId"] as? String, Self.hoseID)
        XCTAssertEqual(sent["threadAsk"] as? String, "ask-hose", "his words do not name the question they answer")
        XCTAssertNil(sent["threadPick"], "his own words went as an option")
        XCTAssertEqual(settledLabel(hose, "Replied, Garden hose"), "Replied, Garden hose")
        XCTAssertTrue(input.waitForNonExistence(timeout: 15), "the box stayed open after his answer went")
        shot(app, "14-decision-replied")
    }

    /// A decision is answered on its card by an option, which stands marked; an Acknowledge there has its Undo.
    func testADecisionIsAnsweredAndAnAcknowledgeUndoneOnTheCardInTheChat() throws {
        state.asks = true
        try startFixture()
        let app = try openChat()
        XCTAssertTrue(words(app, Self.hoseWords).waitForExistence(timeout: 30), "the reply is not in the chat")
        pickCards(app)
        let hose = element(app, "chat.card.title.\(Self.hoseID)")
        XCTAssertTrue(hose.waitForExistence(timeout: 20), "the hose's part is no card")
        let option = element(app, "chat.card.option.\(Self.hoseID).o2")
        XCTAssertTrue(option.waitForExistence(timeout: 15), "the decision's options are not on its card")
        XCTAssertTrue(bringIntoSight(app, option), "the option is not in sight")
        shot(app, "9-decision-options")
        option.tap()
        XCTAssertTrue(poll { self.state.sends.count == 1 }, "the option was not sent")
        let sent = try XCTUnwrap(state.sends.first)
        XCTAssertEqual(sent["text"] as? String, "Thirty metres")
        XCTAssertEqual(sent["threadId"] as? String, Self.hoseID)
        XCTAssertEqual(sent["threadAsk"] as? String, "ask-hose")
        XCTAssertEqual(sent["threadPick"] as? String, "Thirty metres")
        XCTAssertEqual(settledLabel(hose, "Chose Thirty metres, Garden hose"), "Chose Thirty metres, Garden hose")
        shot(app, "10-decision-chosen")

        let ack = element(app, "chat.card.ack.\(Self.bulbsID)"), undo = element(app, "chat.card.undo.\(Self.bulbsID)")
        XCTAssertTrue(ack.isThere(within: 10), "the bulbs card has no Acknowledge")
        XCTAssertTrue(bringIntoSight(app, ack), "the bulbs card's Acknowledge is not in sight")
        ack.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "the acknowledged card has no Undo")
        shot(app, "11-acknowledged-with-undo")
        undo.tap()
        XCTAssertTrue(poll { self.state.undos.count == 1 }, "the Undo was not sent")
        XCTAssertTrue(ack.waitForExistence(timeout: 15), "the card did not come back to him")
        XCTAssertTrue(undo.waitForNonExistence(timeout: 10), "the Undo stayed for a press that is taken back")
        shot(app, "12-undone")
    }
}
