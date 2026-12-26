import XCTest

// Where the keyboard begins on screen, for a UI test that keeps something above it or drags
// clear of it.
//
// The `Keyboard` element is only the keys. The input assistant bar over them (the typing
// predictions, 44 pt) sits in the keyboard's own window, outside that element, and covers the
// page as much as the keys do: on CI the Keyboard read from y 583 while the keyboard's
// `inputView` and its `SystemInputAssistantView` began at y 539, so the thread list's drags,
// placed above y 583, started at y 541 on the predictions and never moved the list, and a
// thread's Follow up box stayed at y 958 to 1002 (2026-11-28, run 46105099856,
// ThreadFollowUpVoiceUITests.testLateWordsStayWithTheThreadTheyWereSpokenInto). The app's own
// keyboard frame (`UIResponder.keyboardFrameEndUserInfoKey`, `KeyboardReveal`) includes the bar.
// `tests/web/ios-ui-test-keyboard-top-guard.test.ts` keeps every read of the keyboard's top here.

/// The keyboard's input views that start at the bar over the keys when one shows.
private let keyboardHosts = ["inputView", "SystemInputAssistantView"]

/// The screen y where the keyboard and the bar riding on it begin; nil while no keyboard is up.
func keyboardTop(_ app: XCUIApplication) -> CGFloat? {
    let keyboard = app.keyboards.firstMatch
    guard keyboard.exists else { return nil }
    let keys = keyboard.frame
    guard !keys.isEmpty else { return nil }
    // One query for both names: each lookup costs a snapshot, and the list helpers ask often.
    let host = app.otherElements.matching(NSPredicate(format: "identifier IN %@", keyboardHosts)).firstMatch
    guard host.exists else { return keys.minY }
    let bar = host.frame
    // Only a view that reaches down to the keys belongs to the keyboard.
    guard !bar.isEmpty, bar.minY < keys.minY, bar.maxY >= keys.minY - 1 else { return keys.minY }
    return bar.minY
}

/// Waits for the keyboard, and puts away the system's tip ("Speed up your typing…") a simulator lays over the
/// keys the first time one opens: it hid the lower half of every picture after it (2026-12-26).
func keyboardComes(_ app: XCUIApplication, timeout: TimeInterval = 8) -> Bool {
    guard app.keyboards.firstMatch.waitForExistence(timeout: timeout) else { return false }
    let tip = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Speed up your typing'")).firstMatch
    let go = app.buttons["Continue"].firstMatch
    if tip.waitForExistence(timeout: 1), go.exists { go.tap() }
    return app.keyboards.firstMatch.waitForExistence(timeout: timeout)
}
