import XCTest

/// What he sees on the phone of a decision he has not made while other words come on its card, and of one he answered
/// that stands in a second place. The threads are the real server's own answers at each moment, word for word
/// (`ThreadDecisionStages`, made by tests/e2e/phone-decision-stages.test.ts; invented garden data): the page is open as
/// one moment follows the other, then the app is ended and opened again. A full-screen picture a moment.
final class ThreadDecisionStaysUITests: XCTestCase {
    private var fixture: ChatPlaceFixtureServer?
    private var app: XCUIApplication!
    private var band: ClosedRange<CGFloat> = 100...700

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = true
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    // MARK: - A decision not made yet, then other words, state done

    /// A question as his card puts it: the card's title, the question (nil: it has none beside its words), its own words, its choices.
    private struct Question { let title: String, ask: String?, words: String, choices: [String] }
    private static let bed = Question(title: "Wood for the raised bed", ask: "Larch or oak for the raised bed?",
                                      words: "Larch costs 90 and lasts about ten years", choices: ["Larch", "Oak"])
    private static let fence = Question(title: "Fence for the orchard", ask: "Wire or wood for the fence?", words: "Wire is 300 and up in a day",
                                        choices: ["Wire", "Wood"])
    private static let pump = Question(title: "Water for the garden", ask: "New pump or repair the old one?", words: "The plan waits on the well",
                                       choices: ["Repair", "New pump"])
    private static let laterAnswer = "The soil came today"

    func testAPlainAnswerLeavesTheQuestion() throws {
        let data = try Served("1a"), card = try data.card("asks")
        try open(data, on: card)
        shot("1a-1-asked")
        asks(Self.bed, card, "asked")
        moves(data, to: "after-the-answer")
        shot("1a-2-after-the-answer")
        asks(Self.bed, card, "after the answer")
        try reopen(data, on: card)
        shot("1a-3-reopened")
        asks(Self.bed, card, "opened again")

        // He picks: the question is settled, and the answer that came after it still waits for him to read it.
        try picks("Oak", on: card, data, to: "after-his-pick")
        shot("1a-4-after-his-pick")
        asksNoMore(card, "after his pick", data)
        chosen("Oak", of: Self.bed, card, "after his pick")
        XCTAssertTrue(says(Self.laterAnswer, on: card), "after his pick: the later answer is gone")
        XCTAssertEqual(acknowledges(on: card).count, 1, "after his pick: the later answer has not its own Acknowledge")
        try reopen(data, on: card)
        shot("1a-5-after-his-pick-reopened")
        asksNoMore(card, "after his pick, opened again", data)
        XCTAssertTrue(says(Self.laterAnswer, on: card), "opened again: the later answer is gone")
        let fold = element(card).descendants(matching: .any).matching(identifier: "org.thread.boxes.earlier").firstMatch
        XCTAssertTrue(inSight(fold), "the messages he is done with have no fold")
        fold.tap()
        rest(1)
        shot("1a-6-the-fold-open")
        XCTAssertTrue(says("Larch or oak for the raised bed?", on: card), "opened again: the question he answered has lost its title")
        let unread = data.unread(card), ack = acknowledges(on: card).firstMatch
        XCTAssertEqual(unread.count, 1, "the server has not one answer for him to read")
        XCTAssertTrue(inSight(ack), "opened again: the later answer has no Acknowledge under his finger")
        ack.tap()
        XCTAssertTrue(pollUntil(timeout: 15) { data.acknowledged != nil }, "his Acknowledge was not sent")
        // The server's next answers were made with an Acknowledge of this very answer.
        XCTAssertEqual(data.acknowledged, unread)
        moves(data, to: "after-his-acknowledge")
        shot("1a-7-after-his-acknowledge")
        XCTAssertEqual(acknowledges(on: card).count, 0, "the answer he acknowledged asks for it again")
    }

    func testTheReportPutsTheSameQuestionAgain() throws {
        let data = try Served("1b"), card = try data.card("asks")
        try open(data, on: card)
        shot("1b-1-asked")
        asks(Self.bed, card, "asked")
        moves(data, to: "after-the-answer")
        shot("1b-2-after-the-answer")
        asks(Self.bed, card, "after the answer")
        moves(data, to: "after-the-report")
        shot("1b-3-after-the-report")
        asks(Self.bed, card, "after the report")
        try reopen(data, on: card)
        shot("1b-4-reopened")
        asks(Self.bed, card, "opened again")
    }

    // MARK: - Two questions on one card, both Yes or No

