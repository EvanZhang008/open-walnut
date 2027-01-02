import XCTest

/// The Threads page against a real Walnut server, only the Claude CLI faked
/// (ios-native/tests/ui/threads-real-server.ts, run through ios-native/tests/ui/run-threads-real-ui.sh).
/// Each step checks the card on the screen and what the server stored. It skips without that harness.
final class ThreadsRealServerUITests: XCTestCase {
    private typealias JSON = [String: Any]

    private var server = ""
    private var token = ""
    private var task = ""
    private var thread = ""
    private var app: XCUIApplication!
    private var shots = 0

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
        server = UITestLaunch.pairedServer(ProcessInfo.processInfo.environment["WALNUT_UITEST_THREADS_SERVER"] ?? "http://127.0.0.1:38842")
        // The first test may come while the server is still busy with its own start.
        var config: JSON?
        for _ in 0..<12 where config == nil { config = http("GET", "config", timeout: 5) }
        guard let config, let token = config["token"] as? String else {
            throw XCTSkip("no Threads harness at \(server): run ios-native/tests/ui/run-threads-real-ui.sh")
        }
        self.token = token
        _ = http("POST", "hold?on=0")
        XCUIDevice.shared.appearance = .light
        addTeardownBlock { XCUIDevice.shared.appearance = .light }
    }

    /// The agent's line lacks its choices: the question goes up without them, and the next turn gives that part alone.
    func testAQuestionThatLostItsChoicesGetsThemAndItsWordsStandOnce() throws {
        let ask = "Mint or parsley for the shady corner?"
        try start("options")
        let first = try step("asks-without-options")
        XCTAssertEqual(asked(first), [ask])
        XCTAssertEqual(options(first), [])
        try open()
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.says(ask) == true }, "the question is not on the card")
        XCTAssertEqual(card()?.times(ask), 1, "the question's words do not stand once")
        XCTAssertEqual(card()?.choices.count, 0)
        shot("a-1-the-question-without-its-choices")

        let given = try step("gives-the-options")
        XCTAssertEqual(asked(given), [ask], "it is another question now")
        XCTAssertEqual(options(given), ["Mint", "Parsley"])
        XCTAssertEqual(texts(given, "unread"), [], "the words came again")
        XCTAssertTrue(notes(given).contains { $0.contains("was read without this part") && $0.contains("His decision has no choices") }, "Walnut never asked for the part")
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.choices.count == 2 }, "the choices are not on the card")
        let now = try XCTUnwrap(card())
        XCTAssertTrue(now.offers(["Mint", "Parsley"]), "the choices read otherwise: \(now.choices)")
        XCTAssertEqual(now.times(ask), 1, "the question's words do not stand once")
        XCTAssertEqual(now.times("Mint likes the shade and spreads fast"), 1, "the words under it do not stand once")
        try bring(element("org.thread.option.o2"), "the second choice")
        shot("a-2-its-choices-are-there")
    }

    private static let wrong = "Water the tomatoes once a week.", right = "Water the tomatoes every two days in dry weather, not once a week."

    /// Corrected while he looks at it, a wrong answer greys where it stands, as nothing on an open page moves; it is folded
    /// away once he has left the page and come back.
    func testAWrongAnswerGreysInItsPlaceAndFoldsOnceHeLeaves() throws {
        try start("correction")
        XCTAssertEqual(texts(try step("answers-wrong"), "unread"), [Self.wrong])
        try open()
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.says(Self.wrong) == true }, "the first answer is not on the card")
        XCTAssertEqual(card()?.box(saying: Self.wrong)?.count("org.thread.box.ack"), 1)
        shot("b-1-the-wrong-answer-unread")

        try corrects()
        // What comes while he looks waits behind a key, so nothing he reads moves.
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.box(saying: Self.wrong)?.greyed == true }, "the wrong answer is not greyed in its place")
        let news = element("org.threads.news")
        XCTAssertTrue(news.isThere(within: 10), "nothing says that the right answer came")
        shot("b-2-the-wrong-one-greyed-and-something-new")
        news.tap()
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.box(saying: Self.right)?.count("org.thread.box.ack") == 1 }, "the right answer does not wait for him")
        let now = try XCTUnwrap(card())
        XCTAssertEqual(now.count("org.thread.box.ack"), 1, "more than the right answer waits for him")
        XCTAssertEqual(now.box(saying: Self.wrong)?.greyed, true, "the wrong answer is not greyed in its place")
        shot("b-3-the-wrong-one-greyed-the-right-one-unread")

        try leaveAndComeBack()
        try onlyInSight(Self.right, key: "org.thread.box.ack", gone: [Self.wrong])
        shot("b-4-the-wrong-one-folded-after-he-left")
    }

    func testAnAnswerCorrectedBeforeHeLooksIsFoldedFromTheStart() throws {
        try start("correction")
        _ = try step("answers-wrong")
        try corrects()
        try open()
        try onlyInSight(Self.right, key: "org.thread.box.ack", gone: [Self.wrong])
        shot("b-5-corrected-before-he-looked")
    }

    private func corrects() throws {
        let after = try step("corrects")
        XCTAssertEqual(texts(after, "unread"), [Self.right])
        let replies = facts(after)["replies"] as? [JSON] ?? []
        XCTAssertEqual(replies.last?["replaces"] as? String, replies.first { $0["text"] as? String == Self.wrong }?["name"] as? String, "the server does not store what it replaces")
    }

    /// His Acknowledge closes the wording he read and no other: asked in other words before it went, asked in other words
    /// while it was on its way (the server refuses it), then unchanged.
    func testAnAcknowledgeClosesOnlyTheWordsHeRead() throws {
        let first = "Gravel or brick for the path?", second = "Should the path be loose stones or laid bricks?", third = "Which goes on the path, pebbles or tiles?"
        try start("acknowledge")
        let id = try XCTUnwrap(facts(try step("asks"))["askId"] as? String)
        try open()
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.says(first) == true && self.card()?.choices.count == 2 }, "the question is not on the card")
        let pressed = try pressAcknowledge()
        shot("c-1-acknowledged-with-undo")
        let reworded = try step("asks-in-other-words")
        let served = Date().timeIntervalSince(pressed)
        XCTAssertEqual(facts(reworded)["askId"] as? String, id, "the same question in other words")
        try waitsAgain(second, ["Loose stones", "Laid bricks"], not: first)
        // The phone keeps it back for ten seconds: a failure below tells whether the new words were in time.
        let times = String(format: "after his press the server had the new words at %.1f s, the card by %.1f s", served, Date().timeIntervalSince(pressed))
        shot("c-2-asked-in-other-words-within-the-ten-seconds")
        RunLoop.current.run(until: Date().addingTimeInterval(12))
        XCTAssertTrue(try acknowledges().isEmpty, "it went for words he had not read (\(times)): \((try? acknowledges()) ?? [])")
        XCTAssertEqual(asked(try state()), [second])

        // Past the phone's own look: its request waits in the proxy while the question changes.
        _ = http("POST", "hold?on=1")
        try pressAcknowledge()
        XCTAssertTrue(pollUntil(timeout: 40) { (try? self.acknowledges().last?["held"] as? Bool) == true }, "his Acknowledge never went")
        XCTAssertEqual(try acknowledges().last?["saw"] as? String, [second, "Loose stones", "Laid bricks"].joined(separator: "\n"))
        shot("c-3-on-its-way")
        _ = try step("asks-in-words-again")
        _ = http("POST", "hold?on=0")
        XCTAssertTrue(pollUntil(timeout: 20) { (try? self.acknowledges().last?["status"] as? Int) == 409 }, "the server did not refuse it: \((try? acknowledges()) ?? [])")
        XCTAssertEqual(try acknowledges().last?["code"] as? String, "question_changed")
        try waitsAgain(third, ["Pebbles", "Tiles"], not: second)
        XCTAssertEqual(asked(try state()), [third])
        XCTAssertNotEqual(card()?.box(asking: first)?.greyed, false, "the first words, greyed in their place or folded, ask again")
        shot("c-4-the-server-had-other-words")
        try leaveAndComeBack()
        try onlyInSight(third, key: "org.thread.decision.ack", gone: [first, second])
        shot("c-5-the-words-before-folded-after-he-left")

        // Unchanged: it goes once, and closes the question with no choice.
        try pressAcknowledge()
        XCTAssertTrue(pollUntil(timeout: 40) { (try? self.acknowledges().last?["status"] as? Int) == 202 }, "it was not taken: \((try? acknowledges()) ?? [])")
        XCTAssertTrue(pollUntil(timeout: 20) { (try? self.asked(self.state())) == [] }, "the question still waits on the server")
        let done = try state(), sends = try acknowledges()
        XCTAssertEqual(sends.count, 2, "it went twice")
        XCTAssertTrue(sends.allSatisfy { $0["pick"] is NSNull }, "it chose something")
        let closed = (facts(done)["replies"] as? [JSON])?.last?["acted"] as? JSON
        XCTAssertEqual(closed?["how"] as? String, "close")
        XCTAssertTrue(pollUntil(timeout: 20) {
            guard let c = self.card(), c.choices.isEmpty, c.count("org.thread.decision.ack") == 0 else { return false }
            return c.box(asking: third)?.greyed == true
        }, "the question does not say it is acknowledged")
        XCTAssertEqual(card()?.says("closed it without choosing"), false, "its words are drawn as his")
        shot("c-6-closed-without-a-choice")
    }

    func testAQuestionInOtherWordsBeforeHeLooksShowsOnlyThose() throws {
        try start("acknowledge")
        _ = try step("asks")
        XCTAssertEqual(asked(try step("asks-in-other-words")), ["Should the path be loose stones or laid bricks?"])
        try open()
        try onlyInSight("Should the path be loose stones or laid bricks?", key: "org.thread.decision.ack", gone: ["Gravel or brick for the path?"])
        XCTAssertEqual(card()?.offers(["Loose stones", "Laid bricks"]), true, "the choices read otherwise: \(card()?.choices ?? [:])")
        shot("c-7-in-other-words-before-he-looked")
    }

    /// An emoji for an answer stands on his message, on the card and in the chat, and asks nothing of him.
    func testAnEmojiStandsOnHisMessageAndAsksNothing() throws {
        let his = "I bought the twine already", thumb = "Reacted with \u{1F44D}"
        try start("emoji")
        _ = try step("he-tells")
        try open()
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.says(his) == true }, "his message is not on the card")
        XCTAssertEqual(card()?.count("message.reactions"), 0)
        shot("d-1-his-message")

        let after = try step("reacts")
        XCTAssertEqual(texts(after, "unread"), [])
        XCTAssertEqual(asked(after), [])
        let mine = (facts(after)["his"] as? [JSON])?.first
        XCTAssertEqual(mine?["reactions"] as? [String], ["\u{1F44D}"])
        XCTAssertEqual(mine?["owed"] as? Bool, false, "the server says it is not answered")
        // A message with nothing left to do may be in the card's fold by now.
        if !pollUntil(timeout: 15, { self.card()?.count("message.reactions") == 1 }) {
            let fold = element("org.thread.handled")
            try bring(fold, "the fold of what is handled")
            fold.tap()
        }
        XCTAssertTrue(pollUntil(timeout: 10) { self.card()?.label("message.reactions") == thumb }, "the emoji is not on the card")
        let now = try XCTUnwrap(card())
        XCTAssertTrue(now.says(his))
        for key in ["org.thread.box.ack", "org.thread.decision.ack", "org.thread.ackAll", "org.thread.ack"] {
            XCTAssertEqual(now.count(key), 0, "an Acknowledge for an emoji: \(key)")
        }
        XCTAssertFalse(now.says("Needs you"), "the card asks for him")
        try inLightAndDark("d-2-the-emoji-on-the-card")

        try showChat()
        XCTAssertTrue(pollUntil(timeout: 20) { (try? self.app.snapshot())?.first(id: "message.reactions")?.label == thumb }, "the emoji is not in the chat")
        let page = try app.snapshot()
        XCTAssertEqual(page.allNodes.filter { $0.identifier == "message.reactions" && !$0.frame.isEmpty }.count, 1)
        let chip = try XCTUnwrap(page.first(id: "message.reactions")).frame
        let words = try XCTUnwrap(page.allNodes.last { $0.children.isEmpty && !$0.frame.isEmpty && Self.text($0).contains(his) }, "his message is not in the chat").frame
        XCTAssertTrue(words.minY < chip.midY && chip.minY < words.maxY + 40, "the emoji is not under his message: \(words) \(chip)")
        XCTAssertFalse(page.allNodes.contains { $0.identifier.hasPrefix("chat.card.ack.") }, "an Acknowledge for an emoji in the chat")
        try inLightAndDark("d-3-the-emoji-in-the-chat")
    }

    // MARK: - Two questions of one Request

    private static let mulch = "Bark or straw over the soil?", edge = "Slate or timber round the edge?", bulbs = "Tulips or irises at the back?"

    /// He chooses on the later of two questions and adds words in that question's own row: they are on that one, whether his
    /// choice is still on the phone or the server has it, and the other goes on waiting.
    func testWordsAfterAChoiceLeaveTheOtherQuestionWaiting() throws {
        for (round, waits) in [false, true].enumerated() {
            try two()
            try choose("Slate")
            if waits { try choiceIsIn("Slate") }
            let words = "Dark grey slate, please."
            try write(words, in: try ownRow(of: Self.edge), id: "org.thread.option.own")
            shot("e-\(round + 1)-words-in-its-own-row")
            element("org.thread.option.own.send").tap()
            try went(words)
            try choiceIsIn("Slate")
            try stayAsked([Self.mulch], "his words on the one answered the other")
            XCTAssertEqual(card()?.box(asking: Self.mulch)?.choices.count, 2, "the other cannot be answered on the card")
            shot("e-\(round + 1)-the-other-still-waits")
        }
    }

    /// Words in the card's box for a new Request are one, and answer neither question that waits.
    func testANewRequestLeavesBothQuestionsWaiting() throws {
        for round in 1...2 {
            let before = try two()
            let old = Set((facts(before)["waiting"] as? [JSON] ?? []).compactMap { $0["req"] as? Int })
            try bring(element("org.thread.more"), "the card's three dots")
            element("org.thread.more").tap()
            let new = element("org.thread.reply")
            XCTAssertTrue(new.waitForExistence(timeout: 8), "no New request in the card's menu")
            new.tap()
            let words = "Where do I buy a wheelbarrow?"
            try write(words, in: element("org.thread.new"), id: "org.thread.new")
            shot("f-\(round)-a-new-request")
            element("org.thread.new.send").tap()
            try went(words)
            try stayAsked([Self.mulch, Self.edge], "the new Request answered a question")
            let mine = (facts(try state())["his"] as? [JSON])?.last { ($0["text"] as? String)?.contains(words) == true }
            let req = try XCTUnwrap(mine?["req"] as? Int, "his words are in no Request")
            XCTAssertFalse(old.contains(req), "it went into the Request that was there")
            XCTAssertEqual(card()?.box(asking: Self.mulch)?.choices.count, 2)
            XCTAssertEqual(card()?.box(asking: Self.edge)?.choices.count, 2)
            shot("f-\(round)-both-still-wait")
        }
    }

    /// A question comes while his words are half written in the row of the one he chose on: they stay, the keyboard goes on where
    /// it was, and they go whole.
    func testAQuestionThatComesWhileHeWritesLeavesHisWordsWhole() throws {
        for round in 1...2 {
            try two()
            try choose("Slate")
            try choiceIsIn("Slate")
            let first = "Dark grey slate, ", rest = "ten centimetres high."
            try write(first, in: try ownRow(of: Self.edge), id: "org.thread.option.own")
            let input = element("org.thread.option.own.input"), stood = input.frame
            shot("g-\(round)-half-written")
            XCTAssertEqual(asked(try step("asks-a-third")), [Self.mulch, Self.bulbs])
            // Till the page has it: drawn, or counted behind its key.
            XCTAssertTrue(pollUntil(timeout: 30) { self.element("org.threads.news").exists || self.card()?.says(Self.bulbs) == true }, "the new question never came")
            RunLoop.current.run(until: Date().addingTimeInterval(2))
            XCTAssertEqual(input.value as? String, first, "his words changed")
            XCTAssertEqual(input.frame.maxY, stood.maxY, accuracy: 6, "the field moved")
            XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard went")
            shot("g-\(round)-a-question-came")
            app.typeText(rest)
            XCTAssertTrue(waitForValueContaining(input, first + rest, timeout: 10), "he goes on somewhere else: \(input.value ?? "")")
            shot("g-\(round)-whole")
            element("org.thread.option.own.send").tap()
            try went(first + rest)
            try stayAsked([Self.mulch, Self.bulbs], "his words answered another question")
            let news = element("org.threads.news")
            if news.exists { news.tap() }
            XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.box(asking: Self.bulbs)?.choices.count == 2 }, "the new question cannot be answered on the card")
            shot("g-\(round)-sent-whole-the-new-one-waits")
        }
    }

    /// The card with its two questions in front of him, as the server has it.
    @discardableResult
    private func two() throws -> JSON {
        app?.terminate()
        try start("two")
        let s = try step("asks-two"), waiting = facts(s)["waiting"] as? [JSON] ?? []
        XCTAssertEqual(asked(s), [Self.mulch, Self.edge])
        XCTAssertEqual(Set(waiting.map { $0["req"] as? Int }).count, 1, "they are not of one Request: \(waiting)")
        try open()
        XCTAssertTrue(pollUntil(timeout: 20) { [Self.mulch, Self.edge].allSatisfy { self.card()?.box(asking: $0)?.choices.count == 2 } }, "the two questions are not on the card, each with its choices")
        return s
    }

    private func choose(_ label: String) throws {
        let key = element("org.thread.\(thread)").buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND label BEGINSWITH %@", label)).firstMatch
        try bring(key, "the choice \(label)")
        key.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.card()?.box(asking: Self.edge)?.choices.isEmpty == true }, "the choice did not take")
    }

    /// The server took the choice for the question it was put to, and for no other.
    private func choiceIsIn(_ label: String) throws {
        func picks() -> [JSON] { ((try? state())?["sends"] as? [JSON] ?? []).filter { !($0["pick"] is NSNull) } }
        XCTAssertTrue(pollUntil(timeout: 40) { picks().last?["status"] as? Int == 202 }, "the choice was not taken: \(picks())")
        XCTAssertEqual(picks().count, 1, "it went twice")
        let row = (facts(try state())["replies"] as? [JSON] ?? []).first { $0["askId"] as? String == picks().first?["ask"] as? String }
        XCTAssertEqual(row?["ask"] as? String, Self.edge, "the choice went to another question: \(picks())")
    }

    /// The row for his own words of the question `ask`.
    private func ownRow(of ask: String) throws -> XCUIElement {
        let id = "org.thread.option.own"
        func place() -> Int? {
            guard let c = card(), let mine = c.box(asking: ask)?.frame(of: id) else { return nil }
            return c.nodes.filter { $0.identifier == id }.firstIndex { $0.frame == mine }
        }
        XCTAssertTrue(pollUntil(timeout: 10) { place() != nil }, "\(ask) has no row for his own words")
        return element("org.thread.\(thread)").descendants(matching: .any).matching(identifier: id).element(boundBy: try XCTUnwrap(place()))
    }

    private func write(_ words: String, in box: XCUIElement, id: String) throws {
        try bring(box, "the box for his words")
        box.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.5)).tap()
        let input = element("\(id).input")
        XCTAssertTrue(input.waitForExistence(timeout: 8), "the box did not open")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8), "no keyboard")
        app.typeText(words)
        XCTAssertTrue(waitForValueContaining(input, words, timeout: 10), "his words are not in the field: \(input.value ?? "")")
    }

    /// The server took his words, once and whole.
    private func went(_ words: String) throws {
        func sent() -> [JSON] { ((try? state())?["sends"] as? [JSON] ?? []).filter { ($0["text"] as? String)?.contains(words) == true } }
        XCTAssertTrue(pollUntil(timeout: 40) { sent().last?["status"] as? Int == 202 }, "his words were not taken: \((try? state())?["sends"] ?? "nothing")")
        XCTAssertEqual(sent().count, 1, "they went twice")
        XCTAssertEqual(sent().first?["text"] as? String, words)
    }

    /// Those that wait for him, now and once the agent's turn on his words is over.
    private func stayAsked(_ asks: [String], _ why: String) throws {
        XCTAssertEqual(asked(try state()), asks, why)
        RunLoop.current.run(until: Date().addingTimeInterval(10))
        let s = try state()
        XCTAssertEqual(asked(s), asks, "\(why), \(facts(s)["replies"] ?? "")")
    }

    // MARK: - The card

    /// The card at one moment.
    private struct Card {
        let nodes: [XCUIElementSnapshot]
        func count(_ id: String) -> Int { nodes.filter { $0.identifier == id && !$0.frame.isEmpty }.count }
        func frame(of id: String) -> CGRect? { nodes.first { $0.identifier == id && !$0.frame.isEmpty }?.frame }
        func label(_ id: String) -> String? { nodes.first { $0.identifier == id && !$0.frame.isEmpty }?.label }
        func says(_ words: String) -> Bool { nodes.contains { ThreadsRealServerUITests.text($0).contains(words) } }
        /// How many pieces of text hold `words`, a group's own label not counted.
        func times(_ words: String) -> Int { nodes.filter { $0.children.isEmpty && ThreadsRealServerUITests.text($0).contains(words) }.count }
        /// The choices he can press by their place, his own words apart.
        var choices: [String: String] {
            let all = nodes.filter { $0.identifier.hasPrefix("org.thread.option.o") && !$0.identifier.hasPrefix("org.thread.option.own") && $0.isEnabled && !$0.frame.isEmpty }
            return Dictionary(all.map { ($0.identifier, $0.label) }) { a, _ in a }
        }
        func offers(_ labels: [String]) -> Bool {
            choices.count == labels.count && labels.enumerated().allSatisfy { choices["org.thread.option.o\($0.offset + 1)"]?.hasPrefix($0.element) == true }
        }
        /// The one conversation of the card that holds the key `id`, or asks `words`.
        func box(holding id: String) -> Card? { boxes.first { $0.count(id) > 0 } }
        func box(saying words: String) -> Card? { boxes.first { $0.says(words) } }
        func box(asking words: String) -> Card? { boxes.first { $0.label("org.thread.box.question")?.contains(words) == true } }
        /// Handled, with nothing left to press.
        var greyed: Bool {
            count("org.thread.box.ack") == 0 && count("org.thread.decision.ack") == 0 && choices.isEmpty
                && (label("org.thread.acked") ?? label("org.thread.box.status")).map { $0.contains("Acknowledged") || $0.contains("Replaced by a newer question") } == true
        }
        private var boxes: [Card] {
            nodes.filter { Self.kinds.contains($0.identifier) && !$0.frame.isEmpty }.map { Card(nodes: $0.allNodes) }
        }
        private static let kinds = Set(["answer", "holding", "waiting", "update", "opener", "decision"].map { "org.thread.box.\($0)" })
    }

    private static func text(_ node: XCUIElementSnapshot) -> String { "\(node.label)\n\(node.value as? String ?? "")" }

    private func card() -> Card? {
        ((try? app.snapshot())?.first(id: "org.thread.\(thread)")).map { Card(nodes: $0.allNodes) }
    }

    /// The Threads page as a push for this thread opens it.
    private static var warm = false

    private func open() throws {
        if !Self.warm {
            // The first start after an install, on a runner whose server starts too, left the app's first reads out for 50 s and
            // they ran into their time-out: that one is not what these tests are about.
            Self.warm = true
            app = UITestLaunch.launch([UITestLaunch.serverURLArgument, server, "-walnut.deviceToken", token])
            app.pairIfAsked(token)
            _ = app.tab(.tasks).waitForExistence(timeout: 120)
            RunLoop.current.run(until: Date().addingTimeInterval(45))
            app.terminate()
        }
        app = UITestLaunch.launch([UITestLaunch.serverURLArgument, server, "-walnut.deviceToken", token, "-walnut.debugThreadPush", "\(task) \(thread)"])
        app.pairIfAsked(token)
        XCTAssertTrue(element("org.thread.\(thread)").isThere(within: 120), "the Threads page did not open")
        XCTAssertTrue(element("org.threads.count").isThere(within: 10), "this is not the lighter Threads page")
        // The push that opened the page marks its card for a moment.
        RunLoop.current.run(until: Date().addingTimeInterval(4))
    }

    /// Presses the question's Acknowledge, and when.
    @discardableResult
    private func pressAcknowledge() throws -> Date {
        let key = element("org.thread.decision.ack")
        try bring(key, "the question's Acknowledge")
        let at = Date()
        key.tap()
        XCTAssertTrue(element("org.thread.ackUndo").isThere(within: 5), "nothing takes it back")
        return at
    }

    /// The one question that waits for him asks `ask`, not `old`, with `choices`, and no failure is said. The words before
    /// stand greyed in their place.
    private func waitsAgain(_ ask: String, _ choices: [String], not old: String) throws {
        // Words that came while he looks may wait behind their key.
        let news = element("org.threads.news")
        if news.isThere(within: 12) { news.tap() }
        XCTAssertTrue(pollUntil(timeout: 25) {
            guard let c = self.card(), c.count("org.thread.ackUndo") == 0, c.count("org.thread.decision.ack") == 1 else { return false }
            return c.offers(choices) && c.box(holding: "org.thread.decision.ack")?.says(ask) == true
        }, "the question does not wait as it is asked now: \(card()?.choices ?? [:])")
        let now = try XCTUnwrap(card())
        XCTAssertEqual(now.box(holding: "org.thread.decision.ack")?.says(old), false, "it waits in the words before")
        XCTAssertEqual(now.box(asking: old)?.greyed, true, "the words before are not greyed in their place")
        XCTAssertFalse(now.count("org.thread.refused") > 0 || now.says("Not sent"), "a failure is said")
    }

    /// `words` wait for him with the one `key`; each of `gone` is folded away.
    private func onlyInSight(_ words: String, key: String, gone: [String]) throws {
        XCTAssertTrue(pollUntil(timeout: 20) { self.card()?.box(holding: key)?.says(words) == true }, "it does not wait for him")
        let now = try XCTUnwrap(card())
        XCTAssertEqual(now.count(key), 1, "more than one waits for him")
        for old in gone { XCTAssertFalse(now.says(old), "still in sight: \(old)") }
        XCTAssertEqual(now.count("org.thread.handled"), 1, "nothing is folded")
    }

    private func showChat() throws {
        element("session.menu").tap()
        let chat = app.buttons["session.onlyChat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 8), "no Show Chat in the page's menu")
        chat.tap()
        XCTAssertTrue(element("threadsOnly.chatBack").waitForExistence(timeout: 10), "the chat did not open")
    }

    private func leaveAndComeBack() throws {
        try showChat()
        element("threadsOnly.chatBack").tap()
        XCTAssertTrue(element("org.threads.count").isThere(within: 20) && element("org.thread.\(thread)").isThere(within: 20), "the page did not come back")
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func bring(_ el: XCUIElement, _ what: String) throws {
        XCTAssertTrue(el.isThere(within: 8), "\(what) is not there")
        XCTAssertTrue(revealInList(app, el) && el.isHittable, "\(what) is not in sight")
    }

    private func inLightAndDark(_ name: String) throws {
        shot("\(name)-light")
        XCUIDevice.shared.appearance = .dark
        RunLoop.current.run(until: Date().addingTimeInterval(6))
        shot("\(name)-dark")
        XCUIDevice.shared.appearance = .light
        RunLoop.current.run(until: Date().addingTimeInterval(1))
    }

    private func shot(_ name: String) {
        shots += 1
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = String(format: "frame-%02d-%@", shots, name)
        picture.lifetime = .keepAlways
        add(picture)
    }

    // MARK: - The harness

    private func http(_ method: String, _ path: String, timeout: TimeInterval = 90) -> JSON? {
        guard let url = URL(string: "\(server)/__uitest/\(path)") else { return nil }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        var out: JSON?
        let done = expectation(description: path)
        URLSession(configuration: .ephemeral).dataTask(with: request) { data, _, _ in
            out = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? JSON
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: timeout + 5)
        return out
    }

    private func start(_ name: String) throws {
        let made = try XCTUnwrap(http("POST", "start?case=\(name)"), "the harness made no task")
        task = try XCTUnwrap(made["task"] as? String, "\(made)")
        thread = try XCTUnwrap(made["thread"] as? String, "\(made)")
    }

    /// One thing the agent does, answered once the server has it.
    private func step(_ name: String) throws -> JSON {
        let after = try XCTUnwrap(http("POST", "step?task=\(task)&name=\(name)"), "\(name): no answer")
        XCTAssertNil(after["error"], "\(name)")
        return after
    }

    private func state() throws -> JSON { try XCTUnwrap(http("GET", "state?task=\(task)"), "no state") }
    private func facts(_ state: JSON) -> JSON { state["facts"] as? JSON ?? [:] }
    private func texts(_ state: JSON, _ key: String) -> [String] { facts(state)[key] as? [String] ?? [] }
    private func options(_ state: JSON) -> [String] { texts(state, "options") }
    /// The questions that wait for him, by the server's own word.
    private func asked(_ state: JSON) -> [String] { (facts(state)["waiting"] as? [JSON] ?? []).compactMap { $0["ask"] as? String } }
    private func notes(_ state: JSON) -> [String] { state["notes"] as? [String] ?? [] }
    /// The Acknowledges the phone sent on this thread, oldest first.
    private func acknowledges() throws -> [JSON] { (try state()["sends"] as? [JSON] ?? []).filter { $0["acknowledges"] as? Bool == true } }
}
