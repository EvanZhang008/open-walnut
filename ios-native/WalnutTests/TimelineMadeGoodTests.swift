import XCTest
@testable import Walnut

/// A refused Walnut op that a later call of it on the same target made good keeps no turn ending on the
/// ack line drawn (`TimelineMadeGood`), case for case with the web's tests/web/turn-end-made-good.test.ts
/// (garden words, invented). The phone reads a call's arguments from its input preview, the server's
/// `key: value` lines (src/core/tool-summary.ts renderToolInput).
final class TimelineMadeGoodTests: XCTestCase {
    private var clock = 0
    private func at() -> String { clock += 1; return String(format: "2026-12-13T00:00:%02dZ", clock) }

    private var notice: ChatMessage {
        var m = ChatMessage(id: "u\(clock)", role: "user", text: "These threads are due a check.", createdAt: at(), kind: nil)
        m.sentBy = "agent"
        return m
    }
    private func call(_ name: String, _ args: [(String, String)]?, failed: Bool = false) -> ChatMessage {
        let preview = args.map { $0.map { "\($0.0): \($0.1)" }.joined(separator: "\n") }
        return ChatMessage(id: "t\(clock)", role: "assistant", text: name, createdAt: at(), kind: .tool,
                           resultPreview: failed ? "bad_input: the summary asks him to decide." : "ok",
                           inputPreview: preview, isError: failed ? true : nil)
    }
    private var ack: ChatMessage { ChatMessage(id: "a\(clock)", role: "assistant", text: TimelineTurnMarker.tag, createdAt: at(), kind: nil) }
    private var words: ChatMessage { ChatMessage(id: "w\(clock)", role: "assistant", text: "The orchard card is rewritten.", createdAt: at(), kind: nil) }

    private let update = "mcp__walnut__thread_update", send = "mcp__walnut__task_send"
    private let thread1 = [("id", "th-00000000aa01"), ("reply", "The hedge is trimmed."), ("state", "answered")]
    private let thread1Again = [("id", "th-00000000aa01"), ("reply", "The hedge is trimmed to the gate."), ("state", "answered")]
    private let thread2 = [("id", "th-00000000aa02"), ("reply", "The pond is clear."), ("state", "answered")]

    override func tearDown() {
        TimelineMadeGood.inForce = false
        super.tearDown()
    }

    /// Whether the one turn of `rows` is hidden, with the switch `on`.
    private func hidden(_ rows: [ChatMessage], on: Bool = true) -> Bool {
        TimelineMadeGood.inForce = on
        return TimelineTurnShape.shape(rows, streaming: false).last?.kind == .hidden
    }

    private func turnA(_ end: ChatMessage) -> [ChatMessage] {
        [notice, call(update, thread1, failed: true), call("Bash", [("command", "git show")]), call(update, thread1), end]
    }
    private func turnB(_ end: ChatMessage) -> [ChatMessage] {
        [notice, call(update, thread1, failed: true), call(update, thread1Again), end]
    }

    func testARefusalTheSameThreadWrittenAgainMadeGoodHidesTheTurn() {
        XCTAssertTrue(hidden(turnA(ack)), "turn A")
        XCTAssertTrue(hidden(turnB(ack)), "turn B")
    }

    func testWithTheSwitchOffBothStayDrawn() {
        XCTAssertFalse(hidden(turnA(ack), on: false))
        XCTAssertFalse(hidden(turnB(ack), on: false))
    }

    func testTheSameRowsEndingInWordsAreAnAnswer() {
        XCTAssertFalse(hidden(turnA(words)))
        XCTAssertFalse(hidden(turnB(words)))
    }

    func testARefusalNeverMadeGoodKeepsTheTurnDrawn() {
        XCTAssertFalse(hidden([notice, call(update, thread1, failed: true), call(update, thread1, failed: true), ack]))
        XCTAssertFalse(hidden([notice, call(update, thread1, failed: true), ack]))
    }

    func testASuccessBeforeTheRefusalMakesNothingGood() {
        XCTAssertFalse(hidden([notice, call(update, thread1), call(update, thread1, failed: true), ack]))
    }

    func testAnotherOpsSuccessMakesNothingGood() {
        XCTAssertFalse(hidden([notice, call(update, thread1, failed: true), call(send, [("to", "a1b2c3d4")]), ack]))
    }

    func testASendToAnotherTaskMakesNothingGoodAndOneToTheSameTaskDoes() {
        XCTAssertFalse(hidden([notice, call(send, [("to", "aaaa1111"), ("text", "water the beds")], failed: true),
                               call(send, [("to", "bbbb2222"), ("text", "water the beds")]), ack]))
        XCTAssertTrue(hidden([notice, call(send, [("to", "aaaa1111"), ("text", "water the beds")], failed: true),
                              call(send, [("to", "aaaa1111"), ("text", "water the beds today")]), ack]))
    }

    func testAnotherThreadWrittenMakesNothingGood() {
        XCTAssertFalse(hidden([notice, call(update, thread1, failed: true), call(update, thread2), ack]))
    }

    func testACallThatNamesNoTargetIsNeverMadeGood() {
        let exec = "mcp__walnut__host_exec"
        XCTAssertFalse(hidden([notice, call(exec, [("command", "ls /beds")], failed: true), call(exec, [("command", "ls /pond")]), ack]))
        XCTAssertFalse(hidden([notice, call(exec, [("command", "ls /beds")], failed: true), call(exec, [("command", "ls /beds")]), ack]))
        // A row that carries no input at all (a slim read).
        XCTAssertFalse(hidden([notice, call(update, nil, failed: true), call(update, nil), ack]))
    }

    func testAFailedToolThatIsNoWalnutOpIsNeverMadeGood() {
        XCTAssertFalse(hidden([notice, call("Bash", [("command", "ls")], failed: true), call("Bash", [("command", "ls")]), ack]))
    }

    func testTwoRefusalsEachMadeGoodHideTheTurnAndOneLeftKeepsIt() {
        let toA = [("to", "aaaa1111")]
        XCTAssertTrue(hidden([notice, call(update, thread1, failed: true), call(send, toA, failed: true), call(send, toA), call(update, thread1), ack]))
        XCTAssertFalse(hidden([notice, call(update, thread1, failed: true), call(send, toA, failed: true), call(update, thread1), ack]))
    }

    func testTheTargetIsEachKeysFirstLineInTheWebsOrder() {
        XCTAssertEqual(TimelineMadeGood.target("text: hello\nto: aaaa1111\nid: th-1"), "th-1\u{0}aaaa1111")
        // A long value's later line that reads like a key is not the call's own argument.
        XCTAssertEqual(TimelineMadeGood.target("id: th-1\nreply: line one\nid: th-2"), "th-1")
        XCTAssertEqual(TimelineMadeGood.target("command: ls"), "")
        XCTAssertEqual(TimelineMadeGood.target(nil), "")
    }
}