    func testTwoQuestionsOnOneCard() throws {
        let hedge = Question(title: "The hedge", ask: "Cut the hedge before spring?", words: "Cut now it is thin till May", choices: ["Yes", "No"])
        let path = Question(title: "The hedge", ask: "Move the path to the south side?", words: "The south side is dry all year", choices: ["Yes", "No"])
        let data = try Served("3"), card = try data.card("asks")
        try open(data, on: card)
        shot("3-1-asked")
        asks(hedge, card, "both open")
        try picks("Yes", on: card, data, to: "after-the-first-pick")
        shot("3-2-after-the-first-pick")
        // The card stays as it stood at his press for the visit: a Yes or No of another question never comes under his finger.
        chosen("Yes", of: hedge, card, "after his first pick")
        XCTAssertEqual(live(on: card), [], "after his first pick: the older question's choices came where he had just pressed")
        try reopen(data, on: card)
        shot("3-3-the-older-one-live")
        asks(path, card, "opened again after his first pick")
        try picks("No", on: card, data, to: "after-the-second-pick")
        shot("3-4-after-the-second-pick")
        asksNoMore(card, "after his second pick", data)
    }

    // MARK: - A question that is one long text, with none beside it

    func testAQuestionThatIsOneText() throws {
        let light = Question(title: "Light for the shed", ask: nil, words: "goes dim in December", choices: ["A sun lamp", "A cable"])
        let data = try Served("4"), card = try data.card("asks")
        try open(data, on: card)
        shot("4-1-asked")
        asks(light, card, "asked")
        moves(data, to: "after-the-answer")
        shot("4-2-after-the-answer")
        asks(light, card, "after the answer")
        try reopen(data, on: card)
        shot("4-3-reopened")
        asks(light, card, "opened again")
    }

    // MARK: - What he answered is not asked again

    func testAPickOnOneOfTwoCards() throws {
        let data = try Served("2a"), picked = try data.card("picked"), other = try data.card("other")
        try open(data, on: other)
        shot("2a-1-asked-on-the-first-card")
        XCTAssertTrue(toCard(picked), "the second card is not on the page")
        shot("2a-2-asked-on-the-second-card")
        try picks("Wire", on: picked, data, to: "after-his-pick")
        shot("2a-3-after-his-pick")
        let there = #"Reason: You answered this on "Spring budget": Wire."#
        asksNoMore(other, "after his pick", data)
        brings(other, from: "finished")
        shot("2a-4-the-first-card-after-his-pick")
        answeredThere(there, "Chose Wire", Self.fence, other, "after his pick")
        shot("2a-5-the-first-card-says-where-he-answered")
        XCTAssertFalse(element(other).buttons["org.thread.ack"].exists, "a done card with nothing left to read has an Acknowledge")
        try reopen(data, on: other)
        shot("2a-6-reopened")
        asksNoMore(other, "opened again", data)
        answeredThere(there, "Chose Wire", Self.fence, other, "opened again")
        shot("2a-7-reopened-with-the-fold-open")
        XCTAssertFalse(element(other).buttons["org.thread.ack"].exists, "a done card with nothing left to read has an Acknowledge")
    }

    func testAnAnswerInTheTaskBelowThatReports() throws {
        let data = try Served("2b"), above = try data.card("above")
        try open(data, on: above)
        shot("2b-1-asked-below")
        asksNoMore(above, "while the task asks", data)
        moves(data, to: "after-his-answer-below")
        shot("2b-2-after-his-answer-below")
        asksNoMore(above, "after his answer", data)
        try reopen(data, on: above)
        shot("2b-3-reopened")
        asksNoMore(above, "opened again", data)
    }

    func testAnAnswerOnTheCardOfTheTaskBelow() throws {
        let data = try Served("2c"), above = try data.card("above")
        try open(data, on: above)
        shot("2c-1-asked-on-both")
        moves(data, to: "after-his-answer-below")
        shot("2c-2-after-his-answer-below")
        let there = #"Reason: You answered this on "The well" of "Water at the well": Repair."#
        asksNoMore(above, "after his answer", data)
        brings(above, from: "waiting")
        answeredThere(there, "Chose Repair", Self.pump, above, "after his answer")
        shot("2c-3-the-card-above-says-where-he-answered")
        try reopen(data, on: above)
        shot("2c-4-reopened")
        asksNoMore(above, "opened again", data)
        answeredThere(there, "Chose Repair", Self.pump, above, "opened again")
        shot("2c-5-reopened-with-the-fold-open")
    }

    // MARK: - What must hold

