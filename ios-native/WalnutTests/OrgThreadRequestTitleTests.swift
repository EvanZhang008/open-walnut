import XCTest
@testable import Walnut

final class OrgThreadRequestTitleTests: XCTestCase {
    private func box(_ said: String, asks: String? = nil, _ text: String?) -> OrgThreadBoxes.Box {
        var m = OrgThreadMessage(id: "tm-1", at: "2026-12-25T09:00:00.000Z", text: said)
        m.asks = asks
        return OrgThreadBoxes.Box(key: "tm-1", kind: .answer, messages: [m], text: text, at: "2026-12-25T09:05:00.000Z")
    }

    func testAnAnswerStandsWholeWhateverLineItOpensWith() {
        for text in ["You asked: Which shelf?\n\nThe oak one.", "**You want:** the shelf\nThe oak one.", "Which shelf?\nThe oak one."] {
            XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", asks: "Which shelf fits?", text)), .init(title: "Which shelf fits?", text: text))
            XCTAssertEqual(OrgThreadRequestTitle.of(box("so um", text)), .init(title: nil, text: text))
        }
    }

    func testTheTitleIsTheLineBesideHisMessage() {
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um which shelf", asks: "Which shelf fits?", "The oak one.")), .init(title: "Which shelf fits?", text: "The oak one."))
        XCTAssertEqual(OrgThreadRequestTitle.of(box("so um which shelf", "The oak one.")), .init(title: nil, text: "The oak one."))
        XCTAssertEqual(OrgThreadRequestTitle.of(box("Which shelf fits?", asks: "Which shelf fits?", nil)), .init(title: nil, text: nil), "his words say it already")
    }

    func testTheServersLineIsReadAndAnOlderServersMessageHasNone() throws {
        let m = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-1","at":"2026-12-25T09:00:00.000Z","text":"so um","asks":"Which shelf fits?"}"#.utf8))
        XCTAssertEqual(m.asks, "Which shelf fits?")
        XCTAssertNil(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-1","at":"2026-12-25T09:00:00.000Z","text":"so um"}"#.utf8)).asks)
    }
}
