import XCTest
@testable import Walnut

/// A session this phone never opened asks the server as its page is built, and once
/// (`SessionFirstRead`). 2026-12-23, build 333 on the phone: the read began 207 ms after the
/// tap, once the page was up, and the rows came at 383 ms. The guard counts reads and their
/// order, never a clock. Every row here is made up.
@MainActor
final class SessionFirstReadTests: XCTestCase {
    private let server = AppConfig.serverURL?.absoluteString ?? ""

    override func setUp() {
        super.setUp()
        SessionPageCopy.forced = true
        SessionFirstRead.forgetAll()
    }

    override func tearDown() {
        SessionPageCopy.forced = nil
        SessionPageCopy.forgetAll()
        SessionFirstRead.forgetAll()
        super.tearDown()
    }

    private func transport(_ id: String) -> MockSessionSendTransport {
        let t = MockSessionSendTransport()
        t.transcript = SessionTranscript(sessionId: id, exportedAt: "x", truncated: false, messages: (0..<6).map {
            .init(role: $0 % 2 == 0 ? "user" : "assistant", text: "Row \($0).", timestamp: "2026-12-23T00:00:0\($0).000Z", kind: nil)
        })
        return t
    }

    private func store(_ id: String, _ t: MockSessionSendTransport) -> SessionConversationStore {
        SessionConversationStore(session: ScriptedSSE.session(id: id), transport: t,
                                 clock: ManualStreamClock(), resumeIDs: SessionStreamResumeIDs(defaults: nil))
    }

    private func quickReads(_ t: MockSessionSendTransport) -> Int { t.transcriptReads.filter { !$0.fresh }.count }

    private func waitForQuickRead(_ t: MockSessionSendTransport, line: UInt = #line) async {
        for _ in 0..<500 where quickReads(t) == 0 { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(quickReads(t), 1, "the page built did not ask the server", line: line)
    }

    func testAPageAsksTheServerAsItIsBuiltAndItsOpenUsesThatAnswer() async throws {
        let id = "first-\(UUID().uuidString)", t = transport(id)
        SessionFirstRead.begin(id, api: t)
        await waitForQuickRead(t)
        let page = store(id, t)
        _ = await page.open()
        XCTAssertEqual(page.messages.count, 6)
        XCTAssertEqual(quickReads(t), 1, "the open asked again for what was on its way")
        // SwiftUI builds the page again while it is open, and it asks nothing.
        SessionFirstRead.begin(id, api: t)
        XCTAssertNil(SessionFirstRead.take(id), "an open page's rebuilt view began a read")
        page.close()
    }

    func testAPageBuiltAgainBeforeItOpensAsksOnce() async throws {
        let id = "first-\(UUID().uuidString)", t = transport(id)
        let now = SessionOpenClock.now()
        for second in [0.0, 1, 3] { SessionFirstRead.begin(id, api: t, now: now + second) }
        let early = try await SessionFirstRead.take(id, now: now + 3)?.value
        XCTAssertEqual(early?.messages.count, 6)
        XCTAssertEqual(quickReads(t), 1)
    }

    func testAnOldAnswerIsNotTheOpensAndItsSessionIsLeftAloneAWhile() async {
        let id = "first-\(UUID().uuidString)", t = transport(id)
        let now = SessionOpenClock.now()
        SessionFirstRead.begin(id, api: t, now: now)
        SessionFirstRead.begin(id, api: t, now: now + 20)
        await waitForQuickRead(t)
        XCTAssertNil(SessionFirstRead.take(id, now: now + 20), "an old answer was taken as this open's")
    }

    /// What makes it early: the page's own init begins it.
    func testBuildingThePageBeginsTheRead() {
        let id = "first-\(UUID().uuidString)"
        _ = SessionConversationView(session: ScriptedSSE.session(id: id))
        let early = SessionFirstRead.take(id)
        XCTAssertNotNil(early, "the page was built and asked nothing")
        early?.cancel()
    }

    func testAPageWithRowsOnThisPhoneAsksNothingEarly() async throws {
        let rows = [ChatMessage(id: "a", role: "user", text: "Hi.", createdAt: "2026-12-23T00:00:00.000Z", kind: nil)]
        let copy = SessionPageCopy(messages: rows, olderExists: false)
        let held = "first-\(UUID().uuidString)", t = transport(held)
        SessionPageCopy.hold(copy, server: server, sessionId: held)
        SessionFirstRead.begin(held, api: t)
        XCTAssertNil(SessionFirstRead.take(held))

        let onDisk = "first-\(UUID().uuidString)"
        SessionPageCopy.save(copy, server: server, sessionId: onDisk)
        for _ in 0..<500 where !(await SessionPageCopy.isOnDisk(server: server, sessionId: onDisk)) {
            try await Task.sleep(for: .milliseconds(10))
        }
        SessionFirstRead.begin(onDisk, api: t)
        let early = try await XCTUnwrap(SessionFirstRead.take(onDisk)).value
        XCTAssertNil(early)
        XCTAssertTrue(t.transcriptReads.isEmpty)
        SessionPageCopy.remove(server: server, sessionId: onDisk)
    }

    /// Asked again first, a dead network would keep the page waiting twice as long.
    func testAReadThatFailedIsTheOpensOwnFailure() async {
        let id = "first-\(UUID().uuidString)"
        let t = transport(id)
        t.transcriptError = URLError(.timedOut)
        SessionFirstRead.begin(id, api: t)
        let page = store(id, t)
        _ = await page.open()
        XCTAssertEqual(quickReads(t), 1, "the open asked again for what had just failed")
        // The fresh read that follows still brings the page.
        XCTAssertEqual(page.messages.count, 6)
        page.close()
    }
}
