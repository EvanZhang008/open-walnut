import XCTest

/// Threads modes on the phone (experiment threads_modes, 2026-11-30, the user: "off ... on hybrid
/// ... thread only mode"): the composer's `+` menu has a Threads row that picks Off, On or Threads
/// only and stores it (`PATCH /tasks/:id {threads_on, threads_only}`). Threads only turns the
/// session page into the task's Threads view, one column of the usual cards with the box under it
/// (design 1, 2026-12-01, the user: "one column of threads, the chat at the bottom"): the box files
/// each message by subject and its card comes forward, a new subject is a new card, even a short
/// remark never answers a card, and the ⋮ menu's Show Chat shows the chat.
///
/// The app is paired to `ChatPlaceFixtureServer`; its ask ("Compare two laptops") is the task. The
/// fixture serves the experiment on, the task's switch, its threads, and files a message the way
/// Walnut does: under the thread of its subject, or a new one.
final class ThreadsModesUITests: XCTestCase {

    private var fixture: ChatPlaceFixtureServer?
    private let state = TaskState()

    private static let taskID = ChatPlaceFixtureServer.askTaskID
    private static let sessionID = ChatPlaceFixtureServer.askSessionID
    private static let taskTitle = "Compare two laptops"
    private static let hotelID = "th-7c0000b1"
    private static let lightID = "th-7c0000b2"
    private static let carID = "th-7c0000b3"
    private static let longID = "th-7c0000b4"
    private static let at = "2026-11-30T10:00:00.000Z"
    private static let replyID = "th-7c0000d1"

    /// The task's switch, its threads and what was sent, on the server's queue.
    final class TaskState: @unchecked Sendable {
        private let lock = NSLock()
        private var on: Bool?
        private var only = false
        /// Main's switch (the CEO node), kept apart from the task's.
        private var mainOn: Bool?
        private var mainOnly = false
        private var extra: [String: [[String: Any]]] = [:]
        private var newThread: [String: Any]?
        private(set) var patches: [[String: String]] = []
        private(set) var sends: [[String: String]] = []
        /// A thread write (PATCH) and a Follow up's send are held unanswered until the test lets
        /// them go (`releaseWrites`), so "the card left before the write answered" is an order of
        /// events, never a wall-clock bound that a slow runner's own XCUITest time breaks (CI run
        /// 47130483839: 3.17 s of snapshot time against a 2.5 s write).
        var holdWrites: Bool {
            get { lock.lock(); defer { lock.unlock() }; return holding }
            set { lock.lock(); holding = newValue; lock.unlock() }
        }
        private var holding = false
        private let gate = DispatchSemaphore(value: 0)
        private var waiting = 0
        private var answered = 0
        /// Writes answered so far.
        var answeredWrites: Int { lock.lock(); defer { lock.unlock() }; return answered }
        func holdIfAsked() {
            lock.lock(); let hold = holding; if hold { waiting += 1 }; lock.unlock()
            if hold { _ = gate.wait(timeout: .now() + 30) }
            lock.lock(); answered += 1; lock.unlock()
        }
        /// Lets every write held now answer (one permit each, none left over for a later hold).
        func releaseWrites() {
            lock.lock(); let n = waiting; waiting = 0; lock.unlock()
            for _ in 0..<n { gate.signal() }
        }
        /// Seconds Walnut takes to file a new subject into its thread (the pending card's time on screen).
        var fileDelay: Double = 0
        private var newThreadAt = Date.distantPast
        var failWrites = false
        /// The long thread is served (its conversation runs past a screen).
        var long = false
        /// Threads in layers: the experiment on, and a parent with two branches served.
        var layers = false
        /// "The reply is the card" (experiment threads_reply_is_card and the two it needs): the thread
        /// whose four questions asked apart each have their own answer is served.
        var replyIsCard = false
        /// When each message's answer was read (`ack_answer`), stored as the server stores it: its `readAt`.
        private var readAts: [String: String] = [:]
        private(set) var threadPatches: [[String: String]] = []
        func threadPatch(_ id: String, _ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            threadPatches.append(json.mapValues { "\($0)" }.merging(["thread": id]) { a, _ in a })
            // One answer read: that message reads as read now (a failed write stores nothing).
            if !failWrites, let message = json["ack_answer"] as? String { readAts[message] = ISO8601DateFormatter().string(from: Date()) }
        }
        /// His Undos of what an agent did, as sent; each taken back is on its thread no more.
        private(set) var changesUndone: [[String: String]] = []
        func undoChange(_ id: String, _ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            changesUndone.append(json.mapValues { "\($0)" }.merging(["on": id]) { a, _ in a })
        }

        func start(on: Bool?, only: Bool, mainOn: Bool? = nil) { lock.lock(); self.on = on; self.only = only; self.mainOn = mainOn; lock.unlock() }
        var mode: (on: Bool?, only: Bool) { lock.lock(); defer { lock.unlock() }; return (on, only) }
        var mainMode: (on: Bool?, only: Bool) { lock.lock(); defer { lock.unlock() }; return (mainOn, mainOnly) }

