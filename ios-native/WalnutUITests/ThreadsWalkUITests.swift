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
        }
        guard toCard(D.long) else { return }
        shot("long-card-top")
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

        if toCard(D.boat) {
            let all = card(D.boat).buttons["org.thread.ackAll"].firstMatch
            if bring(all, "acknowledge-all-replies") {
                shot("before-the-whole-card")
                press(all, on: D.boat, "whole-card")
            }
        }

        if toChat("left-for-the-chat") { backToThreads("back-on-threads") }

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
        guard app.keyboards.firstMatch.waitForExistence(timeout: 8), input.exists else { return missing("keyboard-in-the-reply-field") }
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
        press(send, on: D.long, "send")
    }

    // MARK: - Steps

    /// Opens the page on its first card as a tapped push does; pictures and notes count from `first`.
    private func open(from first: Int) throws {
        step = first - 1
        try startFixture()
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
    private func press(_ key: XCUIElement, on id: String, _ what: String) {
        let before = readOnce(card(id))?.frame
        key.tap()
        let pressed = Date()
        shot("\(what)-at-once")
        let first = Date().timeIntervalSince(pressed)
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
            dragList(app, by: -(band.upperBound - band.lowerBound) * 0.8, in: band)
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
        scrollList(app, head, up: true, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
    }

    /// Card `id`'s head just under the bar.
    private func toCard(_ id: String) -> Bool {
        let el = card(id)
        guard el.waitForExistence(timeout: 8) else { missing("card-\(id)"); return false }
        let there = scrollList(app, el, tries: 12, searches: 3, band: { self.band }) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
        if !there { note("card-not-at-the-top-\(id)", "It stands at \(said(readOnce(el)?.frame)), the list shows \(band).") }
        return el.exists
    }

    /// `el` in sight, under a finger; said when it is not.
    private func bring(_ el: XCUIElement, _ what: String) -> Bool {
        guard el.waitForExistence(timeout: 6) else { missing(what); return false }
        scrollList(app, el, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
        guard el.exists, el.isHittable else { missing("\(what)-in-sight"); return false }
        return true
    }

    // MARK: - What is kept

    private func shot(_ what: String) {
        keep(XCTAttachment(screenshot: XCUIScreen.main.screenshot()), what)
    }

    private func note(_ what: String, _ words: String) {
        keep(XCTAttachment(string: words), what)
    }

    private func missing(_ what: String) {
        note("not-found-\(what)", "Not found: \(what). The next picture is the screen at that moment.")
        shot("not-found-\(what)-screen")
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

    // MARK: - The fixture

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: D.taskID, title: "Weekend projects", phase: "IN_PROGRESS")
        row["session_ids"] = [D.sessionID]
        row["session_id"] = D.sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    private func startFixture() throws {
        var options = ChatPlaceFixtureServer.Options()
        options.history[D.sessionID] = D.chat()
        let server = try ChatPlaceFixtureServer(options: options)
        let data = self.data
        server.extraRoutes = { method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(D.taskID)"
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch (method, path) {
            case ("GET", "/api/v1"), ("GET", "/api/v1/"), ("GET", "/api/v1/status"):
                return (200, ["mode": "LIVE", "cloud": false, "version": "0.0.0-fixture", "serverTime": D.iso(0),
                              "capabilities": ["asks", "thread-ack-by-name"]] as [String: Any])
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_ack_stays": true,
                    "threads_box_input": true, "threads_keys_below": true, "threads_feed_stable": true,
                    "threads_conversation_status": true, "threads_ack_clear": true,
                ]], "sendCapabilities": ["thread-box-v1"]] as [String: Any])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": D.iso(0)] as [String: Any])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "/api/v1/sessions/\(D.sessionID)"):
                return (200, ChatPlaceFixtureServer.sessionDetail(D.sessionID, task: D.taskID, title: "Weekend projects"))
            case ("GET", "\(task)/threads"):
                return (200, data.list(closed: target.contains("closed=1")))
            case ("POST", "/api/v1/sessions/\(D.sessionID)/messages"):
                data.send(json)
                return (200, ["messageId": json["messageId"] as? String ?? "m-walk"])
            case (_, _) where path.hasPrefix("\(task)/threads/"):
                let id = String(path.dropFirst("\(task)/threads/".count))
                if method == "PATCH", !data.write(json, on: id) {
                    return (409, ["error": ["code": "undo_gone", "message": "Too late to undo."]] as [String: Any])
                }
                return data.thread(id).map { (200, ["task_id": D.taskID, "thread": $0] as [String: Any]) }
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }
}

