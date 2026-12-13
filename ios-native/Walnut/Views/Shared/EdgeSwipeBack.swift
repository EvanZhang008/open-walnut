import UIKit

/// A drag that starts at the left edge of a pushed page is Back, never the page's own scroller.
///
/// UIKit's edge swipe (`interactivePopGestureRecognizer`) follows the finger's moves as they come.
/// When the main thread is busy as the finger lands, the moves arrive late and together, and the
/// swipe goes wrong in one of two ways (2026-12-11, CI run 48913276453: an edge swipe on the Tasks
/// calendar left the page where it was; reproduced on a simulator by holding the main thread as the
/// finger landed):
/// - the first move it sees is already far from the edge, so neither it nor the content pop
///   begins, and a scroll view under the finger takes the drag (the app saw the touch land at x 1
///   and its first move at x 244, and a scroll view's pan ran to the end);
/// - it begins and ends on the same late move, never following the finger in between, so the pop
///   it started is cancelled at no progress and the page stays.
/// Any pushed page did the same under a busy main thread: UIKit judged a drag by moves it never saw.
///
/// One pan on the window claims a rightward drag that starts within `ContentPopHold.edgeZone` of
/// the left edge on a pushed page: every scroll view's pan waits for it to fail, so no scroller
/// takes that drag, and it recognizes alongside the system's own swipes. When the finger lifts and
/// no pop took the page (the edge swipe never began, or its pop was cancelled), the page goes back
/// if the drag, from where the finger landed to where it lifted, meets the edge swipe's own rule:
/// past half the width and not flicked back, or a flick to the right. A drag the person took back
/// toward the edge, or flicked back, stays cancelled, as UIKit decided. On a free main thread UIKit
/// saw every move, decided the same, and this changed nothing. Touches anywhere else never reach
/// the claim, so no other drag waits. Known gap: on a pushed list, a row's leading swipe actions do
/// not wait for the claim, so under a busy main thread a fast edge drag on a row can show its
/// actions as the page goes back.
///
/// `tests/web/ios-reading-page-swipe-guard.test.ts` keeps it installed on every window with the
/// content-pop hold; `TasksDrawerUITests.testTheEdgeSwipeOnTheCalendarGoesBackWhenTheAppIsBusyAsTheFingerLands`
/// lands the finger while the main thread is held (`UITestTouchHitch`).
final class EdgeSwipeBack: NSObject, UIGestureRecognizerDelegate {
    private static let shared = EdgeSwipeBack()

    /// The drag being judged: the stack whose page it started on, that page, where it landed (in
    /// the window), and whether it has been settled.
    private weak var stack: UINavigationController?
    private weak var page: UIViewController?
    private var startX: CGFloat = 0
    private var settled = true
    /// The finger of the drag being judged, while it is down: a second finger is not a new drag.
    private weak var finger: UITouch?

    /// The edge swipes already reporting to this claim, held weakly: each goes with its stack.
    private let watched = NSHashTable<UIGestureRecognizer>.weakObjects()

    /// One claim per window, whichever views ask.
    static func install(on window: UIWindow) {
        guard !(window.gestureRecognizers ?? []).contains(where: { $0.delegate === shared }) else { return }
        let pan = UIPanGestureRecognizer(target: shared, action: #selector(dragged(_:)))
        pan.delegate = shared
        pan.cancelsTouchesInView = false
        pan.delaysTouchesBegan = false
        pan.delaysTouchesEnded = false
        pan.maximumNumberOfTouches = 1
        window.addGestureRecognizer(pan)
    }

    /// Only a touch that lands in the edge zone of a pushed page, one finger at a time; every other
    /// touch never reaches this pan, so nothing waits for it.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let view = gestureRecognizer.view, touch.location(in: view).x <= ContentPopHold.edgeZone else { return false }
        if let finger, finger.phase != .ended, finger.phase != .cancelled {
            AppLog.info("nav", "edge drag not judged: a finger is down", ["x": Self.points(touch.location(in: view).x)])
            return false
        }
        guard let nav = Self.pushedStack(from: touch.view) else { return false }
        stack = nav
        page = nav.topViewController
        startX = touch.location(in: view).x
        settled = false
        finger = touch
        AppLog.info("nav", "edge drag landed", ["x": Self.points(startX), "pages": String(nav.viewControllers.count)])
        if let edge = nav.interactivePopGestureRecognizer, !watched.contains(edge) {
            edge.addTarget(self, action: #selector(edgeSwipeMoved(_:)))
            watched.add(edge)
        }
        return true
    }

    /// Rightward and mostly sideways: a drag down the edge is the page's own scroll.
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let pan = gestureRecognizer as? UIPanGestureRecognizer, let view = pan.view else { return false }
        let moved = pan.translation(in: view)
        return moved.x > 0 && moved.x > abs(moved.y)
    }

