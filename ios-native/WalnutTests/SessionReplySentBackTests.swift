import XCTest
@testable import Walnut

/// A reply a turn-end check sent back after the phone drew it (it told a cause nothing read backs, and
/// is written again): the stream's `reply-sent-back` frame names its words, and they leave the live
/// turn, as they left the web chat. 2026-12-14: the held first draft stayed on screen, so the person
/// read the unchecked reply and then the rewrite.
@MainActor
final class SessionReplySentBackTests: XCTestCase {
    private let step = "Looking at the gate first."
    private let draft = "The gate fails because the hinge is rusted, so the deer get in at night."
    private let rewrite = "I read the hinge: it turns freely. Why the gate fails is not known yet."

    private func event(_ name: String, _ body: [String: Any], id: Int? = nil) -> SSEEvent {
        let data = (try? JSONSerialization.data(withJSONObject: body)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return SSEEvent(id: id.map(String.init), event: name, data: data)
    }

    /// A store on a primary stream whose turn runs: the attach snapshot of an idle buffer, then the turn's start.
    private func runningStore(_ tag: String) -> SessionConversationStore {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "sent-back-\(tag)"), transport: MockSessionSendTransport())
        store.handle(event("snapshot", ["blocks": [], "isStreaming": false, "completedLen": 0, "processStatus": "idle"]))
        store.handle(event("status", ["processStatus": "running"], id: 1))
        store.handle(event("turn-start", [:], id: 2))
        return store
    }

    private func say(_ store: SessionConversationStore, _ text: String, from id: Int) {
        var n = id
        var rest = Substring(text)
        while !rest.isEmpty {
            let piece = rest.prefix(20)
            rest = rest.dropFirst(piece.count)
            store.handle(event("text-delta", ["delta": String(piece)], id: n))
            n += 1
        }
    }

    /// The live text is folded in on a short timer.
    private func settle() async { try? await Task.sleep(for: .milliseconds(400)) }

    func testTheWordsOfAReplySentBackLeaveTheLiveTurnAndTheRewriteFollowsAsItsOwnBlock() async {
        let store = runningStore("after-tool")
        say(store, step, from: 10)
        store.handle(event("tool", ["name": "Read", "toolUseId": "tu-1"], id: 20))
        store.handle(event("tool-result", ["toolUseId": "tu-1"], id: 21))
        say(store, draft, from: 30)
        await settle()
        XCTAssertEqual(store.liveText, "\(step)\n\n\(draft)")
        let tools = store.liveTools.count

        store.handle(event("reply-sent-back", ["text": draft], id: 40))
        XCTAssertEqual(store.liveText, step, "only the reply sent back is taken")
        XCTAssertEqual(store.liveTools.count, tools, "the tool rows of the turn stay")
        XCTAssertTrue(store.streaming)

        say(store, rewrite, from: 50)
        await settle()
        XCTAssertEqual(store.liveText, "\(step)\n\n\(rewrite)")
    }

    func testAReplySentBackBeforeItsLastWordsWereFoldedInIsTakenWhole() async {
        let store = runningStore("pending")
        say(store, draft, from: 10)
        // No settle: the last deltas are still waiting for the flush timer.
        store.handle(event("reply-sent-back", ["text": draft], id: 40))
        XCTAssertEqual(store.liveText, "")
        say(store, "  \(rewrite)", from: 50)
        await settle()
        XCTAssertEqual(store.liveText, rewrite, "the rewrite starts the live turn, with no leading space")
    }

    func testWordsThatAreNotTheEndOfWhatIsDrawnTakeNothing() async {
        let store = runningStore("mismatch")
        say(store, step, from: 10)
        await settle()
        store.handle(event("reply-sent-back", ["text": draft], id: 40))
        store.handle(event("reply-sent-back", ["text": "   "], id: 41))
        store.handle(SSEEvent(id: "42", event: "reply-sent-back", data: "{}"))
        XCTAssertEqual(store.liveText, step)
        // A short line that reads as the reply's end is not that reply: the live turn holds all of it.
        let other = runningStore("short-tail")
        say(other, "so the deer get in at night.", from: 10)
        await settle()
        other.handle(event("reply-sent-back", ["text": draft], id: 40))
        XCTAssertEqual(other.liveText, "so the deer get in at night.")
        // The same hold said twice takes its words once.
        say(store, " \(draft)", from: 50)
        await settle()
        store.handle(event("reply-sent-back", ["text": draft], id: 60))
        store.handle(event("reply-sent-back", ["text": draft], id: 61))
        XCTAssertEqual(store.liveText, step)
    }
}