/// The walk's threads, all invented, kept as the server keeps them: his messages, each with the agent's
/// answers under it (`replies`), what he did on each (`acted`), and his presses for their Undo. The
/// status of every message and card is worked out from those (server thread-status5.ts).
private final class WalkData: @unchecked Sendable {
    static let taskID = ChatPlaceFixtureServer.askTaskID
    static let sessionID = ChatPlaceFixtureServer.askSessionID
    /// Newest first: the long card, the decision, the table, the Chinese title, then a card that needs him,
    /// nine at work or done, and another that needs him.
    static let long = "th-7e0000a1", counter = "th-7e0000a2", table = "th-7e0000a3", chinese = "th-7e0000a4"
    static let boat = "th-7e0000a5", bike = "th-7e0000af"
    static let resultWords = "The oak top is ordered"
    static let lateWords = "The shop also has brass hinges"

    static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    /// One message of the agent, under the request it is kept with.
    private struct Said {
        let id: String, name: String, at: String, text: String, kind: String
        var options: [String] = []
        var acted: (at: String, how: String)?
        /// His decision, still to make.
        var decides: Bool { kind == "ask" && acted == nil }
    }

    /// One message of his. `req`: its number, none for his choice, which asks nothing.
    private struct Asked {
        let id: String, at: String, text: String
        var req: Int?
        var re: String?
        var replies: [Said] = []
    }

    private struct Card {
        let id: String, title: String
        var latest: String
        var state: String
        var asked: [Asked]
        var options: [[String: Any]] = []
        var doneAt: String?
        var closed: String?
        var presses: [(at: String, boxes: [String])] = []

        var unread: Bool { asked.contains { $0.replies.contains { $0.acted == nil } } }
        var owed: Bool { asked.contains { $0.req != nil && $0.replies.isEmpty } }
        var updated: String { asked.flatMap { [$0.at] + $0.replies.map(\.at) }.max() ?? WalkData.iso(0) }
    }

    private let lock = NSLock()
    private var made = 0
    private var cards: [Card] = []

    init() { cards = invented() }

    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
    private func newID(_ kind: String) -> String { made += 1; return "\(kind)-" + String(format: kind == "rp" ? "%012x" : "%06x", 0xa10000 + made) }

    // MARK: The data

    private func ask(_ req: Int, _ ago: Double, _ text: String, _ replies: Said...) -> Asked {
        Asked(id: newID("tm"), at: Self.iso(ago), text: text, req: req, replies: replies)
    }

    private func say(_ name: String, _ ago: Double, _ text: String, kind: String = "answer", read: Bool = false) -> Said {
        Said(id: newID("rp"), name: name, at: Self.iso(ago), text: text, kind: kind, acted: read ? (at: Self.iso(ago - 0.5), how: "ack") : nil)
    }

