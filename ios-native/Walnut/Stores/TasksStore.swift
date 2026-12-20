import Foundation
import Observation

/// Task + session state over the frozen /api/v1 contract. Loads a disk-cached
/// snapshot instantly, refreshes from the network (stale-while-revalidate),
/// then keeps both lists LIVE off one `GET /api/v1/events` SSE feed
/// (snapshot → per-row upsert/delete). Editing rides `PATCH /tasks/:id` with
/// optimistic local apply + rollback on failure.
@Observable
@MainActor
final class TasksStore {
    /// Internal (not private) so same-module extensions in other files can
    /// ride the same client (TasksStoreQuickAdd's backfill PATCH).
    let api = WalnutAPI()
    /// Mutation seam: production uses the same WalnutAPI instance; WalnutTests
    /// pass a scripted mock so the REAL optimistic apply/rollback state
    /// machines run without a network.
    @ObservationIgnored let transport: WalnutTaskTransport
    weak var connection: ConnectionStore?
    /// What the user opened from the Tasks tab (the drawer's "Recently opened").
    /// Its own observable object, so recording a visit never invalidates a view
    /// that only reads the task lists.
    @ObservationIgnored let recents = RecentOpens()

    /// False while backgrounded — every completion re-checks it before touching
    /// observed state, so a fetch that lands during suspension cannot drive
    /// SwiftUI updates from a non-active process (P0-3). Readable (not
    /// settable) from same-module extensions (TasksStoreQuickAdd).
    private(set) var isActive = true

    /// Monotonic request sequence — a slow stale list fetch must not overwrite
    /// a newer one (same pattern as the web SessionSearchPanel requestSeq).
    /// MainActor-confined, so increment/compare are race-free.
    private var taskLoadSeq = 0
    private var sessionLoadSeq = 0

    var tasks: [WalnutTask] = [] {
        didSet {
            tasksGen &+= 1
            taskRows.update(tasks)
            scheduleTaskMentionSync()
            // Only in a focus space: with none (and always with the experiment off) a write
            // costs what it always did.
            if focusSpaceScope != nil { recomputeFocusSpaceInside() }
        }
    }

    // MARK: - The focus space (FocusSpacesStore writes the scope)
    //
    // `tasks` stays WHOLE in a focus: the feed reducer, the pending overlay, the disk cache,
    // TaskMentionResolver and every lookup by id need every row. The scope narrows only the
    // derived slices (`focusedTasks` and the smart-list slices built on it) and the board's input.

    /// The scope of the focus space the person is in; nil = none, and always nil with the
    /// experiment off. Written only by `FocusSpacesStore`, and only when it changes.
    var focusSpaceScope: FocusSpaceScope? = nil {
        didSet {
            focusGen &+= 1
            recomputeFocusSpaceInside()
        }
    }
    /// The held tasks inside the focus (empty with none). Written only when the set changes, so
    /// a reader (the Inbox badge) re-renders when membership moves, not on every feed batch.
    private(set) var focusSpaceInsideIds: Set<String> = []
    /// Bumped with `focusSpaceScope`: the slice memo and the board memo key on it.
    @ObservationIgnored private var focusGen: UInt64 = 0
    @ObservationIgnored private var focusedCache: (gen: UInt64, rows: [WalnutTask], outside: Int)?

    private func recomputeFocusSpaceInside() {
        let next = focusSpaceScope.map { FocusSpaceScope.insideIds(of: tasks, scope: $0) } ?? []
        if next != focusSpaceInsideIds { focusSpaceInsideIds = next }
    }

    /// Whether a task id is inside the focus; true with no focus. An id the store does not hold
    /// is inside only when the scope names it.
    func isInFocusSpace(_ id: String) -> Bool {
        guard let scope = focusSpaceScope else { return true }
        return focusSpaceInsideIds.contains(id) || scope.tasks.contains(id)
    }

    /// The tasks the lists show: every held task, or in a focus only those inside it.
    var focusedTasks: [WalnutTask] { focusSlice.rows }

    /// The sessions the board joins its rows with: in a focus only those of tasks inside it. The
    /// board gives a pinned session whose task it was not handed a row of its own, so a session of
    /// a task the focus leaves out would bring that task back as a session row.
    var focusedSessions: [WalnutSession] {
        let all = sessions // observed read first, as the slices do
        guard focusSpaceScope != nil else { return all }
        return all.filter { session in
            guard let taskId = session.taskId, !taskId.isEmpty else { return false }
            return isInFocusSpace(taskId)
        }
    }

    /// Open tasks outside the focus ("12 waiting outside"); 0 with no focus. Open as the open
    /// slice counts it, and not an org node (Main and the leads are hidden from task lists).
    var focusSpaceOutsideCount: Int { focusSlice.outside }

    private var focusSlice: (rows: [WalnutTask], outside: Int) {
        let all = tasks // observed reads FIRST (dependency tracking on hits)
        guard focusSpaceScope != nil else { return (all, 0) }
        let inside = focusSpaceInsideIds
        let gen = tasksGen &+ focusGen
        if let hit = focusedCache, hit.gen == gen { return (hit.rows, hit.outside) }
        var rows: [WalnutTask] = []
        var outside = 0
        for task in all {
            if inside.contains(task.id) {
                rows.append(task)
            } else if Self.isOpen(task), task.orgRole == nil {
                outside += 1
            }
        }
        focusedCache = (gen, rows, outside)
        return (rows, outside)
    }

    nonisolated private static func isOpen(_ task: WalnutTask) -> Bool {
        task.statusKind == .todo || task.statusKind == .inProgress
    }

    /// Feed the task-mention table chat text renders titles from
    /// (`TaskMentionResolver`, see TasksStoreMentions.swift). Off in a hosted
    /// unit-test process, where every test builds its own store with fixture
    /// tasks: those must not rename ids in an unrelated test's rendering. A test
    /// of the feed itself turns it on.
    @ObservationIgnored var feedsTaskMentions =
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil
    /// One sync per main-actor turn, however many row writes land in it.
    @ObservationIgnored var taskMentionSyncScheduled = false
    var syncedAt: Date?
    var loading = false
    var errorMessage: String?
    /// true when the server returned 503 (fresh companion, projection not
    /// synced yet) — drives the friendly "Tasks not synced yet" state.
    var notSyncedYet = false

    /// Most recently created task id — the Tasks list observes this to scroll
    /// to and briefly highlight the new row so it's visually locatable.
    var lastCreatedTaskId: String?
    /// True when `lastCreatedTaskId` was typed into a quick-add row. That row
    /// keeps its field focused for the next entry, so the list must not move
    /// under it: the locate-me handler flashes the row and leaves the scroll
    /// alone. Scrolled to the new row, the field left the screen and UIKit
    /// brought it back flush under the bar, behind the pinned chip bar, while
    /// the user kept typing (App Store gate, 2026-10-05).
    var lastCreatedInPlace = false

    // MARK: - Pending-created overlay
    //
    // On a REPLICA, GET /api/v1/tasks serves the git-synced projection, which
    // lags a create by the outbox → primary → git-sync round trip (30s–min).
    // Without an overlay, the loadTasks() right after createTask() REPLACES
    // the list with the server's (new-task-less) projection and the optimistic
    // insert silently vanishes — the "created it but can't find it anywhere"
    // report. Pending tasks are re-merged into every server refresh until the
    // server list contains them (or a TTL expires), and persisted so an app
    // restart inside the sync window doesn't lose them either.

    private struct PendingCreated: Codable {
        let task: WalnutTask
        let createdAt: Date
    }
    private var pendingCreated: [PendingCreated] = []
    /// Generous vs the ~30s git-sync cycle: covers a primary box that's
    /// temporarily asleep without pinning ghost rows forever.
    private static let pendingTTL: TimeInterval = 30 * 60

    /// Ids of tasks currently overlaid (not yet confirmed by the server).
    var pendingCreatedIds: Set<String> { Set(pendingCreated.map(\.task.id)) }

    /// Drop confirmed/expired entries, then prepend the survivors that the
    /// server list is still missing. Called on every server list adoption.
    private func mergePending(into serverTasks: [WalnutTask]) -> [WalnutTask] {
        let serverIds = Set(serverTasks.map(\.id))
        let now = Date()
        pendingCreated.removeAll { serverIds.contains($0.task.id) || now.timeIntervalSince($0.createdAt) > Self.pendingTTL }
        persistPending()
        guard !pendingCreated.isEmpty else { return serverTasks }
        return pendingCreated.map(\.task) + serverTasks
    }

    private func persistPending() {
        DiskCache.save(pendingCreated, key: "tasks-pending-created")
    }

    /// Adopt an upgraded row into the pending overlay (quick-add parse
    /// backfill) so a REPLICA refresh re-merges the upgraded task, not the
    /// raw-title original it was created with. No-op when not overlaid.
    func refreshPendingCreated(_ task: WalnutTask) {
        guard let idx = pendingCreated.firstIndex(where: { $0.task.id == task.id }) else { return }
        pendingCreated[idx] = PendingCreated(task: task, createdAt: pendingCreated[idx].createdAt)
        persistPending()
    }

    // MARK: - User-touched tracking (quick-add backfill race guard)
    //
    // The NL quick-add creates a raw-title task instantly and PATCHes parse
    // results onto it seconds later (TasksStoreQuickAdd). If the USER edits,
    // completes, pins, or deletes the row in that window, the late backfill
    // must never clobber their change — every user-initiated mutation marks
    // the id here and the backfill skips marked rows entirely.

    @ObservationIgnored private var userTouchedIds: Set<String> = []

    /// Statuses the phone predicted for a hand's change, until the server derives each again
    /// (`TasksStoreStatusPrediction.swift`). Internal for that file.
    @ObservationIgnored var statusPredictions: [String: StatusPrediction] = [:]
    @ObservationIgnored var predictionSeq = 0
    /// Where the feed's other news goes (`FeedSignals`); nil = the app's one. A test passes its own,
    /// so a hosted test's feed never makes the app's stores read their paired server.
    @ObservationIgnored var feedSignals: FeedSignals?
    /// The app's store tells the app's hub; a test's store only the hub it is given.
    @ObservationIgnored private let postsToAppSignals: Bool
    var signalHub: FeedSignals? { feedSignals ?? (postsToAppSignals ? FeedSignals.shared : nil) }

