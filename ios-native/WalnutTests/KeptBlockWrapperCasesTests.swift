import XCTest
@testable import Walnut

/// A thread status block the keep rules leave in a reply (it holds a path the words do not, or it is
/// the whole reply) is drawn as lines: the wrapper tag a session made up around it goes
/// (`InternalLines.KeptBlockWrappers.drop`, the server's StripOptions keptBlockWrappers). Both sides
/// run `tests/fixtures/internal-lines/kept-wrapper-cases.json` (`shown` finished, `live` while it
/// streams in, `onShown` and `onLive` with threads_list_hidden on, all the server's stripTurnMarker), so a change on one side the other lacks fails here
/// or in `tests/lib/kept-wrapper-cases.test.ts`. Invented garden data.
final class KeptBlockWrapperCasesTests: XCTestCase {
    private struct Case: Decodable {
        let label: String
        let text: String
        let shown: String
        let live: String
        let onShown: String
        let onLive: String
    }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private func cases() throws -> [Case] {
        let url = Self.root.appendingPathComponent("tests/fixtures/internal-lines/kept-wrapper-cases.json")
        return try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    }

    /// Unit by unit, as the server compares: String == is canonical equivalence.
    private func same(_ got: String, _ want: String, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(Array(got.utf16), Array(want.utf16), label, file: file, line: line)
    }

    func testTheTimelineDrawsAKeptBlockWithoutItsMadeUpTag() throws {
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 8)
        for c in all {
            same(TimelineTurnMarker.strip(c.text, listHidden: false), c.shown, "finished: \(c.label)")
            same(TimelineTurnMarker.stripLive(c.text, listHidden: false), c.live, "live: \(c.label)")
            // The words the store matches a saved row by read the reply as the page draws it.
            same(SessionOwedRows.words(c.text, listHidden: false).text, c.shown, "owed words: \(c.label)")
            // threads_list_hidden on: the list rule reads the lines without the dropped tag.
            same(TimelineTurnMarker.strip(c.text, listHidden: true), c.onShown, "on, finished: \(c.label)")
            same(TimelineTurnMarker.stripLive(c.text, listHidden: true), c.onLive, "on, live: \(c.label)")
        }
    }

    /// The shared strip keeps its default, as the server's does: the tag stays there.
    func testTheSharedStripKeepsTheTagByDefault() throws {
        let c = try XCTUnwrap(try cases().first { $0.label == "a kept block with a path, in a made-up tag" })
        same(InternalLines.strip(c.text, listHidden: false), c.text, c.label)
        XCTAssertNotEqual(InternalLines.strip(c.text, listHidden: false, keptBlockWrappers: .drop), c.text)
    }
}
