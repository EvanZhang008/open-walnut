import XCTest

/// A card that waits on him for words he has not read (`ThreadDecisionStages` 5 and 6, the real server's answers): every
/// one of them stands on it with its own Acknowledge, also when he read a newer one first, and "Needs you" never stands
/// on a card with nothing to press. 2026-12-27: the web's short cards drew the newest answer alone, and it was read.
final class ThreadReadKeyUITests: ThreadStagesUITestCase {
    func testThreeAnswersToOneQuestionTheNewestReadFirst() throws {
        let two = "Two rows of beans fit", three = "Three rows fit if the path moves", seed = "The seed for three rows is 12"
        let data = try Served("5"), card = try data.card("reads")
        try open(data, on: card)
        shot("5-1-three-unread")
        asksToRead([two, three, seed], on: card, data, "three unread")
        acknowledge(seed, named: "B3", on: card, data, to: "the-newest-acknowledged")
        shot("5-2-the-newest-acknowledged")
        asksToRead([two, three], on: card, data, "the newest acknowledged")
        try reopen(data, on: card)
        shot("5-3-reopened")
        asksToRead([two, three], on: card, data, "opened again")
        acknowledge(two, named: "B1", on: card, data, to: "one-left")
        shot("5-4-one-left")
        asksToRead([three], on: card, data, "one left")
        acknowledge(three, named: "B2", on: card, data, to: "all-acknowledged")
        shot("5-5-all-acknowledged")
        try hasReadAll(on: card, data, "5-6-reopened")
    }

    func testAnUpdateOlderThanWhatHeRead() throws {
        let net = "The net for the beans is ordered", poles = "The poles are in"
        let data = try Served("6"), card = try data.card("reads")
        try open(data, on: card)
        shot("6-1-two-unread")
        asksToRead([net, poles], on: card, data, "two unread")
        acknowledge(poles, named: "A3", on: card, data, to: "only-the-older-update")
        shot("6-2-only-the-older-update")
        asksToRead([net], on: card, data, "only the older update")
        try reopen(data, on: card)
        shot("6-3-reopened")
        asksToRead([net], on: card, data, "opened again")
        acknowledge(net, named: "A2", on: card, data, to: "all-acknowledged")
        shot("6-4-all-acknowledged")
        try hasReadAll(on: card, data, "6-5-reopened")
    }

    /// The task wrote only how the work goes, nothing he is to read; then its answer.
    func testALineOfProgressDoesNotAskForHim() throws {
        let reach = "The poles reach the top wire"
        let data = try Served("7"), card = try data.card("reads")
        try open(data, on: card)
        shot("7-1-only-progress")
        asksNothing(card, data, "only progress")
        try reopen(data, on: card)
        shot("7-2-only-progress-reopened")
        asksNothing(card, data, "only progress, opened again")
        moves(data, to: "answered")
        shot("7-3-answered")
        asksToRead([reach], on: card, data, "answered")
        try reopen(data, on: card)
        shot("7-4-answered-reopened")
        asksToRead([reach], on: card, data, "answered, opened again")
        acknowledge(reach, named: "B2", on: card, data, to: "all-acknowledged")
        shot("7-5-all-acknowledged")
        try hasReadAll(on: card, data, "7-6-reopened")
    }

    /// Its one message says what the line under its title says: the words stand in a box too, with their Acknowledge.
    func testACardWhoseLineIsAllItSays() throws {
        let nets = "The nets are in and hold"
        let data = try Served("8"), card = try data.card("reads")
        try open(data, on: card)
        shot("8-1-the-line-alone")
        asksToRead([nets], on: card, data, "the line alone")
        try reopen(data, on: card)
        shot("8-2-reopened")
        asksToRead([nets], on: card, data, "opened again")
        acknowledge(nets, named: "A1", on: card, data, to: "all-acknowledged")
        shot("8-3-all-acknowledged")
        try hasReadAll(on: card, data, "8-4-reopened")
    }

    /// Words of the task that no message of the list holds, as an older version stored them: a summary, with a message beside it that says one sentence of it.
    func testAnOlderVersionsSummary() throws {
        try readsOldWords("The tap of the water butt is changed", named: "description", case: "6-old-summary")
    }

