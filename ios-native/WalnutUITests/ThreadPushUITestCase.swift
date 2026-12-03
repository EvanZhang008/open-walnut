import XCTest

/// What the thread push UI cases of the second review round share (`ThreadPushHoldUITests`,
/// `ThreadPushNavigationUITests`): the threads fixture paired, the DEBUG push link, and the
/// checks of where the push landed. Holds no tests itself.
class ThreadPushUITestCase: XCTestCase {

    var fixture: ChatPlaceFixtureServer?
    var app: XCUIApplication!
    private var shotIndex = 0

    let vp = OrgThreadsFixture.vpTaskID
    let ids = OrgThreadsFixture.threadIDs
    let vp2 = OrgThreadsFixture.vp2TaskID
    let ids2 = OrgThreadsFixture.vp2ThreadIDs

    /// The fixture's slow answers for this class.
    var answerDelay: (String, String) -> TimeInterval { OrgThreadsFixture.slowAnswer }
    var shotPrefix: String { "T" }

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
        shotIndex = 0
        let server = try ChatPlaceFixtureServer()
        server.extraRoute = OrgThreadsFixture.route
        server.answerDelay = answerDelay
        try server.start()
        fixture = server
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    // MARK: - Looking

    var springboard: XCUIApplication { XCUIApplication(bundleIdentifier: "com.apple.springboard") }

    func el(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }


