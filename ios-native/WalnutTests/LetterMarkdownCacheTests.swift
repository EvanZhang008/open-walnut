import XCTest
@testable import Walnut

/// Which letter and card texts go into the shared Markdown cache (2026-12-09): settled text of a
/// bounded size does, so a card drawn again reads its blocks back; words still being written and a
/// text past the cache's per-entry bound never do, so a stream cannot push the session timeline's
/// rows out of the cache.
final class LetterMarkdownCacheTests: XCTestCase {
    func testSettledBoundedTextIsCached() {
        XCTAssertEqual(LetterMarkdownBody.cacheMode(for: "The crew comes on Friday.", asked: .shared), .shared)
        let atBound = String(repeating: "a", count: MarkdownParser.oversizedRowClipLimit)
        XCTAssertEqual(LetterMarkdownBody.cacheMode(for: atBound, asked: .shared), .shared)
    }

    func testStreamingWordsAreNeverCached() {
        XCTAssertEqual(LetterMarkdownBody.cacheMode(for: "Writing", asked: .skip), .skip)
    }

    func testATextPastTheBoundIsNeverCached() {
        let long = String(repeating: "a", count: MarkdownParser.oversizedRowClipLimit + 1)
        XCTAssertEqual(LetterMarkdownBody.cacheMode(for: long, asked: .shared), .skip)
    }

    func testALongLetterIsDrawnWhole() {
        let words = (0..<4000).map { "word\($0)" }.joined(separator: " ")
        XCTAssertGreaterThan(words.utf8.count, MarkdownParser.oversizedRowClipLimit)
        let text = LetterMarkdownBody.blocks(for: words).compactMap { block -> String? in
            if case .paragraph(let p) = block.kind { return String(p.characters) }
            return nil
        }.joined()
        XCTAssertTrue(text.contains("word3999"), "the letter's end was cut")
    }
}
