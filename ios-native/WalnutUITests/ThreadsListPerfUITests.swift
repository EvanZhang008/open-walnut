import XCTest

/// What a heavy Threads list costs on the phone: a page with many long answers must scroll without
/// stutter and answer taps without lag. The fixture is a heavy page: 40 open threads (four
/// waiting on a decision, 28 answered with two to eight boxes of long Markdown each, eight in
/// progress, two watched, three under a parent) and 10 closed. One test flings the list up and down
/// under XCTest's scroll metrics; the other taps group heads, Acknowledge keys and a box's own
/// Follow up field. Both print what the app counted (`OrgThreadsPerf`, DEBUG with
/// `-walnut.debugThreadsPerf`): body evaluations, Markdown parses, frame gaps, and each tap's stall
/// (from the tap to the next frame). Simulator numbers compare only with the same simulator.
///
/// Paired to `ChatPlaceFixtureServer` (a loopback server this runner hosts: no Walnut, nobody's data).
final class ThreadsListPerfUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID

    private static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private static func id(_ n: Int) -> String { String(format: "th-7a%06x", n) }

    private static let topics = [
        "Garden shed roof", "Seed order", "Fence paint", "Gutter clean", "Porch light", "Kitchen tiles",
        "Boiler service", "Window seals", "Attic insulation", "Driveway gravel", "Hedge trim", "Water butt",
        "Compost bins", "Greenhouse glass", "Patio slabs", "Gate hinge", "Bird feeders", "Tool rack",
        "Bike shelter", "Pond pump", "Raised beds", "Lawn feed", "Path lights", "Log store",
        "Chimney sweep", "Drain survey", "Loft ladder", "Porch steps", "Side gate", "Wall ties",
        "Damp check", "Shed lock", "Paint order", "Trellis", "Rain chain", "Leaf blower",
        "Skip hire", "Mower blades", "Hose reel", "Soil test",
    ]

    /// A long answer as the agents write them: a lead line, bold-led bullets, a numbered list, a path,
    /// and every third one a small table. Each is its own text (no two cards share a parse).
    private static func answer(_ t: Int, _ m: Int) -> String {
        let topic = topics[t % topics.count].lowercased()
        var s = "**Done for the \(topic), step \(m + 1):** the crew checked the north side and the shed, "
            + "and wrote down what they found before anything was ordered.\n\n"
        let parts = ["Roof", "Walls", "Gutters", "Doors", "Paint", "Budget", "Timing"]
        for (k, p) in parts.enumerated() {
            s += "- **\(p):** item \(t)-\(m)-\(k) on the \(topic) needs a second look; the quote came in at "
                + "\(120 + t * 7 + k * 13) and the supplier can deliver `batch-\(t)-\(m)-\(k)` on Thursday morning.\n"
        }
        s += "\n### What happens next\n\n"
        s += "1. Book the crew for the \(topic) once the parts arrive.\n2. Send you the photos from the visit.\n"
            + "3. Close this out when you have seen them.\n\n"
        if (t + m) % 3 == 0 {
            s += "| Part | Cost | When |\n|---|---|---|\n| Tiles \(t) | \(40 + m) | Thu |\n| Nails | 6 | Thu |\n| Labour \(m) | 180 | Fri |\n\n"
        }
        s += "The full notes are in /tmp/garden/notes-\(t)-\(m).md."
        return s
    }

    private static func ask(_ t: Int, _ m: Int) -> String {
        "What did they find on the \(topics[t % topics.count].lowercased()) (\(m + 1))?"
    }

    /// `count` messages, each answered; the first `read` of them he has read.
    private static func messages(_ t: Int, count: Int, read: Int, from minutes: Double) -> [[String: Any]] {
        (0..<count).map { m in
            let at = minutes - Double(m) * 3
            var msg: [String: Any] = ["id": String(format: "tm-7a%04x%02x", t, m), "at": iso(at), "text": ask(t, m), "via": "chat",
                                      "answer": ["text": answer(t, m), "at": iso(at - 1)]]
            if m < read { msg["readAt"] = iso(at - 1.5) }
            return msg
        }
    }

    private static let options: [[String: Any]] = [
        ["id": "o1", "label": "Go ahead with the first quote", "recommended": true],
        ["id": "o2", "label": "Wait for the second quote"],
        ["id": "o3", "label": "Drop it for this year"],
    ]

    /// The first decision card: the push opens the page on it.
    static let firstDecision = id(0)
    static let parentID = id(32)

    static let threads: [[String: Any]] = {
        var out: [[String: Any]] = []
        // Four waiting on his decision.
        for t in 0..<4 {
            let msgs = messages(t, count: 2, read: 1, from: 30 + Double(t))
            out.append(["id": id(t), "title": topics[t] + " choice", "state": "needs", "one_card": true, "options": options,
                        "reply": "Which way for the \(topics[t].lowercased())? " + answer(t, 9), "replyAt": iso(28),
                        "messages": msgs, "changedAt": iso(28 + Double(t)),
                        "createdAt": iso(40), "updatedAt": iso(28), "shown": true, "counted": true])
        }
        // 28 answered, two to four boxes each; every fifth carries eight messages, five of them read (Earlier).
        for t in 4..<32 {
            let long = t % 5 == 0
            var row: [String: Any] = ["id": id(t), "title": topics[t], "state": "answered",
                                      "messages": messages(t, count: long ? 8 : 2 + t % 3, read: long ? 5 : 0, from: 300 - Double(t) * 8),
                                      "changedAt": iso(60 + Double(t) * 5),
                                      "createdAt": iso(400), "updatedAt": iso(200 - Double(t) * 5), "shown": true, "counted": true]
            if t == 6 || t == 11 { row["watched"] = ["at": iso(500)] }
            if (29..<32).contains(t) {
                row["branchOf"] = ["id": parentID, "name": topics[32], "by": "node", "at": iso(300), "via": "said"]
            }
            out.append(row)
        }
        // Eight in progress, everything read.
        for t in 32..<40 {
            out.append(["id": id(t), "title": topics[t], "state": "working",
                        "messages": messages(t, count: 2, read: 2, from: 600 - Double(t) * 4),
                        "changedAt": iso(500 + Double(t)),
                        "createdAt": iso(700), "updatedAt": iso(500), "shown": false])
        }
        return out
    }()

    /// Ten closed (Done): the closed read (`closed=1`).
    static let closed: [[String: Any]] = (40..<50).map { t in
        ["id": id(t), "title": topics[t % topics.count] + " (done)", "state": "answered",
         "messages": messages(t, count: 2, read: 2, from: 2000 - Double(t) * 10),
         "closed": ["how": "acked", "at": iso(1500), "by": "human"],
         "createdAt": iso(3000), "updatedAt": iso(1500), "shown": false, "counted": false]
    }

    private static func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: "Plan the spring planting", phase: "IN_PROGRESS")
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

    /// The thread switches this test turns on, so the list renders with all of these features active.
    private static let experiments: [String: Any] = [
        "threads_modes": true, "threads_close_settled": true, "threads_done_group": true, "threads_reply_is_card": true,
        "threads_reply_tag": true, "threads_one_matter": true, "threads_card_boxes": true,
        "threads_ack_stays": true, "threads_box_input": true, "threads_feed_stable": true, "threads_fold_by_state": true,
        "threads_layers": true, "threads_layers_auto": true, "threads_card_stream": true, "threads_one_card": true,
        "threads_ask_is_needs": true, "ack_means_known": true,
    ]

    /// The same with the lighter page.
    private static let lighter: [String: Any] = experiments.merging([
        "threads_keys_below": true, "threads_conversation_status": true, "threads_ack_clear": true, "threads_light_card_phone_2": true,
        "threads_card_view": true,
    ]) { $1 }

    private func startFixture(_ switches: [String: Any] = experiments) throws {
        let server = try ChatPlaceFixtureServer()
        server.extraRoutes = { method, target, _ in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": switches]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow()], "syncedAt": Self.iso(0)])
            case ("GET", task):
                return (200, ["task": Self.taskRow()])
            case ("GET", "\(task)/threads"):
                let shown = Self.threads.filter { $0["shown"] as? Bool == true }.count
                return (200, ["threads": target.contains("closed=1") ? Self.closed : Self.threads,
                              "closed_count": Self.closed.count, "shown_count": shown])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                return (200, ["ok": true])
            default:
                return nil
            }
        }
        try server.start()
        fixture = server
    }

    private func launch(_ extra: [String] = [], on opened: String = firstDecision) throws -> XCUIApplication {
        let server = try XCTUnwrap(fixture).url
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token,
                                       "-walnut.debugThreadsPerf", "YES",
                                       "-walnut.debugThreadPush", "\(Self.taskID) \(opened)"] + extra)
        app.pairIfAsked(token)
        XCTAssertTrue(element(app, "org.thread.\(opened)").waitForExistence(timeout: 60), "the heavy list did not show")
        XCTAssertTrue(element(app, "debug.threadsPerf").isThere(within: 10), "no perf probe (a DEBUG build?)")
        // The reveal's checks end, the reads land.
        Thread.sleep(forTimeInterval: 4)
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// The app's counters now.
    private func perf(_ app: XCUIApplication) -> [String: String] {
        var out: [String: String] = [:]
        for pair in element(app, "debug.threadsPerf").label.split(separator: " ") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { out[kv[0]] = kv[1] }
        }
        return out
    }

    private static let counted = ["list", "card", "boxStack", "boxRow", "markdown", "parse", "replyBox", "sections", "boxes",
                                  "frames", "hitches", "hitchMs", "over50", "over100", "over250", "skipped"]

    /// What changed between two reads, as one evidence line.
    private func report(_ phase: String, _ a: [String: String], _ b: [String: String]) {
        let deltas = Self.counted.map { k in "\(k)=\((Int(b[k] ?? "") ?? 0) - (Int(a[k] ?? "") ?? 0))" }
        let tapsBefore = (a["taps"] ?? "").split(separator: ",").count
        let taps = (b["taps"] ?? "").split(separator: ",").dropFirst(tapsBefore)
        print("[evidence] \(phase): \(deltas.joined(separator: " ")) worstMsSoFar=\(b["worstMs"] ?? "?") worstFrameSinceTapMs=\(b["worstSinceTapMs"] ?? "?") tapStallsMs=\(taps.joined(separator: ","))")
    }

    private func poll(_ seconds: TimeInterval, _ ok: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if ok() { return true }
            Thread.sleep(forTimeInterval: 0.05)
        }
        return ok()
    }

    /// One fling of the list (up: toward its end), from the middle of the screen, then its glide.
    private func fling(_ app: XCUIApplication, up: Bool) {
        let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.68 : 0.3))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.3 : 0.68))
        origin.press(forDuration: 0.02, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0)
        Thread.sleep(forTimeInterval: 1.2)
    }

    /// Waits until `el` holds still (a tap on a list still gliding only stops the glide).
    private func settle(_ el: XCUIElement) {
        var last = el.frame
        _ = poll(10) {
            Thread.sleep(forTimeInterval: 0.4)
            let now = el.frame
            defer { last = now }
            return now == last
        }
    }

    // MARK: - The tests

    func testFlingingTheHeavyListUpAndDown() throws {
        try startFixture()
        let app = try launch()
        shot(app, "heavy-top")
        let before = perf(app)
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(metrics: [XCTOSSignpostMetric.scrollDraggingMetric, XCTOSSignpostMetric.scrollDecelerationMetric], options: options) {
            for _ in 0..<4 { fling(app, up: true) }
            for _ in 0..<4 { fling(app, up: false) }
        }
        // His fingers' scrolls are recorded, a line of numbers each, a second after the list stands still.
        XCTAssertTrue(poll(10) { (Int((perf(app)["record"] ?? "").split(separator: "/").first ?? "") ?? 0) > 0 }, "no scroll was recorded: \(perf(app)["record"] ?? "nil")")
        let after = perf(app)
        print("[evidence] the last scroll's record (frames/late/worstMs/empty/lateMs/over50): \(after["record"] ?? "none")")
        report("scroll (\(options.iterationCount + 1) rounds of 4 flings up and 4 down)", before, after)
        fling(app, up: true)
        shot(app, "heavy-scrolled")
    }

    /// The list scrolls itself (a DEBUG driver, one step a frame at a fling's speed) with no test
    /// query meanwhile: an XCTest drag snapshots the whole accessibility tree around each gesture,
    /// which on this page holds the main thread longer than the scroll does, and his phone takes no
    /// such snapshot. The driver's own frames are the evidence.
    /// The lighter page under the same flings. Once it stands still it takes nothing away and brings nothing back: on 2027-01-01 its
    /// fixed places took the turns of the cards that should have gone, for ever, and a long page stopped for seconds at a fling.
    func testFlingingTheLighterPageAndItsRest() throws {
        continueAfterFailure = true
        try startFixture(Self.lighter)
        let app = try launch()
        XCTAssertTrue(element(app, "org.threads.count").isThere(within: 20), "this is not the lighter page")
        shot(app, "lighter-top")
        func changes(_ p: [String: String]) -> [Int] { ["dropped", "builtCard", "builtBox"].map { Int(p[$0] ?? "") ?? -1 } }
        for round in 1...3 {
            let before = perf(app)
            for _ in 0..<8 { fling(app, up: true) }
            for _ in 0..<8 { fling(app, up: false) }
            Thread.sleep(forTimeInterval: 4)
            let stands = perf(app)
            Thread.sleep(forTimeInterval: 2)
            let still = perf(app)
            report("lighter page, round \(round)", before, stands)
            print("[evidence] lighter page, round \(round): dropped, cards, boxes \(changes(before)) -> \(changes(stands)), two seconds later \(changes(still))")
            XCTAssertEqual(changes(still), changes(stands), "round \(round): it goes on working while it stands still")
        }
        print("[evidence] the last scroll's record (frames/late/worstMs/empty/lateMs/over50): \(perf(app)["record"] ?? "none")")
        shot(app, "lighter-after")
    }

    func testTheHeavyListScrollingItselfWithNoTestQuery() throws {
        try startFixture()
        let app = try launch(["-walnut.debugThreadsAutoScroll", "20"])
        // The driver starts 8 s after the launch's first read and runs 20 s: nothing reads meanwhile.
        Thread.sleep(forTimeInterval: 32)
        let after = perf(app)
        let auto = (after["auto"] ?? "none").split(separator: "/").map(String.init)
        XCTAssertEqual(auto.count, 8, "the driver did not run: \(after["auto"] ?? "nil")")
        guard auto.count == 8 else { return }
        print("[evidence] self-scroll 20 s: frames=\(auto[0]) hitches=\(auto[1]) hitchMs=\(auto[2]) over50=\(auto[3]) over100=\(auto[4]) over250=\(auto[5]) worstMs=\(auto[6]) points=\(auto[7]) list=\(after["list"] ?? "?") card=\(after["card"] ?? "?")")
        XCTAssertGreaterThan(Int(auto[7]) ?? 0, 5000, "the list hardly moved")
    }

    /// Quick flings one after another, as when he looks for something far away (2026-12-23: cards came
    /// by with nothing in them for a third of a second). The list scrolls itself, down and back.
    func testQuickFlingsShowNoEmptyCards() throws {
        try startFixture()
        let app = try launch(["-walnut.debugThreadsAutoScroll", "36", "-walnut.debugThreadsFlicks", "YES"])
        Thread.sleep(forTimeInterval: 48)
        let after = perf(app)
        let auto = (after["auto"] ?? "none").split(separator: "/").map(String.init)
        XCTAssertEqual(auto.count, 8, "the driver did not run: \(after["auto"] ?? "nil")")
        print("[evidence] quick flings 36 s: auto=\(after["auto"] ?? "?") holes=\(after["holes"] ?? "?") holeMs=\(after["holeMs"] ?? "?") worstHoleMs=\(after["worstHoleMs"] ?? "?") builtCard=\(after["builtCard"] ?? "?") builtBox=\(after["builtBox"] ?? "?") dropped=\(after["dropped"] ?? "?")")
        XCTAssertGreaterThan(Int(auto.last ?? "") ?? 0, 60_000, "the list hardly moved")
        XCTAssertLessThan(Int(after["worstHoleMs"] ?? "") ?? .max, 60, "an empty card stood where he looked")
    }

    /// The first element of `type` whose identifier passes `match`, drawn whole where a tap reaches
    /// it (under the bar, clear of the scroll-edge pockets: `listBand`; a full touch target above
    /// the chat box) and holding still across two reads, each read ONE snapshot of the tree. Asking each of the page's dozens
    /// of keys `isHittable` resolved the whole heavy tree once a key: the test ran 589 to 948 s on
    /// main CI (2026-12-16). And a field that read as hittable under the chat box took no tap (CI
    /// run 49742568419, "no keyboard for the Follow up": the field at y 780, the chat box's field at
    /// 706, the tab bar from 791). Flings the list on until one is in the band.
    private func bringIntoSight(_ app: XCUIApplication, _ type: XCUIElement.ElementType,
                                _ match: (String) -> Bool) -> (id: String, frame: CGRect)? {
        for attempt in 0..<13 {
            if attempt > 0 { fling(app, up: true) }
            let list = listBand(app)
            let box = element(app, "chat.composer")
            let band = box.exists
                ? list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, box.frame.minY - boxClearance)) : list
            var last: (id: String, frame: CGRect)?
            for _ in 0..<10 {
                guard let hit = (try? app.snapshot())?.allNodes.first(where: {
                    $0.elementType == type && $0.isEnabled && match($0.identifier) && !$0.frame.isEmpty
                        && $0.frame.minY >= band.lowerBound && $0.frame.maxY <= band.upperBound
                }) else { break }
                if let last, last.id == hit.identifier, last.frame == hit.frame { return last }
                last = (hit.identifier, hit.frame)
                // A pause between two reads, not a wait for the work: the loop ends on what it reads.
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            }
        }
        return nil
    }

    private func tap(_ app: XCUIApplication, at frame: CGRect) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
    }

    /// Taps `head` and waits until `card` is there (`shows`) or gone; prints the time and the counts.
    private func tapHead(_ app: XCUIApplication, _ head: XCUIElement, _ card: XCUIElement, shows: Bool, _ phase: String) {
        // From the list's top: an opened group brings its head to the top, under the page's floating
        // header, where a tap reaches the header (the head still reads as hittable there).
        for _ in 0..<2 { fling(app, up: false) }
        settle(head)
        XCTAssertTrue(head.isHittable, "\(phase): its head is not in sight")
        let before = perf(app)
        head.tap()
        // No look at the app while it answers: a look waits for the main thread, and the frame gap
        // it shares is left out of the counts (`OrgThreadsPerf.Frames.readAt`).
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(poll(10) { card.exists == shows }, "\(phase): the group did not change")
        report(phase, before, perf(app))
    }

    func testTapsOnTheHeavyList() throws {
        try startFixture()
        let app = try launch()
        let first = element(app, "org.thread.\(Self.firstDecision)")

        // The push left the list on the first decision, under its head: back to the top first.
        let needs = element(app, "org.threads.group.needs")
        XCTAssertTrue(needs.waitForExistence(timeout: 5), "no Needs you head")
        for _ in 0..<2 { fling(app, up: false) }
        // Needs you folds every card for him, its decisions and its results to read; then it opens again.
        tapHead(app, needs, first, shows: false, "fold Needs you")
        tapHead(app, needs, first, shows: true, "open Needs you")

        // Two Acknowledge keys in sight: each greys its box where it is.
        var p: [String: String] = [:]
        for n in 0..<2 {
            let ack = try XCTUnwrap(bringIntoSight(app, .button) { $0 == "org.thread.box.ack" }, "no Acknowledge in sight")
            p = perf(app)
            tap(app, at: ack.frame)
            Thread.sleep(forTimeInterval: 3)
            let q = perf(app); report("Acknowledge \(n + 1)", p, q); p = q
        }
        shot(app, "heavy-acked")

        // A Follow up field (a box's own, or the card's): focus it and type.
        let field = try XCTUnwrap(bringIntoSight(app, .textView) { id in
            id.hasSuffix(".input") && (id.hasPrefix("org.thread.boxFollowUp.") || id.hasPrefix("org.thread.followUp."))
        }, "no Follow up field in sight")
        p = perf(app)
        tap(app, at: field.frame)
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard for the Follow up \(field.id) at \(field.frame)")
        var q = perf(app); report("focus Follow up", p, q); p = q
        let t0 = Date()
        app.typeText("Thanks, go ahead please")
        print("[evidence] type 23 characters: \(Int(Date().timeIntervalSince(t0) * 1000)) ms")
        Thread.sleep(forTimeInterval: 1)
        q = perf(app); report("type 23 characters", p, q)
        shot(app, "heavy-typing")
    }

    /// The card in the middle of the screen and its top, by one snapshot.
    private func inTheMiddle(_ app: XCUIApplication) throws -> (id: String, top: CGFloat) {
        let root = try app.snapshot()
        let middle = root.frame.midY
        // The one nearest it: a fling may rest with the space between two cards right there
        // (2026-12-25, a CI run: the space ran from 426 to 438, the middle is 437).
        let away = { (node: XCUIElementSnapshot) in max(node.frame.minY - middle, middle - node.frame.maxY, 0) }
        let card = try XCTUnwrap(root.allNodes.filter { $0.identifier.hasPrefix("org.thread.th-") && away($0) < 60 }
            .min { away($0) < away($1) }, "no card in the middle of the screen")
        // A space that stands for a far card has its name too, and no words.
        XCTAssertTrue(root.allNodes.contains { $0.elementType == .staticText && !$0.label.isEmpty && abs($0.frame.midY - middle) < 200 },
                      "\(card.identifier) is an empty space where he looks")
        return (card.identifier, card.frame.minY)
    }

    /// One slow drag of the list, held at its end, from the page's edge (nothing there takes it).
    private func dragDown(_ app: XCUIApplication, by dy: CGFloat) {
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 12, dy: 260))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: .slow, thenHoldForDuration: 0.4)
    }

    /// The page opens in the middle of the list on cards above that were never laid out, each a space
    /// of a guessed height (`OrgCardWindow`). As a finger brings them they take their own heights, and
    /// what he sees moves by his finger alone: by the drag, and not at all once it rests.
    func testDraggingUpIntoCardsNeverLaidOutMovesTheListByTheFingerAlone() throws {
        try startFixture()
        let app = try launch(on: Self.id(20))
        let drag: CGFloat = 300
        for n in 0..<12 {
            let before = try inTheMiddle(app)
            dragDown(app, by: drag)
            let after = try XCTUnwrap(app.snapshot().first(id: before.id)?.frame.minY, "drag \(n): \(before.id) is gone")
            // The first points of a drag tell it is one and move nothing.
            XCTAssertEqual(after - before.top, drag, accuracy: 24, "drag \(n): the list moved by more than the finger")
            Thread.sleep(forTimeInterval: 1)
            let rested = try XCTUnwrap(app.snapshot().first(id: before.id)?.frame.minY)
            XCTAssertEqual(rested, after, accuracy: 1, "drag \(n): the list moved with no finger on it")
        }
        shot(app, "dragged-up")
    }

    /// He looks at another tab, and goes home, and comes back: what he left is drawn.
    func testTheCardsAreThereAfterAnotherTabAndTheHomeScreen() throws {
        try startFixture()
        let app = try launch(on: Self.id(20))
        for _ in 0..<2 { fling(app, up: true) }
        _ = try inTheMiddle(app)
        app.tab(.inbox).tap()
        Thread.sleep(forTimeInterval: 2)
        app.tab(.chat).tap()
        Thread.sleep(forTimeInterval: 2)
        _ = try inTheMiddle(app)
        shot(app, "back-from-inbox")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.activate()
        Thread.sleep(forTimeInterval: 2)
        _ = try inTheMiddle(app)
        for _ in 0..<3 { fling(app, up: true); _ = try inTheMiddle(app) }
        shot(app, "back-from-home")
    }

    private func flingAboveTheKeyboard(_ app: XCUIApplication, up: Bool) {
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: up ? 0.42 : 0.18))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: up ? 0.16 : 0.44))
        from.press(forDuration: 0.02, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0)
        Thread.sleep(forTimeInterval: 1.2)
    }

    /// Pulling the list down while a card's field has focus takes the keyboard down with it, and that scroll must
    /// stay as smooth as one with no keyboard. If the page over the list is drawn again on every frame the
    /// keyboard moves, the whole list is drawn again with it and frames come late.
    func testPullingTheKeyboardDownWithTheHeavyList() throws {
        try startFixture()
        let app = try launch()
        XCTAssertTrue(element(app, "threadsOnly.view").waitForExistence(timeout: 10), "not the page whose list he scrolls")
        fling(app, up: true)
        // The same pull, first with no keyboard there.
        try pullDown(app, keyboard: false)
        try pullDown(app, keyboard: true)
        try pullDown(app, keyboard: true)
        shot(app, "pulled")
    }

    /// One pull: the list moves with the finger, the keyboard goes, and the whole list is worked out a few times at most.
    private func pullDown(_ app: XCUIApplication, keyboard: Bool) throws {
        if keyboard {
            let field = try XCTUnwrap(bringIntoSight(app, .textView) { id in
                id.hasSuffix(".input") && (id.hasPrefix("org.thread.boxFollowUp.") || id.hasPrefix("org.thread.followUp."))
            }, "no Follow up field in sight")
            tap(app, at: field.frame)
            XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard")
            Thread.sleep(forTimeInterval: 2)
        }
        let what = "pull, \(keyboard ? "keyboard" : "no keyboard")"
        let card = try inTheMiddle(app), before = perf(app)
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.3))
        from.press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.95)), withVelocity: 500, thenHoldForDuration: 0)
        Thread.sleep(forTimeInterval: 3)
        let after = perf(app)
        print("[evidence] \(what): record \(after["record"] ?? "none") (frames/late/worstMs/empty/lateMs/over50)")
        report(what, before, after)
        XCTAssertFalse(keyboard && app.keyboards.element.exists, "the keyboard did not go with the list")
        let top = try app.snapshot().first(id: card.id)?.frame.minY
        XCTAssertGreaterThan(top ?? .infinity, card.top + 100, "the list did not move: \(card.id)")
        let was = try XCTUnwrap(Int(before["list"] ?? ""), "no count of the list before"), now = try XCTUnwrap(Int(after["list"] ?? ""), "no count of the list after")
        XCTAssertGreaterThanOrEqual(now, was)
        XCTAssertLessThan(now - was, 8, "\(what): the list was worked out \(now - was) times")
    }

    /// A card he wrote in keeps its words, however far he scrolls from it.
    func testWordsInAFieldAreThereAfterScrollingFarAway() throws {
        try startFixture()
        let app = try launch()
        let field = try XCTUnwrap(bringIntoSight(app, .textView) { id in
            id.hasSuffix(".input") && (id.hasPrefix("org.thread.boxFollowUp.") || id.hasPrefix("org.thread.followUp."))
        }, "no Follow up field in sight")
        tap(app, at: field.frame)
        XCTAssertTrue(app.keyboards.element.waitForExistence(timeout: 8), "no keyboard")
        app.typeText("Thanks, go ahead")
        // Until its card is well past where a card he did not touch gives up its views. The keyboard is
        // over the lower half, where `fling` starts: these stay above it.
        let card = "org.thread." + (field.id.split(separator: ".").first { $0.hasPrefix("th-") }.map(String.init) ?? "")
        func bottom() throws -> CGFloat { try XCTUnwrap(app.snapshot().first(id: card)?.frame.maxY, "\(card) is not in the list") }
        for _ in 0..<30 where try bottom() > -9 * 874 { flingAboveTheKeyboard(app, up: true) }
        XCTAssertLessThan(try bottom(), -8 * 874, "the list did not go far enough")
        shot(app, "far-away")
        // An input above the screen reads with an empty frame (`first(id:)` skips it), so by its words.
        XCTAssertEqual(try app.snapshot().allNodes.first { $0.identifier == field.id }?.value as? String, "Thanks, go ahead",
                       "the card he wrote in was taken away")
        for _ in 0..<40 where (try app.snapshot().first(id: field.id)?.frame.minY ?? -1) < 100 { flingAboveTheKeyboard(app, up: false) }
        XCTAssertEqual(element(app, field.id).value as? String, "Thanks, go ahead")
        app.typeText(" now")
        XCTAssertEqual(element(app, field.id).value as? String, "Thanks, go ahead now", "the caret was lost on the way")
        shot(app, "back-again")
    }

    /// A press, and he scrolls on: its write, the read after it and the grey they settle all come back while
    /// the list moves, each of them once a long frame. The list is worked out again when it stands still.
    func testScrollingOnAfterAnAcknowledgeWorksTheListOutOnlyAtRest() throws {
        try startFixture()
        // Slow enough that the answers come during the flings below, one after another.
        fixture?.answerDelay = { method, path in path.contains("/threads") && method == "PATCH" ? 2.2 : 0 }
        let app = try launch()
        fling(app, up: true)
        let ack = try XCTUnwrap(bringIntoSight(app, .button) { $0 == "org.thread.box.ack" }, "no Acknowledge in sight")
        Thread.sleep(forTimeInterval: 1)
        let before = perf(app)
        tap(app, at: ack.frame)
        for up in [true, false, true] { fling(app, up: up) }
        Thread.sleep(forTimeInterval: 2)
        let after = perf(app)
        report("Acknowledge, then flings", before, after)
        shot(app, "acked-and-scrolled")
        let list = (Int(after["list"] ?? "") ?? 0) - (Int(before["list"] ?? "") ?? 0)
        XCTAssertGreaterThanOrEqual(list, 2, "the press or its answer was never drawn")
        print("[evidence] listInScroll \(before["listInScroll"] ?? "0") -> \(after["listInScroll"] ?? "0")")
        XCTAssertEqual(before["listInScroll"] ?? "0", after["listInScroll"] ?? "0", "the whole list was worked out under his finger")
    }
}
