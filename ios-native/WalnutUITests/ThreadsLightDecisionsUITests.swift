import XCTest

/// The walk of the lighter Threads page (`ThreadsLightUITests`), on what he decided and on a page where nothing waits.
extension ThreadsLightUITests {
    // MARK: - Two questions on one card

    func testTwoDecisionsStandOnOneCardEachWithItsChoices() throws {
        let data = try Served("3"), card = try data.card("asks")
        data.also = ["threads_phone_light": true]
        try open(data, on: card)
        shot("81-two-questions")
        XCTAssertTrue(says("org.threads.count", "2 to decide"), "it says \(count)")
        XCTAssertFalse(el("org.threads.go").exists, "a key to choices that are all in sight")
        // The second of them is the one the card waits on, which the server answered first in this record of it.
        goes(to: "Cut the hedge before spring?")
        let had = count, before = reads()
        try tap(XCTUnwrap(topmost(Self.keys), "no choice under his finger"))
        XCTAssertTrue(pollUntil(timeout: 15) { data.isAt("after-the-first-pick") }, "his pick was not sent")
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his pick")
        moves(data, to: "after-the-first-pick")
        same(before, reads(), "picked")
        XCTAssertTrue(says("org.threads.count", "1 to decide"), "it says \(count)")
        XCTAssertTrue(chose("Yes", on: card), "no row says what he chose")
        shot("82-the-first-chosen")
        // He is at the one he answered, and the other waits above it.
        press("org.threads.next")
        rest(1.5)
        try tap(XCTUnwrap(topmost(Self.keys), "the other question has no choices"))
        XCTAssertTrue(pollUntil(timeout: 15) { data.isAt("after-the-second-pick") }, "his second pick was not sent")
        XCTAssertTrue(says("org.threads.count", "Threads"), "it says \(count)")
        shot("83-both-chosen")
        moves(data, to: "after-the-second-pick")

        // He thinks again: the option he left is his while the agent wrote nothing, and only the reply that asked hears of it.
        let left = element(card).descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.option.left' AND enabled == true AND label BEGINSWITH 'No'")).firstMatch
        XCTAssertTrue(left.waitForExistence(timeout: 10) && left.isHittable, "the option he left takes no tap")
        let stood = reads()
        left.tap()
        // His pick before it names the same reply: the new words tell the two sends apart.
        XCTAssertTrue(pollUntil(timeout: 15) { data.sent?["text"] as? String == "No" }, "his change was not sent: \(data.sent ?? [:])")
        XCTAssertEqual(data.sent?["threadReplies"] as? String, "A4")
        XCTAssertEqual(data.sent?["threadRe"] as? String, "opener")
        XCTAssertNil(data.sent?["threadReAt"], "his change reads what it does not name")
        XCTAssertTrue(chose("No", on: card), "no row says what he chose now")
        rest(1)
        same(stood, reads(), "changed")
        shot("84-another-chosen")

        // The chat and back: the page is a new one; each handled Request is one line, and opened it says what he chose.
        menuRow("session.onlyChat")
        press("threadsOnly.chatBack")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 20), "the page did not come back")
        rest(2)
        if !el("org.thread.row").exists { press("org.threads.fold.working"); rest(1) }
        if !el("org.thread.boxes.earlier").exists { press("org.thread.row"); rest(1) }
        press("org.thread.boxes.earlier")
        rest(1)
        let line = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.box.line' AND label CONTAINS 'Cut the hedge before spring?'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5), "no line for the handled Request")
        XCTAssertFalse(line.label.contains("Chose"), "the line says more than its name: \(line.label)")
        line.tap()
        rest(1)
        XCTAssertTrue(chose("Yes", on: card), "the handled Request does not say what he chose")
        shot("85-opened-again")
    }

    private func chose(_ option: String, on card: String) -> Bool {
        element(card).descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.acked' AND label CONTAINS %@", "Chose \(option)")).firstMatch.waitForExistence(timeout: 5)
    }

    // MARK: - A letter's question, and a Board's

    /// A card that waits for a decision letter or a Board choice shows its choices, and a press answers the letter or the Board.
    func testALettersQuestionAndABoardsAreAnsweredOnTheirCards() throws {
        let data = WalkData(light: true, held: true)
        try launch(data, push: D.counter)
        rest(2)
        goes(to: "Which top should I order for the kitchen counter?")
        shot("87-a-letters-question")
        try tap(XCTUnwrap(topmost(Self.keys), "the letter's question has no choices"))
        XCTAssertTrue(pollUntil(timeout: 15) { data.answers.count == 1 }, "his pick did not reach the letter")
        XCTAssertEqual(data.answers.last, ["path": "/api/v1/human-inbox/lt-counter/answer", "said": "o1"])
        XCTAssertTrue(chose("Oak, oiled", on: D.counter), "no row says what he chose")
        rest(1)
        shot("88-the-letter-answered")
        goes(to: "What name should the painter put on it?")
        try tap(XCTUnwrap(topmost(Self.keys), "the Board's question has no choices"))
        XCTAssertTrue(pollUntil(timeout: 15) { data.answers.count == 2 }, "his pick did not reach the Board")
        XCTAssertEqual(data.answers.last, ["path": "/api/v1/tasks/task-boats/board/choices/c-name", "said": "tern"])
        XCTAssertTrue(chose("Marsh Tern", on: D.openQuestion), "no row says what he chose")
        rest(1)
        shot("89-the-board-answered")
    }

    // MARK: - Acknowledged, with nothing chosen

    /// Acknowledge on a question greys it where it stands and can be taken back; left alone it goes, naming the question and no option.
    func testADecisionIsAcknowledgedTakenBackAndAcknowledgedAgain() throws {
        let data = WalkData(light: true, acks: true)
        try launch(data, push: D.counter)
        rest(2)
        goes(to: "Which top should I order for the kitchen counter?")
        let key = el(D.counter, "org.thread.decision.ack"), undo = el(D.counter, "org.thread.ackUndo")
        XCTAssertTrue(key.waitForExistence(timeout: 10) && key.isHittable, "the question has no Acknowledge")
        shot("90-a-question-to-acknowledge")
        let before = reads()
        key.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "nothing takes it back")
        XCTAssertTrue(acknowledged(D.counter), "it does not say what he did")
        same(before, reads(), "acknowledged")
        shot("91-acknowledged-with-undo")
        undo.tap()
        XCTAssertTrue(key.waitForExistence(timeout: 5), "the question does not wait again")
        same(before, reads(), "taken back")
        rest(12)
        XCTAssertTrue(data.sends.isEmpty, "taken back, it went: \(data.sends)")
        XCTAssertFalse(acknowledged(D.counter, within: 1))

        // A quick double tap: the second lands on the Undo that came there, and takes nothing back.
        key.doubleTap()
        XCTAssertTrue(pollUntil(timeout: 20) { data.sends.count == 1 }, "it did not go")
        let sent = data.sends[0]
        XCTAssertTrue((sent["text"] as? String)?.hasPrefix("I acknowledged this question and closed it without choosing.") == true, "\(sent)")
        XCTAssertNotNil(sent["threadAsk"], "it names no question")
        XCTAssertNil(sent["threadPick"])
        XCTAssertNil(sent["threadRe"])
        XCTAssertTrue(pollUntil(timeout: 10) { !undo.exists }, "Undo stands after it went")
        rest(2)
        XCTAssertTrue(acknowledged(D.counter), "the card does not say it is acknowledged")
        XCTAssertFalse(key.exists, "it asks again")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'closed it without choosing'")).firstMatch.exists, "its words are drawn")
        // An option keeps room for "Chose ..." under what it shows, so only the row itself tells how it reads.
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Chose ' OR (identifier BEGINSWITH 'org.thread.option' AND isSelected == true)")).firstMatch.exists, "an option reads as chosen")
        same(before, reads(), "sent")
        shot("92-acknowledged")
    }

    private func acknowledged(_ card: String, within: TimeInterval = 5) -> Bool {
        element(card).descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.box.status' AND label CONTAINS 'Acknowledged'")).firstMatch.waitForExistence(timeout: within)
    }

    // MARK: - Nothing waits

    /// All there is was put aside: the top of the page says that nothing is for him, never that someone is at work on it.
    func testWithOnlySnoozedBelowNobodyIsSaidToBeAtWork() throws {
        let data = WalkData(light: true, snoozed: true)
        try launch(data, push: D.bike)
        XCTAssertTrue(says("org.threads.count", "Threads"), "it says \(count)")
        XCTAssertTrue(el("org.threads.fold.waiting").waitForExistence(timeout: 15), "nothing is snoozed")
        XCTAssertFalse(el("org.threads.fold.working").exists, "something is under way")
        rest(2)
        shot("86-only-snoozed")
        func top() -> String { ((try? app.snapshot())?.allNodes ?? []).filter { $0.identifier == "org.threads.empty" }.map(\.label).joined(separator: " ") }
        XCTAssertTrue(pollUntil(timeout: 8) { top().contains("Nothing for you now") }, "the top says: \(top())")
        XCTAssertFalse(top().contains("is on the ones below"), "the top says: \(top())")
    }
}
