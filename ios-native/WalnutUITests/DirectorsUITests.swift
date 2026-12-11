import XCTest

/// Directors in the Chat drawer's Org view, the task page's menu and Settings (2026-11-20, the
/// user: "we can also promote a task to director, which will show under the VP ... we can also
/// create director", "I still want the original collapse", and both layouts to choose from in
/// the settings, with or without project names).
///
/// Paired to `ChatPlaceFixtureServer`, a loopback server this runner hosts, with an org served
/// on top of it (`DirectorsFixture`): no Walnut anywhere and nobody's data. The writes it checks
/// (Remove, New Director, the layout) land in the fixture and are read back from what it got.
final class DirectorsUITests: XCTestCase {
    private var fixture: ChatPlaceFixtureServer?
    private let org = DirectorsFixture()

    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
        let server = try ChatPlaceFixtureServer()
        let org = self.org
        server.extraRoutes = { method, target, body in org.answer(method, target, body) }
        try server.start()
        fixture = server
    }

    override func tearDown() {
        fixture?.stop()
        fixture = nil
        super.tearDown()
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func launchPaired(_ extra: [String] = []) throws -> XCUIApplication {
        let token = "chat-place-fixture"
        let app = UITestLaunch.launch(["-walnut.serverUrl", try XCTUnwrap(fixture).url, "-walnut.deviceToken", token] + extra)
        let tokenField = app.secureTextFields["setup.token"]
        if tokenField.waitForExistence(timeout: 5) {
            tokenField.tap()
            tokenField.typeText(token)
            app.buttons["setup.connect"].tap()
        }
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func openOrgDrawer(_ app: XCUIApplication) {
        // The chat shows its drawer button as chat.menu, or as chat.session.menu while a session is open
        // (ChatView.swift): either opens the same drawer.
        let menu = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["chat.menu", "chat.session.menu"])).firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 60), "the chat never appeared")
        menu.tap()
        let picker = app.segmentedControls["chat.drawer.viewSwitch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the chat drawer did not open")
        if picker.buttons["Org"].exists, !picker.buttons["Org"].isSelected { picker.buttons["Org"].tap() }
        XCTAssertTrue(app.buttons["chat.drawer.org.project:walnut"].waitForExistence(timeout: 20), "no Walnut VP row")
    }

    /// When the last long press started (`pressRow`), for `afterPress`'s request list.
    private var pressedAt = Date.distantPast

    /// A long press that `afterPress` can explain: its time is the one `longPress` took just before
    /// the press was sent (XCTest's own wait for the app to idle comes after it).
    private func pressRow(_ row: XCUIElement) {
        pressedAt = longPress(row)
    }

    /// Where a long press that brought no menu left the app: still on the drawer (the press was
    /// lost, or the menu torn down), or on the row's chat (the press acted as a tap), and what the
    /// app asked the server from 2 s before the press on. A read answered during the press (a list
    /// redrawn under the finger) shows here; no request at all points at the app itself, as when the
    /// menu's symbols were read cold under the finger (run 48765042525, a freeze sample in CoreUI's
    /// asset lookup from the press on; `testALongPressBringsTheMenuWhenSymbolsAreColdToRead`).
    private func afterPress(_ app: XCUIApplication, _ id: String) -> String {
        let drawer = app.segmentedControls["chat.drawer.viewSwitch"].exists
        let row = element(app, "chat.drawer.director.\(id)").exists
        // A VP's chat this fixture does not serve falls back to the Personal AI with this notice
        // (CI run 45758431154: the VP's press acted as a tap and only the notice told it).
        let gone = app.staticTexts["That chat is no longer available."].exists
        let opened = gone || element(app, "chat.orgFirstMessage.field").exists || element(app, "org.node.page").exists
        return "after the press the drawer is \(drawer ? "out" : "gone"), the row \(row ? "shown" : "gone"), "
            + (opened ? "and the row's chat opened: the press acted as a tap" : "and no chat opened")
            + "; requests from 2 s before the press (s after its start): \(org.requests(since: pressedAt, before: 2))"
            + "; the app's own log lines uploaded so far, from 2 s before the press (s after its start): "
            + org.appLog(since: pressedAt, before: 2)
    }

    func testFoldRemoveAndNewDirectorFromTheDrawer() throws {
        let app = try launchPaired()
        openOrgDrawer(app)
        let fold = element(app, "chat.drawer.directors.fold.project:walnut")
        XCTAssertTrue(fold.waitForExistence(timeout: 20), "no Directors fold under the Walnut VP")
        XCTAssertTrue(waitForLabelMatching(fold) { $0.hasPrefix("3 directors") }, "the fold reads \(fold.label)")
        // Folded by default; a VP with none has no fold row.
        XCTAssertFalse(element(app, "chat.drawer.director.d1").exists, "the fold opened by itself")
        XCTAssertFalse(element(app, "chat.drawer.directors.fold.project:atlas").exists)
        Thread.sleep(forTimeInterval: 1)
        attach(app, "ios-directors-fold-closed")

        fold.tap()
        let top = element(app, "chat.drawer.director.d1")
        XCTAssertTrue(top.waitForExistence(timeout: 5), "the fold did not open")
        // One level only (2026-11-24, the user): d2 sits in d1's team and is not listed; the Director
        // under a non-Director stands at the same inset as the first.
        XCTAssertFalse(element(app, "chat.drawer.director.d2").exists, "a Director inside a Director's team is listed")
        let underPlatform = element(app, "chat.drawer.director.d3")
        XCTAssertEqual(underPlatform.frame.minX, top.frame.minX, accuracy: 1, "the Directors are not at one level")
        XCTAssertTrue(app.staticTexts["Garden"].exists, "no project heading for the led project")
        Thread.sleep(forTimeInterval: 0.6)
        attach(app, "ios-directors-fold-open")

        // Long press: Remove from Directors, then it is gone and the server got `no`.
        pressRow(element(app, "chat.drawer.director.d3"))
        let remove = app.buttons["Remove from Directors"]
        XCTAssertTrue(remove.waitForExistence(timeout: 5), "no Remove from Directors on a long press; \(afterPress(app, "d3"))")
        attach(app, "ios-directors-longpress")
        remove.tap()
        XCTAssertTrue(element(app, "chat.drawer.director.d3").waitForNonExistence(timeout: 10), "the removed Director stayed")
        XCTAssertEqual(org.writes(.patch).last?["director"] as? String, "no")
        XCTAssertEqual(org.patchedIds.last, "d3")
        // The Remove re-reads the org, and that read redraws the list: a row redrawn under a finger
        // loses the long-press menu it was about to show, and the press acts as a tap (ChatDrawer
        // loadOrg). On CI the VP's press was taken as a tap and opened its chat (run 45758431154,
        // failure hierarchy: "That chat is no longer available."), so the press waits for that read.
        XCTAssertTrue(waitFor { [org] in org.readOrgSinceLastWrite }, "the drawer never read the org again after the Remove")

        // Long press on the VP: New Director… asks a name and (it leads two) a project.
        pressRow(app.buttons["chat.drawer.org.project:walnut"])
        let new = app.buttons["New Director…"]
        XCTAssertTrue(new.waitForExistence(timeout: 5), "no New Director on a VP's long press; \(afterPress(app, "d3"))")
        attach(app, "ios-directors-vp-longpress")
        new.tap()
        let field = element(app, "chat.newDirector.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the New Director sheet did not open")
        XCTAssertTrue(element(app, "chat.newDirector.project").waitForExistence(timeout: 5), "no project picker for a VP of two projects")
        field.tap()
        field.typeText("Release notes")
        Thread.sleep(forTimeInterval: 0.5)
        attach(app, "ios-directors-new-sheet")
        app.buttons["chat.newDirector.confirm"].tap()
        // It is made a Director in the VP's own project, and opens on its first message.
        let first = element(app, "chat.orgFirstMessage.field")
        XCTAssertTrue(first.waitForExistence(timeout: 15), "the new Director did not open")
        let made = try XCTUnwrap(org.writes(.post).last)
        XCTAssertEqual(made["title"] as? String, "Release notes")
        XCTAssertEqual(made["project"] as? String, "Walnut")
        XCTAssertEqual(made["director"] as? String, "yes")
        attach(app, "ios-directors-new-first-message")
    }

    /// A long press on a row whose menu symbols are slow to read the first time brings the menu,
    /// never the row's chat. On CI the press on "Spring planting plan" opened its chat (run
    /// 48765042525): the menu's items are built when the finger lands, SwiftUI read their symbols
    /// from the system catalog right then, and that first read held the main thread about five
    /// seconds, past the 2.5 s press, so the long press's timer ran only after the finger lifted.
    /// The app reads its menu symbols at launch (`MenuSymbols`); here every symbol the app reads
    /// first after the fold opens costs a second (`UITestColdSymbols`, debug builds only).
    func testALongPressBringsTheMenuWhenSymbolsAreColdToRead() throws {
        let app = try launchPaired(["-walnut.uiTestColdSymbolLookups"])
        openOrgDrawer(app)
        let fold = element(app, "chat.drawer.directors.fold.project:walnut")
        XCTAssertTrue(fold.waitForExistence(timeout: 20), "no Directors fold under the Walnut VP")
        fold.tap()
        let row = element(app, "chat.drawer.director.d3")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the fold did not open")
        XCTAssertTrue(waitFor { [org] in org.appLogged("cold symbol lookups: armed") }, "the cold symbol reads never started")
        pressRow(row)
        let remove = app.buttons["Remove from Directors"]
        XCTAssertTrue(remove.waitForExistence(timeout: 10), "no Remove from Directors on a long press; \(afterPress(app, "d3"))")
        XCTAssertTrue(element(app, "chat.drawer.director.d3").exists, "the row left the drawer under its menu")
    }

    func testSettingsSwitchTheLayoutToSections() throws {
        let app = try launchPaired()
        let settings = app.tab(.settings)
        XCTAssertTrue(settings.waitForExistence(timeout: 60))
        settings.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 20), "Settings did not open")
        // The Org section sits below the first screen: scroll it in (a List builds rows as they come).
        let sections = element(app, "settings.directors.layout.sections")
        XCTAssertTrue(revealInList(app, sections), "no Org section in Settings")
        XCTAssertTrue(element(app, "settings.directors.showProjects").exists)
        attach(app, "ios-directors-settings")
        sections.tap()
        XCTAssertTrue(waitFor { self.org.writes(.put).last?["directorsLayout"] as? String == "sections" }, "the layout was not written")

        app.tab(.chat).tap()
        openOrgDrawer(app)
        let header = element(app, "chat.drawer.directors.header")
        XCTAssertTrue(header.waitForExistence(timeout: 10), "no Directors section")
        let vp = app.buttons["chat.drawer.org.project:walnut"]
        XCTAssertGreaterThan(header.frame.minY, vp.frame.maxY, "the Directors section is not after the VPs")
        XCTAssertTrue(element(app, "chat.drawer.director.d3").exists, "a Director under a non-Director is missing from the section")
        XCTAssertFalse(element(app, "chat.drawer.director.d2").exists, "a Director inside a Director's team is listed")
        XCTAssertFalse(element(app, "chat.drawer.directors.fold.project:walnut").exists, "the fold row shows in the sections layout")
        Thread.sleep(forTimeInterval: 0.6)
        attach(app, "ios-directors-sections")
    }

    private func waitFor(timeout: TimeInterval = 10, _ check: @escaping () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if check() { return true }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return check()
    }
}

