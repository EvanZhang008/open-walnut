import XCTest
@testable import Walnut

/// Which of his messages a card takes as still waiting, by the server's mark (2026-12-10,
/// web 2189afde1a): the server judges once, on the whole thread, which of his messages the node has
/// since answered past and sends `result_since` on them (src/core/org/still-waits.ts); the phone
/// reads the mark (`OrgThreadEntries.toldWaits`), never its own copy of the thread. Reported on
/// 2026-12-08, paraphrased: a box said "Still working" though the work had come back. The cases are
/// the server's (`tests/fixtures/thread-still-waits/cases.json`, pinned there by
/// `tests/core/org/thread-still-waits-parity.test.ts`).
final class OrgThreadResultSinceTests: XCTestCase {
    private struct Case: Decodable { let name: String; let thread: OrgThread; let marked: [String]; let told: [Bool] }
    private struct File: Decodable { let cases: [Case] }
    private static let now = WalnutTask.parseISO("2026-12-10T09:00:00Z")!

    override func setUp() {
        super.setUp()
        OrgHoldingAck.since = "2026-12-10T06:00:00.000Z"
    }

    override func tearDown() {
        OrgHoldingAck.since = nil
        OrgHoldingAck.readFrom = nil
        super.tearDown()
    }

    private func cases() throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/thread-still-waits/cases.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
    }

    /// The thread as the threads route sends it: the case's marks on.
    private func sent(_ c: Case) -> OrgThread {
        var t = c.thread
        for i in t.messages.indices where c.marked.contains(t.messages[i].id) { t.messages[i].result_since = true }
        return t
    }

    private func case_(_ name: String) throws -> Case { try XCTUnwrap(cases().first { $0.name.hasPrefix(name) }) }

    private func box(_ t: OrgThread, holding id: String) throws -> OrgThreadBoxes.Box {
        let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now)
        return try XCTUnwrap((b.open + b.earlier).first { $0.messages.contains { $0.id == id } }, "no box holds \(id)")
    }

    func testTheMarkIsReadAsSent() throws {
        let json = #"{"id":"tm-1","at":"2026-12-10T07:00:00Z","text":"q","result_since":true}"#
        XCTAssertEqual(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(json.utf8)).result_since, true)
        let older = #"{"id":"tm-1","at":"2026-12-10T07:00:00Z","text":"q"}"#
        XCTAssertNil(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(older.utf8)).result_since, "an older server sends none")
    }

    /// Every shared case: what each message tells him, read from the server's marks alone.
    func testTheSharedCasesTellWhatTheServerTells() throws {
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 4)
        for c in all {
            let t = sent(c)
            XCTAssertEqual(t.messages.map { OrgThreadEntries.toldWaits(t, $0) }, c.told, c.name)
        }
    }

    /// Holding words the node answered past wait no more; without the mark (an older server) the record's reading stands.
    func testHoldingWordsAnsweredPastWaitNoMore() throws {
        let c = try case_("holding words answered past")
        let held = try box(sent(c), holding: "tm-sw0101")
        XCTAssertEqual(held.kind, .holding)
        XCTAssertFalse(held.waits)
        XCTAssertTrue(try box(c.thread, holding: "tm-sw0101").waits)
        // A result for an earlier message leaves the newer one waiting.
        XCTAssertTrue(try box(sent(case_("a result filed for an earlier message")), holding: "tm-sw0202").waits)
        // A question the node's own summary answered.
        XCTAssertFalse(try box(sent(case_("a question with no answer")), holding: "tm-sw0301").waits, "the box does not read the mark")
    }

    /// An answer's box never reads the mark, even one the mark were on.
    func testAnAnswerBoxIgnoresTheMark() throws {
        let c = try case_("holding words answered past")
        var t = sent(c)
        // He read the answer (readAt), so its box goes behind Earlier, built as a plain box.
        t.messages[1].readAt = "2026-12-10T08:00:00.000Z"
        t.messages[1].result_since = true
        let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now)
        let x = try XCTUnwrap((b.open + b.earlier).first { $0.messages.contains { $0.id == "tm-sw0102" } })
        XCTAssertEqual(x.kind, .answer)
        XCTAssertTrue(x.waits, "an answer's box read the mark")
    }
}
