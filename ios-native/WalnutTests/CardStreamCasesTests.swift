import XCTest
@testable import Walnut

/// The live card (experiment threads_card_stream) reads a turn's words the server's way on the
/// phone too: `CardStream.parts` is the port of `cardStreamParts` (src/lib/card-stream.ts), and
/// both run `tests/fixtures/card-stream/cases.json` (`tests/lib/card-stream-cases.test.ts` keeps
/// the file what the server gives now), so a change on one side the other lacks fails here.
final class CardStreamCasesTests: XCTestCase {
    private struct Case: Decodable {
        let label: String
        let texts: [String]
        let parts: [CardStream.Part]
    }

    private func cases() throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/card-stream/cases.json")
        return try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    }

    func testTheSharedCases() throws {
        let all = try cases()
        XCTAssertGreaterThan(all.count, 100)
        for c in all {
            XCTAssertEqual(units(CardStream.parts(c.texts)), units(c.parts), c.label)
        }
    }

    /// Compared unit by unit as the server's strings are: Swift's `==` on String is canonical
    /// equivalence, so "\n\u{301}" and a composed form would read as equal when they are not.
    private struct Units: Equatable { let thread: [UInt16]; let words: [UInt16]; let closed: Bool }
    private func units(_ parts: [CardStream.Part]) -> [Units] {
        parts.map { Units(thread: Array($0.thread.utf16), words: Array($0.words.utf16), closed: $0.closed) }
    }

    /// An opening written inline is hidden by the chat's own strip too, as on the server.
    func testAnInlineOpeningIsHiddenFromTheChat() {
        let open = #"<walnut-card open="th-0a1b2c3d4e5f"/>"#
        XCTAssertEqual(CardTagLines.strip("\(open)The bed takes 40 cm."), "The bed takes 40 cm.")
        XCTAssertEqual(CardTagLines.strip(#"The bed takes 40 cm. <walnut-card open="th-0a"#, streaming: true), "The bed takes 40 cm.")
    }
}
