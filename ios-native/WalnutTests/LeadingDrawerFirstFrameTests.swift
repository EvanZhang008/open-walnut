import SwiftUI
import XCTest
@testable import Walnut

/// A drawer that is kept while shut (the Tasks board) is never built in the first frame of the
/// page beside it: the page gets that frame, the drawer comes a moment later or when it opens.
///
/// 2026-12-28, build 381 on the phone: a tap on the Tasks tab, its first visit of the run, took
/// 303 ms to the session's rows, against a budget of 300 ms. The whole board was built off
/// screen beside the page. The guard counts the times the drawer was built, never a clock.
@MainActor
final class LeadingDrawerFirstFrameTests: XCTestCase {
    private final class Builds {
        var count = 0
        var pages = 0
        /// The identity of each board that appeared: one, however often the drawer opens.
        var boards: Set<UUID> = []
    }

    private struct Board: View {
        let builds: Builds
        @State private var id = UUID()
        init(_ builds: Builds) { self.builds = builds; builds.count += 1 }
        var body: some View { Text("Board").onAppear { builds.boards.insert(id) } }
    }

    private struct Page: View {
        let builds: Builds
        var body: some View {
            builds.pages += 1
            return Text("Page")
        }
    }

    /// The page and its drawer laid out once, never waited on.
    private func show(_ model: LeadingDrawerModel, _ builds: Builds) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(rootView: Page(builds: builds).leadingDrawer(
            model, canOpen: true, identifier: "test.drawer", keepsDrawerMounted: true
        ) { Board(builds) })
        window.isHidden = false
        window.layoutIfNeeded()
        return window
    }

    private func layOutAgain(_ window: UIWindow, until done: () -> Bool) async {
        let limit = ContinuousClock.now + .seconds(30)
        while !done(), ContinuousClock.now < limit {
            window.layoutIfNeeded()
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    func testThePagesFirstFrameBuildsNoShutDrawer() async {
        let model = LeadingDrawerModel(), builds = Builds()
        let window = show(model, builds)
        defer { window.isHidden = true }
        XCTAssertGreaterThan(builds.pages, 0, "the page itself was not built, so this proves nothing")
        XCTAssertEqual(builds.count, 0, "the shut drawer was built in the page's first frame")
        // Then it is built by itself while still shut, so opening it costs nothing.
        await layOutAgain(window) { builds.count > 0 }
        XCTAssertGreaterThan(builds.count, 0, "the kept drawer was never built")
        XCTAssertFalse(model.mounted, "building the drawer opened it")
    }

    func testADrawerOpenedFirstIsBuiltAtOnceAndStaysBuilt() async {
        let model = LeadingDrawerModel(), builds = Builds()
        let window = show(model, builds)
        defer { window.isHidden = true }
        model.track(0.3)
        XCTAssertTrue(model.built)
        await layOutAgain(window) { !builds.boards.isEmpty }
        XCTAssertEqual(builds.boards.count, 1, "a drawer being pulled out has no content")
        model.track(0)
        model.setOpen(false)
        XCTAssertFalse(model.mounted, "the drawer did not shut")
        window.layoutIfNeeded()
        let before = builds.count
        model.track(1)
        await layOutAgain(window) { builds.count > before }
        XCTAssertEqual(builds.boards.count, 1, "the board was built anew when the drawer opened again")
    }
}
