import XCTest

/// An Org node's chat the phone already holds opens on the tap in the drawer, before the server
/// answers the read of the node's record (`GET /api/v1/tasks/<id>`, which names its newest chat).
/// 2026-12-20, build 303 on the owner's phone: a VP's chat came up 0.6 to 1.6 s after the tap in
/// the drawer, the time of that read, though the phone held the chat and drew its rows 0.1 s after
/// the page was up. The fixture holds that read for the whole open, so the chat that comes up came
/// from the phone alone.
///
/// Paired to `ChatPlaceFixtureServer` with `OrgThreadsFixture` (a loopback server this runner
/// hosts: no Walnut, nobody's data). Nothing here sends a message.
final class OrgNodeInstantOpenUITests: ThreadPushUITestCase {
    override var shotPrefix: String { "O" }

    /// The bar under a VP's chat, reading its own count of threads: which VP's chat is up.
    private func chatUp(threads: Int, within seconds: TimeInterval) -> Bool {
        let bar = el("org.bar.threads")
        return poll(seconds) { bar.exists && bar.label == "Threads, \(threads)" }
    }

    func testAVPsChatThePhoneHoldsOpensFromTheDrawerBeforeTheServerAnswers() throws {
        // The Growth VP's chat, then the Design VP's: the phone holds both chats now.
        try launchToVPChat("instant")
        XCTAssertTrue(chatUp(threads: ids.count, within: 15), "the Growth VP's chat is not up")
        app.tapDrawerOrgRow("chat.drawer.org.project:design")
        XCTAssertTrue(chatUp(threads: ids2.count, within: 15), "the drawer did not open the Design VP's chat")
        shot("design-chat")

        // From now on the Growth VP's record is read but not answered.
        let record = "/api/v1/tasks/\(OrgThreadsFixture.vpTaskID)"
        try XCTUnwrap(fixture).holdAnswers { method, path in method == "GET" && path == record }
        app.tapDrawerOrgRow("chat.drawer.org.project:growth")
        // From the end of the tap (XCUITest's own wait for the app to settle is inside it).
        let tapped = Date()
        XCTAssertTrue(chatUp(threads: ids.count, within: 3),
                      "the Growth VP's chat waited for the server to name it (the bar reads \(el("org.bar.threads").label))")
        print("[evidence] the Growth VP's chat was up \(Int(Date().timeIntervalSince(tapped) * 1000)) ms after the tap, its record held")
        shot("growth-chat-record-held")

        // The record's answer names the chat on screen: it stays.
        fixture?.releaseHeld()
        let bar = el("org.bar.threads")
        XCTAssertFalse(poll(3) { !(bar.exists && bar.label == "Threads, \(ids.count)") },
                       "the chat changed when the record came (the bar reads \(bar.label))")
    }
}
