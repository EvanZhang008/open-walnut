import XCTest

/// True once `element` matches `format` (an NSPredicate over the element: `isEnabled == false`,
/// `isHittable == true`), within `timeout`.
///
/// What the app shows follows a key press or a tap a moment later: reading a state at once read the
/// one before on a busy runner (2026-11-16, CI on iOS 26.5: Save still on right after the name was
/// deleted). Every such read waits here.
func waitToMatch(_ element: XCUIElement, _ format: String, timeout: TimeInterval = 15) -> Bool {
    waitToMatch(element, NSPredicate(format: format), timeout: timeout)
}

/// True once `predicate` matches `element`, within `timeout`.
///
/// Every predicate wait in the UI tests goes through here, and it polls (`pollUntil`): it reads at
/// once, then every quarter second, and once more when the time is up. It must not build an
/// `XCTNSPredicateExpectation` (or `expectation(for:evaluatedWith:)`, which makes one): that reads its
/// object first about a second after it starts, and each failed read is followed by a capture of the
/// element's debug description (several accessibility snapshots). On a busy CI runner the capture took
/// 3 to 4 s, so a 5 s wait read the screen ONCE and timed out though the state arrived a moment
/// later (2026-12-03, CI run 47072312819: SessionChangesUITests' "the picker's search stayed active
/// after the pick" and TasksDrawerUITests' "Back did not leave Recently opened").
func waitToMatch(_ element: XCUIElement, _ predicate: NSPredicate, timeout: TimeInterval = 15) -> Bool {
    pollUntil(timeout: timeout) { predicate.evaluate(with: element) }
}

/// True once `predicate` matches `object` (nil for a predicate that reads no object), within
/// `timeout`: `waitToMatch` for something that is not an element. A condition over no object at all
/// reads better as `pollUntil(timeout:) { ... }`.
func waitToMatch(_ object: Any?, _ predicate: NSPredicate, timeout: TimeInterval = 15) -> Bool {
    pollUntil(timeout: timeout) { predicate.evaluate(with: object) }
}

/// True once `read` is true, within `timeout`: it reads at once, then every quarter second, and
/// reads one last time when the time is up. `waitToMatch` is built on it.
///
/// A wait on an element's value must not go through `XCTNSPredicateExpectation`:
/// it first reads one second after it starts, and each read that finds the old value is followed
/// by a capture of the element's debug description (four accessibility snapshots). On a busy CI
/// runner the capture took 3 to 4 s of a 5 s wait, so the wait read the box ONCE, while the typed
/// words were still arriving, and ended before it could read again (2026-12-02, CI run
/// 46841840074: SessionChangesUITests' comment box read "Why import useS" at that one look, held
/// the whole sentence a second after the wait ended). Each read here is one snapshot, and the
/// reads fill the time they were given.
func pollUntil(timeout: TimeInterval, _ read: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while true {
        if read() { return true }
        if Date() >= end { return false }
        // A poll between two reads, not a wait for the work: the loop ends on the read. A run loop
        // with no source returns at once, so the beat is then slept, never spun.
        let beat = Date().addingTimeInterval(0.25)
        if !RunLoop.current.run(mode: .default, before: beat) { Thread.sleep(until: beat) }
        else if Date() < beat { RunLoop.current.run(until: beat) }
    }
}

/// The match of `query` a finger can reach once there is one, within `timeout`: the last such (the
/// one on top: a menu, sheet or strip that came up over the page sits last in the tree), or the
/// first with `first`, among the matches that also pass `also`. Nil when none is reachable in time.
///
/// A menu, sheet or list that is still coming in has its rows in the tree before a tap can reach
/// them: the first match exists, and a read of `isHittable` at once reads false. CI run 47272060824
/// (2026-12-04): the New Session sheet's Permission Mode menu had its Plan row 0.6 s after the key's
/// tap, not yet reachable, and SegmentedSwitchBandUITests chose among the rows at that one read
/// ("newSession.mode's menu row Plan is not reachable"). Every choice of the reachable match waits
/// here; `tests/web/ios-ui-test-reachable-match-guard.test.ts` fails on one made at once again.
func waitForReachable(_ query: XCUIElementQuery, first: Bool = false, timeout: TimeInterval = 10,
                      also: (XCUIElement) -> Bool = { _ in true }) -> XCUIElement? {
    var found: XCUIElement?
    _ = pollUntil(timeout: timeout) {
        let reachable = query.allElementsBoundByIndex.filter { $0.isHittable && also($0) }
        found = first ? reachable.first : reachable.last
        return found != nil
    }
    return found
}

