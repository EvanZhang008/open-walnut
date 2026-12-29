import XCTest
@testable import Walnut

/// A thread that holds a decision letter or a Board choice (`OrgThreadHeld`): its choices are on its card, and his answer is theirs.
@MainActor
final class OrgThreadHeldTests: XCTestCase {
    private static let letter = #""letter":{"id":"lt-1","task":"t-9","options":[{"id":"send","label":"Send the draft","description":"As it is","recommended":true},{"id":"self","label":"I write it"}]}"#
    private static let choice = #""choice":{"board":"t-7","id":"c-1","options":[{"value":"a","label":"Oak"},{"value":"b","label":"Birch"}],"recommended":"b"}"#

    private func thread(_ more: String, state: String = "needs", askId: String? = "ask-1") throws -> OrgThread {
        let id = askId.map { #","askId":"\#($0)""# } ?? ""
        let json = #"{"id":"th-1","title":"The letter","ask":"Which one?","state":"\#(state)","one_card":true,"messages":[],"createdAt":"2026-12-28T08:00:00.000Z","updatedAt":"2026-12-28T08:00:00.000Z"\#(id),\#(more)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    /// Both kinds: every card of the list has the choices, from the first draw.
    func testTheCardOffersTheChoicesOfWhatItHolds() throws {
        let l = OrgThreadsStore(taskId: "node-held", threads: [try thread(Self.letter)], cache: nil).threads?.first
        XCTAssertEqual(l?.options, [.init(id: "send", label: "Send the draft", detail: "As it is", recommended: true), .init(id: "self", label: "I write it")])
        let c = OrgThreadsStore(taskId: "node-held", threads: [try thread(Self.choice)], cache: nil).threads?.first
        XCTAssertEqual(c?.options, [.init(id: "a", label: "Oak"), .init(id: "b", label: "Birch", recommended: true)])
    }

    /// Decided, set aside, not waiting, or a question with no id: nothing to press.
    func testWhatNoLongerWaitsOffersNothing() throws {
        for t in [try thread(Self.letter.dropLast() + #","done":true}"#), try thread(Self.choice.dropLast() + #","off":true}"#),
                  try thread(Self.letter, state: "working"), try thread(Self.letter, askId: nil)] {
            XCTAssertNil(OrgThreadHeld.offered([t])?.first?.options)
        }
    }

    /// The option he pressed goes by its id with the words he wrote for it; words alone are a reply to the letter, or the Board's answer.
    func testHisAnswerGoesToTheLetterOrTheBoard() throws {
        let l = try XCTUnwrap(OrgThreadHeld.answered(by: "ask-1", on: try thread(Self.letter)))
        XCTAssertEqual(l.way("Send the draft", pick: "Send the draft"), .letterOption(id: "lt-1", action: "send", words: ""))
        XCTAssertEqual(l.way(AnswerFields.optionWithWords("Send the draft", "but on Monday"), pick: "Send the draft"), .letterOption(id: "lt-1", action: "send", words: "but on Monday"))
        XCTAssertEqual(l.way("Neither yet", pick: nil), .letterWords(id: "lt-1", text: "Neither yet"))
        let c = try XCTUnwrap(OrgThreadHeld.answered(by: "ask-1", on: try thread(Self.choice)))
        XCTAssertEqual(c.way("Birch", pick: "Birch"), .board(owner: "t-7", id: "c-1", option: "b", text: nil))
        XCTAssertEqual(c.way("Ask me in May", pick: nil), .board(owner: "t-7", id: "c-1", option: nil, text: "Ask me in May"))
    }

    /// Words to another question, or to the thread, are never the letter's answer.
    func testOnlyTheQuestionItAsksIsTheLetters() throws {
        let t = try thread(Self.letter)
        XCTAssertNil(OrgThreadHeld.answered(by: "ask-0", on: t))
        XCTAssertNil(OrgThreadHeld.answered(by: nil, on: t))
        XCTAssertNil(OrgThreadHeld.answered(by: nil, on: try thread(Self.letter, askId: nil)))
    }
}
