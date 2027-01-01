import XCTest

/// The threads page served the real server's own answers at one moment after another (`ThreadDecisionStages`, made by
/// tests/e2e/phone-decision-stages.test.ts), and what his hand and his eye do on it.
class ThreadStagesUITestCase: XCTestCase {
    var fixture: ChatPlaceFixtureServer?
    var app: XCUIApplication!
    var band: ClosedRange<CGFloat> = 100...700

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = true
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    // MARK: - What must hold on every card

    /// Every card that says "Needs you" has words of its own in a box, not only the line under its title, and under his finger
    /// a key that ends it: an Acknowledge, a choice, or the row for words of his own. And each card the server says is his to
    /// decide or read does say it.
    func everyNeedsYouHasAKey(_ data: Served, _ when: String) {
        for card in data.open {
            let his = ["decide", "read"].contains(data.status(card))
            guard his || element(card).exists else { continue }
            XCTAssertTrue(toCard(card), "\(when): a card he is needed on is not on the page: \(card)")
            let status = element(card).descendants(matching: .any).matching(identifier: "org.thread.status").firstMatch
            let says = status.exists ? status.label : ""
            if his { XCTAssertEqual(says, "Needs you", "\(when): the server says he is needed on \(card)") }
            guard says == "Needs you" else { continue }
            let words = element(card).descendants(matching: .any).matching(NSPredicate(format: "identifier IN {'org.thread.box.text', 'org.thread.box.asks'}"))
            XCTAssertTrue(words.allElementsBoundByIndex.contains { box in
                !box.label.isEmpty || box.descendants(matching: .any).matching(NSPredicate(format: "label != ''")).firstMatch.exists
            }, "\(when): \(card) says Needs you, and no box of it has words")
            let key = element(card).descendants(matching: .any).matching(NSPredicate(format:
                "identifier IN {'org.thread.box.ack', 'org.thread.ack'} OR (identifier BEGINSWITH 'org.thread.option.' AND identifier != 'org.thread.option.left')")).firstMatch
            XCTAssertTrue(inSight(key) && key.isEnabled, "\(when): \(card) says Needs you, with nothing to press")
        }
    }

    // MARK: - Steps

    /// He takes `label` on the card, and the server's threads are those after it.
    func picks(_ label: String, on card: String, _ data: Served, to stage: String) throws {
        let key = option(label, on: card)
        XCTAssertTrue(inSight(key), "\(label) is not under his finger")
        key.tap()
        XCTAssertTrue(pollUntil(timeout: 15) { data.isAt(stage) }, "his pick was not sent: \(label)")
        // The server's next answers were made with this very send.
        XCTAssertEqual(data.sent?["text"] as? String, label)
        XCTAssertEqual(data.sent?["threadId"] as? String, card)
        moves(data, to: stage)
    }

    func open(_ data: Served, on card: String) throws {
        fixture = try data.serve()
        try launch(data, on: card)
    }

    func reopen(_ data: Served, on card: String) throws {
        UITestLaunch.terminate()
        try launch(data, on: card)
    }

    func launch(_ data: Served, on card: String) throws {
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(data.task) \(card)"])
        app.pairIfAsked(token)
        let there = element(card).isThere(within: 45)
        if !there { shot("the-card-never-came") }
        _ = try XCTUnwrap(there ? true : nil, "the card is not on the page")
        band = listBand(app)
        // The push that opened the page marks its card for a moment.
        rest(4)
        _ = toCard(card)
    }