    private func invented() -> [Card] {
        let handled: [(String, String)] = [
            ("Can the old shed stay where it is?", "Yes. The slab is level and dry, so the new walls can stand on it."),
            ("How much wood do we need?", "Eighteen boards for the walls and six beams:\n\n- **Walls:** 18 boards, 2.4 m each.\n- **Roof:** 6 beams, 3 m each."),
            ("Is pine good enough?", "Pine is fine with two coats of stain. Larch lasts longer and costs about a third more."),
            ("Who can lend us a saw?", "The tool library on Mill Street lends one for a weekend."),
            ("Do we need a permit?", "No. Under ten square metres the town asks for nothing."),
            ("Which day is dry?", "Saturday looks dry until the evening."),
            ("Should the window face the garden?", "Yes, it gets the morning light there."),
            ("What about the roof felt?", "One roll covers it, with a hand's width left over at each side."),
            ("Can we keep the old door?", "The frame is sound. It needs sanding and one new panel."),
            ("Is there room for the bikes?", "Two bikes fit along the left wall, one above the other."),
        ]
        var long = Card(id: Self.long, title: "Rebuild the garden shed", latest: "Two hinges hold it, three keep it straight", state: "answered", asked: [])
        for (i, h) in handled.enumerated() {
            let ago = 340 - 30 * Double(i)
            var one = ask(i + 1, ago, h.0, say("A1", ago - 2, h.1, read: true))
            // Between his fifth and sixth request the agent wrote on its own: it answers none of them. Kept
            // under the last one, as the server keeps it, and not read yet, so it stands amid what he handled.
            if i == 4 { one.replies.append(say("A2", ago - 15, "The timber yard moved the delivery from Friday to Thursday morning. Someone has to be home between eight and ten.", kind: "update")) }
            long.asked.append(one)
        }
        long.asked.append(ask(11, 8, "Two hinges or three for the door?", say("A1", 6, "Three. Two hold the weight, but the door is tall and a third one in the middle keeps it straight.\n\nThe shop has steel ones in stock.")))

        let labels = ["Oak, oiled", "Birch, painted white", "Keep the old top"]
        let question = "Which top should I order for the kitchen counter? All three fit the space."
        var top = say("A1", 10, question, kind: "ask")
        top.options = labels
        var counter = Card(id: Self.counter, title: "Kitchen counter", latest: "Three tops fit the space", state: "needs",
                           asked: [ask(1, 14, "Find a new top for the kitchen counter.", top)])
        let details = ["Costs 240, ready in a week", "Costs 160, ready in three days", "Sanded and oiled again for about 30"]
        counter.options = labels.indices.map { i -> [String: Any] in
            ["id": "o\(i + 1)", "label": labels[i], "detail": details[i], "recommended": i == 0]
        }

        let boats = ["Heron", "Otter", "Kestrel", "Marten"]
        var timetable = ["Here is the whole summer timetable to the island:", "", "| Boat | Leaves | Lands | Days | Bikes | Fare |", "|---|---|---|---|---|---:|"]
        for i in 0..<12 {
            let leaves = String(format: "%02d:%02d", 7 + i, i % 2 * 30), lands = String(format: "%02d:%02d", 8 + i, i % 2 * 30 + 15)
            let days = i % 3 == 0 ? "Every day" : "Saturday and Sunday", bikes = i % 2 == 0 ? "Yes" : "On the lower deck only"
            let row: [String] = [boats[i % 4], leaves, lands, days, bikes, "\(8 + i % 4 * 2).50"]
            timetable.append("| " + row.joined(separator: " | ") + " |")
        }
        timetable += ["", "The first boat is the quiet one. Tickets are sold on the pier."]
        let table = Card(id: Self.table, title: "Ferry timetable", latest: "Twelve boats a day in summer", state: "answered",
                         asked: [ask(1, 18, "Which ferries go to the island, and which take bikes?", say("A1", 14, timetable.joined(separator: "\n")))])

        // Chinese, as test data: a long title about a leaking shed roof (patch it now or replace the felt at the
        // weekend, and clear the gutter too), his "What should we do about the roof first?", and the answer
        // "Patch it first; rain is forecast, felt needs two dry days, and I put the gutter on the same day."
        let title = "\u{540E}\u{9662}\u{6728}\u{68DA}\u{7684}\u{5C4B}\u{9876}\u{6F0F}\u{6C34}\u{FF0C}\u{5148}\u{8865}\u{4E00}\u{5757}\u{9632}\u{6C34}\u{5E03}\u{FF0C}\u{8FD8}\u{662F}\u{7B49}\u{5468}\u{672B}\u{4E00}\u{8D77}\u{6362}\u{6574}\u{5757}\u{6CB9}\u{6BE1}\u{FF0C}\u{987A}\u{4FBF}\u{628A}\u{6392}\u{6C34}\u{69FD}\u{4E5F}\u{6E05}\u{7406}\u{6389}"
        let roof = "\u{5C4B}\u{9876}\u{5148}\u{600E}\u{4E48}\u{5904}\u{7406}\u{6BD4}\u{8F83}\u{597D}\u{FF1F}"
        let patch = "\u{5148}\u{8865}\u{9632}\u{6C34}\u{5E03}\u{3002}\u{5468}\u{672B}\u{9884}\u{62A5}\u{6709}\u{96E8}\u{FF0C}\u{6CB9}\u{6BE1}\u{8981}\u{8FDE}\u{7EED}\u{4E24}\u{4E2A}\u{5E72}\u{5929}\u{624D}\u{80FD}\u{94FA}\u{597D}\u{FF1B}\u{6392}\u{6C34}\u{69FD}\u{6211}\u{6392}\u{5728}\u{540C}\u{4E00}\u{5929}\u{6E05}\u{7406}\u{3002}"
        let chinese = Card(id: Self.chinese, title: title, latest: roof, state: "answered", asked: [ask(1, 22, roof, say("A1", 18, patch))])

        let boat = Card(id: Self.boat, title: "Boat trip in June", latest: "The small boat is free on the 14th", state: "answered", asked: [
            ask(1, 34, "Is the small boat free in June?", say("A1", 30, "It is free on the 14th and the 21st. The 14th has the better tide.")),
            ask(2, 32, "How many can sail on it?", say("A1", 26, "Six people and one dog. Life jackets come with the boat.")),
        ])
        let bike = Card(id: Self.bike, title: "Bike repair", latest: "The chain is worn", state: "answered",
                        asked: [ask(1, 170, "Why does the blue bike skip gears?", say("A1", 160, "The chain is worn. A new one costs 25 and takes the shop an hour."))])

        let between: [(String, String, String?)] = [
            ("Paint for the fence", "Which paint lasts longest on the fence?", nil),
            ("Birthday cake", "Order a lemon cake for Saturday.", "Ordered. It is ready on Saturday at ten."),
            ("Compost bin", "Find a compost bin with a lid.", nil),
            ("Library books", "Renew the three library books.", "All three are renewed for four weeks."),
            ("Lawn mower", "Ask the shop about the mower.", nil),
            ("Window cleaner", "Book the window cleaner again.", "Booked for the first Monday of the month."),
            ("Bird feeder", "Where should the bird feeder hang?", nil),
            ("Spare keys", "Have two spare keys cut.", "Both keys are cut and they turn well."),
            ("Rain barrel", "How big a rain barrel do we need?", nil),
        ]
        let others = between.enumerated().map { i, b -> Card in
            let ago = 44 + 12 * Double(i)
            let done = b.2 != nil
            var card = Card(id: String(format: "th-7e0000%02x", 0xa6 + i), title: b.0, latest: b.2 ?? "Looking into it", state: done ? "answered" : "working",
                            asked: [b.2.map { ask(1, ago, b.1, say("A1", ago - 4, $0, read: true)) } ?? ask(1, ago, b.1)])
            if done { card.doneAt = Self.iso(ago - 5) }
            return card
        }
        return [long, counter, table, chinese, boat] + others + [bike]
    }

