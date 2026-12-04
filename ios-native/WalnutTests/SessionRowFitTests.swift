import XCTest
import SwiftUI
import UIKit
@testable import Walnut

/// A session row is never wider than its column, at the default text size and at the largest.
/// Its host and model tags are badges that keep their whole word, so at the largest size one line
/// of them was wider than the phone and pushed the whole task page past both edges (2026-12-04,
/// lane B: the Watch eye 0.7 pt off the right edge). The tags stack when they do not fit side by
/// side, and a tag wider than the column on its own (a long host name) shortens.
final class SessionRowFitTests: XCTestCase {
    /// Narrower than the task page's content column on the smallest phone.
    private static let column: CGFloat = 300

    private static func session(host: String, model: String?) -> WalnutSession {
        WalnutSession(
            id: "row-fit-\(host.count)", title: "Review the onboarding copy changes", taskId: nil, taskTitle: nil,
            project: nil, host: host, processStatus: "idle", model: model, mode: nil,
            startedAt: "2026-12-04T00:00:00Z", lastActiveAt: "2026-12-04T00:00:00Z",
            messageCount: 0, cwd: nil, pinned: nil, focusTier: nil, description: nil
        )
    }

    private static let sessions: [(name: String, session: WalnutSession)] = [
        ("local, short model", session(host: "", model: "claude-opus-5-5")),
        ("remote, short host", session(host: "devbox", model: "claude-sonnet-5-5")),
        ("remote, long host", session(host: "build-runner-west-2.dev-desktops.example.internal", model: "claude-opus-5-5")),
        ("remote, long model", session(host: "devbox", model: "a-custom-model-name-that-runs-on-and-on-v2-preview")),
    ]

    @MainActor
    func testEveryRowFitsItsColumnAtTheDefaultAndTheLargestTextSize() {
        for size in [DynamicTypeSize.large, .accessibility5] {
            for s in Self.sessions {
                let width = Self.width(of: AnyView(SessionRowView(session: s.session)), size: size)
                XCTAssertLessThanOrEqual(width, Self.column + 0.5, "\(s.name) at \(size): the row is \(width) pt wide")
            }
        }
    }

    /// The measure sees a row wider than its column: a badge that keeps its whole word, alone,
    /// is wider than 300 pt at the largest size (else the check above could pass on nothing).
    @MainActor
    func testTheMeasureSeesABadgeWiderThanTheColumn() {
        let host = "build-runner-west-2.dev-desktops.example.internal"
        let whole = Self.width(of: AnyView(WalnutBadge(text: host, systemImage: "server.rack")), size: .accessibility5)
        XCTAssertGreaterThan(whole, Self.column + 0.5, "a whole-word badge fits 300 pt at ax5: the measure proves nothing")
        let shrunk = Self.width(of: AnyView(WalnutBadge(text: host, systemImage: "server.rack", shrinks: true)), size: .accessibility5)
        XCTAssertLessThanOrEqual(shrunk, Self.column + 0.5, "a shrinking badge still runs past its column")
    }

    /// The size SwiftUI gives `view` when offered the column's width: wider than the column when
    /// something in it will not shrink.
    @MainActor
    private static func width(of view: AnyView, size: DynamicTypeSize) -> CGFloat {
        let host = UIHostingController(rootView: AnyView(view.environment(\.dynamicTypeSize, size)))
        return host.sizeThatFits(in: CGSize(width: column, height: .greatestFiniteMagnitude)).width
    }
}
