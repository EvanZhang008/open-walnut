import XCTest

/// What he sees on the phone of a decision he has not made while other words come on its card, and of one he answered
/// that stands in a second place. The threads are the real server's own answers at each moment, word for word
/// (`ThreadDecisionStages`, made by tests/e2e/phone-decision-stages.test.ts; invented garden data): the page is open as
/// one moment follows the other, then the app is ended and opened again. A full-screen picture a moment.
final class ThreadDecisionStaysUITests: ThreadStagesUITestCase {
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
}
