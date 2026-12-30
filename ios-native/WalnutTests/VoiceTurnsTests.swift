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

    private func rows(_ rows: [ChatMessage], _ turns: VoiceTurns) -> VoiceTurnRows { VoiceTurnRows(rows, turns: turns) }

    func testALineSaysWhatTheTurnIsFor() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["vp"]), shown: "")
        XCTAssertEqual(t.purpose, .other)
        t.turnEnded()
        t.took(Line(messageIds: ["t1"], taskReport: true), shown: "")
        XCTAssertEqual(t.purpose, .report)
        t.turnEnded()
        t.took(Line(messageIds: ["m1"]), shown: "")
        XCTAssertEqual(t.purpose, .answer)
        t.turnEnded()
        // Said in voice mode on another device: not what this phone waits for.
        t.took(Line(messageIds: ["elsewhere"]), shown: "")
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

    func testATurnWithNoLineIsNobodys() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["m1"]), shown: "")
        t.turnEnded(live: "For you.", row: "provisional-reply-1")
        XCTAssertEqual(t.provisional["provisional-reply-1"]?.purpose, .answer)
        XCTAssertFalse(t.endedUnknown)
        // The next one says nothing of itself: it is not taken for the one before.
        t.turnEnded(live: "For someone.", row: "provisional-reply-2")
        XCTAssertEqual(t.provisional["provisional-reply-2"]?.purpose, .other)
        XCTAssertTrue(t.endedUnknown)
        var made = answer("For someone.")
        made = ChatMessage(id: "provisional-reply-2", role: "assistant", text: made.text, createdAt: made.createdAt, kind: nil)
        XCTAssertEqual(rows([user("m1"), answer("For you."), made], t).answers.last?.text, "For you.")
    }

    func testATurnThatStartsAfterOneThatEndedUnheardIsNotTheirs() {
        // Its line came before it, and its answer had begun.
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["m1"]), shown: "")
        t.took(Line(messageIds: ["vp"]), shown: "For you.")
        t.turnStarted(after: "For you.")
        XCTAssertEqual(t.purpose, .other)
        XCTAssertFalse(t.within.contains("vp"), "its answer would pass for theirs")
        let told = rows([user("m1"), answer("For you."), user("vp", by: "session"), answer("For the VP.")], t)
        XCTAssertEqual(told.answers.filter { $0.role == "assistant" }.map(\.text), ["For you."])
        // Said before the turn that it is of, with nothing written yet: that turn's.
        var next = turns(mine: "m2")
        next.took(Line(messageIds: ["m2"]), shown: "")
        next.turnStarted(after: "")
        XCTAssertEqual(next.purpose, .answer)
    }

    func testWordsThatCanNotBeToldApartAreHeld() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["vp"]), shown: "")
        t.took(Line(messageIds: ["m1"]), shown: "For the VP.")
        XCTAssertEqual(t.words(of: "For the VP.\n\nFor you."), "For you.")
        // The page moved some of it into rows: which words are left can not be told.
        XCTAssertNil(t.words(of: "the VP.\n\nFor you."))
        t.turnEnded(live: "the VP.\n\nFor you.", row: "provisional-reply-1")
        XCTAssertTrue(t.endedUnknown)
        XCTAssertEqual(t.provisional["provisional-reply-1"]?.purpose, .other)
        // A snapshot that shows only the end of the turn.
        t.started(over: [.init(line: Line(messageIds: ["vp"]), shown: ""), .init(line: Line(messageIds: ["m1"]), shown: nil)])
        XCTAssertEqual(t.purpose, .answer)
        XCTAssertNil(t.words(of: "of it. For you."))
    }

    func testARowMadeOfAMixedTurnHoldsTheirPartOnly() {
        var t = turns(mine: "m1")
        t.took(Line(messageIds: ["vp"]), shown: "")
        t.took(Line(messageIds: ["m1"]), shown: "For the VP.")
        t.turnEnded(live: "For the VP.\n\nFor you.", row: "provisional-reply-1")
        let made = ChatMessage(id: "provisional-reply-1", role: "assistant", text: "For the VP.\n\nFor you.", createdAt: "2026-12-29T10:00:05Z", kind: nil)
        XCTAssertEqual(rows([made], t).answers.map(\.text), ["For you."])
    }

    func testWhatAPageMovedAboveTheirMessageIsNoAnswer() {
        // They spoke while the session wrote to someone else: the page keeps those words in a row above theirs.
        let moved = ChatMessage(id: "sent-run-4-text", role: "assistant", text: "For the VP.", createdAt: "2026-12-29T10:00:06Z", kind: nil)
        let told = rows([user("m1"), answer("For you."), moved], turns(mine: "m1", "m2"))
        XCTAssertEqual(told.answers.filter { $0.role == "assistant" }.map(\.text), ["For you."])
    }

    func testAReportNotSeenFromItsStartIsLate() {
        var t = turns()
        t.took(Line(messageIds: ["t1"], taskReport: true), shown: "")
        XCTAssertEqual(t.late, [])
        // The same turn, told once more by a snapshot after a moment without a stream.
        t.started(over: [.init(line: Line(messageIds: ["t1"], taskReport: true), shown: "")])
        XCTAssertEqual(t.late, [])
        t.started(over: [.init(line: Line(messageIds: ["t2"], taskReport: true), shown: "")])
        XCTAssertEqual(t.late, ["t1", "t2"], "the one before ended with nobody there")
        t.took(Line(messageIds: ["t3"], taskReport: true), shown: "The gate", isLate: true)
        XCTAssertTrue(t.late.contains("t3"))
        // The stream was lost in it.
        t.turnEnded()
        t.took(Line(messageIds: ["t4"], taskReport: true), shown: "")
        t.lost()
        XCTAssertNil(t.purpose)
        XCTAssertTrue(t.late.contains("t4"))
    }

    // MARK: - The page's store

    /// What the page's stream says, as its text is flushed.
    private func write(_ text: String, on store: SessionConversationStore) {
        store.handle(SSEEvent(id: nil, event: "text-delta", data: "{\"delta\":\"\(text)\"}"))
    }

    private func page(_ id: String, mine: String...) -> SessionConversationStore {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: id), transport: MockSessionSendTransport())
        for one in mine { store.voiceSentElsewhere(one) }
        return store
    }

    /// Their answer runs, the stream drops, it ends, and a turn of an unnamed line runs as the page comes back.
    func testComingBackInTheMiddleOfAnUnnamedTurnForgetsTheirs() {
        let store = page("voice-turns-a", mine: "m1")
        store.handle(SSEEvent(id: nil, event: "turn-start", data: "{}"))
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["m1"]}"#))
        write("For you.", on: store)
        XCTAssertEqual(store.voiceTurns.purpose, .answer)
        store.handle(SSEEvent(id: nil, event: "snapshot", data: """
        {"isStreaming":true,"completedLen":0,"processStatus":"running","blocks":[{"type":"user_line"},{"type":"text","content":"For the VP."}]}
        """))
        XCTAssertEqual(store.voiceTurns.purpose, .other)
        // And with no line at all.
        store.handle(SSEEvent(id: nil, event: "snapshot", data: """
        {"isStreaming":true,"completedLen":0,"processStatus":"running","blocks":[{"type":"text","content":"For the VP too."}]}
        """))
        XCTAssertNil(store.voiceTurns.purpose)
    }

    /// Their line comes before its turn, the stream drops, and the turn is over as the page comes back.
    func testALineWhoseTurnWasNeverSeenSaysNothingOfTheNextOne() {
        let store = page("voice-turns-b", mine: "m1")
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["m1"]}"#))
        XCTAssertEqual(store.voiceTurns.purpose, .answer)
        store.handle(SSEEvent(id: nil, event: "snapshot", data: #"{"isStreaming":false,"completedLen":1,"processStatus":"idle","blocks":[{"type":"text","content":"For you."}]}"#))
        XCTAssertNil(store.voiceTurns.purpose)
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["vp"]}"#))
        XCTAssertEqual(store.voiceTurns.purpose, .other)
        XCTAssertEqual(store.voiceTurns.within, [])
    }

    func testATurnThatStopsWithNoEndSaysNothingOfTheNextOne() {
        let store = page("voice-turns-stop", mine: "m1")
        store.handle(SSEEvent(id: nil, event: "turn-start", data: "{}"))
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["m1"]}"#))
        store.handle(SSEEvent(id: nil, event: "error", data: #"{"message":"It failed."}"#))
        XCTAssertNil(store.voiceTurns.purpose)
    }

    /// An older server says that a turn starts when a message is queued in the middle of one.
    func testAStartInTheMiddleOfATurnIsNoNewTurn() {
        let store = page("voice-turns-queued", mine: "m1")
        func frame(_ event: String, _ data: String = "{}") { store.handle(SSEEvent(id: nil, event: event, data: data)) }
        frame("snapshot", #"{"isStreaming":false,"completedLen":0,"processStatus":"idle","blocks":[]}"#)
        frame("replay", #"{"through":0}"#)
        frame("line-taken", #"{"messageIds":["m1"]}"#)
        frame("turn-start")
        // Twice, before a word of it.
        frame("turn-start")
        XCTAssertEqual(store.voiceTurns.purpose, .answer)
        write("Two things need you.", on: store)
        frame("turn-start")
        XCTAssertEqual(store.voiceTurns.purpose, .answer)
        write(" The gate first.", on: store)
        frame("line-taken", #"{"messageIds":["t1"],"taskReport":true}"#)
        frame("turn-end")
        XCTAssertFalse(store.voiceTurns.endedUnknown)
        // All of it is one answer: the part before the start is neither lost nor a second one.
        XCTAssertEqual(store.voiceTurns.provisional.values.map(\.purpose), [.answer])
        XCTAssertEqual(store.voiceTurns.provisional.values.map(\.words), [nil])
        XCTAssertTrue(store.messages.contains { $0.text == "Two things need you. The gate first." })
        // The next turn is a new one.
        frame("turn-start")
        XCTAssertNil(store.voiceTurns.purpose)
    }

    /// Idle with no `turn-end`: what comes next is a new turn, whose words do not join the old ones.
    func testAStartAfterIdleIsANewTurn() {
        for lineFirst in [true, false] {
            let store = page("voice-turns-idle-\(lineFirst)", mine: "m1")
            func frame(_ event: String, _ data: String = "{}") { store.handle(SSEEvent(id: nil, event: event, data: data)) }
            frame("snapshot", #"{"isStreaming":false,"completedLen":0,"processStatus":"idle","blocks":[]}"#)
            frame("replay", #"{"through":0}"#)
            frame("line-taken", #"{"messageIds":["m1"]}"#)
            frame("turn-start")
            write("Two things need you.", on: store)
            frame("status", #"{"processStatus":"idle"}"#)
            let line = #"{"messageIds":["vp"]}"#
            if lineFirst { frame("line-taken", line) }
            frame("turn-start")
            if !lineFirst { frame("line-taken", line) }
            write("For the VP.", on: store)
            XCTAssertEqual(store.voiceTurns.purpose, .other, "line first: \(lineFirst)")
            frame("turn-end")
            XCTAssertTrue(store.messages.contains { $0.text == "For the VP." }, "line first: \(lineFirst)")
        }
    }

    /// The companion has no snapshot: it says what its replay is of, and that frames are gone.
    func testTheCompanionsReplayIsLateAndAGapForgets() {
        let store = page("voice-turns-cloud", mine: "m1")
        func frame(_ id: String?, _ event: String, _ data: String = "{}") {
            store.handle(SSEEvent(id: id, event: event, data: data, connection: 7))
        }
        frame(nil, "bridge-online")
        frame(nil, "replay", #"{"through":11}"#)
        frame("10", "line-taken", #"{"messageIds":["t1"],"taskReport":true}"#)
        frame("11", "turn-start")
        XCTAssertEqual(store.voiceTurns.purpose, .report)
        XCTAssertEqual(store.voiceTurns.late, ["t1"])
        frame("12", "turn-end")
        frame("13", "line-taken", #"{"messageIds":["m1"]}"#)
        XCTAssertEqual(store.voiceTurns.purpose, .answer)
        XCTAssertEqual(store.voiceTurns.late, ["t1"])
        frame(nil, "replay", #"{"gap":true}"#)
        XCTAssertNil(store.voiceTurns.purpose)
    }

    func testTheStoreTellsATurnByItsLine() {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "voice-turns"), transport: MockSessionSendTransport())
        store.handle(SSEEvent(id: nil, event: "line-taken", data: #"{"messageIds":["t1"],"taskReport":true}"#))
        store.handle(SSEEvent(id: nil, event: "turn-start", data: "{}"))
        XCTAssertEqual(store.voiceTurns.purpose, .report)
        write("The gate is green.", on: store)
        store.handle(SSEEvent(id: nil, event: "turn-end", data: "{}"))
        XCTAssertNil(store.voiceTurns.purpose)
        XCTAssertEqual(store.voiceTurns.provisional.values.map(\.purpose), [.report])
        XCTAssertFalse(store.voiceTurns.endedUnknown)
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
