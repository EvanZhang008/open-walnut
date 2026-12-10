import XCTest
@testable import Walnut

/// An answer the node corrected since (a later reply's `replaces`, threads_reply_said) is drawn once,
/// behind the correction's Earlier, never as a box of its own beside it (2026-12-10). The phone reads
/// no `replaces`: the threads route marks that message `hold_replaced` (src/web/routes/org-threads-v1.ts
/// replacedHolds, src/core/org/thread-answer-replaced.ts), as it marks holding words a result replaced,
/// and `holdReplaced` reads the exchange as history. The shape is the server's corrected one
/// (tests/helpers/said-replaced-shapes.ts corrected; the route's mark is pinned in
/// tests/e2e/reply-said-replaced-read.test.ts).
final class OrgThreadAnswerReplacedTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-08T08:30:00Z")!
    private static let first = "Water the tomatoes deeply every 2 to 3 days; potted ones may need it daily."
    private static let fixed = "Corrected: in summer water the tomatoes every day, in the morning; in spring and autumn every 2 to 3 days."

    private func thread(marked: Bool) throws -> OrgThread {
        let mark = marked ? #","hold_replaced":true"# : ""
        let json = #"""
        {"id":"th-eeeeee000061","title":"Tomato watering","state":"answered","replyIs":"reply",
         "reply":"\#(Self.fixed)","replyAt":"2026-12-08T08:00:18.200Z",
         "createdAt":"2026-12-08T08:00:00.000Z","updatedAt":"2026-12-08T08:00:18.400Z",
         "messages":[
          {"id":"tm-e00031","at":"2026-12-08T08:00:00.000Z","text":"How often should I water the tomatoes?","via":"chat","readsNothing":true,
           "answer":{"text":"\#(Self.first)","at":"2026-12-08T08:00:05.000Z","part":true}\#(mark)},
          {"id":"tm-e00032","at":"2026-12-08T08:00:13.000Z","text":"That answer was wrong for summer, please correct it.","via":"chat","readsNothing":true,
           "answer":{"text":"\#(Self.fixed)","at":"2026-12-08T08:00:18.000Z","part":true}}
         ]}
        """#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now)
    }

    /// The route's mark: the corrected answer is history, the correction the one box to read.
    func testTheCorrectedAnswerIsDrawnOnceBehindEarlier() throws {
        let t = try thread(marked: true)
        XCTAssertEqual(OrgThreadEntries.exchanges(t).map(\.known), [true, false], "the corrected answer still reads as unread")
        let b = boxes(t)
        let open = b.open.compactMap(\.text)
        XCTAssertFalse(open.contains(Self.first), "the corrected answer is a box of its own beside the correction: \(open)")
        XCTAssertEqual(open.filter { $0 == Self.fixed }.count, 1, "the correction is not drawn once: \(open)")
        XCTAssertTrue(b.earlier.contains { $0.text == Self.first }, "the corrected answer is not behind Earlier")
        XCTAssertNil(b.earlier.first { $0.text == Self.first }?.ack, "the corrected answer behind Earlier has an Acknowledge")
    }

    /// Before the route marked it (an older server, or the switch off): the record's reading, as before:
    /// the corrected answer he has not read is a box of its own beside the correction (what the phone
    /// drew until the route's mark; his messages read nothing, as the store files them, `readsNothing`).
    func testWithoutTheMarkBothAnswersStand() throws {
        let t = try thread(marked: false)
        XCTAssertEqual(OrgThreadEntries.exchanges(t).map(\.known), [false, false])
        let b = boxes(t)
        let dump = "open: \(b.open.map { "\($0.kind):\($0.text?.prefix(12) ?? "-")" }) earlier: \(b.earlier.map { "\($0.kind):\($0.text?.prefix(12) ?? "-")" }) entries: \(OrgThreadEntries.entries(t, exchanges: OrgThreadEntries.exchanges(t), shared: []).map { "\($0.kind):\($0.text.prefix(12))" })"
        print("[evidence] unmarked \(dump)")
        XCTAssertTrue(b.open.contains { $0.text == Self.first }, "with no mark the first answer is not its own box: \(dump)")
    }
}
