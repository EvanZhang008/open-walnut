import CoreGraphics

// A size a UI test checks against the 44 pt finger target, as the screen draws it.
//
// An element's frame comes from the accessibility edges in screen points, and a size is the
// difference of two of them, so a control drawn exactly 44 pt can read 43.99999999999994: on CI
// the thread card's Follow up mic failed `>= 44` by that much (2026-11-29, run 46249080823,
// ThreadFollowUpVoiceUITests.testLateWordsStayWithTheThreadTheyWereSpokenInto). The screen draws
// on a grid of 1/3 pt at the finest, so a thousandth of a point is only the subtraction's error;
// a control one pixel short (43.67 pt) still fails.
// `tests/web/ios-ui-test-finger-size-guard.test.ts` keeps every check against 44 pt on this.

/// `points` rounded to a thousandth of a point, the size the screen draws.
func drawnPoints(_ points: CGFloat) -> CGFloat {
    (points * 1000).rounded() / 1000
}