    /// Record a user-initiated mutation on a task id.
    func noteUserTouched(_ id: String) { userTouchedIds.insert(id) }

    /// True when the user has mutated this task since it appeared.
    func isUserTouched(_ id: String) -> Bool { userTouchedIds.contains(id) }

    // Sessions ride the same panel as a smart-list tab (read-only projection).
    var sessions: [WalnutSession] = [] {
        didSet { sessionsGen &+= 1; sessionRows.update(sessions); scheduleTaskMentionSync() }
    }

    /// One task or session by id for a view that names it (a thread card's chip): reading
    /// `taskRows.row(id)` redraws that view only when that row changes, where `tasks.first { }`
    /// redraws it on every change to any task (`RowWatches`).
    let taskRows = RowWatches<WalnutTask>(id: \.id)
    let sessionRows = RowWatches<WalnutSession>(id: \.id)
    var sessionsSyncedAt: Date?
    var sessionsNotSyncedYet = false

    // MARK: - Which sessions a task HAS (taskId → session_ids)
    //
    // The slim list projection carries no `session_ids`, so "this task has sessions"
    // is only answerable from a task's DETAIL (`GET /v1/tasks/:id`). This is where
    // every detail read deposits that answer, so the board can act on it without
    // re-asking: a row whose session is missing from `sessions` (retention, or the
    // projection cap that shipped as a bug) is still a row that can OPEN its session
    // by id instead of falling through to a New Session draft.
    //
    // A MISSING KEY IS NOT AN EMPTY ARRAY, and the distinction is the whole value of
    // this table: missing = "nobody has asked", `[]` = "asked, and this task has never
    // had a session". The first is worth one request on tap; the second is not.
    // See `BoardRow.knownSessionIds` for what each value routes to.
    //
    // In memory only, deliberately: it is a cache of a server answer that changes
    // whenever a session is created, and a stale copy restored from disk would be a
    // row claiming history a deleted task never had.

    /// taskId → the ids that task's detail reported, newest LAST (link order).
    var sessionIdsByTask: [String: [String]] = [:] {
        didSet { detailsGen &+= 1; scheduleTaskMentionSync() }
    }

    /// Record what a task detail said. Cheap and idempotent — every detail read calls
    /// it, and an unchanged answer must not publish (the board's memo is keyed on a
    /// generation counter this setter bumps).
    func noteSessionIds(taskId: String, ids: [String]) {
        guard !taskId.isEmpty else { return }
        let cleaned = ids
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard sessionIdsByTask[taskId] != cleaned else { return }
        sessionIdsByTask[taskId] = cleaned
    }

    /// What the phone knows about this task's sessions: nil = never asked.
    func knownSessionIds(for taskId: String) -> [String]? { sessionIdsByTask[taskId] }

    /// The phone's own copy of its tasks and sessions has been read from disk (`initialize`), or
    /// a read from the server has landed: what the phone holds is what these lists say.
    private(set) var cacheAdopted = false

    /// Waits until `cacheAdopted`, `timeout` at most. True when it is.
    func waitForCacheAdoption(timeout: TimeInterval) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !cacheAdopted, sessions.isEmpty, Date() < deadline {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return cacheAdopted || !sessions.isEmpty
    }

    // MARK: - Focus tier state (GET /focus/tasks + /focus/tiers)
    //
    // The slim task projection carries `pinned` but NOT `focus_tier`, so the
    // phone joins the tier split endpoint by task id. Satellite entries are
    // explicit in the map so every pinned row resolves a label.

    /// taskId → tier id ("focus" | "satellite" | "ct_*") for every currently
    /// pinned task, as SHOWN: a task stored in a retired tier reads "satellite"
    /// (`PinTierPolicy`).
    var taskTiers: [String: String] = [:] {
        didSet { tiersGen &+= 1 }
    }
    /// tier id → task ids IN PIN ORDER, straight from the split. Kept alongside
    /// the map (not derived from it) because a dictionary has no order and the
    /// board's "a new task lands at the foot of its band" promise is exactly
    /// that order — see TasksStore.tierOrder.
    var taskTierOrder: [String: [String]] = [:] {
        didSet { tiersGen &+= 1 }
    }
    /// Every pinned task id in the server's pin order (`pinned_tasks`, sorted by
    /// `pin_order`), from the last split. Not observed: no view draws it. A tier
    /// move reads it to place the row where the server will put it, because the
    /// server keeps a task's `pin_order` when its tier changes.
    @ObservationIgnored var pinnedOrder: [String] = []
    /// Custom tier registry (ct_* id → label), refreshed with the split.
    var customTiers: [FocusTierInfo] = [] {
        didSet { tiersGen &+= 1 }
    }

    // MARK: - The project→folder hierarchy (GET /tasks/groups)
    //
    // The board's `By project` grouping nests folders inside their project, the same
    // way the desktop console does. The slim task projection carries no `group_id`, so
    // task→folder is answered by inverting `member_ids` ONCE per adoption here, never
    // per row and never per body pass — see `BoardFolderIndex`.
    //
    // Best-effort by contract: an old server, a failed request or an empty answer all
    // mean "no hierarchy", and the board degrades to the flat project bands it drew
    // before. There is no error state for this — a blank board would be a far worse
    // answer to "the folder list didn't load" than one without folder headings.

    /// Every folder the server knows, empty folders included.
    var taskFolders: [TaskFolder] = [] {
        didSet {
            foldersGen &+= 1
            folderIndexCache = BoardFolderIndex.build(taskFolders)
        }
    }
    /// The console's hand-arranged project order (`GET /v1/ordering`), which places the
    /// project groups under `By project` (`PinnedTierOrder`). Empty = every project where
    /// its first row appears, which is what an old server or a failed read leaves, and
    /// exactly what the console draws with no order set.
    var projectOrder: [String] = [] {
        didSet { orderingGen &+= 1 }
    }
    /// The server has answered the folder listing / the project order at least once this
    /// launch, so the disk cache must not overwrite them (see `initialize`).
    @ObservationIgnored var taskFoldersAnswered = false
    @ObservationIgnored var projectOrderAnswered = false
    /// Which projects sync to an outside service (`GET /v1/projects`), keyed by lowercased name:
    /// the task menu's Sync section and the create pages' Local / <service> choice read it
    /// (TasksStorePrivateTasks.swift). Empty = none known, so nothing offers a choice.
    var projectSources: [String: WalnutProjectSource] = [:]
    /// Debounce handle for scheduleTierRefresh (extension file).
    @ObservationIgnored var tierRefreshTask: Task<Void, Never>?
    /// Transient failure line for fire-and-forget mutations: set, it shows as a passing
    /// notice (`NoticeCenter`, never a modal). Kept as the last one said, for tests.
    var transientError: String? {
        didSet { if let transientError { Self.announce(transientError, isError: true) } }
    }
    /// Transient info line ("Pinned · Satellite"): the same notice.
    var transientNotice: String? {
        didSet { if let transientNotice { Self.announce(transientNotice, isError: false) } }
    }

    /// One notice for the store's lines: a newer line replaces the one up.
    static let noticeId = "tasks.toast"

    private static func announce(_ text: String, isError: Bool) {
        NoticeCenter.shared.post(NoticeItem(
            id: noticeId, title: "Tasks", status: isError ? "Not done" : "Done",
            tone: isError ? .error : .ok, preview: text,
            avatar: .symbol(isError ? "exclamationmark.triangle.fill" : "checklist")))
    }
    /// Task ids whose delete came back 409 (active sessions) — the next
    /// delete confirm for these offers "Stop Sessions & Delete".
    var deleteNeedsForceIds: Set<String> = []
    /// Workers released from a leader on this phone (worker id -> the leader it left), from the
    /// tap on: a task page's relations, read before it, hide the link (`TasksStoreTeam.swift`).
    var releasedLeaders: [String: String] = [:]

    // MARK: - Live events feed (GET /api/v1/events)
    //
    // One SSE stream keeps both lists current: snapshot on (re)connect = full
    // replace; then per-row task-upsert / task-delete / session-upsert. While
    // the feed is down (or the server predates it) a 30s poll of the two REST
    // lists covers the gap. Parsing/decoding runs off-main inside
    // EventsFeedClient; this store only applies ≤4Hz batched mutations.

    @ObservationIgnored private var feed: EventsFeedClient?
    /// Latest feed transport state (MainActor-confined).
    @ObservationIgnored private(set) var feedState: EventsFeedClient.FeedState = .down
    /// 404/401/403 from the feed = don't reconnect-loop. NOT permanent: each
    /// foreground reset retries ONCE — a transient 401 (cloud box mid-restart,
    /// proxy hiccup) used to freeze the app on 30s polling for its whole
    /// lifetime, the top phone-side "status is stale" mechanism.
    @ObservationIgnored private var feedUnsupported = false
    @ObservationIgnored private var fallbackPollTask: Task<Void, Never>?
    /// Feed down → real fallback cadence.
    private static let fallbackPollSeconds: Double = 30
    /// Feed LIVE → slow trust-but-verify cadence. The cloud relay lane is
    /// fire-and-forget (a dropped bridge frame is healed only by the next
    /// snapshot, i.e. the next reconnect), so a healthy-looking feed can
    /// silently miss rows; a slow REST reconcile bounds that staleness.
    private static let verifyPollSeconds: Double = 120

    // MARK: - Board refresh funnel state (logic in TasksStoreRefresh.swift)
    //
    // All @ObservationIgnored on purpose: a refresh starting or finishing is not
    // something any view renders, and observing it would make the funnel itself a
    // source of body passes — in a file whose whole subject is a fetch that caused
    // the render that caused the fetch.
    /// Non-nil while a bundle is in flight — a second ask joins it.
    @ObservationIgnored var boardRefreshTask: Task<Void, Never>?
    /// When the last bundle STARTED (not finished): the floor spaces out the asks,
    /// and measuring from completion would let a slow server widen it.
    @ObservationIgnored var lastBoardRefreshAt: Date?
    /// Consecutive asks refused by EITHER gate, reset by every bundle that runs.
    @ObservationIgnored var boardRefreshDropsSinceRun = 0
    /// When that run of refusals started, so the warning can require a RATE and not
    /// fire on a person tapping between tabs.
    @ObservationIgnored var firstRefusalSinceRunAt: Date?
    /// Lifetime count, for the log line and the tests.
    @ObservationIgnored var boardRefreshDropsTotal = 0

