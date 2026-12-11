import UIKit

/// The symbols the app's long-press menus show, loaded once off the main thread at launch.
///
/// A long-press menu's items are built when the finger lands, on the main thread, and SwiftUI looks
/// each item's symbol up in the system's symbol catalog right then. The first lookup of a symbol
/// reads it from that catalog; on a loaded device that read held the main thread about five seconds
/// (2026-12-11, CI run 48765042525, a Director row in the Chat drawer: the main thread sat in
/// CoreUI's asset lookup from the press on). A main thread held for the whole press cannot run the
/// long press's half-second timer before the finger lifts, so the press ends as a tap: the row's
/// chat opened instead of its menu. Read here first, the press finds them warm.
///
/// `tests/web/ios-menu-symbols-warm-guard.test.ts` fails on a menu symbol missing from `names`.
enum MenuSymbols {
    static let names: [String] = [
        "archivebox",
        "arrow.clockwise",
        "arrow.triangle.2.circlepath",
        "arrow.up.circle",
        "arrow.uturn.backward.circle",
        "bubble.left",
        "checkmark",
        "checkmark.circle.fill",
        "circle",
        "doc.on.doc",
        "eye.slash",
        "info.circle",
        "lock",
        "pencil",
        "person.badge.minus",
        "person.badge.plus",
        "pin",
        "pin.slash",
        "safari",
        "slider.horizontal.3",
        "trash",
        "xmark",
    ]
        + [true, false].map(BoardWatchItem.systemImage(watched:))
        + [true, false].map(PinTierPolicy.menuIcon(pinned:))
        + [BoardBackgroundItem.systemImage]
        + [BoardModel.SessionAffordance.open, .start, .unknown].map(\.menuIcon)

    /// Loads every name on a background queue; the app never waits for it.
    static func warm() {
        let names = Self.names
        DispatchQueue.global(qos: .utility).async {
            for name in names { _ = UIImage(systemName: name) }
        }
    }
}