    /// The card puts `q` to him: its title, the question, its own words once, and each choice under his finger.
    private func asks(_ q: Question, _ card: String, _ when: String) {
        XCTAssertTrue(says(q.title, on: card), "\(when): the card has no title")
        if let ask = q.ask { XCTAssertTrue(says(ask, on: card), "\(when): the question is not there") }
        XCTAssertTrue(says(q.words, on: card), "\(when): the question's own words are gone")
        XCTAssertEqual(times(q.words, on: card), 1, "\(when): the question's own words do not stand once")
        for choice in q.choices {
            let key = option(choice, on: card)
            XCTAssertTrue(inSight(key), "\(when): \(choice) cannot be pressed")
            XCTAssertTrue(key.exists && key.isEnabled, "\(when): \(choice) is off")
        }
    }

    /// The card puts nothing to him: no choice on it, and the server does not say it waits on his decision.
    private func asksNoMore(_ card: String, _ when: String, _ data: Served) {
        XCTAssertEqual(live(on: card), [], "\(when): choices on a question he answered")
        XCTAssertNotEqual(data.status(card), "decide", "\(when): the server says it waits on his decision")
    }

    /// The card as it stood at his press: the question he answered with its words, and `label` marked as what he chose.
    private func chosen(_ label: String, of q: Question, _ card: String, _ when: String) {
        if let ask = q.ask { XCTAssertTrue(says(ask, on: card), "\(when): the question he answered is gone") }
        XCTAssertTrue(says(q.words, on: card), "\(when): its own words are gone")
        let left = element(card).descendants(matching: .any).matching(identifier: "org.thread.option.left")
        XCTAssertTrue(says("Chose \(label)", on: card), "\(when): nothing marks \(label) as his choice")
        XCTAssertGreaterThanOrEqual(left.count, q.choices.count - 1, "\(when): the choices he left are gone")
    }

    /// He answered `q` on another card, and this one says so: the question with its words, his choice, and `line` under them
    /// in sight, the fold of what he is done with opened when they are in it.
    private func answeredThere(_ line: String, _ chose: String, _ q: Question, _ card: String, _ when: String) {
        let there = element(card).descendants(matching: .any).matching(identifier: "org.thread.box.over").firstMatch
        if !there.waitForExistence(timeout: 3) {
            let fold = element(card).descendants(matching: .any).matching(identifier: "org.thread.boxes.earlier").firstMatch
            XCTAssertTrue(inSight(fold), "\(when): neither the line nor a fold that holds it is on the card")
            fold.tap()
            rest(1)
        }
        XCTAssertTrue(inSight(there), "\(when): nothing says he answered it on another card")
        XCTAssertEqual(there.label, line, when)
        XCTAssertEqual(times(line, on: card), 1, "\(when): the line does not stand once")
        if let ask = q.ask { XCTAssertTrue(says(ask, on: card), "\(when): the question is gone") }
        XCTAssertTrue(says(q.words, on: card), "\(when): the question's own words are gone")
        XCTAssertTrue(says(chose, on: card), "\(when): the box does not say what he chose")
        XCTAssertEqual(acknowledges(on: card).count, 0, "\(when): an Acknowledge on a card that has nothing for him")
    }

    // MARK: - Steps

    /// He takes `label` on the card, and the server's threads are those after it.
    private func picks(_ label: String, on card: String, _ data: Served, to stage: String) throws {
        let key = option(label, on: card)
        XCTAssertTrue(inSight(key), "\(label) is not under his finger")
        key.tap()
        XCTAssertTrue(pollUntil(timeout: 15) { data.isAt(stage) }, "his pick was not sent: \(label)")
        // The server's next answers were made with this very send.
        XCTAssertEqual(data.sent?["text"] as? String, label)
        XCTAssertEqual(data.sent?["threadId"] as? String, card)
        moves(data, to: stage)
    }

    private func open(_ data: Served, on card: String) throws {
        fixture = try data.serve()
        try launch(data, on: card)
    }

    private func reopen(_ data: Served, on card: String) throws {
        UITestLaunch.terminate()
        try launch(data, on: card)
    }

