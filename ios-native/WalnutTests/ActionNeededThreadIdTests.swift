import XCTest
@testable import Walnut

/// A task's ask that carries its thread (server experiment `ask_threads`, 2026-12-01): the `ask`
/// item in `user_status.actions[]` gains one key, `threadId`, the thread that holds the question.
/// The phone reads past it: the item, its keys, its words box and its row's line are the same with
/// it as without it, and the answer still goes to its session as `Answer to "<summary>": <words>`.
/// The JSON is the task as the server sends it (server tests/e2e/ask-threads.test.ts, its
/// core/action-needed.ts `ask` item: summary, detail, sessionId, form, options, at).
final class ActionNeededThreadIdTests: XCTestCase {
    static let threadID = "th-5b1e0c2a9d7f4e3b8a6c1d0e"
    static let summary = "Bamboo or metal for the bean trellis?"
    static let why = "Bamboo is cheaper and lasts two seasons; metal lasts ten years. I recommend bamboo for this year."

    /// One task asking one thing, with or without the thread key on its ask item.
    static func taskJSON(threadId: String?) -> String {
        let thread = threadId.map { ",\"threadId\":\"\($0)\"" } ?? ""
        let options = #"[{"id":"o1","label":"Bamboo","recommended":true},{"id":"o2","label":"Metal"}]"#
        return """
        {"id":"task-garden-beans","title":"Plan the bean bed","status":"in_progress","phase":"IN_PROGRESS",
         "priority":"none","project":"Garden","created_at":"2026-11-30T08:00:00.000Z","updated_at":"2026-12-01T04:00:00.000Z",
         "user_status":{"state":"needs","source":"session","ask":"\(summary)","category":"decide",
          "at":"2026-12-01T04:00:00.000Z","checkedAt":"2026-12-01T04:00:00.000Z","askBy":"self","askSessionId":"sess-garden-beans",
          "actions":[{"kind":"ask","id":"ask:bean-trellis","summary":"\(summary)","detail":"\(why)",
           "sessionId":"sess-garden-beans",
           "form":{"summary":"\(summary)","more":"\(why)","kind":"single","options":\(options)},
           "options":\(options),"at":"2026-12-01T04:00:00.000Z"\(thread)}]}}
        """
    }

    private func task(threadId: String?) throws -> WalnutTask {
        try JSONDecoder().decode(WalnutTask.self, from: Data(Self.taskJSON(threadId: threadId).utf8))
    }

    private func askItem(_ task: WalnutTask) throws -> WalnutActionItem {
        try XCTUnwrap(task.userStatus?.actions?.first { $0.kind == "ask" }, "the task's ask item did not decode")
    }

    /// The key is read past: the item decodes whole, and the same as the one without it.
    func testAnAskThatCarriesItsThreadDecodesWhole() throws {
        let threaded = try task(threadId: Self.threadID)
        let plain = try task(threadId: nil)
        XCTAssertEqual(threaded.userStatus, plain.userStatus, "the thread key changed how the status reads")
        let item = try askItem(threaded)
        XCTAssertEqual(item, try askItem(plain))
        XCTAssertEqual(item.id, "ask:bean-trellis")
        XCTAssertEqual(item.summary, Self.summary)
        XCTAssertEqual(item.detail, Self.why)
        XCTAssertEqual(item.sessionId, "sess-garden-beans")
        XCTAssertEqual(item.formKind, "single")
        XCTAssertEqual(item.options?.map(\.label), ["Bamboo", "Metal"])
        XCTAssertEqual(item.options?.first?.recommended, true)
        // The phone's own copy (its disk cache) goes back out without the key, and reads the same.
        let encoded = try JSONEncoder().encode(item)
        XCTAssertFalse(String(decoding: encoded, as: UTF8.self).contains("threadId"))
        XCTAssertEqual(try JSONDecoder().decode(WalnutActionItem.self, from: encoded), item)
    }

