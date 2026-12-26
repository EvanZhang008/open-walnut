import XCTest

/// A walk through the phone's Threads page on invented data, for reviewers who judge its look and feel
/// from the pictures and the video: every step leaves a full-screen picture, `NN-what`. It is no check:
/// it fails only when the page does not open. What a step does not find it says in a text attachment
/// beside the screen's picture, and goes on.
///
/// Three tests, each its own launch, or one would run past eight minutes: the list and its cards (from
/// 01), what he presses (from 31), what he writes and coming back (from 61).
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data)
/// with the switches `ThreadKeysBelowUITests` turns on; `WalkData` answers for the threads as the
/// server does, each answer under his message with its own name.
final class ThreadsWalkUITests: XCTestCase {
    private typealias D = WalkData

    private var fixture: ChatPlaceFixtureServer?
    private let data = WalkData()
    private var app: XCUIApplication!
    /// The number of the last attachment.
    private var step = 0
    /// Where the list can be seen, measured once (each measure is several slow reads); again when the
    /// keyboard comes or goes.
    private var band: ClosedRange<CGFloat> = 100...700
    /// What he had in front of him as he left the list for the chat.
    private var left: [(words: String, y: CGFloat)] = []

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = true
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    // MARK: - The walk

    /// The list as it comes, its other views, and the long card.
    func testTheWalk() throws {
        try open(from: 1)
        shot("threads-opened")
        // The push that opened the page marks its card for a moment.
        rest(4)
        toTop()
        shot("list-top")
        pageDown("list", most: 8)

        for (fold, what) in [("working", "wip-group"), ("finished", "done-group")] {
            let head = element("org.threads.fold.\(fold)")
            guard bring(head, "\(what)-head") else { continue }
            head.tap()
            rest(1.5)
            shot("\(what)-open")
            // Folded again: the phone keeps what he opened, and a later test shares this simulator.
            if bring(head, "\(what)-head-again") { head.tap() }
        }

        // The web's other views of the list and its two orders by time. Looked for, so the walk takes
        // them in on the day the phone has them.
        for view in ["Tree", "Time", "Newest first", "Oldest first"] {
            let what = view.lowercased().replacingOccurrences(of: " ", with: "-")
            let key = app.buttons[view].firstMatch
            guard key.exists, key.isHittable else {
                note("not-on-phone-\(what)", "No key named \u{201C}\(view)\u{201D} on the Threads page: the phone has the grouped list alone.")
                continue
            }
            key.tap()
            rest(1)
            shot("\(what)-top")
            pageDown(what, most: 4)
        }

        for (id, what) in [(D.table, "table-card"), (D.chinese, "chinese-title-card"), (D.bike, "last-needs-you-card")] where toCard(id) {
            shot(what)
            guard id == D.table else { continue }
            // The column the table's edge cuts, the one he asked about, reads as one: never half a letter.
            let bikes = card(id).staticTexts["Bikes"].firstMatch
            guard bikes.waitForExistence(timeout: 5) else { missing("bikes-column"); continue }
            // The card's own padding and its message's stand between the table and the card's edge.
            let seen = card(id).frame.maxX - 22 - bikes.frame.minX
            XCTAssertGreaterThanOrEqual(seen, min(bikes.frame.width, 30), "\(seen) pt of the Bikes column in sight")
        }
        // What the agent calls his question stands over his words, once for the two messages that ask it.
        for (id, title, about, words) in [(D.bike, D.bikeTitle, [], [D.bikeWords]), (D.boat, D.boatTitle, [D.boatAbout], D.boatWords)] as [(String, String, [String], [String])] {
            guard toCard(id) else { XCTFail("\(title): its card is not on the page"); continue }
            func says(_ part: String) -> [String] { card(id).staticTexts.matching(identifier: "org.thread.box.\(part)").allElementsBoundByIndex.map(\.label) }
            XCTAssertTrue(card(id).staticTexts["org.thread.box.asks"].firstMatch.waitForExistence(timeout: 5), "\(title): no title over his question")
            XCTAssertEqual(says("asks"), [title])
            XCTAssertEqual(says("about"), about)
            XCTAssertEqual(says("bubble"), words)
            shot("request-title-\(id)")
        }
        guard toCard(D.long) else { return }
        shot("long-card-top")
        let merged = card(D.long).buttons["org.thread.mergedIn.show"].firstMatch
        if bring(merged, "merged-in-line") {
            shot("merged-in-line")
            merged.tap()
            rest(1)
            shot("merged-in-shown")
            toTop()
            _ = toCard(D.long)
        }
        pageDown("long-card", most: 6) { [self] in (readOnce(card(D.long))?.frame.maxY ?? 0) <= band.upperBound }
    }

