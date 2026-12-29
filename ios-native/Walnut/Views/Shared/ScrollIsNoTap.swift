import SwiftUI
import UIKit

// Which of these stops the press is being measured (`TaskPageDragUITests`, on a simulator only); none is on in
// a build anyone installs. The one that works stays, for every panel, and the rest of this block goes.
extension View {
    @ViewBuilder func pressGuardOfThePanel() -> some View {
        #if DEBUG
        if [1, 7].contains(ScrollPressTrial.chosen) { scrollIsNoTap() } else { self }
        #else
        self
        #endif
    }

    @ViewBuilder func pressGuardOfTheScroll() -> some View {
        #if DEBUG
        // Beside the rows too, where a touch reaches for the nearest one.
        if ScrollPressTrial.chosen == 6 {
            background { Color.clear.contentShape(Rectangle()).onTapGesture {}.accessibilityHidden(true) }
        } else { self }
        #else
        self
        #endif
    }
}

#if DEBUG
enum ScrollPressTrial {
    static let chosen = UserDefaults.standard.integer(forKey: "walnut.debug.pressGuard")
}
#endif

extension View {
    /// A finger that scrolls a panel, or drags the panel itself, presses nothing in it. Since iOS 18 a
    /// SwiftUI button inside a scroll view in a sheet is not told that its touch became a scroll, and does
    /// its job when the finger lifts (Apple Developer Forums 763436 and 770551; seen on iOS 27.2: a slow
    /// drag over the task page opened the Due Date panel).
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

/// Recognizes once the finger moved and something under it follows: that ends every press the same touch
/// began, and leaves the scroll and the panel's own drag alone.
private final class ScrollWatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
    /// How far a finger that presses may wander: iOS's own allowance for a scroll view.
    private static let slack: CGFloat = 10
    private var start: CGPoint?

    init() {
        super.init(target: nil, action: nil)
        delegate = self
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard start == nil, let touch = touches.first, event.allTouches?.count == 1 else { return }
        start = touch.location(in: nil)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible, let start, let touch = touches.first else { return }
        let at = touch.location(in: nil)
        guard hypot(at.x - start.x, at.y - start.y) > Self.slack, somethingFollows(touch) else { return }
        state = .began
        #if DEBUG
        guard ScrollPressTrial.chosen == 7 else { return }
        // A press that began before this can be prevented no more: ended by hand.
        for other in touch.gestureRecognizers ?? [] where other !== self && !(other is UIPanGestureRecognizer)
            && (other.state == .began || other.state == .changed || other.state == .possible) && other.isEnabled {
            other.isEnabled = false
            other.isEnabled = true
        }
        #endif
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = state == .possible ? .failed : .ended }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = state == .possible ? .failed : .cancelled }
    override func reset() { start = nil }

    /// A scroll view, or the sheet, that moves with this touch.
    private func somethingFollows(_ touch: UITouch) -> Bool {
        touch.gestureRecognizers?.contains { $0 is UIPanGestureRecognizer && ($0.state == .began || $0.state == .changed) } ?? false
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        other is UIPanGestureRecognizer
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { !(other is UIPanGestureRecognizer) }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}
