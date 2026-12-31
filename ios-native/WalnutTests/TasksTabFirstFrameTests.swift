import SwiftUI
import XCTest
@testable import Walnut

/// The first visit to the Tasks tab in a run builds the kept session's page in its first frame,
/// never the "No session open" page first and the session's in its place a frame later.
///
/// 2026-12-31, build 419 on the phone: a tap on the Tasks tab, its first visit of the run, took
/// 342 ms to the session's rows, against a budget of 300 ms (builds 347 and 381: 382 and 327).
/// The guard asks which page the first layout built, never a clock: the restore is a task, and
/// no task runs inside one synchronous layout.
@MainActor
final class TasksTabFirstFrameTests: XCTestCase {
    private typealias H = VerticalPageHarness
    private var keptSession: String?

    override func setUp() async throws {
        keptSession = ViewMemory.readId("tasks", "session")
        SessionPageCopy.forced = true
        SessionFirstRead.forgetAll()
    }

    override func tearDown() async throws {
        ViewMemory.writeId(keptSession, "tasks", "session")
        SessionPageCopy.forced = nil
        SessionFirstRead.forgetAll()
    }

    /// The tab laid out once, never waited on; whether that built the page of session `id`
    /// (a session page begins its first read as it is built: `SessionFirstReadTests`).
    private func firstLayoutBuilds(_ id: String, _ stores: H.Stores) -> Bool {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: H.height))
        window.rootViewController = UIHostingController(rootView: H.provided(TasksTabView(), stores))
        window.isHidden = false
        window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        let read = SessionFirstRead.take(id)
        read?.cancel()
        return read != nil
    }

    private func stores(keeping id: String) -> H.Stores {
        let stores = H.Stores()
        stores.tasks.sessions = [ScriptedSSE.session(id: id)]
        ViewMemory.writeId(id, "tasks", "session")
        return stores
    }

    func testTheFirstFrameIsTheKeptSessionsPage() async {
        let id = "first-frame-\(UUID().uuidString)"
        let stores = stores(keeping: id)
        await stores.tasks.recents.hydrate()
        XCTAssertTrue(firstLayoutBuilds(id, stores), "the tab's first frame was not the kept session's page")
    }

    /// The restore then takes that page over: the same timeline, never a second page and stream.
    func testTheRestoreKeepsThePageTheFirstFrameBuilt() async throws {
        let id = "first-frame-\(UUID().uuidString)"
        let stores = stores(keeping: id)
        await stores.tasks.recents.hydrate()
        let rows = (0..<6).map {
            ChatMessage(id: "m\($0)", role: $0 % 2 == 0 ? "user" : "assistant", text: "Row \($0).", createdAt: "2026-12-23T00:00:0\($0).000Z", kind: nil)
        }
        SessionPageCopy.hold(SessionPageCopy(messages: rows, olderExists: false),
                             server: AppConfig.serverURL?.absoluteString ?? "", sessionId: id)
        defer { SessionPageCopy.forgetAll() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: H.height)
        let host = UIHostingController(rootView: H.provided(TasksTabView(), stores))
        window.rootViewController = host
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        let hosted = H.Hosted(window: window, host: host)
        defer { hosted.close() }
        let timeline = try XCTUnwrap(H.pageScrollers(hosted).first { $0 is UICollectionView }, "the first frame holds no timeline")
        H.settle(host, seconds: 1)
        XCTAssertTrue(H.pageScrollers(hosted).contains { $0 === timeline }, "the restore built the page a second time")
    }

    /// The control, and a launch straight into this tab: the history is not read yet, so nothing
    /// says what to put back.
    func testBeforeTheHistoryIsReadTheFirstFrameNamesNoSession() {
        let id = "first-frame-\(UUID().uuidString)"
        XCTAssertFalse(firstLayoutBuilds(id, stores(keeping: id)))
    }

    /// New task on an email brings this tab forward for its draft: no session flashes under it.
    func testADraftOnItsWayGetsNoSessionUnderIt() async {
        let id = "first-frame-\(UUID().uuidString)"
        let stores = stores(keeping: id)
        await stores.tasks.recents.hydrate()
        let key = ContentActionLink.newSessionDraftKey, words = ComposerDrafts.shared.draft(key)
        ContentActionLink.shared.openDraft(text: "Plant the beans")
        defer {
            _ = ContentActionLink.shared.consumeDraft()
            _ = ContentActionLink.shared.takeDraftFocus()
            ComposerDrafts.shared.setDraft(words, key: key)
        }
        XCTAssertFalse(firstLayoutBuilds(id, stores))
    }
}
