import Combine
import Foundation
import Observation
import QuartzCore

/// One Org node's Threads as the phone holds them: ONE store per node (`forNode`), read by every
/// surface that shows them (the Org page, a task's Threads sheet), so a thread acted on in one is
/// already changed in the other.
///
/// An action (Acknowledge, Snooze, Pin, Reopen, Follow up) shows on the tap: the card moves, and
/// the node's count (its row in the Org list, the Threads switch, the bar under its chat) moves
/// with it through a status prediction on the node's task (`TasksStore.predictStatus`). A read or
/// a live event that lands while the write is out keeps the change laid over it; a refused write
/// takes it back and says so. Every change is read again from the server after, and a change made
/// elsewhere comes in live (`FeedSignals`) while a surface shows the node.
@Observable
@MainActor
final class OrgThreadsStore {
    let taskId: String
    /// What every surface draws: the last read with his changes still on their way laid over it.
    /// nil until the first read answers.
    private(set) var threads: [OrgThread]?
    /// The threads of tasks below that he watches, listed here now or not (`OrgLightWatchReads`).
    private(set) var watchedBelow: [OrgThread] = []
    @ObservationIgnored private var watchReads = 0
    @ObservationIgnored private var watchWrites = 0
    @ObservationIgnored private var noWatchedBelow = false
    /// The server's list as last read (plus the threads read by id), under his pending changes.
    @ObservationIgnored private var readThreads: [OrgThread]? {
        didSet {
            readThreads = OrgThreadHeld.offered(readThreads)
            // An Acknowledge that waited for his Mac got there: its card has nothing more to say.
            if refusedWhy == ActionNeededModel.heldLine, readThreads?.first(where: { $0.id == refusedThreadId })?.state != "needs" { refusedThreadId = nil; refusedWhy = nil }
        }
    }
    /// His changes on their way, per thread, with the moment he made each (its stamp).
    @ObservationIgnored private var pending: [String: [(change: OrgThreadChange, at: Date, token: Int)]] = [:]
    @ObservationIgnored private var pendingSeq = 0
    /// The threads with a change of his on its way.
    var writing: Set<String> { Set(pending.keys) }
    /// When the last write was answered: the server's statuses for it may still be on their way.
    @ObservationIgnored private var settledAt = Date.distantPast
    /// The server counts this node's threads into its status (seen once on its row).
    @ObservationIgnored private var counted = false
    private(set) var error: String?
    /// The thread whose last change was refused: its card, back where it was, says so itself, so
    /// he reads why wherever the list is scrolled (2026-12-01, the user: a card he acts on leaves at
    /// once, and a write that fails brings it back with the error). Cleared by its next change.
    private(set) var refusedThreadId: String?
    /// What that card says instead of `refusedWords` (nil: those): "Too late to undo." for an Undo
    /// whose press can no longer be taken back.
    private(set) var refusedWhy: String?
    /// How many threads his view shows by the server's count in the last read (nil: an older
    /// server that sends none).
    private(set) var shownCount: Int?
    /// All the node's closed threads by the server's count (the read brings the newest only).
    private(set) var closedCount: Int?
    /// The thread an action is running on (its buttons wait).
    private(set) var busyThreadId: String?
    private(set) var loading = false
    /// When a Follow up of his went out, per thread, for the card to say so (`followUpSent`).
    private(set) var followUpSentAt: [String: Date] = [:]
    /// The messages of his each of those threads held before it.
    @ObservationIgnored private var hadBefore: [String: Set<String>] = [:]
    /// What he sent to each thread while the app runs, or before it and the server holds, drawn on its card from
    /// his press on (`OrgThreadSent`).
    private var sent: [String: [OrgThreadSent]] = [:]

    /// Those of them that stand on `t` as the card draws it.
    func sent(on t: OrgThread) -> [OrgThreadSent] {
        guard let all = sent[t.id] else { return [] }
        return OrgThreadSent.standing(all, on: t, live: readThreads?.first { $0.id == t.id })
    }
    /// He sends `text` now: the row it is drawn as.
    private func says(_ threadId: String, _ text: String, ref: OrgThreadBoxes.Ref?, on: OrgThreadSent.On? = nil) -> String {
        let one = OrgThreadSent(text.trimmingCharacters(in: .whitespacesAndNewlines), on: readThreads?.first { $0.id == threadId }, ref: ref, says: on, now: AppClock.now())
        sent[threadId, default: []].append(one)
        return one.row
    }
    private func change(_ threadId: String, row: String?, _ change: (inout OrgThreadSent) -> Void) {
        guard let i = sent[threadId]?.firstIndex(where: { $0.row == row }) else { return }
        change(&sent[threadId]![i])
    }
    /// It did not go.
    private func unsays(_ threadId: String, row: String?) { sent[threadId]?.removeAll { $0.row == row } }
    /// Those the server holds since before the app was opened stand on their cards too.
    private func recallHeld() {
        for r in HeldSessionSends.all() {
            guard case .thread(let key, let row?)? = r.origin, let id = OrgThreadFollowUpDraft.threadId(of: key, nodeId: taskId),
                  sent[id]?.contains(where: { $0.key == r.messageId }) != true else { continue }
            sent[id, default: []].append(OrgThreadSent(held: row, key: r.messageId))
        }
    }
    private func heldSettled(_ key: String, delivered: Bool) {
        if refusedWhy == ActionNeededModel.heldLine {
            refusedThreadId = nil
            refusedWhy = nil
            Task { await load() }
        }
        guard let id = sent.first(where: { $0.value.contains { $0.held && $0.key == key } })?.key else { return }
        sent[id] = OrgThreadSent.settled(sent[id] ?? [], key: key, delivered: delivered, now: Date())
        Task { await load() }
    }
    /// The read in hand was begun at `asked` (`OrgThreadSent.read`).
    private func findSent(asked: Date) {
        let found = sent.reduce(into: [String: [OrgThreadSent]]()) { out, one in
            let live = readThreads?.first { $0.id == one.key }, drawn = threads?.first { $0.id == one.key }
            let rows = one.value.compactMap { $0.read(asked: asked, live: live, drawn: drawn) }
            if !rows.isEmpty { out[one.key] = rows }
        }
        if found != sent { sent = found }
    }

