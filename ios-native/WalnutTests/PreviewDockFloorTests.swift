import XCTest
@testable import Walnut

/// The seat of a collapsed preview clears only a floor (a composer, the voice bar)
/// that is ON SCREEN (`DockFloorSighting`).
///
/// 2026-12-05: on the Chat tab, a VP's Threads page pushed over the VP's chat left
/// the seat hanging a composer's height above the tab bar, over a thread card. The
/// page has no composer; the chat under it does, and the dock kept clearing it.
@MainActor
final class PreviewDockFloorTests: XCTestCase {

    /// A floor with no window: the test says whether its view is on screen.
    private final class Floor: DockFloorProbing {
        let key: String
        let surface: ComposerSurfaceID
        var inWindow: Bool
        /// The tab that was selected when it came on screen.
        let tab: ComposerSurfaceID

        init(_ key: String, _ surface: ComposerSurfaceID, inWindow: Bool, tab: ComposerSurfaceID) {
            self.key = key
            self.surface = surface
            self.inWindow = inWindow
            self.tab = tab
        }

        var floorSighting: DockFloorSighting {
            DockFloorSighting(key: key, surface: surface, inWindow: inWindow, tab: tab)
        }
    }

    private let chat = ComposerSurfaceID.chatTab
    private let session = ComposerSurfaceID.session("s1")

    /// The dock holds floors weakly (a page that is gone takes its floor with it), so
    /// a test keeps the ones it means to stay: here, until the case ends.
    private var kept: [AnyObject] = []

    override func tearDown() {
        kept = []
        super.tearDown()
    }

    private func floor(
        _ key: String, _ surface: ComposerSurfaceID, inWindow: Bool = true, tab: ComposerSurfaceID = .chatTab
    ) -> Floor {
        let floor = Floor(key, surface, inWindow: inWindow, tab: tab)
        kept.append(floor)
        return floor
    }

    /// A dock on the Chat tab whose chat composer measured 120 pt.
    private func dockOnChat() -> (FilePreviewDock, Floor) {
        let dock = FilePreviewDock()
        dock.setComposerSurfaceBase(chat)
        let floor = floor("chat:main", chat)
        dock.trackFloor(floor)
        dock.reportComposer(key: floor.key, surface: chat, height: 120)
        return (dock, floor)
    }

    private func set(_ floor: Floor, inWindow: Bool, on dock: FilePreviewDock) {
        floor.inWindow = inWindow
        dock.floorWindowChanged()
    }

    // MARK: - The reported bug and its class

    func testAComposerUnderAPushedPageIsNotCleared() {
        let (dock, floor) = dockOnChat()
        XCTAssertEqual(dock.composerClearance, .measured(120))

        // A page with no composer is pushed over the chat: the chat's view leaves the
        // window. Nothing is retracted and no surface is named, as in the app.
        set(floor, inWindow: false, on: dock)
        XCTAssertEqual(dock.composerClearance, .noComposer,
                       "the seat cleared a composer that is under a pushed page")
        XCTAssertEqual(FilePreviewDockBar.bottomClearance(composer: dock.composerClearance),
                       FilePreviewDockBar.tabBarHeight + FilePreviewDockBar.gap)

        // Back: the composer is on screen again and is cleared at once.
        set(floor, inWindow: true, on: dock)
        XCTAssertEqual(dock.composerClearance, .measured(120))
    }

    /// The same page over a session's chat, whose claim is still the surface in front
    /// (a release that was refused, or one that never came).
    func testAClaimedSurfaceWhoseComposerIsCoveredIsNotCleared() {
        let (dock, chatFloor) = dockOnChat()
        _ = dock.claimComposerSurface(session)
        let floor = floor("session:s1", session)
        dock.trackFloor(floor)
        dock.reportComposer(key: floor.key, surface: session, height: 150)
        set(chatFloor, inWindow: false, on: dock)
        XCTAssertEqual(dock.composerClearance, .measured(150))

        set(floor, inWindow: false, on: dock)
        XCTAssertEqual(dock.activeComposerSurface, session)
        XCTAssertEqual(dock.composerClearance, .noComposer)
    }

