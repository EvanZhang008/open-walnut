import XCTest

/// A thread push against his own moves and the network (2026-11-08 review, round 2):
///
///  - X: a slow push read on its way, and he goes Back from the VP's page, or to another tab:
///    nothing opens over where he went once the read lands.
///  - Y: offline after he left the VP's page: a push opens it on the phone's copy of its threads,
///    with the thread, says so, and the page reads again once Walnut is back.
///  - Z: a push for another VP while a sheet is up over the first VP's page (a task's session),
///    or while he writes a Follow up in a card's box there: it lands on the other VP's thread
///    with no frame of the chat list on the way, and Back goes to that VP's chat.
final class ThreadPushNavigationUITests: ThreadPushUITestCase {

    override var shotPrefix: String { "N" }

    private let slowThread = "th-5e5e5e5e"

    // MARK: - X. His moves end a slow push

    func testXBackFromThePageAndATabSwitchEndASlowPush() throws {
        try openBarPage("X")
        // The slow VP's read waits until the test lets it go, after his move: on a slow runner a
        // timed read landed before Back, so the open was not slow at all and the second one opened
        // straight from the chat the first had found.
        let slowRead = "/api/v1/tasks/\(OrgThreadsFixture.slowTaskID)"
        fixture?.holdAnswers { $0 == "GET" && $1 == slowRead }
        push(slowThread, task: OrgThreadsFixture.slowTaskID)
        let opening = el("chat.orgOpening")
        XCTAssertTrue(opening.waitForExistence(timeout: 4), "X: nothing says the chat is on its way")
        shot("X-opening")
        // Since 2f94b5d069 the "Opening…" card is a notice at the top of the screen, over the bar
        // while it shows; a swipe up takes it away and frees Back (AB). The open goes on meanwhile.
        opening.swipeUp()
        XCTAssertTrue(opening.waitForNonExistence(timeout: 3), "X: a swipe up does not take the card away")
        back()
        XCTAssertTrue(el("org.bar.threads").waitForExistence(timeout: 10), "X: Back did not reach the VP's chat")
        XCTAssertTrue(opening.waitForNonExistence(timeout: 3), "X: the open still says it is on its way after Back")
        fixture?.releaseHeld()
        Thread.sleep(forTimeInterval: 3)
        shot("X-after-back")
        XCTAssertFalse(titled(OrgThreadsFixture.slowTitle).exists, "X: the slow push opened over the chat he went Back to")
        XCTAssertFalse(el("org.node.page").exists, "X: a page opened over the chat he went Back to")

        // The same push, and he goes to Inbox and back.
        fixture?.holdAnswers { $0 == "GET" && $1 == slowRead }
        push(slowThread, task: OrgThreadsFixture.slowTaskID)
        XCTAssertTrue(opening.waitForExistence(timeout: 4), "X: nothing says the second open is on its way")
        app.tab(.inbox).tap()
        Thread.sleep(forTimeInterval: 1)
        app.tab(.chat).tap()
        XCTAssertTrue(opening.waitForNonExistence(timeout: 3), "X: the open still says it is on its way after a tab switch")
        fixture?.releaseHeld()
        Thread.sleep(forTimeInterval: 3)
        shot("X-after-tab")
        XCTAssertFalse(titled(OrgThreadsFixture.slowTitle).exists, "X: the slow push opened after he went to another tab")
        XCTAssertTrue(el("org.bar.threads").exists, "X: he is not on the VP's chat he left")
    }

    // MARK: - Y. Offline after he left the page

