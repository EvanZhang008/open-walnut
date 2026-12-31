import SwiftUI
import UIKit

/// The UIKit timeline: a UICollectionView over pre-measured immutable rows.
///
/// Main-thread cost model (the whole point of the engine):
///  - applying a snapshot = height-array arithmetic (O(rows) additions, ~µs)
///    + visible-cell attach (O(1) per visible cell) — batched and budgeted by
///    TimelineApplyBudgeter, ledgered by MainWork;
///  - steady-state streaming = a TimelineDiff whose reloads touch ONLY the
///    live-tail rows: history cells are never reconfigured mid-stream;
///  - scrolling = cell reuse against pre-built NSAttributedStrings (glyph
///    layout for the incoming cell only).
///
/// Bottom-pin: same sticky-intent model as ScrollBottomTracking (unpin >200pt,
/// repin <40pt, only during user-driven scroll phases, suppressed while
/// geometry is frozen). The KeyboardRepinMachine stays OUTSIDE (behavior
/// layer, wired by the SwiftUI page); this controller only exposes
/// `scrollToBottom()` and the intent callbacks.
final class TimelineCollectionController: UIViewController {
    // Wiring from the host (set before viewDidLoad).
    var isPinned: () -> Bool = { true }
    var setPinned: (Bool) -> Void = { _ in }
    /// How far the end is under the viewport, told on every scroll (`SendKeepsPlace`).
    var noteEndGap: (CGFloat) -> Void = { _ in }
    var geometryFrozen: () -> Bool = { false }
    var onAction: (TimelineRowAction) -> Void = { _ in }
    /// Fired when the layout width first becomes known / changes (rotation):
    /// the host re-submits its input so rows re-measure at the new width.
    var onWidthChange: (CGFloat) -> Void = { _ in }
    private var lastReportedWidth: CGFloat = 0
    /// Fired when the preferred content size category changes while the timeline
    /// is on screen. Its own signal, not a width change: text size moves every
    /// measured height and no width at all, so nothing in the layout pass fires.
    var onTextSizeChange: () -> Void = {}
    /// Pull-to-refresh (SwiftUI `.refreshable` can't reach a hosted
    /// UICollectionView, so the refresh control lives here).
    var onRefresh: (() async -> Void)?
    /// The session page whose open ends when this timeline first shows rows (`SessionOpenClock`).
    var openClockSession: String?
    private var toldOpenClock = false
    private var refreshControl: UIRefreshControl?

    /// The page's input box for a thread's card, and the one open now (`TimelineCardField`).
    var cardField: TimelineCardField.Make?
    var openField: TimelineCardField?
    /// The boxes he left, while they may hold words (`carryLeftWords`).
    var leftFields: [(target: TimelineCardFoot, rowID: String)] = []
    /// The one lines of what he is through with, and what goes into one next (`foldDue`).
    private(set) var folds = TimelineCardFold.Kept()
    var foldTimer: Task<Void, Never>?
    /// The conversation drawn: a box he types in is one card's of it, and goes with it.
    var cardScope: String? {
        didSet {
            guard cardScope != oldValue, oldValue != nil else { return }
            if isViewLoaded { closeCardField() }
            leftFields = []
        }
    }

    private(set) var rows: [TimelineRow] = []
    let layout = TimelineLayout()
    private(set) var collectionView: UICollectionView!
    private let budgeter = TimelineApplyBudgeter()
    private var appliedGeneration = 0

    private static let unpinThreshold: CGFloat = 200
    static let repinThreshold: CGFloat = 40
    /// Suppress intent sampling briefly around programmatic scrolls (mirror of
    /// the SwiftUI pages' programmaticGeometryFrozen).
    private var programmaticFreezeUntil: CFTimeInterval = 0

