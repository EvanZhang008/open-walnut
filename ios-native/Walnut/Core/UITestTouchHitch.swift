#if DEBUG && targetEnvironment(simulator)
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// UI tests only (`-walnut.uiTestTouchHitch`): a touch that lands within the left edge zone of a
/// pushed page holds the main thread `delay` seconds as it lands, as a loaded CI simulator did
/// (2026-12-11, CI run 48913276453: the edge swipe's moves reached the app together, its first one
/// read 240 pt from the edge, and the Tasks calendar stayed up). The moves made meanwhile then
/// arrive together, so a test can land a finger on a busy app at will. Debug simulator builds
/// only; the release app never contains it.
enum UITestTouchHitch {
    static let argument = "-walnut.uiTestTouchHitch"
    static let delay: TimeInterval = 0.5

    private static let asked = ProcessInfo.processInfo.arguments.contains(argument)

    /// Called by the window's pan as each touch lands (`ContentPopHold`).
    static func holdIfAsked(_ touch: UITouch, in view: UIView) {
        logLanding(touch, in: view)
        guard asked, touch.phase == .began, touch.location(in: view).x <= ContentPopHold.edgeZone,
              EdgeSwipeBack.pushedStack(from: touch.view) != nil else { return }
        Thread.sleep(forTimeInterval: delay)
    }

    /// Where each finger landed and on what, in the app's log: a failed UI test's log then tells a
    /// tap that never reached the app from one the app got and did nothing with (CI 2026-12-13,
    /// RoutinesUITests: the Settings tab was tapped, the app's log never showed Settings, and
    /// nothing said whether the tap came at all).
    private static func logLanding(_ touch: UITouch, in view: UIView) {
        guard touch.phase == .began else { return }
        let at = touch.location(in: view)
        AppLog.debug("touch", "landed", ["x": String(Int(at.x.rounded())), "y": String(Int(at.y.rounded())),
                                         "on": touch.view.map { String(describing: type(of: $0)) } ?? "nothing",
                                         "control": control(of: touch.view)])
    }

    /// The control the finger is on, when it lands on a plain part of one (a switch's own subview).
    private static func control(of view: UIView?) -> String {
        var at = view
        while let v = at, !(v is UIControl) { at = v.superview }
        return at.map { String(describing: type(of: $0)) } ?? "none"
    }

    /// Follow every finger of `window` to where it lifts (`TouchEndRecord`), one per window.
    static func followTouches(on window: UIWindow) {
        guard !(window.gestureRecognizers ?? []).contains(where: { $0 is TouchEndRecord }) else { return }
        window.addGestureRecognizer(TouchEndRecord())
    }
}

/// How each finger lifted, in the app's log: how long it was down, how late the main thread read it,
/// and which gestures had taken it by then. A tap that landed on a control and changed nothing then
/// says why (CI 2026-12-25, run 51780873098: the all-day switch got the tap and stayed off). It only
/// watches: it takes no touch, delays none, and fails as the last finger lifts.
private final class TouchEndRecord: UIGestureRecognizer {
    private var landedAt: [ObjectIdentifier: TimeInterval] = [:]

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches { landedAt[ObjectIdentifier(touch)] = touch.timestamp }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches, "ended") }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches, "cancelled") }

    override func reset() {
        super.reset()
        landedAt.removeAll()
    }

    private func lifted(_ touches: Set<UITouch>, _ how: String) {
        for touch in touches {
            let from = landedAt.removeValue(forKey: ObjectIdentifier(touch)) ?? touch.timestamp
            let took = (touch.gestureRecognizers ?? []).filter { [.began, .changed, .ended].contains($0.state) }
                .map { String(describing: type(of: $0)) }
            AppLog.debug("touch", "lifted", [
                "how": how, "heldMs": String(Int((touch.timestamp - from) * 1000)),
                "lateMs": String(Int((ProcessInfo.processInfo.systemUptime - touch.timestamp) * 1000)),
                "taken": took.isEmpty ? "none" : took.joined(separator: ","),
            ])
        }
        if landedAt.isEmpty { state = .failed }
    }
}
#endif
