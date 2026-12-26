import XCTest

/// What he sees on the phone of a decision he has not made while other words come on its card, and of one he answered
/// that stands in a second place. The threads are the real server's own answers at each moment, word for word
/// (`ThreadDecisionStages`, made by tests/e2e/phone-decision-stages.test.ts; invented garden data): the page is open as
/// one moment follows the other, then the app is ended and opened again. A full-screen picture a moment.
///
/// What must hold and does not is an expected failure with its reason, not strict: the picture is the finding, and the
/// test passes as it is on the day it holds.
final class ThreadDecisionStaysUITests: XCTestCase {
    private var fixture: ChatPlaceFixtureServer?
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

    // MARK: - A decision not made yet, then other words, state done

    private static let woods = ["Larch", "Oak"], question = "Larch or oak for the raised bed?", own = "Larch costs 90 and lasts about ten years"
    private static let answered = "a card that is answered is sent with no choices beside the question it still asks, and the phone draws them from there alone"

    func testAPlainAnswerLeavesTheQuestion() throws {
        let data = try Served("1a"), card = try data.card("asks")
        try open(data, on: card)
        shot("1a-1-asked")
        asks(card, "asked")
        moves(data, to: "after-the-answer")
        shot("1a-2-after-the-answer")
        maybe(Self.answered) { self.asks(card, "after the answer") }
        try reopen(data, on: card)
        shot("1a-3-reopened")
        maybe(Self.answered) { self.asks(card, "opened again") }
    }

    func testTheReportPutsTheSameQuestionAgain() throws {
        let data = try Served("1b"), card = try data.card("asks")
        try open(data, on: card)
        shot("1b-1-asked")
        asks(card, "asked")
        moves(data, to: "after-the-answer")
        shot("1b-2-after-the-answer")
        moves(data, to: "after-the-report")
        shot("1b-3-after-the-report")
        asks(card, "after the report")
        try reopen(data, on: card)
        shot("1b-4-reopened")
        asks(card, "opened again")
    }

    // MARK: - What he answered is not asked again

    func testAPickOnOneOfTwoCards() throws {
        let data = try Served("2a"), picked = try data.card("picked"), other = try data.card("other")
        try open(data, on: other)
        shot("2a-1-asked-on-the-first-card")
        XCTAssertTrue(toCard(picked), "the second card is not on the page")
        shot("2a-2-asked-on-the-second-card")
        let wire = option("Wire", on: picked)
        XCTAssertTrue(inSight(wire), "his choice is not under his finger")
        wire.tap()
        XCTAssertTrue(pollUntil(timeout: 15) { data.sent != nil }, "his pick was not sent")
        // The server's next answers were made with this very send.
        XCTAssertEqual(data.sent?["text"] as? String, "Wire")
        XCTAssertEqual(data.sent?["threadId"] as? String, picked)
        moves(data, to: "after-his-pick")
        shot("2a-3-after-his-pick")
        let again = "the second card asked the same words under a decision of its own, so his pick ends only the one he made it on"
        maybe(again) { self.asksNoMore(other, "after his pick", data) }
        XCTAssertTrue(toCard(other), "the first card is not on the page")
        shot("2a-4-the-first-card-after-his-pick")
        try reopen(data, on: other)
        shot("2a-5-reopened")
        maybe(again) { self.asksNoMore(other, "opened again", data) }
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
        let still = "a card above that asks by itself is tied to a question of the task's report, never to one on the task's own card"
        maybe(still) { self.asksNoMore(above, "after his answer", data) }
        try reopen(data, on: above)
        shot("2c-3-reopened")
        maybe(still) { self.asksNoMore(above, "opened again", data) }
    }

    // MARK: - What must hold

    /// The card puts his question to him: its title, its own words, and both choices under his finger.
    private func asks(_ card: String, _ when: String) {
        XCTAssertTrue(says("Wood for the raised bed", on: card), "\(when): the card has no title")
        XCTAssertTrue(says(Self.question, on: card), "\(when): the question is not there")
        XCTAssertTrue(says(Self.own, on: card), "\(when): the question's own words are gone")
        for wood in Self.woods { XCTAssertTrue(inSight(option(wood, on: card)), "\(when): \(wood) cannot be pressed") }
    }

    /// The card puts nothing to him: no choice on it, and the server does not say it waits on his decision.
    private func asksNoMore(_ card: String, _ when: String, _ data: Served) {
        XCTAssertEqual(options(on: card).allElementsBoundByIndex.map(\.label), [], "\(when): choices on a question he answered")
        XCTAssertNotEqual(data.status(card), "decide", "\(when): the server says it waits on his decision")
    }

    private func maybe(_ why: String, _ check: () -> Void) {
        XCTExpectFailure(why, strict: false) { check() }
    }

    // MARK: - Steps

    private func open(_ data: Served, on card: String) throws {
        fixture = try data.serve()
        try launch(data, on: card)
    }

    private func reopen(_ data: Served, on card: String) throws {
        UITestLaunch.terminate()
        try launch(data, on: card)
    }

