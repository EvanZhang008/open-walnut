#if DEBUG && targetEnvironment(simulator)
import UIKit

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
                                         "on": touch.view.map { String(describing: type(of: $0)) } ?? "nothing"])
    }
}
#endif
