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

    func testTheRule() {
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: false, pinned: false), "off: every send goes to the newest message")
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: false, pinned: true))
        XCTAssertTrue(SendKeepsPlace.rule(keepsPlace: true, pinned: true), "on, at the newest message: the send shows what he sent")
        XCTAssertFalse(SendKeepsPlace.rule(keepsPlace: true, pinned: false), "on, reading earlier: the conversation stays where he reads")
    }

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
        let before = store.scrollToBottomSignal
        let accepted = await store.send("About the point I am reading")
        XCTAssertTrue(accepted)
        XCTAssertFalse(store.bottomPinned, "the send pinned a conversation he reads earlier in to its end")
        XCTAssertEqual(store.scrollToBottomSignal, before, "the send scrolled to the newest message")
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
        let before = store.scrollToBottomSignal
        let accepted = await store.send("From up here, the old way")
        XCTAssertTrue(accepted)
        XCTAssertTrue(store.bottomPinned, "off: a send re-pins, as before")
        XCTAssertGreaterThan(store.scrollToBottomSignal, before)
    }

    func testAChatSendWhileReadingEarlierStaysAndOffItGoesToTheEnd() async throws {
        let chat = ChatStore()
        SendKeepsPlace.forced = false
        let first = await chat.send("The first words of a new chat")
        XCTAssertTrue(first, "the send was refused: \(chat.errorMessage ?? "no error")")
        XCTAssertTrue(chat.bottomPinned)

        SendKeepsPlace.forced = true
        chat.bottomPinned = false
        let before = chat.scrollToBottomSignal
        let second = await chat.send("About the point I am reading")
        XCTAssertTrue(second, "the send was refused: \(chat.errorMessage ?? "no error")")
        XCTAssertFalse(chat.bottomPinned, "the send pinned a chat he reads earlier in to its end")
        XCTAssertEqual(chat.scrollToBottomSignal, before, "the send scrolled to the newest message")

        SendKeepsPlace.forced = false
        let third = await chat.send("From up here, the old way")
        XCTAssertTrue(third, "the send was refused: \(chat.errorMessage ?? "no error")")
        XCTAssertTrue(chat.bottomPinned, "off: a send re-pins, as before")
        XCTAssertGreaterThan(chat.scrollToBottomSignal, before)
    }
}