    /// When his last Follow up on `t` went out, while the card has to say so; nil once its words stand on the
    /// card (`drawsHis`: it draws every message of his), which says it better.
    func followUpSent(_ t: OrgThread, drawsHis: Bool) -> Date? {
        Self.sentToSay(followUpSentAt[t.id], messages: t.messages.map(\.id), before: hadBefore[t.id] ?? [], drawsHis: drawsHis)
    }
    /// Pure.
    nonisolated static func sentToSay(_ at: Date?, messages: [String], before: Set<String>, drawsHis: Bool) -> Date? {
        drawsHis && !Set(messages).subtracting(before).isEmpty ? nil : at
    }
    /// Where the last action moved its thread ("Moved to WIP"), shown for a moment as a
    /// passing notice (`NoticeCenter`); `threadId` so a restore of that thread (a refused write)
    /// takes its notice back.
    struct Notice: Equatable { let text: String; var threadId: String? = nil; let id = UUID() }
    var notice: Notice? {
        didSet {
            guard let notice else { return }
            NoticeCenter.shared.post(NoticeItem(
                id: "org.threads.notice", title: "Threads", status: "Moved", tone: .ok, preview: notice.text,
                avatar: .symbol("bubble.left.and.text.bubble.right")))
        }
    }
    /// The last read that finished (its start, and whether it failed): a thread asked for after
    /// that start may not be in it yet (`OrgThreadRevealModel`).
    private(set) var lastRead: OrgThreadRevealModel.Read?
    /// Threads asked for by id that the list did not hold (`probe`), and what each read found.
    private(set) var probes: [String: OrgThreadRevealModel.Probe] = [:]
    /// The threads those reads found: kept on the list until a list read brings them itself, or a
    /// read by id says they are gone.
    @ObservationIgnored private var foundById: [String: OrgThread] = [:]
    /// The ids the last list read brought itself.
    @ObservationIgnored private var listIds: Set<String> = []
    /// The threads shown are the phone's copy from an earlier read (`OrgThreadsCache`), not one
    /// this page made.
    private(set) var fromCache = false
    @ObservationIgnored private var probing: Set<String> = []
    @ObservationIgnored private var generation = 0

    /// `write` and `tasks` are seams for WalnutTests: the server's PATCH, and the store whose node
    /// row carries the predicted count (the app's own `TasksStore` by default).
    init(taskId: String, threads: [OrgThread]? = nil, cache: OrgThreadsCache? = .shared,
         read: (() async throws -> OrgThreadsRead)? = nil,
         write: ((String, OrgThreadEdit) async throws -> Void)? = nil,
         answered: ((String, OrgThreadEdit) async throws -> OrgThreadWriteAnswer)? = nil,
         tasks: (@MainActor () -> TasksStore?)? = nil, signals: FeedSignals? = nil,
         askRead: (@MainActor () async -> Void)? = nil,
         moving: @escaping @MainActor () -> Bool = { OrgHisScroll.isOn }) {
        self.moving = moving
        self.taskId = taskId
        self.askRead = askRead ?? { await ApprovalCenter.shared.refresh() }
        self.signals = signals
        let threads = OrgThreadHeld.offered(threads)
        self.readThreads = threads
        self.threads = threads
        self.cache = cache
        self.read = read ?? { try await WalnutAPI().orgThreads(taskId: taskId) }
        // `answered` reads what the write answers (the thread after it, its press records); `write` alone answers nothing.
        if let answered {
            self.write = answered
        } else if let write {
            self.write = { threadId, edit in
                try await write(threadId, edit)
                return OrgThreadWriteAnswer()
            }
        } else {
            self.write = { threadId, edit in
                try await WalnutAPI().editOrgThread(taskId: taskId, threadId: threadId, edit)
            }
        }
        self.tasksStore = tasks ?? { TasksStore.shared }
        if threads == nil, let entry = cache?.cached(taskId) { take(entry) }
        refetch = CoalescedRefetch(spacing: .seconds(2)) { [weak self] in await self?.load() }
        held = HeldSessionSends.settled.sink { [weak self] one in MainActor.assumeIsolated { self?.heldSettled(one.messageId, delivered: one.delivered) } }
    }

    /// What becomes of the sends the server holds, said whether or not a read gets through.
    @ObservationIgnored private var held: AnyCancellable?

    @ObservationIgnored private let cache: OrgThreadsCache?
    @ObservationIgnored private let read: () async throws -> OrgThreadsRead
    @ObservationIgnored private let write: (String, OrgThreadEdit) async throws -> OrgThreadWriteAnswer
    @ObservationIgnored private let tasksStore: @MainActor () -> TasksStore?
    /// The waiting asks the page's cards show (OrgThreadApprovals, from ApprovalCenter): read
    /// again on every refresh. A seam for WalnutTests.
    @ObservationIgnored private let askRead: @MainActor () async -> Void
    /// He scrolls the list now (`OrgHisScroll`). A seam for WalnutTests.
    @ObservationIgnored private let moving: @MainActor () -> Bool
    /// nil: the app's feed (`FeedSignals.shared`).
    @ObservationIgnored private let signals: FeedSignals?

    /// The card at the top of the list when he last let go of it (nil: the list's top), kept while the
    /// app runs: Tasks or the chat and back opens the list there again, never at its top.
    @ObservationIgnored var leftAt: String?
    /// The reply he was at when he left the lighter page (`OrgLight`), kept as long.
    @ObservationIgnored var lightLeft: OrgLight.Left?
    /// The request (`OrgThreadFocus.at`) whose card he acknowledged whole: it opens that card no more.
    @ObservationIgnored var spentFocus: Date?

    // MARK: - One store per node

    private static var nodes: [String: OrgThreadsStore] = [:]

    /// The node's store, made on first use: every surface of the node reads this one.
    static func forNode(_ taskId: String) -> OrgThreadsStore {
        if let store = nodes[taskId] { return store }
        let store = OrgThreadsStore(taskId: taskId)
        nodes[taskId] = store
        return store
    }

    /// A disconnect: no node's threads outlive the pairing (`LocalDataReset`).
    static func eraseAll() {
        // A read still out (or asleep between its retries) lands on no store left: it outlives the
        // task that asked for it (`load`), so the generation fence ends it here.
        for store in nodes.values { store.stopFollowing(); store.generation += 1; store.news = nil }
        nodes = [:]
    }

    // MARK: - Live while shown

    /// Surfaces showing this node now: while any does, a change the feed reports is read again.
    @ObservationIgnored private var viewers = 0
    @ObservationIgnored private var signalToken: Int?
    @ObservationIgnored private var refetch: CoalescedRefetch?

    func viewerAppeared() {
        viewers += 1
        guard signalToken == nil else { return }
        signalToken = (signals ?? .shared).listen { [weak self] signal in self?.heard(signal) }
    }

