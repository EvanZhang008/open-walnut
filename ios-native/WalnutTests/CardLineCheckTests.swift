import XCTest
@testable import Walnut

/// A card line in the words he sees reads as the older word that does the same, and an older line as before
/// (`CardLineCheck`): the cases of the server's tests/lib/card-line-words.test.ts.
final class CardLineCheckTests: XCTestCase {
    private static let id = "th-0000000fe001"
    private static let ask = #"ask="Larch or oak?" options="Larch; Oak" kind="user_own" why="his garden""#
    private func read(_ attributes: String) -> CardPairs.Line? { CardLineCheck.read(#"<walnut-card thread="\#(Self.id)" \#(attributes)/>"#) }

    func testTheNewWordsReadAsTheOlderOnes() {
        let cases = [
            (#"state="wip""#, "working"), (#"state="wip" needs="nothing""#, "working"), (#"state="wip" needs="you""#, "working"),
            (#"state="snoozed""#, "waiting"), (#"state="snoozed" needs="nothing""#, "waiting"), (#"state="snoozed" until="2026-12-26T09:00:00Z""#, "waiting"),
            // News while the work goes on: "update", which the live card reads as work.
            (#"state="snoozed" needs="you""#, "working"), (#"state="snoozed" until="2026-12-26 09:00" needs="you""#, "working"),
            (#"state="done""#, "answered"), (#"state="done" needs="you""#, "answered"),
            (#"state="done" needs="nothing""#, "done"), (#"state="done" words="close it""#, "done"),
            (#"needs="you" \#(Self.ask)"#, "needs"), (#"state="wip" needs="you" \#(Self.ask)"#, "needs"), (#"state="snoozed" \#(Self.ask)"#, "needs"),
            (#"needs="you" options="Larch; Oak" latest="Larch or oak?""#, "needs"),
            // An emoji beside the state, and a decision that names the ones it replaces.
            ("state=\"wip\" react=\"\u{1F44D}\" owed=\"yes\"", "working"), (#"needs="you" supersedes="ask-a1b2c3" \#(Self.ask)"#, "needs"),
        ]
        for (line, want) in cases { XCTAssertEqual(read(line), .init(thread: Self.id, state: want), line) }
    }

    func testTheOlderWordsReadAsBefore() {
        for (line, want) in [(#"state="working""#, "working"), (#"state="waiting""#, "waiting"), (#"state="answered" latest="In""#, "answered"),
                             (#"state="update""#, "working"), (#"state="needs" \#(Self.ask)"#, "needs"), (#"state="needs" decision="ask-a1b2c3" \#(Self.ask)"#, "needs"),
                             (##"state="update" replaces="#57""##, "working"), (##"state="done" needs="you" replaces="#57""##, "answered")] {
            XCTAssertEqual(read(line), .init(thread: Self.id, state: want), line)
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
