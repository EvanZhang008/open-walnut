import Foundation
import os

/// Work nobody is waiting for lets a touch go first.
///
/// The app comes back to the front, and its daily passes start in that same second: hundreds of
/// small requests one after another (every recording's backup, every Health type), just as the
/// first tap comes. Such a pass calls `wait()` before each of its items. With a finger on the
/// glass a moment ago it holds, so what the tap opens has the phone and the connection to itself;
/// with no touch it goes straight on, so a pass in the background loses nothing.
enum TouchFirst {
    /// How long after a touch such work holds: the time a page takes to open and read itself fresh.
    static let hold: TimeInterval = 1
    /// The longest one item waits, however often the glass is touched: a pass always gets on.
    static let longest: TimeInterval = 2

    private static let last = OSAllocatedUnfairLock<TimeInterval>(initialState: -.infinity)

    /// A finger came down or left the glass (`SessionOpenClock.LiftWatch`), in uptime.
    static func touched(at time: TimeInterval) { last.withLock { $0 = max($0, time) } }

    /// How long an item that has waited `waited` still waits; 0: it goes now.
    static func left(now: TimeInterval, lastTouch: TimeInterval, waited: TimeInterval) -> TimeInterval {
        let held = lastTouch + hold - now
        // A touch that lies ahead of the clock is no touch.
        guard held > 0, held <= hold else { return 0 }
        return max(0, min(held, longest - waited))
    }

    static func wait() async {
        let began = SessionOpenClock.now()
        while !Task.isCancelled {
            let now = SessionOpenClock.now()
            let left = left(now: now, lastTouch: last.withLock { $0 }, waited: now - began)
            guard left > 0 else { return }
            try? await Task.sleep(for: .seconds(left))
        }
    }

    static func forgetForTesting() { last.withLock { $0 = -.infinity } }
}
