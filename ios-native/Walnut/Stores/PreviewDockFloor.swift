import SwiftUI
import UIKit

/// A FLOOR is a bar that holds the bottom edge of a page: a composer, the voice
/// mode bar. The file-preview seat sits on the highest floor of the page in front,
/// and on the tab bar when that page has none.
///
/// ## Why the seat asks UIKit which floors are on screen (2026-12-05)
///
/// The seat hung in the middle of a VP's Threads page, over a card. That page is
/// pushed over the VP's chat and has no composer, yet the seat still cleared one:
/// the surface in front (`FilePreviewDock.activeComposerSurface`) was still the
/// chat's, because only a page WITH a composer ever names a surface, and a surface
/// that measured a composer once keeps that height. So every page pushed over a
/// chat on the Chat tab hung the seat a composer's height up, while the same page
/// opened from the Tasks tab (no composer under it) was right.
///
/// Naming one more surface per page fixes one page. What was missing is a fact no
/// SwiftUI callback gives: is this composer's view on screen right now. UIKit knows
/// it exactly. A page a `NavigationStack` pushed over and a tab a `TabView` is not
/// showing both have their views taken OUT of the window, and `didMoveToWindow` is
/// called for it. So each floor carries a probe view, and a floor whose probe is
/// not in the window is not under the seat, whatever was registered or remembered
/// for it. No page has to say anything for this to hold, which is what covers the
/// pages nobody has written yet.
struct DockFloorSighting: Equatable {
    /// The key its height is reported under (`FilePreviewDock.reportComposer`).
    let key: String
    let surface: ComposerSurfaceID
    /// Its view is in the window.
    let inWindow: Bool
    /// The tab that was selected when its view entered the window (`.unattached`
    /// when nobody had said yet): the tab it is on.
    var tab: ComposerSurfaceID = .unattached
}

/// A floor's view, as the dock sees it. A protocol so `PreviewDockFloorTests` can
/// drive the rule with no window.
@MainActor
protocol DockFloorProbing: AnyObject {
    var floorSighting: DockFloorSighting { get }
}

enum DockFloorRule {
    enum Verdict: Equatable {
        /// No floor is on screen: nothing holds the bottom edge of the page in
        /// front, and the seat sits on the tab bar.
        case nothing
        /// The floors on screen the seat has to clear. `placed` is false when none
        /// of them belongs to the surface in front: see `verdict`.
        case floors(keys: [String], placed: Bool)
    }

    /// `surface` is the one in front (`FilePreviewDock.activeComposerSurface`), `tab`
    /// the selected tab's own.
    ///
    /// A floor on screen that belongs to `surface` is what the seat clears. When
    /// there is none, a floor on screen that entered the window under the selected
    /// tab still is: the surface in front can lag or be wrong (a page's claim
    /// arrives a moment after its view, or outlives a page that is gone), and a
    /// floor that is on screen is cleared rather than sat on (too high is cosmetic,
    /// on the send key ate a draft: `ComposerClearance`). A floor of ANOTHER tab
    /// never counts, in the window or not: its view stays there while the tab view
    /// crosses to the next tab, and the seat is not to wait for that.
    static func verdict(
        _ sightings: [DockFloorSighting], surface: ComposerSurfaceID, tab: ComposerSurfaceID = .unattached
    ) -> Verdict {
        let shown = sightings.filter(\.inWindow)
        let here = shown.filter {
            surface == .unattached || $0.surface == .unattached || $0.surface == surface
        }
        let counted = here.isEmpty ? shown.filter { $0.tab == tab || $0.tab == .unattached } : here
        guard !counted.isEmpty else { return .nothing }
        var keys: [String] = []
        for sighting in counted where !keys.contains(sighting.key) {
            keys.append(sighting.key)
        }
        return .floors(keys: keys, placed: !here.isEmpty)
    }
}

/// The floors that exist, held weakly: a page that is gone takes its floor with it,
/// with no "I left" to send and none to lose.
@MainActor
struct DockFloors {
    private struct Entry {
        weak var probe: (any DockFloorProbing)?
    }

    private var entries: [Entry] = []
    /// A floor has been tracked in this process. Until then there is nothing to go
    /// by (a DEBUG harness root, a unit test of the registry) and the dock keeps to
    /// what was registered.
    private(set) var everTracked = false

    mutating func track(_ probe: any DockFloorProbing) {
        entries.removeAll { $0.probe == nil }
        everTracked = true
        guard !entries.contains(where: { $0.probe === probe }) else { return }
        entries.append(Entry(probe: probe))
    }

