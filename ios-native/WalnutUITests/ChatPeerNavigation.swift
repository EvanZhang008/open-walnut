import XCTest

/// A chat opened over the Chat tab's chat (an ask, Main, a VP) is its peer, not a page above it:
/// it has no Back. The top-left button opens the sidebar, and the sidebar's Chats list is the way
/// to the chat itself. Every UI test that must leave such a chat goes through here, so none taps
/// "the first navigation bar button" and opens the sidebar instead of going back.
extension XCUIApplication {
    /// Off any chat a previous run left over the chat, onto the chat itself.
    /// `bySwipe`: from the screen's left edge, for a moment when a notice at the top is over the button.
    func leaveChatPeerForTheChat(bySwipe: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        guard buttons["session.title"].exists else { return }
        let menu = buttons["chat.session.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "no sidebar button on the session's chat", file: file, line: line)
        if bySwipe {
            coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        } else {
            menu.tap()
        }
        let picker = segmentedControls["chat.drawer.viewSwitch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the sidebar did not open", file: file, line: line)
        pickDrawerView("Chats", file: file, line: line)
        let rows = buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chat.drawer.conversation.'"))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 30), "no conversation in the drawer", file: file, line: line)
        rows.firstMatch.tap()
        XCTAssertTrue(buttons["chat.menu"].waitForExistence(timeout: 20), "the sidebar did not return to the chat",
                      file: file, line: line)
    }

    /// Picks `view` ("Org" or "Chats") on the open drawer's switch, unless it is picked or the drawer has no switch.
    ///
    /// The switch is there as soon as the drawer starts to slide in, and a tap on it while it moves can be lost: the
    /// drawer stayed on Org and the row of the Chats view never came (2026-12-27, CI run 52034450984,
    /// ThreadCardsQuietUnderTaskFeedUITests). So it holds still first, one tap is sent, and the pick must show.
    /// `tests/web/ios-ui-test-drawer-view-guard.test.ts` fails on a test that taps the switch itself.
    func pickDrawerView(_ view: String, file: StaticString = #filePath, line: UInt = #line) {
        let picker = segmentedControls["chat.drawer.viewSwitch"]
        let segment = picker.buttons[view]
        guard segment.exists, !segment.isSelected else { return }
        waitStill(picker)
        segment.tap()
        XCTAssertTrue(waitToMatch(segment, "isSelected == true"), "the drawer did not turn to \(view)", file: file, line: line)
    }

    /// The row `identifier` of the chat drawer's Org view, tapped, from any chat (a chat opened over
    /// the chat names its sidebar button chat.session.menu; the chat itself chat.menu).
    func tapDrawerOrgRow(_ identifier: String, file: StaticString = #filePath, line: UInt = #line) {
        let menu = buttons.matching(NSPredicate(format: "identifier IN %@", ["chat.session.menu", "chat.menu"])).firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the chat has no sidebar button", file: file, line: line)
        menu.tap()
        let row = drawerOrgRow(identifier, timeout: 20)
        XCTAssertTrue(row.exists, "no \(identifier) in the drawer's Org view", file: file, line: line)
        row.tap()
    }

    /// The row `identifier` of the open chat drawer's Org view, waited for up to `timeout`; the
    /// caller asserts it is there. The Org tab is picked whenever the drawer first shows it: one
    /// look 5 s after the menu's tap missed a drawer that opened late, the walk went on in the
    /// Chats view, and the row never came (CI run 51880063562: the tap itself took 70 s).
    func drawerOrgRow(_ identifier: String, timeout: TimeInterval) -> XCUIElement {
        let row = buttons[identifier]
        let org = segmentedControls["chat.drawer.viewSwitch"].buttons["Org"]
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if org.exists, !org.isSelected { org.tap() }
        } while !row.waitForExistence(timeout: 1) && Date() < deadline
        return row
    }

    /// Main's chat (the org's CEO node) with its Threads, Tasks and Brief bar, opened from the
    /// chat drawer's Org view, or already open from a last run. The bar is known by its Tasks
    /// button: with Threads off as a whole it has no Threads one. A failure says what was on screen
    /// instead: the open's own notice, or the chat that opened without its bar.
    func openMainOrgChat(file: StaticString = #filePath, line: UInt = #line) {
        let bar = descendants(matching: .any)["org.bar.tasks"].firstMatch
        if bar.waitForExistence(timeout: 8) { return }
        leaveChatPeerForTheChat(file: file, line: line)
        let menu = buttons["chat.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 60), "the chat never appeared", file: file, line: line)
        menu.tap()
        let ceo = drawerOrgRow("chat.drawer.org.ceo", timeout: 35)
        XCTAssertTrue(ceo.exists, "no Main row in the drawer's Org view", file: file, line: line)
        ceo.tap()
        guard !bar.waitForExistence(timeout: 30) else { return }
        let notice = descendants(matching: .any)["chat.orgOpenNotice"].firstMatch
        let title = buttons["session.title"]
        let seen = notice.exists ? "the open said \"\(notice.label)\""
            : title.exists ? "a chat titled \"\(title.label)\" opened without the bar"
            : "nothing opened"
        XCTFail("Main's chat has no Threads, Tasks and Brief bar: \(seen)", file: file, line: line)
    }
}
