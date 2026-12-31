import XCTest
@testable import Walnut

/// The user's own send takes a conversation to its newest message only when the view is there
/// already (`SendKeepsPlace`, the server experiment chat_send_keeps_place). A reader who writes
/// about an earlier point in a chat must keep that place, so the send does not scroll away from it.
/// On the demo server, with the two conversation stores a send goes through.
@MainActor
final class SendKeepsPlaceTests: XCTestCase {
    private var savedURL: URL?
    private var savedToken: String?
    private let api = WalnutAPI()

    override func setUp() async throws {
        // As in DemoModeTests: the host's own feeds stay down for the whole class.
        LifecycleHub.shared.teardownAll()
        savedURL = AppConfig.processServerURLOverride
        savedToken = AppConfig.processTokenOverride
        AppConfig.processServerURLOverride = DemoMode.baseURL
        AppConfig.processTokenOverride = DemoMode.token
        DemoServer.shared.latencyScale = 0
        DemoServer.shared.turnScale = 0
        DemoServer.shared.reset()
        DemoURLProtocol.resetLog()
    }

    override func tearDown() async throws {
        SendKeepsPlace.forced = nil
        DemoServer.shared.reset()
        DemoServer.shared.latencyScale = 1
        DemoServer.shared.turnScale = 1
        AppConfig.processServerURLOverride = savedURL
        AppConfig.processTokenOverride = savedToken
    }

    nonisolated override class func tearDown() {
        MainActor.assumeIsolated { LifecycleHub.shared.resumeAll() }
        super.tearDown()
    }

    /// Far enough from the end that only the pin could say he is there.
    private let readingEarlier: CGFloat = 900