    func viewerLeft() {
        viewers = max(0, viewers - 1)
        if viewers == 0 { stopFollowing() }
    }

    private func stopFollowing() {
        if let signalToken { (signals ?? .shared).stopListening(signalToken) }
        signalToken = nil
        refetch?.cancel()
    }

    /// `threads-changed` for this node (a newer server), a move of the node's status (every server:
    /// its counts are its threads), or a reconnect.
    func heard(_ signal: FeedSignals.Signal) {
        // Shown nowhere: the next surface to open it reads it anyway.
        guard signalToken != nil else { return }
        switch signal {
        case .threadsChanged(let id), .statusChanged(let id):
            guard id == taskId else { return }
        case .resynced:
            break
        case .inboxChanged:
            return
        }
        refetch?.ask()
    }

    /// What the server says now with his changes on their way over it: `threads` as soon as it is drawn
    /// (`draw`). For what an answer decides, never for what the page shows.
    var latest: [OrgThread]? {
        pending.isEmpty ? readThreads : readThreads?.map { t in
            (pending[t.id] ?? []).reduce(t) { OrgThreadModel.optimistic($0, $1.change, now: $1.at) }
        }
    }

    /// What reads brought while he scrolls, in their order: the page takes it once the list stands still.
    @ObservationIgnored private var news: [() -> Void]?

    /// A read brought something (`readThreads` holds it already; `change`: what else the page reads).
    /// The page is not drawn anew under his finger: that takes the main thread for more than a frame. It
    /// waits for the list to stand still, all of it together, so the page never says of a list it does not
    /// show yet that it was read. Nothing on the page, or a failed read on it: drawn at once.
    private func draw(_ change: @escaping () -> Void) {
        if news != nil { news?.append(change); return }
        guard threads != nil, lastRead?.failed != true, moving() else {
            change()
            return redraw()
        }
        news = [change]
        Task { [weak self] in
            let from = CACurrentMediaTime()
            while let self, news != nil, moving(), CACurrentMediaTime() - from < OrgHisScroll.longest {
                try? await Task.sleep(for: .milliseconds(50))
            }
            self?.drawNow()
        }
    }

    /// Whatever waits for the list to stand still is drawn now.
    private func drawNow() {
        guard let waited = news else { return }
        news = nil
        for change in waited { change() }
        redraw()
    }

    /// Recompute what the surfaces draw from the read and the changes on their way.
    private func redraw() {
        guard let drawn = latest else {
            if threads != nil { threads = nil }
            return
        }
        guard drawn != threads else { return }
        threads = drawn
        OrgHisScroll.draws += 1
    }

    /// The node's row reads its counts off the task's status: predicted from the list as drawn
    /// now, and made again from it each time the server speaks while writes are out or just
    /// answered (the status the server derived for the first of two acts is not the last word).
    private func predictNode() -> () -> Void {
        guard readThreads != nil, let tasks = tasksStore() else { return {} }
        // A read that brought none of the threads the counts name cannot be counted from.
        if readThreads?.isEmpty == true, (shownCount ?? 0) > 0 { return {} }
        return tasks.predictStatus(taskId, live: { [weak self] in self?.writesOut ?? false }) { [weak self] row in
            guard let self else { return row.userStatus }
            // Once its status carried counts, the server counts this node: a prediction of none
            // left (no `threads` at all) must still be counted up again.
            if row.userStatus?.threads != nil { self.counted = true }
            // A done thread counts for nothing with threads_close_settled on (OrgThreadDoneKind).
            return OrgThreadModel.status(row.userStatus, withThreadsOf: self.threads ?? [], counted: self.counted,
                                         now: AppClock.now(), doneKinds: OrgThreadDoneKind.Switches(ServerClientSettings.shared.isOn))
        }
    }

    private var writesOut: Bool {
        !pending.isEmpty || Date().timeIntervalSince(settledAt) < Self.settleSeconds
    }

    /// How long after a write's answer the server's derived status for an EARLIER write may still land.
    nonisolated static let settleSeconds: Double = 3

    /// One change of his on its way.
    struct Change { let threadId: String; let change: OrgThreadChange; let at: Date; let token: Int }

    /// His change shows now.
    private func begin(_ threadId: String, _ change: OrgThreadChange) -> Change {
        pendingSeq += 1
        let c = Change(threadId: threadId, change: change, at: AppClock.now(), token: pendingSeq)
        // His newer change of a kind stands in place of the older; what he read stands beside every other.
        let older = (pending[threadId] ?? []).filter { change.kind == nil || $0.change.kind != change.kind }
        pending[threadId] = older + [(change, c.at, c.token)]
        redraw()
        return c
    }

    /// The write was answered. Saved: the change is part of the list now, so nothing draws back
    /// while the read after it is out, also when a newer tap on the same thread is still on its
    /// way (that one stays laid over it). Only the change this token made leaves `pending`.
    private func settle(_ c: Change, saved: Bool) {
        settledAt = Date()
        // A read that left before this answer is older than the change, but every write is read
        // again after its answer, and that newer read supersedes it (`generation`).
        if saved, var list = readThreads, let i = list.firstIndex(where: { $0.id == c.threadId }) {
            list[i] = OrgThreadModel.optimistic(list[i], c.change, now: c.at)
            readThreads = list
        }
        let left = pending[c.threadId]?.filter { $0.token != c.token } ?? []
        pending[c.threadId] = left.isEmpty ? nil : left
        redraw()
    }

    /// How often a page whose read failed asks again while it is on screen (`OrgNodePage`).
    nonisolated static let retrySeconds: Double = 5

    /// On screen: on a list only a read by id brought (a thread past the newest closed ones), so
    /// a reveal reads it by id again rather than trust that copy (`OrgThreadRevealModel`).
    var byIdOnly: Set<String> { Set(foundById.keys).subtracting(listIds) }

    private func take(_ entry: OrgThreadsCache.Entry) {
        OrgThreadsPerf.step("copyTaken")
        readThreads = entry.threads
        redraw()
        listIds = Set(entry.threads.map(\.id))
        shownCount = entry.shownCount
        closedCount = entry.closedCount
        fromCache = true
    }

    /// The phone's last copy from disk, before the first read answers (a page opened offline).
    func hydrate() async {
        OrgThreadsPerf.step("hydrate")
        guard threads == nil, let entry = await cache?.load(taskId), threads == nil else { return }
        take(entry)
    }

