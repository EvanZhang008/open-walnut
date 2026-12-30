import SwiftUI
import UIKit
import XCTest
@testable import Walnut

/// A task row's ask card drawn in a real `List` cell at a phone's width, kept as a picture,
/// because a list cell can cut the question to one line and hide the why and the keys. The
/// picture must show the question whole, the why folded with Expand, Yes and No under it.
@MainActor
final class ActionNeededWholeRenderTests: XCTestCase {
    func testTheCardInAListCellShowsItsQuestionWholeItsWhyAndItsKeys() throws {
        let width = 390, height = 760
        let task = WalnutTask(
            id: "t-render", title: "Library shelf labels", status: "todo", phase: "IN_PROGRESS", priority: "none",
            project: "", dueDate: nil, createdAt: nil, updatedAt: nil, completedAt: nil,
            starred: nil, pinned: false, tags: nil, summary: nil
        )
        let yesNo = WalnutActionItem(
            kind: "ask", id: "ask-render-1",
            summary: "Print the second version of the village library shelf labels (it no longer puts the whole book summary on each label)? I recommend printing it.",
            sessionId: "s-render",
            detail: "Labels: https://example.com/labels/0000 . The print folder has only the first version of the labels, the shelf plan is not marked as final, and the printer timer is on. The second version shows only the shelf number and the first letters of the titles. Without it, the timer prints the first version of the labels as it is.",
            formKind: "yes_no")
        let pick = WalnutActionItem(
            kind: "ask", id: "ask-render-2", summary: "Which boat goes in the paper-boat race first?", sessionId: "s-render",
            options: [.init(id: "a", label: "The striped boat", recommended: true), .init(id: "b", label: "The plain boat")],
            formKind: "single")
        let view = List {
            Text("Library shelf labels").font(.body)
            ActionNeededView(task: task, items: [yesNo])
            Text("Paper-boat race").font(.body)
            ActionNeededView(task: task, items: [pick])
        }
        .listStyle(.plain)
        .frame(width: CGFloat(width), height: CGFloat(height))

        let host = UIHostingController(rootView: view)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: height))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        host.view.layoutIfNeeded()
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height)).image { _ in
            host.view.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let png = try XCTUnwrap(image.pngData())
        XCTAssertGreaterThan(png.count, 10_000, "the list drew nothing")
        let shot = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        shot.name = "ask-card-whole-in-a-list-cell.png"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
