import XCTest

/// Where the collapsed HTML preview's seat (`file.dock.bar`, "Tap to reopen") sits, measured:
/// what `PreviewDockPlacementUITests` and the pages with a bar of their own share.
///
/// The rule (2026-12-05, after the seat hung mid-page over a VP's Threads): the seat rests on the
/// bar at the bottom of the page in front, and on the tab bar when that page has none. Never a
/// row higher, never on the bar's keys.
enum PreviewDockSeat {
    /// DEBUG: a preview collapsed into the seat at launch (`FilePreviewDock.debugSeatIfAsked`).
    static let arguments = ["-walnut.debugDockPreview", "/tmp/reports/index.html"]

    /// The most the seat may float above the tab bar: its own gap (6 pt) and slack for the tab
    /// bar's frame. A composer's height up is 100 pt and more.
    static let overTabBar: CGFloat = 16
    /// The most between the seat and the first key of a bar it rests on: its gap and the bar's
    /// own padding above its keys.
    static let overKeys: CGFloat = 48

    static func element(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "file.dock.bar").firstMatch
    }

    /// Waits for the seat to rest on the tab bar. `seen` is the last reading, for the failure.
    static func restsOnTabBar(_ app: XCUIApplication, timeout: TimeInterval = 10) -> (ok: Bool, seen: String) {
        let seat = element(app), bar = app.tabBars.firstMatch
        var seen = "no seat (\(seat.debugDescription))"
        let ok = pollUntil(timeout: timeout) {
            guard seat.exists, bar.exists, bar.frame.height > 0 else { return false }
            let gap = bar.frame.minY - seat.frame.maxY
            seen = "seat \(seat.frame), tab bar \(bar.frame), gap \(gap)"
            return gap >= -1 && gap <= overTabBar
        }
        return (ok, seen)
    }

    /// Waits for the seat to rest on the bar whose keys are `ids` (those on screen): above every
    /// one of them, touching none, and not a row higher.
    static func restsOn(_ app: XCUIApplication, keys ids: [String], timeout: TimeInterval = 10) -> (ok: Bool, seen: String) {
        let seat = element(app)
        var seen = "no seat"
        let ok = pollUntil(timeout: timeout) {
            let keys = ids.flatMap { id in
                app.descendants(matching: .any).matching(identifier: id).allElementsBoundByIndex
                    .filter { $0.exists && $0.isHittable }.map(\.frame)
            }
            guard seat.exists, let top = keys.map(\.minY).min() else {
                seen = readOnce(seat).map { "seat \($0.frame), none of \(ids) on screen" } ?? "no seat"
                return false
            }
            let gap = top - seat.frame.maxY
            seen = "seat \(seat.frame), keys from y \(top), gap \(gap)"
            return gap >= 0 && gap <= overKeys && !keys.contains { $0.intersects(seat.frame) }
        }
        return (ok, seen)
    }

    /// Waits for the seat to sit where it sat at `rest` (its frame on a tab with nothing at its
    /// bottom). For a page that hides the tab bar itself (the Tasks tab with its drawer out):
    /// there is no tab bar to measure against, and the seat keeps the place it has over one.
    static func restsAt(_ rest: CGRect, _ app: XCUIApplication, timeout: TimeInterval = 10) -> (ok: Bool, seen: String) {
        let seat = element(app)
        var seen = "no seat"
        let ok = pollUntil(timeout: timeout) {
            guard seat.exists else { return false }
            seen = "seat \(seat.frame), at rest \(rest)"
            return abs(seat.frame.maxY - rest.maxY) <= 1 && abs(seat.frame.minY - rest.minY) <= 1
        }
        return (ok, seen)
    }
}
