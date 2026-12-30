import XCTest
import UIKit
@testable import Walnut

/// Walnut's own lines (the status report a session wrote at the end of its reply, an
/// old version tag in front of a line) never show on the phone (`InternalLines`,
/// 2026-11-20: "FOR_USER_STATE: working" flashed in a reply while it streamed in).
///
/// The rules are the server's: both run the cases in
/// `tests/fixtures/internal-lines/cases.json`, so a change on one side that the other
/// lacks fails here or in `tests/lib/internal-lines.test.ts`. Every place that draws a
/// reply goes through `TimelineTurnMarker.strip` / `stripLive`
/// (`MessageAboutTagTests.testEveryPlaceThatDrawsAReplyStripsTheLine` is that guard),
/// and both run `InternalLines`.
final class InternalLinesTests: XCTestCase {
    private struct Case: Decodable {
        let label: String
        let text: String
        let streaming: Bool?
        let shown: String
        let mustShow: Bool?
    }

    private func cases(_ file: String = "cases.json") throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/internal-lines/\(file)")
        return try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    }

    func testTheSharedCases() throws {
        let all = try cases()
        XCTAssertGreaterThan(all.count, 20)
        for c in all {
            // Unit by unit, as the server compares: String == is canonical equivalence.
            XCTAssertEqual(Array(InternalLines.strip(c.text, streaming: c.streaming ?? false, listHidden: false).utf16), Array(c.shown.utf16), c.label)
        }
    }

    /// An opening line written inline (experiment threads_card_stream) is hidden as the server hides
    /// it: both run `tests/fixtures/internal-lines/inline-opening-cases.json`
    /// (`tests/lib/card-open-inline.test.ts` there), the twin of `src/lib/card-open-inline.ts` here
    /// being `CardOpenInline`.
    func testTheSharedInlineOpeningCases() throws {
        let all = try cases("inline-opening-cases.json")
        XCTAssertGreaterThanOrEqual(all.count, 15)
        XCTAssertGreaterThanOrEqual(all.filter { $0.streaming == true }.count, 5)
        XCTAssertGreaterThanOrEqual(all.filter { $0.mustShow == true }.count, 3)
        for c in all {
            let streaming = c.streaming ?? false
            XCTAssertEqual(Array(InternalLines.strip(c.text, streaming: streaming, listHidden: false).utf16), Array(c.shown.utf16), c.label)
            XCTAssertEqual(Array((streaming ? TimelineTurnMarker.stripLive(c.text, listHidden: false) : TimelineTurnMarker.strip(c.text, listHidden: false)).utf16), Array(c.shown.utf16), c.label)
            // A tag indented as code stays text, as the server's test reads it.
            if c.mustShow == true { XCTAssertEqual(c.shown, c.text, c.label) }
            else if !c.label.contains("stays code") { XCTAssertFalse(c.shown.contains("<w"), c.label) }
        }
    }

    /// The shapes the file marks `mustShow` are the session's own words, and every place that draws a
    /// finished reply shows them whole.
    func testTheMustShowShapesShowWhole() throws {
        let marked = try cases().filter { $0.mustShow == true }
        XCTAssertGreaterThanOrEqual(marked.count, 24)
        for c in marked {
            XCTAssertEqual(c.shown, c.text, c.label)
            XCTAssertEqual(InternalLines.strip(c.text, listHidden: false), c.text, c.label)
            XCTAssertEqual(TimelineTurnMarker.strip(c.text, listHidden: false), c.text, c.label)
        }
    }

    private let builder = TimelineRowBuilder()
    private let report = "Two subagents still run.\n\nFOR_USER_STATE: working\nFOR_USER_NOW: phase one\nFOR_USER_NEXT: review"

    private func shown(_ rows: [TimelineRow]) -> String {
        rows.map { row -> String in
            if case .text(let text) = row.content { return text.string }
            return String(describing: row.content)
        }.joined(separator: "\n")
    }

    /// The reply as it streams in, chunk by chunk: no step of it shows a field name
    /// or its start, and the words before it stay.
    func testAStreamingReplyNeverShowsTheReport() {
        let ns = report as NSString
        for end in stride(from: 1, through: ns.length, by: 1) {
            let text = ns.substring(to: end)
            let live = TimelineTurnMarker.stripLive(text, listHidden: false)
            // Once the report started, not even the next field's first letter shows.
            XCTAssertFalse(live.contains("FOR_") || (end > 27 && live.hasSuffix("F")), "stripLive at \(end): \(text)")
            if end > 24 { XCTAssertTrue(live.hasPrefix("Two subagents still run."), "stripLive at \(end)") }
            let rows = builder.liveRows(liveText: text, storeTruncated: false, activity: nil, width: 390,
                                        tailRevision: 0, cachedHead: nil, listHidden: false)
            XCTAssertFalse(shown(rows.rows).contains("FOR_U"), "liveRows at \(end): \(text)")
        }
        XCTAssertEqual(TimelineTurnMarker.stripLive("[v16908844] Done.", listHidden: false), "Done.")
    }

    @MainActor
    func testASavedReplyAndTheProvisionalRowShowNoReport() {
        XCTAssertEqual(TimelineTurnMarker.strip(report, listHidden: false), "Two subagents still run.")
        let reply = ChatMessage(id: "r1", role: "assistant", text: report, createdAt: "2026-11-20T01:00:05Z", kind: nil)
        let drawn = shown(builder.rows(for: reply, width: 390, expandedRowIDs: [], listHidden: false))
        XCTAssertTrue(drawn.contains("Two subagents still run."))
        XCTAssertFalse(drawn.contains("FOR_USER_"))
        // The finished turn's row before the refetch: like the server's history row, so it swaps in place.
        let (text, about) = SessionConversationStore.provisionalReply(
            report + "\n<walnut-about tasks=\"mt-a-1\"/>", truncated: false, listHidden: false)
        XCTAssertEqual(text, "Two subagents still run.")
        XCTAssertEqual(about, ["mt-a-1"])
    }

    /// A tasks line before the report (review, 2026-11-20): the report goes first, so the
    /// tasks line is read and never prints, while it streams in too.
    func testATasksLineBeforeTheReportNeverPrints() {
        let text = "Answer\n<walnut-about tasks=\"mt-a-1\"/>\nFOR_USER_STATE: a\nFOR_USER_NOW: b\nFOR_USER_NEXT: c"
        XCTAssertEqual(TimelineTurnMarker.strip(text, listHidden: false), "Answer")
        XCTAssertEqual(TimelineTurnMarker.stripLive(text, listHidden: false), "Answer")
        let ns = text as NSString
        for end in 1...ns.length {
            let live = TimelineTurnMarker.stripLive(ns.substring(to: end), listHidden: false)
            XCTAssertFalse(live.contains("<w") || live.contains("FOR_"), "stripLive at \(end): \(live)")
        }
    }

    /// While a reply streams in, a tag of Walnut's around some words never flashes up, and lines naming a
    /// thread and its state, which are the agent's words, show as they come.
    func testATagNeverFlashesUpAndThreadLinesShowAsTheyCome() {
        let block = "th-0a1b2c3d4e5f: answered \u{00B7} posted\nth-1b2c3d4e5f60: waiting \u{00B7} in review"
        let wrapped = "Done.\n\n<walnut-turn-status>\n" + block + "\n</walnut-turn-status>\n\nNext I water them."
        let ns = wrapped as NSString
        for end in 1...ns.length {
            let live = TimelineTurnMarker.stripLive(ns.substring(to: end), listHidden: false)
            XCTAssertFalse(live.contains("<") || live.contains("walnut"), "at \(end): \(live)")
        }
        XCTAssertEqual(TimelineTurnMarker.strip(wrapped, listHidden: false), "Done.\n\n" + block + "\n\nNext I water them.")
        // A tag start the turn marker's own hold takes is left to it.
        XCTAssertEqual(TimelineTurnMarker.stripLive("Done.\n<walnut-turn st", listHidden: false), "Done.")
        XCTAssertEqual(TimelineTurnMarker.stripLive("Done.\n" + TimelineTurnMarker.tag, listHidden: false), "Done.")
        let headed = ("Here is where they stand:\n\n**Thread status:**\n- th-0a1b2c3d4e5f: answered \u{00B7} posted\n"
            + "- th-1b2c3d4e5f60: waiting \u{00B7} in review") as NSString
        for end in 1...headed.length {
            let text = headed.substring(to: end)
            XCTAssertEqual(InternalLines.strip(text, streaming: true, listHidden: false), text, "at \(end)")
        }
    }

    /// The agent-ack line after the report still folds the turn away.
    func testTheAckLineAfterTheReportStillReads() {
        let text = "Nothing for you.\nFOR_USER_STATE: working\n\(TimelineTurnMarker.tag)"
        XCTAssertEqual(TimelineTurnMarker.strip(text, listHidden: false), "Nothing for you.")
        XCTAssertEqual(TimelineTurnMarker.stripLive(text, listHidden: false), "Nothing for you.")
    }
}