        func patch(_ json: [String: Any], main: Bool = false) {
            lock.lock(); defer { lock.unlock() }
            let v = json["threads_on"] as? Bool
            let o = (json["threads_only"] as? Bool) == true
            if main { mainOn = v; mainOnly = o } else { on = v; only = o }
            patches.append(json.mapValues { v in v is NSNull ? "null" : "\(v)" }.merging(main ? ["task": "main"] : [:]) { a, _ in a })
        }

        /// File a message as Walnut does: by its words' subject, or a new thread.
        func send(_ json: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            let text = json["text"] as? String ?? ""
            let thread = json["threadId"] as? String
            sends.append(["text": text, "threadId": thread ?? ""])
            let message: [String: Any] = ["id": "msg-\(sends.count)", "at": ISO8601DateFormatter().string(from: Date()), "text": text, "via": thread == nil ? "chat" : "follow-up"]
            let lower = text.lowercased()
            if let thread { extra[thread, default: []].append(message) }
            else if lower.contains("hotel") { extra[ThreadsModesUITests.hotelID, default: []].append(message) }
            else if lower.contains("car") {
                // A new subject, not placed yet (its forNow mark): Pending triage.
                newThread = ["id": ThreadsModesUITests.carID, "title": "Rental car with a child seat", "state": "working",
                             "messages": [message], "createdAt": message["at"]!, "updatedAt": message["at"]!,
                             "forNow": message["at"]!, "shown": false]
                newThreadAt = Date().addingTimeInterval(fileDelay)
            }
        }

        func threads() -> [[String: Any]] {
            lock.lock(); defer { lock.unlock() }
            var hotel = ThreadsModesUITests.hotel
            hotel["messages"] = (hotel["messages"] as! [[String: Any]]) + (extra[ThreadsModesUITests.hotelID] ?? [])
            var light = ThreadsModesUITests.light
            light["messages"] = (light["messages"] as! [[String: Any]]) + (extra[ThreadsModesUITests.lightID] ?? [])
            let filed = Date() >= newThreadAt ? newThread : nil
            let all = (filed.map { [$0] } ?? []) + [hotel, light] + (long ? [ThreadsModesUITests.longThread] : [])
                + (layers ? ThreadsModesUITests.layerThreads : [])
                + (replyIsCard ? [ThreadsModesUITests.replyCardThread(readAts)] : [])
            return all.map { t in
                guard layers, let id = t["id"] as? String, let c = ThreadsModesUITests.changes[id] else { return t }
                var now = t
                if changesUndone.contains(where: { $0["on"] == id }) { if c["kind"] as? String == "group" { now["branchOf"] = nil } } else { now["undoable"] = [c] }
                return now
            }
        }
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

    // MARK: - The fixture

    private static let hotel: [String: Any] = [
        "id": hotelID, "title": "Beach hotel deposit", "state": "needs",
        "reply": "The hotel holds the room until Friday with a $200 deposit. Pay it now or let it go?",
        "messages": [[
            "id": "msg-\(hotelID)", "at": at, "text": "Find a beach hotel for spring break.", "via": "chat",
            "answer": ["text": "The hotel holds the room until Friday with a $200 deposit.", "at": at],
        ]],
        "options": [["id": "pay", "label": "Pay the deposit"], ["id": "skip", "label": "Let it go"]],
        "createdAt": at, "updatedAt": at, "shown": true, "counted": true,
    ]

    private static let light: [String: Any] = [
        "id": lightID, "title": "Seedling light", "state": "answered",
        "reply": "A grow lamp on a timer would double the light.",
        "messages": [[
            "id": "msg-\(lightID)", "at": at, "text": "The seedlings need more light.", "via": "chat",
            "answer": ["text": "A grow lamp on a timer would double it.", "at": at],
        ]],
        "createdAt": at, "updatedAt": "2026-11-30T09:00:00.000Z", "shown": true,
    ]

    /// A thread whose conversation runs past a screen: twelve exchanges, the newest last.
    private static let longThread: [String: Any] = [
        "id": longID, "title": "Kitchen tiles", "state": "answered",
        "reply": "Tile samples are ordered.",
        "messages": (1...12).map { i -> [String: Any] in
            ["id": "msg-long-\(i)", "at": "2026-11-30T09:\(String(format: "%02d", i)):00.000Z", "text": "Message \(i) about the tiles", "via": "chat",
             "answer": ["text": "Answer \(i) on the tiles", "at": "2026-11-30T09:\(String(format: "%02d", i)):30.000Z"]]
        },
        "createdAt": "2026-11-30T09:00:00.000Z", "updatedAt": "2026-11-30T09:59:00.000Z", "shown": true,
    ]

