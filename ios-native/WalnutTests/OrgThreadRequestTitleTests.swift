import XCTest
@testable import Walnut

final class OrgThreadRequestTitleTests: XCTestCase {
    private func box(_ said: String, asks: String? = nil, _ text: String?) -> OrgThreadBoxes.Box {
        var m = OrgThreadMessage(id: "tm-1", at: "2026-12-25T09:00:00.000Z", text: said)
        m.asks = asks
        return OrgThreadBoxes.Box(key: "tm-1", kind: .answer, messages: [m], text: text, at: "2026-12-25T09:05:00.000Z")
    }

    func testTheQuestionAnAnswerOpensWithIsTheTitleAndSaidOnce() {
        for head in ["You asked: ", "**You asked:** ", "### \u{4F60}\u{95EE}\u{FF1A}", "**\u{4F60}\u{8981}\u{FF1A}"] {
            let end = head.hasPrefix("**") && !head.contains(":**") ? "**" : ""
            let d = OrgThreadRequestTitle.of(box("so um which shelf", asks: "Which shelf?", "\(head)Which shelf fits the wall?\(end)\n\nThe oak one."))
            XCTAssertEqual(d, .init(title: "Which shelf fits the wall?", text: "The oak one."), head)
        }
    }

    func testAnAnswerThatOpensWithoutItStandsWholeUnderTheLineBesideHisMessage() {
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um which shelf", asks: "Which shelf fits?", "The oak one.")), .init(title: "Which shelf fits?", text: "The oak one."))
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um which shelf", "The oak one.")), .init(title: nil, text: "The oak one."))
        XCTAssertEqual(OrgThreadRequestTitle.of(box("Which shelf fits?", asks: "Which shelf fits?", nil)), .init(title: nil, text: nil), "his words say it already")
    }

    func testNoWordOfAnAnswerIsLost() {
        // It keeps its own lines: the one beside his message would say it twice.
        for text in ["You asked: Which shelf?\nThe oak one.\n\nYou asked: Which screws?\nThe long ones.", "You asked: Which shelf?", "**You asked: which shelf?** The oak one.\nIt fits.",
                     "The oak one.\n\n**You asked:** Which screws?\nThe long ones."] {
            for asks in [nil, "Which shelf?"] { XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", asks: asks, text)), .init(title: nil, text: text)) }
        }
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", "You asked a good question.\nThe oak one.")), .init(title: nil, text: "You asked a good question.\nThe oak one."))
        for (line, title) in [("You want: the port in C#", "the port in C#"), ("**You asked:** #57 again", "#57 again"), ("You want: *.log files", "*.log files"), ("**You asked:** which one, and **why**", "which one, and **why**")] {
            XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", asks: "x", "\(line)\nDone.")), .init(title: title, text: "Done."))
        }
    }

    /// Words he watched being written do not move when they are filed.
    func testAnAnswerWrittenBeforeHisEyesStaysAsItCame() {
        let text = "You asked: Which shelf?\nThe oak one."
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", asks: "Which shelf fits?", text), whole: true), .init(title: "Which shelf fits?", text: text))
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", text), whole: true), .init(title: nil, text: text))
    }

    func testTheServersLineIsReadAndAnOlderServersMessageHasNone() throws {
        let m = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-1","at":"2026-12-25T09:00:00.000Z","text":"so um","asks":"Which shelf fits?"}"#.utf8))
        XCTAssertEqual(m.asks, "Which shelf fits?")
        XCTAssertNil(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-1","at":"2026-12-25T09:00:00.000Z","text":"so um"}"#.utf8)).asks)
    }
}
