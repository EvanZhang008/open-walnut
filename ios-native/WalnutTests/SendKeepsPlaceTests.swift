import XCTest
@testable import Walnut

/// His own send takes a conversation to its newest message only when he is there already
/// (`SendKeepsPlace`, the server experiment chat_send_keeps_place). 2026-12-15, the user: he read
/// a point earlier in a chat, wrote about it, and the send threw him to the newest message.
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

    func testAnotherChatFollowsItsEnd() async throws {
        let chat = try await chatReadEarlier()
        defer { chat.closeStream() }
        SendKeepsPlace.forced = true
        chat.startNewConversation()
        XCTAssertTrue(chat.bottomPinned, "a new chat kept the place he read the last one at: its first reply would stream out of sight")
        XCTAssertEqual(chat.endGap, SendKeepsPlace.unknownGap, "the new chat kept the last one's gap")
    }
}