    /// nil until a floor was ever tracked.
    var sightings: [DockFloorSighting]? {
        guard everTracked else { return nil }
        return entries.compactMap { $0.probe?.floorSighting }
    }
}

/// The view that knows whether its floor is on screen. It draws nothing and takes
/// no touch.
final class DockFloorProbeView: UIView, DockFloorProbing {
    var key = ""
    var surface = ComposerSurfaceID.unattached
    /// A composer is a floor even at no height (a first layout pass, a backgrounding
    /// snapshot): the seat then hides until its height is known. A bar that is often
    /// empty (a row shown only while there is something to say) is a floor only
    /// while it has a height.
    var countsWhenEmpty = true
    weak var dock: FilePreviewDock? {
        didSet { if window != nil, dock !== oldValue { noteTab() } }
    }
    private var wasEmpty = true
    /// The tab selected when this view entered the window.
    private var tab = ComposerSurfaceID.unattached

    private var isEmpty: Bool { bounds.height < 0.5 }

    var floorSighting: DockFloorSighting {
        DockFloorSighting(
            key: key, surface: surface, inWindow: window != nil && (countsWhenEmpty || !isEmpty), tab: tab)
    }

    private func noteTab() {
        tab = dock?.composerSurfaceBase ?? .unattached
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { noteTab() }
        dock?.floorWindowChanged()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard isEmpty != wasEmpty else { return }
        wasEmpty = isEmpty
        if !countsWhenEmpty { dock?.floorWindowChanged() }
    }
}

/// Put behind a floor (`.background`): it follows the floor into and out of the
/// window. `ComposerBar` carries one beside its own height report; any other floor
/// uses `previewDockFloor`.
struct DockFloorProbe: UIViewRepresentable {
    let key: String
    let surface: ComposerSurfaceID
    var countsWhenEmpty = true
    /// Optional for the roots that inject no dock (DEBUG harnesses, test hosts).
    @Environment(FilePreviewDock.self) private var dock: FilePreviewDock?

    func makeUIView(context: Context) -> DockFloorProbeView {
        let view = DockFloorProbeView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: DockFloorProbeView, context: Context) {
        // A composer's key moves under it (the chat's follows `ChatStore.activeID`);
        // the height it reports moves with it, and that report tells the reader.
        view.key = key
        view.surface = surface
        view.countsWhenEmpty = countsWhenEmpty
        guard view.dock !== dock else { return }
        view.dock = dock
        guard let dock else { return }
        dock.trackFloor(view)
        // A dock that arrives after the view is already in the window: no window
        // change will follow to say so. After this update, never inside it.
        DispatchQueue.main.async { [weak dock] in dock?.floorWindowChanged() }
    }
}

extension View {
    /// "This bar holds the bottom edge of its page": the preview seat sits above it
    /// while it is on screen, and forgets it the moment it is not.
    ///
    /// For a floor that is not a `ComposerBar` (which reports for itself). A new bar
    /// at the bottom of a page the seat can be seen over needs this, or the seat is
    /// drawn on top of it: `PreviewDockFloorGuardTests` lists every such bar.
    func previewDockFloor(key: String, surface: ComposerSurfaceID = .unattached) -> some View {
        modifier(PreviewDockFloorModifier(key: key, surface: surface))
    }
}

private struct PreviewDockFloorModifier: ViewModifier {
    let key: String
    let surface: ComposerSurfaceID

    @Environment(FilePreviewDock.self) private var dock: FilePreviewDock?
    @Environment(\.scenePhase) private var scenePhase
    @State private var height: CGFloat = 0

    func body(content: Content) -> some View {
        content
            // Always there, so the bar is known from its first frame; while the bar
            // draws nothing the probe itself says it is no floor.
            .background(DockFloorProbe(key: key, surface: surface, countsWhenEmpty: false))
            // After the layout pass, like the composer's own report.
            .onGeometryChange(for: CGFloat.self) { $0.size.height.rounded() } action: { measured in
                height = measured
                dock?.reportComposer(key: key, surface: surface, height: measured > 0 ? measured : nil)
            }
            // Said again on each appear, as the composer does: the dock remembers a
            // few heights only, and a bar whose height never changes says it once.
            .onAppear {
                if height > 0 { dock?.reportComposer(key: key, surface: surface, height: height) }
            }
            // Believed only while the app is active, as the composer's is: a
            // backgrounding runs it for bars that never left.
            .onDisappear {
                if scenePhase == .active { dock?.reportComposer(key: key, height: nil) }
            }
    }
}