/// The org this test serves: the Walnut VP (also leading Garden) with Directors, one nested and
/// one under a task that is no Director; the Atlas VP with none. Remembers what the app wrote.
final class DirectorsFixture: @unchecked Sendable {
    enum Write { case patch, post, put }

    private let lock = NSLock()
    private var removed = Set<String>()
    private var layout = "fold"
    private var log: [(Write, [String: Any])] = []
    private(set) var patchedIds: [String] = []
    private var orgReadAfterWrite = false
    private var seen: [(at: Date, what: String)] = []

    /// Every request the app sent from `before` seconds ahead of `start` on, each with its time
    /// after `start`, the first 24: "GET /api/v1/org +0.42", or "none".
    func requests(since start: Date, before: TimeInterval) -> String {
        lock.lock(); defer { lock.unlock() }
        let from = start.addingTimeInterval(-before)
        let list = seen.filter { $0.at >= from }
            .map { "\($0.what) \(String(format: "%+.2f", $0.at.timeIntervalSince(start)))" }
        return list.isEmpty ? "none" : list.prefix(24).joined(separator: ", ")
    }

    /// The app's own log lines (`POST /api/v1/client-logs`), each with the time it was written. A long
    /// press that ended as a tap, with no request answered during it (CI run 46812325402: the row's
    /// chat was asked for 3.5 s after the finger lifted), may be a main thread that was busy: the app's
    /// freeze watchdog logs a "stall sample" with the main thread's stack once it has been busy for
    /// 1.5 s, and that line is the only record of what the thread was doing.
    private var appLines: [(at: Date, text: String)] = []