    /// The user's finger (or its momentum) currently owns the scroll position.
    /// Programmatic scrolls never set these flags, so this is the authoritative
    /// "a human is scrolling" signal — every follow/pin action must yield to it.
    var userScrollActive: Bool {
        if let scrollActiveForTesting { return scrollActiveForTesting }
        guard let collectionView else { return false }
        return collectionView.isTracking || collectionView.isDragging
            || collectionView.isDecelerating
    }
    /// WalnutTests seam: a finger on the screen (UIKit's tracking cannot be faked).
    var scrollActiveForTesting: Bool?
    /// The row count when the reader's scroll last asked for the older page: one ask per
    /// page, asked again once the rows change (the page landed, or the row went away).
    private var loadEarlierAskedAtCount: Int?
    /// The offset the last scroll callback saw: which way the reader is going.
    private var lastScrollY: CGFloat = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: layout)
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        collectionView.backgroundColor = .clear
        // No tint of its own here, although the timeline is a chat: a tint on this view is paid
        // by the text views under it on every streaming delta (the storm gate's worst batch
        // 42.9 -> 53.4 ms, `TimelineTextView`). The chat's grey is set where it is drawn: a
        // text view's selection (`TimelineTextView`), a rich card's web view
        // (`TimelineRichHTMLCell`), a hosted cell's SwiftUI palette (`.walnutPalette(.chat)`).
        collectionView.alwaysBounceVertical = true
        // .onDrag, not .interactive: with the composer + tab bar behind the
        // keyboard, "drag all the way down past the keyboard edge" was the
        // ONLY way out — a plain scroll or a tap on the transcript left the
        // keyboard up covering the tab bar (dogfood R17). Scroll = dismiss,
        // like Messages' transcript.
        collectionView.keyboardDismissMode = .onDrag
        collectionView.contentInsetAdjustmentBehavior = .always
        // Tap anywhere on the transcript also dismisses. Non-cancelling so
        // cell taps (links, code copy, bubbles) still land.
        let tapAway = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tapAway.cancelsTouchesInView = false
        tapAway.delegate = self
        collectionView.addGestureRecognizer(tapAway)
        collectionView.dataSource = self
        collectionView.delegate = self
        collectionView.register(TimelineTextCell.self,
                                forCellWithReuseIdentifier: TimelineTextCell.reuseID)
        collectionView.register(TimelineUserBubbleCell.self,
                                forCellWithReuseIdentifier: TimelineUserBubbleCell.reuseID)
        collectionView.register(TimelineCodeCell.self,
                                forCellWithReuseIdentifier: TimelineCodeCell.reuseID)
        // Rich rows get TWO pools over one class: a card and an island differ
        // in whether their web view may run JavaScript, and that is fixed at
        // web-view creation, so the pools must not mix.
        collectionView.register(TimelineRichHTMLCell.self,
                                forCellWithReuseIdentifier: TimelineRichHTMLCell.contentReuseID)
        collectionView.register(TimelineRichHTMLCell.self,
                                forCellWithReuseIdentifier: TimelineRichHTMLCell.islandReuseID)
        // A subclass, not the bare cell: chip rows expand their hit target into the
        // inter-row gap, which only the cell can accept (see `TimelineHostedRowCell`).
        collectionView.register(TimelineHostedRowCell.self,
                                forCellWithReuseIdentifier: TimelineHostedCell.reuseID)
        view.addSubview(collectionView)
        // The hosted cells adopt a new text size on their own, immediately; the
        // ROWS' heights come from the actor's arithmetic and only move when
        // something asks for a rebuild. Registering here is that ask.
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
            (controller: TimelineCollectionController, _) in
            controller.onTextSizeChange()
        }
        if onRefresh != nil {
            let control = UIRefreshControl()
            control.addTarget(self, action: #selector(refreshPulled), for: .valueChanged)
            collectionView.refreshControl = control
            refreshControl = control
        }
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        view.window?.endEditing(true)
        tapAnswer(at: tap.location(in: collectionView))
    }

    @objc private func refreshPulled() {
        guard let onRefresh else { refreshControl?.endRefreshing(); return }
        Task { @MainActor [weak self] in
            await onRefresh()
            self?.refreshControl?.endRefreshing()
        }
    }

    /// Content width rows must be measured at (0 until the view has laid out).
    /// The list is made at the size a view starts with, not the page's: rows measured at that
    /// would be measured again, and the page's first update would use up its first build.
    var contentWidth: CGFloat { lastReportedWidth > 0 ? collectionView.bounds.width : 0 }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let width = collectionView.bounds.width
        if width > 0, width != lastReportedWidth {
            lastReportedWidth = width
            onWidthChange(width)
        }
        repinAfterGeometryChange()
        pinCodeHeaders()
        // The keyboard or a taller composer moves the end without a scroll.
        noteEndGap(distanceFromBottom())
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        // The insets are consumed in the layout pass this schedules; the check
        // itself runs from viewDidLayoutSubviews, where adjustedContentInset is
        // already the new one.
        view.setNeedsLayout()
    }

    /// A PINNED timeline must stay pinned when the geometry moves underneath it.
    ///
    /// Field bug: reopening the same conversation from the drawer landed ~50pt
    /// (one tab-bar height) short of the bottom. The drawer hides the tab bar and
    /// restores it on dismiss, which moves the bottom safe-area inset, and the
    /// bottom pin is an OFFSET, not a constraint — nothing recomputed it because
    /// no snapshot was applied (same conversation, same rows) and the store's
    /// select() early-returns on the same id, so no scroll signal fired either.
    /// The scroll position is this controller's own business, so the repin
    /// belongs here rather than in a store that has to guess when geometry moved.
    ///
    /// Only reacts to an actual change, and yields to the two owners that
    /// outrank it: a live gesture, and a frozen (keyboard-driven) geometry, whose
    /// own repin machine drives the pin through the transition.
    private func repinAfterGeometryChange() {
        guard isViewLoaded, let cv = collectionView else { return }
        let geometry = PinGeometry(bottomInset: cv.adjustedContentInset.bottom,
                                   topInset: cv.adjustedContentInset.top,
                                   height: cv.bounds.height)
        defer { lastPinGeometry = geometry }
        guard let previous = lastPinGeometry, geometry != previous else { return }
        guard !rows.isEmpty, isPinned(), !typesOnCard, !userScrollActive, !geometryFrozen() else { return }
        pinToBottom(animated: false)
    }

    /// Everything the pinned offset is computed from, except contentSize (which
    /// only ever moves through `apply`, and that path pins already).
    private struct PinGeometry: Equatable {
        let bottomInset: CGFloat
        let topInset: CGFloat
        let height: CGFloat
    }

    /// The geometry the pin was last evaluated against. nil until the first
    /// layout, so the first pass only records — first paint pins through apply.
    private var lastPinGeometry: PinGeometry?

    // MARK: - Snapshot application

    /// Apply a freshly built snapshot. Small diffs go through targeted batch
    /// updates (streaming steady state: only live-tail cells reconfigure);
    /// large diffs (first paint, giant reconcile) fill progressively through
    /// the budgeter so no single main-thread batch exceeds its budget.
    func apply(_ snapshot: TimelineSnapshot) {
        guard isViewLoaded else { return }
        guard snapshot.generation > appliedGeneration else { return } // stale build
        appliedGeneration = snapshot.generation
        folds = snapshot.folds
        defer { foldDue() }

        let diff = TimelineDiff.compute(old: rows, new: snapshot.rows)
        if diff.isEmpty { return }
        // History readers get anchored to the row they are looking at BEFORE
        // any mutation — a structural reloadData / head trim must not move
        // their viewport. Intent is re-read LIVE at every application point
        // below (never captured once): a multi-batch progressive fill outlives
        // any flag captured here, and the user can unpin mid-fill.
        // A row the reader just opened or closed holds its place on screen, also
        // for a reader pinned to the bottom (following the bottom pushed the
        // heading they tapped off the top while the card grew under it).
        let toggled = takeToggleAnchor(for: snapshot)
        let anchor = toggled ?? (isPinned() && !typesOnCard ? nil : captureAnchor())
        let holdsRow = toggled != nil
        // While a finger or its momentum owns the scroll: the row at the top of the
        // screen and where it sits in the content, pinned or not (see followOrRestore).
        let gestureRow = userScrollActive ? topVisibleRow() : nil

        // Never in slices while the reader scrolls: an older page landing mid-flick would
        // first leave only its own rows on screen (the reader's rows come in a later
        // slice), and the offset clamps to that short list. One batch is O(visible) too.
        // Nor a session page's first rows, nor rows that only came above the ones shown (the
        // page's end was drawn first): slices start at the top, and a frame drawn between two
        // would show the middle of the conversation, not its end.
        let onlyAbove = diff.deletes.isEmpty && diff.inserts.last?.0 == diff.inserts.count - 1
        // Nor while he types on a card: a slice without that card would close its box.
        let atOnce = rows.isEmpty ? openClockSession != nil : onlyAbove || openField != nil
        if !atOnce, rows.isEmpty || (diff.changeCount > TimelineApplyBudgeter.sliceRows && !userScrollActive) {
            // Progressive fill: budgeted slices, reloadData per batch (cheap:
            // prefix sums + visible attach; off-screen rows cost nothing).
            budgeter.apply(snapshot: snapshot) { [weak self] slice, isFinal in
                guard let self else { return }
                if slice.startIndex == 0 {
                    self.rows = Array(slice)
                } else {
                    self.rows.append(contentsOf: slice)
                }
                if slice.startIndex == 0 && slice.isEmpty { self.rows = [] }
                self.layOutRows()
                TimelineRichHTMLCell.offerDocuments(of: self.collectionView.visibleCells)
                self.collectionView.reloadData()
                self.layout.invalidateLayout()
                self.followOrRestore(anchor: anchor, holdsRow: holdsRow, gestureRow: gestureRow)
                if isFinal {
                    self.showAsked()
                    self.tellOpenClock()
                }
            }
        } else {
            // Targeted update — one tracked batch, touched cells only.
            // Abandon any in-flight progressive fill FIRST (its remaining
            // slices landing after this apply would desync the data source).
            budgeter.invalidate()
            MainWork.track("timeline.diff", count: diff.changeCount) {
                let greys = diff.inserts.isEmpty && diff.deletes.isEmpty
                    && diff.reloads.contains { rows[$0.0].card.map { !$0.greyed } == true && $0.1.card?.greyed == true }
                rows = snapshot.rows
                layOutRows()
                if diff.deletes.isEmpty && diff.inserts.isEmpty {
                    // Reload-only tick (the streaming steady state): update
                    // touched visible cells in place — no reloadData, so text
                    // selection and cell state on unrelated rows survive.
                    for (index, row) in diff.reloads {
                        if let cell = collectionView.cellForItem(at: IndexPath(item: index, section: 0)) {
                            configure(cell: cell, row: row)
                        }
                    }
                    layout.invalidateLayout()
                    // A card he acknowledged greys as one, where it stands.
                    if greys, !UIAccessibility.isReduceMotionEnabled {
                        UIView.animate(withDuration: OrgAckStayMotion.fadeSeconds) { self.collectionView.layoutIfNeeded() }
                    }
                } else {
                    // Structure changed. Deliberately NOT performBatchUpdates:
                    // our layout is a deterministic height array, animations
                    // are disabled anyway, and the batch-update count
                    // reconciliation is a whole class of hard crashes when
                    // applies outpace layout passes (storm conditions).
                    // reloadData costs O(visible) here — prepare() is prefix
                    // sums; only visible cells re-attach. A rich document
                    // follows its row into whichever cell UIKit hands it
                    // (TimelineRichHTMLCell.offerDocuments): a reply's rows
                    // change ids when it settles, and its card must not reload.
                    TimelineRichHTMLCell.offerDocuments(of: collectionView.visibleCells)
                    collectionView.reloadData()
                    layout.invalidateLayout()
                }
                followOrRestore(anchor: anchor, holdsRow: holdsRow, gestureRow: gestureRow)
            }
            showAsked()
            tellOpenClock()
        }
    }

    /// The list's first rows only: an open ends with them, and a later fill is no open.
    private func tellOpenClock() {
        guard !toldOpenClock, !rows.isEmpty, let session = openClockSession else { return }
        toldOpenClock = true
        SessionOpenClock.shared.rowsApplied(session, count: rows.count)
    }

    /// Post-mutation scroll policy — the ONE place a snapshot apply may move
    /// the viewport. A pinned reader follows the bottom; an unpinned reader
    /// stays glued to the row they were reading (bottom-anchoring an unpinned
    /// viewport was the build-37 field bug). Never fights an active gesture.
    private func followOrRestore(anchor: ViewportAnchor?, holdsRow: Bool = false,
                                 gestureRow: (id: String, minY: CGFloat)? = nil) {
        collectionView.layoutIfNeeded()
        placeCardField()
        carryLeftWords()
        // Rows added under a reader move the end away without a scroll: the gap is told here too.
        defer { noteEndGap(distanceFromBottom()) }
        // A live gesture (finger down OR deceleration) owns the position in
        // BOTH branches. Restoring the anchor mid-deceleration is not benign:
        // setContentOffset kills the momentum, so a reader flicking back
        // toward the bottom got their flick cancelled by every ~8Hz apply and
        // could never reach the repin zone. Appends land below the viewport,
        // so skipping the restore during a gesture doesn't visibly shift rows.
        // Rows put ABOVE the reader do: an older page that lands while they
        // scroll up (it loads by itself near the top) pushes what they read
        // down by its whole height. Only then is the anchor restored mid-gesture.
        // Moved by exactly what was put above it and never clamped, so a bounce at the
        // top or a pull to refresh is left alone (nothing above moved: no shift). A
        // reader still pinned is no longer at the bottom once a page lands above them.
        if userScrollActive {
            if let gestureRow, let i = rows.firstIndex(where: { $0.id == gestureRow.id }),
               let minY = layout.rowMinY(i), abs(minY - gestureRow.minY) > 0.5 {
                let cv = collectionView!
                cv.contentOffset = CGPoint(x: cv.contentOffset.x, y: cv.contentOffset.y + minY - gestureRow.minY)
                // Still at the end (the page's older rows landed under a resting finger): pinned.
                if isPinned() && minY > gestureRow.minY && distanceFromBottom() > Self.repinThreshold { setPinned(false) }
            }
            return
        }
        if holdsRow, let anchor {
            restoreAnchor(anchor)
            revealOpened()
            // Reading the card they opened, no longer the bottom: the next apply
            // must not pin it away. Scrolling back down repins as usual.
            if isPinned() && distanceFromBottom() > Self.repinThreshold { setPinned(false) }
        } else if isPinned(), !typesOnCard {
            pinToBottom(animated: false)
        } else if let anchor {
            restoreAnchor(anchor)
        }
    }

    // MARK: - Opening a row in place

    /// The row the reader asked to open or close, until the snapshot that does it
    /// lands (or the request goes stale: the build is async, and a row that never
    /// changes must not hold a later apply).
    private var pendingToggle: (rowID: String, until: CFTimeInterval)?
    private static let toggleHoldSeconds: CFTimeInterval = 2

    /// The anchor for the apply that opens or closes the tapped row: that row,
    /// where it sits on screen now. Nil while the row is unchanged in `snapshot`
    /// (an apply between the tap and its rebuild, a streaming tick).
    private func takeToggleAnchor(for snapshot: TimelineSnapshot) -> ViewportAnchor? {
        guard let pending = pendingToggle else { return nil }
        guard CACurrentMediaTime() <= pending.until,
              let old = rows.firstIndex(where: { $0.id == pending.rowID }),
              let new = snapshot.rows.first(where: { $0.id == pending.rowID }) else {
            pendingToggle = nil
            return nil
        }
        guard new.revision != rows[old].revision || new.height != rows[old].height else { return nil }
        pendingToggle = nil
        let opened = TimelineOpenReveal.openedCount(rowID: pending.rowID, old: rows.map(\.id),
                                                    new: snapshot.rows.map(\.id))
        pendingReveal = opened > 0 ? (pending.rowID, opened) : nil
        guard let cv = collectionView, let minY = layout.rowMinY(old) else { return nil }
        // The opening message's "Show more" sits UNDER the words it opens: they stay where they
        // are and grow down, so the reader goes on from the line they were at.
        let words = TimelineRowBuilder.openingTextID(pending.rowID)
        if let was = rows.firstIndex(where: { $0.id == words }), let now = snapshot.rows.first(where: { $0.id == words }),
           now.height > rows[was].height, let top = layout.rowMinY(was) {
            return ViewportAnchor(candidates: [.init(rowID: words, offsetDelta: cv.contentOffset.y - top)])
        }
        return ViewportAnchor(candidates: [.init(rowID: pending.rowID, offsetDelta: cv.contentOffset.y - minY)])
    }

    /// The row just opened and how many rows it laid out under it, for `revealOpened`.
    private var pendingReveal: (rowID: String, count: Int)?

    /// Bring what the tapped row opened into view (`TimelineOpenReveal`).
    private func revealOpened() {
        guard let reveal = pendingReveal else { return }
        pendingReveal = nil
        guard let cv = collectionView, let at = rows.firstIndex(where: { $0.id == reveal.rowID }),
              at + reveal.count < rows.count,
              let top = layout.rowMinY(at), let lastTop = layout.rowMinY(at + reveal.count) else { return }
        let inset = cv.adjustedContentInset
        let target = TimelineOpenReveal.offset(
            current: cv.contentOffset.y, viewportHeight: cv.bounds.height, topInset: inset.top,
            bottomInset: inset.bottom, blockMinY: top, blockMaxY: lastTop + rows[at + reveal.count].height,
            maxOffset: max(-inset.top, cv.contentSize.height + inset.bottom - cv.bounds.height))
        guard target != cv.contentOffset.y else { return }
        UIView.animate(withDuration: 0.25) {
            cv.setContentOffset(CGPoint(x: cv.contentOffset.x, y: target), animated: false)
        }
    }

    func distanceFromBottom() -> CGFloat {
        max(0, collectionView.contentSize.height + collectionView.adjustedContentInset.bottom
            - collectionView.bounds.maxY)
    }

    // MARK: - Viewport anchoring (unpinned readers)

    /// Identity of the rows on screen, from the viewport top down, each with how
    /// far the offset sits into it. Row ids are stable across snapshot
    /// generations, so this survives structural changes that shift indices
    /// (head trim, giant reconcile). Restore uses the FIRST that still exists:
    /// a prepended page can renew the top row's id (a folded run whose first
    /// calls were on that page is keyed by its new first call), and with only
    /// that row to go by, the reader landed on the start of the page instead.
    struct ViewportAnchor {
        struct Candidate {
            let rowID: String
            let offsetDelta: CGFloat
        }
        let candidates: [Candidate]
    }

    private static let maxAnchorCandidates = 8

    private func captureAnchor() -> ViewportAnchor? {
        guard let cv = collectionView, !rows.isEmpty else { return nil }
        // The card he types in stays where it is, whatever comes above it.
        if let row = cardFieldInSight() { return ViewportAnchor(candidates: [.init(rowID: row.id, offsetDelta: cv.contentOffset.y - row.minY)]) }
        let y = cv.contentOffset.y + cv.adjustedContentInset.top
        guard var i = layout.rowIndex(at: max(0, y)), i < rows.count else { return nil }
        // Never the Load earlier row: it is at the top before AND after the page
        // lands, so anchoring on it showed the start of the new page, and the
        // reader lost the message they were on. The row below it is that message.
        if case .loadEarlier = rows[i].content, i + 1 < rows.count { i += 1 }
        let viewportBottom = cv.contentOffset.y + cv.bounds.height
        var candidates: [ViewportAnchor.Candidate] = []
        var j = i
        while j < rows.count, candidates.count < Self.maxAnchorCandidates,
              let minY = layout.rowMinY(j), j == i || minY < viewportBottom {
            candidates.append(.init(rowID: rows[j].id, offsetDelta: cv.contentOffset.y - minY))
            j += 1
        }
        return candidates.isEmpty ? nil : ViewportAnchor(candidates: candidates)
    }

    /// Reposition so the first anchor row still present sits where it was.
    /// None present (trimmed / mid-progressive-fill prefix): leave the clamped
    /// offset; the final slice of a fill restores it once the rows land.
    /// The first row at or below the visible top (never the Load earlier row) and its
    /// place in the content.
    private func topVisibleRow() -> (id: String, minY: CGFloat)? {
        guard let cv = collectionView, !rows.isEmpty else { return nil }
        let y = cv.contentOffset.y + cv.adjustedContentInset.top
        guard var i = layout.rowIndex(at: max(0, y)), i < rows.count else { return nil }
        if case .loadEarlier = rows[i].content, i + 1 < rows.count { i += 1 }
        guard let minY = layout.rowMinY(i) else { return nil }
        return (rows[i].id, minY)
    }

    /// Where the offset goes so the first anchor row still present sits where it
    /// was, clamped to the content; nil when none of them is present.
    private func anchorTarget(_ anchor: ViewportAnchor) -> CGFloat? {
        guard let cv = collectionView else { return nil }
        for candidate in anchor.candidates {
            guard let i = rows.firstIndex(where: { $0.id == candidate.rowID }),
                  let minY = layout.rowMinY(i) else { continue }
            let minOffset = -cv.adjustedContentInset.top
            let maxOffset = max(minOffset, cv.contentSize.height - cv.bounds.height
                                + cv.adjustedContentInset.bottom)
            return min(max(minY + candidate.offsetDelta, minOffset), maxOffset)
        }
        // All of it went into a line: that line stands at the top.
        for candidate in anchor.candidates {
            guard let line = folds.hid[candidate.rowID], let i = rows.firstIndex(where: { $0.id == line }), let minY = layout.rowMinY(i) else { continue }
            let top = -cv.adjustedContentInset.top
            return min(max(minY + top - layout.topInset, top), max(top, cv.contentSize.height - cv.bounds.height + cv.adjustedContentInset.bottom))
        }
        return nil
    }

    private func restoreAnchor(_ anchor: ViewportAnchor) {
        guard let cv = collectionView else { return }
        guard let target = anchorTarget(anchor) else {
            // Anchor row not landed yet (mid-progressive-fill prefix). Kill
            // any in-flight AUTOMATIC animated adjustment anyway: when the
            // first fill slice shrinks contentSize below the reader's offset,
            // UIKit clamps via an ANIMATED UIScrollViewScrollAnimation that
            // keeps advancing frames across run-loop turns — left alive, it
            // drags the offset away after the fill finishes. An unanimated
            // set of the current offset cancels it.
            cv.setContentOffset(cv.contentOffset, animated: false)
            return
        }
        // ALWAYS set, no epsilon short-circuit: even a no-op-looking set must
        // run to cancel the automatic animated clamp described above (skipping
        // it when cur == target left the animation alive → offset drift).
        cv.setContentOffset(CGPoint(x: 0, y: target), animated: false)
    }

    // MARK: - A message asked for

    private var asked: (messageID: String, then: () -> Void)?
    /// The message a line was opened for: once.
    private var openedFor: String?

    /// Brings a message in sight, under the top edge, and marks it a moment: now, or with the rows that hold it.
    func show(messageID: String, then: @escaping () -> Void) {
        asked = (messageID, then)
        showAsked()
    }

    private func showAsked() {
        // It stands in a closed line: that opens first.
        if let to = asked, let line = folds.hid.first(where: { messageID(fromRowID: $0.key) == to.messageID })?.value, openedFor != to.messageID {
            openedFor = to.messageID
            return onAction(.toggleExpanded(rowID: line))
        }
        guard isViewLoaded, let cv = collectionView, let to = asked,
              let i = rows.firstIndex(where: { messageID(fromRowID: $0.id) == to.messageID }), let minY = layout.rowMinY(i) else { return }
        asked = nil
        openedFor = nil
        // He reads it, no longer the end.
        programmaticFreezeUntil = CACurrentMediaTime() + 0.25
        setPinned(false)
        let top = -cv.adjustedContentInset.top
        let end = max(top, cv.contentSize.height - cv.bounds.height + cv.adjustedContentInset.bottom)
        cv.setContentOffset(CGPoint(x: 0, y: min(max(minY + top - 12, top), end)), animated: false)
        cv.layoutIfNeeded()
        if let cell = cv.cellForItem(at: IndexPath(item: i, section: 0)) {
            let mark = UIView(frame: cell.bounds)
            mark.backgroundColor = Theme.Chat.accentColor.withAlphaComponent(0.16)
            mark.layer.cornerRadius = Theme.Radius.md
            mark.isUserInteractionEnabled = false
            cell.addSubview(mark)
            UIView.animate(withDuration: 0.5, delay: 1.2) { mark.alpha = 0 } completion: { _ in mark.removeFromSuperview() }
            UIAccessibility.post(notification: .layoutChanged, argument: cell)
        }
        to.then()
    }

    // MARK: - Bottom pin

    /// Programmatic scroll to the newest row. Freezes intent sampling for
    /// 250ms so this move can't masquerade as a user drag and clear the
    /// sticky bottom intent (mirror of the SwiftUI scrollToBottom).
    ///
    /// Also RE-ESTABLISHES pinned intent: SwiftUI's `scrollTo(edge:.bottom)`
    /// re-associated ScrollPosition with the bottom edge, after which content
    /// growth followed automatically — the UIKit equivalent of that follow is
    /// the pinned flag. Every product signal already implies bottom intent
    /// (send sets it; streaming re-assert and reconcile guard on it).
    func scrollToBottom(animated: Bool = false) {
        guard isViewLoaded else { return }
        programmaticFreezeUntil = CACurrentMediaTime() + 0.25
        if !isPinned(), !typesOnCard { setPinned(true) }
        pinToBottom(animated: animated)
    }

    private func pinToBottom(animated: Bool) {
        let target = max(
            -collectionView.adjustedContentInset.top,
            collectionView.contentSize.height - collectionView.bounds.height
                + collectionView.adjustedContentInset.bottom
        )
        // Deliberately NOT extending programmaticFreezeUntil here. This runs
        // per apply (~8Hz while streaming) — extending a 250ms freeze from it
        // kept intent sampling frozen for the WHOLE stream, so a reader's
        // upward drag could never unpin and every apply yanked them back to
        // the bottom (build-37 field bug). The freeze is not needed for
        // correctness either: this scroll's own didScroll is already excluded
        // by updateIntent's isTracking/isDecelerating gate (programmatic
        // scrolls never set those), and followOrRestore never calls this
        // while a user gesture owns the scroll position.
        collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: animated)
    }

    fileprivate func updateIntent() {
        // User-driven phases only (mirror of onScrollPhaseChange gating).
        guard collectionView.isTracking || collectionView.isDecelerating else { return }
        // Keyboard transitions own geometry outright (inset jitter mid-
        // animation produces false distances) — same rule as the SwiftUI
        // ScrollBottomTracking.
        guard !geometryFrozen() else { return }
        // The programmatic freeze only guards against a scrollToBottom's own
        // momentum masquerading as user intent. A physical finger on the
        // screen (isTracking) can never be programmatic, so it must sample
        // through the freeze — dropping those samples is what deadlocked the
        // unpin on device (streaming re-asserts every ~700ms chained 250ms
        // freeze windows, so a reader's drag was discarded and every apply
        // yanked them back to the bottom). Deceleration samples still honor
        // the freeze: a programmatic scroll can land mid-flick.
        guard collectionView.isTracking
            || CACurrentMediaTime() >= programmaticFreezeUntil else { return }
        let distance = distanceFromBottom()
        let want: Bool
        if distance > Self.unpinThreshold {
            want = false
        } else if distance < Self.repinThreshold {
            want = !typesOnCard
        } else {
            return // hysteresis band: keep current intent
        }
        guard isPinned() != want else { return }
        setPinned(want)
    }

    // MARK: - Cell configuration

    func configure(cell: UICollectionViewCell, row: TimelineRow) {
        // The field stands over its card's foot: that row waits under it, unseen and out of touch.
        defer { cell.contentView.isHidden = openField?.rowID == row.id }
        let contentWidth = TimelineCardLook.width(of: row, page: self.contentWidth)
        switch row.content {
        case .text(let text):
            (cell as? TimelineTextCell)?.configure(text: text, delegate: self, fills: row.card?.light != nil)
        case .userBubble(let text, let size, let failed, let pending, let added, let reactions):
            (cell as? TimelineUserBubbleCell)?.configure(
                text: text, textSize: size, failed: failed, pending: pending,
                messageID: messageID(fromRowID: row.id), added: added, reactions: reactions, delegate: self
            )
        case .code(let block):
            (cell as? TimelineCodeCell)?.configure(block, delegate: self)
        case .richHTML(let html, let key, let streaming):
            // The cell is told the width the ROW was measured at, not left to
            // read its own bounds: the builder's height lookup keys on this
            // number, and a height banked under any other one is never read.
            (cell as? TimelineRichHTMLCell)?.configureContent(
                html: html, key: key, streaming: streaming, rowID: row.id,
                contentWidth: TimelineMetrics.richContentWidth(contentWidth), delegate: self
            )
        case .richIsland(let html, let key, let complete):
            (cell as? TimelineRichHTMLCell)?.configureIsland(
                html: html, key: key, complete: complete, rowID: row.id,
                contentWidth: TimelineMetrics.richContentWidth(contentWidth), delegate: self
            )
        default:
            TimelineHostedCell.configure(cell, row: row, delegate: self)
        }
    }

    /// Row ids are "<messageID>#<block>"; actions need the message id.
    private func messageID(fromRowID id: String) -> String {
        TimelineRow.messageID(fromRowID: id)
    }

    private func reuseID(for row: TimelineRow) -> String {
        switch row.content {
        case .text: return TimelineTextCell.reuseID
        case .userBubble: return TimelineUserBubbleCell.reuseID
        case .code: return TimelineCodeCell.reuseID
        case .richHTML: return TimelineRichHTMLCell.contentReuseID
        case .richIsland: return TimelineRichHTMLCell.islandReuseID
        default: return TimelineHostedCell.reuseID
        }
    }
}