    /// Acknowledge and its Undo, a decision, and what the agent did with it.
    func testTheWalkHisPresses() throws {
        try open(from: 31)
        rest(4)
        if toCard(D.long) {
            // The first of the two he has not read: the update between his requests.
            let ack = card(D.long).buttons.matching(identifier: "org.thread.box.ack").firstMatch
            if bring(ack, "acknowledge-of-one-reply") {
                shot("before-acknowledge")
                press(ack, on: D.long, "acknowledge")
                let undo = card(D.long).buttons["org.thread.ackUndo"].firstMatch
                if undo.waitForExistence(timeout: 8), undo.isHittable {
                    undo.tap()
                    shot("undo-at-once")
                    rest(1)
                    shot("undo-after-1s")
                } else {
                    missing("undo-of-acknowledge")
                }
            }
        }
        if toCard(D.openQuestion) {
            shot("question-without-choices")
            let own = card(D.openQuestion).buttons["org.thread.option.own"].firstMatch
            XCTAssertTrue(own.waitForExistence(timeout: 5), "a question without choices has no row for his own answer")
            XCTAssertFalse(card(D.openQuestion).buttons["org.thread.box.reply"].firstMatch.exists, "the same key twice")
            if bring(own, "his-own-answer") {
                own.tap()
                XCTAssertTrue(keyboardComes(app), "his own answer opens no field")
                rest(1)
                shot("his-own-answer-open")
                own.tap()
                rest(1)
            }
        }
        if toCard(D.counter) {
            shot("decision-card")
            let option = card(D.counter).descendants(matching: .any)["org.thread.option.o1"].firstMatch
            if bring(option, "first-option") {
                press(option, on: D.counter, "choice")
                data.fileResultOfChoice()
                arrives(D.resultWords, on: D.counter, "result-of-the-choice")
                shot("result-of-the-choice")
                if toCard(D.counter) { shot("result-of-the-choice-card-top") }
            }
        }
    }

    /// A reply typed while answers come in, a card acknowledged whole, the page left and found again,
    /// what he handled opened, and the chat.
    func testTheWalkHisWords() throws {
        try open(from: 61)
        rest(4)
        if toCard(D.long) { typeAReply() }
        measure()

        // Before the whole card is acknowledged: that one rightly leaves Needs you while he is away.
        if toChat("left-for-the-chat") { backToThreads("back-on-threads") }

        if toCard(D.boat) {
            let all = card(D.boat).buttons["org.thread.ackAll"].firstMatch
            if bring(all, "acknowledge-all-replies") {
                shot("before-the-whole-card")
                press(all, on: D.boat, "whole-card")
            }
        }

        if toCard(D.long) {
            let line = card(D.long).buttons["org.thread.boxes.earlier"].firstMatch
            if bring(line, "acknowledged-line") {
                shot("acknowledged-line-folded")
                line.tap()
                shot("acknowledged-line-opens")
                rest(1)
                shot("acknowledged-line-open")
                pageDown("acknowledged-line", most: 3)
            }
        }

        if toChat("chat-newest") {
            dragList(app, by: 300)
            shot("chat-further-up")
            note("not-on-phone-thread-card-in-the-chat",
                 "The phone's chat draws no thread card: a reply's <walnut-card> line is left out of what it shows. The reply about the boat trip ends with one.")
            backToThreads("back-from-the-chat")
        }
    }