    /// The task's chat: a reply that ends with a thread's card line, which the phone leaves out.
    static func chat() -> [[String: Any]] {
        [
            ChatPlaceFixtureServer.historyRow(role: "user", text: "Is the small boat free in June?", at: iso(34)),
            ChatPlaceFixtureServer.historyRow(role: "assistant", text: "It is free on the 14th and the 21st. The 14th has the better tide.\n\n<walnut-card thread=\"\(boat)\" state=\"answered\" latest=\"The small boat is free on the 14th\"/>", at: iso(30)),
            ChatPlaceFixtureServer.historyRow(role: "user", text: "Two hinges or three for the door?", at: iso(8)),
            ChatPlaceFixtureServer.historyRow(role: "assistant", text: "Three. Two hold the weight, but the door is tall and a third one in the middle keeps it straight.\n\nThe shop has steel ones in stock.", at: iso(6)),
        ]
    }

    // MARK: What the server answers

    func list(closed: Bool) -> [String: Any] {
        locked {
            let shown = cards.filter { ($0.closed != nil) == closed }
            return ["threads": shown.map(json), "closed_count": cards.filter { $0.closed != nil }.count,
                    "shown_count": cards.filter { $0.closed == nil && $0.unread }.count]
        }
    }

    func thread(_ id: String) -> [String: Any]? { locked { cards.first { $0.id == id }.map(json) } }