// MARK: - Data source / delegate

extension TimelineCollectionController: UICollectionViewDataSource, UICollectionViewDelegate {
    func collectionView(_ collectionView: UICollectionView,
                        numberOfItemsInSection section: Int) -> Int {
        rows.count
    }

    func collectionView(_ collectionView: UICollectionView,
                        cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
        let row = rows[indexPath.item]
        let cell = collectionView.dequeueReusableCell(
            withReuseIdentifier: reuseID(for: row), for: indexPath)
        // A ROW OWNS ITS PIXELS. Every cell here is laid out at a height the actor
        // decided, and a cell whose content wants more room cannot scroll or
        // self-size — so without this it paints straight over the next row, and a
        // UICollectionViewCell's contentView does not clip by default.
        //
        // It is the rich cell that makes this load-bearing rather than defensive:
        // its document is deliberately laid out at its OWN measured height, never
        // the row's (a web view's contentSize can never be shorter than its frame,
        // so a document sized to the row would just confirm whatever the row
        // guessed), and `report` then grows it immediately instead of waiting for
        // the rebuild. Measured: a card that reported 312pt inside a 78pt row drew
        // 240pt over the paragraph BELOW IT IN THE SAME REPLY, which looked like
        // the following message covering part of the text. Clipping keeps the
        // honest measurement frame and takes away only the dishonest painting: the
        // worst case becomes a card cut short for the one round trip its row needs
        // to catch up, instead of two rows of ink on top of each other.
        // Not his bubble: it never reports a height of its own, and an emoji on it hangs into the gap under the row.
        cell.contentView.clipsToBounds = !(cell is TimelineUserBubbleCell)
        configure(cell: cell, row: row)
        return cell
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        updateIntent()
        noteEndGap(distanceFromBottom())
        pinCodeHeaders()
        loadEarlierNearTop()
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { foldDue() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) { if !decelerate { foldDue() } }

    /// A reader scrolling up loads the older page by themselves, before they reach the
    /// top, as a chat does: the Load earlier row stays for a tap (and is the retry after
    /// a failure, which never re-asks by itself).
    private func loadEarlierNearTop() {
        guard let cv = collectionView else { return }
        let y = cv.contentOffset.y
        defer { lastScrollY = y }
        guard userScrollActive, let first = rows.first else { return }
        if let asked = loadEarlierAskedAtCount, asked == rows.count { return }
        loadEarlierAskedAtCount = nil
        guard case .loadEarlier(.ready) = first.content else { return }
        let fromTop = y + cv.adjustedContentInset.top
        guard TimelineAutoLoad.shouldLoadEarlier(distanceFromTop: fromTop,
                                                 viewportHeight: cv.bounds.height,
                                                 scrollingUp: y < lastScrollY)
        else { return }
        loadEarlierAskedAtCount = rows.count
        onAction(.loadEarlier)
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell,
                        forItemAt indexPath: IndexPath) {
        if let code = cell as? TimelineCodeCell { pinHeader(of: code) }
        watchCard(cell, at: indexPath)
    }

    func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        OrgHadOnScreen.shared.leaves(ObjectIdentifier(cell))
    }

