import XCTest
import UIKit
@testable import Walnut

/// A session page kept in memory opens on a layout already made (`TimelineWarmLayouts`): its
/// first build parses and measures no message.
///
/// 2026-12-23, build 333 on the phone: the rows were in memory and still took 156 ms to draw,
/// all of the page parsed and measured again at every open. The guard counts messages built,
/// never a clock. Every row here is made up.
@MainActor
final class TimelineWarmLayoutsTests: XCTestCase {
    private let warm = TimelineWarmLayouts.shared
    private var size: UIContentSizeCategory { UIApplication.shared.preferredContentSizeCategory }

    override func setUp() {
        super.setUp()
        SessionPageCopy.forced = true
        warm.forgetAll()
        warm.measured(width: 390)
    }

    override func tearDown() {
        SessionPageCopy.forced = nil
        SessionPageCopy.forgetAll()
        super.tearDown()
    }

    private func pageCopy(_ count: Int = 20, about: Bool? = nil, last: String? = nil) -> SessionPageCopy {
        var rows = (0..<count).map { i in
            ChatMessage(id: "m\(i)", role: i % 2 == 0 ? "user" : "assistant",
                        text: "Row \(i) with **bold** words that run long enough to wrap on a phone and to need fewer lines on a wider page, so its height says which width it was measured at.\n\n| a | b |\n|---|---|\n| 1 | \(i) |",
                        createdAt: "2026-12-23T00:00:\(String(format: "%02d", i % 60)).000Z", kind: nil)
        }
        if let last { rows.append(ChatMessage(id: "last", role: "assistant", text: last, createdAt: "2026-12-23T00:01:00.000Z", kind: nil)) }
        return SessionPageCopy(messages: rows, olderExists: false, showsAbout: about)
    }

    private func input(_ copy: SessionPageCopy, scope: String, width: CGFloat = 390, about: Bool = false) -> TimelineInput {
        var input = TimelineInput(
            messages: copy.messages, streaming: false, liveText: "", liveTextTruncated: false,
            activity: nil, showLoadEarlier: false, width: width, expandedRowIDs: [], scope: scope,
            showMessageAbout: about, showHiddenLines: ServerClientSettings.shared.showHiddenLines,
            listHidden: ServerClientSettings.shared.listHidden)
        input.sizeCategory = size
        return input
    }

    /// The page as the app opens it: the host's coordinator, its controller laid out at 390 pt.
    func testAPageOpensOnTheLayoutMadeAheadAndBuildsNoMessageAgain() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()

