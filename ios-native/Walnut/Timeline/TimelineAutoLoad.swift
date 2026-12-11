import CoreGraphics

/// When a reader's scroll asks for the older page by itself (TimelineCollectionController
/// loadEarlierNearTop). Pure, so the rule is tested without a scroll view.
///
/// 2026-12-11, the field report: in a long session the reader scrolled up, reached the
/// top of what was loaded and nothing more came; only a tap on the row at the very top
/// loaded more. Now the page is asked for while the top is still a screen and a half
/// away, so it is usually there by the time the reader gets to it.
enum TimelineAutoLoad {
    /// How many viewport heights above the visible top the older page is asked for.
    static let leadScreens: CGFloat = 1.5

    /// `distanceFromTop`: how far the visible top is below the content's top.
    /// `scrollingUp`: the finger or its momentum moves toward the top (a reader
    /// heading down again does not ask for what is above them).
    static func shouldLoadEarlier(distanceFromTop: CGFloat, viewportHeight: CGFloat,
                                  scrollingUp: Bool) -> Bool {
        guard scrollingUp, viewportHeight > 0 else { return false }
        return distanceFromTop <= viewportHeight * leadScreens
    }
}
