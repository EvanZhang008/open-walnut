import XCTest
import SwiftUI
import UIKit
@testable import Walnut

/// The table a letter, a thread card or a sheet draws (`MarkdownTableView`) is its final
/// size on its first layout (2026-12-16: it drew every cell unwrapped first, then measured
/// on the main thread and drew again; on a session page with thread cards that second size
/// set off layout after layout until the watchdog killed the app).
@MainActor
final class MarkdownTableOnePassTests: XCTestCase {
    private let pageWidth: CGFloat = 393

    /// The 12-16 shape: four columns, CJK words with numbers and bold, a total row.
    private let costs = """
    | \u{7C7B}\u{578B} | \u{6570}\u{91CF}\u{FF08}\u{5176}\u{4E2D}\u{5B9E}\u{6D4B}\u{FF09} | \u{53D8}\u{5316} | \u{6BCF}\u{6708} |
    |---|---|---|---|
    | \u{7A7A}\u{7684}\u{FF08}A1 \u{5230} A9\u{FF09} | 17\u{FF08}2\u{FF09} | \u{5C11} 34 | \u{5C11}\u{7EA6} 1.0 \u{4E07} |
    | \u{5927}\u{533A}\u{3001}\u{4E2D}\u{533A}\u{FF0C}\u{6BCF}\u{4E2A}\u{533A} 5 \u{53F0}\u{4EE5}\u{4E0A} | 278\u{FF08}10\u{FF09} | \u{591A} 217 \u{5230} 240 | \u{591A} 7.0 \u{5230} 7.6 \u{4E07} |
    | \u{5C0F}\u{533A}\u{FF0C}\u{6BCF}\u{4E2A}\u{533A} 4 \u{53F0}\u{4EE5}\u{5185} | 13\u{FF08}0\u{FF09} | \u{591A} 9 \u{5230} 10 | \u{591A}\u{7EA6} 1,500 \u{5230} 1,900 |
    | **\u{5408}\u{8BA1}** | **368\u{FF08}16\u{FF09}** | **\u{591A} 357 \u{5230} 385** | **\u{591A} 9.0 \u{5230} 9.6 \u{4E07}** |
    """

    private let running = """
    | Where | What runs there |
    |---|---|
    | devbox | Every input box keeps its unsent draft<br>Phones and Cloud settings and the QR flow<br>Reply-language line in the per-message banner |
    | Mac | Main<br>Walnut lead<br>iOS uploads files and videos into a session, and a long line that has to wrap |
    """

    private let wide = """
    | Host | Owner | What runs there | Why it runs there | Next step |
    |---|---|---|---|---|
    | devbox | Walnut lead | Builds, Linux tests and authentication gates | Always on, more cores for internationalization | Move the nightly reconciliation there |
    | Mac | Main | The server, iOS builds and simulators | Signing and WebKit need the Mac | Keep the simulators on lane B |
    """

    private func letter(_ markdown: String) -> some View {
        LetterMarkdownBody(markdown: markdown, cache: .skip)
            .markdownBodyFont(.subheadline)
            .frame(width: pageWidth, alignment: .leading)
    }

