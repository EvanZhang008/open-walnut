import SwiftUI
import UIKit
import WebKit

extension View {
    /// A finger that scrolls a panel, or drags the panel itself, presses nothing in it. A SwiftUI button in a
    /// scroll view in a sheet also takes a touch in the page's margin beside it, is not told that the touch
    /// became a scroll, and does its job when the finger lifts (measured on iOS 26.5 and 27.2 at the left
    /// edge: every slow drag beside Due Date opened it; alike: Apple Developer Forums 763436 and 770551).
    func scrollIsNoTap() -> some View { background(ScrollIsNoTap().accessibilityHidden(true)) }
}

private struct ScrollIsNoTap: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { Installer() }
    func updateUIView(_ uiView: UIView, context: Context) {}

    /// Puts the watcher on the whole panel: the view of the controller that was presented.
    private final class Installer: UIView {
        private weak var panel: UIView?
        private let watcher = ScrollWatcher()

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else {
                panel?.removeGestureRecognizer(watcher)
                panel = nil
                return
            }
            var responder: UIResponder? = self
            while let next = responder, !(next is UIViewController) { responder = next.next }
            var top = responder as? UIViewController
            while let parent = top?.parent { top = parent }
            guard let view = top?.view, panel !== view else { return }
            panel?.removeGestureRecognizer(watcher)
            view.addGestureRecognizer(watcher)
            panel = view
        }
    }
}

/// Ends every press of a touch once the finger moved and a scroll, or the panel, follows it. It only looks on:
/// it recognizes nothing and keeps no touch from anything, so a control and a pinch go on as they were.
private final class ScrollWatcher: UIGestureRecognizer {
    /// How far a finger that presses may wander: iOS's own allowance for a scroll view.
    private static let slack: CGFloat = 10
    private var start: CGPoint?

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard start == nil, touches.count == 1, let touch = touches.first else { return state = .failed }
        start = touch.location(in: nil)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible, let start, let touch = touches.first else { return }
        let at = touch.location(in: nil)
        guard hypot(at.x - start.x, at.y - start.y) > Self.slack else { return }
        let others = (touch.gestureRecognizers ?? []).filter { $0 !== self && !handlesItsOwnTouches($0.view) }
        guard others.contains(where: { $0 is UIPanGestureRecognizer && ($0.state == .began || $0.state == .changed) }) else { return }
        // The pan may be the sheet's own, above the panel; the presses are the panel's.
        for press in others where press.isEnabled && !(press is UIPanGestureRecognizer) && !(press is UIPinchGestureRecognizer)
            && view.map({ press.view?.isDescendant(of: $0) == true }) == true {
            press.isEnabled = false
            press.isEnabled = true
        }
        state = .failed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
    override func reset() { start = nil }

    /// A switch or a slider, a web page and a text tell their own presses from drags.
    private func handlesItsOwnTouches(_ it: UIView?) -> Bool {
        sequence(first: it, next: { $0?.superview }).contains { $0 is UIControl || $0 is WKWebView || $0 is any UITextInput }
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}