    /// Keeps the lines of one uploaded batch; called with the lock held.
    private func noteAppLog(_ body: Data) {
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let parse = ISO8601DateFormatter()
        parse.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for line in (object?["lines"] as? [[String: Any]]) ?? [] {
            guard let ts = line["ts"] as? String, let at = parse.date(from: ts) else { continue }
            let meta = line.filter { $0.key.hasPrefix("m_") }
                .sorted { $0.key < $1.key }
                .map { "\($0.key.dropFirst(2))=\(String(describing: $0.value).prefix(300))" }
                .joined(separator: " ")
            appLines.append((at, "\(line["subsystem"] as? String ?? "?"): \(line["message"] as? String ?? "") \(meta)"))
        }
    }

    /// The app's log lines written from `before` seconds ahead of `start` on, each with its time after
    /// `start`, the first 12 (a stall sample's stack is long), or "none".
    func appLog(since start: Date, before: TimeInterval) -> String {
        lock.lock(); defer { lock.unlock() }
        let from = start.addingTimeInterval(-before)
        let list = appLines.filter { $0.at >= from }
            .map { "[\(String(format: "%+.2f", $0.at.timeIntervalSince(start))) \($0.text)]" }
        return list.isEmpty ? "none" : list.prefix(12).joined(separator: " ")
    }

