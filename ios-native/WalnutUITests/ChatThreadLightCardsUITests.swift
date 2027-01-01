import XCTest

/// The new look of the chat's thread cards (`threads_light_card`), on the fixture of `ChatThreadCardsUITests`: an answer greys where
/// it stands and nothing moves, what the user is through with is one line, the user's words stand on the card, a question is one list.
extension ChatThreadCardsUITests {
    private func startLight(asks: Bool = false) throws -> (app: XCUIApplication, hose: XCUIElement, bulbs: XCUIElement) {
        state.light = true
        state.asks = asks
        try startFixture()
        let app = try openChat()
        XCTAssertTrue(words(app, Self.hoseWords).waitForExistence(timeout: 30), "the reply is not in the chat")
        pickCards(app)
        let hose = part(app, "title", of: Self.hoseID), bulbs = part(app, "title", of: Self.bulbsID)
        // With its choices the card is taller, and its name stands above the screen: a list draws no row there.
        XCTAssertTrue((asks ? part(app, "option", of: Self.hoseID, "o2") : hose).waitForExistence(timeout: 20), "the hose's part is no card")
        XCTAssertTrue(bulbs.isThere(within: 20), "the bulbs' part is no card")
        return (app, hose, bulbs)
    }

    /// A part of the card of thread `id`, whose name goes on with the answer it is: two cards of one thread have their own.
    private func part(_ app: XCUIApplication, _ name: String, of id: String, _ end: String = "") -> XCUIElement {
        // No text ends with an empty one, by NSPredicate.
        let all = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.card.\(name).\(id)."))
        return (end.isEmpty ? all : all.matching(NSPredicate(format: "identifier ENDSWITH %@", end))).firstMatch
    }

    private func holds(_ app: XCUIApplication, _ words: String) -> Bool {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists
    }

    /// Where the words under a card stand, to tell that a press moved nothing.
    private func top(_ app: XCUIApplication, _ text: String) -> CGFloat { words(app, text).frame.minY }

    func testInTheNewLookAnAnswerGreysWhereItStandsAndFoldsIntoOneLine() throws {
        let first = try startLight(), hose = first.hose
        var app = first.app
        XCTAssertEqual(settledLabel(hose, "Not read, The longer of the two, Garden hose"), "Not read, The longer of the two, Garden hose")
        for word in ["Needs you", "Choose one", "Update"] { XCTAssertFalse(holds(app, word), "a card says \(word)") }
        // His question stands on the card: the message above the reply says another.
        XCTAssertTrue(part(app, "asked", of: Self.hoseID).exists, "the card does not show what it answers")
        let ack = part(app, "ack", of: Self.bulbsID), undo = part(app, "undo", of: Self.bulbsID)
        let did = part(app, "did", of: Self.bulbsID)
        XCTAssertTrue(ack.isThere(within: 10), "the bulbs card has no Acknowledge")
        XCTAssertTrue(bringIntoSight(app, ack), "the bulbs card's Acknowledge is not in sight")
        waitStill(ack)
        shot(app, "20-new-look")

        // A press greys it where it stands: nothing over or under it moves.
        let over = top(app, Self.bulbWords), under = top(app, Self.lastWords)
        ack.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "the acknowledged card has no Undo")
        XCTAssertTrue(did.waitForExistence(timeout: 5), "the card does not say that it is acknowledged")
        XCTAssertEqual(top(app, Self.bulbWords), over, accuracy: 0.5, "the press moved the card")
        XCTAssertEqual(top(app, Self.lastWords), under, accuracy: 0.5, "the press moved what is under the card")
        shot(app, "21-new-look-acknowledged")
        undo.tap()
        XCTAssertTrue(ack.waitForExistence(timeout: 15), "the card did not come back to him")
        XCTAssertEqual(top(app, Self.lastWords), under, accuracy: 0.5, "the Undo moved what is under the card")

        // A tap on Acknowledged folds it at once, and one on the line shows it again.
        ack.tap()
        XCTAssertTrue(did.waitForExistence(timeout: 15), "the card does not say that it is acknowledged")
        did.tap()
        let line = element(app, "chat.acks")
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the card did not fold")
        XCTAssertFalse(words(app, Self.bulbWords).exists, "the folded card still shows its words")
        shot(app, "22-new-look-folded")
        XCTAssertTrue(bringIntoSight(app, line), "the line is not in sight")
        line.tap()
        XCTAssertTrue(words(app, Self.bulbWords).waitForExistence(timeout: 10), "the line did not open")
        shot(app, "23-new-look-opened")

