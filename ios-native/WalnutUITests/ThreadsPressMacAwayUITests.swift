import XCTest

/// Daily use of the phone's Threads page, with the Mac gone for a moment. Until 2026-12-25 an acknowledged
/// reply came back as unread, and handled replies did not fold. While the Mac is away the companion turns
/// the write down and its own copy still says unread, so each list read says so too: his press stays greyed all
/// through, goes again by itself, and is kept once the Mac is back. Handled replies in a row are one line.
///
/// On `WalkData` (invented threads, a loopback server this runner hosts).
final class ThreadsPressMacAwayUITests: XCTestCase {
    private typealias D = WalkData

    private var fixture: ChatPlaceFixtureServer?
    private var data = WalkData()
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

    /// One card at one moment, from one snapshot.
    private struct Moment {
        let card: XCUIElementSnapshot
        private func ids(_ id: String) -> [XCUIElementSnapshot] { card.allNodes.filter { $0.identifier == id && !$0.frame.isEmpty } }
        /// How many replies still wait for him, by the word each says: a pressed Acknowledge keeps its room,
        /// unseen, and stays in the tree, so its key tells nothing.
        var waiting: Int { ids("org.thread.box.status").filter { $0.label.hasPrefix("Needs you") }.count }
        var pills: [String] { ids("org.thread.acked").map(\.label) }
        var refused: Bool { !ids("org.thread.refused").isEmpty }
        /// It waits on this phone for the Mac.
        var kept: Bool { !ids("org.thread.keptHere").isEmpty }
        var lines: [String] { ids("org.thread.boxes.earlier").map(\.label) }
        func says(_ words: String) -> Bool { card.allNodes.contains { $0.label.contains(words) } }
    }

    private func moment(_ id: String) -> Moment? {
        ((try? app.snapshot())?.first(id: "org.thread.\(id)")).map(Moment.init)
    }

    /// The card has its Description: what a card folds stands in one column, the arrows under each other, and the words.
    func testAPressWhileTheMacIsAwayStaysGreyedAndIsKeptAndHandledRepliesFold() throws {
        data.described = true
        try open()
        let model = "The paper lighthouse model now has a blue lamp room"

        // 1. What he handled stands as one line on each side of the one reply he has not read.
        try toCard(D.long)
        XCTAssertTrue(pollUntil(timeout: 10) { self.moment(D.long)?.waiting == 2 }, "the long card has not its two unread replies")
        let before = try XCTUnwrap(moment(D.long))
        XCTAssertEqual(before.lines.count, 2, "the handled replies are not one line on each side: \(before.lines)")
        XCTAssertTrue(before.lines.allSatisfy { $0.contains("Acknowledged") }, "\(before.lines)")
        XCTAssertTrue(before.says(model), "the unread reply was folded away")
        XCTAssertFalse(before.says("The slab is level and dry"), "a handled reply stands open")
        shot("1-handled-replies-are-one-line")
        let about = card(D.long).buttons["org.thread.description"].firstMatch, handled = card(D.long).buttons["org.thread.boxes.earlier"].firstMatch
        XCTAssertTrue(about.isThere(within: 8), "the card has no Description")
        XCTAssertTrue(handled.isThere(within: 8), "the card has no Acknowledged line")
        XCTAssertEqual(about.frame.minX, handled.frame.minX, accuracy: 0.5, "the two lines do not start in one column")

        // 2. The Mac goes away, and he acknowledges the unread reply.
        data.macIsAway(true)
        let ack = card(D.long).buttons.matching(identifier: "org.thread.box.ack").firstMatch
        try bring(ack, "the reply's Acknowledge")
        ack.tap()
        XCTAssertTrue(pollUntil(timeout: 20) { self.moment(D.long)?.waiting == 1 }, "the press did not grey the reply")
        shot("2-pressed-with-the-mac-away")
        try staysPressed(D.long, waiting: 1, turnedAway: 6, for: 80)
        XCTAssertEqual(data.presses(D.long), 0, "the Mac was away, and holds a press")
        shot("3-still-greyed-while-the-mac-is-away")

        // 3. The Mac is back: the press goes by itself, once, and nothing on the card moves back.
        data.macIsAway(false)
        XCTAssertTrue(pollUntil(timeout: 60) { self.data.presses(D.long) == 1 }, "the press never went again")
        XCTAssertEqual(data.unread(D.long), 1, "the press read another reply than his")
        changed()
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        let kept = try XCTUnwrap(moment(D.long))
        XCTAssertEqual(kept.waiting, 1, "the reply came back unread after the Mac took the press")
        XCTAssertFalse(kept.refused)
        XCTAssertEqual(data.presses(D.long), 1, "the press was sent twice")
        shot("4-kept-with-the-mac-back")

        // 4. Away from the page and back: the reply he handled is in the line, the unread one is in sight.
        leaveAndComeBack()
        try toCard(D.long)
        XCTAssertTrue(pollUntil(timeout: 10) { (self.moment(D.long)?.lines.count ?? 0) == 1 },
                      "what he handled is not one line: \(moment(D.long)?.lines ?? [])")
        let after = try XCTUnwrap(moment(D.long))
        XCTAssertFalse(after.says(model), "the reply he handled still stands open")
        XCTAssertTrue(after.says("Two hold the weight"), "the unread reply is out of sight")
        XCTAssertEqual(after.waiting, 1)
        shot("5-back-on-the-page-one-line")
        let line = card(D.long).buttons["org.thread.boxes.earlier"].firstMatch
        try bring(line, "the line of handled replies")
        line.tap()
        XCTAssertTrue(pollUntil(timeout: 5) { self.moment(D.long)?.says(model) == true }, "the line does not open on his tap")
        shot("6-the-line-open")
        try bring(about, "the line of the card's Description")
        about.tap()
        shot("7-the-description-open")
    }