    private func launch(_ data: Served, on card: String) throws {
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(data.task) \(card)"])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeWhole(token)
            app.buttons["setup.connect"].tap()
        }
        let there = element(card).waitForExistence(timeout: 45)
        if !there { shot("the-card-never-came") }
        _ = try XCTUnwrap(there ? true : nil, "the card is not on the page")
        band = listBand(app)
        // The push that opened the page marks its card for a moment.
        rest(4)
        _ = toCard(card)
    }

    /// The server's threads are the next ones, and it says so till the phone has read them.
    private func moves(_ data: Served, to stage: String) {
        data.go(to: stage)
        var told = Date.distantPast
        let read = pollUntil(timeout: 20) {
            if !data.isRead, Date().timeIntervalSince(told) > 3 {
                _ = fixture?.publishEvent("threads-changed", data: ["task_id": data.task])
                told = Date()
            }
            return data.isRead
        }
        XCTAssertTrue(read, "the phone did not read the threads again: \(stage)")
        rest(2)
    }

    /// Card `id`, which left Needs you for the group `fold`: the group's head opens it when it is folded, his tap a card drawn as a row.
    private func brings(_ id: String, from fold: String) {
        let head = app.descendants(matching: .any)["org.threads.fold.\(fold)"].firstMatch
        if !element(id).waitForExistence(timeout: 3) {
            XCTAssertTrue(inSight(head), "the card is neither on the page nor in a group that is")
            head.tap()
        }
        XCTAssertTrue(toCard(id), "the card is not on the page")
        let row = element(id).descendants(matching: .any).matching(identifier: "org.thread.row").firstMatch
        if row.exists { row.tap(); rest(1) }
    }

    /// Card `id`'s head just under the bar.
    private func toCard(_ id: String) -> Bool {
        let el = element(id)
        guard el.waitForExistence(timeout: 8) else { return false }
        _ = scrollList(app, el, tries: 12, searches: 3, band: { self.band }) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
        return el.exists
    }

    private func inSight(_ el: XCUIElement) -> Bool {
        guard el.waitForExistence(timeout: 5) else { return false }
        _ = scrollList(app, el, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
        return el.exists && el.isHittable
    }

    private func element(_ card: String) -> XCUIElement { app.descendants(matching: .any)["org.thread.\(card)"].firstMatch }
    private func options(on card: String) -> XCUIElementQuery {
        element(card).buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND identifier != 'org.thread.option.own' AND identifier != 'org.thread.option.left'"))
    }
    /// The choices he can press. A greyed one is still a button in the tree, inside the row that says "Chose" or "Not chosen".
    private func live(on card: String) -> [String] {
        let answered = element(card).descendants(matching: .any)
            .matching(NSPredicate(format: "identifier IN {'org.thread.acked', 'org.thread.option.left'}")).allElementsBoundByIndex.map(\.frame)
        return options(on: card).allElementsBoundByIndex.filter { o in
            !answered.contains { $0.insetBy(dx: -1, dy: -1).contains(CGPoint(x: o.frame.midX, y: o.frame.midY)) }
        }.map(\.label)
    }
    private func option(_ label: String, on card: String) -> XCUIElement {
        options(on: card).matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
    }
    private func says(_ words: String, on card: String) -> Bool {
        element(card).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 5)
    }

    /// The Acknowledge of each answer on the card he has not read.
    private func acknowledges(on card: String) -> XCUIElementQuery {
        element(card).descendants(matching: .any).matching(identifier: "org.thread.box.ack")
    }
    /// How often `words` stand on the card, at one moment: an element and one inside it that both say them are one, and
    /// the keys a screen reader tells apart by the words they reply to ("Reply to ...") draw none of them.
    private func times(_ words: String, on card: String) -> Int {
        guard let root = try? element(card).snapshot() else { return 0 }
        let named = ["org.thread.option.own", "org.thread.box.reply"]
        func says(_ node: XCUIElementSnapshot) -> Bool { node.label.contains(words) && !named.contains(node.identifier) }
        return root.allNodes.filter { node in says(node) && !node.children.contains { $0.allNodes.contains(where: says) } }.count
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func rest(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
}

/// One case of `ThreadDecisionStages`, served a moment at a time.
private final class Served: @unchecked Sendable {
    let task: String
    private let session: String, title: String, cards: [String: String], switches: [String: Any]
    private let stages: [(name: String, open: [String: Any], closed: [String: Any])]
    private let lock = NSLock()
    private var at = 0
    private var reads = 0
    private var send: [String: Any]?
    private var acks: [String]?

    init(_ name: String) throws {
        let lines = try ThreadDecisionStages.json.split(separator: "\n").map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
        }
        let one = try XCTUnwrap(lines.first { $0["name"] as? String == name }, "no case \(name)")
        switches = try XCTUnwrap(lines.first)
        task = try XCTUnwrap(one["task"] as? String)
        session = try XCTUnwrap(one["session"] as? String)
        title = try XCTUnwrap(one["title"] as? String)
        cards = try XCTUnwrap(one["cards"] as? [String: String])
        stages = try XCTUnwrap(one["stages"] as? [[String: Any]]).map {
            (try XCTUnwrap($0["name"] as? String), try XCTUnwrap($0["open"] as? [String: Any]), try XCTUnwrap($0["closed"] as? [String: Any]))
        }
    }

    func card(_ name: String) throws -> String { try XCTUnwrap(cards[name]) }
    func go(to stage: String) {
        locked {
            guard let next = stages.firstIndex(where: { $0.name == stage }), next != at else { return }
            at = next
            reads = 0
        }
    }
    /// The phone has the threads of the moment it is.
    var isRead: Bool { locked { reads > 0 } }
    func isAt(_ stage: String) -> Bool { locked { stages[at].name == stage } }
    /// The answers his Acknowledge named.
    var acknowledged: [String]? { locked { acks } }
    /// The answers on the card he has not read, by the names an Acknowledge gives them.
    func unread(_ card: String) -> [String] {
        let holders = [thread(card)?["opener"] as? [String: Any]].compactMap { $0 } + (thread(card)?["messages"] as? [[String: Any]] ?? [])
        return holders.flatMap { $0["replies"] as? [[String: Any]] ?? [] }
            .filter { $0["kind"] as? String != "ask" && $0["acted"] == nil }.compactMap { $0["name"] as? String }
    }
    /// What the phone sent into the chat.
    var sent: [String: Any]? { locked { send } }
    /// The card's own status by the server.
    func status(_ card: String) -> String? { (thread(card)?["status5"] as? [String: Any])?["thread"] as? String }

    private func thread(_ id: String) -> [String: Any]? {
        locked { [stages[at].open, stages[at].closed].flatMap { $0["threads"] as? [[String: Any]] ?? [] }.first { $0["id"] as? String == id } }
    }
    private func list(closed: Bool) -> [String: Any] {
        locked {
            if !closed { reads += 1 }
            return closed ? stages[at].closed : stages[at].open
        }
    }
    private func took(_ body: [String: Any]) {
        locked {
            send = body
            next()
        }
    }
    private func took(acks names: [String]) {
        locked {
            acks = names
            next()
        }
    }
    private func next() {
        if at + 1 < stages.count { at += 1; reads = 0 }
    }
    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    private var row: [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: task, title: title, phase: "IN_PROGRESS")
        row["session_ids"] = [session]
        row["session_id"] = session
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    /// A started server that answers with the switches and the threads the real one did.
    func serve() throws -> ChatPlaceFixtureServer {
        var options = ChatPlaceFixtureServer.Options()
        options.history[session] = [ChatPlaceFixtureServer.historyRow(role: "assistant", text: "I am at work on it.", at: "2026-12-26T10:00:00.000Z")]
        let server = try ChatPlaceFixtureServer(options: options)
        server.extraRoutes = { [self] method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let own = "/api/v1/tasks/\(task)"
            switch (method, path) {
            case ("GET", "/api/v1"), ("GET", "/api/v1/"), ("GET", "/api/v1/status"):
                return (200, ["mode": "LIVE", "cloud": false, "version": "0.0.0-fixture", "serverTime": ISO8601DateFormatter().string(from: Date()),
                              "capabilities": switches["capabilities"] ?? []] as [String: Any])
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": switches["experimental"] ?? [:]], "sendCapabilities": switches["sendCapabilities"] ?? []] as [String: Any])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [row], "syncedAt": ISO8601DateFormatter().string(from: Date())] as [String: Any])
            case ("GET", own):
                return (200, ["task": row])
            case ("GET", "/api/v1/sessions/\(session)"):
                return (200, ChatPlaceFixtureServer.sessionDetail(session, task: task, title: title))
            case ("GET", "\(own)/threads"):
                return (200, list(closed: target.contains("closed=1")))
            case ("POST", "/api/v1/sessions/\(session)/messages"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                took(json)
                return (202, ["messageId": json["messageId"] as? String ?? "qm-mobile-stays"])
            case ("PATCH", _) where path.hasPrefix("\(own)/threads/"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                if let named = json["ack_replies"] as? [[String: Any]] { took(acks: named.compactMap { $0["name"] as? String }) }
                return (200, ["task_id": task, "thread": thread(String(path.dropFirst("\(own)/threads/".count))) ?? [:]] as [String: Any])
            case ("GET", _) where path.hasPrefix("\(own)/threads/"):
                return thread(String(path.dropFirst("\(own)/threads/".count))).map { (200, ["task_id": task, "thread": $0] as [String: Any]) }
            default:
                return nil
            }
        }
        try server.start()
        return server
    }
}