    private func launch(_ data: Served, on card: String) throws {
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(data.task) \(card)"])
        let field = app.secureTextFields["setup.token"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        let there = element(card).waitForExistence(timeout: 45)
        if !there { shot("the-card-never-came") }
        _ = try XCTUnwrap(there ? true : nil, "the card is not on the page")
        band = listBand(app)
        // The push that opened the page marks its card for a moment.
        rest(4)
        _ = toCard(card)
    }

    /// The server's threads are the next ones, and it says so till the phone has read them.
    private func moves(_ data: Served, to stage: String) {
        data.go(to: stage)
        var told = Date.distantPast
        let read = pollUntil(timeout: 20) {
            if !data.isRead, Date().timeIntervalSince(told) > 3 {
                _ = fixture?.publishEvent("threads-changed", data: ["task_id": data.task])
                told = Date()
            }
            return data.isRead
        }
        XCTAssertTrue(read, "the phone did not read the threads again: \(stage)")
        rest(2)
    }

    /// Card `id`'s head just under the bar.
    private func toCard(_ id: String) -> Bool {
        let el = element(id)
        guard el.waitForExistence(timeout: 8) else { return false }
        _ = scrollList(app, el, tries: 12, searches: 3, band: { self.band }) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
        return el.exists
    }

    private func inSight(_ el: XCUIElement) -> Bool {
        guard el.waitForExistence(timeout: 5) else { return false }
        _ = scrollList(app, el, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
        return el.exists && el.isHittable
    }

    private func element(_ card: String) -> XCUIElement { app.descendants(matching: .any)["org.thread.\(card)"].firstMatch }
    private func options(on card: String) -> XCUIElementQuery {
        element(card).buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND identifier != 'org.thread.option.own' AND identifier != 'org.thread.option.left'"))
    }
    private func option(_ label: String, on card: String) -> XCUIElement {
        options(on: card).matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
    }
    private func says(_ words: String, on card: String) -> Bool {
        element(card).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 5)
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func rest(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
}

/// One case of `ThreadDecisionStages`, served a moment at a time.
private final class Served: @unchecked Sendable {
    let task: String
    private let session: String, title: String, cards: [String: String], switches: [String: Any]
    private let stages: [(name: String, open: [String: Any], closed: [String: Any])]
    private let lock = NSLock()
    private var at = 0
    private var reads = 0
    private var send: [String: Any]?

    init(_ name: String) throws {
        let lines = try ThreadDecisionStages.json.split(separator: "\n").map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
        }
        let one = try XCTUnwrap(lines.first { $0["name"] as? String == name }, "no case \(name)")
        switches = try XCTUnwrap(lines.first)
        task = try XCTUnwrap(one["task"] as? String)
        session = try XCTUnwrap(one["session"] as? String)
        title = try XCTUnwrap(one["title"] as? String)
        cards = try XCTUnwrap(one["cards"] as? [String: String])
        stages = try XCTUnwrap(one["stages"] as? [[String: Any]]).map {
            (try XCTUnwrap($0["name"] as? String), try XCTUnwrap($0["open"] as? [String: Any]), try XCTUnwrap($0["closed"] as? [String: Any]))
        }
    }

    func card(_ name: String) throws -> String { try XCTUnwrap(cards[name]) }
    func go(to stage: String) {
        locked {
            guard let next = stages.firstIndex(where: { $0.name == stage }), next != at else { return }
            at = next
            reads = 0
        }
    }
    /// The phone has the threads of the moment it is.
    var isRead: Bool { locked { reads > 0 } }
    /// What the phone sent into the chat.
    var sent: [String: Any]? { locked { send } }
    /// The card's own status by the server.
    func status(_ card: String) -> String? { (thread(card)?["status5"] as? [String: Any])?["thread"] as? String }

    private func thread(_ id: String) -> [String: Any]? {
        locked { [stages[at].open, stages[at].closed].flatMap { $0["threads"] as? [[String: Any]] ?? [] }.first { $0["id"] as? String == id } }
    }
    private func list(closed: Bool) -> [String: Any] {
        locked {
            if !closed { reads += 1 }
            return closed ? stages[at].closed : stages[at].open
        }
    }
    private func took(_ body: [String: Any]) {
        locked {
            send = body
            if at + 1 < stages.count { at += 1; reads = 0 }
        }
    }
    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    private var row: [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: task, title: title, phase: "IN_PROGRESS")
        row["session_ids"] = [session]
        row["session_id"] = session
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    /// A started server that answers with the switches and the threads the real one did.
    func serve() throws -> ChatPlaceFixtureServer {
        var options = ChatPlaceFixtureServer.Options()
        options.history[session] = [ChatPlaceFixtureServer.historyRow(role: "assistant", text: "I am at work on it.", at: "2026-12-26T10:00:00.000Z")]
        let server = try ChatPlaceFixtureServer(options: options)
        server.extraRoutes = { [self] method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let own = "/api/v1/tasks/\(task)"
            switch (method, path) {
            case ("GET", "/api/v1"), ("GET", "/api/v1/"), ("GET", "/api/v1/status"):
                return (200, ["mode": "LIVE", "cloud": false, "version": "0.0.0-fixture", "serverTime": ISO8601DateFormatter().string(from: Date()),
                              "capabilities": switches["capabilities"] ?? []] as [String: Any])
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": switches["experimental"] ?? [:]], "sendCapabilities": switches["sendCapabilities"] ?? []] as [String: Any])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [row], "syncedAt": ISO8601DateFormatter().string(from: Date())] as [String: Any])
            case ("GET", own):
                return (200, ["task": row])
            case ("GET", "/api/v1/sessions/\(session)"):
                return (200, ChatPlaceFixtureServer.sessionDetail(session, task: task, title: title))
            case ("GET", "\(own)/threads"):
                return (200, list(closed: target.contains("closed=1")))
            case ("POST", "/api/v1/sessions/\(session)/messages"):
                let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                took(json)
                return (202, ["messageId": json["messageId"] as? String ?? "qm-mobile-stays"])
            case ("GET", _) where path.hasPrefix("\(own)/threads/"):
                return thread(String(path.dropFirst("\(own)/threads/".count))).map { (200, ["task_id": task, "thread": $0] as [String: Any]) }
            default:
                return nil
            }
        }
        try server.start()
        return server
    }
}