    /// Read ahead, before anyone opens the list (a task's chat with Threads on): the phone's copy
    /// first, then one read unless one already answered or is on its way, so the Threads sheet opens
    /// on what is there instead of "Loading threads…" (2026-12-09, the user: opening Threads from a
    /// chat waited a long time on a read that could have started when the chat opened).
    func warm() async {
        await hydrate()
        guard lastRead == nil, !loading else { return }
        await load()
    }

    /// The native refresh task can be cancelled once the pull ends: the read goes on (`load`). The
    /// asks the cards show are read beside it, in a task of their own for the same reason: awaited
    /// inside the pull's task (6f4a4b0f4a), the pull ending cancelled that read.
    func refresh() async {
        let asks = Task { await self.askRead() }
        await load()
        await asks.value
    }

    /// One read of the list, in a task of its own: the caller's task ending (a view's `.task` that
    /// SwiftUI cancels as it rebuilds the view, a pull that ends) never ends the read. Every surface
    /// of the node shares this store, and some start no read while one is out (`warm`, the retry
    /// loops): a read cancelled while it was the newest left the page on "Loading threads…" with
    /// nothing asking again and no read failed (2026-12-16, main CI: 45 s on it). A newer load still
    /// supersedes it through the generation fence.
    func load() async {
        await Task { await self.loadNow() }.value
    }

    private func loadNow() async {
        generation += 1
        let gen = generation
        refetch?.readBegins()
        recallHeld()
        let started = Date()
        loading = true
        defer { if gen == generation { loading = false; refetch?.readEnded() } }
        do {
            let read: OrgThreadsRead
            do {
                read = try await self.read()
            } catch let first as APIError where macAway(first) {
                // A refresh needs the same reconnect window as a first read, even with threads on screen.
                read = try await retryUnavailable(gen: gen)
            }
            guard gen == generation else { return }
            OrgThreadsPerf.step("readAnswered")
            listIds = Set(read.threads.map(\.id))
            wholes = wholes.filter { listIds.contains($0.key) }
            readThreads = Self.merged(read.threads.map { t in wholes[t.id].map { t.filled(from: $0) } ?? t }, keeping: foundById)
            findSent(asked: started)
            draw {
                // A failed read by id is asked again now that the list could be read.
                self.probes = self.probes.filter { $0.value.result != .failed }
                self.shownCount = read.shownCount
                self.closedCount = read.closedCount
                self.error = nil
                self.fromCache = false
                self.lastRead = .init(startedAt: started, failed: false)
            }
            OrgReadNews.shared.answered()
            cache?.save(taskId, threads: read.threads, shownCount: read.shownCount, closedCount: read.closedCount)
            // A thread only a read by id holds is asked again: it may be gone since.
            for id in byIdOnly { Task { await probe(id) } }
        } catch {
            guard gen == generation else { return }
            if (error as? APIError)?.isCancelled == true || error is CancellationError {
                // It brought nothing: the changes it was to bring are asked for again.
                if signalToken != nil { refetch?.ask() }
                return
            }
            // Nothing on the page yet: the phone's copy, if it holds one, before the page says
            // it could not load (a read that failed before the copy came off the disk).
            if threads == nil { await hydrate() }
            guard gen == generation else { return }
            drawNow()
            lastRead = .init(startedAt: started, failed: true)
            self.error = Self.readError(hasThreads: threads != nil, fromCache: fromCache, cause: error as? APIError)
            AppLog.warn("org", "threads load failed", ["taskId": taskId, "error": error.localizedDescription])
        }
    }

    /// The Mac could not be asked just now. A cloud companion before 2026-12-25 says it for the Mac in words
    /// that sound final: that a task whose threads are on this page keeps none (its own settings, not the Mac's).
    private func macAway(_ e: APIError) -> Bool {
        e.isLeaderUnreachableForNow || (e.code == "not_org_node" && readThreads?.isEmpty == false)
    }

    private func retryUnavailable(gen: Int) async throws -> OrgThreadsRead {
        var lastError: Error = APIError.cancelled
        for wait in [2_000, 8_000, 8_000] {
            try await Task.sleep(for: .milliseconds(wait))
            guard gen == generation else { throw CancellationError() }
            do { return try await read() } catch let e as APIError where macAway(e) {
                lastError = e
            }
        }
        throw lastError
    }

    /// The list as read, plus the threads read by id it does not hold (a closed one past the
    /// newest the read brings). The list's own copy wins.
    nonisolated static func merged(_ list: [OrgThread], keeping found: [String: OrgThread]) -> [OrgThread] {
        let ids = Set(list.map(\.id))
        return list + found.values.filter { !ids.contains($0.id) }.sorted { $0.id < $1.id }
    }

    /// `new` in the place of the list's row `old`: when it last had something new is the list read's own
    /// field, kept until the next one, or the card would move with nothing new on it.
    nonisolated static func replacing(_ old: OrgThread, _ new: OrgThread) -> OrgThread {
        var t = new
        t.changedAt = new.changedAt ?? old.changedAt
        // Only a list read says what he can take back.
        t.undoable = new.undoable ?? old.undoable
        t.drawn_to = new.drawn_to ?? old.drawn_to
        return t
    }

    /// After a read by id brought `thread`: the newest read of it wins, so its copy replaces the
    /// one the page holds (an earlier read by id, or a list read older than this one), in place.
    /// `merged` keeps the list's own copy, which is right for a list read and wrong here: a
    /// second push for an old closed thread revealed the copy the first push had read, whatever
    /// the server said since (2026-11-08 review, round 3).
    nonisolated static func afterFound(_ thread: OrgThread, threads: [OrgThread]?) -> [OrgThread] {
        var list = threads ?? []
        if let i = list.firstIndex(where: { $0.id == thread.id }) {
            list[i] = replacing(list[i], thread)
        } else {
            list.append(thread)
        }
        return list
    }

    /// The count the Threads switch shows: the threads for him on the page (or the counts the
    /// page itself names when its read brought none of them); before any read, the node's own
    /// count. Nil, no number, when no read could be made and nothing is on the page: a count of
    /// threads the page cannot show is a claim it cannot back (2026-11-09 fleet run: "Threads 14"
    /// over "Couldn't load the threads").
    nonisolated static func tabCount(read: Int?, serverCount: Int?, nodeCount: Int?, readFailed: Bool) -> Int? {
        if let read { return OrgThreadModel.unreadCount(serverCount: serverCount, nodeCount: nodeCount, read: read) ?? read }
        if readFailed { return nil }
        return nodeCount ?? 0
    }

