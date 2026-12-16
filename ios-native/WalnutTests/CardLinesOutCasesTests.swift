import XCTest
@testable import Walnut

/// The "Hidden by Walnut" fold reads card lines by the server's one rule (`src/lib/card-lines-out.ts`,
/// ported as `CardLinesOut`): both sides run `tests/fixtures/hidden-lines/no-card-lines.json`, so a
/// change on one side the other lacks fails here or in `tests/web/hidden-no-card-lines.test.ts`.
/// While a reply streams in, a card line still being written is drawn nowhere until it closes.
/// Invented garden data.
final class CardLinesOutCasesTests: XCTestCase {
    private struct Case: Decodable {
        let name: String
        let hidden: String
        let drawn: String
        let streaming: Bool?
    }

    private struct File: Decodable { let cases: [Case] }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    /// Unit by unit, as the server compares: String == is canonical equivalence.
    private func same(_ got: String, _ want: String, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(Array(got.utf16), Array(want.utf16), label, file: file, line: line)
    }

    func testTheHiddenViewTakesOutEveryCardLineAsTheServerDoes() throws {
        let url = Self.root.appendingPathComponent("tests/fixtures/hidden-lines/no-card-lines.json")
        let all = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
        XCTAssertGreaterThanOrEqual(all.count, 10)
        for c in all {
            same(CardLinesOut.hiddenWithoutCardLines(c.hidden, streaming: c.streaming ?? false), c.drawn, c.name)
        }
    }

    func testAHalfCardLineIsHeldAtEveryCharacterUntilItsLineEnds() {
        let before = "FOR_USER_STATE: working"
        let tag = #"<walnut-card thread="th-00000000be01" state="answered" summary="The beds are dug"/>"#
        let text = before + "\n" + tag
        let units = Array(text.utf16)
        for n in (before.utf16.count + 2)...units.count {
            let soFar = String(decoding: units[..<n], as: UTF16.self)
            same(CardLinesOut.withoutHeldCardLine(soFar), before, "held at \(n)")
        }
        // Once its line ends, the whole card line is in the fold.
        same(CardLinesOut.withoutHeldCardLine(text + "\n"), text + "\n", "whole once its line ends")
    }

    /// The live fold holds only the reply's own open last line: a whole card line with words after it
    /// is in the fold while the words still come in.
    func testTheLiveFoldHoldsOnlyTheOpenLastLine() {
        let tag = #"<walnut-card thread="th-00000000be01" state="done" summary="x"/>"#
        let raw = "Working.\n\(tag)\nThe beds are"
        same(TimelineRowBuilder.liveHiddenLines(raw: raw, shown: "Working.\nThe beds are"), tag, "whole line, words after it")
        let half = "Working.\n<walnut-card thread=\"th-00000000be01\" sta"
        same(TimelineRowBuilder.liveHiddenLines(raw: half, shown: "Working."), "", "its own last line, still open")
    }

    func testOtherHiddenLinesAreNeverHeld() {
        let text = "FOR_USER_STATE: working\n<walnut-turn status=\"agent-ack\"/>"
        same(CardLinesOut.withoutHeldCardLine(text), text, "a turn marker is no card line")
        XCTAssertTrue(CardLinesOut.isCardLinesOnly(#"<walnut-card open="th-1"/>"#))
        XCTAssertFalse(CardLinesOut.isCardLinesOnly("FOR_USER_STATE: working"))
    }
}