    private func json(_ c: Card) -> [String: Any] {
        var words: [String: String] = [:], boxes: [String: String] = [:]
        for m in c.asked {
            words[m.id] = "acknowledged"
            for r in m.replies { words[r.id] = r.decides ? "decide" : r.acted == nil ? "read" : "acknowledged" }
            if m.replies.contains(where: \.decides) { boxes["decision"] = "decide" }
            boxes[m.id] = m.replies.contains { $0.acted == nil && !$0.decides } ? "read" : m.req != nil && m.replies.isEmpty ? "wip" : "acknowledged"
        }
        let status = c.closed != nil ? "done" : boxes["decision"] ?? (c.unread ? "read" : c.state == "working" ? "wip" : "done")
        let groups = ["decide": "needs", "read": "read", "wip": "working", "done": c.closed == nil ? "finished" : "done"]
        let forHim = status == "decide" || status == "read"
        var t: [String: Any] = [
            "id": c.id, "title": c.title, "latest": c.latest, "state": c.state, "messages": c.asked.map(json),
            "status5": ["thread": status, "boxes": boxes, "messages": words] as [String: Any], "group": groups[status] ?? "working",
            "createdAt": c.asked.first?.at ?? c.updated, "updatedAt": c.updated, "shown": forHim, "counted": forHim,
            "ackUndo": c.presses.map { ["at": $0.at, "boxes": $0.boxes] as [String: Any] },
        ]
        if let ask = c.asked.flatMap(\.replies).first(where: \.decides) {
            t.merge(["one_card": true, "options": c.options, "ask": ask.text, "reply": ask.text, "replyAt": ask.at]) { $1 }
        }
        if let at = c.doneAt { t["doneAt"] = at }
        if let at = c.closed { t["closed"] = ["how": "acked", "at": at, "by": "human"] }
        return t
    }

    private func json(_ m: Asked) -> [String: Any] {
        var out: [String: Any] = ["id": m.id, "at": m.at, "text": m.text, "via": m.re == nil && m.req != nil ? "chat" : "follow-up", "readsNothing": true]
        if let req = m.req { out["req"] = req } else { out["reactsTo"] = ["req": 1] }
        if let re = m.re { out["re"] = re; out["inBox"] = true }
        if let last = m.replies.last {
            out["answer"] = ["text": last.text, "at": last.at]
            if let acted = last.acted { out["readAt"] = acted.at }
        }
        out["replies"] = m.replies.map { r -> [String: Any] in
            var one: [String: Any] = ["id": r.id, "name": r.name, "at": r.at, "filedAt": r.at, "text": r.text, "kind": r.kind,
                                      "from": r.kind == "update" ? "summary" : r.kind]
            if !r.options.isEmpty { one["options"] = r.options }
            if let acted = r.acted { one["acted"] = ["at": acted.at, "how": acted.how] }
            return one
        }
        return out
    }

    // MARK: What he does