    /// What decides the row: the same keys, the same words box, the same line, the same answer.
    func testTheRowAnswersItAsBefore() throws {
        let threaded = try task(threadId: Self.threadID)
        let plain = try task(threadId: nil)
        let item = try askItem(threaded)
        let before = try askItem(plain)

        XCTAssertEqual(ActionNeededModel.answer(item), .askOptions)
        XCTAssertEqual(ActionNeededModel.answer(item), ActionNeededModel.answer(before))
        XCTAssertEqual(ActionNeededModel.askOptions(item).map(\.label), ["Bamboo", "Metal"])
        XCTAssertEqual(ActionNeededModel.askOptions(item), ActionNeededModel.askOptions(before))
        XCTAssertEqual(ActionNeededModel.words(item, hasSession: true), .sessionAnswer, "no words box under the ask")
        XCTAssertEqual(ActionNeededModel.words(item, hasSession: true), ActionNeededModel.words(before, hasSession: true))
        XCTAssertEqual(ActionNeededModel.placeholder(.sessionAnswer), ActionNeededModel.placeholder(ActionNeededModel.words(before, hasSession: true)))
        XCTAssertEqual(ActionNeededModel.pages([item], answered: [:]).map(\.id), ["ask:bean-trellis"])

        // The row: Needs you, its card in place of its own line, the same Decide line.
        XCTAssertEqual(TeamStatusModel.state(of: threaded), .needs)
        XCTAssertEqual(TeamStatusModel.state(of: threaded), TeamStatusModel.state(of: plain))
        XCTAssertTrue(ActionNeededModel.ownLineIsItem(threaded.userStatus))
        XCTAssertEqual(ActionNeededModel.ownLineIsItem(threaded.userStatus), ActionNeededModel.ownLineIsItem(plain.userStatus))
        XCTAssertEqual(TeamStatusModel.needCategory(threaded.userStatus), .decide)
        XCTAssertEqual(TeamStatusModel.needLine(threaded.userStatus), TeamStatusModel.needLine(plain.userStatus))

        // Its answer, a key or words: the web's message to its session, with no thread in it.
        XCTAssertEqual(ActionNeededModel.answerMessage(summary: item.summary, words: "Bamboo"),
                       #"Answer to "Bamboo or metal for the bean trellis?": Bamboo"#)
        XCTAssertEqual(ActionNeededModel.sessionMessage(.sessionAnswer, summary: item.summary, text: "Bamboo now, metal next spring"),
                       #"Answer to "Bamboo or metal for the bean trellis?": Bamboo now, metal next spring"#)
    }

    /// A yes/no ask and an ask in words only, each with its thread: Yes and No, or its box and Open.
    func testTheOtherShapesWithAThreadReadAsBefore() throws {
        func item(_ json: String) throws -> WalnutActionItem {
            try JSONDecoder().decode(WalnutActionItem.self, from: Data(json.utf8))
        }
        let yesNo = try item(#"{"kind":"ask","id":"ask:oven","summary":"Bake the rye loaves tonight?","sessionId":"sess-bakery","form":{"summary":"Bake the rye loaves tonight?","kind":"yes_no"},"threadId":"th-0c1d2e3f4a5b6c7d8e9f0a1b"}"#)
        XCTAssertEqual(ActionNeededModel.answer(yesNo), .askOptions)
        XCTAssertEqual(ActionNeededModel.askOptions(yesNo).map(\.label), ["Yes", "No"])
        let words = try item(#"{"kind":"ask","id":"ask:sign","summary":"What should the shop sign say?","sessionId":"sess-bakery","form":{"summary":"What should the shop sign say?","kind":"text"},"threadId":"th-1d2e3f4a5b6c7d8e9f0a1b2c"}"#)
        XCTAssertEqual(ActionNeededModel.answer(words), .openSession)
        XCTAssertEqual(ActionNeededModel.words(words, hasSession: true), .sessionAnswer)
        // An odd thread key (not a string) is read past all the same.
        let odd = try item(#"{"kind":"ask","id":"ask:oven","summary":"Bake the rye loaves tonight?","sessionId":"sess-bakery","form":{"summary":"Bake the rye loaves tonight?","kind":"yes_no"},"threadId":{"id":7}}"#)
        XCTAssertEqual(odd, yesNo)
    }
}