    /// The card's own Acknowledge, which reads both its replies in one press, goes the same way. How long a press is held (no
    /// length of the gap gives it up) is the walk above: here the Mac is away for three tries.
    func testAWholeCardAcknowledgedWhileTheMacIsAwayStaysGreyedAndIsKept() throws {
        try open(at: D.boat)
        try toCard(D.boat)
        let all = card(D.boat).buttons["org.thread.ackAll"].firstMatch
        try bring(all, "the card's Acknowledge")
        XCTAssertGreaterThan(data.unread(D.boat), 0)
        data.macIsAway(true)
        all.tap()
        XCTAssertTrue(pollUntil(timeout: 20) { !all.exists && self.moment(D.boat)?.waiting == 0 }, "the press did not grey the card")
        try staysPressed(D.boat, waiting: 0, turnedAway: 3, for: 15)
        XCTAssertFalse(all.exists, "the card's Acknowledge came back while the Mac was away")
        shot("whole-1-still-greyed-while-the-mac-is-away")
        data.macIsAway(false)
        XCTAssertTrue(pollUntil(timeout: 60) { self.data.presses(D.boat) == 1 }, "the press never went again")
        XCTAssertEqual(data.unread(D.boat), 0)
        changed()
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertFalse(all.exists, "the card came back unread after the Mac took the press")
        XCTAssertEqual(data.presses(D.boat), 1, "the press was sent twice")
        shot("whole-2-kept-with-the-mac-back")
    }