    /// A long code block keeps its header (Copy, Wrap) on screen while the
    /// reader is in its middle, as the web header sticks.
    func pinCodeHeaders() {
        guard let collectionView else { return }
        for case let code as TimelineCodeCell in collectionView.visibleCells { pinHeader(of: code) }
    }

    private func pinHeader(of cell: TimelineCodeCell) {
        let top = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
        cell.pinHeader(visibleTop: top - cell.frame.minY)
    }
}

extension TimelineCollectionController: TimelineCellActionDelegate {
    func timelineCell(didRequest action: TimelineRowAction) {
        switch action {
        case .openURL(let url):
            // A task mention (walnut-task://) opens the task in the app. Server-side
            // file links (walnut-file:// or a bare absolute path in a markdown link)
            // open the in-app preview, not Safari. A letter id (walnut-letter://)
            // opens that letter in a sheet over the timeline.
            if let letterID = LetterMentionLink.letterID(from: url) {
                onAction(.openLetter(id: letterID))
            } else if let threadID = ThreadMentionLink.threadID(from: url) {
                // A thread id (walnut-thread://): its task's Threads, at the card (ThreadLinkOpener).
                ThreadLinkOpener.shared.open(threadID)
            } else if let taskID = TaskMentionLink.taskID(from: url) {
                onAction(.openTask(id: taskID))
            } else if let ref = FilePreviewLink.reference(from: url) {
                onAction(.previewFile(ref: ref))
            } else {
                UIApplication.shared.open(url)
            }
        case .card(.write(let foot, let speaks)):
            writeInCard(foot, speaks: speaks)
        case .toggleExpanded(let rowID):
            pendingToggle = (rowID, CACurrentMediaTime() + Self.toggleHoldSeconds)
            onAction(action)
        default:
            onAction(action)
        }
    }
}