    private func typeAReply() {
        let id = "org.thread.followUp.\(D.long)", input = element("\(id).input")
        let reply = card(D.long).buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "org.thread.box.reply", "Two hinges")).firstMatch
        guard bring(reply, "reply-key") else { return }
        reply.tap()
        guard keyboardComes(app), input.exists else { return missing("keyboard-in-the-reply-field") }
        rest(1)
        shot("reply-field-open")
        app.typeText("Three then, and ")
        _ = waitForValueContaining(input, "Three then", timeout: 8)
        shot("half-typed")

        let before = frames(input)
        data.fileAnswersWhileHeTypes()
        arrives(D.lateWords, on: D.long, "answer-while-he-types")
        shot("answers-came-while-he-types")
        rest(2)
        shot("answers-came-after-2s")
        note("frames-while-he-types", "Before the answers came:\n\(before)\n\nAfter:\n\(frames(input))")

        guard app.keyboards.firstMatch.exists else { return missing("keyboard-after-the-answers") }
        app.typeText("brass ones.")
        _ = waitForValueContaining(input, "brass ones.", timeout: 8)
        shot("typed-on")
        measure()
        let send = element("\(id).send")
        guard send.waitForExistence(timeout: 5) else { return missing("send-key") }
        if !send.isHittable { _ = bring(send, "send-key") }
        guard send.isHittable else { return missing("send-key-in-sight") }
        press(send, on: D.long, "send") {
            // His words stand on the card as his message from the press on, the field where it was.
            XCTAssertTrue(self.said(D.long, "Three then, and brass ones.").waitForExistence(timeout: 1.5), "his words are nowhere on the card")
            XCTAssertLessThan(self.said(D.long, "Three then, and brass ones.").frame.maxY, input.frame.minY, "his words are not over the field")
        }
        XCTAssertEqual(card(D.long).staticTexts.matching(NSPredicate(format: "identifier == 'org.thread.box.bubble' AND label == %@", "Three then, and brass ones.")).count, 1,
                       "his words stand twice")
    }

    /// His message with these words on card `id`.
    private func said(_ id: String, _ words: String) -> XCUIElement {
        card(id).staticTexts.matching(NSPredicate(format: "identifier == 'org.thread.box.bubble' AND label == %@", words)).firstMatch
    }

    // MARK: - Steps

    /// Opens the page on its first card as a tapped push does; pictures and notes count from `first`.
    private func open(from first: Int) throws {
        step = first - 1
        fixture = try data.serve()
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(D.taskID) \(D.long)"])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        let opened = card(D.long).waitForExistence(timeout: 45)
        if !opened { shot("threads-never-opened") }
        _ = try XCTUnwrap(opened ? true : nil, "the Threads page did not open")
        measure()
    }

    /// His press on `key`, with the screen at once, one second and four seconds after it, and where the card stood.
    /// `atOnce`: what has to be there by then.
    private func press(_ key: XCUIElement, on id: String, _ what: String, atOnce: () -> Void = {}) {
        let before = readOnce(card(id))?.frame
        key.tap()
        let pressed = Date()
        shot("\(what)-at-once")
        let first = Date().timeIntervalSince(pressed)
        atOnce()
        rest(1 - Date().timeIntervalSince(pressed))
        shot("\(what)-after-1s")
        rest(4 - Date().timeIntervalSince(pressed))
        shot("\(what)-after-4s")
        let after = readOnce(card(id))?.frame
        note("\(what)-times", [String(format: "The first picture was done %.2f s after the tap returned.", first),
                               "The card before: " + said(before), "The card 4 s after: " + said(after)].joined(separator: "\n"))
    }

    /// The page left for the task's chat (its menu's Show Chat).
    private func toChat(_ what: String) -> Bool {
        let menu = element("session.menu")
        guard menu.waitForExistence(timeout: 5), menu.isHittable else { missing("page-menu"); return false }
        measure()
        left = reads()
        menu.tap()
        let chat = app.buttons["session.onlyChat"].firstMatch
        guard chat.waitForExistence(timeout: 8) else { missing("show-chat"); return false }
        chat.tap()
        guard element("threadsOnly.chatBack").waitForExistence(timeout: 10) else { missing("the-chat"); return false }
        rest(1.5)
        shot(what)
        return true
    }

    private func backToThreads(_ what: String) {
        let back = element("threadsOnly.chatBack")
        guard back.exists, back.isHittable else { return missing("back-to-threads") }
        back.tap()
        if !card(D.long).waitForExistence(timeout: 10) { missing("threads-after-the-chat") }
        rest(1)
        shot(what)
        measure()
        // The first words he had in front of him and still has stand where they stood.
        let now = reads()
        guard let kept = left.first(where: { was in now.contains { $0.words == was.words } }),
              let here = now.first(where: { $0.words == kept.words }) else {
            return XCTFail("nothing he was reading is on the page after \(what): \(left.map(\.words)) then \(now.map(\.words))")
        }
        XCTAssertEqual(here.y, kept.y, accuracy: 40, "\(what): \"\(kept.words)\" moved")
    }

    /// The messages' words in sight, top down, each said once.
    private func reads() -> [(words: String, y: CGFloat)] {
        let nodes = ((try? app.snapshot())?.allNodes ?? []).filter {
            $0.elementType == .staticText && $0.label.count > 12 && $0.frame.minY > band.lowerBound && $0.frame.minY < band.upperBound
        }
        let times = Dictionary(grouping: nodes, by: \.label)
        return nodes.filter { times[$0.label]?.count == 1 }.map { ($0.label, $0.frame.minY) }.sorted { $0.1 < $1.1 }
    }

    /// The server says the threads changed, again every few seconds, until the card draws `words`.
    private func arrives(_ words: String, on id: String, _ what: String) {
        let text = card(id).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        var told = Date.distantPast
        let drawn = pollUntil(timeout: 15) {
            if Date().timeIntervalSince(told) > 3 {
                _ = fixture?.publishEvent("threads-changed", data: ["task_id": D.taskID])
                told = Date()
            }
            return text.exists
        }
        if !drawn { missing(what) }
    }

    /// Down a screen at a time, a picture each, until the list moves no more or `end` holds.
    private func pageDown(_ what: String, most: Int, until end: () -> Bool = { false }) {
        var was = places()
        for page in 2...(most + 1) {
            if end() { return }
            dragList(app, by: -(band.upperBound - band.lowerBound) * 0.8, in: band, avoiding: newAbove)
            let now = places()
            if now == was { return }
            was = now
            shot("\(what)-page-\(page)")
        }
    }

    /// Where the cards and the folded groups stand, at one moment.
    private func places() -> [String: Int] {
        var out: [String: Int] = [:]
        for node in (try? app.snapshot())?.allNodes ?? [] where node.identifier.hasPrefix("org.thread.th-") || node.identifier.hasPrefix("org.threads.fold.") {
            out[node.identifier] = Int(node.frame.minY.rounded())
        }
        return out
    }

    private func toTop() {
        let head = element("org.threads.group.needs")
        guard head.waitForExistence(timeout: 5) else { return missing("needs-you-head") }
        scrollList(app, head, up: true, tries: 10, searches: 3, band: { self.band }, avoiding: newAbove) { distanceIntoBand($0, self.band) }
    }

    /// Card `id`'s head just under the bar.
    private func toCard(_ id: String) -> Bool {
        let el = card(id)
        guard el.waitForExistence(timeout: 8) else { missing("card-\(id)"); return false }
        let there = scrollList(app, el, tries: 12, searches: 3, band: { self.band }, avoiding: newAbove) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
        if !there { note("card-not-at-the-top-\(id)", "It stands at \(said(readOnce(el)?.frame)), the list shows \(band).") }
        return el.exists
    }

    /// `el` in sight, under a finger; said when it is not.
    private func bring(_ el: XCUIElement, _ what: String) -> Bool {
        guard el.waitForExistence(timeout: 6) else { missing(what); return false }
        scrollList(app, el, tries: 10, searches: 3, band: { self.band }, avoiding: newAbove) { distanceIntoBand($0, self.band) }
        guard el.exists, el.isHittable else { missing("\(what)-in-sight"); return false }
        return true
    }

    /// The dot over the list for what is new above: a drag that starts on it moves nothing.
    private var newAbove: XCUIElement { app.buttons["org.threads.feedTopDot"].firstMatch }

    // MARK: - What is kept

    private func shot(_ what: String) {
        keep(XCTAttachment(screenshot: XCUIScreen.main.screenshot()), what)
    }

    private func note(_ what: String, _ words: String) {
        keep(XCTAttachment(string: words), what)
    }

    /// A step he takes that the walk could not: said, pictured, and a failure (2026-12-26: a walk passed with
    /// its press on a whole card never made).
    private func missing(_ what: String) {
        note("not-found-\(what)", "Not found: \(what). The next picture is the screen at that moment.")
        shot("not-found-\(what)-screen")
        XCTFail("the walk did not get to: \(what)")
    }

    private func keep(_ attachment: XCTAttachment, _ what: String) {
        step += 1
        attachment.name = String(format: "%02d-", step) + what
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func frames(_ input: XCUIElement) -> String {
        // One snapshot, so the card and the field are read at one moment.
        let root = try? app.snapshot()
        let lines: [String] = [
            "the card he types in: " + said(root?.first(id: "org.thread.\(D.long)")?.frame),
            "his field: " + said(root?.first(id: input.identifier)?.frame),
            "the other card: " + said(root?.first(id: "org.thread.\(D.boat)")?.frame),
            "the keyboard's top: " + (keyboardTop(app).map { "\($0)" } ?? "none"),
        ]
        return lines.joined(separator: "\n")
    }

    private func said(_ frame: CGRect?) -> String {
        frame.map { "x \($0.minX) y \($0.minY) w \($0.width) h \($0.height)" } ?? "not there"
    }

    private func measure() { band = listBand(app) }
    private func rest(_ seconds: TimeInterval) { if seconds > 0 { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) } }
    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    private func card(_ id: String) -> XCUIElement { element("org.thread.\(id)") }
}