    /// A page that is gone takes its floor with it: a claim that leaked (its page was
    /// destroyed while the release was refused) no longer holds the seat up.
    func testAFloorThatNoLongerExistsIsNotCleared() {
        let (dock, chatFloor) = dockOnChat()
        dock.setComposerSurfaceBase(.tab("tasks"))
        set(chatFloor, inWindow: false, on: dock)
        _ = dock.claimComposerSurface(session)
        var floor: Floor? = Floor("session:s1", session, inWindow: true, tab: .tab("tasks"))
        dock.trackFloor(floor!)
        dock.reportComposer(key: "session:s1", surface: session, height: 150)
        dock.floorWindowChanged()
        XCTAssertEqual(dock.composerClearance, .measured(150))

        floor = nil
        dock.floorWindowChanged()
        XCTAssertEqual(dock.activeComposerSurface, session, "the claim leaked, as it can")
        XCTAssertEqual(dock.composerClearance, .noComposer)
    }

    // MARK: - What replaced the composer is cleared by its own height

    func testTheVoiceBarIsClearedByItsOwnHeightNotTheComposersItReplaced() {
        let dock = FilePreviewDock()
        dock.setComposerSurfaceBase(chat)
        _ = dock.claimComposerSurface(session)
        let composer = floor("session:s1", session)
        dock.trackFloor(composer)
        dock.reportComposer(key: composer.key, surface: session, height: 150)

        // Voice mode: the voice bar takes the composer's place.
        let voice = floor("voice:s1", session)
        dock.trackFloor(voice)
        dock.reportComposer(key: voice.key, surface: session, height: 210)
        set(composer, inWindow: false, on: dock)
        XCTAssertEqual(dock.composerClearance, .measured(210))

        // And back.
        set(composer, inWindow: true, on: dock)
        set(voice, inWindow: false, on: dock)
        XCTAssertEqual(dock.composerClearance, .measured(150))
    }

    // MARK: - Never onto a floor that is on screen

    /// The surface in front is wrong (a claim whose page is gone, or one that has not
    /// arrived yet), and a composer is on screen under the seat: it is cleared, not sat on (too high
    /// is cosmetic; on the send key ate a draft).
    func testAFloorOfTheTabIsClearedWhenTheSurfaceInFrontIsAStaleClaim() {
        let (dock, _) = dockOnChat()
        _ = dock.claimComposerSurface(session)
        XCTAssertEqual(dock.activeComposerSurface, session)
        XCTAssertEqual(dock.composerClearance, .measured(120))
    }

    /// A floor of ANOTHER tab never counts while its view is still in the window (it
    /// is, while the tab view crosses to the next tab): the seat does not wait for it.
    func testAnotherTabsFloorNeverCountsEvenInTheWindow() {
        let (dock, _) = dockOnChat()
        dock.setComposerSurfaceBase(.tab("settings"))
        XCTAssertEqual(dock.composerClearance, .noComposer)
    }

    func testAFloorOnScreenWithNoHeightYetHidesTheSeat() {
        let dock = FilePreviewDock()
        dock.setComposerSurfaceBase(chat)
        dock.trackFloor(floor("chat:main", chat))
        dock.floorWindowChanged()
        XCTAssertEqual(dock.composerClearance, .unknownHeight)
        XCTAssertFalse(FilePreviewDockBar.isVisible(hasSeat: true, keyboardUp: false, composer: dock.composerClearance))
    }

    /// The composer of a tab that is not shown stays out of the window: its tab's
    /// remembered height is not what another tab is cleared by.
    func testATabWithNoFloorSitsOnTheTabBar() {
        let (dock, floor) = dockOnChat()
        set(floor, inWindow: false, on: dock)
        dock.setComposerSurfaceBase(.tab("notes"))
        XCTAssertEqual(dock.composerClearance, .noComposer)
    }

    // MARK: - The rule on its own