    func testYOfflinePushShowsThePhonesCopyThenReadsAgainOnline() throws {
        try openBarPage("Y")
        back()
        XCTAssertTrue(el("org.bar.threads").waitForExistence(timeout: 10))
        fixture?.setReachable(false)
        push(ids[7])
        expectRevealed(ids[7], "Y-offline")
        XCTAssertTrue(cardTitle(ids[0]).exists || card(ids[0]).exists, "Y: the page shows none of the threads the phone holds")
        let notice = el("chat.orgOpenNotice")
        XCTAssertTrue(notice.waitForExistence(timeout: 20), "Y: nothing says the page is the phone's copy")
        let copy = notice.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] 'last saw'")).firstMatch
        XCTAssertTrue(copy.exists, "Y: the notice does not say the page is as the phone last saw it")
        let error = el("org.threads.error")
        XCTAssertTrue(error.waitForExistence(timeout: 20), "Y: the page does not say its read failed")
        XCTAssertTrue((error.label).contains("as the phone last saw them"), "Y: the page's line: \(error.label)")
        shot("Y-copy")

        // Walnut is back: a pull reads again, and the page is current.
        fixture?.setReachable(true)
        let list = el("org.threads")
        for _ in 0..<3 where error.exists {
            list.swipeDown()
            _ = error.waitForNonExistence(timeout: 8)
        }
        XCTAssertFalse(error.exists, "Y: the page still says it is the phone's copy once Walnut is back")
        XCTAssertTrue(card(ids[7]).exists, "Y: the pushed thread left the page")
        shot("Y-online")
    }

    // MARK: - Z. Another VP over a sheet on the first one's page

    /// Watches for the chat list's own bar (`chat.menu`) until `threadId`'s mark shows.
    private func watchForTheChatList(until threadId: String, _ step: String) -> Bool {
        let menu = el("chat.menu")
        let mark = el("org.thread.revealed.\(threadId)")
        var sawList = false
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, !mark.exists {
            if menu.exists { sawList = true }
        }
        if sawList { shot("\(step)-chat-list-showed") }
        return sawList
    }

    func testZAnotherVPOverASheetLandsStraightOnItsThread() throws {
        // A task's session over Growth VP's page, then Design VP's thread.
        try openBarPage("Z")
        segment("Tasks").tap()
        openWorkingSection()
        let row = el("org.tasks.row")
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the Tasks view lists no work")
        XCTAssertTrue(poll(5) { inView(row) })
        touch(row)
        XCTAssertTrue(el("task.open.done").waitForExistence(timeout: 20), "the task's session did not open")
        push(ids2[3], task: vp2)
        XCTAssertFalse(watchForTheChatList(until: ids2[3], "Z-task"), "Z: the chat list showed between the two VPs' pages")
        expectRevealed(ids2[3], "Z-task")
        XCTAssertTrue(titled(OrgThreadsFixture.vp2Name).waitForExistence(timeout: 5), "Z: not Design VP's page")
        XCTAssertFalse(el("task.open.done").exists, "Z: the task's session stayed up")

        // A Follow up being written on Design VP's page, then Growth VP's thread.
        let input = followUpInput(ids2[0])
        let list = el("org.threads")
        for _ in 0..<8 where !inView(cardTitle(ids2[0])) { list.swipeDown() }
        XCTAssertTrue(input.waitForExistence(timeout: 10), "Z: the card has no Follow up box")
        bringIntoView(followUpBox(ids2[0]))
        touch(input)
        input.typeText("Z")
        push(ids[4])
        XCTAssertFalse(watchForTheChatList(until: ids[4], "Z-follow-up"), "Z: the chat list showed between the two VPs' pages")
        expectRevealed(ids[4], "Z-follow-up")
        XCTAssertTrue(titled(OrgThreadsFixture.vpName).waitForExistence(timeout: 5), "Z: not Growth VP's page")
        XCTAssertFalse(card(ids2[0]).exists, "Z: Design VP's card stayed in front")

        back()
        XCTAssertTrue(el("org.bar.threads").waitForExistence(timeout: 10), "Z: Back did not reach a VP's chat")
        XCTAssertTrue(titled("Growth").waitForExistence(timeout: 5), "Z: Back did not reach Growth VP's chat")
        XCTAssertFalse(el("chat.menu").exists, "Z: Back went past the VP's chat to the chat list")
    }
}