    /// An answer picked with the Mac gone, then words written under it: a card takes a reply at any time. The pick is held for the Mac in a moment, but the list cannot be read again for as long as the
    /// Mac is gone, and the reply's Send stayed grey for all that time. Both go, the reply never as a second answer.
    func testHeCanReplyRightAfterHisChoiceWhileTheMacIsGone() throws {
        try open()
        try toCard(D.counter)
        data.macIsGone(true)
        let option = card(D.counter).buttons["org.thread.option.o2"].firstMatch
        try bring(option, "the second choice")
        option.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.data.heldForTheMac.count == 1 }, "his choice did not go")
        let reply = card(D.counter).buttons["org.thread.box.reply"].firstMatch
        try bring(reply, "Reply under what he chose")
        reply.tap()
        XCTAssertTrue(keyboardComes(app), "no keyboard for his reply")
        app.typeText("Which day does it come?")
        let send = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND identifier ENDSWITH %@", "org.thread.boxReply.\(D.counter).", ".send")).firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "his reply has no Send")
        XCTAssertTrue(pollUntil(timeout: 6) { send.isEnabled }, "Send is grey under words he wrote")
        shot("reply-1-written-after-his-choice")
        send.tap()
        XCTAssertTrue(pollUntil(timeout: 10) { self.data.heldForTheMac.count == 2 }, "his reply did not go")
        shot("reply-2-sent-with-the-mac-gone")
        let said = try XCTUnwrap(data.heldForTheMac.last)
        XCTAssertEqual(said["text"] as? String, "Which day does it come?")
        XCTAssertNil(said["threadPick"], "his reply went as a second answer")
        XCTAssertNotNil(said["threadRe"], "his reply does not say which message it is under")
        data.macIsGone(false)
        changed()
        XCTAssertTrue(pollUntil(timeout: 30) { self.moment(D.counter)?.says("Which day does it come?") == true }, "his reply is not on the card with the Mac back")
        shot("reply-3-with-the-mac-back")
    }

    /// An Acknowledge, a choice and words of his, none of which gets through; the app is closed and opened again. All three are
    /// on their cards as he made them, each card says it is not saved yet, and with the Mac back each arrives, once.
    func testWhatHeDidWhileNothingGotThroughOutlivesTheApp() throws {
        try open()
        data.takesNothing(true)
        try toCard(D.long)
        let ack = card(D.long).buttons.matching(identifier: "org.thread.box.ack").firstMatch
        try bring(ack, "the reply's Acknowledge")
        ack.tap()
        try saysKept(D.long)
        shot("kept-1-acknowledged-and-not-saved-yet")
        let reply = card(D.long).buttons["org.thread.box.reply"].firstMatch
        try bring(reply, "Reply under what he read")
        reply.tap()
        XCTAssertTrue(keyboardComes(app), "no keyboard for his reply")
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@ AND identifier ENDSWITH %@", "org.thread.boxReply.\(D.long).", ".input")).firstMatch
            .typeWhole("Bring the long screws")
        let send = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND identifier ENDSWITH %@", "org.thread.boxReply.\(D.long).", ".send")).firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "his reply has no Send")
        XCTAssertTrue(pollUntil(timeout: 10) { send.isEnabled }, "Send is grey under words he wrote")
        send.tap()
        XCTAssertTrue(pollUntil(timeout: 20) { self.moment(D.long)?.says("Waiting for your Mac") == true }, "his words do not stand on the card, waiting")
        shot("kept-2-written-and-not-sent-yet")
        try toCard(D.counter)
        let option = card(D.counter).buttons["org.thread.option.o2"].firstMatch
        try bring(option, "the second choice")
        option.tap()
        try saysKept(D.counter)
        shot("kept-3-chosen-and-not-saved-yet")

        app.terminate()
        app.launch()
        XCTAssertTrue(card(D.long).waitForExistence(timeout: 45), "the Threads page did not open again")
        RunLoop.current.run(until: Date().addingTimeInterval(4))
        band = listBand(app)
        try toCard(D.long)
        try saysKept(D.long)
        let opened = try XCTUnwrap(moment(D.long))
        XCTAssertEqual(opened.waiting, 1, "what he acknowledged asks for him again")
        XCTAssertTrue(opened.says("Bring the long screws"), "his words are gone with the app")
        XCTAssertFalse(opened.refused)
        shot("kept-4-opened-again-and-still-waiting")
        // What he chose is with the agent: a line of a folded group, which says that it is not saved yet.
        let group = element("org.threads.fold.working")
        scrolls(to: group)
        try bring(group, "the group his choice went to")
        if group.value as? String == "Hidden" { group.tap() }
        let line = card(D.counter).descendants(matching: .any).matching(identifier: "org.thread.row").firstMatch
        XCTAssertTrue(line.isThere(within: 10), "the card he chose on is not in its group")
        XCTAssertTrue(card(D.counter).staticTexts["Saved here"].isThere(within: 5), "its line does not say that his choice is not saved yet")
        shot("kept-4b-his-choice-in-its-line")
        line.tap()
        try toCard(D.counter)
        try saysKept(D.counter)
        shot("kept-5-his-choice-opened-again")
        XCTAssertEqual(data.presses(D.long), 0)
        XCTAssertEqual(data.arrived, [])

        data.takesNothing(false)
        XCTAssertTrue(pollUntil(timeout: 60) { self.data.presses(D.long) == 1 && self.data.arrived.count == 2 },
                      "not all arrived: \(data.presses(D.long)) presses, \(data.arrived)")
        changed()
        XCTAssertTrue(pollUntil(timeout: 20) { self.moment(D.counter)?.kept == false }, "the card still says it waits")
        RunLoop.current.run(until: Date().addingTimeInterval(8))
        XCTAssertEqual(data.presses(D.long), 1, "the press was sent twice")
        XCTAssertEqual(data.arrived.count, 2, "his words were sent twice: \(data.arrived)")
        XCTAssertTrue(data.arrived.contains("Bring the long screws"))
        shot("kept-6-with-the-mac-back")
        scrolls(to: card(D.long), up: true)
        try toCard(D.long)
        XCTAssertEqual(moment(D.long)?.kept, false)
        shot("kept-7-all-arrived")
    }

    /// The list draws what is near the screen: page by page until `el` is there.
    private func scrolls(to el: XCUIElement, up: Bool = false) {
        for _ in 0..<14 where !el.exists { if up { app.swipeDown() } else { app.swipeUp() } }
    }

    /// Card `id` says, at its foot, that what he did on it is not saved yet.
    private func saysKept(_ id: String) throws {
        XCTAssertTrue(pollUntil(timeout: 25) { self.moment(id)?.kept == true }, "the card does not say that it is not saved yet")
    }

    /// Acknowledge on a question that waits: it greys in its place with Undo, which brings it back; left alone it goes once, with
    /// no option, and the card says Acknowledged. It closes only the wording he read: asked in other words since, whether the phone
    /// read them before it sent or only the server knows, nothing is closed, no failure is said, and the question waits as it is now.
    func testAQuestionIsAcknowledgedInItsPlaceAndCanBeTakenBack() throws {
        data = WalkData(acks: true)
        try open(at: D.counter)
        try toCard(D.counter)
        let key = card(D.counter).buttons["org.thread.decision.ack"].firstMatch, undo = card(D.counter).buttons["org.thread.ackUndo"].firstMatch
        try bring(key, "the question's Acknowledge")
        shot("ack-1-a-question-that-waits")
        let at = key.frame
        key.tap()
        XCTAssertTrue(undo.isThere(within: 5), "nothing takes it back")
        XCTAssertEqual(undo.frame.midY, at.midY, accuracy: 2, "the card moved under his press")
        shot("ack-2-acknowledged-with-undo")
        XCTAssertTrue(try XCTUnwrap(moment(D.counter)).says("Acknowledged"), "it does not say what he did")
        // An Undo takes no press for its first half second: a double tap is one press.
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        undo.tap()
        XCTAssertTrue(pollUntil(timeout: 5) { key.exists && key.isHittable && !undo.exists }, "the question does not wait again")
        RunLoop.current.run(until: Date().addingTimeInterval(12))
        XCTAssertTrue(data.sends.isEmpty, "taken back, it went: \(data.sends)")

        // Pressed, and asked in other words before it went: the phone reads them, and sends nothing.
        let first = "All three fit the space", second = "Which rose goes by the garden gate?", roses = ["The red rose", "The white rose"]
        key.tap()
        XCTAssertTrue(undo.isThere(within: 5), "nothing takes it back")
        data.asksAgain(D.counter, second, roses)
        changed()
        try waitsAgain(second, roses, not: first)
        shot("ack-3-asked-in-other-words-before-it-went")
        RunLoop.current.run(until: Date().addingTimeInterval(12))
        XCTAssertTrue(data.sends.isEmpty && data.ofOtherWords.isEmpty, "it went for words he had not read: \(data.sends + data.ofOtherWords)")

        // Pressed, and asked in other words that only the server knows: it closes nothing, and the card reads them then.
        let third = "Which tulip goes by the garden pond?", tulips = ["The yellow tulip", "The pink tulip"], undecided = data.waits.decide
        try bring(key, "the question's Acknowledge")
        key.tap()
        XCTAssertTrue(undo.isThere(within: 5), "nothing takes it back")
        data.asksAgain(D.counter, third, tulips)
        XCTAssertTrue(pollUntil(timeout: 25) { self.data.ofOtherWords.count == 1 }, "it did not go")
        XCTAssertEqual(data.ofOtherWords.first?["threadSaw"] as? String, ([second] + roses).joined(separator: "\n"))
        try waitsAgain(third, tulips, not: second)
        shot("ack-4-the-server-had-other-words")
        XCTAssertTrue(data.sends.isEmpty, "it was closed: \(data.sends)")
        XCTAssertEqual(data.waits.decide, undecided)

        // Pressed on the words he reads now, it goes once.
        try bring(key, "the question's Acknowledge")
        key.tap()
        XCTAssertTrue(pollUntil(timeout: 25) { self.data.sends.count == 1 }, "it did not go")
        XCTAssertEqual(data.ofOtherWords.count, 1, "the old press was sent again")
        let sent = data.sends[0]
        XCTAssertTrue((sent["text"] as? String)?.hasPrefix("I acknowledged this question and closed it without choosing.") == true, "\(sent)")
        XCTAssertNotNil(sent["threadAsk"], "it names no question")
        XCTAssertNil(sent["threadPick"])
        XCTAssertEqual(sent["threadSaw"] as? String, ([third] + tulips).joined(separator: "\n"))
        changed()
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        let after = try XCTUnwrap(moment(D.counter), "the card is gone")
        XCTAssertTrue(after.says("Acknowledged"), "the card does not say it is acknowledged")
        XCTAssertFalse(after.says("closed it without choosing"), "its words are drawn")
        XCTAssertEqual(data.sends.count, 1, "it went twice")
        shot("ack-5-gone-for-good")
    }

    // MARK: - Steps

    /// The counter's question waits for him in the words `asks` with the choices `options`, none of `old` left, and no failure is said.
    private func waitsAgain(_ asks: String, _ options: [String], not old: String) throws {
        let undo = card(D.counter).buttons["org.thread.ackUndo"].firstMatch
        XCTAssertTrue(pollUntil(timeout: 25) {
            guard let m = self.moment(D.counter), m.says(asks), options.allSatisfy(m.says) else { return false }
            return !undo.exists
        }, "the question does not wait again as it is asked now")
        let m = try XCTUnwrap(moment(D.counter), "the card is gone")
        XCTAssertFalse(m.says(old), "the words before are still there")
        XCTAssertFalse(m.refused || m.says("Not sent"), "a failure is said")
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        try bring(card(D.counter).buttons["org.thread.decision.ack"].firstMatch, "the question's Acknowledge")
    }

    /// Until the phone was turned away `turnedAway` times and `seconds` went by, with the list read again all the
    /// while: the press shows at every look (four or more: one look takes seconds on a CI runner), and no failure
    /// is said. One walk goes on for longer than a minute: a press was once given up after 62 s of the Mac away, and sprang back.
    private func staysPressed(_ id: String, waiting: Int, turnedAway: Int, for seconds: TimeInterval) throws {
        let start = Date()
        var looks = 0
        while data.turnedAway < turnedAway || looks < 4 || Date().timeIntervalSince(start) < seconds {
            guard Date().timeIntervalSince(start) < seconds + 90 else {
                return XCTFail("turned away \(data.turnedAway) times only in \(seconds + 90) s, \(looks) looks: the press is not sent again")
            }
            changed()
            let now = try XCTUnwrap(moment(id), "the card is gone \(Date().timeIntervalSince(start)) s after his press")
            XCTAssertEqual(now.waiting, waiting, "his press sprang back after \(Date().timeIntervalSince(start)) s")
            XCTAssertFalse(now.refused, "the card says a failure while the press is still on its way")
            looks += 1
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
    }

    /// The page, opened by a push for `thread`.
    private func open(at thread: String = D.long) throws {
        fixture = try data.serve()
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(D.taskID) \(thread)"])
        app.pairIfAsked(token)
        XCTAssertTrue(card(thread).isThere(within: 45), "the Threads page did not open")
        // The push that opened the page marks its card for a moment.
        RunLoop.current.run(until: Date().addingTimeInterval(4))
        band = listBand(app)
    }

    /// The server says the threads changed, so the page reads the list again.
    private func changed() { _ = fixture?.publishEvent("threads-changed", data: ["task_id": D.taskID]) }

    private func leaveAndComeBack() {
        element("session.menu").tap()
        let chat = app.buttons["session.onlyChat"].firstMatch
        // iOS can take a tap this near the top edge for a gesture of its own, and the menu then stays shut.
        if !chat.waitForExistence(timeout: 4) { element("session.menu").tap() }
        XCTAssertTrue(chat.waitForExistence(timeout: 8), "no Show Chat in the page's menu")
        chat.tap()
        let back = element("threadsOnly.chatBack")
        XCTAssertTrue(back.waitForExistence(timeout: 10), "the chat did not open")
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        back.tap()
        XCTAssertTrue(card(D.long).waitForExistence(timeout: 10), "the threads are not back")
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        band = listBand(app)
    }

    /// Card `id`'s head just under the bar.
    private func toCard(_ id: String) throws {
        let el = card(id)
        XCTAssertTrue(el.isThere(within: 8), "no card \(id)")
        scrollList(app, el, tries: 12, searches: 3, band: { self.band }) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
    }

    private func bring(_ el: XCUIElement, _ what: String) throws {
        XCTAssertTrue(el.isThere(within: 6), "\(what) is not there")
        scrollList(app, el, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
        XCTAssertTrue(el.isHittable, "\(what) is not in sight")
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    private func card(_ id: String) -> XCUIElement { element("org.thread.\(id)") }

    private func shot(_ what: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = what
        picture.lifetime = .keepAlways
        add(picture)
    }
}
