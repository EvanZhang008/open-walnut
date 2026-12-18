import XCTest
@testable import Walnut

/// A session page opens on the rows it held when last left (`SessionPageCopy`), before the
/// server answers, and the server's read then takes over without drawing the page again.
///
/// 2026-12-18, the owner's phone on build 292: a large session page waited 0.5 to 2 s for the
/// network before it drew a row. The copy's first review found the classes tested here: ids an
/// earlier run kept would make every row new to the first read (the page redrawn), the first
/// read pulled a reader who had scrolled up in the copy back to the end, and a copy outlived
/// the session it came from. Every row here is made up.
@MainActor
final class SessionPageCopyStoreTests: XCTestCase {
    typealias Message = SessionTranscript.Message

    override func setUp() {
        super.setUp()
        SessionPageCopy.forced = true
    }

    override func tearDown() {
        SessionPageCopy.forced = nil
        super.tearDown()
    }

    private static let base = Date(timeIntervalSince1970: 1_797_500_000)

    private func iso(_ second: Int) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Self.base.addingTimeInterval(Double(second)))
    }

    private func rows(_ range: Range<Int>) -> [Message] {
        range.map { Message(role: $0 % 2 == 0 ? "user" : "assistant", text: "Row \($0) of the session.", timestamp: iso($0 * 10), kind: nil) }
    }

    private var server: String { AppConfig.serverURL?.absoluteString ?? "" }

    private func store(_ id: String, _ transport: MockSessionSendTransport) -> SessionConversationStore {
        SessionConversationStore(session: ScriptedSSE.session(id: id), transport: transport,
                                 clock: ManualStreamClock(), resumeIDs: SessionStreamResumeIDs(defaults: nil))
    }

    private func transport(_ messages: [Message], id: String) -> MockSessionSendTransport {
        let t = MockSessionSendTransport()
        t.transcript = SessionTranscript(sessionId: id, exportedAt: "x", truncated: false, messages: messages)
        return t
    }

    /// The copy a run of the app left, its rows under ids of that run.
    private func keepCopy(_ messages: [Message], id: String) async throws {
        let rows = messages.enumerated().map { i, m in
            ChatMessage(id: "an-earlier-run#\(i)", role: m.role, text: m.text, createdAt: m.timestamp, kind: nil)
        }
        SessionPageCopy.save(SessionPageCopy(messages: rows, olderExists: true), server: server, sessionId: id)
        try await waitForCopy(id) { $0 != nil }
    }

    private func waitForCopy(_ id: String, _ done: (SessionPageCopy?) -> Bool,
                             file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline {
            if done(await SessionPageCopy.load(server: server, sessionId: id)) { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("the copy on disk never got there", file: file, line: line)
    }

    private func waitUntil(_ what: String, _ condition: () -> Bool,
                           file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("timed out waiting for \(what)", file: file, line: line)
    }

    func testAPageOpensOnItsCopyAndTheServersReadKeepsEveryRowItShowed() async throws {
        let id = "copy-\(UUID().uuidString)"
        let held = rows(0..<30)
        try await keepCopy(held, id: id)
        let t = transport(held + rows(30..<33), id: id)
        let gate = CheckedContinuationGate()
        t.transcriptGate = gate
        let page = store(id, t)
        let opening = Task { await page.open() }
        await waitUntil("the copy's rows") { !page.messages.isEmpty }
        XCTAssertEqual(page.messages.map(\.text), held.map(\.text), "the page did not open on its copy")
        XCTAssertFalse(page.messages.contains { $0.id.hasPrefix("an-earlier-run") },
                       "rows kept the ids of the run that saved them")
        let shown = page.messages.map(\.id)
        gate.open()
        _ = await opening.value
        XCTAssertEqual(page.messages.map(\.text), (held + rows(30..<33)).map(\.text))
        XCTAssertEqual(Array(page.messages.prefix(held.count)).map(\.id), shown,
                       "the server's read gave the rows the copy showed new ids: the page is drawn again")
        // With the copy on screen the quick slim read is skipped: the fresh one is next.
        XCTAssertFalse(t.transcriptReads.contains { !$0.fresh }, "a slim read ran under the copy: \(t.transcriptReads)")
    }

    func testAReaderWhoScrolledUpInTheCopyStaysWhereHeReads() async throws {
        let id = "copy-\(UUID().uuidString)"
        let held = rows(0..<30)
        try await keepCopy(held, id: id)
        let t = transport(held + rows(30..<31), id: id)
        let gate = CheckedContinuationGate()
        t.transcriptGate = gate
        let page = store(id, t)
        let opening = Task { await page.open() }
        await waitUntil("the copy's rows") { !page.messages.isEmpty }
        // He scrolls up in the copy before the server answers.
        page.bottomPinned = false
        let scrolls = page.scrollToBottomSignal
        gate.open()
        _ = await opening.value
        XCTAssertEqual(page.messages.count, 31)
        XCTAssertEqual(page.scrollToBottomSignal, scrolls, "the server's first read pulled him back to the end")
    }

    func testACopyOfATranscriptTheServerNoLongerHasGoesWithIt() async throws {
        let id = "copy-\(UUID().uuidString)"
        try await keepCopy(rows(0..<10), id: id)
        let t = transport([], id: id)
        t.pageError = APIError.server(status: 404, code: "not_found", message: "no transcript",
                                      serverHash: nil, serverContent: nil)
        let page = store(id, t)
        _ = await page.open()
        XCTAssertTrue(page.messages.isEmpty, "a gone session still shows the rows its copy held")
        XCTAssertTrue(page.transcriptMissing)
        try await waitForCopy(id) { $0 == nil }
    }

    func testLeavingAPageKeepsItsRowsAndNoneOfItsProvisionalOnes() async throws {
        let id = "copy-\(UUID().uuidString)"
        let page = store(id, transport(rows(0..<12), id: id))
        _ = await page.open()
        XCTAssertEqual(page.messages.count, 12)
        page.close()
        try await waitForCopy(id) { $0?.messages.map(\.text) == self.rows(0..<12).map(\.text) }
        let copy = await SessionPageCopy.load(server: server, sessionId: id)
        XCTAssertFalse(copy?.messages.contains { $0.id.hasPrefix("provisional-") } ?? true)
    }

    func testWithTheExperimentOffAPageWaitsForTheServerAsBefore() async throws {
        let id = "copy-\(UUID().uuidString)"
        try await keepCopy(rows(0..<10), id: id)
        SessionPageCopy.forced = false
        let t = transport(rows(0..<10), id: id)
        let gate = CheckedContinuationGate()
        t.transcriptGate = gate
        let page = store(id, t)
        let opening = Task { await page.open() }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(page.messages.isEmpty, "the copy showed with the experiment off")
        gate.open()
        _ = await opening.value
        XCTAssertEqual(page.messages.count, 10)
    }
}