    /// The invented threads (`WalkData`). `push`: the thread the tapped notification names.
    func launch(_ data: WalkData, push: String = WalkData.long, _ more: [String] = []) throws {
        fixture = try data.serve()
        let token = "chat-place-fixture"
        app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token,
                                   "-walnut.debugThreadPush", "\(WalkData.taskID) \(push)"] + more)
        app.pairIfAsked(token)
        XCTAssertTrue(el("session.menu").waitForExistence(timeout: 45), "the task's chat did not open")
    }

    func el(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    func says(_ id: String, _ words: String) -> Bool { pollUntil(timeout: 8) { (readOnce(self.el(id))?.label ?? "").contains(words) } }

    func press(_ id: String) {
        let key = el(id)
        XCTAssertTrue(key.exists || key.waitForExistence(timeout: 8), "not there: \(id)")
        key.tap()
    }

    /// The server's threads are the next ones, and it says so till the phone has read them.
    func moves(_ data: Served, to stage: String) {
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

    /// Card `id`, which left Needs you for the group `fold`: the group's head opens it when it is folded, his tap a card drawn as a row.
    func brings(_ id: String, from fold: String) {
        let head = app.descendants(matching: .any)["org.threads.fold.\(fold)"].firstMatch
        if !element(id).isThere(within: 3) {
            XCTAssertTrue(inSight(head), "the card is neither on the page nor in a group that is")
            head.tap()
        }
        XCTAssertTrue(toCard(id), "the card is not on the page")
        let row = element(id).descendants(matching: .any).matching(identifier: "org.thread.row").firstMatch
        if row.exists { row.tap(); rest(1) }
    }

    /// Card `id`'s head just under the bar.
    func toCard(_ id: String) -> Bool {
        let el = element(id)
        guard el.isThere(within: 8) else { return false }
        _ = scrollList(app, el, tries: 12, searches: 3, band: { self.band }) { frame in
            let off = self.band.lowerBound + 12 - frame.minY
            return abs(off) <= 28 ? 0 : off
        }
        return el.exists
    }

    /// The three dots beside the heading under the bar, pinned or the card's own in its place.
    func dots() -> XCUIElementSnapshot? {
        guard let root = try? app.snapshot(), let bar = root.first(id: "org.threads.count")?.frame.maxY else { return nil }
        let all = root.allNodes.filter { $0.identifier == "org.thread.more" && $0.frame.midY > bar }
        guard let pinned = root.first(id: "org.threads.pinned")?.frame else { return all.min { $0.frame.minY < $1.frame.minY } }
        return all.first { abs($0.frame.midY - pinned.midY) < 12 }
    }

    func tap(_ n: XCUIElementSnapshot) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: n.frame.midX, dy: n.frame.midY)).tap()
    }

    func inSight(_ el: XCUIElement) -> Bool {
        guard el.isThere(within: 5) else { return false }
        _ = scrollList(app, el, tries: 10, searches: 3, band: { self.band }) { distanceIntoBand($0, self.band) }
        return el.exists && el.isHittable
    }

    func element(_ card: String) -> XCUIElement { app.descendants(matching: .any)["org.thread.\(card)"].firstMatch }
    func options(on card: String) -> XCUIElementQuery {
        element(card).buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'org.thread.option.' AND identifier != 'org.thread.option.own' AND identifier != 'org.thread.option.left'"))
    }
    /// The choices he can press. A greyed one is still a button in the tree, inside the row that says "Chose" or "Not chosen".
    func live(on card: String) -> [String] {
        let answered = element(card).descendants(matching: .any)
            .matching(NSPredicate(format: "identifier IN {'org.thread.acked', 'org.thread.option.left'}")).allElementsBoundByIndex.map(\.frame)
        return options(on: card).allElementsBoundByIndex.filter { o in
            !answered.contains { $0.insetBy(dx: -1, dy: -1).contains(CGPoint(x: o.frame.midX, y: o.frame.midY)) }
        }.map(\.label)
    }
    func option(_ label: String, on card: String) -> XCUIElement {
        options(on: card).matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
    }
    func says(_ words: String, on card: String) -> Bool {
        element(card).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.isThere(within: 5)
    }

    /// The Acknowledge of each answer on the card he has not read.
    func acknowledges(on card: String) -> XCUIElementQuery {
        element(card).descendants(matching: .any).matching(identifier: "org.thread.box.ack")
    }
    /// How often `words` stand on the card, at one moment: an element and one inside it that both say them are one, and
    /// the keys a screen reader tells apart by the words they reply to ("Reply to ...") draw none of them.
    func times(_ words: String, on card: String) -> Int {
        guard let root = try? element(card).snapshot() else { return 0 }
        let named = ["org.thread.option.own", "org.thread.box.reply"]
        func says(_ node: XCUIElementSnapshot) -> Bool { node.label.contains(words) && !named.contains(node.identifier) }
        return root.allNodes.filter { node in says(node) && !node.children.contains { $0.allNodes.contains(where: says) } }.count
    }

    func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    func rest(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

    /// One case of `ThreadDecisionStages`, served a moment at a time.
    final class Served: @unchecked Sendable {
        let task: String
        private let session: String, title: String, cards: [String: String], switches: [String: Any]
        private let stages: [(name: String, open: [String: Any], closed: [String: Any])]
        private let lock = NSLock()
        private var at = 0
        private var reads = 0
        private var send: [String: Any]?
        private var acks: [String]?
        /// Switches beside those the real server had on.
        var also: [String: Any] = [:]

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
        func isAt(_ stage: String) -> Bool { locked { stages[at].name == stage } }
        /// What his last Acknowledge named: replies by their names, the words no reply records by where they stand.
        var acknowledged: [String]? { locked { acks } }
        /// The answers on the card he has not read, by the names an Acknowledge gives them.
        func unread(_ card: String) -> [String] {
            let holders = [thread(card)?["opener"] as? [String: Any]].compactMap { $0 } + (thread(card)?["messages"] as? [[String: Any]] ?? [])
            return holders.flatMap { $0["replies"] as? [[String: Any]] ?? [] }
                .filter { $0["kind"] as? String != "ask" && $0["acted"] == nil }.compactMap { $0["name"] as? String }
        }
        /// What the phone sent into the chat.
        var sent: [String: Any]? { locked { send } }
        /// The open cards of the moment.
        var open: [String] { locked { (stages[at].open["threads"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String } } }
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
                next()
            }
        }
        private func took(acks names: [String]) {
            locked {
                acks = names
                next()
            }
        }
        private func next() {
            if at + 1 < stages.count { at += 1; reads = 0 }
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
                    return (200, ["config": ["experimental": (switches["experimental"] as? [String: Any] ?? [:]).merging(also) { $1 }], "sendCapabilities": switches["sendCapabilities"] ?? []] as [String: Any])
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
                case ("PATCH", _) where path.hasPrefix("\(own)/threads/"):
                    let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
                    if let named = json["ack_replies"] as? [[String: Any]] { took(acks: named.compactMap { $0["name"] as? String }) }
                    if let named = json["ack_answers"] as? [[String: Any]] { took(acks: named.compactMap { $0["id"] as? String }) }
                    return (200, ["task_id": task, "thread": thread(String(path.dropFirst("\(own)/threads/".count))) ?? [:]] as [String: Any])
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
}
