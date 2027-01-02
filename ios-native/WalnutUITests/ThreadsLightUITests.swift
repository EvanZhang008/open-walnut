import XCTest

/// The lighter Threads page (experiment threads_light_card, `OrgLight`), walked by hand as he would, a picture at each step:
/// the keys of its bar take him through all that waits, a press moves nothing, what he handled folds by its word, words half typed
/// stay in their box, and what comes in while he reads or types moves nothing. The data is `WalkData`'s, invented; two
/// questions on one card are the real server's (`ThreadsLightDecisionsUITests.swift`).
final class ThreadsLightUITests: ThreadStagesUITestCase {
    typealias D = WalkData

    // MARK: - All that waits, one after another

    /// Threads as a sheet over the chat, turned on from the session's menu: with the keys of its bar and those of each reply
    /// he gets through every one that waits.
    func testTheKeysOfTheBarTakeHimThroughAllThatWaits() throws {
        let data = WalkData(light: true, only: false)
        try launch(data)
        menuRow("session.threads")
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(2)
        shot("01-opened")
        let first = data.waits
        XCTAssertEqual(count, "\(first.decide) to decide, \(first.read) to acknowledge", "the counts are not the server's")
        XCTAssertTrue(el("task.threads.done").isHittable, "the sheet has no way out")
        XCTAssertFalse(el("task.threads.off").exists, "Turn Off stands in the bar")
        for word in ["Needs you", "No reply yet", "Choose one", "Decided"] { XCTAssertFalse(app.staticTexts[word].exists, "a card says \(word)") }

        // Closed and opened again before he handled anything: the reply he was at stands where it stood.
        let left = reads()
        el("task.threads.done").tap()
        XCTAssertTrue(el("task.threads.sheet").waitForNonExistence(timeout: 10), "the X left the sheet up")
        menuRow("session.threads")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 20), "the page did not open again")
        rest(2)
        shot("02-opened-again")
        same(left, reads(), "opened again", by: 40)
        var step = 0
        while count != Self.quiet, step < 30 {
            step += 1
            let had = count, name = String(format: "%02d", step + 2), decides = el("org.threads.toDecide").exists
            press(decides ? "org.threads.toDecide" : "org.threads.toAcknowledge")
            rest(1.5)
            guard let key = nextKey(decides ? Self.answers : Self.acks) else { XCTFail("nothing to press at stop \(step): \(had)"); shot("\(name)-no-key"); break }
            let before = reads()
            if key.identifier == "org.thread.option.own" {
                write("Call it Wren", in: "org.thread.option.own", "\(name)-writing")
                press("org.thread.option.own.send")
            } else {
                tap(key)
                XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his press")
                rest(1)
                same(before, reads(), "pressed \(key.label)")
            }
            XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "\(had) stands on")
            shot("\(name)-handled")
        }
        XCTAssertEqual(count, Self.quiet, "something still waits after \(step) stops")
        // The last choices can be taken back for their seconds still.
        _ = pollUntil(timeout: 25) { data.waits.decide + data.waits.read == 0 }
        let over = data.waits
        XCTAssertEqual(over.decide + over.read, 0, "the server has some he never saw")
        shot("40-all-handled")
    }

    /// At the largest text size the bar is one of two rows at most, its keys are whole on the screen, and the list has the room.
    func testTheLargestTextLeavesThePageItsRoom() throws {
        try launch(WalkData(light: true), ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        shot("111-largest-text")
        func roomy(_ what: String) {
            let sees = pageBand()
            XCTAssertGreaterThan(sees.upperBound - sees.lowerBound, 200, "\(what): the bar leaves the list \(sees)")
            for key in ["org.threads.toDecide", "org.threads.toAcknowledge", "org.threads.look"] {
                let at = el(key).frame
                XCTAssertTrue(at.width > 0 && at.minX >= 0 && at.maxX <= app.frame.maxX, "\(what): \(key) is off the screen at \(at)")
            }
        }
        roomy("where it opens")
        press("org.threads.toAcknowledge")
        rest(2)
        shot("112-largest-text-the-next-one")
        roomy("at the next one")
        press("org.threads.toDecide")
        rest(2)
        shot("113-largest-text-a-question")
        roomy("at a question")
    }

    /// The page in dark, a picture of each kind of thing it draws: what waits, a long answer, one he handled, a question and his pick.
    func testThePageInDark() throws {
        let dark = ["-walnut.debug.dark", "YES"]
        try launch(WalkData(light: true), dark)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        shot("121-dark-where-it-opens")
        goes(to: D.essayTitle)
        shot("122-dark-a-long-answer")
        let ack = el(D.essay, "org.thread.box.ack")
        reach(ack)
        ack.tap()
        XCTAssertTrue(el(D.essay, "org.thread.ackUndo").waitForExistence(timeout: 5), "the press did nothing")
        rest(1)
        shot("123-dark-handled")
        UITestLaunch.terminate()

        try launch(WalkData(light: true, acks: true, threes: true), push: D.three, dark)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        shot("124-dark-three-questions")
        let three = element(D.three).buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND label BEGINSWITH 'Three'")).firstMatch
        reach(three)
        three.tap()
        rest(2)
        shot("125-dark-one-chosen")
    }

    // MARK: - A press and its Undo, what comes in, and the chat

    func testAPressMovesNothingAndItsLineFoldsAndOpens() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(3)
        shot("41-the-page-in-the-chat")
        XCTAssertFalse(el("task.threads.done").exists, "the page in the chat has a second way out")
        XCTAssertFalse(el("org.threads.news").exists, "nothing came yet, and a key says that something did")

        // A long answer says its start; its last words are there once he opened it.
        goes(to: D.essayTitle)
        shot("42-a-long-answer")
        XCTAssertFalse(app.staticTexts[D.essayEnd].firstMatch.exists, "a long answer stands whole")
        // Its own Acknowledge takes the first press, cut as it stands.
        let ack = el(D.essay, "org.thread.box.ack"), undo = el(D.essay, "org.thread.ackUndo"), cut = count
        reach(ack)
        ack.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "one press on the Acknowledge of a cut answer did nothing")
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != cut }, "the count did not take his press on a cut answer")
        XCTAssertFalse(app.staticTexts[D.essayEnd].firstMatch.exists, "his press opened the answer")
        rest(1)
        undo.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count == cut }, "Undo did not give the cut answer back")
        try tap(XCTUnwrap(topmost(["org.thread.box.full"]), "nothing says how much more there is"))
        rest(1)
        reach(ack)
        shot("43-its-end")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", D.essayEnd)).firstMatch.exists, "the answer is not whole")
        // Acknowledge, Undo, Acknowledge: nothing moves, and the count follows.
        let had = count, before = reads()
        ack.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his press")
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "no Undo at once")
        shot("44-acknowledged")
        same(before, reads(), "acknowledged")
        rest(1)
        undo.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count == had }, "Undo did not give it back")
        same(before, reads(), "undone")
        ack.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his second press")
        // The word beside it folds it now, and one line holds it.
        try tap(XCTUnwrap(topmost(["org.thread.acked"]), "nothing says it is acknowledged"))
        rest(1)
        shot("45-folded")
        let line = el(D.essay, "org.thread.boxes.earlier")
        XCTAssertTrue(line.waitForExistence(timeout: 5), "no line for what he handled")
        XCTAssertEqual(line.label, "Acknowledged")
        let sees = pageBand(), at = line.frame
        XCTAssertTrue(sees.contains(at.midY), "folding a tall answer took him away from it: its line is at \(at.midY), he sees \(sees)")
        opensAll(D.essay)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", D.essayEnd)).firstMatch.waitForExistence(timeout: 5), "the line opened nothing")
        shot("46-opened")
    }

    /// Replies and a card come in while he reads: the page stays, and one key goes to them. The three dots of a reply lead to his
    /// message in the chat.
    func testWhatComesInWaitsBehindItsKeyAndAReplyLeadsToTheChat() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(3)
        goes(to: D.boatTitle)
        let reading = reads(), now = count
        data.fileAnswersWhileHeTypes()
        data.fileNewCard()
        arrives(more: now)
        rest(2)
        same(reading, reads(), "a reply and a card came in")
        XCTAssertTrue(el("org.threads.news").waitForExistence(timeout: 5), "nothing says that something came")
        shot("47-more-came-in")
        press("org.threads.news")
        rest(2)
        shot("48-at-what-came")
        // His message, in the chat: the dots of a reply come with a tap on it.
        goes(to: "Two hinges or three for the door?")
        func under(_ id: String) -> XCUIElementSnapshot? {
            let band = pageBand()
            guard let all = (try? app.snapshot())?.allNodes, let his = all.first(where: { $0.label.contains("Two hinges or three for the door?") && !$0.frame.isEmpty && $0.children.isEmpty })?.frame else { return nil }
            return all.filter { $0.identifier == id && $0.frame.minY > his.maxY && $0.frame.maxY < band.upperBound }.min { $0.frame.minY < $1.frame.minY }
        }
        for _ in 0..<3 where under("org.thread.box.time") == nil { dragList(app, by: -140, in: pageBand()); rest(0.5) }
        try tap(XCTUnwrap(under("org.thread.box.time"), "no time under the answer to it"))
        rest(1)
        try tap(XCTUnwrap(under("org.thread.box.more"), "no three dots on the answer"))
        shot("49-three-dots-of-a-reply")
        let chat = app.buttons["Show in chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 5), "no Show in chat")
        XCTAssertTrue(app.buttons["Copy"].firstMatch.waitForExistence(timeout: 5), "no Copy")
        chat.tap()
        XCTAssertTrue(el("threadsOnly.chatBack").waitForExistence(timeout: 10), "the chat did not come up")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Two hinges or three for the door?'")).firstMatch.waitForExistence(timeout: 10),
                      "his message is not in sight")
        shot("50-his-message-in-the-chat")
    }

    // MARK: - Writing

    func testHalfTypedWordsStayInTheirBox() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(3)
        goes(to: D.bikeTitle)
        let box = el(D.bike, "org.thread.box.reply")
        reach(box)
        XCTAssertTrue(el(D.bike, "org.thread.box.reply.mic").exists, "no microphone in the box")
        shot("61-a-box")
        write("Ask for a chain that lasts", in: "org.thread.box.reply", "62-writing")
        // Words come in while he types: the field stands.
        let field = el("org.thread.box.reply.input").frame, now = count
        data.fileAnswersWhileHeTypes()
        arrives(more: now)
        rest(2)
        XCTAssertEqual(el("org.thread.box.reply.input").frame.maxY, field.maxY, accuracy: 1, "the field moved")
        shot("63-a-reply-came-in")
        // The chat and back: his words are in the same box.
        menuRow("session.onlyChat")
        press("threadsOnly.chatBack")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 10), "the page did not come back")
        rest(2)
        goes(to: D.bikeTitle)
        let kept = el(D.bike, "org.thread.box.reply")
        reach(kept)
        shot("64-his-words-after-the-chat")
        kept.tap()
        let input = el("org.thread.box.reply.input")
        XCTAssertTrue(waitForValueContaining(input, "Ask for a chain that lasts", timeout: 8), "his words are gone")
        let had = count
        press("org.thread.box.reply.send")
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "his reply did not handle it")
        rest(1)
        shot("65-replied")
        XCTAssertTrue(element(D.bike).descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.box.bubble' AND label CONTAINS 'Ask for a chain that lasts'")).firstMatch.exists, "his words do not stand in the Request")

        // His own answer is the last row of the choices; half typed, it stays there.
        goes(to: "What name should the painter put on it?", "Get the boat painted.")
        write("Wren", in: "org.thread.option.own", "66-his-own-answer")
        app.swipeDown()
        rest(1)
        XCTAssertTrue(el("org.thread.option.own").label.contains("Wren") || (el("org.thread.option.own.input").value as? String)?.contains("Wren") == true || app.staticTexts["Wren"].exists, "his answer is gone")
        shot("67-his-answer-kept")
        // A new Request, at the foot of a card of several.
        goes(to: "Two hinges or three for the door?")
        let foot = el(D.long, "org.thread.new")
        XCTAssertTrue(foot.isThere(within: 5), "no box for a new Request on a card of many")
        reach(foot)
        shot("68-the-foot")
        write("Hold the door open", in: "org.thread.new", "69-a-new-request")
        XCTAssertGreaterThan(el("org.thread.new.input").frame.width, app.frame.width * 0.4, "the key beside the box leaves his words no room")
        press("org.thread.new.send")
        XCTAssertTrue(pollUntil(timeout: 10) { data.sends.contains { $0["text"] as? String == "Hold the door open" } }, "it was not sent")
        rest(1)
        shot("70-sent")
    }

    // MARK: - A push, and a question put aside

    /// A push brings him to its thread, far down the page, and he stays there. Its question put aside alone greys where it
    /// stands, its choices with it, and comes back by its Undo: nothing moves.
    func testAPushLandsOnItsThreadAndAQuestionPutAsideMovesNothing() throws {
        let data = WalkData(light: true)
        try launch(data, push: D.bike)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        shot("71-from-a-push")
        headed("Bike repair", "from a push")
        // The three dots beside that heading are that card's.
        try tap(XCTUnwrap(dots(), "no three dots beside the heading"))
        XCTAssertTrue(app.buttons["In 1 hour"].firstMatch.waitForExistence(timeout: 5), "the three dots opened nothing")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap()
        rest(1)
        // The eye beside it is that card's too.
        try tap(XCTUnwrap(eye(), "no eye beside the heading"))
        XCTAssertTrue(pollUntil(timeout: 10) { data.watched == [D.bike] }, "the heading's eye watches \(data.watched)")
        rest(1)
        goes(to: "Which top should I order for the kitchen counter?")
        let had = count, before = reads()
        try tap(XCTUnwrap(topmost(["org.thread.box.time"]), "no time under the question"))
        rest(1)
        try tap(XCTUnwrap(topmost(["org.thread.box.more"]), "no three dots on the question"))
        let hour = app.buttons["In 1 hour"].firstMatch
        XCTAssertTrue(hour.waitForExistence(timeout: 5), "a question cannot be put aside")
        shot("72-snooze-this-reply")
        hour.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his snooze")
        rest(1)
        shot("73-a-question-put-aside")
        // By its width: its row is as tall as two lines either way.
        XCTAssertGreaterThan(topmost(["org.thread.box.time"])?.frame.width ?? 0, 42, "its time stands on two lines")
        same(before, reads(), "put aside")
        XCTAssertTrue(element(D.counter).descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Snoozed until'")).firstMatch.exists, "it does not say until when")
        try tap(XCTUnwrap(topmost(["org.thread.ackUndo"]), "no Undo on the question he put aside"))
        XCTAssertTrue(pollUntil(timeout: 10) { self.count == had }, "Undo did not give it back")
        rest(1)
        same(before, reads(), "taken back")
        shot("74-taken-back")
    }

    // MARK: - The groups, and the three dots of a card

    func testTheGroupsAreRowsThatOpenAndACardKeepsWhatItCanDo() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(3)
        try tap(XCTUnwrap(topmost(["org.thread.more"]), "no three dots on the card"))
        XCTAssertTrue(app.buttons["In 1 hour"].firstMatch.waitForExistence(timeout: 5), "the card cannot be put aside")
        shot("91-three-dots-of-a-card")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap()
        rest(1)
        // The groups are under the last of the cards.
        goes(to: D.bikeTitle)
        let head = el("org.threads.fold.working")
        XCTAssertTrue(head.isThere(within: 5), "no group for the work under way")
        reach(head)
        let row = el("org.thread.row")
        if !row.exists { head.tap(); rest(1) }
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the group opened no rows")
        shot("92-wip")
        reach(row)
        let was = row.frame.minY, rows = app.descendants(matching: .any).matching(identifier: "org.thread.row").count
        row.tap()
        rest(1)
        shot("93-a-row-opened")
        // The card stands where its row was, in the row's place.
        let fold = el("org.thread.fold")
        XCTAssertTrue(fold.waitForExistence(timeout: 5), "no key folds the card he opened")
        XCTAssertEqual(fold.frame.midY, was + 22, accuracy: 24, "the card is not where its row was")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "org.thread.row").count, rows - 1, "its row stands over it too")
        fold.tap()
        rest(1)
        XCTAssertEqual(el("org.thread.row").frame.minY, was, accuracy: 2, "folded, the row is not where it was")
    }

    /// What he handled at any time is his to read again, from the three dots of its answer, and it stays where it stands.
    func testWhatHeHandledIsHisToReadAgain() throws {
        let data = WalkData(light: true)
        try launch(data, push: D.long)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        let line = el(D.long, "org.thread.boxes.earlier")
        reach(line)
        // A line for each Request in it; one press opens that one, its name where it was, and folds it again.
        line.tap()
        rest(1)
        func lines() -> [XCUIElementSnapshot] { (try? app.snapshot())?.first(id: "org.thread.\(D.long)")?.allNodes.filter { $0.identifier == "org.thread.handled.one" } ?? [] }
        func bodies() -> Int { (try? app.snapshot())?.first(id: "org.thread.\(D.long)")?.allNodes.filter { $0.identifier == "org.thread.request" }.count ?? 0 }
        let each = lines(), before = bodies(), one = try XCTUnwrap(each.first, "the line opened no lines")
        XCTAssertGreaterThan(each.count, 2, "not a line for each")
        XCTAssertTrue(each.allSatisfy { $0.frame.height < 60 }, "\(each.map(\.frame))")
        XCTAssertTrue(pageBand().contains(one.frame.midY), "its first line is out of sight")
        shot("94-a-line-for-each")
        tap(one)
        rest(1)
        XCTAssertEqual(bodies(), before + 1, "one press opened not one")
        XCTAssertEqual(try XCTUnwrap(lines().first).frame.minY, one.frame.minY, accuracy: 2, "its name moved as it opened")
        shot("95-one-of-them-open")
        try tap(XCTUnwrap(lines().first))
        rest(1)
        XCTAssertEqual(bodies(), before, "its name did not fold it")
        let all = el(D.long, "org.thread.handled.all")
        XCTAssertEqual(all.label, "Expand all")
        all.tap()
        rest(1)
        let words = element(D.long).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'The slab is level and dry'")).firstMatch
        reach(words)
        shot("97-a-handled-answer")
        let had = count, foot = words.frame.maxY
        func under(_ id: String) -> XCUIElementSnapshot? {
            (try? app.snapshot())?.allNodes.filter { $0.identifier == id && $0.frame.minY > foot - 30 }.min { $0.frame.minY < $1.frame.minY }
        }
        try tap(XCTUnwrap(under("org.thread.box.time"), "no time under it"))
        rest(1)
        try tap(XCTUnwrap(under("org.thread.box.more"), "no three dots on it"))
        let unread = app.buttons["Mark unread"].firstMatch
        XCTAssertTrue(unread.waitForExistence(timeout: 5), "no Mark unread")
        shot("98-mark-unread")
        let stood = words.frame.minY
        unread.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take it back: \(had)")
        rest(1)
        XCTAssertEqual(words.frame.minY, stood, accuracy: 6, "it did not stay where he read it")
        XCTAssertNotNil(under("org.thread.box.ack"), "it has no Acknowledge")
        shot("99-unread-again")
    }

    /// An answer that asks three things has three questions, each with its own choices, and a pick ends one of them. A card its agent
    /// closed says by whom and why, and what was unread then is not called acknowledged.
    func testThreeQuestionsOfOneAnswerAndACardItsAgentClosed() throws {
        let data = WalkData(light: true, acks: true, threes: true)
        try launch(data, push: D.three)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(4)
        shot("101-three-questions")
        func choices() -> [String] {
            (try? app.snapshot())?.allNodes.filter { $0.identifier.hasPrefix("org.thread.option.") && !$0.identifier.contains(".own") && $0.isEnabled }.map(\.label) ?? []
        }
        let all = choices()
        for one in ["Red", "Blue", "Two", "Three", "Four", "Grey", "White"] { XCTAssertEqual(all.filter { $0.hasPrefix(one) }.count, 1, "\(one) in \(all)") }
        XCTAssertEqual(all.count, 7, "\(all)")
        let three = element(D.three).buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND label BEGINSWITH 'Three'")).firstMatch
        reach(three)
        three.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { let now = choices(); return now.contains { $0.hasPrefix("Red") } && now.contains { $0.hasPrefix("White") } && !now.contains { $0.hasPrefix("Three") } },
                      "the pick ended another question than its own: \(choices())")
        shot("102-one-of-three-chosen")
        UITestLaunch.terminate()

        try launch(WalkData(light: true, acks: true, threes: true), push: D.closedByAgent)
        let why = el(D.closedByAgent, "org.thread.closedWhy")
        XCTAssertTrue(why.isThere(within: 45), "the closed card does not say why")
        XCTAssertEqual(why.label, "Dropped by AI: \(D.closedReason)")
        rest(4)
        shot("103-closed-by-its-agent")
        let past = el(D.closedByAgent, "org.thread.boxes.earlier")
        if past.exists { opensAll(D.closedByAgent) }
        let card = try XCTUnwrap((try? app.snapshot())?.first(id: "org.thread.\(D.closedByAgent)"))
        let unread = try XCTUnwrap(card.allNodes.first { $0.identifier == "org.thread.box.text" && $0.label.contains("Two are missing") }?.frame, "what he had not read is not in sight")
        XCTAssertFalse(card.allNodes.contains { $0.identifier == "org.thread.box.status" && $0.frame.minY > unread.minY }, "it reads as acknowledged")
        XCTAssertEqual(card.allNodes.filter { $0.children.isEmpty && $0.label.contains("Dropped") }.count, 1, "who closed it stands twice")
        XCTAssertFalse(card.allNodes.contains { $0.identifier == "org.thread.box.ack" }, "a closed card asks for his Acknowledge")
        shot("104-closed-and-opened")
    }

    /// The eye beside a card's title puts the thread in the bar's list; news lights the bar's eye; a row opens the whole card and the dot goes.
    func testTheEyeWatchesAndTheBarTakesHimToWhatIsNew() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").isThere(within: 30), "the page did not open")
        rest(3)
        XCTAssertFalse(el("org.threads.watched").exists, "an eye in the bar with nothing watched")
        goes(to: D.boatTitle)
        let was = reads()
        try tap(XCTUnwrap(eye(), "no eye by the title"))
        let bar = el("org.threads.watched")
        XCTAssertTrue(bar.waitForExistence(timeout: 8), "the bar has no eye for what he watches")
        XCTAssertEqual(data.watched, [D.boat], "the eye of another card")
        XCTAssertEqual(bar.label, "1 watched")
        same(was, reads(), "watched")
        shot("94-watched")
        // Written on it for him: the dot, and nothing moves.
        data.newsOnWatched(D.boat, "The oars are in the shed")
        var told = Date.distantPast
        XCTAssertTrue(pollUntil(timeout: 20) {
            if Date().timeIntervalSince(told) > 3 {
                _ = self.fixture?.publishEvent("threads-changed", data: ["task_id": D.taskID])
                told = Date()
            }
            return bar.label == "1 watched, new"
        }, "news did not light the eye")
        shot("95-news")
        goes(to: D.bikeTitle)
        bar.tap()
        let row = el("org.threads.watched.row")
        XCTAssertTrue(row.waitForExistence(timeout: 5), "no list of what he watches")
        XCTAssertEqual(row.value as? String, "New")
        shot("96-the-watched-list")
        row.tap()
        XCTAssertTrue(el("org.threads.watched.list").waitForNonExistence(timeout: 5), "the list stayed")
        XCTAssertTrue(pollUntil(timeout: 10) { bar.label == "1 watched" }, "opened, its dot is still lit")
        rest(1.5)
        headed("Paper-boat race in June", "opened from the list")
        shot("97-its-card")
    }

    /// The eye in the pinned heading, which stands above the band `topmost` reads.
    private func eye() -> XCUIElementSnapshot? {
        guard let root = try? app.snapshot(), let bar = root.first(id: "org.threads.count")?.frame.maxY else { return nil }
        return root.allNodes.filter { $0.identifier == "org.thread.watch" && $0.frame.midY > bar }.min { $0.frame.minY < $1.frame.minY }
    }

    // MARK: - Steps

    static let quiet = "Nothing needs you"
    static let acks = ["org.thread.box.ack", "org.thread.ack"]
    static let answers = ["org.thread.option.", "org.thread.approval.approve"]
    static let keys = answers + acks

    /// The first of `keys` in sight; the row for his own answer only where a question offers nothing else.
    private func nextKey(_ keys: [String]) -> XCUIElementSnapshot? { topmost(keys) ?? topmost(["org.thread.option.own"]) }

    func el(_ card: String, _ id: String) -> XCUIElement { element(card).descendants(matching: .any).matching(identifier: id).firstMatch }
    /// What the bar says waits: "1 to decide, 2 to acknowledge".
    var count: String { ["org.threads.toDecide", "org.threads.toAcknowledge", "org.threads.quiet"].compactMap { readOnce(el($0))?.label }.joined(separator: ", ") }

    /// Opens the line of what he is through with on `card`, and each Request in it, where there is more than one.
    func opensAll(_ card: String) {
        el(card, "org.thread.boxes.earlier").tap()
        rest(1)
        let all = el(card, "org.thread.handled.all")
        if all.exists { all.tap(); rest(1) }
    }

    func menuRow(_ id: String) {
        press("session.menu")
        let row = app.buttons[id].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the menu has no \(id)")
        row.tap()
    }

    /// Where the page shows, between its bar with the pinned heading and its end.
    func pageBand() -> ClosedRange<CGFloat> {
        let list = listBand(app), root = try? app.snapshot()
        let top = [root?.first(id: "org.threads.count")?.frame.maxY, root?.first(id: "org.threads.pinned")?.frame.maxY].compactMap { $0 }.max() ?? list.lowerBound
        return (top + 8)...max(top + 9, list.upperBound - 8)
    }

    /// The heading under the bar is `title`'s: pinned, or the card's own title in its place.
    func headed(_ title: String, _ when: String) {
        let pinned = readOnce(el("org.threads.pinned"))?.label
        if pinned != nil, let root = try? app.snapshot(), let bar = root.first(id: "org.threads.count")?.frame, let head = root.first(id: "org.threads.pinned")?.frame {
            XCTAssertLessThan(head.minY, bar.maxY + 30, "\(when): the pinned heading lies over the page, not under the bar")
        }
        XCTAssertEqual(pinned ?? topmost(["org.thread.title"])?.label, title, "\(when): the heading is another card's")
    }

    /// The first element of the page in sight named by one of `ids` (with a dot at its end: all that begin with it): of the reply he is at.
    func topmost(_ ids: [String]) -> XCUIElementSnapshot? {
        let band = pageBand()
        return (try? app.snapshot())?.allNodes.filter { n in
            ids.contains { $0.hasSuffix(".") ? n.identifier.hasPrefix($0) : n.identifier == $0 } && (ids.contains(n.identifier) || !n.identifier.hasPrefix("org.thread.option.own")) && !n.frame.isEmpty
                && n.frame.midY > band.lowerBound && n.frame.midY < band.upperBound
        }.min { $0.frame.minY < $1.frame.minY }
    }

    func reach(_ target: XCUIElement) {
        scrollIntoSight(app, target, searches: 20, band: { self.pageBand() })
        XCTAssertTrue(target.exists && target.isHittable, "not under his finger: \(target)")
    }

    /// The words in sight and where each stands, each said once on the page.
    func reads() -> [String: CGFloat] {
        let band = pageBand()
        let nodes = ((try? app.snapshot())?.allNodes ?? []).filter {
            $0.elementType == .staticText && $0.label.count > 12 && $0.frame.minY > band.lowerBound && $0.frame.minY < band.upperBound
        }
        return Dictionary(grouping: nodes, by: \.label).filter { $0.value.count == 1 }.mapValues { $0[0].frame.minY }
    }

    func same(_ before: [String: CGFloat], _ after: [String: CGFloat], _ when: String, by most: CGFloat = 1.5) {
        let both = Set(before.keys).intersection(after.keys)
        XCTAssertFalse(both.isEmpty, "\(when): nothing he was reading is in sight: \(before.keys) then \(after.keys)")
        for words in both { XCTAssertEqual(after[words] ?? 0, before[words] ?? 0, accuracy: most, "\(when): \"\(words)\" moved") }
    }

    /// Goes to the reply named by one of `names`, by the keys of the bar, or by his finger where none stops at it.
    func goes(to names: String...) {
        func isHere(_ band: ClosedRange<CGFloat>) -> Bool {
            (try? app.snapshot())?.allNodes.contains { n in n.elementType == .staticText && n.frame.midY > band.lowerBound && n.frame.midY < band.upperBound && names.contains { n.label.contains($0) } } == true
        }
        let band = pageBand()
        if isHere(band) { return }
        // Read once: the bar and the message box stay where they are, and a heading is pinned from the first press on.
        let under = (readOnce(el("org.threads.count"))?.frame.maxY).map { max(band.lowerBound, $0 + 52) } ?? band.lowerBound
        for key in ["org.threads.toDecide", "org.threads.toAcknowledge"] {
            // Once round all it counts, and no more.
            guard let n = readOnce(el(key)).flatMap({ Int($0.label.prefix { $0.isNumber }) }) else { continue }
            for _ in 0...n {
                press(key)
                rest(1.2)
                if isHere(under...max(under + 1, band.upperBound)) { return }
            }
        }
        let named = NSCompoundPredicate(orPredicateWithSubpredicates: names.map { NSPredicate(format: "label CONTAINS %@", $0) })
        reach(app.staticTexts.matching(named).firstMatch)
        rest(1)
    }

    /// Types `words` in the box `id` in sight.
    func write(_ words: String, in id: String, _ what: String) {
        let input = el("\(id).input")
        if !input.exists { if let box = topmost([id]) { tap(box) } else { XCTFail("no box \(id) in sight") } }
        XCTAssertTrue(input.waitForExistence(timeout: 8), "the box did not open")
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { input.tap() }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8), "no keyboard")
        app.typeText(words)
        XCTAssertTrue(waitForValueContaining(input, words, timeout: 10), "his words are not in the field")
        shot(what)
    }

    /// The server says the threads changed, till the count is another than `was`.
    func arrives(more was: String) {
        var told = Date.distantPast
        XCTAssertTrue(pollUntil(timeout: 20) {
            if Date().timeIntervalSince(told) > 3 {
                _ = fixture?.publishEvent("threads-changed", data: ["task_id": D.taskID])
                told = Date()
            }
            return count != was
        }, "what came in is not counted")
    }
}