    /// The Tasks view folds Working by default (2026-11-23): open it, where the fixture's worker is.
    func openWorkingSection() {
        let head = el("org.tasks.section.working")
        guard head.waitForExistence(timeout: 10), head.value as? String != "Open" else { return }
        // A coordinate tap: XCUITest calls this header "not hittable" inside the drawer pager
        // although nothing covers it on screen; the value check below proves the tap opened it.
        head.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let opened = NSPredicate(format: "value == 'Open'")
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: opened, object: head)], timeout: 5), .completed, "Working did not open")
    }

    func card(_ threadId: String) -> XCUIElement { el("org.thread.\(threadId)") }

    /// The Follow up box on a thread's card: there on every open card, with no tap.
    func followUpInput(_ threadId: String) -> XCUIElement { followUp(threadId, "input") }

    /// A part of a thread card's Follow up box (`input`, `send`, ...).
    func followUp(_ threadId: String, _ part: String) -> XCUIElement {
        card(threadId).descendants(matching: .any).matching(identifier: ThreadFollowUpID.of(threadId, part)).firstMatch
    }

    /// The whole Follow up box on a thread's card: what a scroll toward the box measures
    /// (`reachFollowUp`, `bringIntoView`), never its text input (`ThreadFollowUpID.box`).
    func followUpBox(_ threadId: String) -> XCUIElement {
        card(threadId).descendants(matching: .any).matching(identifier: ThreadFollowUpID.box(threadId)).firstMatch
    }

    func cardTitle(_ threadId: String) -> XCUIElement {
        card(threadId).descendants(matching: .any).matching(identifier: "org.thread.title").firstMatch
    }

    var tabs: XCUIElement { app.segmentedControls["org.node.tabs"] }

    func segment(_ prefix: String) -> XCUIElement {
        tabs.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    func titled(_ text: String) -> XCUIElement {
        app.navigationBars.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    func shot(_ name: String) {
        shotIndex += 1
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = String(format: "%@%02d-%@", shotPrefix, shotIndex, name)
        a.lifetime = .keepAlways
        add(a)
    }

    func poll(_ seconds: TimeInterval, _ ok: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        repeat {
            if ok() { return true }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < deadline
        return ok()
    }

    func viewport() -> (top: CGFloat, bottom: CGFloat)? {
        guard tabs.exists else { return nil }
        let top = tabs.frame.maxY
        let bar = app.tabBars.firstMatch
        let bottom = bar.exists && bar.frame.height > 0 ? bar.frame.minY : app.windows.firstMatch.frame.maxY
        return (top, bottom)
    }

    func inView(_ e: XCUIElement) -> Bool {
        guard e.exists, let v = viewport() else { return false }
        let f = e.frame
        return !f.isEmpty && f.minY >= v.top - 1 && f.maxY <= v.bottom + 1
    }

    func whereIs(_ e: XCUIElement) -> String {
        guard e.exists else { return "the element does not exist" }
        guard let v = viewport() else { return "no view switch (org.node.tabs)" }
        return "frame \(e.frame), viewport \(v.top) to \(v.bottom)"
    }

    func touch(_ e: XCUIElement) {
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: e.frame.midX, dy: e.frame.midY))
            .tap()
    }

    /// Small drags of the thread list until `e` sits whole in the viewport. `e` is never a text
    /// input: one above the screen has no frame, and its "below" reads true (`ThreadFollowUpID.box`).
    func bringIntoView(_ e: XCUIElement) {
        let list = el("org.threads")
        for _ in 0..<8 {
            guard e.exists, let v = viewport(), !inView(e) else { return }
            let below = e.frame.maxY > v.bottom
            let from = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: below ? 0.65 : 0.35))
            let to = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: below ? 0.4 : 0.6))
            from.press(forDuration: 0.05, thenDragTo: to)
        }
    }

    /// Scrolls the thread list (`scrollList`) until thread `threadId`'s Follow up box sits whole
    /// between the sticky header and what covers the page's bottom: the tab bar, or the keyboard
    /// while one is up (`listBand`). Asserts it got there.
    ///
    /// The box is on the card since bb0a87a737 (it was a sheet over the keyboard): with another card's
    /// box still focused, the keyboard covers the page from its top, so the box must clear the
    /// keyboard, and a drag that starts on the keyboard never scrolls the list (2026-11-26, CI: 24
    /// drags from y 734 under a keyboard from y 540 left the box at y 1111). The keyboard begins at
    /// the predictions bar over its keys (`keyboardTop`): placed above the keys alone, 24 drags from
    /// y 541 landed on that bar and left the box at y 1002 (2026-11-28, run 46105099856).
    /// The scroll measures the whole box, not its text input: an input scrolled above the screen
    /// has no frame, and 30 drags looked for it the wrong way (`ThreadFollowUpID.box`).
    func reachFollowUp(_ threadId: String, file: StaticString = #filePath, line: UInt = #line) {
        let follow = followUpInput(threadId)
        let box = followUpBox(threadId)
        // At accessibility text sizes the view switch is a menu, not the
        // segmented control `viewport()` looks for.
        let list = el("org.threads")
        let viewSwitch = el("org.node.tabs")
        let header = max(list.frame.minY, viewSwitch.frame.maxY) + 12
        func band() -> ClosedRange<CGFloat> {
            let shown = listBand(app, clearOfTabBar: 12)
            return max(shown.lowerBound, header)...max(max(shown.lowerBound, header) + 1, shown.upperBound)
        }
        // The drags start under the header, and the aim is a point inside the band's own edges:
        // `distanceIntoBand` calls a frame within 1 pt of them in place.
        // Another card's box may still be the one typed in: no drag starts on it (`dragList`).
        let typing = app.descendants(matching: .any).matching(NSPredicate(format: "hasKeyboardFocus == true")).firstMatch
        scrollList(app, box, tries: 24, band: band, avoiding: typing) { frame in
            let b = band()
            return distanceIntoBand(frame, (b.lowerBound + 1)...max(b.lowerBound + 2, b.upperBound - 1), margin: 12)
        }
        let end = band()
        XCTAssertGreaterThanOrEqual(follow.frame.minY, end.lowerBound, "the Follow up box must clear the sticky header", file: file, line: line)
        XCTAssertLessThanOrEqual(follow.frame.maxY, end.upperBound, "the Follow up box must clear the tab bar and the keyboard", file: file, line: line)
    }

    /// Empty a text input whatever an earlier run left in it.
    func clear(_ input: XCUIElement) {
        let n = (input.value as? String)?.count ?? 0
        guard n > 0 else { return }
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: n + 2))
    }

    // MARK: - Getting there

    func launchPaired(_ extra: [String]) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token] + extra)
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    func back() {
        let named = app.navigationBars.buttons["BackButton"]
        let b = named.waitForExistence(timeout: 5) ? named : app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(b.waitForExistence(timeout: 10), "no Back")
        b.tap()
    }

    /// A launch from a push lands on the VP's page; Back goes to the VP's chat.
    func launchToVPChat(_ name: String, extra: [String] = []) throws {
        app = try launchPaired(["-walnut.debugThreadPush", "\(vp) \(ids[0])"] + extra)
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 60), "the launch tap opened no VP page")
        XCTAssertTrue(card(ids[0]).waitForExistence(timeout: 20), "the launch tap's page shows no threads")
        back()
        XCTAssertTrue(el("org.bar.threads").waitForExistence(timeout: 20), "no VP chat")
        XCTAssertTrue(el("org.node.page").waitForNonExistence(timeout: 10))
        shot("\(name)-vp-chat")
    }

    /// The VP's page opened from the chat's bar.
    func openBarPage(_ name: String) throws {
        try launchToVPChat(name)
        el("org.bar.threads").tap()
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 15), "Threads on the bar opened no page")
        XCTAssertTrue(cardTitle(ids[0]).waitForExistence(timeout: 20), "the bar's page shows no threads")
        shot("\(name)-bar-page")
    }

    func push(_ threadId: String, task: String? = nil) {
        let url = URL(string: "walnut://debug-thread-push?task=\(task ?? vp)&thread=\(threadId)&n=\(UUID().uuidString)")!
        XCUIDevice.shared.system.open(url)
        let open = springboard.buttons["Open"]
        if open.waitForExistence(timeout: 1) { open.tap() }
    }

    /// An item of the session menu (`session.menu`) of the chat in front: of a sheet's chat when
    /// one is up over another chat (the one he can tap).
    func sessionMenu(_ item: String) { menuItem(item, from: "session.menu") }

    /// An item of the composer's `+` of the chat in front (`chat.plus`).
    func plusMenu(_ item: String) { menuItem(item, from: "chat.plus") }

    private func menuItem(_ item: String, from button: String) {
        let menus = app.buttons.matching(identifier: button)
        XCTAssertTrue(menus.firstMatch.waitForExistence(timeout: 10), "no \(button)")
        var menu = menus.firstMatch
        _ = poll(5) {
            let all = menus.allElementsBoundByIndex
            if let front = all.last(where: { $0.isHittable }) { menu = front; return true }
            return false
        }
        menu.tap()
        let entry = app.buttons[item]
        XCTAssertTrue(entry.waitForExistence(timeout: 5), "no \(item) under \(button)")
        entry.tap()
    }

    // MARK: - Where it landed

    /// The push's result: the VP's page, Threads in front, the thread in view and marked. With
    /// `outline`, the outline he sees (2.5 s) must be seen drawn on it too.
    ///
    /// `since`: the push was let go by a tap of the test's own made after this time (closing the
    /// sheet that held it). The page's record of its last reveal (`org.thread.lastReveal`, DEBUG)
    /// is read instead of the card's marks, which last 8 s and 2.5 s: one accessibility read on a
    /// slow CI runner took 11 to 18 s, so a reveal came and went between two reads and a push that
    /// landed read as lost (2026-11-10, `ThreadPushCalendarDraftUITests`). The record names the
    /// thread, the request's time (after `since`, so only this push counts) and whether its
    /// outline was drawn, and it stays until the next reveal: the wait ends on that fact.
    /// Without `since`, the marks are sampled as before.
    func expectRevealed(_ threadId: String, _ step: String, outline: Bool = false, since: Date? = nil,
                        file: StaticString = #filePath, line: UInt = #line) {
        if let since {
            let record = el("org.thread.lastReveal")
            var seen = "nothing"
            let revealed = poll(45) {
                guard record.exists else { return false }
                seen = record.label
                return Self.revealRecord(seen, names: threadId, since: since, outlined: outline)
            }
            shot("\(step)-\(revealed ? "revealed" : "no-mark")")
            XCTAssertTrue(revealed, "\(step): no reveal of \(threadId) after \(since) (last reveal: \(seen))",
                          file: file, line: line)
        } else {
            let drawn = el("org.thread.highlight.\(threadId)")
            let marked = el("org.thread.revealed.\(threadId)")
            var sawOutline = false, sawMark = false
            let deadline = Date().addingTimeInterval(15)
            while Date() < deadline, !(sawMark && (sawOutline || !outline)) {
                if outline, !sawOutline, drawn.exists { sawOutline = true }
                if !sawMark, marked.exists { sawMark = true }
            }
            shot("\(step)-\(sawMark ? "revealed" : "no-mark")")
            XCTAssertTrue(sawMark, "\(step): no reveal mark for \(threadId)", file: file, line: line)
            if outline {
                XCTAssertTrue(sawOutline, "\(step): the outline he sees was never drawn on \(threadId)", file: file, line: line)
            }
        }
        XCTAssertTrue(el("org.node.page").exists, "\(step): no VP page", file: file, line: line)
        XCTAssertTrue(poll(5) { segment("Threads").isSelected }, "\(step): Threads not in front", file: file, line: line)
        XCTAssertTrue(poll(8) { inView(cardTitle(threadId)) },
                      "\(step): \(threadId) not in view: \(whereIs(cardTitle(threadId)))", file: file, line: line)
        shot("\(step)-settled")
    }

    /// `label` (`<threadId> <request time in ms since 1970>[ outlined]`, `DebugRevealRecord`)
    /// names a reveal of `threadId` for a request made at or after `since`, outlined if asked.
    static func revealRecord(_ label: String, names threadId: String, since: Date, outlined: Bool) -> Bool {
        let parts = label.split(separator: " ").map(String.init)
        guard parts.count >= 2, parts[0] == threadId, let ms = Int64(parts[1]) else { return false }
        guard Double(ms) >= (since.timeIntervalSince1970 * 1000).rounded(.down) else { return false }
        return !outlined || parts.dropFirst(2).contains("outlined")
    }

    /// While a sheet holds his work, a push waits: the sheet says so, and nothing moved under it.
    func expectHeld(_ step: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(el("nav.held").waitForExistence(timeout: 8), "\(step): the sheet does not say a push waits", file: file, line: line)
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.highlight.'")).firstMatch.exists,
                       "\(step): a thread was revealed under the sheet", file: file, line: line)
        shot("\(step)-held")
    }
}

/// The identifiers of a thread card's Follow up box: one set per thread (the app's
/// `OrgThreadFollowUpDraft.idPrefix`), so each card's field and Send are told apart.
///
/// A scroll toward the box aims at `box`, never at `of(_, "input")`: the input is a text view, and
/// one scrolled above the top of the screen reports no frame ({inf, inf, 0, 0}) while every other
/// element of its card, the box included, reports where it is. Below the screen it does report
/// one. So a scroll that measured the input saw "not built yet" and searched downward, away from it:
/// 30 drags carried the list 6,000 pt and the Follow up box read y inf (2026-11-29, CI run
/// 46308803481, ThreadFollowUpVoiceUITests.testLateWordsStayWithTheThreadTheyWereSpokenInto; the
/// same frameless input in ThreadPushHoldUITests' failure hierarchy of run 46288376490).
/// `tests/web/ios-ui-test-frameless-input-scroll-guard.test.ts` fails on a scroll aimed at an input.
enum ThreadFollowUpID {
    static func of(_ threadId: String, _ part: String) -> String { "org.thread.followUp.\(threadId).\(part)" }
    /// The box itself (its attach button, input, mic and Send).
    static func box(_ threadId: String) -> String { "org.thread.followUp.\(threadId)" }
}
