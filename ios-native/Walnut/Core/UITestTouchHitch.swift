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
        guard asked, touch.phase == .began, touch.location(in: view).x <= ContentPopHold.edgeZone,
              EdgeSwipeBack.pushedStack(from: touch.view) != nil else { return }
        Thread.sleep(forTimeInterval: delay)
    }
}
#endif
