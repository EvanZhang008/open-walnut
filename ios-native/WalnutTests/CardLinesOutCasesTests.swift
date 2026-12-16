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

    private struct Live: Decodable {
        let name: String
        let raw: String
        let hidden: String
        let drawn: String
    }

    private struct File: Decodable {
        let cases: [Case]
        let liveFold: [Live]
    }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    /// Unit by unit, as the server compares: String == is canonical equivalence.
    private func same(_ got: String, _ want: String, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(Array(got.utf16), Array(want.utf16), label, file: file, line: line)
    }

    private func file() throws -> File {
        let url = Self.root.appendingPathComponent("tests/fixtures/hidden-lines/no-card-lines.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    }

    func testTheHiddenViewTakesOutEveryCardLineAsTheServerDoes() throws {
        let all = try file().cases
        XCTAssertGreaterThanOrEqual(all.count, 10)
        for c in all {
            same(CardLinesOut.hiddenWithoutCardLines(c.hidden, streaming: c.streaming ?? false), c.drawn, c.name)
        }
    }

    /// The live fold's held end is read off the raw reply, as the server's `withoutHeldLines`.
    func testTheLiveFoldHoldsTheRepliesOpenEndAsTheServerDoes() throws {
        let all = try file().liveFold
        XCTAssertGreaterThanOrEqual(all.count, 5)
        for c in all { same(CardLinesOut.withoutHeldLines(c.hidden, raw: c.raw), c.drawn, c.name) }
    }

    /// The live fold as the phone draws it: a card line with words after it is in the fold; as the
    /// reply's open last line it is held at every character until a line break follows it.
    func testACardLineIsHeldOnlyWhileItIsTheOpenLastLine() {
        let card = #"<walnut-card thread="th-00000000be01" state="done" summary="x"/>"#
        let fold = { (raw: String) in CardLinesOut.liveHiddenLines(raw: raw, shown: TimelineTurnMarker.stripLive(raw, listHidden: false)) }
        same(fold("Working.\n\(card)\nThe beds are"), card, "words after it")
        let units = Array("Working.\n\(card)".utf16)
        for n in ("Working.\n".utf16.count + 1)...units.count {
            same(fold(String(decoding: units[..<n], as: UTF16.self)), "", "held at \(n)")
        }
        same(fold("Working.\n\(card)\n"), card, "whole once a line break follows")
    }

    /// A tasks line is never in the live fold, half or whole; one inside code is code, never held.
    func testATasksLineNeverReachesTheLiveFold() {
        let fold = { (raw: String) in CardLinesOut.liveHiddenLines(raw: raw, shown: TimelineTurnMarker.stripLive(raw, listHidden: false)) }
        same(fold("Done.\n<walnut-about\ntasks=\"mvm0n3bu-69"), "", "a tag over lines, still written")
        same(fold("Done.\n<walnut-about\ntasks=\"mvm0n3bu-6910\"\n/>"), "", "the same tag, closed")
        let code = "Here is the tag:\n```\n<walnut-about\ntasks=\"mvm0n3bu-6910\"\nmore code"
        same(MessageAboutTag.strip(code, streaming: true), code, "inside code it is drawn as it comes")
    }

    func testIsCardLinesOnly() {
        XCTAssertTrue(CardLinesOut.isCardLinesOnly(#"<walnut-card open="th-1"/>"#))
        XCTAssertFalse(CardLinesOut.isCardLinesOnly("FOR_USER_STATE: working"))
    }
}