    /// And a first post, on a card still at work.
    func testAnOlderVersionsFirstPost() throws {
        try readsOldWords("eleven kinds are past their year", named: "opener", case: "6-old-post")
    }

    /// The cards that ask a decision of him, and one that only reports: the same rule.
    func testNoCardAsksForHimWithNothingToPress() throws {
        for (name, card) in [("1a", "asks"), ("2a", "other"), ("2c", "above"), ("3", "asks")] {
            let data = try Served(name)
            try open(data, on: try data.card(card))
            everyNeedsYouHasAKey(data, name)
            UITestLaunch.terminate()
            fixture?.stop()
        }
    }

    // MARK: - Steps

    /// The card does not call him, and has nothing to press for it.
    private func asksNothing(_ card: String, _ data: Served, _ when: String) {
        everyNeedsYouHasAKey(data, when)
        XCTAssertTrue(toCard(card), "\(when): the card is not on the page")
        let status = element(card).descendants(matching: .any).matching(identifier: "org.thread.status").firstMatch
        XCTAssertTrue(status.exists, "\(when): the card says nothing of where it stands")
        XCTAssertNotEqual(status.label, "Needs you", "\(when): it asks for him with nothing to read")
        XCTAssertEqual(acknowledges(on: card).count, 0, "\(when): an Acknowledge on a card that has nothing for him")
    }

    private func readsOldWords(_ words: String, named: String, case name: String) throws {
        let data = try Served(name), card = try data.card("reads")
        try open(data, on: card)
        shot("\(name)-1-unread")
        asksToRead([words], on: card, data, "unread")
        acknowledge(words, named: named, on: card, data, to: "all-acknowledged")
        shot("\(name)-2-all-acknowledged")
        try hasReadAll(on: card, data, "\(name)-3-reopened")
    }

    /// `words` are all he has to read there: each on the card, with one Acknowledge apiece.
    private func asksToRead(_ words: [String], on card: String, _ data: Served, _ when: String) {
        everyNeedsYouHasAKey(data, when)
        for one in words { XCTAssertTrue(says(one, on: card), "\(when): he is to read this and it is not on the card: \(one)") }
        XCTAssertEqual(acknowledges(on: card).count, words.count, "\(when): not one Acknowledge for each message he has not read")
    }

    /// He presses the Acknowledge under `words`, and the server's threads are those after it.
    private func acknowledge(_ words: String, named name: String, on card: String, _ data: Served, to stage: String) {
        guard let key = key(under: words, on: card), inSight(key) else { return XCTFail("no Acknowledge under his finger for: \(words)") }
        key.tap()
        XCTAssertTrue(pollUntil(timeout: 15) { data.isAt(stage) }, "his Acknowledge was not sent: \(words)")
        // The server's next answers were made with an Acknowledge of this very message.
        XCTAssertEqual(data.acknowledged, [name], words)
        moves(data, to: stage)
    }

    /// The first Acknowledge below the words, where they stand last: the line under the card's title may say them too, and
    /// the Reply beside each Acknowledge and the field at the foot of the card name them.
    private func key(under words: String, on card: String) -> XCUIElement? {
        let drawn = NSPredicate(format: "label CONTAINS %@ AND NOT (identifier IN {'org.thread.box.reply', 'org.thread.option.own'} OR identifier BEGINSWITH 'org.thread.followUp.')", words)
        let text = element(card).descendants(matching: .any).matching(drawn).allElementsBoundByIndex.map(\.frame).max { $0.minY < $1.minY }
        guard let text else { return nil }
        return acknowledges(on: card).allElementsBoundByIndex.filter { $0.frame.midY > text.midY }.min { $0.frame.midY < $1.frame.midY }
    }

    /// Nothing of the card asks for him, there and opened again.
    private func hasReadAll(on card: String, _ data: Served, _ picture: String) throws {
        XCTAssertEqual(acknowledges(on: card).count, 0, "what he acknowledged asks for it again")
        try reopen(data, on: card)
        shot(picture)
        asksNothing(card, data, "opened again, all read")
    }
}