    /// Size before the view ever reached a window (its first layout), then after it was
    /// drawn and every action it queued had run.
    private func firstAndSettled<V: View>(_ view: V, name: String) async throws -> (CGSize, CGSize, UIView) {
        let proposal = CGSize(width: pageWidth, height: .greatestFiniteMagnitude)
        let fresh = UIHostingController(rootView: view)
        let first = fresh.sizeThatFits(in: proposal)
        let host = UIHostingController(rootView: view)
        // No safe-area insets: the window's status bar and home bar are not the table's height.
        host.safeAreaRegions = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: pageWidth, height: 1600))
        window.rootViewController = host
        window.makeKeyAndVisible()
        for _ in 0..<6 {
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            try await Task.sleep(nanoseconds: 80_000_000)
        }
        let settled = host.sizeThatFits(in: proposal)
        snapshot(host.view, size: settled, name: name)
        return (first, settled, host.view)
    }

    /// A picture for the person checking the change; never part of the verdict.
    private func snapshot(_ view: UIView, size: CGSize, name: String) {
        let dir = URL(fileURLWithPath: "/tmp/mxgd-table", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        view.frame = CGRect(origin: .zero, size: CGSize(width: pageWidth, height: max(1, size.height)))
        view.layoutIfNeeded()
        let image = UIGraphicsImageRenderer(bounds: view.bounds).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        try? image.pngData()?.write(to: dir.appendingPathComponent("\(name).png"))
    }

    func testATableIsItsFinalSizeOnItsFirstLayout() async throws {
        for (name, markdown) in [("costs", costs), ("running", running), ("wide", wide)] {
            let (first, settled, _) = try await firstAndSettled(letter(markdown), name: name)
            XCTAssertEqual(first.height, settled.height, accuracy: 0.5,
                           "\(name): first drawn \(first.height)pt tall, then \(settled.height)pt: a second layout")
        }
    }

    func testATableThatFitsWrapsInsideThePage() async throws {
        let (_, settled, view) = try await firstAndSettled(letter(running), name: "running-fit")
        // Wrapped: taller than the same table given room for every cell on one line.
        let unwrapped = UIHostingController(rootView: LetterMarkdownBody(markdown: running, cache: .skip)
            .markdownBodyFont(.subheadline).frame(width: 2000, alignment: .leading))
            .sizeThatFits(in: CGSize(width: 2000, height: CGFloat.greatestFiniteMagnitude))
        XCTAssertGreaterThan(settled.height, unwrapped.height + 10, "the long cells wrap onto more lines")
        XCTAssertNil(scroller(in: view), "a table that fits the page never scrolls sideways")
    }

    func testATableTooWideForItsFloorsScrollsSideways() async throws {
        let (_, _, view) = try await firstAndSettled(letter(wide), name: "wide-scroll")
        let scroll = try XCTUnwrap(scroller(in: view), "five wide columns cannot keep their floor on a phone")
        XCTAssertGreaterThan(scroll.contentSize.width, scroll.bounds.width + 1)
        let floor = UIFontMetrics(forTextStyle: .subheadline).scaledValue(for: MarkdownTableLayout.baseMinColumnWidth)
        XCTAssertLessThan(scroll.contentSize.width, floor * 5 + 16 * 4 + 24 + 200,
                          "the columns sit at their floors, not on one unwrapped line each")
    }

    /// A parent that asks for its ideal size (a fixed-size wrapper) gets a finite answer,
    /// the same every time: nothing in the table depends on a size it reported before.
    func testAnIdealSizeParentGetsTheSameFiniteAnswer() {
        let view = LetterMarkdownBody(markdown: costs, cache: .skip).fixedSize()
        let host = UIHostingController(rootView: view)
        let a = host.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
        let b = host.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
        XCTAssertTrue(a.width.isFinite && a.height.isFinite && a.width < 4000)
        XCTAssertEqual(a, b)
    }

    /// The incident's shape: a parent that reacts to the size its child reports (here it
    /// keeps every height it saw, as the thread feed keeps where its cards end). The table
    /// reports one height, once, so nothing above it has a reason to lay it out again.
    func testAParentWatchingItsSizeSeesOneHeight() async throws {
        let seen = HeightLog()
        let view = LetterMarkdownBody(markdown: costs, cache: .skip)
            .markdownBodyFont(.subheadline)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { seen.heights.append($0) }
            .frame(width: pageWidth, alignment: .topLeading)
        _ = try await firstAndSettled(view, name: "watched")
        XCTAssertFalse(seen.heights.isEmpty)
        XCTAssertEqual(Set(seen.heights.map { ($0 * 2).rounded() }).count, 1,
                       "heights seen: \(seen.heights): the table changed size after it appeared")
    }

    @MainActor private final class HeightLog { var heights: [CGFloat] = [] }

    private func scroller(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1 { return scroll }
        for sub in view.subviews { if let found = scroller(in: sub) { return found } }
        return nil
    }
}
