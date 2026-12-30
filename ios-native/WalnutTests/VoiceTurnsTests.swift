import XCTest
@testable import Walnut

/// What each turn is for, told from the messages it took (`VoiceTurns`) and from the page's rows
/// (`VoiceTurnRows`), never from words.
@MainActor
final class VoiceTurnsTests: XCTestCase {
    private typealias Line = VoiceTurns.Line

    private func turns(mine: String...) -> VoiceTurns {
        var turns = VoiceTurns()
        for id in mine { turns.said(id) }
        return turns
    }

    private func user(_ id: String?, report: Bool = false, by: String = "person") -> ChatMessage {
        var row = ChatMessage(id: "u-\(id ?? UUID().uuidString)", role: "user", text: "words", createdAt: "2026-12-29T10:00:00Z", kind: nil)
        row.walnutMessageId = id
        row.taskReport = report ? true : nil
        row.sentBy = by
        return row
    }

    private func answer(_ text: String) -> ChatMessage {
        ChatMessage(id: "a-\(text)", role: "assistant", text: text, createdAt: "2026-12-29T10:00:05Z", kind: nil)
    }

    private func rows(_ rows: [ChatMessage], _ turns: VoiceTurns) -> VoiceTurnRows { VoiceTurnRows(rows, turns: turns, provisional: [:]) }

    func testALineSaysWhatTheTurnIsFor() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["vp"]), shown: "")
        XCTAssertEqual(t.purpose, .other)
        t.turnEnded()
        t.took(Line(messageIds: ["t1"], taskReport: true), shown: "")
        XCTAssertEqual(t.purpose, .report)
        t.turnEnded()
        t.took(Line(messageIds: ["m1"], voice: true), shown: "")
        XCTAssertEqual(t.purpose, .answer)
        t.turnEnded()
        // Said in voice mode on another device: not what this phone waits for.
        t.took(Line(messageIds: ["elsewhere"], voice: true), shown: "")
        XCTAssertEqual(t.purpose, .other)
    }

    func testTheirWordsInTheMiddleOfATurnMakeTheRestTheirs() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["vp"]), shown: "")
        t.took(Line(messageIds: ["m1"]), shown: "For the VP.")
        XCTAssertEqual(t.purpose, .answer)
        XCTAssertEqual(t.words(of: "For the VP.\n\nFor you."), "For you.")
        // A report it takes on its way changes nothing, and its row begins no turn.
        t.took(Line(messageIds: ["t1"], taskReport: true), shown: "For the VP.\n\nFor you.")
        XCTAssertEqual(t.purpose, .answer)
        let told = rows([user("vp"), user("m1"), user("t1", report: true, by: "walnut"), answer("For you.")], t)
        XCTAssertEqual(told.answers.last?.text, "For you.")
        XCTAssertEqual(told.reports, [])
    }

    func testTheSameLineToldAgainChangesNothing() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["m1"]), shown: "")
        t.took(Line(messageIds: ["m1"]), shown: "Half an answer")
        XCTAssertEqual(t.words(of: "Half an answer, and the rest."), "Half an answer, and the rest.")
    }

    func testRowsSayTheSameOfATurnThatIsOver() {
        let t = turns(mine: "m1")
        let told = rows([
            user("vp", by: "session"), answer("For the VP."),
            user("m1"), answer("For you."),
            user("t1", report: true, by: "walnut"), answer("Let me check."), answer("The gate is green."),
            user("vp2", by: "session"), answer("For the VP again."),
        ], t)
        XCTAssertEqual(told.answers.filter { $0.role == "assistant" }.map(\.text), ["For you."])
        XCTAssertEqual(told.reports.map(\.id), ["t1"])
        XCTAssertEqual(told.reports.first?.row.text, "The gate is green.")
        XCTAssertEqual(told.reports.first?.isPast, true)
    }

    func testAReportWithNothingSaidToItIsNone() {
        let told = rows([user("t1", report: true, by: "walnut"), user("m1"), answer("For you.")], turns(mine: "m1"))
        XCTAssertEqual(told.reports, [])
        XCTAssertEqual(told.answers.last?.text, "For you.")
    }

    func testAMessageAnotherTurnFollowedWithNothingSaidIsAwaitedNoMore() {
        let t = turns(mine: "m1")
        XCTAssertEqual(rows([user("m1")], t).unanswered, [])
        XCTAssertEqual(rows([user("m1"), answer("For you."), user("vp"), answer("For the VP.")], t).unanswered, [])
        var step = answer("Bash")
        step = ChatMessage(id: "tool", role: "assistant", text: "Bash", createdAt: step.createdAt, kind: .tool)
        XCTAssertEqual(rows([user("m1"), step, user("vp"), answer("For the VP.")], t).unanswered, ["m1"])
    }

    // MARK: - The page's store

    func testTheStoreTellsATurnByItsLine() {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "voice-turns"), transport: MockSessionSendTransport())
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["t1"],"taskReport":true}"#))
        store.handle(SSEEvent(id: nil, event: "turn-start", data: "{}"))
        XCTAssertEqual(store.voiceTurns.purpose, .report)
        store.handle(SSEEvent(id: nil, event: "text-delta", data: #"{"delta":"The gate is green."}"#))
        store.handle(SSEEvent(id: nil, event: "turn-end", data: "{}"))
        XCTAssertNil(store.voiceTurns.purpose)
        XCTAssertEqual(store.voiceTurns.ended, .report)
    }

    func testAPageThatAttachesInTheMiddleReadsItFromTheSnapshot() {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "voice-turns-late"), transport: MockSessionSendTransport())
        store.handle(SSEEvent(id: nil, event: "snapshot", data: """
        {"isStreaming":true,"completedLen":1,"processStatus":"running","blocks":[{"type":"text","content":"Before."},\
        {"type":"user_line","rowIds":["vp"]},{"type":"text","content":"For the VP."},\
        {"type":"user_line","rowIds":["t1"],"taskReport":true},{"type":"text","content":"The gate"}]}
        """))
        XCTAssertEqual(store.voiceTurns.purpose, .report)
        XCTAssertEqual(store.voiceTurns.words(of: "For the VP.\n\nThe gate is green."), "The gate is green.")
    }

    func testAVoiceSendIsKnownByItsId() async {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "voice-turns-sent"), transport: MockSessionSendTransport())
        _ = await store.send("typed")
        XCTAssertEqual(store.voiceTurns.mine, [])
        _ = await store.send("what needs me?", voice: true)
        XCTAssertEqual(store.voiceTurns.mine.count, 1)
    }
}
