import XCTest
@testable import Walnut

/// "Show in chat" finds his message among the chat's rows, or says it is not there.
final class OrgLightChatTests: XCTestCase {
    private func row(_ id: String, _ text: String, _ at: String, role: String = "user") -> ChatMessage {
        ChatMessage(id: id, role: role, text: text, createdAt: at, kind: nil, source: nil)
    }
    private func his(_ text: String, _ at: String, key: String? = nil) -> OrgThreadMessage {
        var m = OrgThreadMessage(id: "tm-1", at: at, text: text)
        m.key = key
        return m
    }

    func testTheRowOfTheSameWordsNearestInTime() {
        let rows = [row("a", "Water the beds", "2026-12-20T09:55:00.000Z"),
                    row("b", "Water  the\nbeds", "2026-12-20T10:00:02.000Z"),
                    row("c", "Water the beds", "2026-12-20T10:00:01.000Z", role: "assistant"),
                    row("d", "Water the beds at noon", "2026-12-20T10:00:00.000Z")]
        XCTAssertEqual(OrgLightChat.row(of: his("Water the beds", "2026-12-20T10:00:00.000Z"), in: rows), "b")
    }

    func testTheSameWordsOnAnotherDayAreAnotherMessage() {
        let rows = [row("a", "ok", "2026-12-19T10:00:00.000Z")]
        XCTAssertNil(OrgLightChat.row(of: his("ok", "2026-12-20T10:00:00.000Z"), in: rows))
    }

    func testItsOwnIdWinsOverWords() {
        var sent = row("a", "Cut to something shorter", "2026-12-20T09:00:00.000Z")
        sent.walnutMessageId = "qm-1"
        let rows = [sent, row("b", "Water the beds", "2026-12-20T10:00:00.000Z")]
        XCTAssertEqual(OrgLightChat.row(of: his("Water the beds", "2026-12-20T10:00:00.000Z", key: "qm-1"), in: rows), "a")
    }

    func testOlderPagesAreReadOnlyWhileOneCanHoldIt() {
        let m = his("Water the beds", "2026-12-20T10:00:00.000Z")
        XCTAssertTrue(OrgLightChat.canBeOlder(m, than: [row("a", "later", "2026-12-20T12:00:00.000Z")]))
        XCTAssertFalse(OrgLightChat.canBeOlder(m, than: [row("a", "long before", "2026-12-19T12:00:00.000Z")]))
        XCTAssertFalse(OrgLightChat.canBeOlder(m, than: []))
    }
}
