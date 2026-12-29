import XCTest

/// The lighter Threads page (experiment threads_phone_light, `OrgLight`), walked by hand as he would, a picture at each step:
/// it opens on the first reply that waits, one key takes him through all of them and past none, a press moves nothing, the
/// list goes anywhere, words half typed are kept, and what comes in while he reads or types moves nothing. The data is
/// `WalkData`'s, invented; two questions on one card are the real server's (`ThreadsLightDecisionsUITests.swift`).
final class ThreadsLightUITests: ThreadStagesUITestCase {
    typealias D = WalkData

    // MARK: - All that waits, one after another

    /// Threads as a sheet over the chat, turned on from the session's menu: it opens on the first reply that waits, and
    /// with its one key and the keys of each reply he gets through every one of them.
    func testItOpensOnTheFirstThatWaitsAndOneKeyTakesHimThroughAll() throws {
        let data = WalkData(light: true, only: false)
        try launch(data)
        menuRow("session.threads")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(2)
        shot("01-opened")
        let first = data.waits
        XCTAssertTrue(says("org.threads.count", "\(first.decide) to decide"), "the count is not the server's")
        XCTAssertTrue(el("task.threads.done").isHittable, "the sheet has no way out")
        XCTAssertFalse(el("task.threads.off").exists, "Turn Off stands in the bar")
        XCTAssertNotNil(topmost(Self.asking), "it did not open on a reply that waits")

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
        while count != "Threads", step < 24 {
            step += 1
            let had = count, name = String(format: "%02d", step + 2)
            let go = el("org.threads.go")
            if go.exists, go.isHittable {
                XCTAssertTrue(go.label.hasPrefix("Go to") || go.label.hasPrefix("See all"), "the key says \(go.label)")
                XCTAssertFalse(el("org.threads.next").exists, "two keys float at once")
                go.tap()
                rest(1.5)
                shot("\(name)-at-its-keys")
            }
            guard let key = topmost(Self.keys) else { XCTFail("nothing to press at stop \(step): \(had)"); shot("\(name)-no-key"); break }
            if key.identifier == "org.thread.option.own" {
                tap(key)
                write("Call it Wren", "\(name)-writing")
                press("org.thread.write.send")
                XCTAssertTrue(el("org.thread.write.input").waitForNonExistence(timeout: 10), "the sheet stayed up after Send")
            } else {
                let before = reads()
                tap(key)
                XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his press")
                rest(1)
                same(before, reads(), "pressed \(key.label)")
            }
            XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "\(had) stands on")
            shot("\(name)-handled")
            guard count != "Threads" else { break }
            XCTAssertFalse(el("org.threads.go").exists, "a handled reply asks him to its keys")
            press("org.threads.next")
            rest(1.5)
            XCTAssertNotNil(topmost(Self.asking) ?? (el("org.threads.go").exists ? topmost(Self.words) : nil), "Next went to nothing that waits")
        }
        XCTAssertEqual(count, "Threads", "something still waits after \(step) stops")
        XCTAssertFalse(el("org.threads.next").exists, "Next, with nothing left")
        let over = data.waits
        XCTAssertEqual(over.decide + over.read, 0, "the server has some he never saw")
        shot("30-all-handled")
    }

    // MARK: - The list, a press and its Undo, what comes in, and the chat

    func testTheListGoesAnywhereAndNothingMovesUnderHim() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(3)
        shot("41-the-page-in-the-chat")
        XCTAssertFalse(el("task.threads.done").exists, "the page in the chat has a second way out")

        // The list: to decide first; a second tap on the count closes it and changes nothing.
        let was = reads()
        press("org.threads.count")
        XCTAssertTrue(el("org.threads.list").waitForExistence(timeout: 5), "no list")
        shot("42-the-list")
        let root = try app.snapshot()
        let decide = root.allNodes.first { $0.label == "To decide" }?.frame.minY, read = root.allNodes.first { $0.label == "To acknowledge" }?.frame.minY
        XCTAssertNotNil(decide, "the list says nothing of what he decides")
        if let decide, let read { XCTAssertLessThan(decide, read, "what he decides is not first") }
        // It takes the height there is: to the end of the page when not all of it fits.
        if let list = root.first(id: "org.threads.list")?.frame, let more = root.first(id: "org.threads.list.more")?.frame {
            XCTAssertEqual(more.maxY, list.maxY, accuracy: 2, "what is left to show is not said at the list's end")
            XCTAssertGreaterThan(list.maxY, listBand(app).upperBound - 60, "the list ends far above the page's end")
        }
        press("org.threads.count")
        XCTAssertTrue(el("org.threads.list").waitForNonExistence(timeout: 5), "the count left the list up")
        same(was, reads(), "the list closed")

        // A row goes there: the long reply, shown whole, its key at the bottom.
        goes(to: D.essayTitle)
        shot("43-the-long-reply")
        XCTAssertTrue(el("org.threads.go").waitForExistence(timeout: 5), "no key to the end of a long reply")
        XCTAssertEqual(el("org.threads.go").label, "Go to Acknowledge")
        press("org.threads.go")
        rest(1.5)
        shot("44-its-end")
        XCTAssertTrue(app.staticTexts[D.essayEnd].firstMatch.exists, "the reply is not whole")
        // Acknowledge, Undo, Acknowledge: nothing moves, and the count follows.
        let had = count, before = reads()
        try tap(XCTUnwrap(topmost(["org.thread.box.ack"]), "no Acknowledge at its end"))
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his press")
        XCTAssertNotNil(topmost(["org.thread.ackUndo"]), "no Undo at once")
        shot("45-acknowledged")
        same(before, reads(), "acknowledged")
        try tap(XCTUnwrap(topmost(["org.thread.ackUndo"]), "no Undo where the keys were"))
        XCTAssertTrue(pollUntil(timeout: 10) { self.count == had }, "Undo did not give it back")
        same(before, reads(), "undone")
        shot("46-undone")
        try tap(XCTUnwrap(topmost(["org.thread.box.ack"]), "no Acknowledge after Undo"))
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his second press")
        // Replies and a card come in while he reads: the page stays.
        let reading = reads(), now = count
        data.fileAnswersWhileHeTypes()
        data.fileNewCard()
        arrives(more: now)
        rest(2)
        same(reading, reads(), "a reply and a card came in")
        shot("47-more-came-in")
        // His message, in the chat.
        goes(to: "Two hinges or three for the door?")
        try tap(XCTUnwrap(topmost(["org.thread.box.more"]), "no three dots on the reply"))
        shot("48-three-dots-of-a-reply")
        let chat = app.buttons["Show in chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 5), "no Show in chat")
        chat.tap()
        XCTAssertTrue(el("threadsOnly.chatBack").waitForExistence(timeout: 10), "the chat did not come up")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Two hinges or three for the door?'")).firstMatch.waitForExistence(timeout: 10),
                      "his message is not in sight")
        shot("49-his-message-in-the-chat")

        // Back: what he handled before is one line, and opens.
        press("threadsOnly.chatBack")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 10), "the page did not come back")
        rest(2)
        shot("50-back")
        let line = el(D.long, "org.thread.boxes.earlier")
        XCTAssertTrue(line.waitForExistence(timeout: 8), "no line for what he handled")
        XCTAssertTrue(waitForLabelMatching(line) { $0.hasSuffix("handled Requests") }, "it says \(line.label)")
        reach(line)
        line.tap()
        rest(1)
        let row = el(D.long, "org.thread.box.line")
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the line opened no rows")
        shot("51-handled-rows")
        reach(row)
        row.tap()
        rest(1)
        XCTAssertTrue(element(D.long).staticTexts.matching(NSPredicate(format: "label CONTAINS 'The slab is level and dry'")).firstMatch.waitForExistence(timeout: 5), "the row opened nothing")
        shot("52-a-handled-request")

        // The message box under the page, with the list open: he writes, and the list is gone.
        press("org.threads.count")
        XCTAssertTrue(el("org.threads.list").waitForExistence(timeout: 5), "no list")
        press("chat.composer")
        XCTAssertTrue(el("org.threads.list").waitForNonExistence(timeout: 5), "the list stayed over the page he writes under")
    }

    // MARK: - Writing

    func testHalfTypedWordsAreKeptAndNothingMovesUnderTheSheet() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(3)
        goes(to: D.bikeTitle)
        headed("Bike repair", "gone to by the list")
        XCTAssertFalse(el("org.threads.go").exists, "a key to keys that are all in sight")
        let page = reads()
        try tap(XCTUnwrap(topmost(["org.thread.box.reply"]), "no Reply"))
        write("Ask for a chain that lasts", "61-writing")
        XCTAssertEqual(el("org.thread.write.what").label, "Write a reply")
        // Words come in while he types: the field and the page stand. (The page under the sheet is not for a screen reader
        // meanwhile, so it is read before the sheet is up and after it is gone.)
        let field = el("org.thread.write.input").frame, now = count
        data.fileAnswersWhileHeTypes()
        arrives(more: now)
        rest(2)
        XCTAssertEqual(el("org.thread.write.input").frame.minY, field.minY, accuracy: 1, "the field moved")
        shot("62-a-reply-came-in")
        press("org.thread.write.close")
        XCTAssertTrue(el("org.thread.write.input").waitForNonExistence(timeout: 5), "Close left the sheet up")
        rest(1)
        same(page, reads(), "a reply came in while he typed")
        try holdsADraft("63-a-draft")
        // The chat and back: the draft, and its card, are there.
        menuRow("session.onlyChat")
        press("threadsOnly.chatBack")
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 10), "the page did not come back")
        rest(2)
        headed("Bike repair", "back from the chat")
        let draft = try holdsADraft("64-the-draft-after-the-chat")
        tap(draft)
        let input = el("org.thread.write.input")
        XCTAssertTrue(waitForValueContaining(input, "Ask for a chain that lasts", timeout: 8), "his words are gone")
        let had = count
        press("org.thread.write.send")
        XCTAssertTrue(input.waitForNonExistence(timeout: 10), "the sheet stayed up after Send")
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "his reply did not handle it")
        rest(1)
        shot("65-replied")
        XCTAssertTrue(element(D.bike).descendants(matching: .any).matching(NSPredicate(format: "identifier == 'org.thread.acked' AND label CONTAINS 'Ask for a chain that lasts'")).firstMatch.exists, "the reply does not say what he wrote on it")
        XCTAssertFalse(element(D.bike).descendants(matching: .any).matching(identifier: "org.thread.box.waiting").firstMatch.exists, "his words stand there a second time")

        // His own answer: the row keeps his words.
        goes(to: "Get the boat painted.", "What name should the painter put on it?")
        try tap(XCTUnwrap(topmost(["org.thread.option.own"]), "no row for his own answer"))
        write("Wren", "66-his-own-answer")
        press("org.thread.write.close")
        rest(1)
        let own = try XCTUnwrap(topmost(["org.thread.option.own"]), "his own answer's row is gone")
        XCTAssertTrue(own.label.contains("Draft: Wren"), "the row says \(own.label)")
        shot("67-his-answer-kept")
        // To the thread, at the foot of a card of several Requests (far up the page, where it is an empty space till he goes there).
        goes(to: "Two hinges or three for the door?")
        let foot = el(D.long, "org.thread.reply")
        XCTAssertTrue(foot.waitForExistence(timeout: 5), "no Reply to thread on a card of many Requests")
        reach(foot)
        foot.tap()
        write("Hold the door open", "68-to-the-thread")
        XCTAssertEqual(el("org.thread.write.what").label, "Reply to thread")
        press("org.thread.write.close")
        XCTAssertTrue(pollUntil(timeout: 5) { foot.label.hasPrefix("Draft to thread") }, "the foot says \(foot.label)")
        shot("69-draft-to-the-thread")
        // Sent, and its sheet closed before the server answers: that send closes nothing he opened since.
        fixture?.holdAnswers { method, path in method == "POST" && path.hasSuffix("/messages") }
        foot.tap()
        press("org.thread.write.send")
        press("org.thread.write.close")
        XCTAssertTrue(el("org.thread.write.input").waitForNonExistence(timeout: 5), "Close left the sheet up")
        goes(to: D.essayTitle)
        press("org.threads.go")
        rest(1.5)
        try tap(XCTUnwrap(topmost(["org.thread.box.reply"]), "no Reply on the long one"))
        write("Straw or bark", "70-writing-while-the-other-goes")
        fixture?.releaseHeld()
        rest(3)
        XCTAssertTrue(el("org.thread.write.input").exists, "the send that ended closed the sheet he writes in")
        XCTAssertTrue(waitForValueContaining(el("org.thread.write.input"), "Straw or bark", timeout: 3), "his words are gone")
        shot("70-still-writing")
    }

    // MARK: - A push, and a question put aside

    /// A push brings him to its thread, far down the page, and he stays there. Its question put aside alone greys where it
    /// stands, its choices with it, and comes back by its Undo: nothing moves.
    func testAPushLandsOnItsThreadAndAQuestionPutAsideMovesNothing() throws {
        let data = WalkData(light: true)
        try launch(data, push: D.bike)
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(4)
        shot("71-from-a-push")
        headed("Bike repair", "from a push")
        XCTAssertFalse(el("org.threads.go").exists, "a key to keys that are all in sight")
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
        try tap(XCTUnwrap(topmost(["org.thread.box.more"]), "no three dots on the question"))
        let hour = app.buttons["In 1 hour"].firstMatch
        XCTAssertTrue(hour.waitForExistence(timeout: 5), "a question cannot be put aside")
        shot("72-snooze-this-reply")
        hour.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.count != had }, "the count did not take his snooze")
        rest(1)
        shot("73-a-question-put-aside")
        XCTAssertFalse(el("org.threads.ended").exists, "the strip says again what the question says in sight")
        same(before, reads(), "put aside")
        XCTAssertTrue(element(D.counter).descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Snoozed until'")).firstMatch.exists, "it does not say until when")
        XCTAssertNil(topmost(["org.thread.option."]), "a second copy of the question still asks")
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
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(3)
        try tap(XCTUnwrap(topmost(["org.thread.more"]), "no three dots on the card"))
        XCTAssertTrue(app.buttons["In 1 hour"].firstMatch.waitForExistence(timeout: 5), "the card cannot be put aside")
        shot("91-three-dots-of-a-card")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap()
        rest(1)
        // What a Request is about stands under its title, whole.
        goes(to: D.boatTitle)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "identifier == 'org.thread.box.about' AND label == %@", D.boatAbout)).firstMatch.waitForExistence(timeout: 5), "nothing says what the Request is about")
        shot("90-a-request-and-its-line")
        // The groups are under the last of the cards.
        goes(to: D.bikeTitle)
        let head = el("org.threads.fold.working")
        XCTAssertTrue(head.waitForExistence(timeout: 5), "no group for the work under way")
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

    /// The eye beside a card's title puts the thread in the bar's list; news lights the bar's eye; a row opens the whole card and the dot goes.
    func testTheEyeWatchesAndTheBarTakesHimToWhatIsNew() throws {
        let data = WalkData(light: true)
        try launch(data)
        XCTAssertTrue(el("org.threads.count").waitForExistence(timeout: 30), "the page did not open")
        rest(3)
        XCTAssertFalse(el("org.threads.watched").exists, "an eye in the bar with nothing watched")
        goes(to: D.boatTitle)
        let was = reads(), stood = el("org.threads.count").frame
        try tap(XCTUnwrap(eye(), "no eye by the title"))
        let bar = el("org.threads.watched")
        XCTAssertTrue(bar.waitForExistence(timeout: 8), "the bar has no eye for what he watches")
        XCTAssertEqual(data.watched, [D.boat], "the eye of another card")
        XCTAssertEqual(bar.label, "1 watched")
        same(was, reads(), "watched")
        XCTAssertEqual(el("org.threads.count").frame.midX, stood.midX, accuracy: 1, "the count moved for the eye")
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
        headed("Boat trip in June", "opened from the list")
        shot("97-its-card")
    }

    /// The eye in the pinned heading, which stands above the band `topmost` reads.
    private func eye() -> XCUIElementSnapshot? {
        guard let root = try? app.snapshot(), let bar = root.first(id: "org.threads.count")?.frame.maxY else { return nil }
        return root.allNodes.filter { $0.identifier == "org.thread.watch" && $0.frame.midY > bar }.min { $0.frame.minY < $1.frame.minY }
    }

    // MARK: - Steps

    static let keys = ["org.thread.box.ack", "org.thread.ack", "org.thread.option."]
    static let asking = keys + ["org.thread.box.status"]
    static let words = ["org.thread.box.asks", "org.thread.box.bubble", "org.thread.box.text"]

    /// `push`: the thread the tapped notification names.
    func launch(_ data: WalkData, push: String = D.long) throws {
        fixture = try data.serve()
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(D.taskID) \(push)"])
        app.pairIfAsked(token)
        XCTAssertTrue(el("session.menu").waitForExistence(timeout: 45), "the task's chat did not open")
    }

    func el(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    func el(_ card: String, _ id: String) -> XCUIElement { element(card).descendants(matching: .any).matching(identifier: id).firstMatch }
    var count: String { readOnce(el("org.threads.count"))?.label ?? "" }
    func says(_ id: String, _ words: String) -> Bool { pollUntil(timeout: 8) { (readOnce(self.el(id))?.label ?? "").contains(words) } }

    func press(_ id: String) {
        let key = el(id)
        XCTAssertTrue(key.waitForExistence(timeout: 8), "not there: \(id)")
        key.tap()
    }

    func menuRow(_ id: String) {
        press("session.menu")
        let row = app.buttons[id].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the menu has no \(id)")
        row.tap()
    }

    /// Where the page shows, between its bar with the pinned heading and what floats over its end.
    func pageBand() -> ClosedRange<CGFloat> {
        let list = listBand(app), root = try? app.snapshot()
        let top = [root?.first(id: "org.threads.count")?.frame.maxY, root?.first(id: "org.threads.pinned")?.frame.maxY].compactMap { $0 }.max() ?? list.lowerBound
        let floats = ["org.threads.go", "org.threads.next", "org.threads.ended", "org.thread.write.what"].compactMap { root?.first(id: $0)?.frame.minY }.min()
        let end = min(list.upperBound, (floats ?? .infinity) - 8)
        return (top + 8)...max(top + 9, end)
    }

    /// The three dots beside the heading under the bar, pinned or the card's own in its place.
    func dots() -> XCUIElementSnapshot? {
        guard let root = try? app.snapshot(), let bar = root.first(id: "org.threads.count")?.frame.maxY else { return nil }
        let all = root.allNodes.filter { $0.identifier == "org.thread.more" && $0.frame.midY > bar }
        guard let pinned = root.first(id: "org.threads.pinned")?.frame else { return all.min { $0.frame.minY < $1.frame.minY } }
        return all.first { abs($0.frame.midY - pinned.midY) < 12 }
    }

    /// The heading under the bar is `title`'s: pinned, or the card's own title in its place.
    func headed(_ title: String, _ when: String) {
        let pinned = readOnce(el("org.threads.pinned"))?.label
        XCTAssertEqual(pinned ?? topmost(["org.thread.title"])?.label, title, "\(when): the heading is another card's")
    }

    /// The first element of the page in sight named by one of `ids` (with a dot at its end: all that begin with it): of the reply he is at.
    func topmost(_ ids: [String]) -> XCUIElementSnapshot? {
        let band = pageBand()
        return (try? app.snapshot())?.allNodes.filter { n in
            ids.contains { $0.hasSuffix(".") ? n.identifier.hasPrefix($0) : n.identifier == $0 } && n.identifier != "org.thread.option.left" && !n.frame.isEmpty
                && n.frame.midY > band.lowerBound && n.frame.midY < band.upperBound
        }.min { $0.frame.minY < $1.frame.minY }
    }

    func tap(_ n: XCUIElementSnapshot) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: n.frame.midX, dy: n.frame.midY)).tap()
    }

    func reach(_ target: XCUIElement) {
        scrollList(app, target, tries: 16, searches: 20, band: { self.pageBand() }) { distanceIntoBand($0, self.pageBand()) }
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

    /// Goes to the reply named by one of `names`, by the list.
    func goes(to names: String...) {
        press("org.threads.count")
        let list = el("org.threads.list")
        XCTAssertTrue(list.waitForExistence(timeout: 5), "no list")
        let named = NSCompoundPredicate(orPredicateWithSubpredicates: names.map { NSPredicate(format: "label CONTAINS %@", $0) })
        let row = list.buttons.matching(identifier: "org.threads.list.row").matching(named).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "not in the list: \(names)")
        for _ in 0..<4 {
            let more = el("org.threads.list.more")
            guard more.exists, row.frame.maxY > more.frame.minY else { break }
            more.tap()
            rest(1)
        }
        row.tap()
        XCTAssertTrue(list.waitForNonExistence(timeout: 5), "the list stayed up")
        rest(2)
    }

    /// Types `words` in the writing sheet.
    func write(_ words: String, _ what: String) {
        let input = el("org.thread.write.input")
        XCTAssertTrue(input.waitForExistence(timeout: 8), "no writing sheet")
        input.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 8), "no keyboard")
        app.typeText(words)
        XCTAssertTrue(waitForValueContaining(input, words, timeout: 10), "his words are not in the field")
        shot(what)
    }

    @discardableResult
    func holdsADraft(_ what: String) throws -> XCUIElementSnapshot {
        shot(what)
        let key = try XCTUnwrap(topmost(["org.thread.box.reply"]), "no key for the reply")
        XCTAssertTrue(key.label.contains("Draft") || (key.value as? String ?? "").contains("not sent"), "the key does not say Draft: \(key.label)")
        return key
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