    /// Weak app-wide reference so session-page control objects created by
    /// views can apply optimistic list updates. The app's single store
    /// instance owns its own lifetime; tests overwrite it harmlessly.
    static weak var shared: TasksStore?

    /// `transport` nil (production) = the store's own WalnutAPI instance.
    /// WalnutTests pass a scripted mock to drive the real mutation paths.
    init(transport: WalnutTaskTransport? = nil) {
        self.transport = transport ?? api
        postsToAppSignals = transport == nil
        LifecycleHub.shared.register(self)
        Self.shared = self
        taskRows.source = { [weak self] in self?.tasks ?? [] }
        sessionRows.source = { [weak self] in self?.sessions ?? [] }
    }

    private func connectFeed() {
        guard isActive, feed == nil, !feedUnsupported else { return }
        guard let url = WalnutAPI.eventsFeedURL(), let token = AppConfig.token else { return }
        let client = EventsFeedClient(
            url: url,
            token: token,
            // [weak self] belongs on the OUTER closures: with it only on the
            // inner Task, the outer closure strong-captures self and the
            // store ↔ client retain cycle outlives disconnectFeed().
            onMutations: { [weak self] batch in
                Task { @MainActor in self?.applyFeedMutations(batch) }
            },
            onStateChange: { [weak self] state in
                Task { @MainActor in self?.feedStateChanged(state) }
            }
        )
        feed = client
        client.start()
    }

    private func disconnectFeed() {
        feed?.stop()
        feed = nil
        stopFallbackPolling()
    }

    private func feedStateChanged(_ state: EventsFeedClient.FeedState) {
        guard isActive else { return }
        feedState = state
        switch state {
        case .live:
            // Feed authoritative — drop to the slow verify cadence (the
            // bridge relay lane can drop frames silently; see the constant).
            restartPolling(every: Self.verifyPollSeconds)
        case .unsupported:
            feedUnsupported = true
            feed = nil // client already stopped itself
            restartPolling(every: Self.fallbackPollSeconds)
        case .down:
            restartPolling(every: Self.fallbackPollSeconds)
        }
    }

    /// Cadence of the currently running poll task (0 = none). Guards against
    /// timer resets: the feed emits `.down` on EVERY failed reconnect attempt,
    /// and blindly restarting the poll each time would keep pushing the next
    /// refresh out — potentially forever under a steady 30s backoff loop.
    @ObservationIgnored private var pollCadence: Double = 0