    /// Every reply of card `c` that `picks` names (its press's own word, `#5 A2`), changed.
    private func each(_ c: Int, _ picks: (String, Said) -> Bool, _ change: (inout Said) -> Void) {
        for m in cards[c].asked.indices {
            for r in cards[c].asked[m].replies.indices {
                let one = cards[c].asked[m].replies[r]
                if picks("#\(cards[c].asked[m].req ?? 0) \(one.name)", one) { change(&cards[c].asked[m].replies[r]) }
            }
        }
    }

    /// His Acknowledge, or his Undo of one; false when that press is not there to take back.
    func write(_ json: [String: Any], on id: String) -> Bool {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == id }) else { return true }
            if let at = (json["unack"] as? [String: Any])?["at"] as? String {
                guard let i = cards[c].presses.firstIndex(where: { $0.at == at }) else { return false }
                cards[c].presses.remove(at: i)
                each(c, { _, r in r.acted?.at == at }) { $0.acted = nil }
                cards[c].closed = nil
                return true
            }
            let names = ((json["ack_replies"] as? [[String: Any]]) ?? []).compactMap { r -> String? in
                guard let req = r["req"] as? Int, let name = r["name"] as? String else { return nil }
                return "#\(req) \(name)"
            }
            // The card's own key reads all it draws; any other write (a snooze, a watch) changes nothing here.
            let whole = json["close"] as? String == "acked", now = Self.iso(0)
            guard whole || !names.isEmpty else { return true }
            each(c, { name, r in r.acted == nil && r.kind != "ask" && (whole || names.contains(name)) }) { $0.acted = (at: now, how: "ack") }
            cards[c].presses.append((at: now, boxes: whole ? [] : names))
            // Nothing left to read, and no question of his waiting: he is through with it.
            if cards[c].state == "answered", !cards[c].unread, !cards[c].owed { cards[c].closed = now }
            return true
        }
    }

    /// His words from a card: the answer to its decision, or a reply under one of its messages.
    func send(_ json: [String: Any]) {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == json["threadId"] as? String }), let text = json["text"] as? String else { return }
            let now = Self.iso(0), re = json["threadRe"] as? String
            var his = Asked(id: newID("tm"), at: now, text: text)
            if re == nil, cards[c].state == "needs" {
                each(c, { _, r in r.decides }) { $0.acted = (at: now, how: "choice") }
            } else {
                his.req = (cards[c].asked.compactMap(\.req).max() ?? 0) + 1
                his.re = re
                if json["threadReAt"] is String, let m = cards[c].asked.firstIndex(where: { $0.id == re }) {
                    for r in cards[c].asked[m].replies.indices where cards[c].asked[m].replies[r].name == json["threadReplies"] as? String {
                        cards[c].asked[m].replies[r].acted = (at: now, how: "reply")
                    }
                }
            }
            cards[c].state = "working"
            cards[c].asked.append(his)
        }
    }

    // MARK: What the agent files

    private func file(_ text: String, on id: String, under req: Int, name: String, kind: String) {
        guard let c = cards.firstIndex(where: { $0.id == id }), let m = cards[c].asked.firstIndex(where: { $0.req == req }) else { return }
        cards[c].asked[m].replies.append(say(name, 0, text, kind: kind))
        cards[c].latest = text.components(separatedBy: ".").first ?? text
        cards[c].state = "answered"
        cards[c].closed = nil
    }

    func fileResultOfChoice() {
        locked { file("\(Self.resultWords). It comes in a week, cut to length, with the oil in the box.", on: Self.counter, under: 1, name: "A2", kind: "answer") }
    }

    func fileAnswersWhileHeTypes() {
        locked {
            file("The harbour keeps the boat for us until Friday evening.", on: Self.boat, under: 2, name: "A2", kind: "update")
            file("\(Self.lateWords), two for the price of three steel ones.", on: Self.long, under: 11, name: "A2", kind: "update")
        }
    }
}
