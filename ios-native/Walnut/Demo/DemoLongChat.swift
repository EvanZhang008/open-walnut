import Foundation

// A long sample conversation, for UI tests only: a Debug build launched with
// `-walnut.debug.demoLongChat 30` puts that many made-up rows before the sample conversation's
// own, so its timeline scrolls well over a screen and a test can read earlier in it
// (SendKeepsPlaceUITests). Without the argument, and in every Release build, the demo is unchanged.
enum DemoLongChat {
    static let launchKey = "walnut.debug.demoLongChat"

    /// How many made-up rows the launch asked for; 0 when it asked for none.
    static var rowCount: Int {
        #if DEBUG
        max(0, UserDefaults.standard.integer(forKey: launchKey))
        #else
        0
        #endif
    }

    /// Row `number` (1 is the oldest): "Earlier note 03: ..." is the prefix a test looks for, so
    /// keep it in step with SendKeepsPlaceUITests.
    static func text(_ number: Int) -> String {
        let label = String(format: "%02d", number)
        return "Earlier note \(label): the lantern ledger lists the market crates, the paper kites and the spare brass keys."
    }

    /// The rows, oldest first; user and assistant take turns. Dated before the sample conversation
    /// starts, so they sit above its own rows in the order a person reads them. Empty when the
    /// launch asked for none.
    static func rows(_ clock: DemoClock) -> [ChatMessage] {
        (0..<rowCount).map { index in
            let number = index + 1
            return ChatMessage(
                id: "pad-\(String(format: "%02d", number))", role: number % 2 == 1 ? "user" : "assistant",
                text: text(number), createdAt: clock.hoursAgo(30 - Double(number) * 0.5), kind: nil
            )
        }
    }
}
