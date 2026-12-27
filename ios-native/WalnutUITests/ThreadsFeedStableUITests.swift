import XCTest

/// A Threads list newest first that never jumps (experiment threads_feed_stable, 2026-12-06, the user:
/// the ones on his screen stay where they are, a red dot for what waits; 2026-12-23: newest to
/// oldest). Each group is ordered by when its cards last had new content (the server's `changedAt`),
/// never by another change; a card entering where it would push what he sees waits behind one plain
/// red dot until he taps it, except at the list's very top, where it shows at once; a card entering above what he sees lands with the screen held still,
/// and a card for him there gets one dot at the list's top that takes him to it.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsFeedStableUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = FixtureState()
    private var app: XCUIApplication?

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let first = "th-f0000a01"
    private static let second = "th-f0000a02"
    private static let entering = "th-f0000a03"
    private static let later = "th-f0000a04"
    private static let needsHim = "th-f0000a09"
    /// The newest of the older cards.
    private static let lamp = "th-f0000b01"
    private static let working = "th-f0000a05"
    /// The first card's thread goes on: the server has it in Working from the next read.
    private static let goesOn = "first goes on"

    /// One clock for the whole run: a card's `changedAt` never changes between reads, as the server's
    /// never does while it has nothing new.
    private static let base = Date()
    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: base.addingTimeInterval(-minutesAgo * 60))
    }

    /// What the fixture serves now: the cards added during the test.
    final class FixtureState: @unchecked Sendable {
        private let lock = NSLock()
        private var added: [String] = []
        func add(_ id: String) { lock.lock(); defer { lock.unlock() }; added.append(id) }
        func has(_ id: String) -> Bool { lock.lock(); defer { lock.unlock() }; return added.contains(id) }
    }

    private func answered(_ id: String, _ title: String, changed: Double, updated: Double, words: String = "settled") -> [String: Any] {
        ["id": id, "title": title, "state": "answered",
         "messages": [["id": "tm-\(id.dropFirst(3))aa", "at": Self.iso(changed + 1), "text": "What about \(title.lowercased())?", "via": "chat",
                       "answer": ["text": "\(title): \(words).", "at": Self.iso(changed)]]],
         "changedAt": Self.iso(changed),
         "createdAt": Self.iso(changed + 1), "updatedAt": Self.iso(updated), "shown": true, "counted": true]
    }

    private func threads() -> [[String: Any]] {
        // The first has the newest words, though the second was written to last (his Acknowledge, a rename).
        var out = [answered(Self.second, "Shed roof", changed: state.has(Self.second) ? -1 : 40, updated: 5,
                            words: state.has(Self.second) ? "settled again" : "settled"),
                   answered(Self.first, "Gate hinge", changed: 30, updated: 30)
                       .merging(state.has(Self.goesOn) ? ["state": "working", "shown": false, "counted": false] : [:]) { $1 }]
        // Older cards under them, so the list is longer than the screen.
        for (i, title) in ["Porch lamp", "Gutter guard", "Mail box", "Back step"].enumerated() {
            out.append(answered("th-f0000b0\(i + 1)", title, changed: 60 + Double(i), updated: 60 + Double(i)))
        }
        if state.has(Self.later) { out.append(answered(Self.later, "Lawn edge", changed: -0.5, updated: -0.5)) }
        if state.has(Self.entering) { out.append(answered(Self.entering, "Fence paint", changed: 0, updated: 0)) }
        if state.has(Self.needsHim) {
            out.append(["id": Self.needsHim, "title": "Tile colour", "state": "needs",
                        "reply": "Grey or sand for the patio tiles?",
                        "messages": [["id": "tm-f0000a09aa", "at": Self.iso(1), "text": "Which tile colour?", "via": "chat",
                                      "answer": ["text": "Grey or sand for the patio tiles?", "at": Self.iso(0)]]],
                        "options": [["id": "grey", "label": "Grey"], ["id": "sand", "label": "Sand"]],
                        "changedAt": Self.iso(-1),
                        "createdAt": Self.iso(1), "updatedAt": Self.iso(0), "shown": true, "counted": true])
        }
        out.append(["id": Self.working, "title": "Garden lights", "state": "working",
                    "messages": [["id": "tm-f0000a05aa", "at": Self.iso(20), "text": "Order the garden lights.", "via": "chat"]],
                    "changedAt": Self.iso(20),
                    "createdAt": Self.iso(20), "updatedAt": Self.iso(20), "shown": false])
        return out
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring move", phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        row["threads_on"] = true
        row["threads_only"] = true
        return row
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    private func startFixture() throws {
        let server = try ChatPlaceFixtureServer()
        server.extraRoutes = { [weak self] method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_feed_stable": true,
                ]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                let list = self?.threads() ?? []
                return (200, ["threads": list, "closed_count": 0, "shown_count": list.filter { $0["shown"] as? Bool == true }.count])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launchPaired(_ extra: [String] = []) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.first)"] + extra)
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeWhole(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func poll(_ ok: () -> Bool) -> Bool { pollUntil(timeout: 15, ok) }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// The server says the node's threads changed, again every few seconds until `done` (a feed that
    /// reconnected missed one).
    private func tellUntil(_ done: () -> Bool) -> Bool {
        let server = fixture
        var told = Date.distantPast
        return pollUntil(timeout: 30) {
            if Date().timeIntervalSince(told) > 3 {
                _ = server?.publishEvent("threads-changed", data: ["task_id": Self.taskID])
                told = Date()
            }
            return done()
        }
    }

    /// The app at one moment (OneMoment.swift): where each card's top is.
    private struct Moment {
        let root: XCUIElementSnapshot
        func top(_ id: String) -> CGFloat? { root.first(id: "org.thread.\(id)")?.frame.minY }
        func has(_ id: String) -> Bool { root.first(id: id) != nil }
        func label(_ id: String) -> String { root.first(id: id)?.label ?? "" }
        func frame(_ id: String) -> CGRect? { root.first(id: id)?.frame }
    }
    private func moment() throws -> Moment { Moment(root: try XCTUnwrap(app).snapshot()) }

    /// Card `id`'s top once two reads a moment apart agree (the list at rest), nil if it never rests.
    private func settledTop(_ id: String, still seconds: TimeInterval = 0) -> CGFloat? {
        var last: CGFloat?
        var rest: CGFloat?
        var since = Date()
        _ = pollUntil(timeout: 15) {
            let now = (try? self.moment())?.top(id)
            defer { last = now }
            guard let now, let last, abs(now - last) < 0.5 else { since = Date(); return false }
            guard Date().timeIntervalSince(since) >= seconds else { return false }
            rest = now
            return true
        }
        return rest
    }

    /// The list off its very top by a finger's width: 8 to 31 pt, its first head still in sight.
    private func nudgeDown(_ app: XCUIApplication) throws {
        app.swipeDown()
        // The pull may read the list again, which holds it lower for a moment.
        let top = try XCTUnwrap(settledTop(Self.first, still: 2), "the list never came to rest at its top")
        // The touch slop takes some of the first drag.
        var moved = drag(app, by: -28, from: top)
        // On a slow machine the list glides past the finger (a 28 pt drag went 144 pt, GitHub 2026-12-23):
        // what is tested starts from this place, so it is brought there by one more drag.
        if !(8..<32).contains(moved) { moved = drag(app, by: moved < 8 ? -20 : moved - 17, from: top) }
        XCTAssertTrue((8..<32).contains(moved), "the list stands \(moved) pt off its top, not a finger's width")
    }

    /// One slow drag; how far the list stands from `top` then.
    private func drag(_ app: XCUIApplication, by dy: CGFloat, from top: CGFloat) -> CGFloat {
        let at = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        at.press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: .slow, thenHoldForDuration: 1)
        return top - (settledTop(Self.first) ?? top)
    }

    /// Card `id`'s top is where he sees it.
    private func inSight(_ app: XCUIApplication, _ id: String) -> Bool {
        guard let y = try? moment().top(id) else { return false }
        return y > app.navigationBars.firstMatch.frame.maxY - 4 && y < listBand(app).upperBound
    }

    /// `upper` is drawn above `lower`.
    private func above(_ upper: String, _ lower: String) -> Bool {
        guard let m = try? moment(), let a = m.top(upper), let b = m.top(lower) else { return false }
        return a < b
    }

    func testAtTheVeryTopANewCardShowsAtOnceAndOneThatWaitedShowsOnceHeIsBackThere() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(app.descendants(matching: .any)["org.thread.\(Self.first)"].waitForExistence(timeout: 45), "no card for the gate hinge")
        app.swipeDown()
        XCTAssertNotNil(settledTop(Self.first), "the list never came to rest at its top")

        state.add(Self.entering)
        XCTAssertTrue(tellUntil { self.above(Self.entering, Self.first) }, "at the very top the new card did not show first")
        XCTAssertFalse(try moment().has("org.threads.feedDot"), "a dot at the very top")
        shot(app, "7-new-card-at-top")

        try nudgeDown(app)
        state.add(Self.later)
        let dot = app.descendants(matching: .any)["org.threads.feedDot"].firstMatch
        XCTAssertTrue(tellUntil { dot.exists }, "scrolled down, the next card does not wait behind a dot")
        shot(app, "8-scrolled-dot")
        app.swipeDown()
        XCTAssertTrue(poll { self.above(Self.later, Self.entering) }, "back at the very top the waiting card did not show")
        XCTAssertFalse(try moment().has("org.threads.feedDot"), "the dot stayed at the very top")
        shot(app, "9-back-at-top")

        // A decision, the newest, comes up above them all: at the very top it is in his sight, never above it.
        state.add(Self.needsHim)
        XCTAssertTrue(tellUntil { self.above(Self.needsHim, Self.later) && self.inSight(app, Self.needsHim) }, "the card for him is not in sight at the very top")
        XCTAssertFalse(try moment().has("org.threads.feedTopDot"), "a dot at the very top")
        shot(app, "10-needs-you-at-top")
    }

    func testAGroupIsNewestFirstAndANewCardWaitsBehindADotUntilHeTapsIt() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(app.descendants(matching: .any)["org.thread.\(Self.second)"].waitForExistence(timeout: 45), "no card for the shed roof")
        XCTAssertTrue(poll { (try? self.moment()).map { m in
            guard let a = m.top(Self.first), let b = m.top(Self.second) else { return false }
            return a < b
        } == true }, "the card with the newest words (the gate hinge) is not first")

        // The group's head in view, its first card under it: where a new card's place is.
        let head = app.descendants(matching: .any)["org.threads.group.needs"].firstMatch
        XCTAssertTrue(scrollList(app, head, band: { listBand(app) }) { distanceIntoBand($0, listBand(app)) }, "the group's head is not in sight")
        try nudgeDown(app)
        _ = try XCTUnwrap(settledTop(Self.first), "the gate hinge never came to rest")
        // Its key, not the card's own frame: that grows by the dot, which stands over the card's top.
        let key = { (m: Moment) in m.root.first(id: "org.thread.\(Self.first)")?.first(id: "org.thread.box.ack")?.frame.minY }
        let before = try XCTUnwrap(key(try moment()), "the gate hinge has no Acknowledge")
        shot(app, "1-newest-first")

        state.add(Self.entering)
        let dot = app.descendants(matching: .any)["org.threads.feedDot"].firstMatch
        XCTAssertTrue(tellUntil { dot.exists }, "no dot where the new card waits")
        let rest = try moment()
        XCTAssertFalse(rest.has("org.thread.\(Self.entering)"), "the new card pushed in over what he sees")
        let numbers = rest.label("org.threads.group.needs").split { !$0.isNumber }
        XCTAssertEqual(numbers, ["7"], "the head does not count the waiting card: \(rest.label("org.threads.group.needs"))")
        XCTAssertEqual(dot.label, "Show new card")
        XCTAssertEqual(try XCTUnwrap(key(rest)), before, accuracy: 1, "the card he sees moved while the new one waits")
        shot(app, "2-dot-waiting")

        dot.tap()
        XCTAssertTrue(poll { (try? self.moment()).map { m in
            guard let a = m.top(Self.first), let c = m.top(Self.entering) else { return false }
            return c < a
        } == true }, "his tap did not land the card at the top of its group")
        XCTAssertTrue(inSight(app, Self.entering), "the card he asked for landed out of his sight")
        XCTAssertFalse(try moment().has("org.threads.feedDot"), "the dot stayed after it landed")
        shot(app, "3-landed")

        // New words on a card he sees: it stays where it is (he may be typing in it), with no dot.
        let last = app.descendants(matching: .any)["org.thread.\(Self.second)"].firstMatch
        XCTAssertTrue(scrollList(app, last, band: { listBand(app) }) { distanceIntoBand($0, listBand(app)) }, "the shed roof is not in sight")
        let held = try XCTUnwrap(settledTop(Self.second), "the shed roof never came to rest")
        state.add(Self.second)
        XCTAssertTrue(tellUntil { last.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "settled again")).firstMatch.exists },
                      "the new words did not come")
        XCTAssertEqual(try XCTUnwrap(settledTop(Self.second)), held, accuracy: 1, "the card he reads moved as its new words came")
        XCTAssertFalse(try moment().has("org.threads.feedDot"), "a card he already had waits behind a dot")
        shot(app, "4-new-words-in-place")
    }

    func testACardEnteringAboveWhatHeSeesKeepsTheScreenStillAndTheTopDotTakesHimToIt() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(app.descendants(matching: .any)["org.thread.\(Self.first)"].waitForExistence(timeout: 45), "no card for the gate hinge")
        XCTAssertNotNil(settledTop(Self.first), "the gate hinge never came to rest")
        // Past the newest card: the top of the group, where a new card goes, is above what he sees.
        let lamp = app.descendants(matching: .any)["org.thread.\(Self.lamp)"].firstMatch
        XCTAssertTrue(scrollList(app, lamp) { frame in
            let to = listBand(app).lowerBound + 16 - frame.minY
            return abs(to) < 12 ? 0 : to
        }, "the second card did not come to the list's top")
        XCTAssertFalse(inSight(app, Self.first), "the list did not scroll past its newest card")
        let seen = try XCTUnwrap(([Self.lamp] + (2...4).map { "th-f0000b0\($0)" }).first { inSight(app, $0) }, "no older card in sight")
        let held = try XCTUnwrap(settledTop(seen), "the card he sees never came to rest")
        shot(app, "4-before-needs")

        // A decision enters Needs you, newest first: above every card he sees.
        state.add(Self.needsHim)
        let top = app.descendants(matching: .any)["org.threads.feedTopDot"].firstMatch
        XCTAssertTrue(tellUntil { top.exists }, "no dot at the list's top for the card that came in above")
        let still = try XCTUnwrap(settledTop(seen), "the card he sees never came to rest after the card came in")
        XCTAssertEqual(still, held, accuracy: 1, "the card he sees was pushed down by the card above it")
        XCTAssertEqual(top.label, "Go to new card")
        shot(app, "5-held-still-top-dot")

        top.tap()
        let card = app.descendants(matching: .any)["org.thread.\(Self.needsHim)"].firstMatch
        XCTAssertTrue(poll { card.exists && card.isHittable }, "the top dot did not take him to the new card")
        XCTAssertTrue(poll { !top.exists }, "the top dot stayed once the card was in view")
        shot(app, "6-at-new-card")
    }

    // MARK: - The card he writes in

    /// The first card's field, once he pressed `id` on that card.
    private func writing(_ app: XCUIApplication, in id: String) throws -> XCUIElement {
        let card = app.descendants(matching: .any)["org.thread.\(Self.first)"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the gate hinge")
        let input = card.descendants(matching: .any)["org.thread.followUp.\(Self.first).input"].firstMatch
        XCTAssertTrue(revealInList(app, input), "its field is not in sight")
        let press = card.descendants(matching: .any)[id].firstMatch
        XCTAssertTrue(press.exists, "no \(id) on the card")
        press.tap()
        return input
    }

    /// The server moves his card to Working while a new card comes: read once the new one waits.
    private func serverMovesHisCard() {
        state.add(Self.goesOn)
        state.add(Self.entering)
        XCTAssertTrue(tellUntil { self.waits() }, "the news was not read")
    }
    private func waits() -> Bool {
        guard let m = try? moment() else { return false }
        return m.has("org.threads.feedDot") || m.has("org.threads.feedTopDot") || m.has("org.thread.\(Self.entering)")
    }

    /// "I was typing and suddenly it was gone" (2026-12-23): his card's thread changed group, so it was
    /// drawn anew there and the keyboard went with the old one.
    func testTheCardHeTypesInStaysWhenItsThreadGoesToAnotherGroup() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        let input = try writing(app, in: "org.thread.followUp.\(Self.first).input")
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "the field got no keyboard")
        input.typeText("Oil it ")
        let held = try XCTUnwrap(settledTop(Self.first), "his card never came to rest")
        shot(app, "w1-typing")
        serverMovesHisCard()
        XCTAssertEqual(try XCTUnwrap(settledTop(Self.first), "his card is gone"), held, accuracy: 1, "his card moved while he typed")
        XCTAssertTrue(app.keyboards.element.exists, "the keyboard went away while he typed")
        // It stands there, but nothing of it needs him: the group's count leaves it out.
        XCTAssertTrue(try moment().label("org.threads.group.needs").contains("1 moved"), "the head does not say one is only kept there")
        // Typed to the app, never to the field: a tap of the test's own would hide a lost cursor.
        app.typeText("tonight")
        XCTAssertTrue(poll { input.value as? String == "Oil it tonight" }, "his words read \(input.value ?? "nothing")")
        shot(app, "w2-still-typing")
    }

    /// The same with his voice in it: the take goes on, and its words land in the field he spoke into.
    func testTheCardHeSpeaksIntoStaysWhenItsThreadGoesToAnotherGroup() throws {
        try startFixture()
        let app = try launchPaired(["-walnut.debug.dictationText", "Oil it tonight"])
        self.app = app
        let input = try writing(app, in: "voice-mic.thread-follow-up")
        let stop = app.descendants(matching: .any)["voice.thread-follow-up.voiceStop"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 10), "no take started")
        let held = try XCTUnwrap(settledTop(Self.first), "his card never came to rest")
        serverMovesHisCard()
        XCTAssertTrue(stop.exists, "his take was cut")
        XCTAssertEqual(try XCTUnwrap(settledTop(Self.first), "his card is gone"), held, accuracy: 1, "his card moved while he spoke")
        shot(app, "w3-still-speaking")
        stop.tap()
        XCTAssertTrue(poll { (input.value as? String ?? "").contains("Oil it tonight") }, "his words read \(input.value ?? "nothing")")
        XCTAssertEqual(try XCTUnwrap(settledTop(Self.first), "his card is gone"), held, accuracy: 60, "his card left once his words were in")
        shot(app, "w4-words-in")
    }
}
