import Foundation
import XCTest
@testable import Walnut

/// What the session page shows after a control it starts (Restart, Retry) succeeds.
///
/// The rule, for every control the page starts through `SessionPageOperations`:
///  - the success supersedes only OLD read work: a cached read still held from before
///    never writes its rows over the fresh read's, and starts no read of its own;
///  - the rows the page holds are exactly the fresh read's;
///  - the reply the stream drew of the turn the control cut stays, one provisional row
///    below them, until a read holds it or the session's file has settled without it
///    (`SessionConversationStore.carried`, `turnSettleSeconds`). The read right after
///    the control is of a file the cut turn has only just left, so it alone never takes
///    that reply away (a streamed reply stays until a read holds it, 2026-12-08);
///  - the first settled read takes it, and the page is the fresh read's rows again.
///
/// 2026-12-09, CI from 64abe73bc0 on: the restart test still expected the cut reply gone
/// with the first read after the restart, the rule from before reads were asked what
/// they hold. The demo's first session is in a turn, so every control there cuts one.
@MainActor
final class SessionControlFreshRowsTests: XCTestCase {
    /// The controls the page starts, by the `SessionLifecycleController` call each makes.
    enum Control: String, CaseIterable {
        case restart, retry

        @MainActor
        func run(_ lifecycle: SessionLifecycleController) async -> Bool {
            switch self {
            case .restart: await lifecycle.restart()
            case .retry: await lifecycle.retry()
            }
        }
    }

    private var savedURL: URL?
    private var savedToken: String?

    override func setUp() async throws {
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
        DemoServer.shared.reset()
        DemoServer.shared.latencyScale = 1
        DemoServer.shared.turnScale = 1
        AppConfig.processServerURLOverride = savedURL
        AppConfig.processTokenOverride = savedToken
    }

    func testRestartSuccessSupersedesOnlyTheCachedReadAndKeepsTheFreshRows() async throws {
        try await assertControlKeepsTheFreshRows(.restart)
    }

    func testRetrySuccessSupersedesOnlyTheCachedReadAndKeepsTheFreshRows() async throws {
        try await assertControlKeepsTheFreshRows(.retry)
    }

    /// The order the tests above only meet by chance (CI 2026-12-11, Retry): the server
    /// ends the cut turn while answering the control, but its turn-end frame reaches the
    /// page's old stream only after the page, reopening on the control's success, has
    /// replaced that stream. The new stream's attach says no turn runs and a primary
    /// attach replays no ended turn, so no turn-end ever arrives. The attach itself ends
    /// the turn then: the drawn reply stays one provisional row, as after a turn-end.
    /// One case per way a server attaches after the turn is over.
    func testATurnEndedWhileThePageReplacesItsStreamKeepsItsReply() throws {
        let cut = "Rebuilding the search index. 38 of 120 shards are done."
        let ended: [(what: String, snapshot: ScriptedSSE.Snapshot)] = [
            ("the real server's ended turn: every block completed",
             .init(blocks: [.init(content: cut)], isStreaming: false, completedLen: 1, processStatus: "idle")),
            ("the demo's ended turn: no blocks", .init(blocks: [], isStreaming: false, processStatus: "idle")),
            ("a session the control left stopped", .init(blocks: [], isStreaming: false, processStatus: "stopped")),
        ]
        let saved = SessionPageReadTransport.transcript(["Earlier answer"])
        for (index, shape) in ended.enumerated() {
            let store = SessionConversationStore(session: ScriptedSSE.session(id: "unheard-end-\(index)"),
                                                 transport: MockSessionSendTransport())
            store.reconcile(saved)
            // The page attaches mid-turn and draws the reply so far.
            try store.handle(snapshot(.init(blocks: [.init(content: cut)])))
            XCTAssertTrue(store.streaming, shape.what)
            XCTAssertEqual(store.liveText, cut, shape.what)
            // The replacing stream's attach, with no turn-end before it.
            try store.handle(snapshot(shape.snapshot))
            XCTAssertFalse(store.streaming, shape.what)
            XCTAssertEqual(store.liveText, "", "\(shape.what): the reply is drawn once, as a row")
            XCTAssertEqual(store.historyMessages.map(\.text), ["Earlier answer", cut], shape.what)
            XCTAssertEqual(store.historyMessages.last.map { $0.id.hasPrefix("provisional-") && $0.role == "assistant" },
                           true, "\(shape.what): the cut reply is not the one provisional row")
            // A read of a file the turn has only just left does not take it away.
            store.reconcile(saved, leaderBuilt: true, settled: false)
            XCTAssertEqual(store.historyMessages.map(\.text), ["Earlier answer", cut], "\(shape.what): after an unsettled read")
        }
    }