        // The other too, then he comes back: both are one line.
        let other = part(app, "ack", of: Self.hoseID)
        XCTAssertTrue(bringIntoSight(app, other), "the hose card's Acknowledge is not in sight")
        other.tap()
        XCTAssertTrue(poll { self.state.read["tm-c50101"] == Self.answered }, "Acknowledge did not read the answer the card draws")
        app.terminate()
        app = try openChat(again: true)
        XCTAssertTrue(element(app, "chat.acks").waitForExistence(timeout: 30), "nothing is folded at the next visit")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "chat.acks").count, 1, "two in a row are not one line")
        XCTAssertFalse(words(app, Self.hoseWords).exists || words(app, Self.bulbWords).exists, "a folded card still shows its words")
        XCTAssertTrue(words(app, Self.lastWords).waitForExistence(timeout: 10), "the reply's own words went with its cards")
        shot(app, "24-new-look-next-visit")
    }

    func testInTheNewLookHisWordsStandOnTheCardHeWroteThemOn() throws {
        let (app, _, _) = try startLight()
        let stand = part(app, "reply", of: Self.hoseID)
        XCTAssertTrue(bringIntoSight(app, stand), "the hose card's box is not in sight")
        stand.tap()
        let input = part(app, "box", of: Self.hoseID, "input")
        XCTAssertTrue(input.waitForExistence(timeout: 10), "the box did not open")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 10), "no keyboard for the card's box")
        input.typeWhole("Is it the longer of the two?")
        let send = part(app, "box", of: Self.hoseID, "send")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "the card's box has no Send")
        XCTAssertTrue(bringIntoSight(app, send, avoiding: input), "Send is not in sight above the keyboard (top \(keyboardTop(app) ?? -1))")
        shot(app, "25-new-look-writing")
        send.tap()
        XCTAssertTrue(poll { self.state.sends.count == 1 }, "the card's words were not sent")
        XCTAssertEqual(state.sends.first?["threadRe"] as? String, "tm-c50101")
        XCTAssertTrue(input.waitForNonExistence(timeout: 15), "the box stayed open after his words went")
        let said = part(app, "said", of: Self.hoseID)
        XCTAssertTrue(said.waitForExistence(timeout: 15), "his words do not stand on the card")
        XCTAssertTrue(waitForLabelMatching(said) { $0.contains("Is it the longer of the two?") }, "other words stand on the card")
        shot(app, "26-new-look-written")
    }

    func testInTheNewLookAQuestionIsOneListAndAChoiceMovesNothing() throws {
        let (app, _, _) = try startLight(asks: true)
        let option = part(app, "option", of: Self.hoseID, "o2")
        XCTAssertTrue(option.waitForExistence(timeout: 15), "the question's choices are not on its card")
        XCTAssertTrue(bringIntoSight(app, option), "the choice is not in sight")
        waitStill(option)
        let own = part(app, "reply", of: Self.hoseID)
        XCTAssertEqual(own.frame.minY, option.frame.maxY, accuracy: 1.5, "his own answer is not the list's last row")
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@ AND NOT identifier ENDSWITH '.mic'", "chat.card.reply.\(Self.hoseID).")).count, 1, "a second box stands on the card")
        shot(app, "27-new-look-question")
        let place = option.frame.minY
        option.tap()
        // It can be taken back for ten seconds, and goes then.
        let undo = part(app, "undo", of: Self.hoseID)
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "his choice has no Undo")
        XCTAssertEqual(option.frame.minY, place, accuracy: 0.5, "his choice moved the list")
        undo.tap()
        XCTAssertTrue(undo.waitForNonExistence(timeout: 5), "the Undo stayed for a choice that is taken back")
        XCTAssertEqual(state.sends.count, 0, "taken back, it went")
        option.tap()
        XCTAssertTrue(pollUntil(timeout: 25) { self.state.sends.count == 1 }, "the choice was not sent")
        XCTAssertEqual(state.sends.first?["threadPick"] as? String, "Thirty metres")
        XCTAssertTrue((state.sends.first?["threadSaw"] as? String)?.contains("\nThirty metres") == true, "the choice does not say which question it was pressed under")
        XCTAssertTrue(part(app, "did", of: Self.hoseID).waitForExistence(timeout: 15), "the card does not say that he is through with it")
        XCTAssertEqual(option.frame.minY, place, accuracy: 0.5, "his choice moved the list")
        shot(app, "28-new-look-chosen")
    }
}