    static let parentID = "th-7c0000c0"
    /// A parent thread and two branches under it (one with a result, one in progress).
    private static let layerThreads: [[String: Any]] = {
        let under: [String: Any] = ["id": parentID, "name": "Kitchen remodel", "by": "node", "at": "2026-11-30T09:00:00.000Z", "via": "said"]
        return [
            ["id": parentID, "title": "Kitchen remodel", "state": "working", "messages": [], "createdAt": at, "updatedAt": at, "shown": false],
            ["id": "th-7c0000c1", "title": "Tile samples", "state": "answered", "reply": "Three samples arrive Friday.", "messages": [],
             "createdAt": at, "updatedAt": "2026-11-30T10:05:00.000Z", "shown": true, "branchOf": under],
            ["id": "th-7c0000c2", "title": "Cabinet quote", "state": "working", "messages": [],
             "createdAt": at, "updatedAt": "2026-11-30T10:02:00.000Z", "shown": false, "branchOf": under],
        ]
    }()

    /// What the AI did to two of them: one message thread merged into the seedling's, one put under its parent.
    static let changes: [String: [String: Any]] = [
        lightID: ["kind": "merge", "at": "2026-11-30T09:30:00.000Z", "by": "agent", "thread": "th-7c0000d1", "title": "Lamp timer"],
        "th-7c0000c1": ["kind": "group", "at": "2026-11-30T09:00:00.000Z", "by": "node", "title": "Kitchen remodel", "via": "said"],
    ]

    static let replyQuestions = ["tm-d1q1", "tm-d1q2", "tm-d1q3", "tm-d1q4"]
    static let replyAnswerAts = ["2026-11-30T10:00:30.000Z", "2026-11-30T10:03:30.000Z", "2026-11-30T10:06:30.000Z", "2026-11-30T10:09:30.000Z"]
    /// A thread at work whose questions q1, q2, q3 were asked apart, minutes between them, each
    /// answered on its own (a1, a2, a3), and a fourth whose answer is only holding words. The three
    /// later messages are filed as reading nothing before them, as the server files a follow-up.
    private static func replyCardThread(_ readAts: [String: String]) -> [String: Any] {
        let words = ["Answer one", "Answer two", "Answer three", "On it"]
        let messages = (0..<4).map { i -> [String: Any] in
            var m: [String: Any] = [
                "id": replyQuestions[i], "at": "2026-11-30T10:0\(i * 3):00.000Z", "text": "Question \(["one", "two", "three", "four"][i])", "via": "chat",
                "answer": (["text": words[i], "at": replyAnswerAts[i]] as [String: Any]).merging(i == 3 ? ["interim": true] : [:]) { a, _ in a },
            ]
            if i > 0 { m["readsNothing"] = true }
            if let read = readAts[replyQuestions[i]] { m["readAt"] = read }
            return m
        }
        return ["id": replyID, "title": "Rental plan", "state": "working", "messages": messages,
                "latest": "Three questions answered, one still running", "latest_at": "2026-11-30T10:09:31.000Z",
                "createdAt": at, "updatedAt": "2026-11-30T10:09:31.000Z", "shown": true]
    }

