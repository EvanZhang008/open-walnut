import XCTest
@testable import Walnut

/// A card line in the words he sees reads as the older word that does the same, and an older line as before
/// (`CardLineCheck`): the cases of the server's tests/lib/card-line-words.test.ts.
final class CardLineCheckTests: XCTestCase {
    private static let id = "th-0000000fe001"
    private static let ask = #"ask="Larch or oak?" options="Larch; Oak" kind="user_own" why="his garden""#
    /// What a line is read as: where the thread stands and, unless said here, no question and no word that no answer goes with it.
    private func plain(_ state: String, saysNone: Bool = false, asks: Bool = false) -> CardPairs.Line {
        .init(thread: Self.id, state: state, saysNone: saysNone, asks: asks)
    }
    private func read(_ attributes: String) -> CardPairs.Line? { CardLineCheck.read(#"<walnut-card thread="\#(Self.id)" \#(attributes)/>"#) }

    func testTheNewWordsReadAsTheOlderOnes() {
        let cases = [
            (#"state="wip""#, "working"), (#"state="wip" needs="nothing""#, "working"), (#"state="wip" needs="you""#, "working"),
            (#"state="snoozed""#, "waiting"), (#"state="snoozed" needs="nothing""#, "waiting"), (#"state="snoozed" until="2026-12-26T09:00:00Z""#, "waiting"),
            // News while the work goes on: "update", which the live card reads as work.
            (#"state="snoozed" needs="you""#, "working"), (#"state="snoozed" until="2026-12-26 09:00" needs="you""#, "working"),
            (#"state="done""#, "answered"), (#"state="done" needs="you""#, "answered"),
            (#"state="done" needs="nothing""#, "done"),
        ]
        for (line, want) in cases { XCTAssertEqual(read(line), plain(want), line) }
        // A close on the reader's own words, or an emoji with the answer still owed: the line says no answer goes with it.
        XCTAssertEqual(read(#"state="done" words="close it""#), plain("done", saysNone: true))
        XCTAssertEqual(read("state=\"wip\" react=\"\u{1F44D}\" owed=\"yes\""), plain("working", saysNone: true))
        // A decision asks, in `ask` or else in its newest line, also one that names the ones it replaces.
        for line in [#"needs="you" \#(Self.ask)"#, #"state="wip" needs="you" \#(Self.ask)"#, #"state="snoozed" \#(Self.ask)"#,
                     #"needs="you" options="Larch; Oak" latest="Larch or oak?""#, #"needs="you" supersedes="ask-a1b2c3" \#(Self.ask)"#] {
            XCTAssertEqual(read(line), plain("needs", asks: true), line)
        }
    }

    func testTheOlderWordsReadAsBefore() {
        for (line, want) in [(#"state="working""#, "working"), (#"state="waiting""#, "waiting"), (#"state="answered" latest="In""#, "answered"),
                             (#"state="update""#, "working"),
                             (##"state="update" replaces="#57""##, "working"), (##"state="done" needs="you" replaces="#57""##, "answered")] {
            XCTAssertEqual(read(line), plain(want), line)
        }
        for line in [#"state="needs" \#(Self.ask)"#, #"state="needs" decision="ask-a1b2c3" \#(Self.ask)"#] {
            XCTAssertEqual(read(line), plain("needs", asks: true), line)
        }
        XCTAssertEqual(read(#"merge="th-0000000fe002" state="done""#)?.saidAnswered, true)
    }

    /// His words beside any state answer the thread's waiting decision, with its id or without (the server's `names`).
    func testHisWordsAnswerADecisionWithAnyState() {
        for (line, want) in [(#"state="wip" words="By hand, please." latest="By hand""#, "working"), (#"state="snoozed" words="By hand""#, "waiting"),
                             (#"state="wip" needs="you" words="By hand""#, "working"), (#"state="done" words="By hand" decision="ak-a1b2c3""#, "done"),
                             (#"state="wip" words="By hand" decision="ask-a1b2c3""#, "working"), (#"state="snoozed" user_words="By hand" decision="AK-a1b2""#, "waiting"),
                             (#"words="By hand" decision="ak-a1b2" \#(Self.ask)"#, nil), (#"needs="you" words="By hand" decision="ak-a1b2" \#(Self.ask)"#, "needs"),
                             // The id needs his words, and only the id goes with them.
                             (#"state="wip" decision="ask-a1b2c3""#, nil), (#"state="wip" words="" decision="ask-a1b2c3""#, nil),
                             (#"state="wip" words="By hand" decision="same""#, nil), (#"state="wip" words="By hand" decision="ask-a1b2c3" kind="user_own""#, nil)] {
            XCTAssertEqual(read(line)?.state, want, line)
        }
    }

    func testWhatTheServerRefusesIsNoLine() {
        for line in [#"needs="him" state="wip""#, #"needs="nothing" \#(Self.ask)"#, #"needs="you""#, #"state="open""#, "",
                     #"state="snoozed" until="later""#, #"state="wip" until="4h""#, #"state="snoozed" until="4h" \#(Self.ask)"#,
                     #"needs="you" options="Larch; Oak""#, ##"state="wip" replaces="#57""##] {
            XCTAssertNil(read(line), line)
        }
    }
}