        let controller = TimelineCollectionController()
        controller.openClockSession = id
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        controller.view.layoutIfNeeded()
        let coordinator = TimelineHost.Coordinator()
        coordinator.controller = controller
        coordinator.latestInput = input(copy, scope: id)
        coordinator.resubmit()
        let engine = try XCTUnwrap(coordinator.actor)
        let before = await engine.rowBuilds
        XCTAssertEqual(before, copy.messages.count, "the page did not take the layout made ahead")
        let snapshot = await engine.buildSnapshot(input(copy, scope: id))
        let after = await engine.rowBuilds
        XCTAssertEqual(after, before, "an open laid out a page again that was laid out ahead")
        let plain = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id))
        XCTAssertEqual(snapshot.rows.map(\.id), plain.rows.map(\.id))
        XCTAssertEqual(snapshot.rows.map(\.height), plain.rows.map(\.height))
        XCTAssertNil(warm.take(scope: id), "two pages could share one layout")
    }

    func testLeavingAPageLaysOutTheRowsItKept() async throws {
        let id = "warm-\(UUID().uuidString)"
        let server = try XCTUnwrap(AppConfig.serverURL?.absoluteString)
        SessionPageCopy.hold(pageCopy(), server: server, sessionId: id)
        let page = SessionConversationStore(session: ScriptedSSE.session(id: id), transport: MockSessionSendTransport(),
                                            clock: ManualStreamClock(), resumeIDs: SessionStreamResumeIDs(defaults: nil))
        page.close()
        await warm.finished()
        let engine = try XCTUnwrap(warm.take(scope: id))
        let built = await engine.rowBuilds
        XCTAssertEqual(built, 20)
    }

    /// Main's and a lead's replies carry their task pills: the copy says so, or every open of
    /// such a chat would throw the layout away.
    func testALeadsChatIsLaidOutWithItsTaskPills() async throws {
        let resolver = TaskMentionResolver.shared
        defer { resolver.resetForTesting() }
        let id = "warm-\(UUID().uuidString)"
        var copy = pageCopy(about: true, last: "Done.")
        copy.messages[copy.messages.count - 1].about = ["mt-a-1"]
        resolver.update(["mt-a-1": "A"], states: ["mt-a-1": "working"])
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        // The task's state moves while the page waits: only the reply with its pill is built again.
        resolver.update(["mt-a-1": "A"], states: ["mt-a-1": "needs"])
        await waitForBuilds(copy.messages.count + 1, scope: id)
        let engine = try XCTUnwrap(warm.take(scope: id))
        let before = await engine.rowBuilds
        let opened = await engine.buildSnapshot(input(copy, scope: id, about: true))
        let after = await engine.rowBuilds
        XCTAssertEqual(after, before, "the lead's chat was laid out again as it opened")
        let plain = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id, about: true))
        XCTAssertTrue(opened.rows.contains { $0.id.hasSuffix("#about") })
        XCTAssertEqual(opened.rows.map(\.revision), plain.rows.map(\.revision))
    }

    /// The first open of a run: the copy comes from disk as the app comes to the front.
    func testTheCopiesReadFromDiskAreLaidOutToo() async throws {
        let id = "warm-\(UUID().uuidString)", server = "https://warm-\(UUID().uuidString).test"
        SessionPageCopy.save(pageCopy(), server: server, sessionId: id)
        for _ in 0..<500 where await SessionPageCopy.load(server: server, sessionId: id) == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        SessionPageCopy.holdRecent(server: server)
        for _ in 0..<500 where SessionPageCopy.held(server: server, sessionId: id) == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        await warm.finished()
        let engine = try XCTUnwrap(warm.take(scope: id), "a copy from disk was held and not laid out")
        let built = await engine.rowBuilds
        XCTAssertEqual(built, 20)
        SessionPageCopy.remove(server: server, sessionId: id)
    }

    func testAnotherWidthIsLaidOutAgain() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        let engine = try XCTUnwrap(warm.take(scope: id))
        let wide = await engine.buildSnapshot(input(copy, scope: id, width: 700))
        let plain = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id, width: 700))
        let narrow = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id))
        XCTAssertEqual(wide.rows.map(\.height), plain.rows.map(\.height))
        XCTAssertNotEqual(plain.rows.map(\.height), narrow.rows.map(\.height), "the sample cannot tell the widths apart")
    }

    func testAnotherTextSizeIsLaidOutAgain() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        let engine = try XCTUnwrap(warm.take(scope: id))
        var large = input(copy, scope: id)
        large.sizeCategory = .accessibilityExtraExtraLarge
        let opened = await engine.buildSnapshot(large)
        let plain = await TimelineLayoutActor().buildSnapshot(large)
        let usual = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id))
        XCTAssertEqual(opened.rows.map(\.height), plain.rows.map(\.height))
        XCTAssertNotEqual(plain.rows.map(\.height), usual.rows.map(\.height))
    }

    /// The task list arrives after the launch's layouts were made: they are made again.
    func testATitleThatMovedLaysTheWaitingPagesOutAgain() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        TaskMentionResolver.shared.resetForTesting()
        NotificationCenter.default.post(name: TaskMentionResolver.didChange, object: nil)
        await waitForBuilds(40, scope: id)
    }

    /// Until the waiting page has built `count` messages in all.
    private func waitForBuilds(_ count: Int, scope: String, line: UInt = #line) async {
        var built = 0
        for _ in 0..<500 {
            built = await warm.engineForTesting(scope: scope)?.rowBuilds ?? -1
            if built == count { return }
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("the waiting page built \(built) messages, not \(count)", line: line)
    }

    /// A card's measured height is handed to one build only: a layout made ahead leaves it to
    /// the page on screen, and still has the right height once its own page opens.
    func testALayoutAheadTakesNoCardHeightFromThePageOnScreen() async throws {
        let cache = RichHTMLHeightCache.shared
        _ = cache.drainChanges()
        let card = "<div style=\"padding:8px\"><b>Card \(UUID().uuidString)</b></div>"
        let id = "warm-\(UUID().uuidString)", copy = pageCopy(2, last: card)
        let engine = TimelineLayoutActor()
        await engine.layOutAhead(input(copy, scope: id))
        let first = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id))
        let row = try XCTUnwrap(first.rows.first { if case .richHTML = $0.content { return true }; return false })
        guard case .richHTML(_, let key, _) = row.content else { return XCTFail("no card") }
        cache.recordMeasurement(key: key, width: TimelineMetrics.richContentWidth(390), rowID: row.id, height: 777)

        await TimelineLayoutActor().layOutAhead(input(pageCopy(2), scope: "other-\(id)"))
        guard case .identities = cache.drainChanges() else { return XCTFail("a layout ahead took the page's card height") }

        let opened = await engine.buildSnapshot(input(copy, scope: id))
        let plain = await TimelineLayoutActor().buildSnapshot(input(copy, scope: id))
        XCTAssertEqual(opened.rows.map(\.height), plain.rows.map(\.height), "the card opened at its guessed height")
        XCTAssertNotEqual(opened.rows.first { $0.id == row.id }?.height, row.height)
    }

    func testLayoutsAreBoundedAndGoWithTheirCopies() async {
        let ids = (0..<(SessionPageCopy.heldCount + 1)).map { "warm-\($0)-\(UUID().uuidString)" }
        for id in ids { warm.warm(pageCopy(2), sessionId: id, newest: true) }
        XCTAssertNil(warm.engineForTesting(scope: ids[0]))
        warm.warm(pageCopy(2), sessionId: ids[0], newest: false)
        XCTAssertNil(warm.engineForTesting(scope: ids[0]), "a page from disk pushed out one just left")
        SessionPageCopy.remove(server: "", sessionId: ids[1])
        XCTAssertNil(warm.engineForTesting(scope: ids[1]))
        SessionPageCopy.forgetAll()
        XCTAssertTrue(ids.allSatisfy { warm.engineForTesting(scope: $0) == nil })
    }
}