    func testTheRulePrefersTheFloorsOfTheSurfaceInFront() {
        let notes = ComposerSurfaceID.tab("notes")
        let sightings = [
            DockFloorSighting(key: "a", surface: chat, inWindow: true, tab: chat),
            DockFloorSighting(key: "b", surface: session, inWindow: true, tab: chat),
            DockFloorSighting(key: "c", surface: session, inWindow: false, tab: chat),
            DockFloorSighting(key: "d", surface: .unattached, inWindow: true, tab: notes),
        ]
        XCTAssertEqual(DockFloorRule.verdict(sightings, surface: session, tab: chat), .floors(keys: ["b", "d"], placed: true))
        XCTAssertEqual(DockFloorRule.verdict(sightings, surface: notes, tab: notes), .floors(keys: ["d"], placed: true))
        XCTAssertEqual(DockFloorRule.verdict(sightings, surface: .unattached), .floors(keys: ["a", "b", "d"], placed: true))
        // No floor of the surface in front: one that came on screen under the selected tab counts,
        // another tab's never, though its view is still in the window.
        let three = Array(sightings.prefix(3))
        XCTAssertEqual(DockFloorRule.verdict(three, surface: notes, tab: notes), .nothing)
        XCTAssertEqual(DockFloorRule.verdict(three, surface: .session("gone"), tab: chat),
                       .floors(keys: ["a", "b"], placed: false))
        XCTAssertEqual(DockFloorRule.verdict([sightings[2]], surface: chat, tab: chat), .nothing)
        XCTAssertEqual(DockFloorRule.verdict([], surface: session), .nothing)
        // A floor that came on screen before any tab was named counts on whichever is selected.
        let early = [DockFloorSighting(key: "e", surface: session, inWindow: true)]
        XCTAssertEqual(DockFloorRule.verdict(early, surface: chat, tab: chat), .floors(keys: ["e"], placed: false))
    }

    /// With no floor ever tracked (a harness root, the registry's own tests) the
    /// registry answers alone, as before.
    func testWithNoFloorTrackedTheRegistryAnswers() {
        let dock = FilePreviewDock()
        dock.setComposerSurfaceBase(chat)
        dock.reportComposer(key: "chat:main", surface: chat, height: 120)
        XCTAssertEqual(dock.composerClearance, .measured(120))
    }

    /// The probe view itself: out of a window it reads as off screen, and each move
    /// tells the dock.
    func testTheProbeViewFollowsItsWindow() {
        let dock = FilePreviewDock()
        let probe = DockFloorProbeView()
        probe.key = "chat:main"
        probe.surface = chat
        probe.dock = dock
        dock.trackFloor(probe)
        XCTAssertFalse(probe.floorSighting.inWindow)

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        kept.append(window)
        let before = dock.floorEpoch
        window.addSubview(probe)
        XCTAssertTrue(probe.floorSighting.inWindow)
        XCTAssertGreaterThan(dock.floorEpoch, before)

        let attached = dock.floorEpoch
        probe.removeFromSuperview()
        XCTAssertFalse(probe.floorSighting.inWindow)
        XCTAssertGreaterThan(dock.floorEpoch, attached)
    }

    /// A bar that is often empty (`previewDockFloor`: a notice row, the voice search
    /// row) is a floor only while it has a height; a composer is one at no height too.
    func testAnEmptyBarIsNoFloorUntilItHasAHeight() {
        let dock = FilePreviewDock()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        kept.append(window)
        let row = DockFloorProbeView(frame: .zero)
        row.key = "notice"
        row.countsWhenEmpty = false
        row.dock = dock
        dock.trackFloor(row)
        window.addSubview(row)
        XCTAssertFalse(row.floorSighting.inWindow, "an empty row counted as a floor")
        dock.setComposerSurfaceBase(.tab("settings"))
        XCTAssertEqual(dock.composerClearance, .noComposer)

        let before = dock.floorEpoch
        row.frame = CGRect(x: 0, y: 0, width: 100, height: 40)
        row.layoutIfNeeded()
        XCTAssertTrue(row.floorSighting.inWindow)
        XCTAssertGreaterThan(dock.floorEpoch, before, "the dock was not told the row now shows")
        XCTAssertEqual(dock.composerClearance, .unknownHeight, "a bar on screen with no height yet: the seat hides")
        dock.reportComposer(key: "notice", height: 40)
        XCTAssertEqual(dock.composerClearance, .measured(40))

        let composer = DockFloorProbeView(frame: .zero)
        window.addSubview(composer)
        XCTAssertTrue(composer.floorSighting.inWindow, "a composer at no height is still a floor")
    }
}
