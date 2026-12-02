import Foundation

/// Holds a silent take's words until the test says so (`DebugDictationHold` in the app). A test
/// that acts while a take's words are still pending (types, switches cards, taps Send) launches
/// with `launchArguments` and calls `release()` once it has acted, so nothing races a clock: a
/// `-walnut.debug.dictationDelay` long enough to act in lost to a loaded CI runner
/// (ios-ui-test-dictation-hold-guard.test.ts).
enum DictationHold {
    static let launchArguments = ["-walnut.debug.dictationHold", "YES"]
    /// The name the app's hold listens for.
    static let releaseName = "dev.openwalnut.debug.dictationRelease"

    /// Lets the held take's words come, as a finished transcription would.
    static func release() {
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(releaseName as CFString), nil, nil, true)
    }
}
