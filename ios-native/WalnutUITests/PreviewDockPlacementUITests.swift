import XCTest

/// Where the collapsed HTML preview's seat (`file.dock.bar`, "Tap to reopen") sits, measured.
///
/// 2026-12-05, from the phone: on the Chat tab, a VP's Threads page showed the seat hanging in
/// the middle of the page, over a thread card. The page is pushed over the VP's chat and has no
/// composer; the seat still cleared the chat's composer underneath. The same page opened from
/// the Tasks tab was right, which is why it read as "sometimes".
///
/// The rule measured here, on every page the walk reaches: the seat sits a few points above the
/// bar at the bottom of the page in front (a composer), and a few points above the tab bar when
/// that page has none. Never higher, never on the bar.
///
/// The seat comes from `-walnut.debugDockPreview` (DEBUG): a preview collapsed at launch, by
/// the same two transitions a real open and dismissal run. Fixture: `OrgThreadsFixture`.
final class PreviewDockPlacementUITests: ThreadPushUITestCase {

    override var shotPrefix: String { "D" }

    private func launchSeated() throws {
        try launchToVPChat("dock", extra: PreviewDockSeat.arguments)
    }

    /// The seat rests on the tab bar: nothing but its gap between the two.
    private func expectOnTabBar(_ step: String, file: StaticString = #filePath, line: UInt = #line) {
        let (ok, seen) = PreviewDockSeat.restsOnTabBar(app)
        shot("\(step)-\(ok ? "on-tab-bar" : "wrong")")
        XCTAssertTrue(ok, "\(step): the seat does not rest on the tab bar (\(seen))", file: file, line: line)
    }

    /// The seat rests on the composer: above its field and keys, and not a row higher.
    private func expectOnComposer(_ step: String, file: StaticString = #filePath, line: UInt = #line) {
        let (ok, seen) = PreviewDockSeat.restsOn(app, keys: ["chat.composer", "chat.plus", "chat.mic", "chat.send"])
        shot("\(step)-\(ok ? "on-composer" : "wrong")")
        XCTAssertTrue(ok, "\(step): the seat does not rest on the composer (\(seen))", file: file, line: line)
    }

    private func openTab(_ tab: AppTab) {
        let button = app.tab(tab)
        XCTAssertTrue(button.waitForExistence(timeout: 10), "no \(tab.rawValue) tab")
        button.tap()
    }

    /// The reported page, and every page around it on the Chat tab.
    func testTheSeatRestsOnTheBottomOfThePageInFront() throws {
        try launchSeated()
        expectOnComposer("vp-chat")

        // The reported case: Threads, pushed over the chat. Then its two other views.
        el("org.bar.threads").tap()
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 15), "Threads on the bar opened no page")
        XCTAssertTrue(cardTitle(ids[0]).waitForExistence(timeout: 20), "the page shows no threads")
        expectOnTabBar("threads")
        segment("Tasks").tap()
        expectOnTabBar("tasks-view")
        segment("Brief").tap()
        expectOnTabBar("brief")

        // Back on the chat the composer is under the seat again.
        back()
        XCTAssertTrue(el("org.node.page").waitForNonExistence(timeout: 10))
        expectOnComposer("vp-chat-again")

        // The other tabs, then the chat tab again. Settings, Notes and the Inbox have nothing at
        // their bottom.
        var rest = CGRect.zero
        for tab in [AppTab.settings, .notes, .inbox] {
            openTab(tab)
            expectOnTabBar("tab-\(tab.rawValue.lowercased())")
            rest = PreviewDockSeat.element(app).frame
        }
        // The Tasks tab opens on its board when it has no session to reopen. The drawer hides the
        // tab bar: the seat keeps its place over the bar's room. Shut, the page under it is back
        // with the tab bar (and its composer, when it is a session).
        openTab(.tasks)
        let scrim = el("tasks.drawer.scrim")
        if scrim.waitForExistence(timeout: 3) {
            let (ok, seen) = PreviewDockSeat.restsAt(rest, app)
            shot("tab-tasks-board-\(ok ? "at-rest" : "wrong")")
            XCTAssertTrue(ok, "tab-tasks: the seat left its place over the tab bar's room (\(seen))")
            scrim.tap()
            XCTAssertTrue(scrim.waitForNonExistence(timeout: 10), "the scrim did not close the board drawer")
        }
        XCTAssertTrue(app.tab(.tasks).waitForExistence(timeout: 10), "the Tasks page has no tab bar")
        if el("chat.composer").waitForExistence(timeout: 3) {
            expectOnComposer("tab-tasks")
        } else {
            expectOnTabBar("tab-tasks")
        }
        openTab(.chat)
        expectOnComposer("chat-tab-again")
    }

    /// The page keeps the seat where it belongs across the things that used to move it: another
    /// tab and back, the app sent to the background and back, a second visit.
    func testTheSeatStaysOnTheTabBarOfAPushedPageAcrossTabsAndBackground() throws {
        try launchSeated()
        el("org.bar.threads").tap()
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 15), "Threads on the bar opened no page")
        expectOnTabBar("threads")

        openTab(.settings)
        expectOnTabBar("settings")
        openTab(.chat)
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 10), "the page left with the tab")
        expectOnTabBar("threads-after-tabs")

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
        expectOnTabBar("threads-after-background")

        back()
        expectOnComposer("vp-chat-after-background")
        el("org.bar.threads").tap()
        XCTAssertTrue(el("org.node.page").waitForExistence(timeout: 15))
        expectOnTabBar("threads-second-visit")
    }
}
