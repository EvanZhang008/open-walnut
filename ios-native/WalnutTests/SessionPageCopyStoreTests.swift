import XCTest
import UIKit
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
        SessionPageCopy.forgetAll()
        SessionFirstRead.forgetAll()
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

    // MARK: - Held in memory: rows from the first frame
    //
    // 2026-12-22, build 315 on the phone: first opens with a copy on disk drew their rows 156 and
    // 255 ms after the page appeared, waiting for the page's .task, the disk read and a second
    // pass. A copy held in memory is the page's rows when its store is built.

    private func hold(_ messages: [Message], id: String) {
        let rows = SessionConversationStore.assignStableIDs(messages.map {
            ChatMessage(id: "x", role: $0.role, text: $0.text, createdAt: $0.timestamp, kind: nil)
        })
        SessionPageCopy.hold(SessionPageCopy(messages: rows, olderExists: true), server: server, sessionId: id)
    }

    func testAPageWhoseCopyIsHeldHasItsRowsBeforeItOpens() async throws {
        let id = "copy-\(UUID().uuidString)"
        let held = rows(0..<30)
        hold(held, id: id)
        let t = transport(held + rows(30..<32), id: id)
        let gate = CheckedContinuationGate()
        t.transcriptGate = gate
        let page = store(id, t)
        // No open, no await: the first frame already has them.
        XCTAssertEqual(page.messages.map(\.text), held.map(\.text), "a held copy did not draw in the first frame")
        XCTAssertTrue(page.olderExists)
        let shown = page.messages.map(\.id)
        let opening = Task { await page.open() }
        gate.open()
        _ = await opening.value
        XCTAssertEqual(page.messages.map(\.text), (held + rows(30..<32)).map(\.text))
        XCTAssertEqual(Array(page.messages.prefix(held.count)).map(\.id), shown,
                       "the server's read gave the held rows new ids: the page is drawn again")
        XCTAssertFalse(t.transcriptReads.contains { !$0.fresh }, "a slim read ran under the held copy: \(t.transcriptReads)")
    }

    func testAPageLeftIsHeldSoItsNextOpenDrawsAtOnce() async throws {
        let id = "copy-\(UUID().uuidString)"
        let page = store(id, transport(rows(0..<12), id: id))
        _ = await page.open()
        page.close()
        let again = store(id, transport(rows(0..<12), id: id))
        XCTAssertEqual(again.messages.map(\.text), rows(0..<12).map(\.text), "the page just left was not held")
    }

    func testAPageLeftAgainUnchangedIsHeldAgain() async throws {
        let id = "copy-\(UUID().uuidString)"
        let page = store(id, transport(rows(0..<12), id: id))
        _ = await page.open()
        page.close()
        SessionPageCopy.forgetAll()
        _ = await page.open()
        page.close()
        XCTAssertNotNil(SessionPageCopy.held(server: server, sessionId: id), "an unchanged page left again was not held")
    }

    func testAPageOpenedAgainBeforeAnyReadAnsweredAsksTheQuickWayToo() async throws {
        let id = "copy-\(UUID().uuidString)"
        hold(rows(0..<10), id: id)
        let t = transport(rows(0..<10), id: id)
        let gate = CheckedContinuationGate()
        t.transcriptGate = gate
        let page = store(id, t)
        let first = Task { await page.open() }
        await waitUntil("the first open's read") { !t.transcriptReads.isEmpty }
        page.close()
        let second = Task { await page.open() }
        await waitUntil("the quick read") { t.transcriptReads.contains { !$0.fresh } }
        gate.open()
        _ = await first.value
        _ = await second.value
        XCTAssertEqual(page.messages.count, 10)
    }

    func testACopyReadFromDiskIsHeldForTheNextPage() async throws {
        let id = "copy-\(UUID().uuidString)"
        try await keepCopy(rows(0..<8), id: id)
        let first = store(id, transport(rows(0..<8), id: id))
        XCTAssertTrue(first.messages.isEmpty, "only a held copy draws before the open")
        _ = await first.open()
        let held = SessionPageCopy.held(server: server, sessionId: id)
        XCTAssertEqual(held?.messages.map(\.text), rows(0..<8).map(\.text))
        XCTAssertFalse(held?.messages.contains { $0.id.hasPrefix("an-earlier-run") } ?? true,
                       "a held copy kept the ids of the run that saved it")
    }

    func testTheNewestCopiesOnDiskAreHeldOnAReturnToTheForeground() async throws {
        let ids = (0..<2).map { _ in "copy-\(UUID().uuidString)" }
        for id in ids { try await keepCopy(rows(0..<5), id: id) }
        SessionPageCopy.forgetAll()
        SessionPageCopy.holdRecent(server: server)
        await waitUntil("the copies held") { ids.allSatisfy { SessionPageCopy.held(server: self.server, sessionId: $0) != nil } }
        for id in ids {
            let held = SessionPageCopy.held(server: server, sessionId: id)
            XCTAssertEqual(held?.messages.map(\.text), rows(0..<5).map(\.text))
            XCTAssertFalse(held?.messages.contains { $0.id.hasPrefix("an-earlier-run") } ?? true)
        }
    }

    func testCopiesFromDiskFillOnlyTheRoomLeftAndThePageJustLeftStays() async throws {
        // Written oldest first; the files' dates decide which are the newest.
        var onDisk: [String] = []
        for _ in 0..<4 {
            let id = "copy-\(UUID().uuidString)"
            try await keepCopy(rows(0..<3), id: id)
            onDisk.append(id)
        }
        SessionPageCopy.forgetAll()
        let left = (0..<(SessionPageCopy.heldCount - 2)).map { "copy-left-\($0)-\(UUID().uuidString)" }
        for id in left { hold(rows(0..<3), id: id) }
        SessionPageCopy.holdRecent(server: server)
        await waitUntil("the newest copy") { SessionPageCopy.held(server: self.server, sessionId: onDisk[3]) != nil }
        XCTAssertNotNil(SessionPageCopy.held(server: server, sessionId: onDisk[2]))
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: onDisk[1]), "an older file took the room")
        // The next page left pushes out a copy from disk, never one of this run's pages.
        hold(rows(0..<3), id: "copy-next-\(UUID().uuidString)")
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: onDisk[2]))
        for id in left { XCTAssertNotNil(SessionPageCopy.held(server: server, sessionId: id), "a page just left was pushed out") }
    }

    func testACopyWipedWhileTheDiskIsReadDoesNotComeBack() async throws {
        let id = "copy-\(UUID().uuidString)"
        try await keepCopy(rows(0..<5), id: id)
        SessionPageCopy.forgetAll()
        SessionPageCopy.holdRecent(server: server)
        // The pairing goes before the read comes back (it needs this actor to land).
        SessionPageCopy.forgetAll()
        await waitUntil("the read to end") { !SessionPageCopy.holdingRecent }
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: id), "a wiped copy came back to memory")
    }

    func testAMemoryWarningLetsTheHeldCopiesGo() {
        let id = "copy-\(UUID().uuidString)"
        hold(rows(0..<3), id: id)
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: id))
    }

    func testHeldCopiesAreBoundedAndGoWithTheirSessionOrThePairing() {
        let ids = (0..<(SessionPageCopy.heldCount + 2)).map { "copy-held-\($0)-\(UUID().uuidString)" }
        for id in ids { hold(rows(0..<3), id: id) }
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: ids[0]), "the oldest held copy stayed past the bound")
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: ids[1]))
        XCTAssertNotNil(SessionPageCopy.held(server: server, sessionId: ids.last!))
        SessionPageCopy.remove(server: server, sessionId: ids.last!)
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: ids.last!), "a removed copy stayed in memory")
        SessionPageCopy.forgetAll()
        XCTAssertNil(SessionPageCopy.held(server: server, sessionId: ids[ids.count - 2]), "a copy outlived the pairing")
    }

    func testWithTheExperimentOffAHeldCopyIsNotDrawn() {
        let id = "copy-\(UUID().uuidString)"
        hold(rows(0..<4), id: id)
        SessionPageCopy.forced = false
        XCTAssertTrue(store(id, transport([], id: id)).messages.isEmpty)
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