    func testTheRule() {
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: false, pinned: false, gap: 900), "off: every send goes to the newest message")
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: false, pinned: true, gap: 0))
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: true, pinned: true, gap: 0), "on, at the newest message: the send shows what he sent")
        XCTAssertFalse(SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: 900), "on, reading earlier: the conversation stays where he reads")
        // The pin lets go 200 points up and comes back only within 40: between them he can be
        // at the end and not pinned.
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: 60), "on, a few lines from the end: the send follows")
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: SendKeepsPlace.nearEnd))
        XCTAssertFalse(SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: SendKeepsPlace.nearEnd + 1))
        XCTAssertFalse(SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: SendKeepsPlace.unknownGap), "no gap told yet: the pin alone decides")
    }

    func testReadsEarlierIsThePinLettingGoFarFromTheEnd() {
        XCTAssertTrue(SendKeepsPlace.readsEarlier(pinned: false, gap: readingEarlier))
        XCTAssertTrue(SendKeepsPlace.readsEarlier(pinned: false, gap: SendKeepsPlace.nearEnd + 1))
        XCTAssertFalse(SendKeepsPlace.readsEarlier(pinned: false, gap: SendKeepsPlace.nearEnd), "within the band he is at the end")
        XCTAssertFalse(SendKeepsPlace.readsEarlier(pinned: false, gap: 0))
        XCTAssertFalse(SendKeepsPlace.readsEarlier(pinned: true, gap: readingEarlier), "a pinned reader follows the end, however far it is")
        XCTAssertFalse(SendKeepsPlace.readsEarlier(pinned: true, gap: 0))
        XCTAssertFalse(SendKeepsPlace.readsEarlier(pinned: false, gap: SendKeepsPlace.unknownGap), "no gap told yet: not reading earlier")
        // It is the send rule's own line: where a send stays, the jump is offered (an unknown gap aside).
        for gap in [0, 40, 80, 81, 200, 900] as [CGFloat] {
            XCTAssertEqual(SendKeepsPlace.readsEarlier(pinned: false, gap: gap),
                           !SendKeepsPlace.rule(keepsPlace: true, pinned: false, gap: gap), "gap \(gap)")
        }
    }

    /// Scripted turns run to their end, so no reply is still streaming into a store under test.
    private func settleTurns() {
        let deadline = Date().addingTimeInterval(5)
        while DemoServer.shared.pendingStepCount > 0, Date() < deadline {
            usleep(5_000)
        }
        DemoServer.shared.turnQueue.sync {}
        DemoServer.shared.streams.drain()
        XCTAssertEqual(DemoServer.shared.pendingStepCount, 0, "scripted turns did not finish")
    }

    // MARK: - A session chat

    private func openSession() async throws -> SessionConversationStore {
        let listed = try await api.sessions().sessions
        let session = try XCTUnwrap(listed.first { $0.id == "s-crash" })
        let store = SessionConversationStore(session: session, resumeIDs: SessionStreamResumeIDs(defaults: nil))
        await store.open()
        return store
    }

    func testASessionSendWhileReadingEarlierStaysWhereHeReads() async throws {
        SendKeepsPlace.forced = true
        let store = try await openSession()
        defer { store.close() }
        store.bottomPinned = false
        store.endGap = readingEarlier
        let before = store.scrollToBottomSignal
        let accepted = await store.send("About the point I am reading")
        XCTAssertTrue(accepted)
        XCTAssertFalse(store.bottomPinned, "the send pinned a conversation he reads earlier in to its end")
        XCTAssertEqual(store.scrollToBottomSignal, before, "the send scrolled to the newest message")
    }

    func testASessionSendAFewLinesFromTheEndFollowsIt() async throws {
        SendKeepsPlace.forced = true
        let store = try await openSession()
        defer { store.close() }
        store.bottomPinned = false
        store.endGap = 60
        let before = store.scrollToBottomSignal
        let accepted = await store.send("Still at the end, really")
        XCTAssertTrue(accepted)
        XCTAssertTrue(store.bottomPinned, "a send a few lines from the end did not follow it")
        XCTAssertGreaterThan(store.scrollToBottomSignal, before)
    }

    func testASessionSendAtTheNewestMessageShowsWhatHeSent() async throws {
        SendKeepsPlace.forced = true
        let store = try await openSession()
        defer { store.close() }
        store.bottomPinned = true
        let before = store.scrollToBottomSignal
        let accepted = await store.send("From the end of the chat")
        XCTAssertTrue(accepted)
        XCTAssertTrue(store.bottomPinned)
        XCTAssertGreaterThan(store.scrollToBottomSignal, before, "a send at the newest message did not follow it")
    }

    func testOffASessionSendGoesToTheNewestMessageAsBefore() async throws {
        SendKeepsPlace.forced = false
        let store = try await openSession()
        defer { store.close() }
        store.bottomPinned = false
        store.endGap = readingEarlier
        let before = store.scrollToBottomSignal
        let accepted = await store.send("From up here, the old way")
        XCTAssertTrue(accepted)
        XCTAssertTrue(store.bottomPinned, "off: a send re-pins, as before")
        XCTAssertGreaterThan(store.scrollToBottomSignal, before)
    }

    func testASessionTellsWhenHeReadsEarlierAndTheJumpTakesHimDown() async throws {
        SendKeepsPlace.forced = true
        let store = try await openSession()
        defer { store.close() }
        XCTAssertFalse(store.readsEarlier, "a conversation at its end offered the jump")
        store.bottomPinned = false
        XCTAssertFalse(store.readsEarlier, "an unknown gap counted as reading earlier")
        store.endGap = readingEarlier
        XCTAssertTrue(store.readsEarlier, "the pin let go far from the end and the jump was not offered")
        store.endGap = 60
        XCTAssertFalse(store.readsEarlier, "a few lines from the end is the end")
        store.endGap = readingEarlier
        XCTAssertTrue(store.readsEarlier)
        let accepted = await store.send("About the point I am reading")
        XCTAssertTrue(accepted)
        XCTAssertTrue(store.readsEarlier, "a send that stayed took the jump away")
        let before = store.scrollToBottomSignal
        store.jumpToNewest()
        XCTAssertTrue(store.bottomPinned, "the jump did not pin the conversation to its end")
        XCTAssertEqual(store.scrollToBottomSignal, before + 1, "the jump did not ask the timeline to scroll")
        XCTAssertFalse(store.readsEarlier, "the jump was still offered at the end")
        XCTAssertFalse(store.hasFailedSend)
    }

    /// A session chat whose transport answers every send with `error`, opened on the mock.
    private func sessionFailingWith(_ error: Error, id: String) async -> SessionConversationStore {
        let transport = MockSessionSendTransport()
        transport.permanentError = error
        let store = SessionConversationStore(session: ScriptedSSE.session(id: id), transport: transport)
        await store.open()
        return store
    }

    func testASessionSendShownAsNotSentIsToldByTheJump() async {
        // A refusal no retry rides out: the bubble settles on the red "Not sent".
        let store = await sessionFailingWith(
            APIError.server(status: 400, code: "bad_request", message: "Refused", serverHash: nil, serverContent: nil),
            id: "keeps-place-not-sent")
        defer { store.close() }
        XCTAssertFalse(store.hasFailedSend)
        _ = await store.send("Words that did not go")
        let bubble = store.messages.last(where: { $0.failed == true })
        XCTAssertNil(bubble?.retryNotice, "the refused send waits for no retry")
        XCTAssertTrue(store.hasFailedSend, "a bubble drawn as Not sent was not told")
    }

    func testASessionSendWaitingForItsRetryIsNotToldByTheJump() async {
        // The host's bridge is away: the bubble waits for its automatic retry, which sends it.
        let store = await sessionFailingWith(
            APIError.server(status: 503, code: "bridge_offline", message: "No live bridge", serverHash: nil, serverContent: nil),
            id: "keeps-place-waiting")
        defer { store.close() }
        _ = await store.send("Words that will go by themselves")
        let bubble = store.messages.last(where: { $0.failed == true })
        XCTAssertNotNil(bubble?.retryNotice, "the bubble reads as waiting for its retry")
        XCTAssertFalse(store.hasFailedSend, "a bubble that sends itself was counted as not sent")
    }

    func testASessionPinningAgainTakesTheJumpAway() async throws {
        SendKeepsPlace.forced = true
        let store = try await openSession()
        defer { store.close() }
        store.bottomPinned = false
        store.endGap = readingEarlier
        XCTAssertTrue(store.readsEarlier)
        // The reader's own scroll back down: the timeline pins again, whatever the gap says last.
        store.bottomPinned = true
        XCTAssertFalse(store.readsEarlier, "a pinned conversation kept offering the jump")
    }

    // MARK: - The chat

    /// A chat with one finished turn, read earlier in: a store of its own per case, since a
    /// second send of one store can join the running turn or wait behind it (every path asks
    /// the same rule; which one it takes is not this test's subject).
    private func chatReadEarlier() async throws -> ChatStore {
        let chat = ChatStore()
        SendKeepsPlace.forced = false
        let first = await chat.send("The first words of a new chat")
        XCTAssertTrue(first, "the send was refused: \(chat.errorMessage ?? "no error")")
        settleTurns()
        let id = try XCTUnwrap(chat.activeID)
        await chat.loadMessages(id)
        chat.bottomPinned = false
        chat.endGap = readingEarlier
        return chat
    }

    func testAChatSendWhileReadingEarlierStaysWhereHeReads() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        SendKeepsPlace.forced = true
        let before = chat.scrollToBottomSignal
        let words = "About the point I am reading"
        _ = await chat.sendReportingOutcome(words)
        XCTAssertTrue(chat.messages.contains { $0.text == words }, "his words are not in the chat: \(chat.errorMessage ?? "no error")")
        XCTAssertFalse(chat.bottomPinned, "the send pinned a chat he reads earlier in to its end")
        XCTAssertEqual(chat.scrollToBottomSignal, before, "the send scrolled to the newest message")
        settleTurns()
    }

    func testOffAChatSendGoesToTheNewestMessageAsBefore() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        let before = chat.scrollToBottomSignal
        _ = await chat.sendReportingOutcome("From up here, the old way")
        XCTAssertTrue(chat.bottomPinned, "off: a send re-pins, as before")
        XCTAssertGreaterThan(chat.scrollToBottomSignal, before)
        settleTurns()
    }

    func testAChatTellsWhenHeReadsEarlierAndTheJumpTakesHimDown() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        SendKeepsPlace.forced = true
        XCTAssertTrue(chat.readsEarlier, "the pin let go far from the end and the jump was not offered")
        chat.endGap = 60
        XCTAssertFalse(chat.readsEarlier, "a few lines from the end is the end")
        chat.endGap = readingEarlier
        XCTAssertTrue(chat.readsEarlier)
        let before = chat.scrollToBottomSignal
        chat.jumpToNewest()
        XCTAssertTrue(chat.bottomPinned, "the jump did not pin the chat to its end")
        XCTAssertEqual(chat.scrollToBottomSignal, before + 1, "the jump did not ask the timeline to scroll")
        XCTAssertFalse(chat.readsEarlier, "the jump was still offered at the end")
        XCTAssertFalse(chat.hasFailedSend)
    }

    func testAChatThatStayedAfterASendStillOffersTheJump() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        SendKeepsPlace.forced = true
        _ = await chat.sendReportingOutcome("About the point I am reading")
        XCTAssertTrue(chat.readsEarlier, "a send that stayed took the jump away")
        settleTurns()
    }

    func testAChatFailedSendIsToldByTheJump() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        XCTAssertFalse(chat.hasFailedSend)
        var failed = ChatMessage(id: "m-failed", role: "user", text: "Words that did not go", createdAt: "2026-12-16T00:00:00Z", kind: nil)
        failed.failed = true
        chat.messages.append(failed)
        XCTAssertTrue(chat.hasFailedSend, "a failed bubble at the end of the chat was not told")
        chat.messages.removeLast()
        XCTAssertFalse(chat.hasFailedSend)
    }

    func testAChatSendWaitingForItsRetryIsNotToldByTheJump() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        var waiting = ChatMessage(id: "m-waiting", role: "user", text: "Words that will go by themselves", createdAt: "2026-12-16T00:00:00Z", kind: nil)
        waiting.failed = true
        waiting.retryNotice = SendRetryPolicy.waitingNotice(host: "Walnut")
        chat.messages.append(waiting)
        XCTAssertFalse(chat.hasFailedSend, "a bubble that sends itself was counted as not sent")
        chat.messages[chat.messages.count - 1].retryNotice = nil
        XCTAssertTrue(chat.hasFailedSend, "the retry gave up: the bubble reads Not sent and was not told")
        chat.messages.removeLast()
    }

    func testAnotherChatFollowsItsEnd() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        SendKeepsPlace.forced = true
        chat.startNewConversation()
        XCTAssertTrue(chat.bottomPinned, "a new chat kept the place he read the last one at: its first reply would stream out of sight")
        XCTAssertEqual(chat.endGap, SendKeepsPlace.unknownGap, "the new chat kept the last one's gap")
        XCTAssertFalse(chat.readsEarlier, "a new chat offered the jump from where he read the last one")
    }
}
