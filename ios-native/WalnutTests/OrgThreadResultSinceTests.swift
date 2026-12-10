import XCTest
@testable import Walnut

/// What a box's time line and a holding row TELL him still waits, by the server's mark (2026-12-10,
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

    private func foot(_ b: OrgThreadBoxes.Box, _ t: OrgThread) -> String {
        OrgThreadBoxes.foot(b, earlier: false, state: t.state) { "T(\($0))" }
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

    /// Holding words the node answered past: the box's time line is its time alone, never "Still working".
    func testHoldingWordsAnsweredPastSayOnlyTheirTime() throws {
        let c = try case_("holding words answered past")
        let held = try box(sent(c), holding: "tm-sw0101")
        XCTAssertEqual(held.kind, .holding)
        XCTAssertEqual(foot(held, sent(c)), "T(2026-12-10T07:05:00.000Z)")
        // Without the mark (an older server) the record's reading stands, as before.
        let before = try box(c.thread, holding: "tm-sw0101")
        XCTAssertEqual(foot(before, c.thread), "Still working \u{00B7} T(2026-12-10T07:05:00.000Z)")
    }

    /// A result for an earlier message: the newer one still waits, and says so.
    func testAnEarlierResultLeavesTheNewerWaiting() throws {
        let c = try case_("a result filed for an earlier message")
        XCTAssertEqual(foot(try box(sent(c), holding: "tm-sw0202"), sent(c)), "Still working \u{00B7} T(2026-12-10T07:05:00.000Z)")
    }

    /// A question with no answer the server marked answered past (the node's own summary on a card it
    /// calls answered): the box says no "No answer yet", where the box is drawn.
    func testAQuestionTheSummaryAnsweredSaysNoNoAnswerYet() throws {
        let c = try case_("a question with no answer")
        let t = sent(c)
        let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now)
        let inOpen = b.open.contains { $0.messages.contains { $0.id == "tm-sw0301" } }
        let x = try XCTUnwrap((b.open + b.earlier).first { $0.messages.contains { $0.id == "tm-sw0301" } }, "no box holds the question")
        XCTAssertFalse(x.waits, "the box does not read the mark")
        XCTAssertFalse(OrgThreadBoxes.foot(x, earlier: !inOpen, state: t.state) { "T(\($0))" }.hasPrefix(OrgThreadBoxes.noAnswerWords))
    }

    /// The time line itself: a waiting box says "No answer yet" while it waits as told, its time alone once not.
    func testAWaitingBoxSaysNoAnswerYetOnlyWhileItWaits() {
        let m = OrgThreadMessage(id: "tm-sw0901", at: "2026-12-10T07:00:00.000Z", text: "when should I cut the hedge?")
        var b = OrgThreadBoxes.Box(key: "tm-sw0901", kind: .waiting, messages: [m], at: m.at, asked: m.at)
        XCTAssertEqual(OrgThreadBoxes.foot(b, earlier: false, state: "working") { "T(\($0))" }, "No answer yet \u{00B7} T(2026-12-10T07:00:00.000Z)")
        b.waits = false
        XCTAssertEqual(OrgThreadBoxes.foot(b, earlier: false, state: "working") { "T(\($0))" }, "T(2026-12-10T07:00:00.000Z)")
    }

    /// The holding row of a card without boxes: "Still waiting for its answer" only while it does;
    /// a hand-off row names who has it whatever the mark says.
    func testTheHoldingRowSaysItWaitsOnlyWhileItDoes() throws {
        let c = try case_("holding words answered past")
        let t = sent(c)
        let a = try XCTUnwrap(t.messages[0].answer)
        XCTAssertNil(OrgThreadHoldingRow.footer(thread: t, answer: a, waits: false, taskOf: { _ in nil }))
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: t, answer: a, waits: true, taskOf: { _ in nil }), "Still waiting for its answer \u{00B7} working on it")
        let h = try case_("a hand-off row")
        let ha = try XCTUnwrap(sent(h).messages[0].answer)
        XCTAssertEqual(OrgThreadHoldingRow.footer(thread: sent(h), answer: ha, waits: false, taskOf: { _ in nil }), "Waiting for the result from task-pump")
    }

    /// An answer's box never reads the mark, even one the mark were on: its time line is its time.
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
        XCTAssertEqual(foot(x, t), "T(2026-12-10T07:30:00.000Z)")
    }
}