    private func snapshot(_ snap: ScriptedSSE.Snapshot) throws -> SSEEvent {
        let data = try JSONEncoder().encode(snap)
        return SSEEvent(id: nil, event: "snapshot", data: try XCTUnwrap(String(data: data, encoding: .utf8)))
    }

    /// Guard: a control the page starts that this class does not run fails here, so a new
    /// one is held to the same rule the day it is added.
    func testEveryControlThePageStartsIsHeldToTheRule() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // WalnutTests
            .deletingLastPathComponent()  // ios-native
            .appendingPathComponent("Walnut/Views/Sessions/SessionConversationView.swift")
        let code = try String(contentsOf: url, encoding: .utf8)
            .components(separatedBy: "\n")
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
        let starts = code.components(separatedBy: "pageOperations.start {").count - 1
        let pattern = try NSRegularExpression(pattern: #"pageOperations\.start \{ await lifecycle\.(\w+)\(\) \}"#)
        let named = pattern.matches(in: code, range: NSRange(code.startIndex..., in: code)).compactMap { match in
            Range(match.range(at: 1), in: code).map { String(code[$0]) }
        }
        XCTAssertGreaterThan(starts, 0, "the page no longer starts its controls through pageOperations")
        XCTAssertEqual(named.count, starts,
                       "a control the page starts is not one lifecycle call: give it a case in Control")
        XCTAssertEqual(Set(named), Set(Control.allCases.map(\.rawValue)),
                       "the page's controls and the ones held to the fresh-rows rule differ")
    }

