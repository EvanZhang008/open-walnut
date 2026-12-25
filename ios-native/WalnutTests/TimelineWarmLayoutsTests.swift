import XCTest
import SwiftUI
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
        let engine = try XCTUnwrap(warm.take(scope: id)).engine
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
        let engine = try XCTUnwrap(warm.take(scope: id)).engine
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
        let engine = try XCTUnwrap(warm.take(scope: id), "a copy from disk was held and not laid out").engine
        let built = await engine.rowBuilds
        XCTAssertEqual(built, 20)
        SessionPageCopy.remove(server: server, sessionId: id)
    }

    func testAnotherWidthIsLaidOutAgain() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        let engine = try XCTUnwrap(warm.take(scope: id)).engine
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
        let engine = try XCTUnwrap(warm.take(scope: id)).engine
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

    // MARK: - The first frame

    /// The page's own body and store, laid out once and never waited on: the rows are there.
    /// 2026-12-24, build 347 on the phone: rows in memory and laid out came 226 ms after the
    /// page appeared, waiting twice for a main thread that was building the rest of the page.
    func testAPageLaidOutAheadHasItsRowsInItsFirstLayoutPass() async throws {
        let id = "warm-\(UUID().uuidString)", server = AppConfig.serverURL?.absoluteString ?? ""
        try XCTSkipIf(server.isEmpty, "a held copy belongs to a server")
        var copy = pageCopy(150)
        copy.olderExists = true
        copy.messages = SessionConversationStore.assignStableIDs(copy.messages)
        SessionPageCopy.hold(copy, server: server, sessionId: id)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()

        let store = SessionConversationStore(session: ScriptedSSE.session(id: id), transport: MockSessionSendTransport(),
                                             clock: ManualStreamClock(), resumeIDs: SessionStreamResumeIDs(defaults: nil))
        let host = UIHostingController(rootView: SessionTimelineBody(
            store: store, previewSessionID: id, queue: SessionQueueModel(sessionId: id)))
        // The width the layout was made for, whatever simulator this runs on.
        host.safeAreaRegions = []
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        MainWork.resetForTesting()
        window.layoutIfNeeded()
        XCTAssertFalse(MainWork.recent().contains { $0.label == "timeline.apply" }, "the first rows came in slices")
        let list = try XCTUnwrap(Self.timeline(in: host), "no timeline in the page")
        XCTAssertGreaterThanOrEqual(list.rows.count, copy.messages.count,
                                    "the page's first layout pass drew no rows (list \(list.view.bounds.width) pt, found \(SessionOpenClock.shared.layoutForTesting(id) ?? "-"))")
        list.collectionView.layoutIfNeeded()
        let end = IndexPath(item: list.rows.count - 1, section: 0)
        XCTAssertNotNil(list.collectionView.cellForItem(at: end), "the first frame shows another part of the conversation than its end")
    }

    private static func timeline(in controller: UIViewController) -> TimelineCollectionController? {
        if let found = controller as? TimelineCollectionController { return found }
        return controller.children.lazy.compactMap { timeline(in: $0) }.first
    }

    /// Rows made from another input are not this page's: it builds its own.
    func testRowsMadeFromAnotherInputAreNotDrawn() async throws {
        let id = "warm-\(UUID().uuidString)", copy = pageCopy()
        warm.warm(copy, sessionId: id, newest: true)
        await warm.finished()
        let ready = try XCTUnwrap(warm.take(scope: id)?.ready)
        XCTAssertNotNil(ready.snapshot(for: ready.input))
        var other = ready.input
        other.width += 1
        XCTAssertNil(ready.snapshot(for: other))
        other = ready.input
        other.messages[3].text += " and more"
        XCTAssertNil(ready.snapshot(for: other))
    }

    /// Titles that moved since are not drawn from the old rows, and a card is drawn at the
    /// height measured since.
    func testReadyRowsAreTheOnesTheirPageWouldBuildNow() async throws {
        let id = "warm-\(UUID().uuidString)"
        warm.warm(pageCopy(), sessionId: id, newest: true)
        await warm.finished()
        TaskMentionResolver.shared.resetForTesting()
        let moved = try XCTUnwrap(warm.take(scope: id))
        XCTAssertNil(moved.ready)
        XCTAssertEqual(moved.found, "titles")

        let cache = RichHTMLHeightCache.shared
        let card = "<div style=\"padding:8px\"><b>Card \(UUID().uuidString)</b></div>"
        warm.warm(pageCopy(2, last: card), sessionId: id, newest: true)
        await warm.finished()
        let ready = try XCTUnwrap(warm.take(scope: id)?.ready)
        let row = try XCTUnwrap(ready.made.rows.first { if case .richHTML = $0.content { return true }; return false })
        guard case .richHTML(_, let key, _) = row.content else { return XCTFail("no card") }
        cache.recordMeasurement(key: key, width: TimelineMetrics.richContentWidth(ready.input.width), rowID: row.id, height: row.height + 300)
        let drawn = try XCTUnwrap(ready.snapshot(for: ready.input))
        XCTAssertNotEqual(drawn.rows.first { $0.id == row.id }?.height, row.height)
    }

    // MARK: - A page with nothing laid out ahead

    private final class Handed: @unchecked Sendable { var snapshots: [TimelineSnapshot] = [] }

    private func handed(_ copy: SessionPageCopy, height: CGFloat, after: SessionPageCopy? = nil) async -> (snapshots: [TimelineSnapshot], builds: Int) {
        let engine = TimelineLayoutActor(), handed = Handed()
        if let after { await engine.submit(input(after, scope: "end"), emptyHeight: height) { _ in } }
        await engine.submit(input(copy, scope: "end"), emptyHeight: height) { handed.snapshots.append($0) }
        return (handed.snapshots, await engine.rowBuilds)
    }

    /// A session other tasks write to: deliveries, the calls they led to, and answers, so the
    /// page folds by turn (`TimelineTurnFold`).
    private func receivedCopy(_ turns: Int) -> SessionPageCopy {
        let rows = (0..<turns).flatMap { t -> [ChatMessage] in
            var sent = ChatMessage(id: "s\(t)", role: "user", text: "Delivery \(t) from another task.", createdAt: "2026-12-23T00:00:00.000Z", kind: nil)
            sent.sentBy = t == 0 ? "person" : "agent"
            let calls = (0..<(t % 4)).map { ChatMessage(id: "t\(t)-\($0)", role: "assistant", text: "Read", createdAt: "2026-12-23T00:00:01.000Z", kind: .tool) }
            // Every third delivery was handled with no answer: its fold spans turns.
            let answer = t % 3 == 1 ? [] : [ChatMessage(id: "a\(t)", role: "assistant", text: "Answer \(t) with words that run long enough to wrap on a phone, more than once when the page is this narrow.", createdAt: "2026-12-23T00:00:02.000Z", kind: nil)]
            return [sent] + calls + answer
        }
        return SessionPageCopy(messages: rows, olderExists: false)
    }

    /// The end of a long page is handed over first, then the whole page, no message built twice.
    func testALongPageHandsOverItsEndFirst() async throws {
        let (snapshots, builds) = await handed(pageCopy(200), height: 800)
        XCTAssertEqual(snapshots.count, 2)
        let end = try XCTUnwrap(snapshots.first), whole = try XCTUnwrap(snapshots.last)
        XCTAssertLessThan(end.rows.count * 4, whole.rows.count, "the first rows waited for most of the page")
        XCTAssertEqual(whole.rows.suffix(end.rows.count).map(\.id), end.rows.map(\.id))
        XCTAssertEqual(whole.rows.suffix(end.rows.count).map(\.height), end.rows.map(\.height))
        XCTAssertEqual(builds, 200)
        let plain = await TimelineLayoutActor().buildSnapshot(input(pageCopy(200), scope: "end"))
        XCTAssertEqual(whole.rows.map(\.id), plain.rows.map(\.id))
    }

    /// The page's messages are read after its list is up: an empty build first, then them.
    /// A layout that counted the empty one as the first build measured the whole page again.
    func testThePageReadAfterItsListIsUpHandsOverItsEndFirstToo() async {
        let empty = SessionPageCopy(messages: [], olderExists: false)
        let (snapshots, _) = await handed(pageCopy(200), height: 800, after: empty)
        XCTAssertEqual(snapshots.count, 2)
    }

    /// Folds span turns: the end's rows are the whole page's, wherever it is cut.
    func testTheEndOfAPageFoldedByTurnIsTheWholePagesEnd() async throws {
        let copy = receivedCopy(120)
        XCTAssertTrue(TimelineTurnShape.knowsSenders(copy.messages), "the sample is not folded by turn")
        let (snapshots, _) = await handed(copy, height: 600)
        XCTAssertEqual(snapshots.count, 2)
        let end = try XCTUnwrap(snapshots.first), whole = try XCTUnwrap(snapshots.last)
        XCTAssertLessThan(end.rows.count, whole.rows.count)
        XCTAssertEqual(whole.rows.suffix(end.rows.count).map(\.id), end.rows.map(\.id))
        XCTAssertEqual(whole.rows.suffix(end.rows.count).map(\.contentKey), end.rows.map(\.contentKey))
        let plain = await TimelineLayoutActor().buildSnapshot(input(copy, scope: "end"))
        XCTAssertEqual(whole.rows.map(\.id), plain.rows.map(\.id))
    }

    /// An end that would leave the screen part empty is not shown, nor one of a page that has
    /// rows already (it would take rows away).
    func testAnEndThatFillsNoScreenIsNotShown() async {
        let tall = await handed(pageCopy(200), height: 100_000)
        XCTAssertEqual(tall.snapshots.count, 1)
        let shown = await handed(pageCopy(200), height: 0)
        XCTAssertEqual(shown.snapshots.count, 1)
        let short = await handed(pageCopy(20), height: 10)
        XCTAssertEqual(short.snapshots.count, 1)
    }

    /// The rest of the page lands above the end in one step: never in slices, which start at the
    /// top and would leave the screen empty until the last one.
    func testTheRestLandsAboveTheEndInOneStep() async throws {
        let (snapshots, _) = await handed(pageCopy(400), height: 800)
        let controller = TimelineCollectionController()
        controller.openClockSession = "end"
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        controller.view.layoutIfNeeded()
        controller.apply(try XCTUnwrap(snapshots.first))
        let last = try XCTUnwrap(controller.rows.last?.id)
        MainWork.resetForTesting()
        controller.apply(try XCTUnwrap(snapshots.last))
        XCTAssertFalse(MainWork.recent().contains { $0.label == "timeline.apply" }, "the page came in slices")
        XCTAssertEqual(controller.rows.count, snapshots.last?.rows.count, "the page came in slices")
        controller.collectionView.layoutIfNeeded()
        let bottom = IndexPath(item: controller.rows.count - 1, section: 0)
        XCTAssertEqual(controller.rows.last?.id, last)
        XCTAssertNotNil(controller.collectionView.cellForItem(at: bottom), "the list left its end")
    }

    /// A finger resting at the end as the older rows land above is still at the end.
    func testTheRestLandingUnderARestingFingerKeepsThePagePinned() async throws {
        let (snapshots, _) = await handed(pageCopy(400), height: 800)
        let controller = TimelineCollectionController()
        var pinned = true
        controller.isPinned = { pinned }
        controller.setPinned = { pinned = $0 }
        controller.openClockSession = "end"
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        controller.view.layoutIfNeeded()
        controller.apply(try XCTUnwrap(snapshots.first))
        controller.scrollActiveForTesting = true
        controller.apply(try XCTUnwrap(snapshots.last))
        XCTAssertTrue(pinned, "the page let go of its end")
    }
}