    private static func taskRow(_ mode: (on: Bool?, only: Bool)) -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: taskID, title: taskTitle, phase: "IN_PROGRESS")
        row["session_ids"] = [sessionID]
        row["session_id"] = sessionID
        if let on = mode.on { row["threads_on"] = on }
        if mode.only { row["threads_only"] = true }
        return row
    }

    /// Main (the CEO node) as the phone reads it by id: its row now carries its switch.
    private static func mainRow(_ mode: (on: Bool?, only: Bool)) -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: ChatPlaceFixtureServer.mainTaskID, title: "Main", phase: "IN_PROGRESS")
        row["session_ids"] = [ChatPlaceFixtureServer.mainSessionID]
        row["session_id"] = ChatPlaceFixtureServer.mainSessionID
        row["org_role"] = "main"
        if let on = mode.on { row["threads_on"] = on }
        if mode.only { row["threads_only"] = true }
        return row
    }

    private func startFixture(on: Bool?, only: Bool, mainOn: Bool? = nil) throws {
        state.start(on: on, only: only, mainOn: mainOn)
        let server = try ChatPlaceFixtureServer()
        let state = self.state
        server.extraRoutes = { method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch (method, path) {
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": ["threads_modes": true, "threads_layers": state.layers,
                    // Every switch `OrgThreadEntries.inForce` needs.
                    "threads_reply_is_card": state.replyIsCard, "threads_reply_tag": state.replyIsCard, "threads_one_matter": state.replyIsCard]]])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [Self.taskRow(state.mode)], "syncedAt": Self.at])
            case ("GET", task):
                return (200, ["task": Self.taskRow(state.mode)])
            case ("PATCH", task):
                guard json["threads_on"] is Bool, json.keys.contains("threads_only") else {
                    return (400, ["error": ["code": "bad_request", "message": "threads_on and threads_only expected"]])
                }
                state.patch(json)
                return (200, ["task": Self.taskRow(state.mode)])
            case ("GET", "\(task)/threads"):
                guard state.mode.on == true else {
                    return (409, ["error": ["code": "threads_off", "message": "Threads are off for this task"]])
                }
                return (200, ["threads": state.threads(), "closed_count": 0, "shown_count": 2])
            case ("GET", "/api/v1/tasks/\(ChatPlaceFixtureServer.mainTaskID)"):
                return (200, ["task": Self.mainRow(state.mainMode)])
            case ("PATCH", "/api/v1/tasks/\(ChatPlaceFixtureServer.mainTaskID)"):
                state.patch(json, main: true)
                return (200, ["task": Self.mainRow(state.mainMode)])
            case ("GET", "/api/v1/tasks/\(ChatPlaceFixtureServer.mainTaskID)/threads"):
                guard state.mainMode.on != false else {
                    return (409, ["error": ["code": "threads_off", "message": "Threads are off for Main"]])
                }
                return (200, ["threads": [Self.light], "closed_count": 0, "shown_count": 0])
            case ("PATCH", _) where path.hasPrefix("\(task)/threads/"):
                state.threadPatch(String(path.dropFirst("\(task)/threads/".count)), json)
                state.holdIfAsked()
                if state.failWrites { return (500, ["error": ["code": "internal", "message": "write failed"]]) }
                return (200, ["ok": true])
            case ("POST", _) where path.hasPrefix("\(task)/threads/") && path.hasSuffix("/undo"):
                state.undoChange(String(path.dropFirst("\(task)/threads/".count).dropLast("/undo".count)), json)
                return (200, ["task_id": Self.taskID, "thread": NSNull()])
            case ("PUT", _) where path.hasPrefix("\(task)/threads/"):
                return (200, ["ok": true])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                if json["threadId"] != nil { state.holdIfAsked() }
                state.send(json)
                return (202, ["messageId": json["messageId"] as? String ?? "msg-fixture"])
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
        let app = UITestLaunch.launch(["-walnut.serverUrl", server, "-walnut.deviceToken", token] + extra)
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Scroll until the element is in sight and not under the page's box (the composer floats over
    /// the list's bottom: a tap there lands on the box's keys, not on the card).
    @discardableResult
    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement) -> Bool {
        let box = element(app, "chat.composer")
        let band = { () -> ClosedRange<CGFloat> in
            let list = listBand(app)
            guard box.exists else { return list }
            // A full touch target above the box's field: the box's panel starts above the field, and
            // the list's own visible area ends at the panel (CI run 47307534860: a toggle 648 to 692
            // with the field at 706 reached past the list's visible bottom at 684; its tap opened nothing).
            return list.lowerBound...max(list.lowerBound + 1, min(list.upperBound, box.frame.minY - boxClearance))
        }
        return scrollList(app, el, band: band) { distanceIntoBand($0, band()) } && el.isHittable
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// The task's chat, opened the way a push tap opens it.
    private func openTask() throws -> XCUIApplication {
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.lightID)"])
        XCTAssertTrue(element(app, "session.menu").waitForExistence(timeout: 45), "no chat opened for the task")
        return app
    }

    /// The `+` menu's Threads row, then one of its values.
    private func pick(_ app: XCUIApplication, _ mode: String, expectRow value: String) {
        let plus = element(app, "chat.plus")
        XCTAssertTrue(plus.waitForExistence(timeout: 15), "no + key")
        plus.tap()
        let row = element(app, "session.threadsMode")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the + menu has no Threads row")
        XCTAssertEqual(row.value as? String, value, "the Threads row names the wrong mode")
        shot(app, "plus-menu-\(value)")
        row.tap()
        // A menu item by its identifier, else by its name (a system menu may not carry the id).
        let title = ["off": "Off", "on": "On", "only": "Threads only"][mode] ?? mode
        var option = app.buttons["session.threadsMode.\(mode)"]
        if !option.waitForExistence(timeout: 4) {
            option = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        }
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the Threads row offers no \(mode)")
        shot(app, "threads-modes-\(value)")
        option.tap()
    }

    private func type(_ app: XCUIApplication, _ text: String) {
        // The page's own box (the cards' Follow up boxes are text views too).
        let field = element(app, "chat.composer")
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no message box")
        // The keys go only once the box holds the keyboard. An element tap on the composer can find no
        // hit point ("Computed hit point {-1, -1} after scrolling to visible": the composer reports
        // isHittable false on this build while a tap on it works, MidTurnQueueUITests.type) and focus
        // nothing, and typeText then fails on "Neither element nor any descendant has keyboard focus"
        // (CI run 47479103309). A tap at its middle does not ask for a hit point.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(waitToMatch(field, "hasKeyboardFocus == true", timeout: 10), "the message box did not take the keyboard")
        field.typeText(text)
        let send = element(app, "chat.send")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "no Send key")
        send.tap()
    }

    // MARK: - The tests

    /// Off → Threads only: the page turns into the Threads view's cards; a message files into its
    /// thread's card; a new subject comes forward as a new card; Show Chat and back; Off from the `+`
    /// menu gives the plain chat again.
    func testThreadsOnlyFromThePlusMenuTurnsThePageIntoTheTasksThreads() throws {
        try startFixture(on: nil, only: false)
        state.fileDelay = 5
        let app = try openTask()
        XCTAssertFalse(element(app, "threadsOnly.view").exists, "Threads only showed before it was picked")

        pick(app, "only", expectRow: "Off")
        let page = element(app, "threadsOnly.view")
        XCTAssertTrue(page.waitForExistence(timeout: 20), "Threads only did not turn the page into the threads")
        XCTAssertEqual(state.patches.last, ["threads_on": "1", "threads_only": "1"], "Threads only was not stored")
        let hotel = element(app, "org.thread.\(Self.hotelID)")
        XCTAssertTrue(hotel.waitForExistence(timeout: 20), "the hotel thread has no card")
        XCTAssertTrue(element(app, "org.thread.\(Self.lightID)").waitForExistence(timeout: 20), "the seedling thread has no card")
        shot(app, "1-threads-only-cards")

        // Filed by subject: the hotel question goes to the session for Walnut to file.
        type(app, "Is the hotel refundable?")
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !state.sends.contains(where: { $0["text"] == "Is the hotel refundable?" }) { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertEqual(state.sends.first { $0["text"] == "Is the hotel refundable?" }?["threadId"], "",
                       "the box did not send to the session for Walnut to file")
        // A new subject: a card at once in Pending triage, first; then its thread takes that place,
        // In progress staying folded (2026-12-01, the user: "it shoud immediately show up").
        type(app, "Book a rental car with a child seat")
        XCTAssertTrue(element(app, "threadsOnly.pending").waitForExistence(timeout: 3), "the message showed no card at once")
        XCTAssertTrue(element(app, "org.threads.group.triage").exists, "no Pending triage group")
        shot(app, "2a-pending-card")
        let car = element(app, "org.thread.\(Self.carID)")
        XCTAssertTrue(car.waitForExistence(timeout: 20), "the new subject got no card")
        XCTAssertTrue(car.isHittable, "the new subject's card is not in sight")
        XCTAssertTrue(element(app, "threadsOnly.pending").waitForNonExistence(timeout: 10), "the filed message kept its pending card")
        // In Pending triage, first: under its head, above every group below, and no Working fold for it.
        let triageHead = element(app, "org.threads.group.triage")
        XCTAssertTrue(triageHead.exists, "the new thread is not in Pending triage")
        XCTAssertLessThan(triageHead.frame.minY, car.frame.minY, "the new thread is not under Pending triage")
        let needsHead = element(app, "org.threads.group.needs")
        if needsHead.exists { XCTAssertLessThan(car.frame.minY, needsHead.frame.minY, "Pending triage is not first") }
        XCTAssertFalse(element(app, "org.threads.fold.working").exists, "the new thread went to In progress")
        XCTAssertFalse(car.buttons["org.thread.ack"].exists, "a card on its way has Acknowledge")
        shot(app, "2b-new-subject-in-triage")

        // The ⋮ menu's Show Chat shows the chat; Threads brings the cards back.
        element(app, "session.menu").tap()
        let showChat = app.buttons["session.onlyChat"]
        XCTAssertTrue(showChat.waitForExistence(timeout: 10), "the menu has no Show Chat")
        XCTAssertEqual(settledLabel(showChat, "Show Chat"), "Show Chat")
        showChat.tap()
        XCTAssertTrue(element(app, "threadsOnly.chatBack").waitForExistence(timeout: 10), "Show Chat showed no chat")
        XCTAssertFalse(page.exists, "the threads stayed over the chat")
        shot(app, "3-show-chat")
        element(app, "threadsOnly.chatBack").tap()
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the chat's Threads did not bring the cards back")

        // Off: the plain chat again.
        pick(app, "off", expectRow: "Only")
        XCTAssertTrue(page.waitForNonExistence(timeout: 15), "Off left the threads on the page")
        XCTAssertEqual(state.patches.last, ["threads_on": "0", "threads_only": "null"], "Off was not stored")
        shot(app, "4-off-plain-chat")
    }

    /// Threads only already set: a push brings its thread forward on the page; a short remark then
    /// still goes to the session with no thread; On opens the Threads sheet beside the chat.
    func testAShortRemarkNeverAnswersTheOpenDecisionAndOnGivesTheChatWithThreads() throws {
        try startFixture(on: true, only: true)
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.hotelID)"])
        XCTAssertTrue(element(app, "threadsOnly.view").waitForExistence(timeout: 45), "the push opened no Threads only page")
        let hotel = element(app, "org.thread.\(Self.hotelID)")
        XCTAssertTrue(hotel.waitForExistence(timeout: 15), "the pushed thread has no card")
        XCTAssertTrue(hotel.isHittable, "the pushed thread is not in sight")
        type(app, "ok")
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !state.sends.contains(where: { $0["text"] == "ok" }) { Thread.sleep(forTimeInterval: 0.25) }
        // The box never answers a card, even an "ok" while one waits on him (2026-11-20, the user;
        // the web's 3299813f8a): it goes to the session, filed by subject.
        let ok = state.sends.first { $0["text"] == "ok" }
        XCTAssertNotNil(ok, "the remark was not sent")
        XCTAssertEqual(ok?["threadId"], "", "the box's remark answered the open decision card")
        shot(app, "6-short-remark")

        pick(app, "on", expectRow: "Only")
        XCTAssertTrue(element(app, "task.threads.sheet").waitForExistence(timeout: 15), "On showed no Threads beside the chat")
        XCTAssertEqual(state.patches.last, ["threads_on": "1", "threads_only": "null"], "On was not stored")
        XCTAssertFalse(element(app, "threadsOnly.view").exists, "On left the Threads only page")
    }

    /// Main turned off: its chat's bar has no Threads; Threads only from the `+` menu makes its chat
    /// page its threads (the leader's own, from its node's route).
    func testALeaderTurnedOffLosesItsThreadsButtonAndThreadsOnlyShowsThemInItsChat() throws {
        try startFixture(on: nil, only: false, mainOn: false)
        let app = try launchPaired()
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 40), "no Chat tab")
        chatTab.tap()
        let menu = app.buttons["chat.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 30), "the chat has no drawer key")
        menu.tap()
        let picker = app.segmentedControls["chat.drawer.viewSwitch"]
        if picker.waitForExistence(timeout: 5), picker.buttons["Org"].exists { picker.buttons["Org"].tap() }
        let ceo = app.buttons["chat.drawer.org.ceo"]
        XCTAssertTrue(ceo.waitForExistence(timeout: 30), "no Main row in the drawer")
        ceo.tap()
        XCTAssertTrue(element(app, "org.bar.tasks").waitForExistence(timeout: 40), "Main's chat has no bar")
        XCTAssertFalse(element(app, "org.bar.threads").exists, "Main turned off still has a Threads button")
        shot(app, "7-leader-off-bar")

        pick(app, "only", expectRow: "Off")
        XCTAssertTrue(element(app, "threadsOnly.view").waitForExistence(timeout: 20), "Main's chat did not turn into its threads")
        XCTAssertTrue(element(app, "org.thread.\(Self.lightID)").waitForExistence(timeout: 20), "Main's Threads only page shows no thread")
        XCTAssertEqual(state.patches.last, ["threads_on": "1", "threads_only": "1", "task": "main"], "Main's Threads only was not stored")
        XCTAssertFalse(element(app, "org.bar.threads").exists, "Threads only kept the Threads button")
        shot(app, "8-leader-threads-only")
    }

    /// A card's Conversation opens at its newest message (2026-12-01, the user: "the conversation
    /// shoudl be like whne open it directly go ot bottom which is latest").
    func testAConversationOpensAtItsNewestMessage() throws {
        state.long = true
        try startFixture(on: true, only: true)
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.hotelID)"])
        let card = element(app, "org.thread.\(Self.longID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no long thread")
        let toggle = card.buttons["org.thread.conversation"]
        XCTAssertTrue(bringIntoSight(app, toggle), "no Conversation toggle in sight")
        toggle.tap()
        // The tap opened it (its key now hides it), apart from whether its newest message came into view.
        let hide = card.buttons.matching(NSPredicate(format: "identifier == 'org.thread.conversation' AND label == 'Hide the conversation'")).firstMatch
        XCTAssertTrue(hide.waitForExistence(timeout: 5), "the tap did not open the conversation")
        let newest = card.staticTexts["Message 12 about the tiles"]
        let deadline = Date().addingTimeInterval(4)
        while Date() < deadline, !(newest.exists && newest.isHittable) { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertTrue(newest.exists && newest.isHittable, "the opened conversation does not show its newest message")
        shot(app, "9-conversation-at-newest")
    }

    /// A card he acts on leaves at once, before the server answers; a write that fails brings it
    /// back with the reason (2026-12-01, the user: "please make it snap ... send, gone, reply gone,
    /// ack etc gone immediately no delay").
    func testACardHeActsOnLeavesAtOnceAndAFailedWriteBringsItBack() throws {
        try startFixture(on: true, only: true)
        state.failWrites = true
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.lightID)"])
        let light = element(app, "org.thread.\(Self.lightID)")
        XCTAssertTrue(light.waitForExistence(timeout: 45), "no answered card")
        let ack = light.buttons["org.thread.ack"]
        XCTAssertTrue(ack.waitForExistence(timeout: 10), "an answered card has no Acknowledge")
        state.holdWrites = true
        let held = state.answeredWrites
        ack.tap()
        // The first look after the tap: gone already while the write is still held unanswered.
        XCTAssertFalse(light.exists, "the acknowledged card stayed while the write was out")
        XCTAssertEqual(state.answeredWrites, held, "the card left only when the write answered")
        shot(app, "10-ack-left-at-once")
        state.holdWrites = false
        state.releaseWrites()
        // The write fails: the card is back, and the page says why.
        XCTAssertTrue(light.waitForExistence(timeout: 10), "the card did not come back after the write failed")
        // The reason on the card itself, so he reads it wherever the list is scrolled.
        XCTAssertTrue(light.descendants(matching: .any)["org.thread.refused"].waitForExistence(timeout: 5), "the card that came back does not say why")
        XCTAssertTrue(bringIntoSight(app, light.buttons["org.thread.ack"]), "the card that came back has no Acknowledge to try again")
        shot(app, "11-failed-write-back")

        // A Follow up: the card leaves the moment he sends, before the send is answered.
        state.failWrites = false
        let input = element(app, ThreadFollowUpID.of(Self.lightID, "input"))
        XCTAssertTrue(bringIntoSight(app, input), "no Follow up box in sight")
        input.tap()
        input.typeText("Which lamp should I buy?")
        state.holdWrites = true
        let before = state.answeredWrites
        element(app, ThreadFollowUpID.of(Self.lightID, "send")).tap()
        XCTAssertFalse(light.exists, "the card stayed after his Follow up")
        XCTAssertEqual(state.answeredWrites, before, "the card left only when the send answered")
        shot(app, "12-follow-up-left-at-once")
        state.holdWrites = false
        state.releaseWrites()
    }

    /// Threads with parents (2026-12-03, the user asked for each thread as its own card, the parent's
    /// title on it, tappable, no nesting): every thread its own card, a branch's card says
    /// "Parent: <parent>" and the title brings the parent's card into view. Moving is the AI's alone
    /// (2026-12-24): a card has no move of its own, it says what was done, with one Undo.
    func testABranchNamesItsParentInOneTappableLineAndWhatTheAIDidHasOneUndo() throws {
        state.layers = true
        try startFixture(on: true, only: true)
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.hotelID)"])
        let tiles = element(app, "org.thread.th-7c0000c1")
        XCTAssertTrue(tiles.waitForExistence(timeout: 45), "the branch with a result has no card of its own")
        // No nested drawing: no parent card, no row, no count of branches.
        XCTAssertFalse(element(app, "org.threads.parent.\(Self.parentID)").exists, "a parent card is still drawn")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "branches")).firstMatch.exists, "a branch count is still drawn")
        let line = tiles.descendants(matching: .any)["org.thread.parent"]
        XCTAssertTrue(line.waitForExistence(timeout: 5), "the branch's card does not name its parent")
        XCTAssertEqual(settledLabel(line, "Parent: Kitchen remodel"), "Parent: Kitchen remodel")
        XCTAssertTrue(bringIntoSight(app, line), "the parent line is not in sight")
        shot(app, "13-branch-names-parent")
        // The parent's title brings its own card into view (it is in a fold: the fold opens for the visit).
        line.tap()
        let parent = element(app, "org.thread.\(Self.parentID)")
        XCTAssertTrue(parent.waitForExistence(timeout: 5), "the parent's card did not come")
        let shown = Date().addingTimeInterval(5)
        while Date() < shown, !parent.isHittable { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertTrue(parent.isHittable, "the parent's card is not in sight")
        XCTAssertFalse(parent.descendants(matching: .any)["org.thread.parent"].exists, "the parent's own card names a parent")
        shot(app, "14-parent-shown")

        // What the AI did, said on each card with one Undo; no move of his own anywhere.
        XCTAssertFalse(app.buttons["org.thread.move"].exists, "a card still offers a move by hand")
        let sent = { (id: String) in self.state.changesUndone.filter { $0["on"] == id } }
        let light = element(app, "org.thread.\(Self.lightID)")
        let words = light.descendants(matching: .any)["org.thread.change.words"]
        XCTAssertTrue(words.waitForExistence(timeout: 5) && bringIntoSight(app, words), "the merge is not said on the card")
        XCTAssertEqual(words.label, "\u{201C}Lamp timer\u{201D} merged in by Walnut")
        shot(app, "15-merge-said")
        let tall = light.frame.height
        light.buttons["org.thread.change.undo"].tap()
        let undone = light.descendants(matching: .any)["org.thread.change.undone"]
        XCTAssertTrue(undone.waitForExistence(timeout: 5), "after its Undo the line says nothing")
        XCTAssertEqual(undone.label, "\u{201C}Lamp timer\u{201D} is its own thread again")
        XCTAssertEqual(light.frame.height, tall, accuracy: 1, "his Undo moved the page")
        XCTAssertFalse(light.buttons["org.thread.change.undo"].exists, "the change he took back is offered again")
        XCTAssertEqual(sent(Self.lightID).count, 1)
        XCTAssertEqual(sent(Self.lightID).first?["kind"], "merge")
        XCTAssertEqual(sent(Self.lightID).first?["at"], "2026-11-30T09:30:00.000Z")
        XCTAssertEqual(sent(Self.lightID).first?["thread"], "th-7c0000d1")
        XCTAssertTrue(light.exists, "Undo lost the thread's own card")

        // Under a parent: the Undo stands on the Parent line and takes it out from under it.
        let out = tiles.buttons["org.thread.change.undo"]
        XCTAssertTrue(out.waitForExistence(timeout: 5) && bringIntoSight(app, out), "no Undo on the parent line")
        shot(app, "16-parent-undo")
        let height = tiles.frame.height
        out.tap()
        XCTAssertTrue(line.waitForNonExistence(timeout: 5), "after its Undo the card still names a parent")
        XCTAssertEqual(tiles.frame.height, height, accuracy: 1, "his Undo moved the page")
        XCTAssertEqual(tiles.descendants(matching: .any)["org.thread.change.undone"].label, "No longer under \u{201C}Kitchen remodel\u{201D}")
        XCTAssertEqual(sent("th-7c0000c1").first?["kind"], "group")
        XCTAssertTrue(tiles.exists, "Undo lost the branch's own card")
        shot(app, "17-undone")
    }

    /// "The reply is the card" (experiment threads_reply_is_card, 2026-12-03, the user: q1, q2, q3 typed
    /// apart show a1, a2, a3, each to acknowledge on its own, "ack or action needed"): each answer is
    /// drawn whole with its own Acknowledge, a question on holding words says it still waits and has
    /// none, and one answer read leaves at once while the rest stay, written as `ack_answer`.
    func testEachQuestionAskedApartShowsItsOwnAnswerToAcknowledgeAlone() throws {
        state.replyIsCard = true
        try startFixture(on: true, only: true)
        let app = try launchPaired(["-walnut.debugThreadPush", "\(Self.taskID) \(Self.replyID)"])
        let card = element(app, "org.thread.\(Self.replyID)")
        XCTAssertTrue(card.waitForExistence(timeout: 45), "no card for the thread of four questions")
        let entries = card.descendants(matching: .any).matching(identifier: "org.thread.entry")
        let acks = card.buttons.matching(identifier: "org.thread.entry.ack")
        func text(_ words: String) -> XCUIElement {
            card.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        }
        XCTAssertTrue(entries.element(boundBy: 2).waitForExistence(timeout: 15), "the card does not draw three answers")
        XCTAssertEqual(entries.count, 3, "the card should draw a1, a2 and a3, one entry each")
        for words in ["Answer one", "Answer two", "Answer three"] { XCTAssertTrue(text(words).exists, "\(words) is not drawn whole on the card") }
        XCTAssertEqual(acks.count, 3, "each answer has its own Acknowledge, and the holding row has none")
        // The question still on holding words: waiting, no key.
        let holding = element(app, "org.thread.entry.holding")
        XCTAssertTrue(holding.exists, "the question on holding words has no row")
        let waits = holding.descendants(matching: .any)["org.thread.entry.waits"]
        XCTAssertTrue(waits.exists && waits.label.contains("Still waiting for its answer"), "the holding row does not say it still waits")
        XCTAssertEqual(holding.buttons.count, 0, "the holding row has an Acknowledge")
        // What is newest, one grey line under the title.
        let latest = card.staticTexts["org.thread.latest"]
        XCTAssertTrue(latest.exists, "no latest line under the title")
        XCTAssertEqual(latest.label, "Three questions answered, one still running")
        shot(app, "17-each-answer-its-own-key")

        // a2's key: a2 leaves at once, before the write answers; a1 and a3 stay.
        let second = acks.element(boundBy: 1)
        XCTAssertTrue(bringIntoSight(app, second), "a2's Acknowledge is not in sight")
        state.holdWrites = true
        let held = state.answeredWrites
        second.tap()
        XCTAssertFalse(text("Answer two").exists, "a2 stayed while its write was out")
        XCTAssertEqual(state.answeredWrites, held, "a2 left only when the write answered")
        XCTAssertTrue(text("Answer one").exists && text("Answer three").exists, "another answer left with a2")
        XCTAssertEqual(acks.count, 2)
        shot(app, "18-a2-read-a1-a3-stay")
        state.holdWrites = false
        state.releaseWrites()

        // Exactly one write, naming q2 and a2's time as the card drew it; the reload keeps a2 gone.
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, state.answeredWrites == held { Thread.sleep(forTimeInterval: 0.2) }
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(state.threadPatches.count, 1, "the tap should send exactly one write")
        let patch = try XCTUnwrap(state.threadPatches.first)
        XCTAssertEqual(patch["thread"], Self.replyID)
        XCTAssertEqual(patch["ack_answer"], Self.replyQuestions[1])
        XCTAssertEqual(patch["ack_answer_at"], Self.replyAnswerAts[1])
        XCTAssertFalse(text("Answer two").exists, "a2 came back after the thread was read again")
        XCTAssertTrue(text("Answer one").exists && text("Answer three").exists)
        XCTAssertEqual(acks.count, 2)
        shot(app, "19-a2-stays-gone-after-reload")
    }
}