    /// Which server could not reach the Mac, in its own words: every replica answers this (the cloud
    /// companion, the Walnut server on a host), so the phone names none itself.
    nonisolated static func unreachableSentence(_ cause: APIError) -> String {
        if case .server(_, _, let sentence, _, _) = cause {
            let trimmed = sentence.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed.last.map { ".!?".contains($0) } == true ? trimmed : trimmed + "." }
        }
        return "Walnut couldn't reach your Mac for the threads just now."
    }

    nonisolated private static func isOutOfReach(_ cause: APIError) -> Bool {
        if case .network = cause { return true }
        return false
    }

    /// What a failed list read says, by what the page still shows.
    nonisolated static func readError(hasThreads: Bool, fromCache: Bool, cause: APIError? = nil) -> String {
        if let cause, cause.isLeaderUnreachableForNow {
            let kept = hasThreads ? " The threads shown here have not been refreshed." : ""
            return "\(unreachableSentence(cause))\(kept) It will try again automatically."
        }
        if !hasThreads { return "Couldn't load the threads. Pull to try again." }
        // Out of reach, the threads shown are the phone's last copy whether it came off the disk
        // or from a read earlier in this run (every surface of a node shares one store since
        // bfc9160a2e), and the page says what the open's notice says (ThreadPushNavigation Y).
        if fromCache || cause.map(Self.isOutOfReach) == true {
            return "These are the threads as the phone last saw them. Pull to try again."
        }
        return "Couldn't refresh the threads."
    }

    /// After a read by id answered "not his" (404): the copy it had brought goes, unless the list
    /// read brought the thread itself.
    nonisolated static func afterGone(
        _ threadId: String, threads: [OrgThread]?, found: [String: OrgThread], listIds: Set<String>
    ) -> (threads: [OrgThread]?, found: [String: OrgThread]) {
        var found = found
        found[threadId] = nil
        guard !listIds.contains(threadId) else { return (threads, found) }
        return (threads?.filter { $0.id != threadId }, found)
    }

    /// A thread asked for (a push) that the list read does not hold: read it by its id before
    /// the page says it is gone. Found, it joins the list where its state puts it; a 404 is the
    /// only answer that it is no longer there; anything else is a failed check.
    func probe(_ threadId: String) async {
        guard !probing.contains(threadId) else { return }
        probing.insert(threadId)
        defer { probing.remove(threadId) }
        let started = Date()
        do {
            let thread = try await WalnutAPI().orgThread(taskId: taskId, threadId: threadId)
            foundById[threadId] = thread
            readThreads = Self.afterFound(thread, threads: readThreads)
            draw { self.probes[threadId] = .init(startedAt: started, result: .found) }
        } catch APIError.server(let status, _, _, _, _) where status == 404 {
            let after = Self.afterGone(threadId, threads: readThreads, found: foundById, listIds: listIds)
            foundById = after.found
            readThreads = after.threads
            if !listIds.contains(threadId) { cache?.drop(threadId, from: taskId) }
            draw { self.probes[threadId] = .init(startedAt: started, result: .notFound) }
        } catch {
            if let api = error as? APIError, api.isCancelled { return }
            probes[threadId] = .init(startedAt: started, result: .failed)
            AppLog.warn("org", "thread read by id failed", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
        }
    }

    /// The threads read whole, for the words a list read cuts: every later list read is filled from them,
    /// so a card's words are fetched once and not after each list read (2026-12-25: 382 of the 617 thread
    /// reads his phone made in 12 minutes were these, each list read bringing the cut copies back).
    @ObservationIgnored private var wholes: [String: OrgThread] = [:]

    /// One thread's words read whole, for its cut copy (a Conversation opened). An older server
    /// without the route, or a failed read, leaves the cut copy, which says where the rest is.
    func loadWhole(_ threadId: String) async {
        // Read already, and nothing written on it since: the same words would come again.
        if let have = wholes[threadId], have.updatedAt == readThreads?.first(where: { $0.id == threadId })?.updatedAt { return }
        guard let whole = try? await readOne(taskId, threadId) else { return }
        wholes[threadId] = whole
        guard var list = readThreads, let i = list.firstIndex(where: { $0.id == threadId }) else { return }
        let filled = list[i].filled(from: whole)
        guard filled != list[i] else { return }
        list[i] = filled
        readThreads = list
        draw {}
    }

    /// The wait before a write goes again. A seam for WalnutTests.
    @ObservationIgnored var pause: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    /// One thread as the server holds it now (node, thread). A seam for WalnutTests.
    @ObservationIgnored var readOne: (String, String) async throws -> OrgThread = { try await WalnutAPI().orgThread(taskId: $0, threadId: $1) }
    /// His newest change of each kind on a thread ("thread\nkind"): an older one still waiting is never sent over it.
    @ObservationIgnored private var newest: [String: Int] = [:]

    /// The write, sent again by itself while his Mac is out of reach for a moment: his press stays as he
    /// made it meanwhile, with nothing for him to do (`SendRetryPolicy`'s ladder). 2026-12-25: his
    /// Acknowledge met such a moment, went back to Needs you and said "Try again", five times. A refusal
    /// is the server's word and never sent again; nor is an Undo whose answer never came (it may be done).
    /// What goes again does what he pressed for and nothing else: a card's own Acknowledge, which names no
    /// reply, only while the card holds what he saw; an older change never over his newer one of its kind.
    /// An Acknowledge goes again for as long as the Mac is away, half a minute apart: he has read it, and no
    /// length of the gap makes that untrue. Nil: his newer one stands, or an earlier try did it.
    private func writeTillHeard(_ threadId: String, _ edit: OrgThreadEdit) async throws -> OrgThreadWriteAnswer? {
        let began = Date()
        var attempt = 1, mayBeDone = false, changed = false, wrote = false, lastError: Error?
        let saw = readThreads?.first { $0.id == threadId }
        let kind = edit.kind.map { "\(threadId)\n\($0)" }
        pendingSeq += 1
        let mine = pendingSeq
        if let kind { newest[kind] = mine }
        while true {
            wrote = false
            do {
                // Before a card's own Acknowledge goes again: it names no reply, so what the card holds is read
                // first, and it goes only while that is what he saw.
                if attempt > 1, edit == .acknowledge, let saw {
                    let now = try await readOne(taskId, threadId)
                    if mayBeDone, OrgAckStay.acked(now, since: saw) { return nil }
                    guard OrgAckStay.readBase(now) == OrgAckStay.readBase(saw) else { changed = true; throw lastError ?? APIError.cancelled }
                    if let kind, newest[kind] != mine { return nil }
                }
                wrote = true
                return try await write(threadId, edit)
            } catch {
                if changed { throw error }
                let api = error as? APIError
                // An earlier try, whose answer never came, read them.
                if mayBeDone, api?.code == "already_read" { return nil }
                let untouched = api.map(macAway) == true, unheard = SendRetryPolicy.isRetryable(error) || api?.code == "primary_timeout"
                if wrote, !untouched { mayBeDone = true }
                let isUndo = if case .unack = edit { true } else { false }
                guard untouched || (!isUndo && unheard),
                      (edit.onlyReads && unheard) || SendRetryPolicy.shouldRetry(attempt: attempt, elapsed: Date().timeIntervalSince(began)) else { throw error }
                AppLog.info("org", "thread edit goes again", ["taskId": taskId, "threadId": threadId, "attempt": String(attempt), "error": error.localizedDescription])
                lastError = error
                try await pause(SendRetryPolicy.delay(forAttempt: attempt))
                attempt += 1
                if let kind, newest[kind] != mine { return nil }
            }
        }
    }

    /// The watched threads of tasks below, read again. An older server has no such list: asked once. An answer that was on its way
    /// when he wrote, or when a newer read began, is not taken.
    func loadWatchedBelow() async {
        guard !noWatchedBelow, watchWrites == 0 else { return }
        watchReads += 1
        let mine = watchReads
        do {
            let read = try await WalnutAPI().orgThreadsWatched(taskId: taskId)
            if mine == watchReads, read != watchedBelow { watchedBelow = read }
        } catch APIError.server(404, _, _, _, _) { noWatchedBelow = true } catch {
            AppLog.info("org", "watched threads below not read", ["taskId": taskId, "error": error.localizedDescription])
        }
    }

    /// His write on one of those that this list does not hold: drawn at once, then as the server keeps it.
    func editWatchedBelow(_ id: String, of owner: String, _ edit: OrgThreadEdit) async {
        watchReads += 1
        watchWrites += 1
        watchedBelow = watchedBelow.map { $0.id == id ? OrgThreadModel.optimistic($0, .edit(edit), now: Date()) : $0 }
        do { try await WalnutAPI().editOrgThread(taskId: owner, threadId: id, edit) } catch {
            AppLog.warn("org", "watched thread below not changed", ["taskId": owner, "threadId": id, "error": error.localizedDescription])
        }
        watchWrites -= 1
        await loadWatchedBelow()
    }

    /// One action on a thread: the card and the node's count change on the tap, the write goes,
    /// and the threads are read again. A refusal puts the thread and the count back and says so.
    /// True when the server took it (the threads read again since).
    /// `filed`: what the write answered, told before the threads are read again (an Acknowledge's
    /// record, for its Undo).
    @discardableResult
    func edit(_ threadId: String, _ edit: OrgThreadEdit, tells: Bool = true, filed: ((OrgThreadWriteAnswer) -> Void)? = nil) async -> Bool {
        let change = begin(threadId, .edit(edit))
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        let unpredict = predictNode()
        if tells, OrgThreadModel.tellsWhereItWent(after: edit) { tellWhereItWent(threadId) }
        do {
            let answer = try await writeTillHeard(threadId, edit)
            if let answer { filed?(answer) }
            settle(change, saved: answer != nil)
            if error != nil { error = nil }
            await load()
            return true
        } catch {
            settle(change, saved: false)
            refused(unpredict, threadId: threadId)
            AppLog.warn("org", "thread edit failed", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
            // A server put back to an older release reads no reply by its name: ask what this one takes.
            if OrgAckStay.ackIDs(edit).contains(where: OrgThreadItems.isReply), let now = try? await WalnutAPI().status() {
                ServerClientSettings.shared.heard(now)
            }
            await load()
            // Said after the read, which clears a read's own error: the refusal stays on the page.
            drawNow()
            self.error = Self.refusedWords
            refusedThreadId = threadId
            refusedWhy = nil
            return false
        }
    }

    /// The card says why something he did on it did not go; nil: the plain line.
    func refuses(_ threadId: String, _ why: String?) { refusedThreadId = threadId; refusedWhy = why }

    /// How his Undo went: done (the thread drawn as the server returned it), gone (`undo_gone`: that
    /// press can no longer be taken back), or not sent.
    enum UndoOutcome: Equatable { case done, gone, failed }

    /// His Undo of one press (`unack`): nothing is guessed while it goes; done, the thread is drawn as
    /// the answer returned it and the outcome told at once, the list read again after. Refused, the card says why ("Too late to undo." for
    /// `undo_gone`).
    func undo(_ threadId: String, at: String, boxes: [String]) async -> UndoOutcome {
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        do {
            let answer = try await writeTillHeard(threadId, .unack(at: at, boxes: boxes))
            if let t = answer?.thread, var list = readThreads, let i = list.firstIndex(where: { $0.id == threadId }) {
                // The fields a list read adds for his view, kept until the next read brings the server's own.
                var drawn = Self.replacing(list[i], t)
                drawn.shown = t.shown ?? list[i].shown
                drawn.counted = t.counted ?? list[i].counted
                // A write's answer carries no `result_since` (the list read marks it, judged on the
                // whole thread): keep the last read's marks by message id, or a box answered past
                // would say "Still working" again until the next read lands.
                let marked = Set(list[i].messages.filter { $0.result_since == true }.map(\.id))
                for j in drawn.messages.indices where drawn.messages[j].result_since == nil && marked.contains(drawn.messages[j].id) {
                    drawn.messages[j].result_since = true
                }
                list[i] = drawn
                readThreads = list
                redraw()
            }
            error = nil
            // Done on the answer: the press's grey ends now, drawn from the thread the server returned;
            // the list is read again after, never waited for.
            Task { await self.load() }
            return .done
        } catch {
            let gone = Self.undoGone(error)
            AppLog.warn("org", "thread undo refused", ["taskId": taskId, "threadId": threadId, "gone": gone ? "1" : "0", "error": error.localizedDescription])
            refusedThreadId = threadId
            refusedWhy = gone ? OrgAckStay.tooLateWords : nil
            return gone ? .gone : .failed
        }
    }

    /// His Undo of what an agent or Walnut did to it (`undoable`): nothing is guessed while it goes (it may
    /// bring back a thread, or send this one away), the list is read again on the answer. Refused, the card says why.
    func undoChange(_ t: OrgThread, _ change: OrgThread.Undoable, done: () -> Void) async -> UndoOutcome {
        let threadId = t.id
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        busyThreadId = threadId
        defer { busyThreadId = nil }
        do {
            try await WalnutAPI().undoThreadChange(taskId: taskId, threadId: threadId, change, owner: t.owner?.taskId)
            error = nil
            // Before the list is read again: the line he pressed changes its words in one draw.
            done()
            await load()
            return .done
        } catch {
            let gone = Self.undoGone(error)
            AppLog.warn("org", "thread change undo refused", ["taskId": taskId, "threadId": threadId, "kind": change.kind, "gone": gone ? "1" : "0", "error": error.localizedDescription])
            // The list as it stands now: a change that can no longer be taken back is on it no more.
            await load()
            refusedThreadId = threadId
            refusedWhy = Self.changeRefusal(error)
            return gone ? .gone : .failed
        }
    }

    /// Why a change cannot be taken back: the server's own sentence, written for him (thread-undo-words.ts:
    /// it was undone already, or one of the threads waits on his decision); nil says the plain line. Pure.
    nonisolated static func changeRefusal(_ error: Error) -> String? {
        guard undoGone(error), let api = error as? APIError, case .server(_, _, let words, _, _) = api else { return nil }
        return words.isEmpty ? OrgAckStay.tooLateWords : words
    }

    /// The refusal of an Undo whose press has no record left (server threads-store.ts `undo_gone`). Pure.
    nonisolated static func undoGone(_ error: Error) -> Bool {
        guard let api = error as? APIError, case .server(_, let code, _, _, _) = api else { return false }
        return code == "undo_gone"
    }

    /// What a refused change says, short: the card is back where it was.
    nonisolated static let refusedWords = "Couldn't update the thread. It is back as it was. Try again."

    /// A refused write: the count goes back, and is made again from the list as drawn now if
    /// another change of this node is still on its way. The notice about it goes too.
    private func refused(_ unpredict: () -> Void, threadId: String) {
        unpredict()
        _ = predictNode()
        if notice?.threadId == threadId { notice = nil }
    }

    private func tellWhereItWent(_ threadId: String) {
        if let text = OrgThreadModel.movedNotice(threadId, threads: threads ?? [], now: AppClock.now(),
                                                 doneKinds: OrgThreadDoneKind.Switches(ServerClientSettings.shared.isOn)) {
            notice = Notice(text: text, threadId: threadId)
        }
    }

    /// A Follow up into the node's chat, filed under the thread. True when the server took it.
    /// `marksCard`: a refusal is said on the card (a choice he tapped); the box says its own ("Not sent").
    /// `staysInPlace`: the list holds the card as at his choice (threads_ack_stays), so no line says it moved.
    /// `draftKey`: the field they were typed in, when it is not the card's own (they come back there).
    /// `asMessage`: drawn on the card at once (`OrgThreadSent`); an option he pressed is marked on its decision instead.
    /// `press`: the question they answer.
    /// `on`: the reply that says it, on the lighter page.
    func followUp(_ threadId: String, sessionId: String, text: String, images: [SelectedImage] = [], marksCard: Bool = false,
                  staysInPlace: Bool = false, draftKey: String? = nil, asMessage: Bool = true, press: OrgThreadPress? = nil,
                  on: OrgThreadSent.On? = nil, reach: OrgThreadItems.Reach? = nil, drew: String? = nil) async -> FollowUpOutcome {
        let row = asMessage || on != nil ? says(threadId, text, ref: nil, on: on) : nil
        return await followUpSent(threadId, sessionId: sessionId, text: text, images: images, marksCard: marksCard, press: press, question: press?.ask,
                                  tells: !staysInPlace, typedIn: draftKey, reach: reach, drew: drew, row: row)
    }

    /// What a box's "Not sent" line says when the server cannot take a box yet (no `thread-box-v1`).
    nonisolated static let boxUpdatingWords = "Not sent: Walnut is updating. Try again in a minute."

    /// How a Follow up went: taken, or not sent with the words its box's line says (nil: the plain line).
    /// `queued`: the companion holds it for the Mac, which has not filed it yet (nothing is read).
    enum FollowUpOutcome: Equatable {
        case taken, queued, notSent(String?)
        /// His Acknowledge of a decision that was answered in the meantime: nothing went, and the list was read again.
        case elsewhere
        /// His words left the box (taken, or held by the companion for the Mac).
        var went: Bool { self == .taken || self == .queued }
    }

    /// A Follow up from one box's own field (threads_box_input): it names the box (`box`), and
    /// goes only to a server that says it takes one, asked right before this send (a server
    /// rolled back since the last read would read the whole card). His words stay in the box
    /// when it is not sent. `heard` runs the moment the server took it, before the box reads
    /// (the web's boxWords then heard): the box greys where it stands, never gone and back.
    /// `staysInPlace`: the list keeps the card where it stands (threads_ack_stays), so no line says
    /// it moved. `question`: the one they answer, where that reply asks it. `shown`: the list was read since, and holds them.
    func followUpBox(_ threadId: String, sessionId: String, box: OrgThreadBoxes.Ref, draftKey: String?, text: String,
                     images: [SelectedImage] = [], marksCard: Bool = false, staysInPlace: Bool = false, asMessage: Bool = true, question: String? = nil,
                     on: OrgThreadSent.On? = nil, reach: OrgThreadItems.Reach? = nil, drew: String? = nil, heard: (@MainActor () -> Void)? = nil,
                     shown: (@MainActor () -> Void)? = nil) async -> FollowUpOutcome {
        let row = asMessage || on != nil ? says(threadId, text, ref: box, on: on) : nil
        let settings = ServerClientSettings.shared
        await settings.refresh()
        guard settings.takesBox else {
            unsays(threadId, row: row)
            if marksCard { refuses(threadId, Self.boxUpdatingWords) }
            AppLog.info("org", "box follow-up held: the server does not take a box", ["taskId": taskId, "threadId": threadId])
            return .notSent(Self.boxUpdatingWords)
        }
        return await followUpSent(threadId, sessionId: sessionId, text: text, images: images, marksCard: marksCard, box: box, question: question,
                                  tells: !staysInPlace, typedIn: draftKey, reach: reach, drew: drew, heard: heard, shown: shown, row: row)
    }

    /// The send itself; a refusal carries its own "Not sent: ..." words when it has them.
    private func followUpSent(_ threadId: String, sessionId: String, text: String, images: [SelectedImage],
                              marksCard: Bool = false, box: OrgThreadBoxes.Ref? = nil, press: OrgThreadPress? = nil, question: String? = nil,
                              tells: Bool = true, typedIn: String? = nil, reach: OrgThreadItems.Reach? = nil, drew: String? = nil, heard: (@MainActor () -> Void)? = nil,
                              shown: (@MainActor () -> Void)? = nil, row said: String? = nil) async -> FollowUpOutcome {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !images.isEmpty else { unsays(threadId, row: said); return .notSent(nil) }
        busyThreadId = threadId
        defer { busyThreadId = nil }
        let was = readThreads?.first { $0.id == threadId }, had = Set(was?.messages.map(\.id) ?? [])
        // The question of a letter or of a Board is answered there, in the same press.
        let asks = OrgThreadHeld.answered(by: press?.ask ?? question, on: was)
        // His reply makes it the node's move: out of his view at once, the node's count with it. A
        // box's reads that box alone (`boxFollowUp`), once the server took it: the box keeps its
        // place while it sends, as on the web.
        let acks = OrgDecisionAck.reads(words)
        // An answer of his: his Acknowledge of the same decision that has not gone yet goes no more.
        if !acks, let was { OrgDecisionAcks.shared.undo(OrgDecisionAck.key(.init(id: press?.ask ?? question ?? (box == nil ? was.askId : nil), to: box), on: was)) }
        let change = box == nil ? begin(threadId, acks ? .decisionAck(ask: press?.ask) : .answered(ask: press?.ask, reach: reach)) : nil
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        let unpredict = box == nil ? predictNode() : {}
        let draftKey = typedIn ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId)
        let payloads = await SelectedImage.buildPayloads(images.map(\.jpegData))
        // The same words and pictures sent again (Send after an answer that never came back) are the
        // same send, under the id the first try had: never a second message (`SendAttemptIds`).
        // His Acknowledge comes with its decision's key, whose one id every screen sends it under (`OrgDecisionAck.send`).
        let attempt = acks ? draftKey : OrgThreadAsked.attempt(draft: draftKey, question: question, to: typedIn == nil ? box : nil)
        let messageId = SendAttemptIds.id(attempt, fingerprint: acks ? "" : SendAttemptIds.fingerprint(words, images: payloads))
        let (row, rows) = OrgThreadSent.named(sent[threadId] ?? [], row: said, key: messageId)
        if row != nil { sent[threadId] = rows }
        let receipt: SessionSendReceipt
        do {
            if let asks {
                let went = try await OrgThreadHeld.send(asks.way(words, pick: press?.pick), images: payloads, messageId: messageId,
                                                        pressedAgo: acks ? OrgDecisionAcks.shared.pressedAgo(draftKey) : nil)
                if went == .failed { throw OrgThreadHeld.notHandedOn }
                receipt = .init(messageId: messageId, queued: went == .queued)
            } else {
                receipt = try await fileInChat(threadId, sessionId: sessionId, text: words, images: payloads, messageId: messageId, box: box, press: press, drew: drew,
                                               draftKey: draftKey, drawn: acks ? nil : rows.first { $0.row == row }?.message)
            }
            // The words leave their field's draft on disk, then their send id goes, both before the list is read:
            // Walnut ended in between, the same words are the same send, never a second message.
            ComposerDrafts.shared.taken(draftKey)
            // An Acknowledge kept for his Mac closes nothing yet: pressed again, it is the same send.
            if !(acks && receipt.queued) { SendAttemptIds.taken(attempt, id: messageId) }
        } catch {
            // A refusal for good spends the id; no answer keeps it for the retry (`settle`).
            SendAttemptIds.settle(attempt, id: messageId, after: error)
            unsays(threadId, row: row)
            if let change { settle(change, saved: false) }
            refused(unpredict, threadId: threadId)
            AppLog.warn("org", "thread follow-up failed", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
            if acks, OrgDecisionAck.isElsewhere(error) {
                await load()
                return .elsewhere
            }
            if marksCard { refuses(threadId, Self.notSentWords(error)) }
            return .notSent(Self.notSentWords(error))
        }
        let sentAt = Date()
        self.change(threadId, row: row) { if receipt.queued { $0.held = true } else { $0.takenAt = sentAt } }
        // A send the companion holds has not reached the Mac yet, so the next read still shows it:
        // the card goes back to what the server keeps, and says the follow-up went.
        if receipt.queued {
            if acks { unsays(threadId, row: row) }
            if let change { settle(change, saved: false) }
            refused(unpredict, threadId: threadId)
        } else if let box {
            heard?()
            settle(begin(threadId, acks ? .decisionAck(ask: question ?? "") : .boxFollowUp(box.seen(upTo: drew, on: was), reach: reach)), saved: true)
            _ = predictNode()
        } else if let change {
            settle(change, saved: true)
        }
        // It is over at the receipt: the field and the card take his next words now. The list is read after, never waited for: with
        // his Mac away that read took 33 s, and the reply he wrote under the option he had just pressed could not be sent.
        Task {
            await load()
            // After the read, which brings his words onto the card: a line for the moment before would come and go.
            if !acks, followUpSentAt[threadId].map({ $0 < sentAt }) ?? true {
                hadBefore[threadId] = had
                followUpSentAt[threadId] = sentAt
            }
            if tells { tellWhereItWent(threadId) }
            shown?()
        }
        return receipt.queued ? .queued : .taken
    }

    /// His words into the node's chat, filed under the thread.
    private func fileInChat(_ threadId: String, sessionId: String, text: String, images: [ImagePayload], messageId: String,
                            box: OrgThreadBoxes.Ref?, press: OrgThreadPress?, drew: String?, draftKey: String, drawn: OrgThreadMessage?) async throws -> SessionSendReceipt {
        // The thread first: through the companion the words reach the Mac without it, and the
        // thread he answered stayed on his view (2026-11-10). An older Mac, or one out of
        // reach, answers an error: the words still go, filed by Walnut's own pick.
        do {
            try await WalnutAPI().announceThreadFollowUp(taskId: taskId, threadId: threadId, messageId: messageId)
        } catch {
            AppLog.warn("org", "thread follow-up not announced", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
        }
        // Held for the Mac, they stand on the card meanwhile; let go unsent, they come back to this field.
        HeldSessionSends.expect(messageId: messageId, origin: .thread(draftKey: draftKey, row: drawn))
        return try await WalnutAPI().sendThreadFollowUp(sessionId: sessionId, threadId: threadId, text: text, images: images, messageId: messageId, box: box, press: press,
                                                         drew: drew)
    }

    /// A refusal that says why in the box's own words (`Not sent: <host> is updating Walnut ...`,
    /// a picture refused): those words, as they are; any other failure: nil (the plain line).
    nonisolated static func notSentWords(_ error: Error) -> String? {
        guard let api = error as? APIError, case .server(_, _, let message, _, _) = api, message.hasPrefix("Not sent: ") else { return nil }
        return message
    }
}
