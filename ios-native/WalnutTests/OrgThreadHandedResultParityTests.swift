import XCTest
@testable import Walnut

/// A question handed to a task is answered by the result of its request: the server's verdicts on
/// the shared cases (`tests/fixtures/thread-handed-result/cases.json`, pinned on the server by
/// `tests/core/org/thread-handed-result-parity.test.ts`). Each held message the server reads as
/// replaced carries `hold_replaced`, as the threads route sends it; the phone reads that mark, so
/// which held questions are still owed, which exchanges are known and which questions still say
/// "No answer yet" are the server's, field for field.
final class OrgThreadHandedResultParityTests: XCTestCase {
    private struct Expected: Decodable { let heldOpen: [Bool]; let known: [Bool]; let asks: [String] }
    private struct Case: Decodable { let name: String; let thread: OrgThread; let expected: Expected }
    private struct File: Decodable { let now: String; let cases: [Case] }

    private func file() throws -> File {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/thread-handed-result/cases.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    }

    func testTheSharedCases() throws {
        let f = try file()
        XCTAssertGreaterThanOrEqual(f.cases.count, 9)
        XCTAssertTrue(f.cases.contains { $0.thread.messages.contains { $0.hold_replaced == true } }, "no case carries the server's mark")
        let now = try XCTUnwrap(WalnutTask.parseISO(f.now))
        for c in f.cases {
            let t = c.thread
            let e = c.expected
            XCTAssertEqual(t.messages.map { OrgThreadEntries.heldOpen(t, $0) }, e.heldOpen, "\(c.name): heldOpen")
            XCTAssertEqual(OrgThreadEntries.exchanges(t).map(\.known), e.known, "\(c.name): known")
            var shown = t
            shown.messages = OrgThreadEntries.cardMessages(t, now: now)
            XCTAssertEqual(OrgThreadBoxes.asks(shown, exchanges: OrgThreadEntries.exchanges(shown)).flatMap { $0.messages.map(\.id) }, e.asks, "\(c.name): asks")
        }
    }

    /// An older server sends no mark: the phone's own rule reads the card as before.
    func testWithoutTheMarkThePhonesOwnRuleStands() throws {
        let f = try file()
        let c = try XCTUnwrap(f.cases.first { $0.thread.messages.contains { $0.hold_replaced == true } })
        var t = c.thread
        for i in t.messages.indices { t.messages[i].hold_replaced = nil }
        XCTAssertEqual(t.messages.map { OrgThreadEntries.heldOpen(t, $0) }, t.messages.map { $0.answer?.interim == true && !OrgThreadEntries.holdReplaced(t, $0) })
    }
}
