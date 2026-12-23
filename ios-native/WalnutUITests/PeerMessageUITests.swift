import XCTest

final class PeerMessageUITests: XCTestCase {
    private struct State: Decodable {
        struct Request: Decodable { let method: String; let path: String; let scenario: String; let status: Int?; let at: Double }
        let sessionId: String
        let taskId: String
        struct Sent: Decodable { let text: String; let messageId: String }
        let requests: [Request]
        let sent: [Sent]
    }
    private var server = ""
    private var token = ""
    private var state: State!
    private var currentApp: XCUIApplication?

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        server = UITestLaunch.pairedServer(try XCTUnwrap(env["WALNUT_UITEST_SERVER"]))
        token = try XCTUnwrap(env["WALNUT_UITEST_TOKEN"])
        let url = try XCTUnwrap(URL(string: server))
        guard url.scheme == "http", ["127.0.0.1", "localhost"].contains(url.host ?? ""),
              let port = url.port, ![3456, 3457].contains(port) else {
            throw NSError(domain: "PeerMessageUITests", code: 1)
        }
        state = try JSONDecoder().decode(State.self, from: request("state"))
        _ = try request("fault?on=0", method: "POST")
        _ = try request("missing?on=0", method: "POST")
        _ = try request("send-fault?on=0", method: "POST")
        _ = try request("legacy?on=0", method: "POST")
        _ = try request("host-away?on=0", method: "POST")
    }

    override func tearDown() {
        if let app = currentApp {
            let attachment = XCTAttachment(string: app.debugDescription)
            attachment.name = "final-hierarchy"; attachment.lifetime = .keepAlways; add(attachment)
        }
        _ = try? request("fault?on=0", method: "POST")
        _ = try? request("missing?on=0", method: "POST")
        _ = try? request("send-fault?on=0", method: "POST")
        _ = try? request("legacy?on=0", method: "POST")
        _ = try? request("host-away?on=0", method: "POST")
        UITestLaunch.terminate()
        super.tearDown()
    }

    @MainActor private func open(_ scenario: String, accessible: Bool = false) throws -> XCUIApplication {
        _ = try request("scenario?name=" + scenario, method: "POST")
        var arguments = ["-walnut.serverUrl", server, "-walnut.deviceToken", token]
        if accessible { arguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        let app = UITestLaunch.app(arguments)
        app.launch()
        currentApp = app
        try enterSession(app)
        return app
    }

    @MainActor private func enterSession(_ app: XCUIApplication) throws {
        let tasks = app.tab(.tasks)
        XCTAssertTrue(tasks.waitForExistence(timeout: 30)); tasks.tap()
        let scrim = element(app, "tasks.drawer.scrim")
        if !scrim.waitForExistence(timeout: 3) {
            let menu = app.buttons["tasks.menu"]
            XCTAssertTrue(menu.waitForExistence(timeout: 15)); menu.tap()
        }
        let row = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH 'board.row.' AND identifier CONTAINS %@", state.taskId)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 25))
        XCTAssertTrue(row.isHittable); row.tap()
        XCTAssertTrue(element(app, "chat.composer").waitForExistence(timeout: 25))
    }

    /// Shows what Walnut added to one person's message: a long press on the bubble's
    /// padding (the text view takes a press on the words for selection), then its item.
    @MainActor private func revealWalnutAdded(_ app: XCUIApplication, bubble words: String, count: Int) throws {
        let text = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", words)).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10), words)
        longPress(text.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: -6)), 1)
        let item = app.buttons["Show what Walnut added (\(count))"]
        XCTAssertTrue(item.waitForExistence(timeout: 10)); item.tap()
    }

    @MainActor private func descriptions(_ app: XCUIApplication) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(identifier: "chat.peerMessage")
    }

    @MainActor private func checkPrivateTextIsAbsent(_ app: XCUIApplication) {
        let tree = app.debugDescription
        XCTAssertFalse(tree.contains("INTERNAL_BODY"))
        XCTAssertFalse(tree.contains("PRIVATE_REQUEST"))
        XCTAssertFalse(tree.contains("<walnut-message"))
        XCTAssertFalse(tree.contains("Reply when done:"))
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) throws {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
        _ = try request("shot?name=" + name, method: "POST", body: shot.pngRepresentation)
    }

    @MainActor func testLongReplyHasNoTapExpansionAcrossReentryAndRefresh() throws {
        let app = try open("long")
        let description = descriptions(app).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 20))
        XCTAssertEqual(settledLabel(description, "Build checks: Checks passed; release pending"), "Build checks: Checks passed; release pending")
        XCTAssertFalse(app.buttons.matching(identifier: "chat.peerMessage").firstMatch.exists)
        checkPrivateTextIsAbsent(app)
        let frame = description.frame
        for _ in 0..<3 {
            description.tap()
            XCTAssertEqual(description.frame.height, frame.height, accuracy: 1)
            checkPrivateTextIsAbsent(app)
        }
        longPress(description, 1.2)
        XCTAssertFalse(app.menuItems.firstMatch.exists)
        XCTAssertEqual(description.frame.height, frame.height, accuracy: 1)
        checkPrivateTextIsAbsent(app)
        try capture(app, "long-after-taps")
        _ = try request("scenario?name=updated", method: "POST")
        try pullToRefresh(app)
        XCTAssertTrue(descriptions(app).matching(NSPredicate(format: "label CONTAINS 'Updated after refresh'")).firstMatch.waitForExistence(timeout: 20))
        checkPrivateTextIsAbsent(app)
        try capture(app, "long-refreshed")
        app.terminate(); app.launch()
        try enterSession(app)
        XCTAssertTrue(description.waitForExistence(timeout: 20))
        checkPrivateTextIsAbsent(app)
        try capture(app, "long-reentered")
    }

    @MainActor func testMixedHumanSummaryAndAllKindsRemainSeparate() throws {
        let app = try open("mixed")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Human summary before'")).firstMatch.exists)
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Human summary after'")).firstMatch.exists)
        checkPrivateTextIsAbsent(app); try capture(app, "mixed-human")
        app.terminate()
        let kindsApp = try open("kinds")
        XCTAssertTrue(descriptions(kindsApp).firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(descriptions(kindsApp).count, 5)
        checkPrivateTextIsAbsent(kindsApp); try capture(kindsApp, "all-kinds")
    }

    @MainActor func testMissingTitleAndIncompletePayloadStayShortAtAccessibleSize() throws {
        let app = try open("fallback", accessible: true)
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(descriptions(app).firstMatch.label, "A task: Task reply")
        checkPrivateTextIsAbsent(app); try capture(app, "fallback-accessible")
        app.terminate()
        let partial = try open("partial")
        XCTAssertTrue(descriptions(partial).firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(descriptions(partial).firstMatch.label, "Build checks: Still arriving")
        checkPrivateTextIsAbsent(partial); try capture(partial, "partial")
    }

    @MainActor func testNormalUserAssistantAndToolDetailStillWork() throws {
        let app = try open("regression")
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Normal user message.'")).firstMatch
            .waitForExistence(timeout: 20))
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Normal assistant response.'")).firstMatch.exists)
        // The delivery came in mid-work, after the call: it merges with that step, as on the web.
        let merged = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message' AND label CONTAINS 'Ran 1 tool'")).firstMatch
        XCTAssertTrue(merged.waitForExistence(timeout: 10)); merged.tap()
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(descriptions(app).firstMatch.label, "Build checks: Final update")
        checkPrivateTextIsAbsent(app)
        // Opened, the fold lists each step as one flat row: the call is its chip.
        let tool = app.buttons.matching(identifier: "tool.chip").matching(NSPredicate(format: "label BEGINSWITH 'Bash'")).firstMatch
        XCTAssertTrue(tool.waitForExistence(timeout: 10)); tool.tap()
        XCTAssertTrue(app.navigationBars["Bash"].waitForExistence(timeout: 10))
        try capture(app, "tool-detail-regression")
    }

    @MainActor func testDenseTranscriptAndRepeatedArrivalsNeverExposePayload() throws {
        let app = try open("dense")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        let timeline = app.collectionViews.firstMatch
        XCTAssertTrue(timeline.exists)
        for _ in 0..<8 {
            timeline.swipeDown()
            checkPrivateTextIsAbsent(app)
        }
        try capture(app, "dense-top")
        for _ in 0..<8 {
            timeline.swipeUp()
            checkPrivateTextIsAbsent(app)
        }
        try capture(app, "dense-bottom")
        for _ in 0..<3 {
            _ = try request("arrive", method: "POST")
            XCTAssertTrue(descriptions(app).matching(NSPredicate(format: "label CONTAINS 'Updated after refresh'")).firstMatch.waitForExistence(timeout: 20))
            checkPrivateTextIsAbsent(app)
        }
        try capture(app, "repeated-arrivals")
    }

    @MainActor func testTranscriptFailureAndMissingObjectRecoverThroughRefresh() throws {
        let app = try open("long")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        for fault in ["fault", "missing"] {
            _ = try request(fault + "?on=1", method: "POST")
            try pullToRefresh(app)
            let state = try JSONDecoder().decode(State.self, from: request("state"))
            XCTAssertTrue(state.requests.contains { $0.path.hasSuffix("/transcript") && $0.status == (fault == "fault" ? 503 : 404) })
            checkPrivateTextIsAbsent(app)
            try capture(app, fault + "-active")
            _ = try request(fault + "?on=0", method: "POST")
            _ = try request("scenario?name=updated", method: "POST")
            try pullToRefresh(app)
            XCTAssertTrue(descriptions(app).matching(NSPredicate(format: "label CONTAINS 'Updated after refresh'")).firstMatch.waitForExistence(timeout: 20))
            checkPrivateTextIsAbsent(app)
            try capture(app, fault + "-recovered")
        }
    }

    @MainActor func testLongTitleRemainsReadableAtAccessibleSize() throws {
        let app = try open("longtitle", accessible: true)
        let description = descriptions(app).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 20))
        XCTAssertTrue(waitForLabelMatching(description) { $0.contains("A longer description") })
        XCTAssertFalse(app.buttons.matching(identifier: "chat.peerMessage").firstMatch.exists)
        checkPrivateTextIsAbsent(app)
        try capture(app, "long-title-accessible-bottom")
        app.collectionViews.firstMatch.swipeDown()
        app.collectionViews.firstMatch.swipeDown()
        checkPrivateTextIsAbsent(app)
        try capture(app, "long-title-accessible-top")
    }

    @MainActor func testNormalSendFailureAndRetryRemainAvailableBesideDescriptions() throws {
        let app = try open("long")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        _ = try request("send-fault?on=1", method: "POST")
        let composer = element(app, "chat.composer")
        composer.tap(); composer.typeText("Normal retry message.")
        app.buttons["chat.send"].tap()
        let failed = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Normal retry message.'")).firstMatch
        XCTAssertTrue(failed.waitForExistence(timeout: 20))
        longPress(failed, 1.2)
        let retry = app.buttons["Retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        _ = try request("send-fault?on=0", method: "POST")
        retry.tap()
        let accepted = NSPredicate { _, _ in
            guard let data = try? self.request("state"), let state = try? JSONDecoder().decode(State.self, from: data) else { return false }
            return state.sent.filter { $0.text == "Normal retry message." }.count == 1
        }
        XCTAssertTrue(waitToMatch(nil, accepted, timeout: 20))
        checkPrivateTextIsAbsent(app)
        try capture(app, "normal-send-retried")
    }

    @MainActor func testImageCaptionAfterDescriptionKeepsItsImageRow() throws {
        let app = try open("image")
        let caption = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Normal image caption'")).firstMatch
        // The drawn picture, not its loading place (the two share their spoken label).
        let picture = element(app, "attachment.image")
        XCTAssertTrue(caption.waitForExistence(timeout: 20))
        XCTAssertTrue(picture.waitForExistence(timeout: 20))
        // Walnut's note in front of the person's words is hidden until the bubble asks for it.
        XCTAssertEqual(descriptions(app).count, 0)
        try revealWalnutAdded(app, bubble: "Normal image caption", count: 1)
        let description = descriptions(app).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 10))
        XCTAssertEqual(settledLabel(description, "Calendar: Image context"), "Calendar: Image context")
        // Shown, the note keeps the picture and the caption under it.
        XCTAssertTrue(picture.waitForExistence(timeout: 10))
        XCTAssertTrue(caption.waitForExistence(timeout: 10))
        let loaded = NSPredicate { _, _ in
            guard let data = try? self.request("state"), let state = try? JSONDecoder().decode(State.self, from: data) else { return false }
            return state.requests.contains { $0.path == "/api/v1/media" }
        }
        XCTAssertTrue(waitToMatch(nil, loaded, timeout: 20))
        checkPrivateTextIsAbsent(app)
        try capture(app, "image-caption-regression")
    }

    // MARK: - A picture whose machine was away shows by itself once it is back

    /// The answers to the media asks made while the fixture showed `scenario` (one per test), in order.
    private func mediaAnswers(_ scenario: String) -> [Int] {
        guard let data = try? request("state"), let state = try? JSONDecoder().decode(State.self, from: data) else { return [] }
        return state.requests.filter { $0.path == "/api/v1/media" && $0.scenario == scenario }.compactMap(\.status)
    }

    /// Opens a conversation whose picture is on a machine that is away: the row is there, the
    /// picture is not, and the server was asked and said so.
    @MainActor private func openWhileTheMachineIsAway(_ scenario: String) throws -> XCUIApplication {
        _ = try request("host-away?on=1", method: "POST")
        let app = try open(scenario)
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Chart from the other machine'")).firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(element(app, "attachment.unavailable").waitForExistence(timeout: 20), "the picture's place did not say it is not there")
        XCTAssertFalse(element(app, "attachment.image").exists)
        XCTAssertEqual(Set(mediaAnswers(scenario)), [404])
        return app
    }

    /// Nothing is tapped from here on: the picture takes the place of "not there" within `seconds`.
    @MainActor private func thePictureShowsByItself(_ app: XCUIApplication, _ scenario: String, within seconds: TimeInterval) {
        XCTAssertTrue(element(app, "attachment.image").waitForExistence(timeout: seconds), "the picture did not show by itself: \(mediaAnswers(scenario))")
        XCTAssertFalse(element(app, "attachment.unavailable").exists)
        let answers = mediaAnswers(scenario)
        XCTAssertEqual(answers.last, 200)
        // Once it is here nothing asks again: the same answers three seconds on, the picture still drawn.
        let askedAgain = NSPredicate { _, _ in self.mediaAnswers(scenario) != answers }
        XCTAssertFalse(waitToMatch(nil, askedAgain, timeout: 3), "asked again after the picture came: \(mediaAnswers(scenario))")
        XCTAssertTrue(element(app, "attachment.image").exists)
    }

    // The server says on the feed that pictures may load: the app asks at once. The frame is
    // sent after the clock's third ask (its fourth is 20 s later), and the picture is asked for
    // within a few seconds of the frame, by the fixture's own clock: only the frame explains it.
    @MainActor func testAPictureWhoseMachineWasAwayShowsWhenTheFeedSaysItIsBack() throws {
        let app = try openWhileTheMachineIsAway("awayfeed")
        let askedTwiceMore = NSPredicate { _, _ in self.mediaAnswers("awayfeed").count >= 3 }
        XCTAssertTrue(waitToMatch(nil, askedTwiceMore, timeout: 40), "the app did not ask again on its own clock: \(mediaAnswers("awayfeed"))")
        XCTAssertFalse(element(app, "attachment.image").exists)
        try capture(app, "picture-machine-away")
        _ = try request("host-away?on=0&tell=1", method: "POST")
        thePictureShowsByItself(app, "awayfeed", within: 10)
        let state = try JSONDecoder().decode(State.self, from: request("state"))
        let told = try XCTUnwrap(state.requests.last { $0.path == "/__peer/host-away" }?.at)
        let got = try XCTUnwrap(state.requests.first { $0.path == "/api/v1/media" && $0.scenario == "awayfeed" && $0.status == 200 }?.at)
        XCTAssertEqual(mediaAnswers("awayfeed"), [404, 404, 404, 200], "an ask nobody expected: the clock started over")
        XCTAssertLessThan(got - told, 8_000, "asked \(got - told) ms after the frame: that was the clock, not the frame")
        try capture(app, "picture-machine-back")
    }

    // A server or a companion that sends no such frame: the app's own clock asks again.
    @MainActor func testAPictureWhoseMachineWasAwayIsAskedAgainOnTheAppsOwnClock() throws {
        let app = try openWhileTheMachineIsAway("awayclock")
        _ = try request("host-away?on=0", method: "POST")
        thePictureShowsByItself(app, "awayclock", within: 40)
        try capture(app, "picture-machine-back-by-the-clock")
    }

    // An older server says nothing about who sent a row: the same descriptions, the old way.
    @MainActor func testAnOlderServerWithoutSendersShowsTheSameDescriptions() throws {
        _ = try request("legacy?on=1", method: "POST")
        let app = try open("kinds")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(descriptions(app).count, 5)
        checkPrivateTextIsAbsent(app); try capture(app, "legacy-all-kinds")
    }

    // The received reply that started work reads above the fold of that work, with
    // nothing to open; the fold opens to its steps, never to the message's body.
    @MainActor func testAReceivedMessageThatStartedWorkMergesWithItsSteps() throws {
        let app = try open("turn")
        // One row for the message and the call it led to, as on the web; the answer below it.
        let fold = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message'")).firstMatch
        XCTAssertTrue(fold.waitForExistence(timeout: 20))
        XCTAssertTrue(waitForLabelMatching(fold) { $0.contains("Ran 1 tool") }, fold.label)
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'The release is ready.'")).firstMatch.exists)
        XCTAssertEqual(descriptions(app).count, 0)
        checkPrivateTextIsAbsent(app); try capture(app, "turn-closed")
        fold.tap()
        // Opened: the message's one line, then the call; the line itself opens nothing.
        let description = descriptions(app).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 10))
        XCTAssertEqual(settledLabel(description, "Build checks: Checks passed; release pending"), "Build checks: Checks passed; release pending")
        XCTAssertEqual(descriptions(app).count, 1)
        // The call is one flat row under it, its chip, as on the web.
        let call = app.buttons.matching(identifier: "tool.chip").matching(NSPredicate(format: "label BEGINSWITH 'Bash'")).firstMatch
        XCTAssertTrue(call.waitForExistence(timeout: 10))
        XCTAssertLessThan(description.frame.maxY, call.frame.minY + 0.5)
        checkPrivateTextIsAbsent(app); try capture(app, "turn-opened")
        description.tap()
        XCTAssertEqual(descriptions(app).count, 1)
        checkPrivateTextIsAbsent(app)
    }

    /// An answer he could read stays when the session goes on past it: the work and the words that
    /// follow come below it, and nothing folds it away. 2026-12-23, the user: "it quickly show the
    /// conversation ... and then gone".
    @MainActor func testAnAnswerTheSessionWentOnPastStaysAboveWhatFollows() throws {
        try answerStays("held", "Build 412 is live since nine this morning.", above: "Added: the companion runs 412 too.")
    }

    /// The same for an answer cut off half way and written again whole.
    @MainActor func testAnAnswerCutOffStaysAboveTheWholeOne() throws {
        try answerStays("cutoff", "for an hour, and the second", above: "The second keeps them for a day.")
    }

    @MainActor private func answerStays(_ scenario: String, _ first: String, above next: String) throws {
        let app = try open(scenario)
        let words = { (text: String) in
            app.textViews.matching(NSPredicate(format: "value CONTAINS %@", text)).firstMatch
        }
        XCTAssertTrue(words(first).waitForExistence(timeout: 20))
        XCTAssertTrue(words(next).waitForExistence(timeout: 10))
        XCTAssertLessThan(words(first).frame.maxY, words(next).frame.minY + 0.5)
        try capture(app, "answer-stays-" + scenario)
        try pullToRefresh(app)
        XCTAssertTrue(words(first).waitForExistence(timeout: 10))
        XCTAssertTrue(words(next).exists)
    }

    /// The message that started the session shows its words at the top, cut to a dozen lines, and
    /// "Show more" opens the rest; one received later still folds with its work.
    /// 2026-12-22, the user: "why the initial message is not here?"
    @MainActor func testTheMessageThatStartedTheSessionShowsItsWords() throws {
        let app = try open("opening")
        let quote = app.textViews.matching(NSPredicate(format: "value CONTAINS 'why are the notes so long?'")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 20))
        XCTAssertTrue(revealInList(app, descriptions(app).firstMatch, up: true))
        XCTAssertEqual(descriptions(app).firstMatch.label, "Docs lead: Tidy the release notes")
        XCTAssertFalse((quote.value as? String ?? "").contains("The last line of the hand-over."))
        XCTAssertLessThan(quote.frame.height, app.frame.height * 0.5)
        let later = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message' AND label CONTAINS 'Ran 1 tool'"))
        XCTAssertTrue(later.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(later.count, 1)
        checkPrivateTextIsAbsent(app); try capture(app, "opening-closed")
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show more'")).firstMatch
        let top = quote.frame.minY
        XCTAssertTrue(more.isHittable); more.tap()
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'The last line of the hand-over.'")).firstMatch
            .waitForExistence(timeout: 10))
        // The words stay where they were and grow down: the reader goes on from the line they were at.
        XCTAssertEqual(quote.frame.minY, top, accuracy: 2)
        try capture(app, "opening-open")
        let less = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show less'")).firstMatch
        XCTAssertTrue(revealInList(app, less))
        less.tap()
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        checkPrivateTextIsAbsent(app)
    }

    /// Rows as Walnut really writes them: a note in front of a person's words, a hidden turn that
    /// merges with the next quiet message (a shape this build cannot read), an untitled notice and
    /// routine, and a message merged with a send.
    @MainActor func testShapesWithoutATitleOrAFoldOfTheirOwnReadAsOneLine() throws {
        let app = try open("shapes")
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        // The list may not fit one screen: each line is looked for, scrolling down as needed.
        let timeline = app.collectionViews.firstMatch
        for _ in 0..<3 { timeline.swipeDown() }
        // Walnut's note in front of the person's words is hidden until the bubble asks for it.
        XCTAssertFalse(descriptions(app).matching(NSPredicate(format: "label == 'System: Task moved'")).firstMatch.exists)
        try revealWalnutAdded(app, bubble: "Please draft the notes.", count: 1)
        for label in ["System: Task moved", "Docs lead: Completed",
                      "System: wait until: the time this task was waiting for has passed"] {
            let line = descriptions(app).matching(NSPredicate(format: "label == %@", label)).firstMatch
            for _ in 0..<3 where !line.exists { timeline.swipeUp() }
            XCTAssertTrue(line.waitForExistence(timeout: 5), label)
        }
        for _ in 0..<3 { timeline.swipeUp() }
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS 'Please draft the notes.'")).firstMatch.exists)
        // A received message with nothing beside it is never a fold of its own.
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message,'")).firstMatch.exists)
        checkPrivateTextIsAbsent(app); try capture(app, "shapes-closed")
        // The hidden turn and the unreadable shape after it are one quiet row.
        let hidden = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 2 messages'")).firstMatch
        for _ in 0..<3 where !hidden.waitForExistence(timeout: 3) { timeline.swipeDown() }
        XCTAssertTrue(hidden.waitForExistence(timeout: 10)); hidden.tap()
        let ping = descriptions(app).matching(NSPredicate(format: "label == 'Build checks: Hidden ping'")).firstMatch
        XCTAssertTrue(ping.waitForExistence(timeout: 10))
        let odd = descriptions(app).matching(NSPredicate(format: "label == 'Walnut: Message received'")).firstMatch
        for _ in 0..<3 where !odd.waitForExistence(timeout: 3) { timeline.swipeUp() }
        XCTAssertTrue(odd.waitForExistence(timeout: 10))
        let merged = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Received 1 message' AND label CONTAINS 'Sent 1'")).firstMatch
        for _ in 0..<4 where !merged.waitForExistence(timeout: 3) { timeline.swipeUp() }
        XCTAssertTrue(merged.waitForExistence(timeout: 10)); merged.tap()
        // The opened hidden turn pushed the merged row to the bottom: its line may sit below the screen.
        let confirm = descriptions(app).matching(NSPredicate(format: "label == 'Build checks: Please confirm the date'")).firstMatch
        for _ in 0..<4 where !confirm.waitForExistence(timeout: 5) { timeline.swipeUp() }
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'mcp__'")).firstMatch.exists)
        checkPrivateTextIsAbsent(app); try capture(app, "shapes-opened")
        // The line opens nothing: it stays itself and no body appears.
        confirm.tap()
        XCTAssertTrue(confirm.exists)
        XCTAssertEqual(confirm.label, "Build checks: Please confirm the date")
        checkPrivateTextIsAbsent(app)
    }

    @MainActor func testShapesStayOneLineEachAtAccessibleSize() throws {
        let app = try open("shapes", accessible: true)
        // At this size the last screen holds only the merged row and the answer, no description.
        let answer = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Confirmed the date.'")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 20))
        checkPrivateTextIsAbsent(app); try capture(app, "shapes-accessible-bottom")
        let list = app.collectionViews.firstMatch
        let words = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Please draft the notes.'")).firstMatch
        for _ in 0..<12 where !words.waitForExistence(timeout: 3) { list.swipeDown() }
        try revealWalnutAdded(app, bubble: "Please draft the notes.", count: 1)
        let rider = descriptions(app).matching(NSPredicate(format: "label == 'System: Task moved'")).firstMatch
        for _ in 0..<4 where !rider.waitForExistence(timeout: 3) { list.swipeDown() }
        XCTAssertTrue(rider.waitForExistence(timeout: 10))
        checkPrivateTextIsAbsent(app); try capture(app, "shapes-accessible-top")
    }

    @MainActor func testDenseLastRowIsFullyVisibleAtAccessibleSize() throws {
        let app = try open("dense", accessible: true)
        let last = descriptions(app).matching(NSPredicate(format: "label == 'Build checks: Round 79 update'")).firstMatch
        XCTAssertTrue(descriptions(app).firstMatch.waitForExistence(timeout: 20))
        let timeline = app.collectionViews.firstMatch
        let composer = element(app, "chat.composer")
        let settled = NSPredicate { _, _ in
            last.exists && last.isHittable && last.frame.minY >= timeline.frame.minY
                && last.frame.maxY <= min(timeline.frame.maxY, composer.frame.minY) + 0.5
        }
        for _ in 0..<16 where !settled.evaluate(with: nil) { timeline.swipeUp() }
        XCTAssertTrue(waitToMatch(nil, settled, timeout: 15),
                      "Last row \(last.frame) outside timeline \(timeline.frame) above composer \(composer.frame)")
        checkPrivateTextIsAbsent(app)
        try capture(app, "dense-accessible-last-row")
    }

    // The production stream pings every 25 s and the client's watchdog reconnects after 50 s of silence,
    // so an arrival is only proven on a stream that has really been idle past that boundary.
    @MainActor func testArrivalAfterStreamIdlePastWatchdogUpdatesDescription() throws {
        let app = try open("long")
        let description = descriptions(app).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 20))
        let streamPath = "/api/v1/sessions/\(state.sessionId)/stream"
        let attached = try XCTUnwrap(try JSONDecoder().decode(State.self, from: request("state")).requests
            .filter { $0.path == streamPath && $0.scenario == "long" }.map(\.at).max())
        let idle = 55 - (Date().timeIntervalSince1970 - attached / 1000)
        if idle > 0 { _ = XCTWaiter.wait(for: [XCTestExpectation(description: "idle stream")], timeout: idle) }
        _ = try request("arrive", method: "POST")
        let arrivedAt = Date().timeIntervalSince1970 * 1000
        XCTAssertTrue(descriptions(app).matching(NSPredicate(format: "label CONTAINS 'Updated after refresh'")).firstMatch.waitForExistence(timeout: 20))
        let requests = try JSONDecoder().decode(State.self, from: request("state")).requests
        XCTAssertGreaterThanOrEqual(arrivedAt - attached, 55_000)
        XCTAssertFalse(requests.contains { $0.path == streamPath && $0.at > attached && $0.at < arrivedAt },
                       "The stream reconnected before the arrival")
        XCTAssertTrue(requests.contains { $0.path.hasSuffix("/transcript") && $0.scenario == "updated" && $0.status == 200 && $0.at >= arrivedAt })
        let updated = descriptions(app).matching(NSPredicate(format: "label CONTAINS 'Updated after refresh'")).firstMatch
        let frame = updated.frame
        updated.tap(); longPress(updated, 1.2)
        XCTAssertFalse(app.menuItems.firstMatch.exists)
        XCTAssertEqual(updated.frame.height, frame.height, accuracy: 1)
        checkPrivateTextIsAbsent(app)
        try capture(app, "arrival-after-idle-stream")
    }

    @MainActor private func pullToRefresh(_ app: XCUIApplication) throws {
        let before = try JSONDecoder().decode(State.self, from: request("state")).requests.filter { $0.path.hasSuffix("/transcript") }.count
        let timeline = app.collectionViews.firstMatch
        XCTAssertTrue(timeline.exists)
        let start = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
        let end = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
        start.press(forDuration: 0.1, thenDragTo: end)
        let readOccurred = NSPredicate { _, _ in
            guard let data = try? self.request("state"), let state = try? JSONDecoder().decode(State.self, from: data) else { return false }
            return state.requests.filter { $0.path.hasSuffix("/transcript") }.count > before
        }
        XCTAssertTrue(waitToMatch(nil, readOccurred, timeout: 20))
    }

    @MainActor private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    @discardableResult private func request(_ route: String, method: String = "GET", body: Data? = nil) throws -> Data {
        let url = try XCTUnwrap(URL(string: server + "/__peer/" + route))
        var request = URLRequest(url: url)
        request.httpMethod = method; request.timeoutInterval = 15; request.httpBody = body
        let done = DispatchSemaphore(value: 0)
        let result = ResultBox()
        URLSession.shared.dataTask(with: request) { data, response, error in
            result.data = data; result.response = response as? HTTPURLResponse; result.error = error; done.signal()
        }.resume()
        guard done.wait(timeout: .now() + 20) == .success else { throw NSError(domain: "PeerMessageUITests", code: 2) }
        if let error = result.error { throw error }
        XCTAssertEqual(result.response?.statusCode, 200)
        return try XCTUnwrap(result.data)
    }

    private final class ResultBox: @unchecked Sendable {
        var data: Data?
        var response: HTTPURLResponse?
        var error: Error?
    }
}