/// One read of `element`: its snapshot, or nil when it is not there.
///
/// Reading `exists` and then a property is two queries, and an element that went between them fails
/// the test ("Failed to get matching snapshot"): CI run 47119279787, RoutinesUITests' `waitOffScreen`
/// read `exists` true and then the frame of a sheet that had just closed. A poll reads four times a
/// second, so it meets that moment often. Every helper here that reads more than whether the element
/// is there reads it once, through this; `tests/web/ios-ui-test-predicate-wait-guard.test.ts` holds it.
func readOnce(_ element: XCUIElement) -> XCUIElementSnapshot? { try? element.snapshot() }

/// How long a wait for words just typed goes on, one limit for every such wait.
///
/// The simulator can hold the keys back for seconds and then deliver them all: a comment box still
/// read "Is" more than 5 s after 53 characters were sent, and held the whole sentence in the
/// snapshot taken 13 s later (2026-12-30, CI run 52507673243, SessionChangesUITests). A wait with a
/// shorter limit of its own fails there though nothing was lost. It returns the moment the words are in.
let typedWordsTimeout: TimeInterval = 15

/// True once `element` reads `value`, within `timeout`.
///
/// A field's value follows what was typed into it a moment later: `typeText` returns once the keys
/// are sent, and reading `value` right after it read the first letters only on a busy runner
/// (2026-11-16, CI on iOS 26.5: "Ty" for "Typed without voice", "Q" for "Quick question"). A
/// count or a fold state read after a tap lags the same way. Every such read waits here;
/// `tests/web/ios-ui-test-typed-value-guard.test.ts` fails on a typed field read at once again.
func waitForValue(_ element: XCUIElement, _ value: String, timeout: TimeInterval = typedWordsTimeout) -> Bool {
    pollUntil(timeout: timeout) { (readOnce(element)?.value as? String) == value }
}

/// True once `element`'s value contains `text`, within `timeout`: `waitForValue` for a box that
/// holds more than what was typed (a comment box, an editor that already had words).
func waitForValueContaining(_ element: XCUIElement, _ text: String, timeout: TimeInterval = typedWordsTimeout) -> Bool {
    pollUntil(timeout: timeout) { (readOnce(element)?.value as? String)?.contains(text) == true }
}

/// True once `element`'s label passes `check`, within `timeout`.
///
/// An element is in the tree before its words settle: a chat title exists while it still names
/// the chat it is opening, a row while its status line is still coming. Read once right after
/// `waitForExistence`, the label held what was there a moment before (2026-12-08, CI run
/// 48057499129: QuickQuestionRenameUITests read the opened chat's title before it said "CEO",
/// and the failure message, read a moment later, showed "CEO, Idle · Mac"). Every check of a
/// label right after its element appears waits here;
/// `tests/web/ios-ui-test-label-wait-guard.test.ts` fails on one read at once again.
func waitForLabelMatching(_ element: XCUIElement, timeout: TimeInterval = 15, _ check: (String) -> Bool) -> Bool {
    pollUntil(timeout: timeout) { readOnce(element).map { check($0.label) } == true }
}

/// The label of `element` once it reads `expected`, or its last label when it never did within
/// `timeout`: `XCTAssertEqual(settledLabel(e, x), x)` still prints what it read.
func settledLabel(_ element: XCUIElement, _ expected: String, timeout: TimeInterval = 15) -> String {
    var last = ""
    _ = pollUntil(timeout: timeout) {
        last = readOnce(element)?.label ?? last
        return last == expected
    }
    return last
}

/// True once `element` is off the screen, within `timeout`: it no longer exists, or it has no frame.
///
/// A sheet that closed can leave its views in the accessibility tree a while with a frame of
/// {inf, inf, 0, 0}: `exists` still reads true though nothing shows (2026-11-26, CI on iOS 26.6:
/// RoutinesUITests' Edit sheet had closed and its row showed the new task, yet
/// `routines.editor.taskCurrent` existed at {inf, inf} past the 5 s wait). Every check that a
/// sheet closed waits here; `tests/web/ios-sheet-closed-guard.test.ts` fails on an `exists == false`
/// one again.
func waitOffScreen(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
    pollUntil(timeout: timeout) {
        guard let shown = readOnce(element) else { return true }
        return shown.frame.isEmpty
    }
}

/// True once `element` exists and its frame reads the same twice, 0.3 s apart, within `timeout`.
///
/// A row in a drawer that is still sliding in, or a button on a page that is still coming back,
/// is already hittable while it moves; a long press on it is cancelled by the motion and no menu
/// comes (2026-11-16, CI on iOS 26.5: the board row's menu in TaskPageLargeTypeUITests, the chat
/// drawer in ChatPlaceUITests).
@discardableResult
func waitStill(_ element: XCUIElement, timeout: TimeInterval = 5) -> Bool {
    let end = Date().addingTimeInterval(timeout)
    var last: CGRect?
    while Date() < end {
        let now: CGRect? = readOnce(element)?.frame
        if let now, !now.isEmpty, now == last { return true }
        last = now
        // A poll between two reads of the frame, not a wait for the work: the loop ends on the reads.
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    }
    return false
}

