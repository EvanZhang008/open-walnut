import XCTest

/// A Threads list that never jumps (experiment threads_feed_stable, 2026-12-06, the user: new ones
/// go at the bottom, the ones on his screen stay where they are, a red dot for what waits). Each
/// group is drawn in the order its cards entered it (the server's `entered`), never by their newest
/// change; a card entering where it would push what he sees waits behind one plain red dot until he
/// taps it; a card entering above what he sees lands with the screen held still, and a card for him
/// there gets one dot at the list's top that takes him to it.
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
    private static let needsHim = "th-f0000a09"
    private static let working = "th-f0000a05"

    /// One clock for the whole run: a card's `entered.at` never changes between reads, as the server's
    /// never does while the card stays in its group (src/core/org/thread-entered.ts).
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

    private func answered(_ id: String, _ title: String, entered: Double, updated: Double) -> [String: Any] {
        ["id": id, "title": title, "state": "answered",
         "messages": [["id": "tm-\(id.dropFirst(3))aa", "at": Self.iso(entered + 1), "text": "What about \(title.lowercased())?", "via": "chat",
                       "answer": ["text": "\(title): settled.", "at": Self.iso(entered)]]],
         "entered": ["group": "read", "at": Self.iso(entered)],
         "createdAt": Self.iso(entered + 1), "updatedAt": Self.iso(updated), "shown": true, "counted": true]
    }

    private func threads() -> [[String: Any]] {
        // The first entered first, though the second changed last (the switch off draws the shed roof
        // first): entry order, not newest change.
        var out = [answered(Self.first, "Gate hinge", entered: 50, updated: 30),
                   answered(Self.second, "Shed roof", entered: 40, updated: 5)]
        if state.has(Self.entering) { out.append(answered(Self.entering, "Fence paint", entered: 0, updated: 0)) }
        if state.has(Self.needsHim) {
            out.append(["id": Self.needsHim, "title": "Tile colour", "state": "needs",
                        "reply": "Grey or sand for the patio tiles?",
                        "messages": [["id": "tm-f0000a09aa", "at": Self.iso(1), "text": "Which tile colour?", "via": "chat",
                                      "answer": ["text": "Grey or sand for the patio tiles?", "at": Self.iso(0)]]],
                        "options": [["id": "grey", "label": "Grey"], ["id": "sand", "label": "Sand"]],
                        "entered": ["group": "needs", "at": Self.iso(0)],
                        "createdAt": Self.iso(1), "updatedAt": Self.iso(0), "shown": true, "counted": true])
        }
        out.append(["id": Self.working, "title": "Garden lights", "state": "working",
                    "messages": [["id": "tm-f0000a05aa", "at": Self.iso(20), "text": "Order the garden lights.", "via": "chat"]],
                    "entered": ["group": "working", "at": Self.iso(20)],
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

    private func launchPaired() throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(Self.first)"])
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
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
    private func settledTop(_ id: String) -> CGFloat? {
        var last: CGFloat?
        var rest: CGFloat?
        _ = pollUntil(timeout: 15) {
            let now = (try? self.moment())?.top(id)
            defer { last = now }
            if let now, let last, abs(now - last) < 0.5 { rest = now; return true }
            return false
        }
        return rest
    }

    func testAGroupKeepsItsEntryOrderAndANewCardWaitsBehindADotUntilHeTapsIt() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(app.descendants(matching: .any)["org.thread.\(Self.second)"].waitForExistence(timeout: 45), "no card for the shed roof")
        XCTAssertTrue(poll { (try? self.moment()).map { m in
            guard let a = m.top(Self.first), let b = m.top(Self.second) else { return false }
            return a < b
        } == true }, "To review is not in the order its cards entered it (the gate hinge first)")
        shot(app, "1-entry-order")

        // He reads on to the end of the list: the shed roof's foot in view, Working's head under it.
        let working = app.descendants(matching: .any)["org.threads.fold.working"].firstMatch
        // In sight means above the composer, which floats over the list's foot.
        let composer = app.descendants(matching: .any)["chat.composer"].firstMatch
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            let top = composer.exists ? min(list.upperBound, composer.frame.minY - boxClearance) : list.upperBound
            return list.lowerBound...max(list.lowerBound + 1, top)
        }
        XCTAssertTrue(scrollList(app, working, band: band) { distanceIntoBand($0, band()) }, "Working's head is not in sight under the cards")

        // A card enters To review last: its place is in view with Working's head below it, so it waits.
        state.add(Self.entering)
        let dot = app.descendants(matching: .any)["org.threads.feedDot"].firstMatch
        XCTAssertTrue(tellUntil { dot.exists }, "no dot where the new card waits")
        let rest = try moment()
        XCTAssertFalse(rest.has("org.thread.\(Self.entering)"), "the new card pushed in under what he sees")
        let numbers = rest.label("org.threads.group.read").split { !$0.isNumber }
        XCTAssertEqual(numbers, ["3"], "the head does not count the waiting card: \(rest.label("org.threads.group.read"))")
        XCTAssertEqual(dot.label, "Show new card")
        let before = try XCTUnwrap(rest.top(Self.second))
        let headBefore = try XCTUnwrap(rest.frame("org.threads.fold.working")).minY
        shot(app, "2-dot-waiting")

        dot.tap()
        XCTAssertTrue(poll { (try? self.moment()).map { m in
            guard let b = m.top(Self.second), let c = m.top(Self.entering) else { return false }
            return c > b
        } == true }, "his tap did not land the card after the shed roof")
        let after = try moment()
        XCTAssertEqual(try XCTUnwrap(after.top(Self.second)), before, accuracy: 1, "the cards he sees moved as it landed")
        XCTAssertFalse(after.has("org.threads.feedDot"), "the dot stayed after it landed")
        // It landed in its place: Working's head moved down by the new card, nothing above it moved.
        let landed = try XCTUnwrap(after.frame("org.thread.\(Self.entering)"))
        let headAfter = try XCTUnwrap(after.frame("org.threads.fold.working")).minY
        XCTAssertEqual(headAfter - headBefore, landed.height + 12, accuracy: 2, "Working's head did not make room for the card exactly")
        shot(app, "3-landed")
    }

    func testACardEnteringAboveWhatHeSeesKeepsTheScreenStillAndTheTopDotTakesHimToIt() throws {
        try startFixture()
        let app = try launchPaired()
        self.app = app
        XCTAssertTrue(app.descendants(matching: .any)["org.thread.\(Self.first)"].waitForExistence(timeout: 45), "no card for the gate hinge")
        // Where the gate hinge rests once the opening scroll has settled (two reads alike).
        let held = try XCTUnwrap(settledTop(Self.first), "the gate hinge never came to rest")
        shot(app, "4-before-needs")

        // A card for him enters Needs you, above every card he sees (the group did not exist yet).
        state.add(Self.needsHim)
        let top = app.descendants(matching: .any)["org.threads.feedTopDot"].firstMatch
        XCTAssertTrue(tellUntil { top.exists }, "no dot at the list's top for the card that came in above")
        let still = try XCTUnwrap(settledTop(Self.first), "the gate hinge never came to rest after the card came in")
        XCTAssertEqual(still, held, accuracy: 1, "the card he sees was pushed down by the card above it")
        XCTAssertEqual(top.label, "Go to new card")
        shot(app, "5-held-still-top-dot")

        top.tap()
        let card = app.descendants(matching: .any)["org.thread.\(Self.needsHim)"].firstMatch
        XCTAssertTrue(poll { card.exists && card.isHittable }, "the top dot did not take him to the new card")
        XCTAssertTrue(poll { !top.exists }, "the top dot stayed once the card was in view")
        shot(app, "6-at-new-card")
    }
}
