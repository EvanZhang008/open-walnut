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
    /// What every surface draws: the last read with the user's changes still on their way laid over it.
    /// nil until the first read answers.
    private(set) var threads: [OrgThread]?
    /// The threads of tasks below that the user watches, listed here now or not (`OrgLightWatchReads`).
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
    /// The threads with a change by the user on its way.
    var writing: Set<String> { Set(pending.keys) }
    /// When the last write was answered: the server's statuses for it may still be on their way.
    @ObservationIgnored private var settledAt = Date.distantPast
    /// The server counts this node's threads into its status (seen once on its row).
    @ObservationIgnored private var counted = false
    private(set) var error: String?
    /// The thread whose last change was refused: its card, back where it was, says so itself, so
    /// the reason is visible wherever the list is scrolled (a card acted on leaves at once, and a
    /// failed write brings it back with the error). Cleared by its next change.
    private(set) var refusedThreadId: String?
    /// What that card says instead of `refusedWords` (nil: those): "Too late to undo." for an Undo
    /// whose press can no longer be taken back.
    private(set) var refusedWhy: String?
    /// How many threads the user's view shows by the server's count in the last read (nil: an older
    /// server that sends none).
    private(set) var shownCount: Int?
    /// All the node's closed threads by the server's count (the read brings the newest only).
    private(set) var closedCount: Int?
    /// The thread an action is running on (its buttons wait).
    private(set) var busyThreadId: String?
    private(set) var loading = false
    /// The threads with something of his that waits for Walnut to be back, kept on this phone (`KeptWrites`): their cards say so.
    private(set) var waiting: [String: Set<String>] = [:]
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
    /// What of thread `id` he answered with a send the server holds (`OrgLightCard.thing`), each with that send's id.
    func held(on id: String) -> [String: String] {
        Dictionary((sent[id] ?? []).compactMap { s in s.held ? s.on?.thing.map { ($0, s.key) } : nil }) { _, new in new }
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
         askRead: (@MainActor () async -> Void)? = nil) {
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
        OrgCardPage.eraseAll()
        OrgHadOnScreen.shared.eraseAll()
        // A read still out (or asleep between its retries) lands on no store left: it outlives the
        // task that asked for it (`load`), so the generation fence ends it here.
        for store in nodes.values { store.stopFollowing(); store.generation += 1 }
        nodes = [:]
        KeptWrites.endRun()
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

    /// Recompute what the surfaces draw from the read and the changes on their way.
    private func redraw() {
        let drawn = pending.isEmpty ? readThreads : readThreads?.map { t in
            (pending[t.id] ?? []).reduce(t) { OrgThreadModel.optimistic($0, $1.change, now: $1.at) }
        }
        guard let drawn else {
            if threads != nil { threads = nil }
            return
        }
        guard drawn != threads else { return }
        threads = drawn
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
    private func begin(_ threadId: String, _ change: OrgThreadChange, at: Date? = nil) -> Change {
        pendingSeq += 1
        let c = Change(threadId: threadId, change: change, at: at ?? AppClock.now(), token: pendingSeq)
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
    /// on what is there instead of "Loading threads…": the read can start when the chat opens, so
    /// opening Threads from a chat does not have to wait for it.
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
            // A failed read by id is asked again now that the list could be read.
            probes = probes.filter { $0.value.result != .failed }
            shownCount = read.shownCount
            closedCount = read.closedCount
            self.error = nil
            fromCache = false
            lastRead = .init(startedAt: started, failed: false)
            redraw()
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
            probes[threadId] = .init(startedAt: started, result: .found)
            redraw()
        } catch APIError.server(let status, _, _, _, _) where status == 404 {
            let after = Self.afterGone(threadId, threads: readThreads, found: foundById, listIds: listIds)
            foundById = after.found
            readThreads = after.threads
            if !listIds.contains(threadId) { cache?.drop(threadId, from: taskId) }
            probes[threadId] = .init(startedAt: started, result: .notFound)
            redraw()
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
        redraw()
    }

    /// The wait before a write goes again. A seam for WalnutTests.
    @ObservationIgnored var pause: (TimeInterval) async throws -> Void = { await KeptWrites.pause($0) }
    /// How his words go, and his Undo of what an agent did (`posts`, `undoThreadChange`). Seams for WalnutTests.
    @ObservationIgnored var post: ((String, KeptWrites.Words, [ImagePayload]) async throws -> SessionSendReceipt)?
    @ObservationIgnored var takeBack: (String, String, OrgThread.Undoable, String?) async throws -> Void = {
        try await WalnutAPI().undoThreadChange(taskId: $0, threadId: $1, $2, owner: $3)
    }
    /// One thread as the server holds it now (node, thread). A seam for WalnutTests.
    @ObservationIgnored var readOne: (String, String) async throws -> OrgThread = { try await WalnutAPI().orgThread(taskId: $0, threadId: $1) }

    // MARK: - What he presses and writes, kept till it is answered

    /// Every write of a card goes here (`KeptWrites.carry`): kept on this phone from his press till the server answers it, sent
    /// again by itself while his Mac is out of reach, and the card says so meanwhile.
    /// 2026-12-25: his Acknowledge met such a moment, went back to Needs you and said "Try again", five times. 2026-12-29: four
    /// more waited 50 minutes in the app's memory, where iOS ending the app would have lost them.
    private func carry<T: Sendable>(_ w: KeptWrites.Write, resumed: Bool = false, waits: @escaping () -> Void = {}, refused: @escaping (Error) async -> Bool = { _ in true },
                                    _ attempt: @escaping (_ late: Bool, _ unheard: Bool) async throws -> T?) async throws -> T? {
        defer {
            let left = waiting[w.thread]?.subtracting([w.id]) ?? []
            if waiting[w.thread] != nil { waiting[w.thread] = left.isEmpty ? nil : left }
        }
        let verdict: (Error) -> KeptWrites.Verdict = { [weak self] error in
            // A companion that says it for the Mac in words that sound final (`macAway`).
            if let api = error as? APIError, !api.isLeaderUnreachableForNow, self?.macAway(api) == true { return .failed }
            return KeptWrites.verdict(error)
        }
        let says = { [weak self] in
            self?.waiting[w.thread, default: []].insert(w.id)
            waits()
        }
        // His Acknowledge of a decision: the decision is read again first when it waited.
        if w.words?.ack != nil {
            return try await OrgDecisionAcks.shared.carry(w, resumed: resumed, pause: pause, verdict: verdict, waits: says,
                                                          reads: { [self] in try await OrgDecisionAck.asks($0, $1, readOne: readOne) }) { try await attempt(false, false) }
        }
        return try await KeptWrites.carry(w, resumed: resumed, pause: pause, verdict: verdict, waits: says, refused: refused, attempt)
    }

    /// An edit, till the server answers it. What goes again does what he pressed for and nothing else: a card's own Acknowledge,
    /// which names no reply, and his look at a watched one go only while the card holds what he saw. Nil: his newer one stands,
    /// an earlier try did it, or there is nothing left to do.
    /// `sends`: how it goes, for a thread of another task's list.
    private func carryEdit(_ w: KeptWrites.Write, resumed: Bool, waits: @escaping () -> Void = {}, sends: ((OrgThreadEdit) async throws -> OrgThreadWriteAnswer)? = nil) async throws -> OrgThreadWriteAnswer? {
        guard case .edit(let edit, let saw) = w.what else { return nil }
        return try await carry(w, resumed: resumed, waits: waits) { [self] late, unheard in
            if late, let saw {
                let now = try await readOne(w.node, w.thread)
                try KeptWrites.stillOn()
                // Read since. By an earlier try of this press, its record is his Undo's; elsewhere, there is nothing of it to undo.
                if edit == .acknowledge, OrgAckStay.acked(now, since: saw) { return unheard ? OrgThreadWriteAnswer(thread: now, ackUndo: now.ackUndo?.records ?? []) : nil }
                guard OrgAckStay.readBase(now) == OrgAckStay.readBase(saw) else {
                    // What came to a watched one since he looked keeps its dot.
                    if edit == .watchSeen { return nil }
                    throw KeptWrites.Changed()
                }
            }
            do { return if let sends { try await sends(edit) } else { try await write(w.thread, edit) } } catch let e as APIError where unheard && (e.code == "already_read" || Self.undoGone(e)) {
                // An earlier try, whose answer never came, did it.
                return nil
            }
        }
    }
    private func keep(_ threadId: String, _ edit: OrgThreadEdit) -> KeptWrites.Write {
        KeptWrites.keep(node: taskId, thread: threadId, .edit(edit, saw: edit == .acknowledge || edit == .watchSeen ? readThreads?.first { $0.id == threadId } : nil), over: edit.over)
    }

    /// The app is in front (at launch too): what waits goes now, and what an ended run left is drawn again and carried on.
    static func resumeKept() {
        guard AppConfig.serverURL != nil else { return }
        KeptWrites.wake()
        for w in KeptWrites.left() {
            Task {
                // Pressed on a letter's page or a task's card: no list of threads has it.
                if w.words?.ack != nil, w.thread.isEmpty { await OrgDecisionAcks.shared.resume(w) } else { await forNode(w.node).resume(w) }
            }
        }
    }
    func resume(_ w: KeptWrites.Write) async {
        AppLog.info("org", "kept write carried on", ["taskId": w.node, "threadId": w.thread, "id": w.id])
        switch w.what {
        case .edit(let edit, _):
            await carried(w, edit, resumed: true)
            // His Undo of it, kept at its answer.
            if KeptWrites.isTakenBack(w), let undo = KeptWrites.all().last(where: { $0.node == w.node && $0.thread == w.thread && $0.id != w.id && $0.at > w.at }),
               let mine = KeptWrites.takeOver(node: w.node, thread: w.thread, undo.what) { await resume(mine) }
        case .undoChange: _ = await carried(undo: w, resumed: true) {}
        case .words(let words): await resume(w, words)
        }
    }
    /// He pressed Undo on a press the server has not answered (`box` nil: the card's own): kept with it, so an app that ends in
    /// between takes it back too. The page sends the Undo itself while it is there.
    func undoesLater(_ threadId: String, box: String?) {
        KeptWrites.takeBack(node: taskId, thread: threadId) { e in
            guard let box else { if case .snooze = e { return true }; return e == .acknowledge || OrgAckStay.isAcknowledge(e) }
            return OrgAckStay.ackIDs(e).contains(box)
        }
    }

    /// Why one that is over did not go, in the words its card says; nil: the plain line.
    private static func whyNot(_ error: Error) -> String? { (error as? KeptWrites.TooLate)?.words }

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
        let w = KeptWrites.keep(node: owner, thread: id, .edit(edit, saw: edit == .watchSeen ? watchedBelow.first { $0.id == id } : nil), over: edit.over)
        do { _ = try await carryEdit(w, resumed: false, sends: { try await WalnutAPI().editOrgThread(taskId: owner, threadId: id, $0) }) } catch {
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
    func edit(_ threadId: String, _ edit: OrgThreadEdit, tells: Bool = true, waits: @escaping () -> Void = {}, filed: ((OrgThreadWriteAnswer) -> Void)? = nil) async -> Bool {
        await carried(keep(threadId, edit), edit, tells: tells, waits: waits, filed: filed)
    }
    @discardableResult
    private func carried(_ w: KeptWrites.Write, _ edit: OrgThreadEdit, resumed: Bool = false, tells: Bool = false, waits: @escaping () -> Void = {},
                         filed: ((OrgThreadWriteAnswer) -> Void)? = nil) async -> Bool {
        let threadId = w.thread
        let change = begin(threadId, .edit(edit), at: resumed ? w.at : nil)
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        let unpredict = predictNode()
        if tells, OrgThreadModel.tellsWhereItWent(after: edit) { tellWhereItWent(threadId) }
        do {
            let answer = try await carryEdit(w, resumed: resumed, waits: waits)
            if let answer {
                filed?(answer)
                // He pressed Undo on it meanwhile: on disk now, before the list is read. The page, or `resume`, sends it.
                if KeptWrites.isTakenBack(w) {
                    if case .snooze = edit { _ = KeptWrites.keep(node: taskId, thread: threadId, .edit(.snooze(""), saw: nil), later: true) }
                    else if let press = OrgAckStay.filedPress(answer.ackUndo, boxes: OrgAckStay.ackIDs(edit)) {
                        _ = KeptWrites.keep(node: taskId, thread: threadId, .edit(.unack(at: press.at, boxes: press.boxes), saw: nil), later: true)
                    }
                }
            }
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
            self.error = Self.whyNot(error) ?? Self.refusedWords
            refusedThreadId = threadId
            refusedWhy = Self.whyNot(error)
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
    func undo(_ threadId: String, at: String?, boxes: [String], waits: @escaping () -> Void = {}) async -> UndoOutcome {
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        do {
            let edit = OrgThreadEdit.unack(at: at, boxes: boxes)
            let answer = try await carryEdit(KeptWrites.takeOver(node: taskId, thread: threadId, .edit(edit, saw: nil)) ?? keep(threadId, edit), resumed: false, waits: waits)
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
            refusedWhy = gone ? OrgAckStay.tooLateWords : Self.whyNot(error)
            return gone ? .gone : .failed
        }
    }

    /// His Undo of what an agent or Walnut did to it (`undoable`): nothing is guessed while it goes (it may
    /// bring back a thread, or send this one away), the list is read again on the answer. Refused, the card says why.
    func undoChange(_ t: OrgThread, _ change: OrgThread.Undoable, done: @escaping () -> Void) async -> UndoOutcome {
        await carried(undo: KeptWrites.keep(node: taskId, thread: t.id, .undoChange(change, owner: t.owner?.taskId)), resumed: false, done: done)
    }
    private func carried(undo w: KeptWrites.Write, resumed: Bool, done: () -> Void) async -> UndoOutcome {
        guard case .undoChange(let change, let owner) = w.what else { return .failed }
        let threadId = w.thread
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        if !resumed { busyThreadId = threadId }
        // The card's other keys never wait for a Walnut that is away.
        let free = { [weak self] in if self?.busyThreadId == threadId { self?.busyThreadId = nil } }
        defer { if !resumed { free() } }
        do {
            _ = try await carry(w, resumed: resumed, waits: free) { _, unheard in
                do { try await self.takeBack(w.node, threadId, change, owner) } catch where unheard && Self.undoGone(error) {
                    // An earlier try, whose answer never came, took it back.
                }
                return true
            }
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
            refusedWhy = Self.changeRefusal(error) ?? Self.whyNot(error)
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
    /// `on`: the reply that says it, on the lighter page. `back`: they were held on this phone (`queued`), and Walnut, back, did not
    /// take them after all.
    func followUp(_ threadId: String, sessionId: String, text: String, images: [SelectedImage] = [], marksCard: Bool = false,
                  staysInPlace: Bool = false, draftKey: String? = nil, asMessage: Bool = true, press: OrgThreadPress? = nil,
                  on: OrgThreadSent.On? = nil, reach: OrgThreadItems.Reach? = nil, drew: String? = nil, later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        let row = asMessage || on != nil ? says(threadId, text, ref: nil, on: on) : nil
        return await followUpSent(threadId, sessionId: sessionId, text: text, images: images, marksCard: marksCard, press: press, question: press?.ask,
                                  tells: !staysInPlace, typedIn: draftKey, asMessage: asMessage, reach: reach, drew: drew, row: row, later: later)
    }

    /// What a box's "Not sent" line says when the server cannot take a box yet (no `thread-box-v1`).
    nonisolated static let boxUpdatingWords = "Not sent: Walnut is updating. Try again in a minute."

    /// How a Follow up went: taken, or not sent with the words its box's line says (nil: the plain line).
    /// `queued`: it is kept for the Mac, by the companion or on this phone, and not filed yet (nothing is read).
    enum FollowUpOutcome: Equatable {
        case taken, queued, notSent(String?)
        /// A decision that was answered or asked in other words in the meantime: his option or his Acknowledge is not on it, and the list was read again.
        case elsewhere
        /// His words left the box (taken, or kept for the Mac).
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
                     shown: (@MainActor () -> Void)? = nil, later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        let row = asMessage || on != nil ? says(threadId, text, ref: box, on: on) : nil
        return await followUpSent(threadId, sessionId: sessionId, text: text, images: images, marksCard: marksCard, box: box, question: question,
                                  tells: !staysInPlace, typedIn: draftKey, asMessage: asMessage, reach: reach, drew: drew, heard: heard, shown: shown,
                                  row: row, later: later)
    }

    /// His press of Acknowledge on the question `asked` of `t`, as it goes and is kept: what words typed for that question name
    /// (`answerFromCard`), under the decision's own `key`, never in a field of his. `send`: it goes, on the card he pressed.
    func ackPress(_ t: OrgThread, _ asked: OrgThreadAsked, on: OrgDecisionAck.Question, key: String, sessionId: String, cardAt: String? = nil,
                  send: @escaping @MainActor (KeptWrites.Write) async -> Void) -> OrgDecisionAcks.Press {
        .init(on: on, now: { [self] in OrgDecisionAck.question(asked, on: threads?.first { $0.id == t.id }) },
              lock: OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id), node: taskId, thread: t.id, place: .thread(id: asked.id, to: asked.to),
              words: { [self] id in
                  .init(sessionId: sessionId, messageId: id, text: OrgDecisionAck.text, box: asked.to, press: asked.press(nil, saw: on.saw), question: asked.to == nil ? nil : asked.id,
                        drew: cardDrew(t, key, picked: false, cardAt: cardAt, acts: [asked.id]),
                        way: OrgThreadHeld.answered(by: asked.id, on: readThreads?.first { $0.id == t.id })?.way(OrgDecisionAck.text, pick: nil), typedIn: key)
              }, send: send)
    }

    /// The send itself, kept on this phone till it is answered; a refusal carries its own "Not sent: ..." words when it has them.
    /// Walnut away, the words leave their field at once and it answers `queued`: they stand on the card, and go when it is back (`later`: what became of them then).
    private func followUpSent(_ threadId: String, sessionId: String, text: String, images: [SelectedImage],
                              marksCard: Bool = false, box: OrgThreadBoxes.Ref? = nil, press: OrgThreadPress? = nil, question: String? = nil,
                              tells: Bool = true, typedIn: String? = nil, asMessage: Bool = true, reach: OrgThreadItems.Reach? = nil, drew: String? = nil,
                              heard: (@MainActor () -> Void)? = nil, shown: (@MainActor () -> Void)? = nil, row said: String? = nil, later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !images.isEmpty else { unsays(threadId, row: said); return .notSent(nil) }
        busyThreadId = threadId
        // His reply makes it the node's move: out of his view at once, the node's count with it. A
        // box's reads that box alone (`boxFollowUp`), once the server took it: the box keeps its
        // place while it sends, as on the web.
        let acks = OrgDecisionAck.reads(words)
        // An answer of his: his Acknowledge of the same decision that has not gone yet goes no more.
        if !acks, let t = readThreads?.first(where: { $0.id == threadId }) { OrgDecisionAcks.shared.undo(OrgDecisionAck.key(.init(id: press?.ask ?? question ?? (box == nil ? t.askId : nil), to: box), on: t)) }
        let change = box == nil ? begin(threadId, acks ? .decisionAck(ask: press?.ask) : .answered(ask: press?.ask, reach: reach)) : nil
        if refusedThreadId == threadId { refusedThreadId = nil; refusedWhy = nil }
        let unpredict = box == nil ? predictNode() : {}
        let typed = ComposerDrafts.shared.draft(typedIn ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId)), run = KeptWrites.run
        let payloads = await SelectedImage.buildPayloads(images.map(\.jpegData))
        // Unpaired meanwhile: they were for that server.
        guard run == KeptWrites.run else { return .notSent(nil) }
        var sends = sendWords(threadId, sessionId: sessionId, words, pictures: payloads, box: box, press: press, question: question, typedIn: typedIn, typed: typed, asMessage: asMessage, drew: drew)
        let (row, rows) = OrgThreadSent.named(sent[threadId] ?? [], row: said, key: sends.messageId)
        if row != nil { sent[threadId] = rows }
        sends.drawn = rows.first { $0.row == row }?.message
        // A press he could take back is kept since he made it (`OrgDecisionAcks`).
        if let w = OrgDecisionAcks.shared.going(sends.messageId) {
            return await carriedOn(w, w.words ?? sends, pictures: payloads, row: row, change: change, unpredict: unpredict, reach: reach, marksCard: marksCard, tells: tells,
                                   heard: heard, shown: shown, later: later)
        }
        // Pictures are on disk before the words that name them.
        let id = KeptWrites.newId(), whole = await KeptWrites.keepPictures(payloads, of: id)
        guard run == KeptWrites.run else { return .notSent(nil) }
        let w = KeptWrites.keep(node: taskId, thread: threadId, .words(sends), id: id, whole: whole)
        return await carriedOn(w, sends, pictures: payloads, row: row, change: change, unpredict: unpredict, reach: reach, marksCard: marksCard, tells: tells,
                               heard: heard, shown: shown, later: later)
    }

    /// His words, or the option he pressed, as they go and are kept. `typed`: what stood in the field `typedIn` at his press.
    func sendWords(_ threadId: String, sessionId: String, _ words: String, pictures: [ImagePayload], box: OrgThreadBoxes.Ref?, press: OrgThreadPress?, question: String?,
                   typedIn: String?, typed: String, asMessage: Bool, drew: String?) -> KeptWrites.Words {
        let draftKey = typedIn ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId), acks = OrgDecisionAck.reads(words)
        let typedHere = asMessage || typedIn != nil
        // The same words and pictures sent again (Send after an answer that never came back) are the
        // same send, under the id the first try had: never a second message (`SendAttemptIds`).
        // His Acknowledge comes with its decision's key, whose one id every screen sends it under (`OrgDecisionAcks.press`).
        let attempt = acks ? draftKey : OrgThreadAsked.attempt(draft: draftKey, question: question, to: typedIn == nil ? box : nil)
        // The question of a letter or of a Board is answered there, in the same press.
        let asks = OrgThreadHeld.answered(by: press?.ask ?? question, on: readThreads?.first { $0.id == threadId })
        return .init(sessionId: sessionId, messageId: SendAttemptIds.id(attempt, fingerprint: acks ? "" : SendAttemptIds.fingerprint(words, images: pictures)), text: words,
                     box: box, press: press, question: question, drew: drew, way: asks?.way(words, pick: press?.pick), typedIn: typedHere ? draftKey : nil,
                     typed: typedHere ? (typed.isEmpty && asMessage ? words : typed) : nil,
                     began: typedHere ? OrgThreadFollowUpDraft.lock(card: draftKey) : nil, attempt: attempt, pictures: pictures.isEmpty ? nil : true)
    }

    /// `queued` as soon as this phone holds them (`later`: what became of them then), else how it went.
    private func carriedOn(_ w: KeptWrites.Write, _ words: KeptWrites.Words, pictures: [ImagePayload], row: String?, change: Change?, unpredict: @escaping () -> Void,
                           reach: OrgThreadItems.Reach?, marksCard: Bool, tells: Bool, heard: (@MainActor () -> Void)?, shown: (@MainActor () -> Void)?,
                           later: (@MainActor (FollowUpOutcome) -> Void)?) async -> FollowUpOutcome {
        await withCheckedContinuation { answer in
            var answered = false
            Task {
                let outcome = await carried(w, words, pictures: pictures, row: row, change: change, unpredict: unpredict, reach: reach, marksCard: marksCard,
                                            tells: tells, heard: heard, shown: shown) { answered = true; answer.resume(returning: .queued) }
                guard answered else { return answer.resume(returning: outcome) }
                later?(outcome)
            }
        }
    }

    /// Words an ended run left: they stand on the card again as they did, and go on.
    private func resume(_ w: KeptWrites.Write, _ words: KeptWrites.Words) async {
        let run = KeptWrites.run
        // The card they are on, from the phone's copy: nothing was read yet.
        await hydrate()
        // An Acknowledge of a decision: that one stands as it is till it got there.
        if words.ack != nil { return _ = await carried(w, words, pictures: [], row: nil, change: nil, unpredict: {}, reach: nil, resumed: true) }
        let t = readThreads?.first { $0.id == w.thread }
        // The run ended before they left their field.
        if let key = words.typedIn, let typed = words.typed, !typed.isEmpty, ComposerDrafts.shared.draft(key) == typed { ComposerDrafts.shared.clear(key) }
        if let attempt = words.attempt { SendAttemptIds.taken(attempt, id: words.messageId) }
        let pictures = await KeptWrites.pictures(w)
        guard run == KeptWrites.run else { return }
        guard let pictures else {
            // Never without its picture: the words are his again, and say so.
            if await putBack(w, words, pictures: [], .init(why: Self.pictureLost)) { KeptWrites.drop(w.id) }
            return refuses(w.thread, Self.pictureLost)
        }
        if let drawn = words.drawn, sent[w.thread]?.contains(where: { $0.key == words.messageId }) != true {
            sent[w.thread, default: []].append(OrgThreadSent(held: drawn, key: words.messageId, on: words.card?.on))
        }
        // His answer stays given meanwhile: the card never asks him again.
        let reach = t.flatMap { OrgThreadItems.reach(words.text, pick: words.press?.pick, on: $0, drew: words.drew) }
        let change: Change? = if let box = words.box { words.question == nil ? nil : begin(w.thread, .boxFollowUp(box.seen(upTo: words.drew, on: t)), at: w.at) }
            else { begin(w.thread, .answered(ask: words.press?.ask, reach: reach), at: w.at) }
        _ = await carried(w, words, pictures: pictures, row: words.drawn?.id, change: change, unpredict: predictNode(),
                          reach: words.box == nil ? reach : nil, resumed: true)
    }

    /// `waits`: Walnut is away, and the words are kept here from now on (told once, never of an ended run's).
    private func carried(_ w: KeptWrites.Write, _ words: KeptWrites.Words, pictures: [ImagePayload], row: String?, change: Change?, unpredict: @escaping () -> Void,
                         reach: OrgThreadItems.Reach?, resumed: Bool = false, marksCard: Bool = false, tells: Bool = false,
                         heard: (@MainActor () -> Void)? = nil, shown: (@MainActor () -> Void)? = nil, waits: @escaping () -> Void = {}) async -> FollowUpOutcome {
        let threadId = w.thread, was = readThreads?.first { $0.id == threadId }, had = Set(was?.messages.map(\.id) ?? [])
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId), acks = OrgDecisionAck.reads(words.text)
        /// They left their field: this phone keeps them, or the server has them.
        var here = resumed
        /// So did those of the Card view, at his press.
        let left = words.card != nil && KeptWrites.isKept(w.id)
        // The words leave their field's draft on disk, then their send id goes: Walnut ended in between, the same words are the
        // same send, never a second message.
        let lets = { [weak self] in
            guard !here else { return }
            here = true
            ComposerDrafts.shared.taken(words.typedIn ?? card)
            // An Acknowledge keeps its id till it got there: pressed again, it is the same send.
            if !acks, let attempt = words.attempt { SendAttemptIds.taken(attempt, id: words.messageId) }
            if self?.busyThreadId == threadId { self?.busyThreadId = nil }
        }
        /// It is not filed: the card is as the server has it, and nothing says that it went.
        let standsAgain = { [self] in
            unsays(threadId, row: row)
            if let change { settle(change, saved: false) }
            refused(unpredict, threadId: threadId)
        }
        let receipt: SessionSendReceipt
        do {
            let answer: SessionSendReceipt? = try await carry(w, resumed: resumed, waits: { [weak self] in
                guard !resumed else { return }
                lets()
                if acks { standsAgain() } else { self?.change(threadId, row: row) { $0.held = true } }
                waits()
            }, refused: { [weak self] error in
                guard here || left, let self else { return true }
                return await putBack(w, words, pictures: pictures, .init(why: Self.notSentWords(error) ?? Self.whyNot(error) ?? Self.notTakenWords,
                                                                         same: SendAttemptIds.spends(error) ? nil : true))
            }) { [self] late, unheard in
                if late, let card = words.card {
                    let now = OrgThreadHeld.offered([try await readOne(w.node, threadId)])?.first
                    try KeptWrites.stillOn()
                    // An earlier try of it got there.
                    if now?.messages.contains(where: { $0.key == words.messageId }) == true { return .init(messageId: words.messageId, queued: false) }
                    if !(card.stands(on: now) ?? !resumed) {
                        // An option alone has nothing left to say where its question is over.
                        guard card.waits(on: now) || words.typed?.isEmpty == false || !pictures.isEmpty else { throw KeptWrites.Changed() }
                        throw unheard ? KeptWrites.TooLate(words: OrgThreadHeld.answeredUnsure) : OrgThreadHeld.refusal(OrgCardTarget.gone(wrote: words.typed?.isEmpty == false || !pictures.isEmpty))
                    }
                }
                // A letter's or a Board's question answered elsewhere since: his answer of before never goes over that one.
                if late, words.way != nil, OrgThreadHeld.of(try await readOne(w.node, threadId))?.id != words.way?.id {
                    try KeptWrites.stillOn()
                    // An option alone has nothing left to say: the card draws the answer the server has. Words are his: back, and he
                    // is told what is known of them.
                    guard words.typed?.isEmpty != false, pictures.isEmpty else {
                        throw unheard ? KeptWrites.TooLate(words: OrgThreadHeld.answeredUnsure) : OrgThreadHeld.refusal(OrgThreadHeld.answeredElsewhere)
                    }
                    throw KeptWrites.Changed()
                }
                if let post { return try await post(threadId, words, pictures) }
                return try await posts(threadId, words, pictures)
            }
            guard let answer else { lets(); return .queued }
            receipt = answer
        } catch {
            let why = Self.notSentWords(error) ?? Self.whyNot(error)
            AppLog.warn("org", "thread follow-up failed", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
            standsAgain()
            if error is KeptWrites.Changed || (acks && OrgDecisionAck.isElsewhere(error)) {
                if !acks, let attempt = words.attempt { SendAttemptIds.taken(attempt, id: words.messageId) }
                if busyThreadId == threadId { busyThreadId = nil }
                await load()
                return .elsewhere
            }
            if here {
                refuses(threadId, why ?? (acks ? OrgDecisionAck.notSent : Self.notTakenWords))
            } else {
                // A refusal for good spends the id; no answer keeps it for the retry (`settle`).
                if let attempt = words.attempt { SendAttemptIds.settle(attempt, id: words.messageId, after: error) }
                if busyThreadId == threadId { busyThreadId = nil }
                if marksCard || left { refuses(threadId, why ?? Self.notTakenWords) }
            }
            return .notSent(why)
        }
        let late = here
        lets()
        if acks, !receipt.queued, let attempt = words.attempt { SendAttemptIds.taken(attempt, id: words.messageId) }
        let sentAt = Date()
        self.change(threadId, row: row) { $0.held = receipt.queued; if !receipt.queued { $0.takenAt = sentAt } }
        // A send the companion holds has not reached the Mac yet, so the next read still shows it:
        // the card goes back to what the server keeps, and says the follow-up went.
        if receipt.queued {
            if acks {
                unsays(threadId, row: row)
                if late { refuses(threadId, ActionNeededModel.heldLine) }
            }
            if let change { settle(change, saved: false) }
            refused(unpredict, threadId: threadId)
        } else if let change {
            settle(change, saved: true)
        } else if acks {
            settle(begin(threadId, .decisionAck(ask: words.box == nil ? words.press?.ask : words.question ?? "")), saved: true)
            _ = predictNode()
        } else if let box = words.box {
            if !late { heard?() }
            settle(begin(threadId, .boxFollowUp(box.seen(upTo: words.drew, on: was), reach: reach)), saved: true)
            _ = predictNode()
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
            if tells, !late { tellWhereItWent(threadId) }
            shown?()
        }
        return receipt.queued ? .queued : .taken
    }

    /// The field his words go back to: the one he typed them in while the card draws it, else the card's own, which a closed card
    /// draws for them too (`OrgWordsBack`). `lock`: what they go to from there (`OrgKeysBelow.fieldTarget`), never the question asked now.
    private func fieldBack(_ words: KeptWrites.Words, on threadId: String) -> (key: String, lock: String?) {
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId), from = words.typedIn ?? card
        let box = from.hasPrefix(OrgThreadFollowUpDraft.boxKey(card: card, box: "")) ? String(from.dropFirst(OrgThreadFollowUpDraft.boxKey(card: card, box: "").count)) : nil
        guard from == card || box != nil else { return (from, nil) }
        let t = readThreads?.first { $0.id == threadId }, asks = words.press?.ask ?? words.question
        let same = t != nil && asks == (t?.closed == nil && t?.state == "needs" ? t?.askId : nil)
        if let box, let t, t.closed == nil {
            let on = ServerClientSettings.shared.isOn, b = OrgThreadReads(thread: t, shared: OrgThreadModel.sharedAnswers(readThreads ?? []), now: Date())
                .boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [], aside: true)
            // A read one draws its field only with the keys at the bottom.
            let drawn = (b?.open ?? []) + (OrgKeysBelow.inForce(on) ? b?.earlier ?? [] : [])
            let decides = box == OrgThreadBoxes.decisionKey || box == b?.decision?.key
            if decides ? same && asks != nil : drawn.contains(where: { $0.key == box }) { return (from, nil) }
        }
        return (card, box ?? (same ? nil : words.box?.re ?? "card"))
    }
    /// The field `key` takes words begun for `began`: it is empty, or what he writes there was begun for the same.
    private func isFree(_ key: String, for began: String?) -> Bool { !OrgLight.hasWords(key) || OrgThreadFollowUpDraft.lock(card: key) == began }

    /// Words that stand on their card (`KeptBacks`) can go back to a field now.
    func takesBack(_ w: KeptWrites.Write) -> Bool {
        guard let words = w.words else { return false }
        let (key, lock) = fieldBack(words, on: w.thread)
        return isFree(key, for: lock ?? words.began)
    }
    func putsBack(_ w: KeptWrites.Write) async {
        guard let words = w.words, let back = w.back else { return }
        await KeptBacks.shared.puts(w) {
            let pictures = await KeptBacks.shared.pictures(of: w)
            return await putBack(w, words, pictures: pictures ?? [], pictures == nil ? .init(why: Self.pictureLost) : back)
        }
    }

    /// Words this phone kept, which Walnut, back, did not take: where he sees them, before what he writes there now on the same,
    /// saying why. True: all of it is in that field, on disk too, and the kept write may go. False: they stand on the card
    /// (`KeptBacks`), and it stays.
    private func putBack(_ w: KeptWrites.Write, _ words: KeptWrites.Words, pictures: [ImagePayload], _ back: KeptWrites.Back) async -> Bool {
        guard words.typedIn != nil else { return true }
        let drafts = ComposerDrafts.shared, run = KeptWrites.run
        let images = await Task.detached { pictures.compactMap { Data(base64Encoded: $0.data).map(SelectedImage.kept) } }.value
        let written = await drafts.writePictures(images)
        guard run == KeptWrites.run else { drafts.dropPictures(images); return true }
        let (key, lock) = fieldBack(words, on: w.thread), began = lock ?? words.began
        guard written, isFree(key, for: began) else {
            if written { drafts.dropPictures(images) }
            KeptWrites.stands(w, back, pictures: pictures)
            return false
        }
        if !OrgLight.hasWords(key) { OrgThreadFollowUpDraft.setLock(began, card: key) }
        drafts.takePictures(images, key: key)
        let now = drafts.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : drafts.draft(key)
        // A task he named goes back as the name's tag: the box let go of what its token stood for.
        if let typed = words.typed.map({ $0.contains("@[") ? words.text : $0 }), !typed.isEmpty { drafts.setDraft(now.isEmpty ? typed : typed + "\n\n" + now, key: key) }
        drafts.setReturnNote(back.why, key: key)
        // Sent again from there, they are the same send.
        if back.same == true {
            _ = SendAttemptIds.id(OrgThreadAsked.attempt(draft: key, question: lock == nil ? words.press?.ask ?? words.question : nil), fingerprint: SendAttemptIds.fingerprint(words.text, images: pictures), mint: { words.messageId })
        }
        // On disk before they leave the kept ones.
        drafts.persistNow()
        return true
    }
    /// What the card, and the field his words are in again, say when Walnut, back, gave no reason of its own.
    nonisolated static let notTakenWords = "Not sent. Send it again."
    /// Words of an ended run whose picture is gone. English UI text.
    nonisolated static let pictureLost = "Not sent: its picture can no longer be read on this phone. Add it again."

    /// One try of his words: to the letter or the Board that asks, else into the node's chat.
    private func posts(_ threadId: String, _ words: KeptWrites.Words, _ pictures: [ImagePayload]) async throws -> SessionSendReceipt {
        // Asked right before the send: a server rolled back since the last read would read the whole card.
        if words.box != nil, try await !ServerClientSettings.shared.takesBoxNow() { throw OrgThreadHeld.refusal(Self.boxUpdatingWords) }
        try KeptWrites.stillOn()
        if let way = words.way {
            let went = try await OrgThreadHeld.send(way, images: pictures, messageId: words.messageId, pressedAgo: words.ack == nil ? nil : KeptWrites.trying?.ago,
                                                         drew: words.drew)
            return .init(messageId: words.messageId, queued: went == .queued)
        }
        return try await fileInChat(threadId, words, images: pictures, draftKey: words.typedIn ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: threadId))
    }

    /// His words into the node's chat, filed under the thread.
    private func fileInChat(_ threadId: String, _ words: KeptWrites.Words, images: [ImagePayload], draftKey: String) async throws -> SessionSendReceipt {
        let messageId = words.messageId
        // The thread first: through the companion the words reach the Mac without it, and the
        // thread he answered stayed on his view (2026-11-10). An older Mac, or one out of
        // reach, answers an error: the words still go, filed by Walnut's own pick.
        do {
            // Another write than the words themselves: it never goes under their op id.
            var beside = KeptWrites.trying
            beside?.opId = nil
            try await KeptWrites.$trying.withValue(beside) { try await WalnutAPI().announceThreadFollowUp(taskId: taskId, threadId: threadId, messageId: messageId) }
        } catch {
            AppLog.warn("org", "thread follow-up not announced", ["taskId": taskId, "threadId": threadId, "error": error.localizedDescription])
        }
        try KeptWrites.stillOn()
        // Held for the Mac, they stand on the card meanwhile; let go unsent, they come back to this field.
        HeldSessionSends.expect(messageId: messageId, origin: .thread(draftKey: draftKey, row: words.drawn))
        return try await WalnutAPI().sendThreadFollowUp(sessionId: words.sessionId, threadId: threadId, text: words.text, images: images, messageId: messageId,
                                                         box: words.box, press: words.press, drew: words.drew)
    }

    /// A refusal that says why in the box's own words (`Not sent: <host> is updating Walnut ...`,
    /// a picture refused): those words, as they are; any other failure: nil (the plain line).
    nonisolated static func notSentWords(_ error: Error) -> String? {
        guard let api = error as? APIError, case .server(_, _, let message, _, _) = api, message.hasPrefix("Not sent: ") else { return nil }
        return message
    }
}