extension XCUIElement {
    /// True once the element is there, within `timeout`: it looks at once, and only waits when it is not.
    ///
    /// `waitForExistence` first looks a full second after it is asked, also for an element that has been on screen all
    /// along: the Threads walks alone sat out 940 such seconds in one round of CI logs (2026-12-30). For a page at rest.
    /// Right after a tap that opens a menu, a sheet or the keyboard, `waitForExistence` stays: what comes in is in the
    /// tree before a finger reaches it, and that second is when it settles.
    func isThere(within timeout: TimeInterval) -> Bool { exists || waitForExistence(timeout: timeout) }

    /// Types `text`, then waits until the field shows all of it, as a person sees their words before they press Send.
    ///
    /// `typeText` returns once its key events are sent, and the app takes them in one by one: on a slow machine the tap after
    /// it reached a field that held "F" of "Fetch the docs page instead" (2026-12-27, CI run 52064224695,
    /// PermissionOptionsUITests), and that is what was sent. A secure field shows a dot for each letter, and a field may correct
    /// a word, so as many letters as were typed count too. It only waits: the test's own check says what is wrong when the text never came.
    /// `tests/web/ios-ui-test-typing-guard.test.ts` fails on a tap that comes right after a bare `typeText`.
    func typeWhole(_ text: String, timeout: TimeInterval = typedWordsTimeout) {
        let hint = placeholderValue ?? ""
        typeText(text)
        _ = pollUntil(timeout: timeout) {
            let shown = readOnce(self)?.value as? String ?? ""
            return shown.contains(text) || (shown != hint && shown.count >= text.count)
        }
    }
}

/// How long a finger stays down in a long press, whatever the call site asks for.
///
/// A long press needs the app to see the touch begin, run its recognizer's half second, and only
/// then see the touch end. The press XCUITest sends is timed by the runner; the app's main thread is
/// timed by a loaded simulator. A 1.0 s press on a row that had held still for seconds still lost
/// its menu on CI: it opened the row's chat, opened its session, or did nothing (2026-12-03, runs
/// 46927952175 and 46885800347), with the runner's own timing normal (the event took 1.2 to 1.4 s
/// for a 1.0 s press in three of four failures). A busy spell of the app's main thread about as long
/// as the hold delivers the touch's begin and end together, so the press is a tap, or the menu host
/// is torn down while it is being built. One such spell was seen (2026-12-11, run 48765042525): the
/// menu's items are built when the finger lands, and their symbols' first read from the system
/// catalog held the main thread about five seconds; the app now reads them at launch
/// (`MenuSymbols`). The app's freeze watchdog samples a stall only past 1.5 s at a 2 s tick, so a
/// shorter spell leaves no line in the log. Holding the finger
/// down longer than such a spell gives the recognizer its half second once the thread is free; a
/// menu that is up stays up when the finger lifts, so a longer hold costs time and changes nothing
/// a test asserts.
enum LongPressHold {
    /// The shortest a long press is held, in seconds. Every call site holds at least this long.
    static let minimum: TimeInterval = 2.5

    static func held(_ asked: TimeInterval) -> TimeInterval { max(asked, minimum) }
}

/// A long press that holds still first (`waitStill`) and keeps the finger down for
/// `LongPressHold.held(duration)`. Every long press on an element goes through here;
/// `tests/web/ios-ui-test-long-press-guard.test.ts` fails on a bare one.
///
/// Returns the time the press was sent (taken after the element held still, just before the press;
/// XCTest's own wait for the app to idle comes after it), for a test that explains a press that
/// brought nothing by what the app did from then on.
@discardableResult
func longPress(_ element: XCUIElement, _ duration: TimeInterval = 1.0) -> Date {
    waitStill(element)
    let sentAt = Date()
    element.press(forDuration: LongPressHold.held(duration))
    return sentAt
}

/// A long press on SpringBoard (a Home Screen icon, the Dynamic Island): held exactly as long as
/// asked, after the element holds still. The hold floor is for the app's own rows, whose main thread
/// a loaded simulator slows; SpringBoard's own long press turns into Home Screen editing once the
/// finger stays down about two seconds, so a 2.5 s hold on an icon brought no menu in three tries
/// (2026-12-03, lane B: VoiceQuickActionUITests, "the long-press never produced an icon context
/// menu").
@discardableResult
func springBoardLongPress(_ element: XCUIElement, _ duration: TimeInterval) -> Date {
    waitStill(element)
    let sentAt = Date()
    element.press(forDuration: duration)
    return sentAt
}

/// The same for a point (a spot inside a text, a corner of a view): it has no frame to wait on, and
/// the test that names the point has already put it where it should be.
@discardableResult
func longPress(_ point: XCUICoordinate, _ duration: TimeInterval = 1.0) -> Date {
    let sentAt = Date()
    point.press(forDuration: LongPressHold.held(duration))
    return sentAt
}
