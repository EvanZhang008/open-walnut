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
        + picked

    /// The symbols a menu picks at run time, every value each picker can give.
    private static let picked: [String] = {
        let watch = [true, false].map(BoardWatchItem.systemImage(watched:))
        let pin = [true, false].map(PinTierPolicy.menuIcon(pinned:))
        let session = BoardModel.SessionAffordance.allCases.map(\.menuIcon)
        return watch + pin + [BoardBackgroundItem.systemImage] + session
    }()

    /// The images read, held for the life of the app so nothing can let them go cold again.
    nonisolated(unsafe) private static var held: [UIImage] = []

    /// Reads every name on a background queue; the app never waits for it. User-initiated: on a
    /// loaded device it has to be done before his first long press, and it takes a few ms.
    static func warm() {
        let names = Self.names
        DispatchQueue.global(qos: .userInitiated).async {
            let images = names.compactMap { UIImage(systemName: $0) }
            DispatchQueue.main.async { held = images }
        }
    }
}
