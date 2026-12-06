import XCTest
@testable import Walnut

/// The turn join rule on the phone (`CardTurnJoin`, the server's `src/lib/card-turn.ts`
/// joinTurnWords): one thread's words from several messages of a turn are added below a result,
/// and replace only holding words or an earlier piece they repeat whole. Runs the server's own cases
/// (`tests/fixtures/internal-lines/turn-join-cases.json`, read by `tests/lib/card-turn-join.test.ts`
/// too), so a change of the rule on one side the other lacks fails here.
final class CardTurnJoinTests: XCTestCase {
    private struct Case: Decodable {
        let label: String
        let messages: [String]
        let words: [String: String]
        /// The threads file a case's lines are named against (merges): the server's alone.
        let was: [String: [String]]?
    }

    private func cases() throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/internal-lines/turn-join-cases.json")
        return try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    }

    func testTheServersTurnJoinCases() throws {
        let all = try cases()
        XCTAssertGreaterThan(all.count, 20)
        var ran = 0
        for c in all where c.was == nil {
            let carry = c.messages.reduce(CardPairs.Carry()) { CardStream.read($1, $0) }
            for (thread, words) in c.words {
                let joined = CardTurnJoin.join(carry.pieces.filter { $0.thread == thread })
                XCTAssertEqual(Array(joined.utf16), Array(words.utf16), "\(c.label): \(thread)")
            }
            ran += 1
        }
        XCTAssertGreaterThan(ran, 20)
    }

    func testTheUnitsAreLinesCutAfterEachSentence() {
        XCTAssertEqual(CardTurnJoin.unitsOf("One. Two!\n\n- a\n- b"), ["One.", "Two!", "- a", "- b"])
        // Two CJK sentences, each ending in a full stop, with no space between them.
        XCTAssertEqual(CardTurnJoin.unitsOf("\u{82D7}\u{5E8A}\u{3002}\u{6D47}\u{6C34}\u{3002}"), ["\u{82D7}\u{5E8A}\u{3002}", "\u{6D47}\u{6C34}\u{3002}"])
    }

    func testAUnitIsComparedWithSpaceCaseMarksAndEndPunctuationSetAside() {
        XCTAssertEqual(CardTurnJoin.unitKey("  - All   Tests pass. "), "all tests pass")
        XCTAssertEqual(CardTurnJoin.unitKey("> 1. Yes!"), "yes")
        XCTAssertEqual(CardTurnJoin.unitKey("\u{6D4B}\u{8BD5}\u{901A}\u{8FC7}\u{4E86}\u{3002}"), "\u{6D4B}\u{8BD5}\u{901A}\u{8FC7}\u{4E86}")
    }

    func testOnlyAWholeRepeatReplaces() {
        let answer = "All tests pass."
        let addition = "The type check passes too, and all tests pass on WebKit."
        XCTAssertFalse(CardTurnJoin.rewrites(answer, addition))
        XCTAssertTrue(CardTurnJoin.rewrites(answer, "All tests pass. The type check passes too."))
        let p = { (w: String, held: Bool) in CardTurnJoin.Piece(thread: "th-0a1b2c3d4e5f", words: w, held: held) }
        XCTAssertEqual(CardTurnJoin.join([p(answer, false), p(addition, false)]), "\(answer)\n\n\(addition)")
        XCTAssertEqual(CardTurnJoin.join([p("Let me look.", true), p(answer, false)]), answer)
        XCTAssertEqual(CardTurnJoin.join([p(answer, false), p("", false)]), answer)
    }
}
