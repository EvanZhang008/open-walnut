import XCTest
@testable import Walnut

/// Experiment threads_list_hidden on the phone (`ThreadListLines`): an agent's own list of thread ids
/// and states never shows in a reply. The rules are the server's: both run the cases in
/// `tests/fixtures/internal-lines/list-hidden-cases.json` (`shown` with the switch on, `off` with it
/// off, today's strip), so a change on one side the other lacks fails here or in
/// `tests/lib/thread-list-hidden.test.ts`. The streaming cases below are that file's too (invented
/// garden data).
final class ThreadListHiddenCasesTests: XCTestCase {
    private struct Case: Decodable {
        let label: String
        let text: String
        let streaming: Bool?
        let shown: String
        let off: String
        /// What the screen draws with the switch off where it is not `off`: the timeline strip takes a
        /// kept block's made-up wrapper tag out too (KeptBlockWrapperCasesTests), as the server's does.
        let offDrawn: String?
    }

    private func drawnOff(_ c: Case) -> String { c.offDrawn ?? c.off }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private func cases() throws -> [Case] {
        let url = Self.root.appendingPathComponent("tests/fixtures/internal-lines/list-hidden-cases.json")
        return try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    }

    /// Unit by unit, as the server compares: String == is canonical equivalence.
    private func same(_ got: String, _ want: String, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(Array(got.utf16), Array(want.utf16), label, file: file, line: line)
    }

