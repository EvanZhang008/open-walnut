import SwiftUI
import UIKit

extension View {
    /// The tab bar on `tab`'s page, hidden while a drawer is over it. The one way a tab hides it
    /// (`tests/web/ios-tab-bar-one-way.test.ts`), so `TabBarReturn` knows which tab wants it.
    /// `dragged`: asked at each look, a drawer a finger holds part way out, which hides it too.
    func tabBar(hidden: Bool, on tab: MainTabView.Tab, dragged: @escaping @MainActor () -> Bool = { false }) -> some View {
        toolbarVisibility(hidden ? .hidden : .visible, for: .tabBar)
            .onChange(of: hidden, initial: true) { _, hidden in
                TabBarReturn.note(tab, hidden: hidden, dragged: dragged)
            }
    }
}

/// The tab bar's return can be lost: SwiftUI drops a show made while a sheet leaves or the tab
/// changes, and which of the two depends on the iOS version (a notification that closed the New
/// Session draft and went to the Chat tab left no bar there: on iOS 27.2 with the show made after
/// the sheet, on iOS 26.5 with it made before). No timing suits both, so after each tab change the
/// app looks at the bar itself once things stand still, and shows one that is missing.
@MainActor
enum TabBarReturn {
    /// Seconds before each look: the first is past a sheet's or a tab change's own animation.
    nonisolated static let looks: [TimeInterval] = [0.8, 0.8, 1.6]
    private static var hides: [MainTabView.Tab: @MainActor () -> Bool] = [:]

    static func note(_ tab: MainTabView.Tab, hidden: Bool, dragged: @escaping @MainActor () -> Bool) {
        hides[tab] = hidden ? { true } : dragged
    }

    /// `tab` came in front. Ends early when another one does (`task(id:)` cancels it).
    static func watch(_ tab: MainTabView.Tab) async {
        for wait in looks {
            // Behind a sheet nobody sees the bar, and a show made as the sheet leaves is what gets
            // lost: the look waits until nothing is over the app.
            repeat {
                do { try await Task.sleep(for: .seconds(wait)) } catch { return }
            } while PresentationLowering.current() != .show
            if hides[tab]?() != true { showIfMissing() }
        }
    }

    private static func showIfMissing() {
        guard let tabs = controller(under: PresentationLowering.root()),
              tabs.isTabBarHidden || tabs.tabBar.isHidden else { return }
        AppLog.info("nav", "the tab bar stayed hidden: shown again", [
            "controller": String(tabs.isTabBarHidden), "bar": String(tabs.tabBar.isHidden),
        ])
        tabs.setTabBarHidden(false, animated: true)
        tabs.tabBar.isHidden = false
    }

    private static func controller(under root: UIViewController?) -> UITabBarController? {
        guard let root else { return nil }
        if let tabs = root as? UITabBarController { return tabs }
        for child in root.children {
            if let tabs = controller(under: child) { return tabs }
        }
        return nil
    }
}
