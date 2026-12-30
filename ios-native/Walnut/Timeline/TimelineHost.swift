import SwiftUI
import UIKit

/// SwiftUI shell around the UIKit timeline. This is the ONLY point where the
/// store's observable fields are read: `updateUIViewController` runs whenever
/// any read field changes, snapshots a plain TimelineInput and ships it to
/// the background layout actor. SwiftUI's own diff over this view is O(1) —
/// the representable has no child view tree to diff, which is the structural
/// fix (data change can no longer trigger a full-tree AttributeGraph pass).
///
/// The pinned-to-bottom intent model, KeyboardRepinMachine and the freeze
/// forensics all stay OUTSIDE this type: the page composes them exactly as it
/// did around the old ScrollView (they are behavior, not rendering).
struct TimelineHost: UIViewControllerRepresentable {
    /// Snapshot of the store's timeline state — the page's body builds this
    /// from whatever store it owns (SessionConversationStore / ChatStore).
    var messages: [ChatMessage]
    var streaming: Bool
    var liveText: String
    var liveTextTruncated: Bool
    /// Reasoning the agent emitted during the current (or just-finished) turn,
    /// accumulated by the stores' shared `LiveAgentActivity`. Defaulted, unlike
    /// `scope` below: an omitted reasoning region renders nothing, while an
    /// omitted scope renders the WRONG conversation.
    var liveThinking: String = ""
    /// Every tool call the in-flight turn has made, unfolded (see
    /// `TimelineInput.liveTools`). Defaulted like `liveThinking`: an omitted list
    /// renders no tool rows.
    var liveTools: [LiveToolCall] = []
    var activity: String?
    /// Which conversation these messages belong to. NOT optional and NOT
    /// defaulted on purpose: one host instance serves every conversation the
    /// user switches between (nothing keys it by conversation), so the scope is
    /// the only thing that makes two conversations' rows distinguishable — see
    /// `TimelineScope`. Pass `TimelineScope.draft` when there is no conversation
    /// yet.
    var scope: String
    var showLoadEarlier: Bool = false
    var loadEarlierState: TimelineLoadEarlierState = .ready
    var fromStart = true
    /// Where each banked message is in its life (see
    /// `TimelineInput.queuedMessageStates`). Defaulted: a surface with no queue
    /// passes nothing and renders exactly as before.
    var queuedMessageStates: [String: QueuedSend.Status] = [:]
    /// See `TimelineInput.afterLiveMessageIDs`.
    var afterLiveMessageIDs: Set<String> = []
    /// See `TimelineInput.showWalnutAdditions`. Defaulted off: a surface that does
    /// not pass it hides what Walnut added behind the bubble's long-press item.
    var showWalnutAdditions: Bool = false
    /// Main's or a lead's chat: replies show the tasks they are about (`TimelineInput`).
    var showMessageAbout: Bool = false
    /// See `TimelineInput.showHiddenLines`. Defaulted off.
    var showHiddenLines: Bool = false
    /// See `TimelineInput.listHidden`. No default: every chat that hosts a timeline says it.
    var listHidden: Bool
    /// See `TimelineInput.readAloud`.
    var readAloud: [String] = []
    /// See `TimelineInput.cards`, and the input box the page draws in one of them.
    var cards: TimelineCards? = nil
    var cardField: TimelineCardField.Make? = nil
    /// Bumped by the store when a layout-shifting mutation should re-assert
    /// the pinned bottom (send, turn-end, streaming re-assert).
    var scrollToBottomSignal: Int
    /// The message to bring in sight, once per jump, and the word that it is.
    var show: TimelineShow? = nil
    var onShown: () -> Void = {}
    /// Sticky user intent — same closures the ScrollBottomTracking modifier
    /// consumed (reads/writes the store's @ObservationIgnored bottomPinned).
    var isPinned: () -> Bool
    /// The session page whose open this timeline's first rows end (`SessionOpenClock`); nil off one.
    var openClockSession: String? = nil
    var setPinned: (Bool) -> Void
    /// The store's `endGap` (`SendKeepsPlace`); a host without one tells nobody.
    var noteEndGap: (CGFloat) -> Void = { _ in }
    /// Keyboard / programmatic geometry freeze from the page (repin machine).
    var geometryFrozen: () -> Bool
    /// Row-level user actions (retry / discard / load-earlier / image tap).
    var onAction: (TimelineRowAction) -> Void
    /// Pull-to-refresh handler (nil = no refresh control). Captured at make
    /// time — a UIRefreshControl can't be added conditionally later.
    var onRefresh: (() async -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> TimelineCollectionController {
        let controller = TimelineCollectionController()
        let coordinator = context.coordinator
        coordinator.controller = controller
        controller.isPinned = isPinned
        controller.setPinned = setPinned
        controller.noteEndGap = noteEndGap
        controller.geometryFrozen = geometryFrozen
        controller.onAction = { [weak coordinator] action in
            coordinator?.handle(action)
        }
        controller.onWidthChange = { [weak coordinator] _ in
            coordinator?.laidOut()
        }
        // A Dynamic Type change moves every measured height and changes NO width,
        // so the layout pass never fires for it and nothing else would ever ask for
        // a rebuild — which is why a live text-size change used to leave the
        // transcript's heights behind while its cells grew (rows overlapping,
        // labels sliced). `resubmit()` re-stamps the category from the controller's
        // own traits and the actor invalidates on it.
        controller.onTextSizeChange = { [weak coordinator] in
            coordinator?.resubmit()
        }
        controller.onRefresh = onRefresh
        return controller
    }

    func updateUIViewController(_ controller: TimelineCollectionController, context: Context) {
        let coordinator = context.coordinator
        // Closures capture the CURRENT store; refresh them on every update.
        controller.isPinned = isPinned
        controller.setPinned = setPinned
        controller.noteEndGap = noteEndGap
        controller.geometryFrozen = geometryFrozen
        controller.openClockSession = openClockSession
        coordinator.onAction = onAction
        controller.cardField = cardField
        controller.cardScope = scope
        coordinator.latestInput = TimelineInput(
            messages: messages,
            streaming: streaming,
            liveText: liveText,
            liveTextTruncated: liveTextTruncated,
            liveThinking: liveThinking,
            liveTools: liveTools,
            activity: activity,
            showLoadEarlier: showLoadEarlier,
            loadEarlierState: loadEarlierState,
            fromStart: fromStart,
            width: 0, // stamped in resubmit()
            expandedRowIDs: coordinator.expandedRowIDs,
            queuedMessageStates: queuedMessageStates,
            afterLiveMessageIDs: afterLiveMessageIDs,
            scope: TimelineScope.sanitize(scope),
            showWalnutAdditions: showWalnutAdditions,
            showMessageAbout: showMessageAbout,
            showHiddenLines: showHiddenLines,
            listHidden: listHidden,
            readAloud: readAloud,
            cards: cards
        )
        coordinator.resubmit()
        if scrollToBottomSignal != coordinator.lastScrollSignal {
            coordinator.lastScrollSignal = scrollToBottomSignal
            controller.scrollToBottom(animated: false)
        }
        if let show, show != coordinator.lastShow {
            coordinator.lastShow = show
            controller.show(messageID: show.messageID, then: onShown)
        }
    }

    @MainActor
    final class Coordinator {
        weak var controller: TimelineCollectionController?
        var latestInput: TimelineInput?
        var lastScrollSignal = 0
        var lastShow: TimelineShow?
        var expandedRowIDs: Set<String> = []
        var onAction: (TimelineRowAction) -> Void = { _ in }
        /// Chosen at the first build: a session page takes the layout made ahead for it.
        private(set) var actor: TimelineLayoutActor?
        /// The rows that layout made, until the page's first layout pass draws them.
        private var ready: TimelineWarmLayouts.Ready?
        /// What it found laid out ahead, for the open's log line (`SessionOpenClock.laidOut`).
        private var found = "none"
        private var islandObserver: NSObjectProtocol?
        private var mentionsObserver: NSObjectProtocol?
        /// Each code block's own Wrap lives in `CodeWrapMemory`, by this timeline's
        /// scope: it outlives the timeline, so a conversation opened again shows
        /// every block as it was left.
        var codeWrap: CodeWrapMemory = .shared
        /// A New chat's Wrap (`TimelineScope.draft`, one scope every draft shares) stays
        /// with this timeline, and moves to the conversation's own scope when the draft
        /// becomes one (`wrappedCodeKeys(scope:)`).
        private var draftWrapped: Set<String> = []
        private var lastScope: String?

        /// The keys wrapped in `scope`, carrying a draft's over when it became a conversation.
        func wrappedCodeKeys(scope: String) -> Set<String> {
            if let lastScope, lastScope == TimelineScope.draft, scope != lastScope {
                for key in draftWrapped { codeWrap.set(key, scope: scope, wrapped: true) }
                draftWrapped = []
            }
            lastScope = scope
            return scope == TimelineScope.draft ? draftWrapped : codeWrap.keys(scope: scope)
        }

        init() {
            // An island's result strip is part of its row's height, and it comes and
            // goes without the transcript changing (the page reported, the user sent
            // or dismissed it): re-bank that island's rows and rebuild.
            islandObserver = NotificationCenter.default.addObserver(
                forName: IslandStateStore.resultChanged, object: nil, queue: .main
            ) { [weak self] note in
                guard let islandKey = note.userInfo?["islandKey"] as? String else { return }
                MainActor.assumeIsolated {
                    RichHTMLHeightCache.shared.markDocumentChanged(key: islandKey)
                    self?.resubmit()
                }
            }
            // A task the transcript mentions was renamed, created or removed (or the
            // task list just arrived): the mention's text changes with no message
            // changing, so nothing else would ask for a rebuild. The actor drops its
            // memo on the new version.
            mentionsObserver = NotificationCenter.default.addObserver(
                forName: TaskMentionResolver.didChange, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.resubmit() }
            }
        }

        deinit {
            if let islandObserver { NotificationCenter.default.removeObserver(islandObserver) }
            if let mentionsObserver { NotificationCenter.default.removeObserver(mentionsObserver) }
        }

        /// The list has its width: a page laid out ahead draws its rows in this same layout pass,
        /// its first frame, with no trip to the actor and back.
        /// 2026-12-24, build 347 on the phone: the rows were in memory and laid out, and still
        /// came 226 ms after the page appeared: each way of the trip waited for the main thread,
        /// which was building the rest of the page.
        func laidOut() {
            if controller?.rows.isEmpty == true, let input = stampedInput() {
                _ = layoutActor(for: input, session: controller?.openClockSession)
                let snapshot = ready?.snapshot(for: input)
                if let snapshot { controller?.apply(snapshot) }
                if let session = controller?.openClockSession {
                    SessionOpenClock.shared.laidOut(session, ready != nil && snapshot == nil ? "input" : found)
                }
            }
            ready = nil
            resubmit()
        }

        /// Ship the latest input to the actor (latest-wins there) and apply
        /// completed snapshots back on the main queue.
        func resubmit() {
            guard let input = stampedInput(), let controller else { return }
            let session = controller.openClockSession
            let actor = layoutActor(for: input, session: session)
            // Behind the page copies' experiment, as the layouts made ahead are.
            let emptyHeight = session != nil && SessionPageCopy.isOn && controller.rows.isEmpty
                ? controller.view.bounds.height : 0
            Task {
                await actor.submit(input, emptyHeight: emptyHeight) { snapshot in
                    Task { @MainActor [weak self] in
                        self?.controller?.apply(snapshot)
                    }
                }
            }
        }

        /// The latest input with what only the laid-out list knows; nil before it has a width.
        private func stampedInput() -> TimelineInput? {
            guard var input = latestInput, let controller else { return nil }
            let width = controller.contentWidth
            guard width > 0 else { return nil } // pre-layout; onWidthChange re-fires
            input.width = width
            expandedRowIDs = TimelineRowBuilder.forgettingEndedLiveRun(
                expandedRowIDs, liveTools: input.liveTools, liveThinking: input.liveThinking,
                scope: input.scope)
            input.expandedRowIDs = expandedRowIDs
            input.sizeCategory = controller.traitCollection.preferredContentSizeCategory
            input.wrappedCodeKeys = wrappedCodeKeys(scope: input.scope)
            return input
        }

        private func layoutActor(for input: TimelineInput, session: String?) -> TimelineLayoutActor {
            if session != nil { TimelineWarmLayouts.shared.measured(width: input.width) }
            if let actor { return actor }
            let made = session == nil ? nil : TimelineWarmLayouts.shared.take(scope: input.scope)
            ready = made?.ready
            found = made?.found ?? "none"
            let chosen = made?.engine ?? TimelineLayoutActor()
            actor = chosen
            return chosen
        }

        func handle(_ action: TimelineRowAction) {
            switch action {
            case .toggleExpanded(let rowID):
                if expandedRowIDs.contains(rowID) {
                    expandedRowIDs.remove(rowID)
                } else {
                    expandedRowIDs.insert(rowID)
                }
                resubmit() // heights change; rebuild off-main
            case .toggleCodeWrap(let key):
                guard let scope = latestInput?.scope else { return }
                if scope == TimelineScope.draft {
                    if draftWrapped.remove(key) == nil { draftWrapped.insert(key) }
                } else {
                    codeWrap.toggle(key, scope: scope)
                }
                resubmit() // its height changes; rebuild off-main
            case .richHeight(let rowID, let key, let width, let height):
                // A rich cell measured its web document. Bank it and rebuild so
                // the row carries the real height instead of the first guess —
                // this is the ONE row kind whose height flows main → actor,
                // because WebKit can only be measured on the main thread.
                //
                // Why this cannot ping-pong: the cell reports only when its
                // measurement moves by more than its 1pt dead band, and this
                // guard drops a report the cache already agrees with. A rebuild
                // sets the row to exactly the height the document produced, so
                // the web view's frame stops changing and no further report is
                // generated — one rebuild per genuine height change, and zero
                // for a re-attach of an unchanged card. (A document sized in
                // viewport units can still measure differently after being
                // resized; the cell's own report budget bounds that case.)
                //
                // Banked as ONE change (`recordMeasurement`), not as a document
                // record plus a row record: the actor invalidates from the set of
                // identities that moved, and a measurement is one event about one
                // row — two separate changes stamped the cache twice for it.
                let cache = RichHTMLHeightCache.shared
                guard cache.height(key: key, width: width) != height else { return }
                cache.recordMeasurement(key: key, width: width, rowID: rowID, height: height)
                resubmit()
            default:
                onAction(action)
            }
        }
    }
}