    func testTheSharedCasesOnAndOff() throws {
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 20)
        for c in all {
            let streaming = c.streaming ?? false
            same(InternalLines.strip(c.text, streaming: streaming, listHidden: true), c.shown, "on: \(c.label)")
            same(InternalLines.strip(c.text, streaming: streaming, listHidden: false), c.off, "off: \(c.label)")
        }
    }

    /// Every place that draws a reply strips it through `TimelineTurnMarker.strip` / `stripLive`; the
    /// switch reaches them as an argument (no global), and the stored words read it the same way.
    func testTheTimelineStripTakesTheSwitch() throws {
        for c in try cases() where c.streaming != true {
            same(TimelineTurnMarker.strip(c.text, listHidden: true), c.shown, "on: \(c.label)")
            same(SessionOwedRows.words(c.text, listHidden: true).text, c.shown, "owed words on: \(c.label)")
            same(TimelineTurnMarker.strip(c.text, listHidden: false), drawnOff(c), "off: \(c.label)")
            same(SessionOwedRows.words(c.text, listHidden: false).text, drawnOff(c), "owed words off: \(c.label)")
        }
    }

    /// The layout takes the switch in its input (`TimelineInput.listHidden`, as `showHiddenLines`), and
    /// a flip lays the same rows out again: the memo of the rows drawn before it goes.
    func testTheLayoutTakesTheSwitchAndAFlipRedraws() async throws {
        // A list in the middle of the reply: today's rule keeps it (off), the hide takes it out (on).
        let c = try XCTUnwrap(try cases().first { $0.label == "wrapped in prose: a list in the middle of the reply" })
        XCTAssertTrue(c.off.contains("th-00000000aa02"))
        XCTAssertFalse(c.shown.contains("th-00000000aa02"))
        let reply = ChatMessage(id: "a1", role: "assistant", text: c.text, createdAt: "2026-12-14T01:00:00Z", kind: nil)
        let actor = TimelineLayoutActor()
        func drawn(_ listHidden: Bool) async -> String {
            let input = TimelineInput(messages: [reply], streaming: false, liveText: "", liveTextTruncated: false,
                                      activity: nil, showLoadEarlier: false, width: 390, expandedRowIDs: [], listHidden: listHidden)
            return await actor.buildSnapshot(input).rows.map { row -> String in
                if case .text(let text) = row.content { return text.string }
                return String(describing: row.content)
            }.joined(separator: "\n")
        }
        let off = await drawn(false)
        XCTAssertTrue(off.contains("th-00000000aa02"), off)
        let on = await drawn(true)
        XCTAssertFalse(on.contains("th-00000000aa02"), on)
        XCTAssertTrue(on.contains("Next I water them."), on)
        let back = await drawn(false)
        XCTAssertTrue(back.contains("th-00000000aa02"), back)
        // The live tail takes it too.
        let builder = TimelineRowBuilder()
        let live = builder.liveRows(liveText: c.text, storeTruncated: false, activity: nil, width: 390,
                                    tailRevision: 0, cachedHead: nil, listHidden: true)
        XCTAssertFalse(live.rows.contains { row in
            if case .text(let text) = row.content { return text.string.contains("th-00000000aa02") }
            return false
        })
    }

    /// The finished turn's provisional reply reads the switch as the leader's parse does, so it matches
    /// the saved row the read brings.
    @MainActor
    func testTheProvisionalReplyTakesTheSwitch() throws {
        for c in try cases() where c.streaming != true {
            same(SessionConversationStore.provisionalReply(c.text, truncated: false, listHidden: true).text, c.shown, c.label)
            same(SessionConversationStore.provisionalReply(c.text, truncated: false, listHidden: false).text, drawnOff(c), c.label)
        }
    }

    /// The switch is the server's experiment (the server's test checks the id is one of
    /// src/core/experimental.ts, which the test package does not carry).
    func testTheSwitchIsTheServersExperiment() {
        XCTAssertEqual(ThreadListLines.experimentID, "threads_list_hidden")
    }

    /// While a reply streams in, no prefix of it shows a raw thread id, and the whole of it ends as the
    /// finished reply reads.
    func testNoRawIDFlashesWhileAReplyStreams() {
        let streamed = [
            "The beds are dug.\n\n- th-1a2b3c4d: needs | wire or wood | unknown\n- th-5e6f7a8b: answered | title Seeds | ordered | unknown\n",
            "I finished both.\n\n- th-1a2b3c4d: done | merged https://example.com/pr/1 | unknown\n- th-5e6f7a8b: done | report at /home/u/r.html | unknown\n\nNext I clean up.",
            "Here is where your threads stand:\n\n- th-1a2b3c4d: working | login fix\n- th-5e6f7a8b: needs | pick the database",
            "Done.\n\n- Garden lights (th-1a2b3c4d): working | wiring | unknown\n- **th-5e6f7a8b**: needs | pick | unknown",
            "Done.\n\n- **th-1a2b3c4d**: needs | pick | unknown\n- `th-5e6f7a8b`: working | x | unknown",
            "Done.\n\n- Thread th-1a2b3c4d: needs | pick | unknown",
            "Done.\n\n1. th-1a2b3c4d: needs | pick | unknown\n2. th-5e6f7a8b: working | x | unknown",
        ]
        for text in streamed {
            let chars = Array(text)
            for n in 1...chars.count {
                let shown = TimelineTurnMarker.stripLive(String(chars[..<n]), listHidden: true)
                XCTAssertFalse(shown.contains("th-1") || shown.contains("th-5"), "prefix \(n): \(shown.debugDescription)")
            }
            same(TimelineTurnMarker.stripLive(text, listHidden: true), TimelineTurnMarker.strip(text, listHidden: true), text)
        }
    }

    /// Words shown are never taken back: a list before the prose, a sentence ending `(`.
    func testWordsShownAreNeverTakenBack() {
        for text in [
            "- th-1a2b3c4d: needs | wire or wood | unknown\n- th-5e6f7a8b: working | login | unknown\n\nThe beds are dug, and I water them next.",
            "I merged it into the login thread (th-1a2b3c4d), done.",
        ] {
            var prev = ""
            let chars = Array(text)
            for n in 1...chars.count {
                let shown = TimelineTurnMarker.stripLive(String(chars[..<n]), listHidden: true)
                let kept = String(prev.reversed().drop(while: \.isWhitespace).reversed())
                XCTAssertTrue(shown.hasPrefix(kept), "prefix \(n): \(prev.debugDescription) -> \(shown.debugDescription)")
                prev = shown
            }
            same(prev, TimelineTurnMarker.strip(text, listHidden: true), text)
        }
    }

    func testAWrapperPairTheHideEmptiesGoesAndOneEmptyBeforeStays() {
        let text = "The beds are dug.\n\n<walnut-turn-status>\n- th-1a2b3c4d \u{00B7} waiting \u{00B7} the trellis wood is on order\n- th-5e6f7a8b \u{00B7} waiting \u{00B7} pick the seed mix\n</walnut-turn-status>"
        same(InternalLines.strip(text, listHidden: true), "The beds are dug.", "emptied pair at the end")
        let mid = "The beds are dug.\n\n<walnut-turn-status>\n- th-1a2b3c4d \u{00B7} waiting \u{00B7} the trellis wood\n</walnut-turn-status>\n\nNext I water them."
        same(InternalLines.strip(mid, listHidden: true), "The beds are dug.\n\nNext I water them.", "emptied pair in the middle")
        let empty = "The beds are dug.\n\n<walnut-note>\n</walnut-note>\n\n- th-1a2b3c4d: needs | pick | unknown\n\nNext I water them."
        same(InternalLines.strip(empty, listHidden: true), "The beds are dug.\n\n<walnut-note>\n</walnut-note>\n\nNext I water them.", "a pair empty before")
        same(InternalLines.strip(mid, listHidden: false), InternalLines.strip(mid, listHidden: false), "off")
    }

    func testALineWaitsOnlyWhileItMayStillBecomeAListLine() {
        for line in ["- ", "- t", "- th-1a", "- th-1a2b3c4d", "- th-1a2b3c4d: ", "- th-1a2b3c4d: nee", "- th-1a2b3c4d: needs ",
                     "- **th-1a2b3c4d**: done", "Garden lights (th-1a2b3c4d", "Garden lights (th-1a2b3c4d): working",
                     "1", "12", "- Thr", "- Thread", "- Thread th-1a", "- `th-5e", "- **`th-5e"] {
            XCTAssertTrue(ThreadListLines.listLineSoFar(line), line)
        }
        for line in ["- the beds", "- th-1a2b3c4d: needs, pick wire", "- th-1a2b3c4d: the login thread",
                     "Garden lights (th-1a2b3c4d): working on the wiring", "| th-1a2b3c4d | needs", "> th-1a2b3c4d: needs"] {
            XCTAssertFalse(ThreadListLines.listLineSoFar(line), line)
        }
    }

    /// Off, a streaming line that may still become a list line is today's rule's to hold or show.
    func testOffStreamingIsTodaysRule() {
        let text = "The beds are dug.\n\n- th-1a2b3c4d: nee"
        same(TimelineTurnMarker.stripLive(text, listHidden: false), MessageAboutTag.strip(InternalLines.strip(text, streaming: true, listHidden: false), streaming: true), "off")
        same(InternalLines.strip("The beds are dug.\n\n1", streaming: true, listHidden: false), "The beds are dug.\n\n1", "off, a number shows")
        same(InternalLines.strip("The beds are dug.\n\n1", streaming: true, listHidden: true), "The beds are dug.", "on, a number waits")
    }
}