    private func assertControlKeepsTheFreshRows(_ control: Control, line: UInt = #line) async throws {
        let sessions = try await WalnutAPI().sessions()
        let session = try XCTUnwrap(sessions.sessions.first)
        let clock = ManualStreamClock()
        let transport = SessionPageReadTransport(
            transcript: SessionPageReadTransport.transcript(["Old first row", "Old last row"]))
        let store = SessionConversationStore(
            session: session, transport: transport, clock: clock,
            resumeIDs: SessionStreamResumeIDs(defaults: nil)
        )
        let owner = SessionPageOperations(store: store)
        defer { owner.disappear() }
        owner.appear()
        await owner.refresh()
        await waitUntil("the initial stream", line: line) { subscribers(session.id) == 1 }
        // The control cuts a turn the page is drawing live.
        await waitUntil("the session's live turn on the page", line: line) {
            store.streaming && !store.liveText.isEmpty
        }
        let cut = store.liveText

        let cachedGate = CheckedContinuationGate()
        defer { cachedGate.open() }
        await transport.holdNextCached(cachedGate)
        let cachedReads = await transport.cachedReads
        let staleRefresh = Task { await owner.refresh() }
        await waitForRead("the old cached response to block", line: line) { await transport.cachedReads > cachedReads }
        let lifecycle = SessionLifecycleController(sessionId: session.id)
        let fresh = ["Fresh first row", "Fresh last row", "New row"]
        let operation = try XCTUnwrap(owner.start {
            let success = await control.run(lifecycle)
            await transport.setTranscript(SessionPageReadTransport.transcript(fresh))
            return success
        }, line: line)
        await operation.value
        XCTAssertNotNil(lifecycle.confirmation, "the \(control) POST was cancelled with a read", line: line)
        await waitUntil("the cut turn's end to reach the page", line: line) {
            !store.streaming && store.historyMessages.count == fresh.count + 1
        }
        assertRows(store, fresh: fresh, cut: cut, "after the \(control)", line: line)

        let readsBeforeRelease = await transport.pageReads.count
        cachedGate.open()
        await staleRefresh.value
        assertRows(store, fresh: fresh, cut: cut, "the cancelled cached response overwrote fresh rows", line: line)
        let readsAfterRelease = await transport.pageReads.count
        XCTAssertEqual(readsAfterRelease, readsBeforeRelease, "the stale refresh started another fresh read", line: line)
        await waitUntil("one final stream", line: line) { subscribers(session.id) == 1 }
        XCTAssertEqual(DemoURLProtocol.requestLog.filter {
            $0.method == "POST" && $0.path == "/api/v1/sessions/\(session.id)/\(control.rawValue)"
        }.count, 1, line: line)

        // The session's file settles without the cut reply: the first settled read takes it.
        let cutAt = clock.now()
        for _ in 0..<20 where store.historyMessages.map(\.text) != fresh {
            await clock.advance(by: 1)
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(store.historyMessages.map(\.text), fresh, "a settled read did not take the cut reply", line: line)
        XCTAssertFalse(store.historyMessages.contains { $0.id.hasPrefix("provisional-") }, line: line)
        XCTAssertGreaterThanOrEqual(clock.now() - cutAt, SessionConversationStore.turnSettleSeconds,
                             "the cut reply went before the session's file could settle", line: line)
    }

    /// Exactly the fresh read's rows, then the cut turn's streamed reply as one provisional row.
    private func assertRows(_ store: SessionConversationStore, fresh: [String], cut: String,
                            _ what: String, line: UInt) {
        let rows = store.historyMessages
        XCTAssertEqual(rows.filter { !$0.id.hasPrefix("provisional-") }.map(\.text), fresh, what, line: line)
        XCTAssertEqual(rows.map(\.text), fresh + [cut], what, line: line)
        XCTAssertEqual(rows.count, fresh.count + 1, what, line: line)
        XCTAssertEqual(rows.last.map { $0.id.hasPrefix("provisional-") && $0.role == "assistant" }, true,
                       "the cut turn's reply is not the one provisional row: \(what)", line: line)
    }

    private func subscribers(_ id: String) -> Int {
        DemoServer.shared.streams.subscriberCount(.session(id))
    }

    private func waitUntil(_ what: String, line: UInt = #line, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(5)
        while !condition() {
            guard Date() < deadline else { return XCTFail("timed out waiting for \(what)", line: line) }
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private func waitForRead(_ what: String, line: UInt = #line, _ condition: () async -> Bool) async {
        let deadline = Date().addingTimeInterval(5)
        while !(await condition()) {
            guard Date() < deadline else { return XCTFail("timed out waiting for \(what)", line: line) }
            try? await Task.sleep(for: .milliseconds(5))
        }
    }
}

/// Captures each response before its gate, so a held cached read really returns
/// the OLD rows after a newer open has received the fresh rows.
actor SessionPageReadTransport: SessionSendTransport {
    private var transcript: SessionTranscript
    private var nextCachedGate: CheckedContinuationGate?
    private var nextFreshGate: CheckedContinuationGate?
    private(set) var cachedReads = 0
    private(set) var pageReads: [MockSessionSendTransport.PageRead] = []

    init(transcript: SessionTranscript) { self.transcript = transcript }
    func setTranscript(_ transcript: SessionTranscript) { self.transcript = transcript }
    func holdNextCached(_ gate: CheckedContinuationGate) { nextCachedGate = gate }
    func holdNextFresh(_ gate: CheckedContinuationGate) { nextFreshGate = gate }

    /// Assistant rows a minute apart, in order.
    nonisolated static func transcript(_ texts: [String]) -> SessionTranscript {
        SessionTranscript(
            sessionId: "read-owner", exportedAt: "2026-10-20T12:00:00Z", truncated: false,
            messages: texts.enumerated().map { index, text in
                SessionTranscript.Message(role: "assistant", text: text,
                                          timestamp: String(format: "2026-10-20T12:%02d:00Z", index), kind: nil)
            }
        )
    }

    func sessionTranscript(id: String, fresh: Bool, rich: Bool) async throws -> SessionTranscript {
        let answer = transcript
        let gate = nextCachedGate
        nextCachedGate = nil
        cachedReads += 1
        if let gate { await gate.wait() }
        return answer
    }

    func sessionTranscriptPage(id: String, before: String?, since: String?, visible: Int) async throws -> SessionTranscript {
        pageReads.append(MockSessionSendTransport.PageRead(before: before, since: since, visible: visible))
        let answer = transcript
        let gate = nextFreshGate
        nextFreshGate = nil
        if let gate { await gate.wait() }
        return answer
    }

    func sendSessionMessage(id: String, text: String, images: [ImagePayload], messageId: String?) async throws -> SessionSendReceipt {
        SessionSendReceipt(messageId: messageId ?? "qm-read-owner", queued: false)
    }
}