    /// (Re)start the background REST refresh at the given cadence. No-op when
    /// a poll at the same cadence is already running.
    private func restartPolling(every seconds: Double) {
        guard isActive else { return }
        if pollCadence == seconds, fallbackPollTask != nil { return }
        stopFallbackPolling()
        pollCadence = seconds
        fallbackPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(seconds))
                guard let self, self.isActive, !Task.isCancelled else { return }
                // The whole bundle, through the funnel. Folders ride along (one small
                // request, and it no-ops on an unchanged tree) so a folder created on
                // the console shows up without waiting for a foreground cycle, and the
                // focus split rides along because a tier moved on the console is
                // otherwise invisible here until the next activation.
                await self.refreshBoard(origin: .poll)
            }
        }
    }

    private func stopFallbackPolling() {
        fallbackPollTask?.cancel()
        fallbackPollTask = nil
        pollCadence = 0
    }

    /// Apply one coalesced batch from the feed. Same-value writes are skipped
    /// (the reducer reports `changed`) so idle upsert echoes never invalidate
    /// SwiftUI. A snapshot replaces both lists wholesale (pending overlay
    /// preserved); upserts/deletes edit in place, arrival order kept.
    /// The feed's `focus-changed` frame: FocusSpacesStore reads the focus again (`attach`).
    @ObservationIgnored var onFocusSpacesChanged: (() -> Void)?

    private func applyFeedMutations(_ batch: [EventsFeedMutation]) {
        guard isActive else { return }
        MainWork.track("tasks.feed", count: batch.count) {
            applyFeedMutationsTracked(batch)
        }
    }

    private func applyFeedMutationsTracked(_ batch: [EventsFeedMutation]) {
        var nextTasks = tasks
        var nextSessions = sessions
        var tasksChanged = false
        var sessionsChanged = false
        var activityChanged = false
        var focusChanged = false
        // What else moved, told once the rows are in (`FeedSignals`), in arrival order.
        var signals: [FeedSignals.Signal] = []
        for mutation in batch {
            switch mutation {
            case .snapshot(let snapTasks, let snapSessions):
                nextTasks = overPredictions(mergePending(into: snapTasks))
                nextSessions = snapSessions
                signals.append(.resynced)
                tasksChanged = true
                sessionsChanged = true
                notSyncedYet = false
                sessionsNotSyncedYet = false
            case .taskUpsert(let row):
                // The authoritative row confirms any matching pending overlay.
                if pendingCreated.contains(where: { $0.task.id == row.id }) {
                    pendingCreated.removeAll { $0.task.id == row.id }
                    persistPending()
                }
                // A PATCH is in flight for this id: the server row may predate
                // the edit (emitted for an unrelated reason) — replay the edit
                // on top so the optimistic value never visibly flashes back.
                // The status the server gave before this row: a move of it is news for the
                // stores that count by it (an Org node's threads, the org's counts).
                let before = nextTasks.first(where: { $0.id == row.id }).map(serverStatus(of:))
                if let before, Self.countedStatusMoved(before, row.userStatus) {
                    signals.append(.statusChanged(taskId: row.id))
                    // An ask that lives in a letter moved: the letter did (an older server sends
                    // no `inbox-changed`).
                    if before?.source == "letter" || row.userStatus?.source == "letter" { signals.append(.inboxChanged) }
                }
                let replayed = inFlightEdits[row.id].map { Self.applyEdit($0, to: row) } ?? row
                // A status the phone predicted stays over a row the server has not derived again.
                let effective = overPrediction(replayed)
                let result = EventsFeedReducer.upsertTask(nextTasks, effective)
                nextTasks = result.rows
                tasksChanged = tasksChanged || result.changed
            case .taskDelete(let id):
                // Clear any pending overlay too — otherwise a task created on
                // this phone then deleted elsewhere gets resurrected by the
                // overlay on the next snapshot/refresh (TTL is 30 min).
                if pendingCreated.contains(where: { $0.task.id == id }) {
                    pendingCreated.removeAll { $0.task.id == id }
                    persistPending()
                }
                let result = EventsFeedReducer.deleteTask(nextTasks, id: id)
                nextTasks = result.rows
                tasksChanged = tasksChanged || result.changed
            case .sessionUpsert(let row):
                let result = EventsFeedReducer.upsertSession(nextSessions, row)
                nextSessions = result.rows
                sessionsChanged = sessionsChanged || result.changed
            case .taskActivity(let id, let activity):
                // Live state only: never saved as a sync, so the footer's clock stays honest.
                let result = EventsFeedReducer.setActivity(nextTasks, id: id, activity)
                nextTasks = result.rows
                activityChanged = activityChanged || result.changed
            case .focusChanged:
                focusChanged = true
            case .threadsChanged(let id):
                signals.append(.threadsChanged(taskId: id))
            case .inboxChanged:
                signals.append(.inboxChanged)
            case .savedChanged(let sessionId):
                FeedSignals.shared.postSavedChanged(sessionId: sessionId)
            case .picturesMayLoad:
                FeedSignals.shared.postPicturesMayLoad()
            }
        }
        // One read of the focus spaces per batch, however many frames said so.
        if focusChanged { onFocusSpacesChanged?() }
        // The shown clock: the board footer says "Synced <relative>" against it.
        let now = AppClock.now()
        if tasksChanged {
            tasks = nextTasks
            syncedAt = now
            DiskCache.save(tasks, key: "tasks-list")
        } else if activityChanged {
            tasks = nextTasks
        }
        if sessionsChanged {
            sessions = nextSessions
            sessionsSyncedAt = now
            DiskCache.save(sessions, key: "sessions-list")
        }
        if tasksChanged || sessionsChanged {
            connection?.reportReachability(true, source: "events-sse")
        }
        if let hub = signalHub {
            for signal in signals { hub.post(signal) }
        }
    }

    // MARK: - Test seams (WalnutTests drive the REAL mutation/overlay logic
    // without a network; production code must never call these).

    func _applyFeedMutationsForTesting(_ batch: [EventsFeedMutation]) {
        applyFeedMutationsTracked(batch)
    }

    func _registerPendingCreatedForTesting(_ task: WalnutTask) {
        pendingCreated.append(PendingCreated(task: task, createdAt: Date()))
    }

    func _setInFlightEditForTesting(id: String, edit: TaskEdit?) {
        inFlightEdits[id] = edit
    }

    func _mergePendingForTesting(into serverTasks: [WalnutTask]) -> [WalnutTask] {
        mergePending(into: serverTasks)
    }

    /// Render from cache, then refresh. The cache reads are OFF-MAIN (P0-1): a
    /// synchronous decode here was cold-start work that could get a
    /// background / prewarm launch killed for blowing the scene-update budget.
    /// Each adoption is guarded on "nothing canonical landed yet" because the
    /// network refresh can win the race.
    func initialize() async {
        await adoptCache()
        await refreshAfterLaunch()
    }

    /// The phone's own copy, read from disk with no network before it. A launch reads every
    /// store's copy first (`hydrateStores`): offline, a request still waits out its timeout, and
    /// an open from what the phone holds (a thread push at a cold launch) waits for this read
    /// (`waitForCacheAdoption`), so it must not sit behind another store's requests
    /// (2026-11-25 CI: offline, the chat's and the notes' reads came first and the push open
    /// gave up before this ran).
    func adoptCache() async {
        isActive = true
        if let cachedPending = await DiskCache.loadAsync([PendingCreated].self, key: "tasks-pending-created"),
           isActive, pendingCreated.isEmpty {
            pendingCreated = cachedPending
        }
        if let cached = await DiskCache.loadAsync([WalnutTask].self, key: "tasks-list"),
           isActive, tasks.isEmpty {
            tasks = cached
        }
        if let cachedSynced = await DiskCache.loadAsync(String.self, key: "tasks-syncedAt"),
           isActive, syncedAt == nil {
            syncedAt = WalnutTask.parseISO(cachedSynced)
        }
        if let cachedSessions = await DiskCache.loadAsync([WalnutSession].self, key: "sessions-list"),
           isActive, sessions.isEmpty {
            sessions = cachedSessions
        }
        cacheAdopted = true
        // The folder hierarchy is cached for the same reason the lists are: the board
        // renders from cache before any request finishes, and adopting the tasks
        // without their folders would draw a FLAT board that re-nests a second later.
        await adoptCachedFoldersAndOrder()
        // The tier split, for the same reason and with a sharper failure without it:
        // the folders decide how bands NEST, the split decides that there are bands at
        // all. Offline without it, every pinned task fell into Satellite (measured: All
        // 96, Satellite 96, no Focus/Backlog/Wait).
        await adoptCachedFocusSplit()
        await recents.hydrate()
    }

    /// After `adoptCache`: the server.
    func refreshAfterLaunch() async {
        // Live feed + one REST refresh in parallel: the feed's snapshot frame
        // usually lands first, and the REST answers are then no-ops.
        connectFeed()
        #if DEBUG
        startDebugFeedTicks()
        #endif
        await refreshBoard(origin: .coldStart)
    }


    /// Fetch the folder hierarchy. Best-effort, exactly like `loadFocusTiers`: an old
    /// server (404), a replica hiccup or an offline phone leaves the last known tree in
    /// place and the board keeps drawing. Never sets `errorMessage` — a missing
    /// hierarchy is a quieter board, not a failure the user can act on.
    ///
    /// Called ONCE per board load / refresh (initialize, foreground, the REST poll,
    /// pull-to-refresh) and never from a body pass: the tree changes when someone edits
    /// folders on the console, which is orders of magnitude rarer than a re-render.
    func loadTaskFolders() async {
        guard isActive else { return }
        do {
            let folders = try await transport.taskFolders()
            guard isActive else { return }
            taskFoldersAnswered = true
            // Written on EVERY answer, like the tier split (`adoptSplit`): an answer equal
            // to what is in memory (an empty listing on a fresh launch) must still replace
            // a stale cached tree, or it outlives the server saying there is none.
            DiskCache.save(folders, key: "task-folders")
            // Same-value guard: the poll re-fetches an unchanged tree every 30-120s, and
            // adopting it anyway would bump `boardInputsGen` and throw away the band memo
            // for nothing.
            guard folders != taskFolders else { return }
            taskFolders = folders
        } catch {
            AppLog.debug("tasks", "task folder load failed", [
                "error": error.localizedDescription,
            ])
        }
    }

    /// DiskCache key for the project order.
    static let projectOrderCacheKey = "project-order"

    /// The cold start's folder tree and project order, from disk.
    ///
    /// Guarded on "the server has not answered", not on "empty": an EMPTY answer (an
    /// older companion lists no folders and no order) is an answer, and the board request
    /// can land while these cache reads are still running. Guarded on "empty" too, so a
    /// value the store already holds is never replaced by an older one.
    func adoptCachedFoldersAndOrder() async {
        if let cachedFolders = await DiskCache.loadAsync([TaskFolder].self, key: "task-folders"),
           isActive, taskFolders.isEmpty, !taskFoldersAnswered {
            taskFolders = cachedFolders
        }
        // The project order, for the same reason as the folders: without it a cached
        // board opens with its projects in first-appearance order and re-sorts when the
        // answer lands.
        if let cachedOrder = await DiskCache.loadAsync([String].self, key: Self.projectOrderCacheKey),
           isActive, projectOrder.isEmpty, !projectOrderAnswered {
            projectOrder = cachedOrder
        }
        // Which projects sync, so a cold start's task menu and create pages offer the choice
        // before the board request lands.
        if let cachedSources = await DiskCache.loadAsync([WalnutProjectSource].self, key: Self.projectSourcesCacheKey),
           isActive, projectSources.isEmpty {
            projectSources = Self.indexSources(cachedSources)
        }
    }

    /// Fetch the console's project order. Best-effort, exactly like `loadTaskFolders`:
    /// an old server, a replica hiccup or an offline phone keeps the last known order.
    func loadProjectOrder() async {
        guard isActive else { return }
        do {
            let order = try await transport.projectOrder()
            guard isActive else { return }
            projectOrderAnswered = true
            // Saved on every answer and adopted only on a change, for the same reasons as
            // the folder tree's (`loadTaskFolders`).
            DiskCache.save(order, key: Self.projectOrderCacheKey)
            guard order != projectOrder else { return }
            projectOrder = order
        } catch {
            AppLog.debug("tasks", "project order load failed", [
                "error": error.localizedDescription,
            ])
        }
    }

    func loadTasks() async {
        guard isActive else { return }
        taskLoadSeq += 1
        let seq = taskLoadSeq
        loading = true
        defer { loading = false }
        // A prediction made after this read left is newer than its answer (`overPrediction`).
        let readStartedAt = Date()
        do {
            // Through `transport`, not `api`: in production they are the same object
            // (`transport ?? api`), but a hosted test runs INSIDE the app whose
            // container is paired to a real server, so a read that skips the
            // injected seam silently answers from live data and the test asserts
            // against whatever the simulator happens to be paired to.
            let response = try await transport.tasks()
            guard isActive, !Task.isCancelled, seq == taskLoadSeq else { return }
            // Overlay pending creates: on a REPLICA the projection lags the
            // create, so a raw adoption here would delete the optimistic row.
            // Replay in-flight optimistic edits on top (same rule as the feed
            // upsert path): the fetched projection can predate a PATCH that is
            // still running, and adopting it verbatim flashes the old value.
            // The statuses the server gave before this read: a poll (the feed down) moves the
            // counts too, so it tells the same news a feed upsert would.
            let before = Dictionary(tasks.map { ($0.id, serverStatus(of: $0)) }, uniquingKeysWith: { a, _ in a })
            MainWork.track("tasks.load", count: response.tasks.count) {
                var merged = overPredictions(mergePending(into: response.tasks), readStartedAt: readStartedAt)
                if !inFlightEdits.isEmpty {
                    merged = merged.map { row in
                        inFlightEdits[row.id].map { Self.applyEdit($0, to: row) } ?? row
                    }
                }
                // A read that brings the list as shown writes nothing: an equal array assigned
                // still invalidates every reader (ObservationSemanticsProbeTests) and bumps the
                // board's inputs, which redraws each row, and a row redrawn under a finger
                // loses the long-press menu it was about to show (TaskPageLargeTypeUITests).
                // The feed's upserts and every other board read are gated the same way.
                if merged != tasks { tasks = merged }
            }
            dropUnansweredPredictions(readStartedAt: readStartedAt)
            postStatusMoves(from: before, to: response.tasks)
            syncedAt = WalnutTask.parseISO(response.syncedAt)
            notSyncedYet = false
            errorMessage = nil
            connection?.reportReachability(true, source: "tasks-rest")
            // Cache the MERGED list: a cold start adopts tasks-list verbatim
            // (before any network), so the pending rows must be in it too.
            DiskCache.save(tasks, key: "tasks-list")
            DiskCache.save(response.syncedAt, key: "tasks-syncedAt")
        } catch let error as APIError where error.isUnavailable {
            // 503 — projection hasn't synced; keep any cached tasks but flag it.
            guard isActive, seq == taskLoadSeq else { return }
            notSyncedYet = true
            if tasks.isEmpty { errorMessage = nil }
        } catch {
            if let apiError = error as? APIError, apiError.isCancelled { return }
            guard isActive, seq == taskLoadSeq else { return }
            reportIfNetwork(error)
            if tasks.isEmpty { errorMessage = error.localizedDescription }
        }
    }

    func loadSessions() async {
        guard isActive else { return }
        sessionLoadSeq += 1
        let seq = sessionLoadSeq
        do {
            let response = try await api.sessions()
            guard isActive, !Task.isCancelled, seq == sessionLoadSeq else { return }
            MainWork.track("tasks.loadSessions", count: response.sessions.count) {
                if response.sessions != sessions { sessions = response.sessions }
            }
            sessionsSyncedAt = WalnutTask.parseISO(response.syncedAt)
            sessionsNotSyncedYet = false
            connection?.reportReachability(true, source: "tasks-rest")
            DiskCache.save(response.sessions, key: "sessions-list")
        } catch let error as APIError where error.isUnavailable {
            guard isActive, seq == sessionLoadSeq else { return }
            sessionsNotSyncedYet = true
        } catch {
            if let apiError = error as? APIError, apiError.isCancelled { return }
            guard isActive, seq == sessionLoadSeq else { return }
            reportIfNetwork(error)
        }
    }

    /// Create a task. Optimistic: the server's created task is inserted into
    /// the local list immediately AND registered as a pending overlay — on a
    /// REPLICA the GET projection lags the create by the outbox → primary →
    /// git-sync round trip, so without the overlay the very next refresh
    /// would silently delete the row ("created it but can't find it").
    /// The overlay survives refreshes (and restarts, via DiskCache) until the
    /// server list contains the id. Throws on failure — the sheet surfaces it.
    /// `startDate`/`endDate` create the task already on the calendar (the
    /// "tap a day / drag a range" gesture); an end needs a start.
    ///
    /// `pin` files the task on the pinned board IN THE CREATE CALL (one write,
    /// no create-then-pin pair). Two things it changes here:
    ///
    ///  - The row is inserted with the tier ALREADY in `taskTiers`, so a task
    ///    born in Focus renders under the Focus header on the very first frame
    ///    instead of appearing in Satellite and hopping once the background
    ///    tier refresh lands.
    ///  - Nothing to roll back on failure by construction: the whole placement
    ///    rode the one request, so a 400 (unknown tier) throws before any local
    ///    state is written. That is the point of doing it in one call.
    @discardableResult
    func createTask(
        title: String, project: String? = nil, priority: String? = nil,
        dueDate: String? = nil, startDate: String? = nil, endDate: String? = nil,
        description: String? = nil, pin: TaskPinChoice = .unspecified, local: Bool? = nil
    ) async throws -> WalnutTask {
        // Through the transport seam (not `api`): WalnutTests drive the REAL
        // optimistic placement + rollback against a scripted create.
        // `local` true: the Local choice in a project that syncs (only sent when true).
        let created = try await transport.createTask(
            title: title, project: project, priority: priority,
            dueDate: dueDate, startDate: startDate, endDate: endDate,
            description: description, pin: pin, local: local
        )

        if isActive {
            // The 201 for an explicit 'satellite' comes back with NO focus_tier
            // (that absence IS Satellite server-side), so the local tier comes
            // from the CHOICE, not from a field the response is right to omit.
            // `pinned` likewise: the projection carries it, but a tier the user
            // picked is authoritative for the row we render right now.
            let row = pin.optimisticPinned.map { Self.withPinned(created, $0) } ?? created
            if let tier = pin.optimisticTier {
                taskTiers[created.id] = tier
                // The FOOT of the band it was born into — the server already
                // agrees (pin_order = max + 1), so this is not a guess, it is
                // the same answer arriving a round trip earlier.
                taskTierOrder[tier, default: []].append(created.id)
                if !pinnedOrder.contains(created.id) { pinnedOrder.append(created.id) }
            }
            pendingCreated.append(PendingCreated(task: row, createdAt: Date()))
            persistPending()
            if !tasks.contains(where: { $0.id == row.id }) {
                tasks.insert(row, at: 0)
                DiskCache.save(tasks, key: "tasks-list")
            }
            // Locate-me signal: the list scrolls to + highlights this row.
            lastCreatedInPlace = false
            lastCreatedTaskId = created.id
            // Reconcile the tier map in the background — same debounce the
            // pin/tier-move paths use, never a blocking refetch.
            if pin.namesTier { scheduleTierRefresh() }
        }
        // Reconcile with the projection in the background (it may lag a few
        // seconds behind the SQLite write; mergePending keeps the new row).
        Task { await self.loadTasks() }
        return created
    }

    // MARK: - Quick-add plumbing (state ops for TasksStoreQuickAdd)
    //
    // The NL quick-add flow lives in TasksStoreQuickAdd.swift; these helpers
    // stay here because they touch the private pendingCreated overlay. All
    // are pure local-state ops (no network) so WalnutTests can drive them.

    /// Instant local insert of a not-yet-POSTed placeholder row. NOT added to
    /// the pending overlay (it has no server id yet) — a refresh landing in
    /// the POST window may briefly drop it; adoptCreated restores it.
    func insertPlaceholder(_ task: WalnutTask) {
        guard isActive else { return }
        tasks.insert(task, at: 0)
    }

    /// Remove a placeholder row (create POST failed).
    func removePlaceholder(id: String) {
        tasks.removeAll { $0.id == id }
    }

    /// Adopt the server-created row: register the pending overlay (REPLICA
    /// refreshes must keep it) and swap the placeholder in place. If the SSE
    /// feed already delivered the created row (it can beat the POST response),
    /// the placeholder is dropped instead — never two rows for one task.
    func adoptCreated(_ created: WalnutTask, replacingPlaceholder placeholderId: String?) {
        guard isActive else { return }
        pendingCreated.append(PendingCreated(task: created, createdAt: Date()))
        persistPending()
        let alreadyPresent = tasks.contains { $0.id == created.id }
        if let placeholderId, let idx = tasks.firstIndex(where: { $0.id == placeholderId }) {
            if alreadyPresent { tasks.remove(at: idx) } else { tasks[idx] = created }
        } else if !alreadyPresent {
            tasks.insert(created, at: 0)
        }
        DiskCache.save(tasks, key: "tasks-list")
        // Only quick add adopts a created row: its field stays where it is.
        lastCreatedInPlace = true
        lastCreatedTaskId = created.id
    }

    /// Adopt the parse-upgraded row (quick-add backfill PATCH response) —
    /// unless the user touched the task while the parse was in flight, in
    /// which case their edit wins and the backfill result is discarded.
    func adoptBackfilled(_ updated: WalnutTask) {
        guard isActive, !isUserTouched(updated.id) else { return }
        if let idx = tasks.firstIndex(where: { $0.id == updated.id }) {
            tasks[idx] = updated
        }
        refreshPendingCreated(updated)
        DiskCache.save(tasks, key: "tasks-list")
    }

    /// NL quick-parse (Wave 2) — stateless pass-through to the API so views
    /// don't hold their own client. Throws on failure; caller shows the error.
    func quickParse(_ text: String) async throws -> QuickParsedTask {
        try await api.quickParseTask(text: text)
    }

    // MARK: - Task editing (PATCH /tasks/:id — optimistic, rollback on failure)

    /// One optimistic edit. Non-nil fields apply; `dueDate` "" = clear.
    struct TaskEdit {
        var status: String? = nil
        var priority: String? = nil
        var dueDate: String? = nil
        /// Calendar block (additive, 2026-08). "" clears either one; clearing
        /// the start clears the end server-side too.
        var startDate: String? = nil
        var endDate: String? = nil
        var project: String? = nil
        var title: String? = nil
        /// The read marker. Only `false` is ever sent from the phone (`markRead`).
        var unread: Bool? = nil
        /// Watch: an ISO time starts watching, "" stops (`setWatched`).
        var watchedAt: String? = nil
        /// Background (2026-11-11): an ISO time moves it there, "" takes it out (`setBackground`).
        var backgroundAt: String? = nil
        /// Leave the team: the row drops its leader (`TasksStoreTeam.swift`, the unlink key). Its
        /// own PATCH (`parent_task_id: ""`), never part of `patchTask`; here so a feed row or a
        /// list read that predates the release is replayed without its leader.
        var leaveLeader = false

        var isEmpty: Bool {
            status == nil && priority == nil && dueDate == nil && startDate == nil
                && endDate == nil && project == nil && title == nil && unread == nil
                && watchedAt == nil && backgroundAt == nil && !leaveLeader
        }
    }

    /// The watch and the Background mark after an edit, the server's rule (`task-manager.ts`):
    /// a task is in one of the two at most, so a watch takes it out of Background and Background
    /// ends its watch. "" clears either one.
    static func listMarks(_ edit: TaskEdit, on task: WalnutTask) -> (watchedAt: String?, backgroundAt: String?) {
        var watched = edit.watchedAt.map { $0.isEmpty ? nil : $0 } ?? task.watchedAt
        var background = edit.backgroundAt.map { $0.isEmpty ? nil : $0 } ?? task.backgroundAt
        let watchesNow = edit.watchedAt?.isEmpty == false
        if watchesNow && edit.backgroundAt == nil { background = nil }
        if edit.backgroundAt?.isEmpty == false && !watchesNow { watched = nil }
        return (watched, background)
    }

    /// Pure optimistic projection of an edit onto a task row — what the list
    /// shows while the PATCH is in flight. Static + pure so WalnutTests can
    /// drive the apply/rollback state machine without a network. `now` is
    /// injectable because the projection stamps timestamps: two calls straddling
    /// a second produce UNEQUAL rows, which is exactly why the rollback guard
    /// must compare against the stored optimistic instance, never a recompute.
    static func applyEdit(_ edit: TaskEdit, to task: WalnutTask, now: Date = AppClock.now()) -> WalnutTask {
        let marks = listMarks(edit, on: task)
        return WalnutTask(
            id: task.id,
            title: edit.title ?? task.title,
            status: edit.status ?? task.status,
            // The phase the server moves it to for that status (`phaseFromStatus`), so a reopened
            // task stops reading Done at once.
            phase: edit.status.flatMap { phase(for: $0, from: task.phase) } ?? task.phase,
            priority: edit.priority ?? task.priority,
            project: edit.project ?? task.project,
            dueDate: edit.dueDate.map { $0.isEmpty ? nil : $0 } ?? task.dueDate,
            createdAt: task.createdAt,
            updatedAt: ISO8601DateFormatter().string(from: now),
            completedAt: edit.status == "done"
                ? (task.completedAt ?? ISO8601DateFormatter().string(from: now))
                : (edit.status != nil ? nil : task.completedAt),
            starred: task.starred,
            pinned: task.pinned,
            tags: task.tags,
            summary: task.summary,
            // Same "" = clear convention as dueDate above. Clearing the start
            // drops the end too, mirroring the server's cascade — otherwise the
            // optimistic row would show an end the server just removed.
            startDate: edit.startDate.map { $0.isEmpty ? nil : $0 } ?? task.startDate,
            endDate: (edit.startDate?.isEmpty == true)
                ? nil
                : (edit.endDate.map { $0.isEmpty ? nil : $0 } ?? task.endDate),
            // nil = read, the projection's own encoding (it omits a false marker).
            unread: edit.unread.map { $0 ? true : nil } ?? task.unread,
            parentTaskId: edit.leaveLeader ? nil : task.parentTaskId,
            userStatus: task.userStatus,
            orgRole: task.orgRole,
            briefAt: task.briefAt,
            threadsOn: task.threadsOn,
            threadsOnly: task.threadsOnly,
            director: task.director,
            liveActivity: task.liveActivity,
            resultReport: task.resultReport,
            teamStop: task.teamStop,
            waitUntil: task.waitUntil,
            // "" = stop watching / take out of Background, the same clear convention as the dates.
            watchedAt: marks.watchedAt,
            backgroundAt: marks.backgroundAt,
            source: task.source,
            syncHold: task.syncHold,
            // Who wrote its words: an edit never makes them unknown (LinkSource.forTaskText).
            summarySessionID: task.summarySessionID,
            lastWords: task.lastWords
        )
    }

    /// Opening a task marks it read, the web's rule (`MainPage.handleFocusTask`).
    /// Guarded on the row's own marker, so a read task costs no request, and a
    /// second open while the first PATCH runs finds the optimistic row already read.
    /// A failed PATCH rolls the dot back: the server still says unread.
    func markRead(taskId: String) {
        guard let task = tasks.first(where: { $0.id == taskId }), task.isUnread else { return }
        Task {
            do {
                _ = try await updateTask(id: taskId, edit: TaskEdit(unread: false))
            } catch {
                AppLog.warn("tasks", "mark read failed", [
                    "taskId": taskId, "error": String(describing: error),
                ])
            }
        }
    }

    /// Edits with a PATCH in flight, keyed by task id. A feed `task-upsert`
    /// arriving mid-PATCH (server emitted for an unrelated reason, content
    /// still pre-edit) replays the in-flight edit on top of the server row, so
    /// the optimistic value never visibly flashes back to the old one.
    /// Internal for `TasksStoreTeam.swift` (a release replays as `leaveLeader`).
    @ObservationIgnored var inFlightEdits: [String: TaskEdit] = [:]

    /// Optimistic update: swap the row locally, PATCH, then adopt the server's
    /// authoritative row. On failure the original row is restored and the
    /// error is rethrown for the caller's banner. Returns the server row.
    @discardableResult
    func updateTask(id: String, edit: TaskEdit) async throws -> WalnutTask {
        guard !edit.isEmpty else { throw APIError.badResponse }
        // Human edit — a late quick-add parse backfill must not clobber it.
        noteUserTouched(id)
        guard let idx = tasks.firstIndex(where: { $0.id == id }) else {
            // Row not in the local list (stale sheet) — go straight to the server.
            return try await patchTask(id: id, edit: edit)
        }
        let original = tasks[idx]
        inFlightEdits[id] = edit
        // The status the new phase reads as, on the dot and every count, until the server derives
        // it: held while this write is out (`live`), so an event about an earlier change cannot
        // flip it back. Made before the optimistic row, which already carries the new phase.
        let unpredict = edit.status.map { status in
            predictPhase(id, status: status) { [weak self] in self?.inFlightEdits[id] != nil }
        } ?? {}
        // Store the exact optimistic row we wrote: applyEdit stamps a fresh
        // `updatedAt` (and possibly `completedAt`) on every call, so a second
        // applyEdit in the catch below would NEVER equal it — the rollback
        // guard must compare against this instance, not a recomputation.
        let optimistic = Self.applyEdit(edit, to: tasks[idx])
        tasks[idx] = optimistic
        defer { inFlightEdits[id] = nil }
        do {
            let updated = try await patchTask(id: id, edit: edit)
            guard isActive else { return updated }
            // Adopt the authoritative row (index may have shifted meanwhile). Its status may not
            // be derived again yet: the prediction stays over it until the server's own arrives.
            inFlightEdits[id] = nil
            if let now = tasks.firstIndex(where: { $0.id == id }) {
                tasks[now] = overPrediction(updated)
            }
            DiskCache.save(tasks, key: "tasks-list")
            return updated
        } catch {
            // Roll back — unless a feed upsert already replaced our optimistic
            // row with newer server truth (never clobber authority with a memory).
            // A feed upsert while the PATCH was out replays this edit on the server's row, stamping
            // a new `updatedAt`: that row is still ours, judged by the fields an edit sets.
            if let now = tasks.firstIndex(where: { $0.id == id }),
               tasks[now] == optimistic || Self.sameEditedFields(tasks[now], optimistic) {
                tasks[now] = original
            }
            // The server's last status comes back too (on a row a feed upsert replaced as well).
            unpredict()
            throw error
        }
    }

    /// The server's row after a write made elsewhere (the Threads switch, `WalnutAPI.setTaskThreads`):
    /// it replaces the list's copy, as an edit's answer does.
    func adoptRow(_ updated: WalnutTask) {
        guard let idx = tasks.firstIndex(where: { $0.id == updated.id }) else { return }
        tasks[idx] = overPrediction(updated)
        DiskCache.save(tasks, key: "tasks-list")
    }

    private func patchTask(id: String, edit: TaskEdit) async throws -> WalnutTask {
        try await transport.updateTask(
            id: id, status: edit.status, priority: edit.priority,
            dueDate: edit.dueDate, startDate: edit.startDate, endDate: edit.endDate,
            project: edit.project, title: edit.title,
            description: nil, unread: edit.unread, watchedAt: edit.watchedAt,
            backgroundAt: edit.backgroundAt
        )
    }

    // MARK: - Pin toggle (Wave 1 — POST/DELETE /focus/tasks/:id)

    /// Same row with a different pinned flag (WalnutTask is immutable).
    static func withPinned(_ t: WalnutTask, _ value: Bool?) -> WalnutTask {
        WalnutTask(
            id: t.id, title: t.title, status: t.status, phase: t.phase,
            priority: t.priority, project: t.project, dueDate: t.dueDate,
            createdAt: t.createdAt, updatedAt: t.updatedAt,
            completedAt: t.completedAt, starred: t.starred,
            pinned: value, tags: t.tags, summary: t.summary,
            startDate: t.startDate, endDate: t.endDate, unread: t.unread,
            parentTaskId: t.parentTaskId,
            userStatus: t.userStatus,
            orgRole: t.orgRole,
            briefAt: t.briefAt,
            threadsOn: t.threadsOn,
            threadsOnly: t.threadsOnly,
            director: t.director,
            liveActivity: t.liveActivity,
            resultReport: t.resultReport,
            teamStop: t.teamStop,
            waitUntil: t.waitUntil,
            watchedAt: t.watchedAt,
            backgroundAt: t.backgroundAt,
            source: t.source,
            syncHold: t.syncHold,
            summarySessionID: t.summarySessionID,
            lastWords: t.lastWords
        )
    }

    /// Pin/unpin with optimistic row update + rollback. Returns an error
    /// message on failure (409 = pinning a completed task), nil on success.
    /// No blocking list refetch on success: the row is already right, the
    /// events feed (or the verify poll) confirms it; only the tier map is
    /// refreshed so the badge appears/disappears.
    func setPinned(_ task: WalnutTask, pinned: Bool) async -> String? {
        noteUserTouched(task.id)
        // Optimistic: flip the row's pinned flag + tier map in place.
        let apply = { (value: Bool?) in
            if let idx = self.tasks.firstIndex(where: { $0.id == task.id }) {
                self.tasks[idx] = Self.withPinned(self.tasks[idx], value)
            }
        }
        let originalTier = taskTiers[task.id]
        let originalOrder = taskTierOrder
        apply(pinned)
        // New pins land in satellite (the server default tier), at the FOOT of
        // that band — the server's pin_order is max+1, so the optimistic row
        // must go last or it would visibly hop when the split lands.
        taskTiers[task.id] = pinned ? "satellite" : nil
        // The pin order follows: a new pin is the newest (last), an unpin leaves it.
        let originalPinnedOrder = pinnedOrder
        if pinned {
            taskTierOrder["satellite", default: []].append(task.id)
            if !pinnedOrder.contains(task.id) { pinnedOrder.append(task.id) }
        } else {
            for (key, ids) in taskTierOrder where ids.contains(task.id) {
                taskTierOrder[key] = ids.filter { $0 != task.id }
            }
            pinnedOrder.removeAll { $0 == task.id }
        }
        do {
            _ = pinned
                ? try await transport.pinTask(id: task.id)
                : try await transport.unpinTask(id: task.id)
            // Reconcile the tier map in the background (never blocks the UI).
            scheduleTierRefresh()
            return nil
        } catch {
            apply(task.pinned) // rollback
            taskTiers[task.id] = originalTier
            taskTierOrder = originalOrder
            pinnedOrder = originalPinnedOrder
            if let apiError = error as? APIError, apiError.isConflict {
                return "Completed tasks can't be pinned."
            }
            return error.localizedDescription
        }
    }

    // MARK: - Batch actions (Wave 1 — POST /tasks/batch/phase|delete)

    /// Batch-complete (or reopen). PARTIAL SUCCESS by contract: returns a
    /// human summary line on any failure, nil when everything succeeded.
    /// Optimistic: every selected row flips locally BEFORE the POST; failed
    /// ids (partial failure or thrown error) roll back to their originals.
    func batchSetDone(_ taskIds: [String], done: Bool) async -> String? {
        guard !taskIds.isEmpty else { return nil }
        for id in taskIds { noteUserTouched(id) }
        // Optimistic apply, remembering originals for rollback.
        var originals: [String: WalnutTask] = [:]
        var unpredicts: [String: () -> Void] = [:]
        let edit = TaskEdit(status: done ? "done" : "todo")
        for id in taskIds {
            if let idx = tasks.firstIndex(where: { $0.id == id }) {
                originals[id] = tasks[idx]
                inFlightEdits[id] = edit
                // A reopened row reads its new status at once (a done one reads Done by itself).
                unpredicts[id] = predictPhase(id, status: edit.status ?? "todo") { [weak self] in
                    self?.inFlightEdits[id] != nil
                }
                tasks[idx] = Self.applyEdit(edit, to: tasks[idx])
            }
        }
        defer { for id in taskIds { inFlightEdits[id] = nil } }
        let rollback = { (ids: any Sequence<String>) in
            for id in ids {
                unpredicts[id]?()
                if let original = originals[id],
                   let idx = self.tasks.firstIndex(where: { $0.id == id }) {
                    self.tasks[idx] = original
                }
            }
        }
        do {
            let result = try await transport.batchSetPhase(taskIds: taskIds, phase: done ? "COMPLETE" : "TODO")
            if isActive { DiskCache.save(tasks, key: "tasks-list") }
            if result.failed.isEmpty { return nil }
            rollback(result.failed.compactMap(\.id))
            let reason = result.failed.first?.error ?? "unknown error"
            return "\(result.changed.count) updated, \(result.failed.count) failed: \(reason)"
        } catch {
            rollback(taskIds)
            return error.localizedDescription
        }
    }

    /// Batch-delete. Same partial-success contract as batchSetDone.
    /// Optimistic: selected rows vanish immediately; failures reappear.
    func batchDelete(_ taskIds: [String], force: Bool = false) async -> String? {
        guard !taskIds.isEmpty else { return nil }
        for id in taskIds { noteUserTouched(id) }
        // Remember (row, index) so a rollback can reinsert near its old spot.
        var removed: [(task: WalnutTask, index: Int)] = []
        for id in taskIds {
            if let idx = tasks.firstIndex(where: { $0.id == id }) {
                removed.append((tasks[idx], idx))
                tasks.remove(at: idx)
            }
        }
        let restore = { (ids: Set<String>) in
            for entry in removed where ids.contains(entry.task.id) {
                let at = min(entry.index, self.tasks.count)
                self.tasks.insert(entry.task, at: at)
            }
        }
        do {
            let result = try await transport.batchDeleteTasks(taskIds: taskIds, force: force)
            let deletedIds = Set(result.deleted.map(\.id))
            // Rows the server did NOT delete come back.
            restore(Set(taskIds).subtracting(deletedIds))
            if isActive { DiskCache.save(tasks, key: "tasks-list") }
            if result.failed.isEmpty { return nil }
            let reason = result.failed.first?.error ?? "unknown error"
            return "\(result.deleted.count) deleted, \(result.failed.count) failed: \(reason)"
        } catch {
            restore(Set(taskIds))
            return error.localizedDescription
        }
    }

    /// Watch or stop watching (PATCH `watched_at`): an ISO time starts, "" stops. Optimistic
    /// through `updateTask`, so the row moves into (or out of) the board's Watching section at
    /// once and goes back where it was when the write fails. Returns the failure's words.
    func setWatched(_ task: WalnutTask, watched: Bool, now: Date = AppClock.now()) async -> String? {
        let at = watched ? ISO8601DateFormatter().string(from: now) : ""
        do {
            _ = try await updateTask(id: task.id, edit: TaskEdit(watchedAt: at))
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Move to Background or take out (PATCH `background_at`): an ISO time moves it there, ""
    /// takes it out. Optimistic through `updateTask`, the same as `setWatched`: the row moves
    /// into (or out of) the board's Background section at once, its watch ends (the server keeps
    /// the two apart), and it goes back where it was when the write fails. Returns the failure's
    /// words.
    func setBackground(_ task: WalnutTask, inBackground: Bool, now: Date = AppClock.now()) async -> String? {
        let at = inBackground ? ISO8601DateFormatter().string(from: now) : ""
        do {
            _ = try await updateTask(id: task.id, edit: TaskEdit(backgroundAt: at))
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// One-tap todo↔done toggle for list rows (swipe / long-press).
    func toggleDone(_ task: WalnutTask) async -> String? {
        let next = task.statusKind == .done ? "todo" : "done"
        do {
            _ = try await updateTask(id: task.id, edit: TaskEdit(status: next))
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    // MARK: - Derived-slice memoization (audit MAIN-5/OBS-3/TMR-9, 2026-08-08)
    //
    // TasksView recomputes its derived collections on EVERY body evaluation
    // (each search keystroke, each store refresh, each connectivity flip) —
    // filter+sort over the full projection, several times per pass. At field
    // scale (766 tasks / 351 sessions) one pass measured ~324ms, ~0.7s of
    // main thread per search keystroke. Fix layers: parseISO memo cache
    // (Models.swift), decorated sorts (openSorted/doneSorted/recencySorted),
    // and this generation-keyed memo so repeat body evaluations of an
    // unchanged list are dictionary hits. Gated by TasksDerivedPerfTests.
    //
    // The caches are @ObservationIgnored (writes must not invalidate views);
    // every getter reads the OBSERVED backing array first so SwiftUI
    // dependency tracking still registers even on a cache hit.

    @ObservationIgnored private var tasksGen: UInt64 = 0
    @ObservationIgnored private var sessionsGen: UInt64 = 0
    /// Bumped by the three tier-split properties (`taskTiers`, `taskTierOrder`,
    /// `customTiers`), which the board's bands read alongside the two lists.
    @ObservationIgnored private var tiersGen: UInt64 = 0
    /// Bumped by `taskFolders`, which the board's project grouping nests by.
    @ObservationIgnored private var foldersGen: UInt64 = 0
    /// Bumped by `projectOrder`, which places the board's project groups.
    @ObservationIgnored private var orderingGen: UInt64 = 0
    /// Bumped by `sessionIdsByTask`: the board reads it per row, so a detail that
    /// lands while the board is on screen has to invalidate the band memo — otherwise
    /// the row keeps saying "no session yet" about a task we now know has one.
    @ObservationIgnored private var detailsGen: UInt64 = 0

    /// taskId → folder, rebuilt ONCE per `taskFolders` adoption.
    ///
    /// `@ObservationIgnored` and rebuilt in the setter rather than derived in a getter:
    /// the board asks for this on every rebuild, and inverting ~60 folders' membership
    /// there would be a walk per rebuild for an answer that changes a few times a day.
    @ObservationIgnored private var folderIndexCache = BoardFolderIndex.empty

    /// The board's folder index. Reads the OBSERVED array first so a SwiftUI body that
    /// only consults the index still re-renders when folders land (the same order every
    /// memoized slice getter below uses, for the same reason).
    var boardFolderIndex: BoardFolderIndex {
        _ = taskFolders.count
        return folderIndexCache
    }

    /// ONE number that changes whenever anything the board's bands are built from
    /// changes: the task list, the session list, or either half of the tier split.
    ///
    /// It exists so `TasksView` can memoize `BoardModel.bands` on a comparison of a few
    /// Ints instead of ~3,000 rows (see `BoardBandsKey`). Monotonic because each part
    /// only ever increases, so the sum cannot return to a value a stale cache holds.
    ///
    /// NOT observable, on purpose: a reader that took a cache hit on this number and
    /// never touched the arrays would register no SwiftUI dependency and would stop
    /// updating. Every caller reads the observed collections it is about to derive from
    /// FIRST, exactly as the slice getters below do.
    ///
    /// The FOLDER list is one of those parts: it decides which bands the project
    /// grouping emits, so a hierarchy that lands after the first board render has to
    /// invalidate the memo or the board would stay flat until something else changed.
    var boardInputsGen: UInt64 {
        tasksGen &+ sessionsGen &+ tiersGen &+ foldersGen &+ orderingGen &+ detailsGen &+ focusGen
    }
    @ObservationIgnored private var taskSliceCache:
        (gen: UInt64, day: Date, byFilter: [TaskFilter: [WalnutTask]]) = (0, .distantPast, [:])
    @ObservationIgnored private var sessionSliceCache:
        (gen: UInt64, active: [WalnutSession]?, pinned: [WalnutSession]?) = (0, nil, nil)

    // MARK: - Derived session slices

    /// Sessions with a live CLI process (running or idle), pinned first.
    var activeSessions: [WalnutSession] {
        let all = sessions // observed read FIRST (dependency tracking on hits)
        if sessionSliceCache.gen != sessionsGen {
            sessionSliceCache = (sessionsGen, nil, nil)
        }
        if let hit = sessionSliceCache.active { return hit }
        let rows = all.filter { $0.statusKind.isAlive }.sorted(by: sessionOrder)
        sessionSliceCache.active = rows
        return rows
    }

    var pinnedSessions: [WalnutSession] {
        let all = sessions
        if sessionSliceCache.gen != sessionsGen {
            sessionSliceCache = (sessionsGen, nil, nil)
        }
        if let hit = sessionSliceCache.pinned { return hit }
        let rows = all.filter { $0.isPinned }.sorted(by: sessionOrder)
        sessionSliceCache.pinned = rows
        return rows
    }

    /// Pinned first (focus tier before the rest), then most recently active.
    private func sessionOrder(_ a: WalnutSession, _ b: WalnutSession) -> Bool {
        if a.isPinned != b.isPinned { return a.isPinned }
        let af = a.focusTier == "focus", bf = b.focusTier == "focus"
        if af != bf { return af }
        return WalnutSession.recencySort(a, b)
    }

    // MARK: - Derived slices (smart lists)

    // Each slice is over `focusedTasks`: the whole list, or in a focus space only what is inside.

    var openTasks: [WalnutTask] {
        focusedTasks.filter { Self.isOpen($0) }
    }

    var inProgressTasks: [WalnutTask] {
        focusedTasks.filter { $0.statusKind == .inProgress }
    }

    var todayTasks: [WalnutTask] {
        openTasks.filter { $0.isDueToday || $0.isOverdue }
    }

    var doneTasks: [WalnutTask] {
        focusedTasks.filter { $0.statusKind == .done }
    }

    /// Open tasks that CARRY A DATE — exactly what the calendar surfaces can
    /// place. The Calendar card counted the (always empty) flat slice and so
    /// read "0" while the grid below it was full of dots (dogfood R18).
    var datedTasks: [WalnutTask] {
        openTasks.filter { task in
            task.dueDate?.isEmpty == false
                || task.startDate?.isEmpty == false
                || task.endDate?.isEmpty == false
        }
    }

    /// Tasks for a smart-list filter, already sorted for section rendering.
    /// (.sessions renders its own list — returns [] here.) Memoized per
    /// tasks-generation; the `.today` slice additionally keys on the local
    /// day so "due today / overdue" rolls over at midnight like it used to.
    func tasks(for filter: TaskFilter) -> [WalnutTask] {
        guard filter != .sessions else { return [] }
        // NOTE: .calendar deliberately falls through to the memoized path — the
        // card's count needs the real dated slice (see the switch below).
        _ = tasks.count // observed read FIRST (dependency tracking on hits)
        _ = focusSpaceScope // a focus change re-renders a reader that took a hit
        let day = AppClock.startOfToday()
        // The focus space narrows every slice, so its generation keys them too.
        let gen = tasksGen &+ focusGen
        if taskSliceCache.gen != gen || taskSliceCache.day != day {
            taskSliceCache = (gen, day, [:])
        }
        if let hit = taskSliceCache.byFilter[filter] { return hit }
        let rows: [WalnutTask]
        switch filter {
        case .today: rows = WalnutTask.openSorted(todayTasks)
        case .inProgress: rows = WalnutTask.openSorted(inProgressTasks)
        // Calendar renders its own grid straight from the store, so this slice
        // is not what gets drawn — but it IS what the card counts, so it must
        // be the tasks the calendar can place, not [] (dogfood R18: the card
        // said 0 above a grid full of dots).
        case .calendar: rows = WalnutTask.openSorted(datedTasks)
        case .sessions: rows = []
        case .allOpen: rows = WalnutTask.openSorted(openTasks)
        case .done: rows = WalnutTask.doneSorted(doneTasks)
        }
        taskSliceCache.byFilter[filter] = rows
        return rows
    }

    func count(for filter: TaskFilter) -> Int {
        // Rides the memoized slices — the smart-list cards call this 5x per
        // body pass, which used to be 5 more full-projection filter walks.
        switch filter {
        // The board renders the PINNED board (tier bands), so that is what its
        // card counts. It used to be `sessions.count`, which was right when the
        // filter was a session list and is a lie now: it would read "351" over a
        // board of 44 rows. `taskTiers` is the tier map, i.e. exactly one entry
        // per pinned task, so this is O(1); before the split lands, fall back to
        // the projection's own pin flag rather than showing 0.
        case .sessions:
            // In a focus space, only the pinned tasks inside it.
            if focusSpaceScope != nil {
                return taskTiers.isEmpty
                    ? focusedTasks.filter { $0.pinned == true }.count
                    : taskTiers.keys.reduce(0) { $0 + (isInFocusSpace($1) ? 1 : 0) }
            }
            return taskTiers.isEmpty ? tasks.filter { $0.pinned == true }.count : taskTiers.count
        // The calendar renders its own grid, so its flat slice is empty by
        // design — count what it actually PLACES instead of that empty slice.
        case .calendar: return tasks(for: .calendar).count
        default: return tasks(for: filter).count
        }
    }

    private func reportIfNetwork(_ error: Error) {
        if let apiError = error as? APIError {
            if apiError.isCancelled { return }
            if case .network = apiError {
                connection?.reportReachability(false, source: "tasks-rest", error: error)
            }
        }
    }
}

extension TasksStore: LifecycleSuspendable {
    /// Background: drop the events feed (iOS would kill the socket anyway) and
    /// stop mutating observed state (`isActive`). Foreground: reconnect — the
    /// snapshot frame on attach heals anything missed while backgrounded.
    func suspendForBackground() {
        isActive = false
        disconnectFeed()
    }

    func resumeForForeground() {
        isActive = true
        // Give a previously "unsupported" feed one fresh chance per
        // foreground: 401/403 can be transient (cloud box mid-restart, proxy
        // hiccup), and latching it for the app's lifetime silently downgraded
        // live status to 30s polling forever — a top staleness mechanism.
        // A genuinely old server (404) just re-latches after one request.
        feedUnsupported = false
        connectFeed()
        // The feed snapshot covers tasks+sessions, but reconnect can lag —
        // fire one REST refresh so the lists are fresh immediately.
        Task { [weak self] in
            await self?.refreshBoard(origin: .foreground)
        }
    }
}

// MARK: - Opening a session the session LIST does not carry
//
// The board's rows join `sessions` (the slim list) by task id, so a session missing
// from that list leaves a row with `session == nil`. Two ways that happens, and both
// end here rather than in a New Session draft: a server-side projection cap (fixed on
// the server, and this is the second line of defence) and RETENTION — a session old
// enough to leave the list legitimately is still a real session, still openable by id.
//
// Both lookups are bounded. A tap is a gesture, not a background job: the row shows a
// spinner while one is in flight, so the wait is visible, and it must END — the
// URLSession default here is 30s, which as a spinner on a row is indistinguishable
// from a hang.

extension TasksStore {
    /// How long a board tap may spend asking the server where it should go.
    ///
    /// Long enough for a cloud round trip on a phone network, short enough that the
    /// answer still belongs to the tap that asked for it. On expiry the caller opens
    /// the draft (attached to the task) rather than leaving the row spinning: a wrong
    /// destination the user can back out of beats no destination at all.
    static let boardLookupDeadline: Double = 6

    /// Ask the task's own detail which sessions it has, and remember the answer.
    ///
    /// Returns nil ONLY when the request failed (offline, timeout, 404) — an empty
    /// array is a real answer ("this task has never had a session") and is cached as
    /// one, which is what keeps the next tap on that row instant.
    func fetchSessionIds(for taskId: String) async -> [String]? {
        guard !taskId.isEmpty else { return nil }
        let work = Task { try await self.transport.taskDetail(id: taskId) }
        let deadline = Task {
            try? await Task.sleep(for: .seconds(Self.boardLookupDeadline))
            work.cancel()
        }
        defer { deadline.cancel() }
        do {
            let detail = try await work.value
            noteSessionIds(taskId: taskId, ids: detail.sessionIds ?? [])
            return knownSessionIds(for: taskId)
        } catch {
            AppLog.debug("board", "session id lookup failed", [
                "taskId": taskId, "error": error.localizedDescription,
            ])
            return nil
        }
    }

    /// Fetch ONE session by id and shape it like a list row, so the existing
    /// conversation destination can take it unchanged.
    ///
    /// `task` is the board row's own task when there is one: it supplies the owning
    /// task id / title / project that the DEGRADED cloud reply omits, so the pushed
    /// page still links back to the task it belongs to.
    ///
    /// The result is deliberately NOT inserted into `sessions`. That array is a server
    /// projection, and a synthesized row would disappear on the next snapshot — the row
    /// would flip between "hydrated" and "earlier session" for no reason the user can
    /// see. The ledger (`sessionIdsByTask`) is the durable half.
    func resolveSession(id: String, task: WalnutTask?) async -> WalnutSession? {
        guard !id.isEmpty else { return nil }
        let work = Task { try await self.api.sessionDetail(id: id) }
        let deadline = Task {
            try? await Task.sleep(for: .seconds(Self.boardLookupDeadline))
            work.cancel()
        }
        defer { deadline.cancel() }
        do {
            let detail = try await work.value
            return WalnutSession.fromDetail(detail, requestedId: id, task: task)
        } catch {
            AppLog.info("board", "session by id failed", [
                "sessionId": id, "error": error.localizedDescription,
            ])
            return nil
        }
    }
}

extension WalnutSession {
    /// A LIST-shaped session row built from the by-id DETAIL reply.
    ///
    /// Pure, and separate from the fetch, because the mapping is where this can go
    /// quietly wrong: the detail record's shape is the server's INTERNAL one and its
    /// degraded variant carries four fields, so every absence needs an answer that is
    /// true rather than convenient.
    ///
    ///  - `id` prefers the id we ASKED for. The record echoes it, but a row keyed by
    ///    anything other than the id the caller resolved would send the conversation
    ///    page to a different session than the tap.
    ///  - `host` falls back to `""` (the primary box) because that is what the wire
    ///    means by an absent host — and it is display-only here: every send goes to
    ///    `POST /v1/sessions/:id/messages`, which resolves the host server-side.
    ///  - `lastActiveAt` falls back to EMPTY, never to "now". The row's age token
    ///    parses this, and a synthetic "now" would print "0s" on a session that last
    ///    ran in June; an unparseable stamp drops the token instead (`meta`).
    ///  - `pinned` is nil, not `true`: the pin lives on the TASK, and claiming a pin
    ///    here would put a session-only row on the board that nothing pinned.
    static func fromDetail(
        _ detail: SessionDetail, requestedId: String, task: WalnutTask?
    ) -> WalnutSession {
        let record = detail.session
        let taskId = [record.taskId, task?.id]
            .compactMap { $0 }.first { !$0.isEmpty }
        return WalnutSession(
            id: requestedId.isEmpty ? record.claudeSessionId : requestedId,
            title: record.title,
            taskId: taskId,
            taskTitle: task?.title,
            project: record.project ?? task?.project,
            host: record.host ?? "",
            // "unknown" reads as `.unknown` → the row says "session ended", which is
            // the honest answer for a session whose liveness the reply didn't state.
            processStatus: record.processStatus ?? "unknown",
            model: record.model,
            mode: record.mode,
            startedAt: record.startedAt ?? "",
            lastActiveAt: record.lastActiveAt ?? "",
            messageCount: record.messageCount ?? 0,
            cwd: record.cwd,
            pinned: nil,
            focusTier: nil,
            description: record.description
        )
    }
}

/// The Reminders-style smart lists (+ the Sessions tab).
enum TaskFilter: String, CaseIterable, Identifiable {
    // Declaration order IS the card order: Sessions leads — live agent work
    // is the primary daily surface, task lists follow.
    case sessions, today, calendar, inProgress, allOpen, done
    var id: String { rawValue }

    var title: String {
        switch self {
        case .today: return "Today"
        case .calendar: return "Calendar"
        case .inProgress: return "In Progress"
        case .sessions: return "Pins"
        case .allOpen: return "All Open"
        case .done: return "Done"
        }
    }

    var systemImage: String {
        switch self {
        case .today: return "calendar"
        case .calendar: return "calendar.badge.clock"
        case .inProgress: return "arrow.triangle.2.circlepath"
        case .sessions: return "square.stack.3d.up"
        case .allOpen: return "tray.full"
        case .done: return "checkmark"
        }
    }

    /// accessibilityIdentifier suffix ("today"/"inprogress"/"sessions"/"all"/"done").
    var identifierKey: String {
        switch self {
        case .today: return "today"
        case .calendar: return "calendarview"
        case .inProgress: return "inprogress"
        case .sessions: return "sessions"
        case .allOpen: return "all"
        case .done: return "done"
        }
    }
}

// MARK: - Disconnect: forget everything this store holds

extension TasksStore {
    /// Drop every task, session and board overlay, including optimistic creates
    /// and in-flight edits, so a re-pair never shows the old server's rows
    /// (`LocalDataReset`). Same file for the private overlays.
    func eraseLocalState() {
        pendingCreated = []
        userTouchedIds = []
        inFlightEdits = [:]
        for p in statusPredictions.values { p.expiry?.cancel() }
        statusPredictions = [:]
        tasks = []
        sessions = []
        focusSpaceScope = nil
        syncedAt = nil
        sessionsSyncedAt = nil
        sessionIdsByTask = [:]
        taskTiers = [:]
        taskTierOrder = [:]
        pinnedOrder = []
        customTiers = []
        taskFolders = []
        projectOrder = []
        projectSources = [:]
        taskFoldersAnswered = false
        projectOrderAnswered = false
        lastCreatedTaskId = nil
        lastCreatedInPlace = false
        deleteNeedsForceIds = []
        errorMessage = nil
        transientError = nil
        transientNotice = nil
        notSyncedYet = false
        sessionsNotSyncedYet = false
        recents.eraseAll()
    }
}
