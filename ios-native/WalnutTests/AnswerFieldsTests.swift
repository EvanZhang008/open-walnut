import XCTest
@testable import Walnut

/// An option he presses takes the words he typed for that decision with it (`AnswerFields`).
@MainActor
final class AnswerFieldsTests: XCTestCase {
    private final class Box { var words = ""; var sent: [String] = [] }

    private func field(_ box: Box) -> AnswerFields.Field {
        .init(holds: { !box.words.isEmpty }, press: { send in Task { if await send(box.words, []) { box.sent.append(box.words); box.words = "" } } })
    }

    private func press(_ fields: AnswerFields, _ keys: [String]) async -> (words: String, draft: String?) {
        await withCheckedContinuation { done in
            fields.press(keys) { words, _, draft in done.resume(returning: (words, draft)); return true }
        }
    }

    func testAnOptionTakesTheWordsOfTheBoxThatAnswersThisDecision() async {
        let fields = AnswerFields(), card = Box(), reply = Box()
        fields.add("card", owner: card, field(card))
        fields.add("reply", owner: reply, field(reply))
        reply.words = "but only for north pier"
        let got = await press(fields, ["card", "reply"])
        XCTAssertEqual(got.words, "but only for north pier")
        XCTAssertEqual(got.draft, "reply")
    }

    func testABoxWithNothingToSendIsToldOfThePressAndTheOptionGoesAlone() async {
        let fields = AnswerFields(), box = Box()
        var passed = 0
        fields.add("card", owner: box, .init(holds: { false }, press: { _ in XCTFail("nothing to send") }, passes: { passed += 1 }))
        let got = await press(fields, ["card"])
        XCTAssertEqual(got.words, "")
        XCTAssertEqual(passed, 1)
    }

    func testWordsBegunForSomethingElseStayAndTheOptionGoesAlone() async {
        let fields = AnswerFields(), other = Box()
        fields.add("other", owner: other, field(other))
        other.words = "a reply to another message"
        let got = await press(fields, ["card"])
        XCTAssertEqual(got.words, "")
        XCTAssertNil(got.draft)
        XCTAssertEqual(other.words, "a reply to another message")
    }

    func testABoxDrawnAnewIsNotTakenOutByTheOldOneLeaving() async {
        let fields = AnswerFields(), old = Box(), new = Box()
        fields.add("card", owner: old, field(old))
        fields.add("card", owner: new, field(new))
        fields.remove("card", owner: old)
        new.words = "yes, from Monday"
        let got = await press(fields, ["card"])
        XCTAssertEqual(got.words, "yes, from Monday")
    }

    func testTheOptionIsTheAnswersFirstLine() {
        XCTAssertEqual(AnswerFields.optionWithWords("From 9 January", " but only for north pier\n"), "From 9 January\n\nbut only for north pier")
        XCTAssertEqual(AnswerFields.optionWithWords("From 9 January", " \n"), "From 9 January")
        XCTAssertEqual(AnswerFields.optionWithWords("Metal", "in spring", joined: ". "), "Metal. in spring")
    }
}
