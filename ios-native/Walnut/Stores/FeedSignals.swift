import Foundation
import Observation

/// What the live feed (`GET /api/v1/events`, `TasksStore`) says changed besides the task and
/// session rows it carries, for the stores that keep something else: a node's Threads, the Org
/// tree's counts, a Brief, the Inbox. Each store reads itself again when its signal comes
/// (coalesced, `CoalescedRefetch`), so a thread acted on at the Mac, a letter read on the web, or a
/// status the server derived shows on the phone within a second instead of on the next reopen.
///
///   threadsChanged  `threads-changed` {task_id} (server 2026-11-19)
///   inboxChanged    `inbox-changed` {} (server 2026-11-19)
///   statusChanged   a `task-upsert` whose `user_status` moved: every server sends these, so an
///                   older server without the two frames above still moves the counts
///   resynced        a fresh snapshot (a reconnect): anything may have moved while away
///
/// And `pictures-may-load` {session_id} (server 2026-12-12): a picture view whose machine was away
/// asks again (`picturesGeneration`, PictureRetry.swift).
@Observable
@MainActor
final class FeedSignals {
    static let shared = FeedSignals()

    enum Signal: Equatable {
        case threadsChanged(taskId: String)
        case inboxChanged
        case statusChanged(taskId: String)
        case resynced
    }

    /// Bumped per node on any signal about it (and on a resync): a view keyed on it reads again.
    private(set) var nodeGeneration: [String: Int] = [:]
    /// Bumped per session on each `saved-changed` frame: its saved messages strip reads again.
    private(set) var savedGenerations: [String: Int] = [:]
    /// Bumped on each `pictures-may-load` frame: the pictures whose machine was away are asked for again.
    private(set) var picturesMayLoadCount = 0
    /// Observed, so a view keyed on `generation(of:)` follows a resync too.
    private(set) var resyncCount = 0
    @ObservationIgnored private var listeners: [Int: (Signal) -> Void] = [:]
    @ObservationIgnored private var nextToken = 0

    /// A view's key for one node: moves on every signal about it and on every resync.
    func generation(of taskId: String) -> Int {
        (nodeGeneration[taskId] ?? 0) &+ resyncCount
    }

    @discardableResult
    func listen(_ listener: @escaping (Signal) -> Void) -> Int {
        nextToken += 1
        listeners[nextToken] = listener
        return nextToken
    }

    func stopListening(_ token: Int) {
        listeners[token] = nil
    }

    /// A session's saved messages (Save for later) changed on some device.
    func postSavedChanged(sessionId: String) {
        savedGenerations[sessionId, default: 0] &+= 1
    }

    /// A view's key for one session's saved messages: moves on each change and on every resync.
    func savedGeneration(of sessionId: String) -> Int {
        (savedGenerations[sessionId] ?? 0) &+ resyncCount
    }

    /// Pictures of a session on another machine that did not load may load now (server 2026-12-12).
    func postPicturesMayLoad() {
        picturesMayLoadCount &+= 1
    }

    /// A view's key for asking again for a picture whose machine was away: moves on each such
    /// frame and on every resync (a reconnect: the frame may have been missed while away).
    var picturesGeneration: Int {
        picturesMayLoadCount &+ resyncCount
    }

    func post(_ signal: Signal) {
        switch signal {
        case .threadsChanged(let id), .statusChanged(let id):
            nodeGeneration[id, default: 0] &+= 1
        case .resynced:
            resyncCount &+= 1
            KeptWrites.wake()
        case .inboxChanged:
            break
        }
        for listener in Array(listeners.values) { listener(signal) }
    }
}

/// One read that many signals ask for: the first ask schedules it `delay` out, later asks before
/// it runs ride the same one, and an ask while it runs schedules one more after it. Never per
/// event, never lost. Reads start at least `spacing` apart: the first of a burst goes at once, the
/// rest of it is one more, so a node with frequent signals does not have its list read constantly.
@MainActor
final class CoalescedRefetch {
    private let delay: Duration
    private let spacing: Duration
    private var began: ContinuousClock.Instant?
    private let action: @MainActor () async -> Void
    private var scheduled: Task<Void, Never>?
    private var running = false
    private var again = false

    init(delay: Duration = .milliseconds(300), spacing: Duration = .zero, action: @escaping @MainActor () async -> Void) {
        self.delay = delay
        self.spacing = spacing
        self.action = action
    }

    var isScheduled: Bool { scheduled != nil }

    func ask() {
        if running { again = true; return }
        guard scheduled == nil else { return }
        scheduled = Task { [weak self] in
            guard let self else { return }
            let since = began.map { $0.duration(to: .now) } ?? spacing
            try? await Task.sleep(for: max(delay, spacing - since))
            guard !Task.isCancelled else { return }
            await run()
        }
    }

    /// A read starts now, whoever asked for it: it brings what every ask before it wanted.
    func readBegins() {
        began = .now
        cancel()
    }

    private func run() async {
        scheduled = nil
        began = .now
        running = true
        await action()
        readEnded()
    }

    /// The newest read ended: asks made while it ran are one more. An older read still out holds none of them back.
    func readEnded() {
        running = false
        if again {
            again = false
            ask()
        }
    }

    func cancel() {
        scheduled?.cancel()
        scheduled = nil
        again = false
    }
}
