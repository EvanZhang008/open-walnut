import SwiftUI

/// The Threads list draws again only when what its page gives it changed, or what it reads itself (its
/// stores, its state, its environment). A page over it is drawn again for reasons of its own: the chat's
/// page on every frame the keyboard moves, and each time the whole list was worked out anew (2026-12-29:
/// one scroll that took the keyboard down came a second late in all on his phone; the list was worked out
/// 20 times for it, 2 without the keyboard). Each page wraps it in `.equatable()`.
/// tests/web/ios-thread-card-equatable-guard.test.ts fails on a stored property left out of both.
extension OrgThreadsView: Equatable {
    /// Never compared (the guard reads this list): bindings, which SwiftUI follows by itself, and the
    /// sheet's way out, the same for as long as the sheet is up.
    static let handedThrough = ["revealedAt", "cover", "onClose"]

    static func == (a: Self, b: Self) -> Bool {
        a.store === b.store && a.name == b.name && a.sessionId == b.sessionId && a.focus == b.focus
            && a.nodeShown == b.nodeShown && a.flightPlaces === b.flightPlaces && a.pending == b.pending
            && a.foldMemoryKey == b.foldMemoryKey && a.lit == b.lit && a.topAt == b.topAt
            && a.visit === b.visit && a.readingCard === b.readingCard && (a.onClose == nil) == (b.onClose == nil)
    }
}