    /// True once a log line the app uploaded holds `text`.
    func appLogged(_ text: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return appLines.contains { $0.text.contains(text) }
    }

    /// True once the app read the org tree after the last write it sent (its reload after a Remove).
    var readOrgSinceLastWrite: Bool {
        lock.lock(); defer { lock.unlock() }
        return orgReadAfterWrite
    }

    func writes(_ kind: Write) -> [[String: Any]] {
        lock.lock(); defer { lock.unlock() }
        return log.filter { $0.0 == kind }.map(\.1)
    }

    func answer(_ method: String, _ target: String, _ body: Data) -> (Int, Any)? {
        lock.lock(); defer { lock.unlock() }
        let path = target.split(separator: "?").first.map(String.init) ?? target
        seen.append((Date(), "\(method) \(path)"))
        if method == "POST", path == "/api/v1/client-logs" { noteAppLog(body) }
        let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        switch (method, path) {
        case ("GET", "/api/v1/org"):
            orgReadAfterWrite = true
            return (200, ["tree": tree()])
        case ("GET", "/api/v1/org/settings"):
            return (200, settings())
        case ("PUT", "/api/v1/org/settings"):
            log.append((.put, json))
            if let l = json["directorsLayout"] as? String { layout = l }
            return (200, settings())
        case ("POST", "/api/v1/tasks"):
            log.append((.post, json))
            return (201, ["task": row("new-1", json["title"] as? String ?? "", project: json["project"] as? String ?? "")])
        case ("GET", "/api/v1/tasks/new-1"):
            var detail = row("new-1", "Release notes", project: "Walnut")
            detail["session_ids"] = [] as [Any]
            return (200, ["task": detail])
        default:
            if method == "PATCH", path.hasPrefix("/api/v1/tasks/") {
                let id = String(path.dropFirst("/api/v1/tasks/".count))
                log.append((.patch, json))
                patchedIds.append(id)
                orgReadAfterWrite = false
                if json["director"] as? String == "no" { removed.insert(id) }
                var r = row(id, id, project: "Walnut")
                r["director"] = json["director"]
                return (200, ["task": r])
            }
            return nil
        }
    }