    /// A scroll view's own pan waits for this claim to fail.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        guard let scroller = other.view as? UIScrollView else { return false }
        return scroller.panGestureRecognizer === other
    }

    /// The system's edge swipe and content pop run alongside it.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }

    @objc private func dragged(_ pan: UIPanGestureRecognizer) {
        if pan.state != .changed, let window = pan.view {
            AppLog.info("nav", "edge drag claim", ["state": Self.name(pan.state), "x": Self.points(pan.location(in: window).x)])
        }
        guard pan.state == .ended, let window = pan.view else { return }
        settle(endX: pan.location(in: window).x, speed: pan.velocity(in: window).x)
    }

    /// The system's edge swipe for the stack under the drag ended: its pop may have been cancelled.
    /// One the system cancelled (a call, Control Center) is no lift, and settles nothing.
    @objc private func edgeSwipeMoved(_ edge: UIGestureRecognizer) {
        guard !settled, edge === stack?.interactivePopGestureRecognizer else { return }
        if edge.state != .changed, let window = page?.view.window {
            AppLog.info("nav", "edge swipe", ["state": Self.name(edge.state), "x": Self.points(edge.location(in: window).x)])
        }
        if edge.state == .cancelled { settled = true; return }
        guard edge.state == .ended, let window = page?.view.window else { return }
        let speed = (edge as? UIPanGestureRecognizer)?.velocity(in: window).x ?? 0
        settle(endX: edge.location(in: window).x, speed: speed)
    }

    /// Once per drag: goes back when no pop took the page and the drag went far or fast enough.
    /// A pop still running (one the edge swipe began) is waited out: only a cancelled one counts.
    private func settle(endX: CGFloat, speed: CGFloat) {
        guard !settled, let nav = stack, let page else { return }
        settled = true
        let goesBack = Self.goesBack(moved: endX - startX, speed: speed, width: nav.view.bounds.width)
        AppLog.info("nav", "edge drag lifted", ["moved": Self.points(endX - startX), "speed": Self.points(speed),
                                                "goesBack": String(goesBack), "popRunning": String(nav.transitionCoordinator != nil)])
        guard goesBack else { return }
        let back = { [weak nav, weak page] in
            guard let nav, let page, nav.topViewController === page, nav.viewControllers.count > 1,
                  nav.presentedViewController == nil else { return }
            nav.popViewController(animated: true)
        }
        if let running = nav.transitionCoordinator,
           running.animate(alongsideTransition: nil, completion: { context in
               if context.isCancelled { DispatchQueue.main.async(execute: back) }
           }) {
            return
        }
        back()
    }

    private static func points(_ v: CGFloat) -> String { String(Int(v.rounded())) }

    private static func name(_ state: UIGestureRecognizer.State) -> String {
        switch state {
        case .possible: return "possible"
        case .began: return "began"
        case .changed: return "changed"
        case .ended: return "ended"
        case .cancelled: return "cancelled"
        case .failed: return "failed"
        @unknown default: return "unknown"
        }
    }

    /// The edge swipe's own rule: past half the width and not flicked back, or a flick to the right.
    static func goesBack(moved: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
        guard moved > 0 else { return false }
        return (moved >= width / 2 && speed >= 0) || speed >= flickSpeed
    }

    /// Points per second to the right that go back however short the drag.
    static let flickSpeed: CGFloat = 500

    /// The nearest navigation stack above `view` that has a page pushed over its root, with nothing
    /// presented over it. A presented page's next responder is the page that presented it, so a
    /// touch in a sheet with no stack of its own would otherwise find the stack under the sheet.
    static func pushedStack(from view: UIView?) -> UINavigationController? {
        var responder: UIResponder? = view
        while let r = responder {
            if let nav = r as? UINavigationController {
                return nav.viewControllers.count > 1 && nav.presentedViewController == nil ? nav : nil
            }
            responder = r.next
        }
        return nil
    }
}