    private func settings() -> [String: Any] {
        ["name": "Org", "founderTitle": "Founder", "enabled": true,
         "directorsEnabled": true, "directorsLayout": layout, "directorsShowProjects": true]
    }

    private func row(_ id: String, _ title: String, project: String) -> [String: Any] {
        ["id": id, "title": title, "status": "todo", "phase": "TODO", "priority": "none", "project": project,
         "created_at": "2026-11-20T08:00:00.000Z", "updated_at": "2026-11-20T08:00:00.000Z"]
    }

    private func node(_ id: String, _ title: String, _ project: String, _ state: String, director: Bool, _ workers: [[String: Any]] = []) -> [String: Any] {
        ["kind": "task", "id": id, "title": title, "project": project, "phase": state == "working" ? "IN_PROGRESS" : "TODO",
         "userState": state, "hasSession": false, "director": director && !removed.contains(id), "workers": workers,
         "counts": ["open": 1 + workers.count, "running": state == "working" ? 1 : 0, "needsYou": state == "needs" ? 1 : 0, "waiting": 0]]
    }

    private func tree() -> [String: Any] {
        let walnutTeams = [
            node("d1", "Search ranking rewrite", "Walnut", "working", director: true, [
                node("d2", "Golden set refresh", "Walnut", "needs", director: true, [
                    node("w1", "Collect real queries", "Walnut", "waiting", director: false),
                ]),
            ]),
            node("p1", "Platform upkeep", "Walnut", "waiting", director: false, [
                node("d3", "Deploy guard follow-ups", "Walnut", "waiting", director: true),
            ]),
        ]
        let counts: [String: Any] = ["open": 6, "running": 1, "needsYou": 1, "waiting": 4]
        return [
            "main": ["id": ChatPlaceFixtureServer.mainTaskID, "title": "Main", "phase": "IN_PROGRESS", "hasSession": true],
            "counts": ["open": 9, "running": 1, "needsYou": 1, "waiting": 7],
            "projects": [
                ["project": "Walnut", "lead": ["id": "lead-w", "title": "Walnut VP", "phase": "IN_PROGRESS", "hasSession": true],
                 "contactId": "lead-w", "needsLead": true, "counts": counts, "teams": walnutTeams],
                ["project": "Garden", "lead": ["id": "lead-w", "title": "Walnut VP", "phase": "IN_PROGRESS", "hasSession": true],
                 "contactId": "lead-w", "vp": "Walnut", "needsLead": false, "counts": ["open": 1, "running": 0, "needsYou": 0, "waiting": 1],
                 "teams": [node("g1", "Spring planting plan", "Garden", "waiting", director: true)]],
                ["project": "Atlas", "lead": ["id": "lead-a", "title": "Atlas VP", "phase": "TODO", "hasSession": true],
                 "contactId": "lead-a", "needsLead": false, "counts": ["open": 1, "running": 0, "needsYou": 0, "waiting": 1],
                 "teams": [node("a1", "Map tiles", "Atlas", "waiting", director: false)]],
            ],
        ]
    }
}
