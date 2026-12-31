import CoreGraphics
import Foundation
import Observation

/// One-shot handoff of a NEW session's first message from the create sheet to
/// the conversation store. The message rides SESSION_START server-side and only
/// reaches the transcript after the CLI spawns (seconds, more over SSH) — so
/// without this the just-pushed conversation page renders EMPTY through the
/// whole spawn gap. Same colocated-singleton pattern as MediaContext.
@MainActor
enum SessionLaunchContext {
    private static var pending: [String: (message: String, stashedAt: Date)] = [:]
    /// Matches the server's spawn grace (SPAWN_GRACE_MS): past it the session
    /// either has a real transcript or was reaped — either way the stash is
    /// stale and painting it would show a phantom launch state.
    private static let ttl: TimeInterval = 120

    static func stash(sessionId: String, message: String) {
        guard !message.isEmpty else { return }
        // Sweep expired entries here (no timers needed): a stash whose push
        // never happened (sheet swiped away mid-create) must not resurface as
        // a phantom "Starting session" hours later when the user opens that
        // session from the list.
        pending = pending.filter { Date().timeIntervalSince($0.value.stashedAt) < ttl }
        pending[sessionId] = (message, Date())
    }

    /// Removes and returns the stashed message — one shot, so a RE-open after
    /// the first turn never repaints the launch bubble on top of the
    /// transcript row. Accepted cost: pop-and-repush INSIDE the spawn gap
    /// loses the bubble too (consume already happened); do not "fix" that by
    /// making this a non-destructive read — that reintroduces the duplicate.
    /// Expired entries are dropped, not returned.
    static func consume(_ sessionId: String) -> String? {
        guard let entry = pending.removeValue(forKey: sessionId) else { return nil }
        return Date().timeIntervalSince(entry.stashedAt) < ttl ? entry.message : nil
    }
}

/// State for one session's conversation page — the transcript tail as history
/// plus a live turn assembled from the session SSE stream.
///
/// Two data sources, kept from duplicating each other:
///  - `historyMessages` = the persisted transcript (completed turns). Assistant
///    text only lands in the transcript at turn end, so mid-turn it never
///    overlaps the live turn.
///  - live turn = `liveText` + `activity`, fed by SSE deltas. The snapshot seeds
///    it from the buffer's live region (blocks after `completedLen`); turn-end
///    refetches the transcript to fold the finished turn into history and clears
///    the live accumulation.
///
/// Fallback ladder: SSE 404 (older server, no stream route) → 5s `fresh=1`
/// transcript polling; a bridge that stays offline past the reconnect grace:
/// keep polling. The composer never locks for a bridge outage: text sends are
/// banked durably by the replica and image sends ride the retry ladder.
///
/// Stream replay and transcript refresh: see SessionStreamGate.swift for why a
/// new connection resumes with Last-Event-ID, why replayed frames are never
/// applied, and why every stream-driven transcript read is single-flight.
@Observable
@MainActor
final class SessionConversationStore {
    private let api: SessionSendTransport
    /// Where attached files go before their message (`SessionFileUploader`).
    private let uploads: SessionUploadTransport
    private let sessionId: String
    /// The name this page's gauges go under in the freeze context (its screen's name),
    /// made once: the live-text gauge is written on every delta flush.
    @ObservationIgnored private let freezeSurface: FreezeContext.Surface
    private let clock: SessionStreamClock
    private let resumeIDs: SessionStreamResumeIDs
    /// Where this session's CLI runs — "Mac" or the remote host alias. The
    /// offline notices name THIS host: a clouddev session going read-only is
    /// a clouddev bridge problem, and saying "Mac offline" there sent the
    /// user debugging the wrong machine.
    let hostLabel: String
    private var sse: SSEClient?
    private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var trackedTasks: [UUID: Task<Void, Never>] = [:]
    /// In-flight automatic send retries, keyed by optimistic bubble id (one per
    /// bubble). Cancelled on suspend/close and re-armed on resume, which is how
    /// "pause in the background, continue in the foreground" is implemented.
    @ObservationIgnored private var retryTasks: [String: Task<Void, Never>] = [:]
    /// Bubbles that were spoken in voice mode: their sends carry `voice: true`.
    @ObservationIgnored private var voiceBubbleIDs: Set<String> = []
    /// Bubbles sent with "Interrupt & send": every attempt of one carries `interrupt: true`.
    /// The server stops the turn only on the FIRST arrival of the bubble's id, so a retry
    /// after a lost answer cannot cut off the turn its own first send started.
    @ObservationIgnored private var interruptBubbleIDs: Set<String> = []
    /// Bubbles that are a saved message's send (Save for later), with the claim each carries. Such a
    /// send is ONE attempt: it never rides the retry ladder, keeps no copy on disk and leaves no failed
    /// bubble, because the saved message stays the only copy until the server has the words
    /// (`dropSavedSend`).
    @ObservationIgnored private var savedClaims: [String: SavedClaim] = [:]
    /// The server took an interrupting send under this id: it goes out this very moment, so the queue list
    /// need not show it beside its bubble (the page wires this to `SessionQueueModel.hideWhileGoingOut`).
    @ObservationIgnored var onInterruptAccepted: ((String) -> Void)?
    /// Bubbles to be held by the server until the running turn ends (`afterTurn: true`). None
    /// any more: a send goes to the session at once, the web's way, and its bubble says where it
    /// is (since 2026-11-09). Kept for a caller that asks.
    @ObservationIgnored private var afterTurnBubbleIDs: Set<String> = []
    /// The server took this message id: the page follows it until the session has it, so its
    /// bubble reads Queued, then Delivered (`SessionQueueModel.watch`).
    @ObservationIgnored var onAccepted: ((String) -> Void)?
    /// The messages the transcript holds now, by Walnut message id (`walnutMessageId` on its
    /// rows), told whenever a read changes them: a followed send in it was taken by the
    /// session, so its Queued ends even with no read of the line (`SessionQueueModel.noteInTranscript`).
    @ObservationIgnored var onTranscriptShows: ((Set<String>) -> Void)?
    @ObservationIgnored private var transcriptMessageIDs: Set<String> = []
    /// The live words up to a tool call (`closedLive`): what follows is a later part of the turn.
    @ObservationIgnored var onPartClosed: ((String) -> Void)?
    @ObservationIgnored private(set) var closedLive = ""
    /// A tool call came after the live words: the next words start a new paragraph.
    @ObservationIgnored private var liveTextBreaksBeforeNext = false
    /// The live turn read for the thread cards (threads_card_stream; with it off only where the turn stands is kept): OrgCardStreamLive.swift.
    @ObservationIgnored let cardStream: OrgCardStreamLive
    /// When each file send's progress was last written to its kept copy.
    @ObservationIgnored private var heldSavedAt: [String: Date] = [:]
    private var isActive = true
    /// Voice mode on this page goes on with Walnut left (`VoicePageLink`).
    @ObservationIgnored var staysAwakeFor: (() -> Bool)?
    /// Only open() claims a screen. A speculative SwiftUI initializer must not
    /// become a foreground stream owner before its page has ever appeared.
    private var viewClosed = true

    /// Bumps once per successful stream connection (first connect and every
    /// reconnect). Read only by the composer's model pill, which re-asks the
    /// session's model catalog then. Edge-rate (per connection), never event-rate.
    private(set) var streamConnects = 0

    /// Persisted transcript (completed turns), mapped to ChatMessage rows.
    private(set) var historyMessages: [ChatMessage] = []
    /// Optimistic user bubbles not yet reflected in the transcript.
    private var pendingUser: [ChatMessage] = []
    /// The user rows on the page when each bubble's send went out (their stable ids),
    /// keyed by bubble id and kept across retries: a bubble gives way only to a row
    /// its own send made (`bubblesAbsorbed`).
    @ObservationIgnored private var sendBaselines: [String: Set<String>] = [:]
    /// Per bubble, the delivery attempt that owns its state: a manual retry
    /// supersedes an automatic attempt still in flight, whose failure must then
    /// leave the bubble to the newer one (`deliver`).
    @ObservationIgnored private var deliveryOwners: [String: Int] = [:]
    /// Bubbles whose delivery attempt runs now (`deliverAttempt`): only these
    /// move while the page is away (`waitForEarlierFileSends`).
    @ObservationIgnored private var attemptsRunning: Set<String> = []
    /// Bubbles whose attempt waited behind an earlier one and has not ended yet
    /// (`waitForEarlierFileSends`): what was sent after them waits for them, so
    /// the messages behind a file send go in the order they were sent.
    @ObservationIgnored private var attemptsBehind: Set<String> = []
    /// Kept file sends put back on the page that still wait to go out: they are
    /// sent once the transcript has been read (`sendRestoredFileSends`).
    @ObservationIgnored private var restoredWaiting: [String] = []
    /// Put-back sends whose first attempt runs now: what is sent after them waits for it
    /// (`earlierFileSendInFlight`), words alone too, so it reaches the server first.
    @ObservationIgnored private var restoredGoing: Set<String> = []
    @ObservationIgnored private var confirmingRestored = false
    @ObservationIgnored private var lastDeliveryToken = 0
    /// Where each bubble is drawn relative to the turn that was running when it
    /// was sent (see `SessionSentRuns`).
    private var sentRuns = SessionSentRuns()
    /// What the session said beside its running step, not in the transcript yet: on the page at once, until the
    /// transcript's own row takes its place at the step's end.
    private var saidBeside: [SaidBeside] = []
    /// The newest spoken message: the one an answer beside the step is asked for.
    @ObservationIgnored private var lastSpoken: (text: String, bubbleID: String, messageID: String?)?
    /// Mints run and tail ids: unique on the page, so no two timeline rows share one.
    @ObservationIgnored private var tailSeq = 0
    /// A turn has ended and the transcript read that carries its rows has not landed
    /// yet: what the page shows may still lack the turn's answer (the turn-end frame
    /// clears `streaming` before the read, and not every turn leaves a provisional
    /// row: a truncated live text, a reply that never streamed, a reply the page
    /// already shows). Voice mode waits for it before it takes the turn as one with
    /// nothing to read (`VoiceModeController.observe`).
    private(set) var turnRowsPending = false
    /// Turn ends seen, so a read knows whether it started after the latest one, and
    /// voice mode tells a turn's end from the page pausing (`VoiceModeController.observe`).
    @ObservationIgnored private(set) var turnEnds = 0
    /// What the turns of this session are for (voice mode in Main's session).
    private(set) var voiceTurns = VoiceTurns()
    /// Reads left for an ended turn no read has carried yet (`loadTranscript`); filled at
    /// each turn end and when the screen comes back.
    @ObservationIgnored private var owedReadsLeft = 0
    /// Where each reply still drawn from the stream stands once something came after it.
    @ObservationIgnored private var owedPlaces: [String: SessionOwedRows.Place] = [:]
    static let owedReads = 24
    /// When the latest turn ended on this page, and how long after it a read must start to
    /// be the session's last word on that turn (`reconcile` `settled`): longer than a
    /// server keeps a read to answer the next one with.
    @ObservationIgnored private var turnEndedAt: TimeInterval?
    static let turnSettleSeconds: TimeInterval = 4.5
    /// Set by a send that emptied the live region (`closeRun`).
    @ObservationIgnored private var trimLiveLead = false
    /// Where the running turn begins in the history: the message just before its
    /// first row (nil: the history's start), and how many of its text rows the
    /// page already draws from the history. nil while no turn runs, and while
    /// the page has not seen where it began (the next snapshot finds it).
    private struct TurnMark: Equatable { var floorID: String?; var accounted: Int }
    @ObservationIgnored private var turnMark: TurnMark?
    /// Follows the replay that comes right after a snapshot of a turn in flight (`SessionReplayTwin`).
    @ObservationIgnored private var replayTwin: SessionReplayTwin?
    @ObservationIgnored private var replayHoldTask: Task<Void, Never>?
    /// A snapshot is setting `streaming`: it says nothing about where the turn began.
    @ObservationIgnored private var seeding = false

    /// Live turn accumulation (mirrors ChatStore.streamText / .activity).
    var streaming = false {
        // It stopped with no turn end: what runs when it goes on may be another turn.
        didSet { if oldValue, !streaming { voiceTurns.lost() } }
    }
    /// Claude Code makes room in its context, which can take minutes.
    private(set) var compacting = false
    @ObservationIgnored private var compactingSeenUntil : TimeInterval = 0
    /// When the person tapped Stop on the turn that still runs: the Stop button shows
    /// "stopping" until the turn ends or `stopWait` passes. Cleared by the turn's end.
    private(set) var stopRequestedAt: Date?
    /// Bumps each time the server accepts a message of this page. The queue strip reads the
    /// queue again then: a message sent mid-turn is waiting in it.
    private(set) var acceptedSends = 0
    /// The message ids the server accepted on this page, for a sender that keeps
    /// its own copy until delivery (`heldSendState`).
    @ObservationIgnored private var acceptedMessageIDs = Set<String>()
    /// `heldSendRecords`, read once.
    @ObservationIgnored private var heldSendCache: [SessionConversationStore.HeldSendRecord]?
    @ObservationIgnored private var stopResetTask: Task<Void, Never>?
    /// How long Stop shows "stopping" before it offers itself again.
    nonisolated(unsafe) static var stopWait: TimeInterval = 10
    /// Bounded at ~LiveMarkdownWindow.liveTextCap Characters (see
    /// flushPendingDelta / seedFromSnapshot): the render window fix bounded
    /// per-tick RENDER cost, but retaining the whole in-flight reply here kept
    /// every append + segments() O(reply) — at tens of MB that alone
    /// saturated the main thread (build-34 0x8BADF00D field crashes).
    var liveText = ""
    /// True when liveText dropped its head to stay under the cap. The window's
    /// omitted-prefix chip stays visible for free (cap = 2x windowMax, so a
    /// truncated liveText is always past the window threshold); the flag's job
    /// is finalizeTurn: a PREFIX clip of a tail-trimmed string no longer equals
    /// the reply's start, so the provisional row must be skipped.
    private(set) var liveTextTruncated = false
    /// Reasoning the CLI has emitted during the in-flight turn — published on the
    /// same coalesced cadence as `liveText`, from the shared `LiveAgentActivity`
    /// below. Empty = nothing to show. This is what replaced throwing the
    /// `thinking { delta }` payload away and showing one blinking word.
    private(set) var liveThinking = ""
    /// The `thinking` / `tool` / `tool-result` arms, shared with ChatStore. NOT
    /// observed: the cloud bridge forwards CLI thinking_deltas 1:1 with no
    /// coalescing (measured 10.7 ev/s sustained, microbursts to ~700/s), so the
    /// accumulation must stay off the observation graph and only
    /// `flushLiveThinking` may publish it.
    @ObservationIgnored private var live = LiveAgentActivity()
    /// Every tool call THIS TURN has made, UNFOLDED — see `ChatStore.liveTools`.
    /// The timeline builds real tool rows from the parts; `activity` keeps carrying
    /// the folded label for the shimmer (and for the non-tool statuses only this
    /// store has, e.g. "Starting session…").
    private(set) var liveTools: [LiveToolCall] = []
    var activity: String?
    /// Delta coalescing (freeze fix, mirrors ChatStore): re-rendering the live
    /// markdown row per SSE delta saturated the main thread on long replies.
    /// Deltas buffer here and flush to `liveText` on a ~8Hz cadence.
    @ObservationIgnored private var pendingDelta = ""
    @ObservationIgnored private var deltaFlushTask: Task<Void, Never>?

    /// Equality-gated writes for the per-SSE-event flags (build-36 field
    /// freeze, 2026-08-08). @Observable has NO same-value suppression: every
    /// `streaming = true` / `activity = "Thinking"` fires objectWillChange
    /// even when the value is unchanged — and the conversation page's
    /// messageList body reads `streaming`, so each write invalidates the
    /// WHOLE LazyVStack (105-150 rows), not just the live row. The cloud
    /// bridge forwards CLI thinking_deltas 1:1 with no coalescing (measured
    /// 10.7 ev/s sustained, microbursts to ~700/s on a fable plan session),
    /// so redundant writes at event rate became an unbounded full-page
    /// layout storm — the 0x8BADF00D compute-loop fingerprint. Deltas were
    /// already coalesced (8Hz flush); these two flags were the leak.
    private func setStreaming(_ value: Bool) {
        if value, !streaming {
            pinOwedRows()
            if !seeding { markTurnStart() }
        }
        if !value { turnMark = nil; endReplayTwin(release: false); clearStopRequest() }
        if streaming != value { streaming = value }
    }

    /// A turn starts on this page: nothing of it is in the history yet.
    private func markTurnStart() {
        // The last saved row: a provisional one leaves with the read that carries its turn,
        // which may land while this turn runs.
        turnMark = TurnMark(floorID: historyMessages.last(where: { !Self.isProvisional($0) })?.id, accounted: 0)
    }

    /// Something comes after the replies the page still draws from its stream (a message
    /// going out, a turn beginning, one found running when the page attached): each notes
    /// where the page stands now, so the reads that follow put that thing's rows below it
    /// (`SessionOwedRows.placing`).
    private func pinOwedRows(beforeSend messageID: String? = nil) {
        guard historyMessages.contains(where: { Self.isProvisional($0) && owedPlaces[$0.id] == nil }) else { return }
        let last = historyMessages.last(where: { !Self.isProvisional($0) })
        for row in historyMessages where Self.isProvisional(row) && owedPlaces[row.id] == nil {
            owedPlaces[row.id] = SessionOwedRows.Place(afterID: last?.id, afterTime: last?.createdAt, beforeSend: messageID)
        }
    }

    /// The running turn's rows in `history`; nil when the page does not know
    /// where it began, or its floor is no longer in the history.
    /// Saved rows only: a provisional row there is an earlier turn's, still owed its read.
    private func turnRows(_ history: [ChatMessage]) -> [ChatMessage]? {
        guard let mark = turnMark else { return nil }
        guard let floor = mark.floorID else { return history.filter { !Self.isProvisional($0) } }
        guard let i = history.lastIndex(where: { $0.id == floor }) else { return nil }
        return history[(i + 1)...].filter { !Self.isProvisional($0) }
    }

    private static func isReplyText(_ m: ChatMessage) -> Bool { m.role == "assistant" && m.kind == nil }

    private func setActivity(_ value: String?) {
        if activity != value { activity = value }
    }

    /// Mirror the shared handler's tool list onto the observed field,
    /// equality-gated for the same reason `setActivity` is.
    private func setLiveTools(_ tools: [LiveToolCall]) {
        if liveTools != tools { liveTools = tools }
    }

    var processStatus: String
    /// How many statuses the live stream has applied (status frames, attach
    /// snapshots). The page's detail read captures it before asking and gives it
    /// back with the answer: a stream status that landed while the read was in
    /// flight is newer than the record, so the record must not overwrite it.
    @ObservationIgnored private(set) var streamStatusCount = 0
    /// Sticky USER intent, independent of transient geometry changes from
    /// streaming, keyboard resizing, or canonical history reconciliation.
    /// `@ObservationIgnored` for the same reason as ChatStore's: it is written
    /// from inside the scroll view's layout pass and never read by a view body.
    @ObservationIgnored var bottomPinned = true {
        didSet {
            if bottomPinned { readerLoadedHead = false }
            updateReadsEarlier()
        }
    }
    /// How far the conversation's end is under what he sees, as the timeline last told it
    /// (`SendKeepsPlace`; unknown until it does). Written from the same layout pass as the pin:
    /// never observed.
    @ObservationIgnored var endGap: CGFloat = SendKeepsPlace.unknownGap {
        didSet { updateReadsEarlier() }
    }
    /// He reads earlier in the conversation (`SendKeepsPlace.readsEarlier`): the one OBSERVED
    /// shadow of the two fields above, so the jump to the newest message redraws when he
    /// crosses the line and never on a scroll. Every write of the pin or the gap passes
    /// through `updateReadsEarlier`, so it cannot go stale.
    private(set) var readsEarlier = false

    private func updateReadsEarlier() {
        let now = SendKeepsPlace.readsEarlier(pinned: bottomPinned, gap: endGap)
        if now != readsEarlier { readsEarlier = now }
    }

    /// The jump to the newest message (the button over the timeline): pins the conversation to
    /// its end and asks the timeline to scroll there, as a send at the end does.
    func jumpToNewest() {
        bottomPinned = true
        scrollToBottomSignal += 1
    }

    /// The message the timeline is to bring in sight ("Show in chat"); nil once it did.
    private(set) var show: TimelineShow?
    @ObservationIgnored private var shows = 0
    func shown() { Task { @MainActor in show = nil } }

    /// Goes to message `m` of a thread, reading older pages while one can hold it. False: it is not in this chat.
    func showInChat(_ m: OrgThreadMessage) async -> Bool {
        while isActive {
            if let id = OrgLightChat.row(of: m, in: messages) {
                shows += 1
                show = .init(messageID: id, n: shows)
                return true
            }
            guard showsLoadEarlier, OrgLightChat.canBeOlder(m, than: historyMessages) else { break }
            let first = historyMessages.first?.createdAt
            await loadEarlier()
            while loadingEarlier, isActive { try? await Task.sleep(for: .milliseconds(50)) }
            guard historyMessages.first?.createdAt != first else { break }
        }
        return false
    }

    /// A send of his own that did not go sits at the end, out of sight when he reads earlier: the
    /// jump says so. Only the bubbles drawn as "Not sent" count (`ChatMessage.showsNotSent`), never
    /// one waiting for its automatic retry, which sends itself. Only the unsettled bubbles are read.
    var hasFailedSend: Bool { pendingUser.contains { $0.showsNotSent } }
    /// The oldest rows held came from the reader's own Load earlier taps. While
    /// they read them (unpinned), reconcile keeps them; back at the bottom the
    /// usual cap applies again.
    @ObservationIgnored private var readerLoadedHead = false
    /// Bumped when a layout-shifting mutation should restore pinned intent.
    private(set) var scrollToBottomSignal = 0
    /// What the page says about the link to the session's host. Only CONTINUOUS
    /// absence raises it (see SessionConnectionNotice): a bridge redial is ~1.3 s,
    /// and the old immediate banner flashed for every one of them.
    private(set) var connectionNotice: SessionConnectionNotice = .none
    /// The full "unreachable" banner is up (10 s of continuous absence).
    var offline: Bool { connectionNotice == .unreachable }
    /// Raw link state: a bridge-offline frame or a 503 bridge_offline said the
    /// host is gone and nothing has said it is back. Drives the grace timers and
    /// the polling fallback; the UI reads `connectionNotice` instead.
    @ObservationIgnored private(set) var bridgeDown = false
    @ObservationIgnored private var bridgeDownSince: TimeInterval?
    @ObservationIgnored private var bridgeGraceTask: Task<Void, Never>?
    /// The CLI process is gone (409 session_dead / terminal status).
    var dead = false
    var errorMessage: String?
    var transcriptMissing = false
    /// The last transcript read failed for a reason other than "there is none" (the host could
    /// not be read, the network): the page says so instead of "No transcript yet".
    var transcriptUnreadable = false
    var loadedOnce = false
    /// The rows on screen came from this device's copy and no read has answered yet.
    @ObservationIgnored private var paintedFromCopy = false
    /// Whether the page's replies show the tasks they are about (kept with its copy).
    @ObservationIgnored var showsAbout = false
    /// What the last copy kept held (`keepPageCopy`).
    @ObservationIgnored private var keptCopyMark = ""
    /// `open()` has begun for this store: a page shown again over it is not a new open.
    @ObservationIgnored private(set) var openBegan = false

    private static let pollSeconds: Double = 5
    /// Stream-driven transcript reads wait this long so a burst of triggers
    /// (a replay, rapid turn-ends, a turn-end right after bridge-online) costs
    /// ONE read. Invisible: the provisional row already shows the finished reply.
    static let refreshDebounceSeconds: TimeInterval = 0.5

    /// Single flight for `fresh=1` transcript reads (the 512 KB bridge read).
    /// A trigger while a read is running marks it dirty; exactly one follow-up
    /// runs after it, debounced. See requestTranscriptRefresh / runFreshLoad.
    @ObservationIgnored private var refreshInFlight = false
    @ObservationIgnored private var refreshDirty = false
    /// Preserve a full-window request that arrives behind an incremental read.
    @ObservationIgnored private var refreshVisible: Int?
    @ObservationIgnored private var refreshDebounce: Task<Void, Never>?
    /// Bumped by suspend(): a read cancelled there must not, on its late
    /// completion, clear a NEWER read's in-flight flag.
    @ObservationIgnored private var refreshGen = 0

    /// Replay filter for the stream (see SessionStreamReplayGate).
    @ObservationIgnored private var gate = SessionStreamReplayGate()
    @ObservationIgnored private var gateExpiryTask: Task<Void, Never>?
    /// Which server the stream talks to, from its attach frame. Decides whether a
    /// new connection resumes with Last-Event-ID (cloud) or asks for the turn's
    /// full replay after its snapshot (primary, unchanged behaviour).
    @ObservationIgnored private(set) var streamKind: SessionStreamKind = .unknown
    /// Caps on what is kept for rendering (see reconcile(): unbounded merge
    /// growth blocks the main thread long enough for a watchdog kill).
    /// Counted in timeline PARTS, what the reader sees: a folded run of tool
    /// calls is one line however many rows it holds, so a cap on raw rows would
    /// leave a tool-heavy session with a few lines and cut off the prompts above
    /// them. The row ceilings bound memory and the per-build fold.
    static let pinnedRenderParts = 150
    static let unpinnedRenderParts = 400
    static let pinnedRenderRows = 1_500
    static let unpinnedRenderRows = 3_000
    /// Text rows the first open asks the server to reach back to (`visible`):
    /// enough to read on, small enough to paint at once. A Load earlier page is
    /// larger, because each one costs the reader a tap and small pages make a
    /// long session slow to walk back through.
    /// How the companion's 503 page_unavailable starts when only the Mac could read the
    /// older page and it is out of reach (src/web/routes/api-v1.ts; a server test pins it).
    static let pageNeedsMacPrefix = "Older messages are read from the Mac"
    /// How long the page above a short answer is waited for before it is asked once more.
    static let pageAboveRetryPause: TimeInterval = 1
    static let openVisibleRows = 20
    static let pageVisibleRows = 50

    /// Older pages. `canPage`: the server said it answers `before=` pages (only a
    /// rich live read on the primary does). `olderExists`: the oldest row held is
    /// not the conversation's first. The row shows only when both hold.
    private(set) var canPage = false
    private(set) var olderExists = false
    private(set) var loadingEarlier = false
    private(set) var loadEarlierFailed = false
    /// The last older page was refused as one only the Mac reads, and it is out of reach.
    private(set) var loadEarlierNeedsMac = false
    /// The last older page is on the session's own machine, which is away: the server's words
    /// for it ("Reconnecting to <machine>").
    private(set) var loadEarlierMachineAway: String?
    /// The sentence of a 503 `host_reconnecting` up to its last colon (session-read-failed.ts
    /// keptOnThatMachine): a machine's own name may hold one.
    static func machineAwayWords(_ message: String) -> String {
        message.range(of: ": ", options: .backwards).map { String(message[..<$0.lowerBound]) } ?? message
    }
    var showsLoadEarlier: Bool { canPage && olderExists && !historyMessages.isEmpty }
    /// Equality-gated, like `setStreaming`: reconcile runs per poll and turn end.
    private func setCanPage(_ value: Bool) { if canPage != value { canPage = value } }
    private func setOlderExists(_ value: Bool) { if olderExists != value { olderExists = value } }
    var loadEarlierState: TimelineLoadEarlierState {
        if loadingEarlier { return .loading }
        if loadEarlierNeedsMac { return .needsMac }
        if let words = loadEarlierMachineAway { return .machineAway(words) }
        return loadEarlierFailed ? .failed : .ready
    }

    /// True from "created with a first message" until the first turn-start or
    /// a terminal status. Keeps the Starting-session live row alive across the
    /// SSE snapshot, which truthfully reports isStreaming=false in the
    /// pre-spawn gap and would otherwise kill the indicator instantly.
    @ObservationIgnored private var awaitingFirstTurn = false
    private static let startingActivity = "Starting session"

    /// `transport` is the WalnutTests seam (nil = the real WalnutAPI) — same
    /// injection pattern as TasksStore's WalnutTaskTransport.
    init(
        session: WalnutSession,
        transport: SessionSendTransport? = nil,
        uploads: SessionUploadTransport? = nil,
        clock: SessionStreamClock = SystemSessionStreamClock(),
        resumeIDs: SessionStreamResumeIDs? = nil
    ) {
        self.api = transport ?? WalnutAPI()
        self.uploads = uploads ?? WalnutAPI()
        self.sessionId = session.id
        self.freezeSurface = .session(session.id)
        self.clock = clock
        self.resumeIDs = resumeIDs ?? .shared
        self.hostLabel = session.isLocal ? "Mac" : session.host
        self.processStatus = session.processStatus
        self.cardStream = OrgCardStreamLive(sessionId: session.id)
        // The copy held in memory (`SessionPageCopy.held`) is the page's rows from its first
        // frame: an assignment, so a store SwiftUI builds and throws away costs nothing.
        if SessionPageCopy.isOn, let server = AppConfig.serverURL?.absoluteString,
           let copy = SessionPageCopy.held(server: server, sessionId: session.id) {
            historyMessages = copy.messages
            olderExists = copy.olderExists
            paintedFromCopy = true
        }
    }

    /// The page's last copy on this device (`SessionPageCopy`), as its rows until the server
    /// answers: only into a page with nothing yet, never over rows a read brought meanwhile.
    /// True when the page now shows it.
    private func adoptPageCopy(firstOpen: Bool) async -> Bool {
        // Drawn from the first frame already (init took the held copy): its rows are the first
        // read. Only on the first open: a page opened again before any read answered asks the
        // server the quick way too.
        if firstOpen, paintedFromCopy, !loadedOnce, !historyMessages.isEmpty {
            SessionOpenClock.shared.reached(.firstRead, sessionId)
            return true
        }
        guard SessionPageCopy.isOn, historyMessages.isEmpty, !loadedOnce,
              let server = AppConfig.serverURL?.absoluteString else { return false }
        guard let copy = await SessionPageCopy.load(server: server, sessionId: sessionId) else { return false }
        guard isActive, !Task.isCancelled, historyMessages.isEmpty, !loadedOnce,
              !copy.messages.isEmpty else { return false }
        // Row ids hash with this process's seed: ids kept by an earlier run would make every
        // row new to the first read, which would draw the whole page again.
        historyMessages = Self.assignStableIDs(copy.messages)
        paintedFromCopy = true
        setOlderExists(copy.olderExists)
        // The next page of this session draws it from its first frame.
        SessionPageCopy.hold(SessionPageCopy(messages: historyMessages, olderExists: copy.olderExists, showsAbout: copy.showsAbout),
                             server: server, sessionId: sessionId)
        scrollToBottomSignal += 1
        SessionOpenClock.shared.reached(.firstRead, sessionId)
        return true
    }

    private func dropPageCopy() {
        paintedFromCopy = false
        historyMessages = []
        setOlderExists(false)
        if let server = AppConfig.serverURL?.absoluteString {
            SessionPageCopy.remove(server: server, sessionId: sessionId)
        }
    }

    /// Keeps the rows the page holds from the server's reads (none of its provisional rows,
    /// drawn from the stream before a read carried them), for the next open.
    private func keepPageCopy() {
        guard SessionPageCopy.isOn, loadedOnce, let server = AppConfig.serverURL?.absoluteString else { return }
        let settled = historyMessages.filter { !Self.isProvisional($0) }
        guard var copy = SessionPageCopy.of(settled, olderExists: olderExists) else { return }
        copy.showsAbout = showsAbout
        SessionPageCopy.hold(copy, server: server, sessionId: sessionId)
        // Unchanged since the last one kept: nothing to write.
        let mark = "\(copy.messages.count)|\(copy.messages.last?.id ?? "")|\(copy.olderExists)|\(showsAbout)"
        guard mark != keptCopyMark else { return }
        keptCopyMark = mark
        SessionPageCopy.save(copy, server: server, sessionId: sessionId)
    }

    /// Paint a brand-new session's first message + Starting-session row.
    /// Called from open(), NOT init: SwiftUI evaluates navigationDestination
    /// builders speculatively, so View.init (and a store built inside
    /// State(initialValue:)) can run for throwaway instances — a discarded
    /// instance consuming the one-shot stash would leave the installed store
    /// with nil and the page blank (the exact bug this feature fixes). open()
    /// runs via .task only on the installed view, exactly once per screen.
    private func adoptLaunchStash() {
        guard !loadedOnce, let launch = SessionLaunchContext.consume(sessionId) else { return }
        // A brand-new session's first message rode SESSION_START server-side;
        // it reaches the transcript only after the CLI spawns (seconds — more
        // over SSH). Paint it NOW as a normal user bubble (it was accepted,
        // not pending) and run a Starting-session row so the page never opens
        // blank. reconcile() absorbs the bubble once the transcript has it.
        pendingUser.append(ChatMessage(
            id: "launch-\(sessionId)", role: "user", text: launch,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
        ))
        sentRuns.send("launch-\(sessionId)", runID: "sent-run-launch", rows: ([], [:]), streaming: false)
        awaitingFirstTurn = true
        streaming = true
        activity = Self.startingActivity
    }

    // MARK: - Derived

    /// Said in voice mode to this session before its page was open.
    func voiceSentElsewhere(_ messageID: String) { voiceTurns.said(messageID) }

    /// History + still-pending optimistic bubbles, each after the part of the
    /// running turn that was on screen when it was sent (`SessionSentRuns`).
    /// Words the session said beside its step stand right after the message they answer (`SaidBeside`).
    var messages: [ChatMessage] {
        SaidBeside.placed(saidBeside, in: sentRuns.ordered(history: historyMessages, pending: pendingUser))
    }

    /// Bubbles the timeline draws below the live region (`SessionSentRuns.reseeded`).
    var afterLiveMessageIDs: Set<String> {
        let ids = sentRuns.afterLiveIDs
        return ids.isEmpty ? ids : ids.union(saidBeside.filter { ids.contains($0.bubbleID) }.map(\.row.id))
    }

    var statusKind: SessionStatus { SessionStatus(processStatus) }

    /// Only a session the server declared unresumable (409 session_dead) locks
    /// the composer. An ENDED session is still sendable (the server resumes it),
    /// and so is one whose bridge is down: the replica banks a text send durably
    /// and delivers it when the bridge returns (core/send-queue.ts), and an image
    /// send rides the retry ladder under the same `qm-*` id. Locking the composer
    /// for a bridge outage (the old behaviour) did it for every ~1.3 s redial.
    var canSend: Bool { !dead }

    /// Notice shown under the composer when it can't send.
    var composerNotice: String? {
        if dead { return "Session can't be woken. Reopen it from your desktop." }
        return nil
    }

    // MARK: - Lifecycle

    /// Two-phase open for instant paint. The exported/synced transcript file
    /// is served from disk (fast); `fresh=1` re-reads the live history (slow:
    /// whale JSONL, SSH, or the bridge) — so render the cached tail first,
    /// attach the stream immediately, and reconcile with fresh in the
    /// background. Called from `.task`.
    @discardableResult
    func open() async -> Bool {
        guard !Task.isCancelled else { return false }
        let firstOpen = !openBegan
        openBegan = true
        // A foreground page can register before the app's hub has resumed.
        // Keep its initial window demand through the hub's synchronous suspend.
        refreshVisible = max(refreshVisible ?? 0, Self.openVisibleRows)
        // Re-opening is an explicit user action: reactivate a store that a
        // pop-away onDisappear (close → isActive=false) left closed, or the
        // page comes back permanently dead (guards block every reconnect).
        if viewClosed { SessionFirstRead.pageOpened(sessionId) }
        viewClosed = false
        // The quick read begun as this page was built (`SessionFirstRead`): this open's, or nobody's.
        let early = SessionFirstRead.take(sessionId)
        isActive = true
        owedReadsLeft = Self.owedReads
        LifecycleHub.shared.register(self)
        guard isActive, !Task.isCancelled else { return false }
        let openGeneration = refreshGen
        // Open-sequence timeline on the tape: all three "enter a session page,
        // freeze 5-20s later" field kills die INSIDE this window, so each step
        // gets a crumb — the next report shows exactly how far open() got and
        // how long each leg took, instead of only "screen: session:xxxx".
        let openedAt = FreezeContext.uptimeNow()
        FreezeContext.shared.note("sc-open")
        // The page's gauges say what it holds now, never what an earlier visit left.
        FreezeContext.shared.setHistoryRows(historyMessages.count, on: freezeSurface)
        FreezeContext.shared.setLiveText(chars: liveText.utf8.count, truncated: liveTextTruncated, on: freezeSurface)
        SessionOpenClock.shared.reached(.open, sessionId)
        adoptLaunchStash()
        connectStream()
        // close() paused this page's automatic retries like a suspend does; the
        // page opened again resumes them, as resume() would.
        rearmPendingRetries()
        // What this page held when it was last left, drawn now instead of after the network;
        // the fresh read below reconciles over it as over rows a page kept (`SessionPageCopy`).
        // With it on screen the quick slim read adds nothing: its rows would only stand in
        // for the copy's richer ones until the fresh read put them back.
        if !(await adoptPageCopy(firstOpen: firstOpen)), await loadTranscript(fresh: false, rich: false, early: early) {
            SessionOpenClock.shared.reached(.firstRead, sessionId)
        }
        // Drawn with the history, not before it: alone on an empty page they
        // flashed for a frame before the history arrived (gate r2).
        restorePendingFileSends()
        guard !Task.isCancelled, isActive, !viewClosed, refreshGen == openGeneration else { return false }
        FreezeContext.shared.note("sc-open-cached", Int((FreezeContext.uptimeNow() - openedAt) * 1_000))
        let loaded = await runFreshLoad(rich: true, visible: Self.openVisibleRows)
        // After the page's own reads: each put-back send is first looked up in
        // the transcript back to its time (`sendRestoredFileSends`).
        if !Task.isCancelled, isActive { await sendRestoredFileSends() }
        guard loaded, !Task.isCancelled, isActive, !viewClosed,
              refreshGen == openGeneration else { return false }
        FreezeContext.shared.note("sc-open-fresh", Int((FreezeContext.uptimeNow() - openedAt) * 1_000))
        SessionOpenClock.shared.reached(.fresh, sessionId)
        return true
    }

    /// File sends an earlier run of the app started and never finished (it was
    /// ended mid-upload, or the page was left and opened again while it ran): back
    /// on screen, waiting to go out (`sendRestoredFileSends`), resuming where the
    /// uploads stood (`PendingFileSends`).
    private func restorePendingFileSends() {
        for entry in PendingFileSends.entries(session: sessionId)
        where !pendingUser.contains(where: { $0.id == entry.bubbleID }) && !FileSendFlights.wasAccepted(entry.bubbleID) {
            let kept = entry.files.map(PendingFileSends.file)
            let missing = kept.filter { !$0.present }.map(\.file.name)
            var bubble = ChatMessage(id: entry.bubbleID, role: "user", text: entry.text,
                                     createdAt: entry.createdAt, kind: nil)
            bubble.clientMessageId = entry.messageID
            // Words alone (and pictures) are kept here too (`send`): no files, no file cards.
            if !kept.isEmpty { bubble.localFiles = kept.map(\.file) }
            bubble.uploadHeld = entry.held
            let jpegs = PendingFileSends.images(of: entry)
            if !jpegs.isEmpty { bubble.localImages = jpegs }
            if entry.voice {
                voiceBubbleIDs.insert(entry.bubbleID)
                voiceTurns.said(entry.messageID)
            }
            // No baseline: only a row naming this send's own upload ids (or, for words
            // alone, its message id first: `bubblesAbsorbed`) is its row, so an older
            // row can never take it.
            sendBaselines[entry.bubbleID] = []
            AppLog.info("session-upload", "file send put back", [
                "sessionId": sessionId, "bubbleId": entry.bubbleID,
                "files": "\(entry.files.count - missing.count)/\(entry.files.count)",
            ])
            if !missing.isEmpty || entry.failed {
                // A copy is gone (storage was cleared): the message stays, kept, as
                // not sent. A retry says which file is missing rather than sending
                // without it; the person deletes it and attaches the file again.
                // One whose last attempt failed for good (`settleFailed`) comes back
                // the same way: it waits for the person's Retry, as the main chat's does.
                bubble.failed = true
                bubble.uploadFailedID = entry.failedFile
                pendingUser.append(bubble)
                // Why it came back not sent (one the server held, then let go: `HeldSessionSends`).
                if let note = entry.note { errorMessage = note }
                continue
            }
            bubble.pending = true
            pendingUser.append(bubble)
            restoredWaiting.append(entry.bubbleID)
        }
    }

    /// The put-back sends go out, except one the server already has. The server
    /// takes a repeated message id once only while the first is still queued, so
    /// a send it took before the app ended, whose turn then ran, would run again.
    /// Its row is looked for in one read reaching back to the oldest send's time
    /// (`since`, a margin for the phone's clock); a read that fails is tried again
    /// a few times, and when none proves the server lacks a send, it is shown as
    /// not sent for the person to send or delete, never sent on a guess.
    private func sendRestoredFileSends() async {
        guard !restoredWaiting.isEmpty, !confirmingRestored else { return }
        confirmingRestored = true
        defer { confirmingRestored = false }
        let waiting = restoredWaiting.compactMap { id in pendingUser.first { $0.id == id && $0.pending == true } }
        guard let oldest = waiting.compactMap({ Self.isoDate($0.createdAt) }).min() else {
            restoredWaiting = []
            return
        }
        let since = Self.isoString(oldest.addingTimeInterval(-Self.restoredClockMargin))
        var rows: [ChatMessage]?
        for attempt in 0..<3 {
            if attempt > 0 { try? await Task.sleep(for: .seconds(Self.restoredCheckPause)) }
            guard isActive, !Task.isCancelled else { return }
            guard let page = try? await api.sessionTranscriptPage(id: sessionId, before: nil, since: since, visible: 0) else { continue }
            let first = page.messages.first.flatMap { Self.isoDate($0.timestamp) }
            // The answer must reach back to the oldest send, or a row older than
            // its start could be the send.
            guard page.truncated == false || (first.map { $0 <= oldest.addingTimeInterval(-Self.restoredClockMargin) } ?? false) else { break }
            rows = page.messages.filter { $0.role == "user" && $0.kind == nil }.map { Self.row(from: $0) }
            break
        }
        for bubble in waiting {
            restoredWaiting.removeAll { $0 == bubble.id }
            guard let current = pendingUser.first(where: { $0.id == bubble.id }), current.pending == true else { continue }
            if FileSendFlights.wasAccepted(bubble.id)
                || (rows ?? []).contains(where: { Self.rowIsRestoredSend(current, row: $0) })
                || historyMessages.contains(where: { $0.isUser && $0.kind == nil && Self.rowIsRestoredSend(current, row: $0) }) {
                AppLog.info("session-upload", "kept file send was already taken", ["sessionId": sessionId, "bubbleId": bubble.id])
                markAccepted(bubble.id)
                continue
            }
            guard rows != nil else {
                AppLog.warn("session-upload", "kept file send not checked; left for the person", ["sessionId": sessionId, "bubbleId": bubble.id])
                settleFailed(bubble.id)
                continue
            }
            restoredGoing.insert(current.id)
            Task { [weak self] in
                await self?.deliver(bubbleID: current.id, messageId: current.clientMessageId, text: current.text,
                                    jpegDatas: current.localImages ?? [], attempt: 0, firstFailureAt: nil)
                self?.restoredGoing.remove(current.id)
            }
        }
    }

    /// How far before a put-back send's own time its row is looked for.
    static let restoredClockMargin: TimeInterval = 600
    /// Between tries of the look-up read. Internal for tests.
    static var restoredCheckPause: Double = 3

    static func isoDate(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }

    private static func isoString(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    /// View-close is TERMINAL until the next open(): unlike a background
    /// suspend, a foreground resumeAll must NOT revive this store — a store
    /// retained by a dismissed screen would otherwise reconnect its SSE
    /// stream off-screen (the leak this batch exists to kill).
    func close() {
        if !viewClosed { SessionFirstRead.pageClosed(sessionId) }
        viewClosed = true
        refreshVisible = nil
        suspend()
        // The page went off screen, and when it is gone its layout goes too: lay out the rows it
        // kept for the next open.
        if SessionPageCopy.isOn, let server = AppConfig.serverURL?.absoluteString,
           let copy = SessionPageCopy.held(server: server, sessionId: sessionId) {
            TimelineWarmLayouts.shared.warm(copy, sessionId: sessionId, newest: true)
        }
    }

    /// Backgrounding enters a closed state before cancelling work, so late URL
    /// callbacks and fetch completions cannot revive polling or mutate the UI.
    func suspend() {
        // The rows on screen, for the next open's first frame (`SessionPageCopy`).
        if isActive { keepPageCopy() }
        isActive = false
        rememberResumeID()
        sse?.stop()
        sse = nil
        pollTask?.cancel()
        pollTask = nil
        // Refresh single flight: the cancelled read's completion is fenced by
        // refreshGen, so the next open/resume starts clean.
        refreshDebounce?.cancel()
        refreshDebounce = nil
        refreshInFlight = false
        refreshDirty = false
        // A background pause does not satisfy the page's pending full window.
        // close() clears it when the page really leaves.
        refreshGen += 1
        // Held replay candidates die with their connection; the next one
        // replays or delivers them again.
        gate.dropHeld()
        gateExpiryTask?.cancel()
        gateExpiryTask = nil
        // The link state is KEPT across a suspend (only its timer stops): an
        // outage that was on screen must not vanish on return and reappear 10 s
        // later. resume() re-arms the timer from the original start, and the new
        // connection's attach frame settles it either way.
        bridgeGraceTask?.cancel()
        bridgeGraceTask = nil
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        pendingDelta = ""
        snapshotDecodeTask?.cancel()
        snapshotDecodeTask = nil
        snapshotDecodeGen += 1 // invalidate any in-flight decode completion
        queuedWhileDecoding = []
        cancelTrackedTasks()
        // Pause (never abandon) automatic send retries: a backgrounded app gets
        // no reliable network or execution time, so burning attempts there just
        // spends the budget on nothing. The bubbles keep their waiting notice
        // and resume() re-arms them.
        cancelRetryTasks()
        streaming = false
        compacting = false
        clearLiveThinking()
        activity = nil
    }

    /// Foregrounding revives the stream and catches up on missed turns.
    /// Never revives a view-closed store (see close()).
    func resume() {
        guard !isActive, !viewClosed else { return }
        isActive = true
        owedReadsLeft = Self.owedReads
        connectStream()
        rearmPendingRetries()
        scheduleBridgeGrace()
        trackTask { [weak self] in
            _ = await self?.runFreshLoad(rich: true)
            // Put-back sends an open cut short (the app went away during it).
            if let self, !Task.isCancelled, self.isActive { await self.sendRestoredFileSends() }
        }
    }

    /// Route switch (RouteCoordinator): the same Walnut at another origin, so the
    /// stream is rebuilt there (connectStream reads the new URL) and the
    /// transcript is reloaded fresh from it.
    func restartForRouteChange() {
        guard isActive, !viewClosed else { return }
        suspend()
        resume()
    }

    // MARK: - Transcript

    /// An answer to a `since` read that starts after every row the page holds and does
    /// not say it reached `since` would replace the page with its few rows (2026-12-14
    /// and 12-16, with the Mac away: a page of 146 rows became 11 when the app came back
    /// to the foreground, the replica's window of the session's file having stopped
    /// short). The rows between are one older page away on a server that pages, so that
    /// page is read first and the two are reconciled as one answer: it overlaps what is
    /// held and the page stays whole, or it is a longer window than the answer alone.
    /// A page that does not come leaves the answer as it is: the server said rows are
    /// missing above it (or could not say), and the newest rows are the ones to show.
    /// Returns the answer to apply, and whether it now begins with a page stamped as the
    /// leader stamps (the session's host built it).
    private func reachingThePage(_ answer: SessionTranscript) async -> (SessionTranscript, Bool) {
        let saved = historyMessages.filter { !Self.isProvisional($0) }
        guard answer.sinceReached != true, answer.pageable == true || canPage,
              let first = SessionSinceRead.startPastThePage(answer, held: saved) else { return (answer, false) }
        AppLog.info("session-chat", "a read did not reach the page; reading the page above it", [
            "sessionId": sessionId, "held": String(saved.count), "rows": String(answer.messages.count),
            "first": first, "sinceReached": answer.sinceReached.map { String($0) } ?? "-",
        ])
        // A host that gave no page this time is asked once more; a page only the Mac
        // reads, or a server that does not page, is not.
        for attempt in 0..<2 {
            do {
                let above = try await api.sessionTranscriptPage(
                    id: sessionId, before: first, since: nil, visible: Self.pageVisibleRows)
                return SessionSinceRead.joined(above: above, answer: answer)
            } catch {
                AppLog.info("session-chat", "the page above a short read did not come", [
                    "sessionId": sessionId, "attempt": String(attempt), "error": String(describing: error),
                ])
                guard attempt == 0, isActive, !Task.isCancelled,
                      let api = error as? APIError, case .server(503, _, let message, _, _) = api,
                      !message.hasPrefix(Self.pageNeedsMacPrefix) else { break }
                try? await clock.sleep(seconds: Self.pageAboveRetryPause)
            }
        }
        return (answer, false)
    }

    /// `rich` asks for the tool-input / reasoning fields. It is REQUIRED, not
    /// defaulted: the fields only arrive with `fresh` (the sweep file is slim), and
    /// they cost ~4 KB gzipped per read — fine on open / resume / turn end, ~48
    /// KB/min from the 5s degraded poll, which is the same URL. See
    /// `WalnutAPI.sessionTranscriptPath`.
    ///
    /// A rich fresh read is a PAGE read (`sessionTranscriptPage`): `visible` on
    /// the first open, so a busy turn's folded tool calls are not all there is,
    /// and otherwise `since` = the newest row held, so the answer overlaps what
    /// is on screen and stitching the two cannot leave a hole (see reconcile).
    /// An answer that starts past the page is joined with the page above it first
    /// (`reachingThePage`).
    @discardableResult
    private func loadTranscript(fresh: Bool, rich: Bool, visible: Int? = nil,
                                early: Task<SessionTranscript?, Error>? = nil) async -> Bool {
        guard isActive else { return false }
        let started = clock.now()
        do {
            var next: SessionTranscript
            var since: String?
            var headLeaderStamped = false
            if fresh && rich {
                since = visible == nil
                    ? historyMessages.last(where: { !Self.isProvisional($0) })?.createdAt : nil
                next = try await api.sessionTranscriptPage(
                    id: sessionId, before: nil, since: since, visible: visible ?? 0)
                if since != nil { (next, headLeaderStamped) = await reachingThePage(next) }
            } else if let early, let begun = try await withTaskCancellationHandler(
                operation: { try await early.value }, onCancel: { early.cancel() }) {
                next = begun
            } else {
                next = try await api.sessionTranscript(id: sessionId, fresh: fresh, rich: rich)
            }
            guard isActive, !Task.isCancelled else { return false }
            // `rich: false` on a rich request is a replica's own fallback (the leader was
            // out of reach); a server from before the field says nothing and is the leader.
            reconcile(next, leaderBuilt: fresh && rich && next.rich != false,
                      settled: turnEndedAt.map { started - $0 >= Self.turnSettleSeconds } ?? true,
                      since: since, headLeaderStamped: headLeaderStamped)
            // Only a rich read can say it pages; a slim poll's silence is not a
            // no, and neither is a replica's fallback (`rich: false`, the Mac was
            // out of reach for this one read) that says nothing: the row stays as
            // it was. A fallback that says it pages does (the companion reads the
            // older rows from the session's host): with the Mac away the page had
            // no Load earlier at all (2026-12-11, a 355 MB session on a dev host).
            if fresh && rich {
                if next.pageable == true { setCanPage(true) } else if next.rich != false { setCanPage(false) }
                // The Mac built this one itself: an older page that needed it may be read again.
                if next.rich != false, loadEarlierNeedsMac { loadEarlierNeedsMac = false }
                if next.rich != false, loadEarlierMachineAway != nil { loadEarlierMachineAway = nil }
            }
            transcriptMissing = false
            transcriptUnreadable = false
            loadedOnce = true
            paintedFromCopy = false
            // Failure-fallback polling (below) has done its job once a load
            // lands and the normal delivery paths are healthy again. Keep
            // polling while the bridge is down (it IS the data path then) or
            // when SSE was abandoned (404 fallback, sse == nil): those own
            // their lifecycle.
            // An ended turn the read did not carry is read again until one does: the
            // page shows it from the stream meanwhile, and its saved rows (and the
            // sent message's own, which ends its Queued) come with that read. For
            // `owedReads` reads, about two minutes; after that the next turn end, the
            // screen coming back or the bridge returning reads again.
            if endedTurnOwed, owedReadsLeft > 0 {
                owedReadsLeft -= 1
                startPolling(keepStream: true, afterPause: true)
            } else if !bridgeDown && sse != nil {
                stopPolling()
            }
            return true
        } catch let error as APIError where error.isCancelled {
            return false
        } catch {
            guard isActive, !Task.isCancelled else { return false }
            if !loadedOnce {
                transcriptMissing = true
                transcriptUnreadable = Self.isUnreadable(error)
                // The server says there is no such transcript (it is gone): the copy's rows
                // were what it held once, not what it holds, so they go with their copy.
                if paintedFromCopy, !transcriptUnreadable { dropPageCopy() }
            }
            // Self-heal: nothing retried a failed transcript load unless the
            // page happened to be in a polling fallback already — a transient
            // network error on open()/resume() left "No transcript yet" on
            // screen FOREVER while the server had the data (2026-08-16 field
            // report: healthy transcript on both boxes, phone stuck empty).
            // Poll until a load succeeds; the success path above stops it.
            startPolling(keepStream: true)
            return false
        }
    }

    /// A failed read that is not "this session has no transcript" (404): the server could not
    /// read it now (`transcript_unavailable`, a host out of reach) or the phone is offline.
    nonisolated static func isUnreadable(_ error: Error) -> Bool {
        if case APIError.server(let status, _, _, _, _) = error { return status != 404 }
        return true
    }

    /// Rebuild history from the transcript and drop optimistic bubbles that the
    /// transcript now contains (each by its own send, see `bubblesAbsorbed`).
    ///
    /// MERGE, don't replace: the two sources cover different windows. The
    /// exported file tail = last ~100 rows of the FULL history; the bridge
    /// fresh read = last 512KB of raw jsonl, which can decode to far fewer
    /// visible rows (heavy tool output) or even zero. Adopting a shorter
    /// fresh result wholesale ERASED already-rendered history (blank page).
    /// Keep existing rows older than the incoming window, append the rest.
    ///
    /// Internal (not private) for WalnutTests: the event-storm and first-paint
    /// regression tests seed a store with a field-scale transcript through the
    /// REAL merge path instead of poking historyMessages directly.
    ///
    /// `leaderBuilt`: the computer that leads built these rows from the session's own file
    /// for this request (a rich fresh read it answered itself). Such a read is the
    /// session's word. Any other one (a slim poll, the saved copy, a replica's own
    /// fallback) may be older than what the page shows, so it adds rows and never takes
    /// away what the page holds past its end (`carried`, `EndedTurnOutlivesStaleReadTests`).
    ///
    /// `settled`: that read also started long enough after the latest turn end
    /// (`turnSettleSeconds`) for the session's file to hold the whole turn.
    ///
    /// `since`: what the read asked the answer to reach back to (the newest saved row the
    /// page held), when it asked. See `SessionSinceRead`. `headLeaderStamped`: the rows
    /// begin with a page the session's host built in front of a replica's own answer
    /// (`reachingThePage`), so the window's start is stamped as the leader stamps.
    func reconcile(_ transcript: SessionTranscript, leaderBuilt: Bool = true, settled: Bool = false,
                   since: String? = nil, headLeaderStamped: Bool = false) {
        guard isActive else { return }
        // Forensics: reconcile is the page's biggest single main-thread apply
        // (rebuild + merge + stable-id pass + the SwiftUI diff its writes
        // schedule). Every field freeze so far died in an anonymous layout
        // stack; the ledger names this site and its row count in the report.
        MainWork.track("sc.reconcile", count: transcript.messages.count) {
            reconcileTracked(transcript, leaderBuilt: leaderBuilt, settled: settled, since: since,
                             headLeaderStamped: headLeaderStamped)
        }
    }

    private func reconcileTracked(_ transcript: SessionTranscript, leaderBuilt: Bool, settled: Bool, since: String?,
                                  headLeaderStamped: Bool) {
        let wasPinned = bottomPinned
        let incoming = Self.keepingWholeText(transcript.messages, held: historyMessages)
        var merged: [ChatMessage]
        // Whether the head of what is held is still the head after the merge:
        // then `olderExists` keeps describing it. Otherwise the window decides.
        var keptHead = false
        let provisional = historyMessages.filter(Self.isProvisional)
        let saved = provisional.isEmpty ? historyMessages : historyMessages.filter { !Self.isProvisional($0) }
        // How many rows at the answer's start are held rows again under another stamp.
        var seamCopies = 0
        // ISO-8601 strings compare lexicographically.
        let firstIncoming = transcript.messages.first?.timestamp
        let overlaps = firstIncoming.map { first in saved.contains { $0.createdAt >= first } } ?? false
        if incoming.isEmpty && !historyMessages.isEmpty {
            merged = saved // a zero-row tail never beats shown content
            keptHead = true
        } else if let firstIncoming, overlaps, transcript.truncated || historyMessages.count > incoming.count {
            // Rows before the incoming window survive; the window itself is
            // authoritative. Only when the two OVERLAP: a window that starts after
            // everything held may have skipped rows in between, and stitching across
            // that would show the conversation with a hole in it.
            let older = Self.rowsBefore(firstIncoming, held: historyMessages, incoming: incoming,
                                        otherBuilder: transcript.rich == false && !headLeaderStamped)
            keptHead = !older.isEmpty
            merged = older + incoming
        } else if let since, !overlaps, transcript.sinceReached == true, !saved.isEmpty {
            // The answer starts after everything held, and the server says no row after
            // `since` is missing above it: no hole, so what is held stays above it.
            let older = SessionSinceRead.heldAbove(saved, since: since, incoming: incoming)
            // The answer's first rows are the held rows it took the place of, not new ones.
            seamCopies = saved.count - older.count
            keptHead = !older.isEmpty
            merged = older + incoming
        } else {
            if !overlaps, !saved.isEmpty, incoming.count < saved.count {
                AppLog.info("session-chat", "page replaced by a read that does not reach it", [
                    "sessionId": sessionId, "held": String(saved.count), "incoming": String(incoming.count),
                    "since": since ?? "-", "first": firstIncoming ?? "-",
                    "sinceReached": transcript.sinceReached.map { String($0) } ?? "-",
                    "leaderBuilt": String(leaderBuilt),
                ])
            }
            merged = incoming
        }
        // Saved rows the page holds past the end of a read the leader did not build stay:
        // that read is a copy from before them (the leader asleep, a replica's synced
        // file), never the session saying they are gone.
        if !leaderBuilt, let end = incoming.map(\.createdAt).max() {
            let later = saved.filter { $0.createdAt > end }
            if !later.isEmpty { merged += later }
        }
        if !keptHead { setOlderExists(transcript.truncated) }
        // A head trim is invisible only while pinned at the bottom. Defer most
        // of it for a history reader; keep a hard cap so a page cannot grow
        // without bound if it remains unpinned for hours. What is trimmed is
        // one Load earlier away. Never while the reader is up in rows they
        // loaded themselves: the trim would take the very rows on screen.
        if wasPinned || !readerLoadedHead {
            let start = Self.renderStart(
                merged,
                maxParts: wasPinned ? Self.pinnedRenderParts : Self.unpinnedRenderParts,
                maxRows: wasPinned ? Self.pinnedRenderRows : Self.unpinnedRenderRows)
            if start > 0 {
                merged = Array(merged[start...])
                setOlderExists(true)
            }
        }
        // What the page still draws of ended turns from its stream (the provisional rows,
        // then the settled runs) leaves only as far as this read holds it (`carried`).
        let newestSaved = saved.last?.createdAt
        let brought = newestSaved.map { newest in incoming.dropFirst(seamCopies).filter { $0.createdAt > newest } } ?? incoming
        // STABLE ids, not positional. A positional "t-<i>" scheme changes every
        // row's identity whenever the list length shifts (turn-end refetch, 5s
        // poll), so SwiftUI tears down and rebuilds EVERY row — the visible
        // flash + the "one message at a time" feel (the smooth live bubble gets
        // yanked and the whole list re-renders). A content-derived id keeps
        // unchanged rows identical across fetches, so only the tail diffs.
        let stable = Self.assignStableIDs(merged)
        // The bubbles still on the page after this read (a bubble's own row is found by
        // the stable ids, `bubblesAbsorbed`): their runs keep their place.
        let absorbed = pendingUser.isEmpty ? [] : Self.bubblesAbsorbed(pendingUser, baselines: sendBaselines, rows: stable)
        let bubbles = !sentRuns.hasSettled ? [] : Set(pendingUser.map(\.id)).subtracting(absorbed)
        let drawn = provisional.map { StreamDrawn(text: $0.text, notice: $0.isCliError) }
            + sentRuns.settledDrawn.map { item in
                var item = item
                item.holdsPlace = item.anchor.map(bubbles.contains) ?? false
                return item
            }
        var carried = Self.carried(drawn, brought: brought, merged: merged, leaderBuilt: leaderBuilt,
                                   listHidden: ServerClientSettings.shared.listHidden)
        // The leader built it well after the turn ended and it brings nothing of the
        // session's own: the session saved nothing more of that turn (a reply it never
        // wrote down, a turn that was cut short). One that left sooner may have left before
        // the file had the turn.
        if carried < drawn.count, leaderBuilt, settled, !brought.contains(where: { !$0.isUser }) {
            carried = drawn.count
        }
        let owed = Array(provisional.dropFirst(carried))
        if !owedPlaces.isEmpty {
            let left = Set(owed.map(\.id))
            owedPlaces = owedPlaces.filter { left.contains($0.key) }
        }
        // The owed rows keep the ids they were minted with (`isProvisional` reads them), and
        // stay above what came after them on this page (`pinOwedRows`).
        let next = SessionOwedRows.placing(
            owed, in: stable, places: owedPlaces,
            bubbles: Set(pendingUser.lazy.filter { !absorbed.contains($0.id) }.compactMap(\.clientMessageId)))
        let changed = next.count != historyMessages.count || next.last?.id != historyMessages.last?.id
        // A page painted from its copy had its first paint: a reader who scrolled up in it stays.
        let firstPaint = !loadedOnce && !paintedFromCopy
        // Equality-gated reassignment (build-36 freeze battle, measured): the
        // @Observable macro suppresses same-VALUE scalar writes, but a whole-
        // array reassignment with EQUAL content still fires objectWillChange —
        // so every 5s poll (bridge-offline fallback) re-diffed the entire
        // 150-row ForEach even when nothing changed. Stable ids make unchanged
        // polls literally equal; one O(n) compare (~150 rows) buys skipping a
        // full-page invalidation. ChatMessage is Equatable.
        if next != historyMessages {
            historyMessages = next
            if !saidBeside.isEmpty {
                let left = SaidBeside.notIn(next, saidBeside)
                if left.count != saidBeside.count { saidBeside = left }
            }
        }
        let shownIDs = Set(next.lazy.compactMap(\.walnutMessageId))
        if shownIDs != transcriptMessageIDs {
            transcriptMessageIDs = shownIDs
            onTranscriptShows?(shownIDs)
        }
        // A read DURING the turn holds the messages the session has finished so
        // far: what of them the runs or the live region still draw goes, so
        // nothing is drawn twice and every bubble stays where it is.
        if streaming { takeSavedTurnRows(next) }
        // The runs of a turn that has ended retire with this read, in the same
        // block that installs its rows, as the provisional reply always has.
        // Only as far as the read holds them (`carried`).
        if carried > provisional.count { sentRuns.dropSettled(first: carried - provisional.count) }
        // HANDOFF: the live reasoning region retires HERE, in the same
        // synchronous block that installs the fetched `kind:"thinking"` rows —
        // so the same reasoning is never rendered twice, and a transcript load
        // that fails or arrives late leaves the reasoning on screen instead of
        // blanking the spot it occupied. Gated on `streaming` because reconcile
        // also runs from the 5s poll, and a mid-turn load must not wipe
        // reasoning that is still accumulating.
        // The reasoning of an ended turn the read did not carry stays with its reply.
        if !streaming && !endedTurnOwed { clearLiveThinking() }
        // Freeze-report context: row count of what SwiftUI is being asked to
        // lay out. Written per reconcile (transcript fetch / 5s poll), not per row.
        FreezeContext.shared.setHistoryRows(next.count, on: freezeSurface)
        // Polling-fallback path (no SSE turn events): the CLI's reply landing
        // in the transcript is the proof the first turn ran — retire the
        // Starting-session row here or it would shimmer forever.
        if awaitingFirstTurn && next.contains(where: { $0.role == "assistant" }) {
            awaitingFirstTurn = false
            streaming = false
            activity = nil
        }
        // Canonical row heights can displace the viewport; restore only sticky
        // intent captured before mutation. First paint always establishes bottom.
        if isActive && (firstPaint || (changed && wasPinned)) { scrollToBottomSignal += 1 }
        absorbDelivered()
    }

    /// Drop the bubbles whose own row the page now shows. Runs on every transcript
    /// read and when a send is accepted (its row can land before the answer does).
    /// Check-before-mutate: a mutating method on an @Observable array registers a
    /// mutation even when it removes nothing, so an unconditional removeAll
    /// re-invalidated `messages` readers on every 5s poll.
    private func absorbDelivered() {
        guard !pendingUser.isEmpty else { return }
        let gone = Self.bubblesAbsorbed(pendingUser, baselines: sendBaselines, rows: historyMessages)
        guard !gone.isEmpty else { return }
        pendingUser.removeAll { gone.contains($0.id) }
        sentRuns.absorbed(gone)
        for id in gone {
            sendBaselines[id] = nil
            deliveryOwners[id] = nil
        }
    }

    /// The bubbles the page's rows now show, each matched by its OWN send:
    ///  - a bubble whose POST is still out, or failed, is never absorbed: the server
    ///    holds no message under its id yet (or never will), and absorbing a failed
    ///    one would silently lose its retry;
    ///  - an accepted one gives way only to a user row that was not on the page when
    ///    its send went out (`baselines`), of its own shape: a photo row (the
    ///    server's "[Images attached" header and saved paths, cloud-images.ts
    ///    withImagePaths) with the same words for a photo (or the words alone, when
    ///    the server could not save the photo), a plain row with the same text for a
    ///    text;
    ///  - each row stands for one bubble, oldest first, so a second "ok" waits for
    ///    its own row.
    /// Equal text alone never matches, empty words included (App Store r7 gate: a
    /// photo sent with no words was absorbed by an earlier photo's empty words while
    /// its POST was out, and when the POST failed no "Not sent" was left on screen).
    ///
    /// A row that names the message it was delivered from (`walnutMessageId`, a current
    /// server) is matched by that id first, whatever its text: it is this bubble's row
    /// when the id is the bubble's `clientMessageId`, and never another bubble's. Only
    /// then do the shapes and words decide, for rows without an id (an older server).
    static func bubblesAbsorbed(
        _ bubbles: [ChatMessage], baselines: [String: Set<String>], rows: [ChatMessage]
    ) -> Set<String> {
        let userRows = rows.filter { $0.isUser && $0.kind == nil }
        let live = bubbles.filter { $0.pending != true && $0.failed != true }
        let bubbleIds = Set(bubbles.compactMap(\.clientMessageId))
        var used = Set<String>()
        var gone = Set<String>()
        // Its own id: the surest match there is.
        for bubble in live {
            guard let id = bubble.clientMessageId,
                  let row = userRows.first(where: { !used.contains($0.id) && $0.walnutMessageId == id })
            else { continue }
            used.insert(row.id)
            gone.insert(bubble.id)
        }
        for bubble in live where !gone.contains(bubble.id) {
            let before = baselines[bubble.id] ?? []
            guard let row = userRows.first(where: {
                !used.contains($0.id) && !before.contains($0.id)
                    // A row another of this page's bubbles was sent as is that bubble's.
                    && !($0.walnutMessageId.map { $0 != bubble.clientMessageId && bubbleIds.contains($0) } ?? false)
                    && rowShows(bubble, row: $0)
            }) else { continue }
            used.insert(row.id)
            gone.insert(bubble.id)
        }
        return gone
    }

    /// A transcript row is a put-back send's own: by the message id it was delivered from when
    /// the row names one (a current server), whatever its words, so the same words sent earlier
    /// ("yes", "ok") never pass for it and drop it unsent; by shape and words otherwise.
    static func rowIsRestoredSend(_ bubble: ChatMessage, row: ChatMessage) -> Bool {
        if let id = row.walnutMessageId { return id == bubble.clientMessageId }
        return rowShows(bubble, row: row)
    }

    /// Whether a transcript row has this bubble's shape and words. The row's text is
    /// read without the Walnut notes in front of it (a notice the server put before the
    /// person's words): the attachment headers must start the text to be read at all.
    static func rowShows(_ bubble: ChatMessage, row: ChatMessage) -> Bool {
        let rowText = PeerMessagePresentation.ownWords(row.text, received: true)
        let parts = AttachmentHeaders.split(rowText)
        let hasImages = bubble.localImages?.isEmpty == false
        let hasFiles = bubble.localFiles?.isEmpty == false
        guard hasImages || hasFiles else {
            // A new session's first message names its files and pictures itself
            // (`NewSessionChatView`): its row is the one naming the same files and
            // words. By name, not path: the server may have moved the files to the
            // session's host and named them there.
            if let mine = AttachmentHeaders.split(bubble.text) {
                guard let parts else { return false }
                let names = { (paths: [String]) in paths.map { ($0 as NSString).lastPathComponent } }
                // The transcript's clip can end inside the path list: the names it
                // kept (the last perhaps cut) are this send's first ones.
                if rowText.hasSuffix("\u{2026}"), parts.text.isEmpty, parts.filePaths.count <= mine.filePaths.count {
                    let kept = names(parts.filePaths).dropLast()
                    return Array(names(mine.filePaths).prefix(kept.count)) == Array(kept)
                }
                // Its pictures keep their names too (the server's picture lane).
                return names(parts.filePaths) == names(mine.filePaths)
                    && names(parts.imagePaths) == names(mine.imagePaths) && sameWords(parts.text, mine.text)
            }
            return parts == nil && sameWords(rowText, bubble.text)
        }
        let words = bubble.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let parts {
            // A file send's row names its files; one without them is another send.
            if hasFiles {
                let files = bubble.localFiles ?? []
                // The host saves each file under its upload id: a row is this send's
                // only when its paths are this send's files, never another send of
                // the same words.
                let named = { (path: String) in files.contains { path.contains("/\($0.id)/") } }
                // The transcript's clip can end inside a long path list: the
                // header and the paths it kept are this send, the words are cut
                // (and the last path may be cut too).
                // A recorded video's stills are named in its own block, after the files.
                let sentPaths = parts.filePaths + parts.stills
                if rowText.hasSuffix("…") && parts.text.isEmpty && sentPaths.count <= files.count {
                    return sentPaths.dropLast().allSatisfy(named) && sentPaths.contains(where: named)
                }
                if sentPaths.count != files.count || !sentPaths.allSatisfy(named) { return false }
            }
            return sameWords(parts.text, words)
        }
        // A server that could not save the photo sends the words alone
        // (session-send-v1.ts), so a new plain row with them is this send too.
        // Never for files: the phone writes their paths itself.
        return !hasFiles && !words.isEmpty && sameWords(rowText.trimmingCharacters(in: .whitespacesAndNewlines), words)
    }

    /// Equal, or the transcript's clip of it: user text is clipped + "…" (4K on a
    /// swept read, 16K on a live one; core/sessions/transcript-clip.ts), so a long
    /// bubble never equals its row.
    private static func sameWords(_ row: String, _ bubble: String) -> Bool {
        if row == bubble { return true }
        guard row.hasSuffix("…"), row.count > 1 else { return false }
        return bubble.hasPrefix(row.dropLast())
    }

    /// Held rows the incoming window does not cover: every row strictly older
    /// than its first row, plus the rows AT that timestamp it cut off. A tail can
    /// start inside a run of messages that share one timestamp (measured: 65 such
    /// runs in a 16k-line session); its first rows are then the run's later ones,
    /// and a strict `<` alone dropped the earlier ones from the screen. Matched by
    /// what a row IS (role, time, kind, text, detail), never by payload: a slim
    /// poll and a rich read of the same row differ only in payload.
    ///
    /// `otherBuilder`: the window is a replica's own answer to a rich read (`rich: false`),
    /// which may be its read of the session's file: that stamps each row of a reply with
    /// its own line where the leader stamps them all with the reply's first. The rest of
    /// the reply at the boundary is then later in the window, and is not kept a second
    /// time (`SessionSinceRead.notBroughtAgain`).
    static func rowsBefore(_ firstIncoming: String, held: [ChatMessage],
                           incoming: [ChatMessage], otherBuilder: Bool = false) -> [ChatMessage] {
        // A provisional reply is stamped by the PHONE's clock and is replaced by
        // its canonical row in the window, so it is never "older" than it.
        let settled = held.filter { !isProvisional($0) }
        var older = settled.filter { $0.createdAt < firstIncoming }
        let atBoundary = settled.filter { $0.createdAt == firstIncoming }
        guard !atBoundary.isEmpty else {
            // No held row at the window's first time: another builder's window begins
            // inside the newest reply above it, whose later rows it holds again.
            return otherBuilder ? SessionSinceRead.aboveAWindowBegunInsideAReply(older, window: incoming) : older
        }
        var cut = SessionSinceRead.cutOff(atBoundary, by: incoming.filter { $0.createdAt == firstIncoming })
        if otherBuilder, !cut.isEmpty {
            cut = SessionSinceRead.notBroughtAgain(cut, by: incoming.filter { $0.createdAt > firstIncoming })
        }
        return older + cut
    }

    /// The finished reply finalizeTurn paints until the refetch lands. Its time is
    /// the phone's, so it says nothing about where the server's rows are.
    private static func isProvisional(_ m: ChatMessage) -> Bool { m.id.hasPrefix("provisional-") }

    /// The page still draws rows of an ended turn from its stream: no read has carried
    /// that turn yet (`reconcile`).
    private var endedTurnOwed: Bool {
        sentRuns.settledHoldsRows || historyMessages.contains(where: Self.isProvisional)
    }

    /// How many of the things the page still draws of ended turns from its stream (`drawn`,
    /// oldest first) a transcript read holds, counted from the oldest: those retire, the rest
    /// stay on screen.
    ///
    /// A read with rows in it must not retire everything by itself: when the leader that
    /// builds the page is unreachable, a replica can answer the turn-end read from a copy
    /// synced before the turn, and the reply the stream has drawn would vanish from the
    /// screen.
    ///
    /// `brought` is what the read adds: its rows newer than every saved row the page held
    /// (the server's own times; the phone's clock is never read). `merged` is the saved rows
    /// as they stand with this read. A read holds:
    ///  - everything, when the leader built it and it brings a row of the session's own (a
    ///    reply, a call, a notice): that is the session's file as it is now;
    ///  - else everything up to the newest thing whose words the saved replies now end with,
    ///    when the read added a reply (`SessionSentRuns.holds`): a copy saved before the
    ///    turn, or while it still ran, or one that has only the person's message, holds
    ///    none of them;
    ///  - and what follows that with no words of its own (calls or reasoning only, or
    ///    nothing), when the saved turn has those calls, but only when nothing drawn is left
    ///    after it;
    ///  - never, unless it holds everything, a run whose message is still a bubble on the
    ///    page, nor anything after that run: the bubble's place is the run's.
    /// `listHidden`: the switch of a retired experiment, which changes nothing (`InternalLines.strip`).
    static func carried(_ drawn: [StreamDrawn], brought: [ChatMessage], merged: [ChatMessage],
                        leaderBuilt: Bool, listHidden: Bool) -> Int {
        guard !drawn.isEmpty else { return 0 }
        let own = brought.filter { !$0.isUser }
        if leaderBuilt, !own.isEmpty { return drawn.count }
        // The read's own new replies are the newest saved replies after the merge.
        let added = own.lazy.filter { $0.kind == nil }.count
        let texts = added == 0 ? [] : merged.filter { !$0.isUser && $0.kind == nil }.suffix(min(added, 200) + 40).map(\.text)
        let replies = SessionSentRuns.SavedReplies(texts)
        // The same rows as the page draws them: a parser that leaves Walnut's own lines in a
        // saved reply (a replica reading a host's stream file) still holds the stream's copy.
        // A row that is nothing but such lines keeps its text: an empty row would let the
        // words be looked for in the rows before it.
        let shown = SessionSentRuns.SavedReplies(texts.map { text in
            let words = SessionOwedRows.words(text, listHidden: listHidden).text
            return words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? text : words
        })
        let firstAdded = max(0, replies.count - added)
        let notices = Set(own.filter(\.isCliError).map(\.text))
        // Oldest first, each added reply standing for one drawn thing at most: two turns that
        // said the same words do not both go with the first one's row.
        var newest: Int?
        var next = firstAdded
        for (index, item) in drawn.enumerated() {
            guard let text = item.text else { continue }
            if item.notice {
                if notices.contains(text) { newest = index }
                continue
            }
            guard next < replies.count, let end = (next..<replies.count).first(where: { end in
                replies.hold(text, upTo: end + 1, addedFrom: next) || shown.hold(text, upTo: end + 1, addedFrom: next)
            }) else { continue }
            newest = index
            next = end + 1
        }
        var count = newest.map { $0 + 1 } ?? 0
        let savedTurn = lastTurn(merged)
        var calls: [String: Int] = [:]
        for row in savedTurn where row.kind == .tool { calls[row.text, default: 0] += 1 }
        let rest = drawn[count...].allSatisfy { item in
            guard item.text == nil else { return false }
            guard item.holdsRows else { return true }
            guard !savedTurn.isEmpty else { return false }
            return item.tools.allSatisfy { name in
                guard let left = calls[name], left > 0 else { return false }
                calls[name] = left - 1
                return true
            }
        }
        // Wordless things alone go only with a read that adds something: an old copy adds nothing.
        let nothingToLose = drawn.allSatisfy { !$0.holdsRows } && !brought.isEmpty
        if rest, count > 0 || !own.isEmpty || nothingToLose { count = drawn.count }
        if count < drawn.count, let placed = drawn.firstIndex(where: \.holdsPlace) { count = min(count, placed) }
        return count
    }

    /// The rows after the last message a person or a task sent: the newest turn's own.
    static func lastTurn(_ rows: [ChatMessage]) -> [ChatMessage] {
        guard let start = rows.lastIndex(where: { $0.isUser && $0.kind == nil }) else { return rows }
        return Array(rows[(start + 1)...])
    }

    /// Where the kept list starts: the newest `maxParts` timeline parts (a folded
    /// run of tool and thinking rows is one part, the way the reader sees it),
    /// within the newest `maxRows` rows. The cut never splits a run, and moves
    /// forward past a run of rows that share one timestamp, because the next
    /// Load earlier asks for rows strictly OLDER than the first one kept and
    /// would never return the rest of that run.
    static func renderStart(_ rows: [ChatMessage], maxParts: Int, maxRows: Int) -> Int {
        let floor = max(0, rows.count - maxRows)
        var start = rows.count
        var parts = 0
        while start > floor {
            var head = start - 1
            if TimelineToolRunFold.isRunMember(rows[head]) {
                while head > floor, TimelineToolRunFold.isRunMember(rows[head - 1]) { head -= 1 }
            }
            parts += 1
            if parts > maxParts { break }
            start = head
        }
        guard start > 0, start < rows.count else { return start < rows.count ? start : 0 }
        var clean = start
        while clean < rows.count, clean - start < 50, rows[clean].createdAt == rows[clean - 1].createdAt {
            clean += 1
        }
        return clean < rows.count && rows[clean].createdAt != rows[clean - 1].createdAt ? clean : start
    }

    /// Load earlier: one older page, prepended above what is held. Single
    /// flight. The viewport stays where it was (the timeline anchors an unpinned
    /// reader), so the new rows wait above the reader instead of pushing them.
    /// A failure leaves the row as a retry; a server that says it no longer
    /// pages (the route moved to a replica) removes it.
    func loadEarlier() async {
        guard isActive, showsLoadEarlier, !loadingEarlier,
              let cursor = historyMessages.first?.createdAt else { return }
        loadingEarlier = true
        loadEarlierFailed = false
        loadEarlierNeedsMac = false
        loadEarlierMachineAway = nil
        defer { loadingEarlier = false }
        do {
            let page = try await api.sessionTranscriptPage(
                id: sessionId, before: cursor, since: nil, visible: Self.pageVisibleRows)
            guard isActive, !Task.isCancelled else { return }
            // The head moved while the page was in flight (a reconcile replaced
            // or trimmed it): this page belongs to a cursor nobody holds now.
            guard historyMessages.first?.createdAt == cursor else { return }
            MainWork.track("sc.loadEarlier", count: page.messages.count) {
                prependOlder(page, cursor: cursor)
            }
        } catch let error as APIError where error.isCancelled {
            return
        } catch {
            guard isActive, !Task.isCancelled else { return }
            if let api = error as? APIError, case .server(409, "page_unavailable", _, _, _) = api {
                setCanPage(false)
            } else if let api = error as? APIError, case .server(503, "page_unavailable", let message, _, _) = api,
                      message.hasPrefix(Self.pageNeedsMacPrefix) {
                loadEarlierNeedsMac = true
            } else if let api = error as? APIError, case .server(503, "host_reconnecting", let message, _, _) = api {
                loadEarlierMachineAway = Self.machineAwayWords(message)
            } else {
                loadEarlierFailed = true
            }
            AppLog.info("session-chat", "load earlier failed", [
                "sessionId": sessionId, "error": String(describing: error),
            ])
        }
    }

    private func prependOlder(_ page: SessionTranscript, cursor: String) {
        let older = page.messages
            .filter { $0.timestamp < cursor }
            .map { Self.row(from: $0) }
        // An empty page that claims more would leave a row that never loads.
        setOlderExists(page.truncated && !older.isEmpty)
        guard !older.isEmpty else { return }
        readerLoadedHead = true
        // The rows the page still draws from its stream keep their minted ids and their places.
        let owed = historyMessages.filter(Self.isProvisional)
        let saved = owed.isEmpty ? historyMessages : historyMessages.filter { !Self.isProvisional($0) }
        let next = SessionOwedRows.placing(
            owed, in: Self.assignStableIDs(older + saved), places: owedPlaces,
            bubbles: Set(pendingUser.compactMap(\.clientMessageId)))
        if next != historyMessages { historyMessages = next }
        FreezeContext.shared.setHistoryRows(next.count, on: freezeSurface)
    }

    /// Derive a stable id per row from its content so re-fetches don't churn
    /// identities. Same (role, timestamp, kind, text) → same id across loads; a
    /// per-key occurrence suffix disambiguates true duplicates.
    /// Pure: `SessionPageCopy.holdRecent` gives a copy its ids off the main thread.
    nonisolated static func assignStableIDs(_ rows: [ChatMessage]) -> [ChatMessage] {
        var counts: [String: Int] = [:]
        return rows.map { m in
            // The PAYLOAD rides the digest, not just `text`. A tool row appears
            // in a live transcript read BEFORE its `resultPreview` exists
            // (running → finished), and a thinking row's excerpt can arrive with
            // a later read. The row id is what keys TimelineLayoutActor's
            // per-message row memo, so an id that ignored the payload would keep
            // serving the older rows — the expanded card would say "Running…"
            // for ever, and a reasoning row would never grow its excerpt.
            var digest = Hasher()
            digest.combine(m.text)
            digest.combine(m.detail)
            digest.combine(m.inputPreview)
            digest.combine(m.resultPreview)
            digest.combine(m.thinkingText)
            digest.combine(m.agent)
            digest.combine(m.isError)
            digest.combine(m.sentBy)
            digest.combine(m.sentTo)
            digest.combine(m.about)
            digest.combine(m.source)
            let base = "\(m.role)|\(m.createdAt)|\(m.kind?.rawValue ?? "")|\(digest.finalize())"
            let n = counts[base, default: 0]
            counts[base] = n + 1
            var row = ChatMessage(id: "\(base)#\(n)", role: m.role, text: m.text,
                                  createdAt: m.createdAt, kind: m.kind, source: m.source,
                                  detail: m.detail, resultPreview: m.resultPreview,
                                  agent: m.agent, thinkingText: m.thinkingText,
                                  inputPreview: m.inputPreview, detailRef: m.detailRef, isError: m.isError)
            row.sentBy = m.sentBy
            row.walnutMessageId = m.walnutMessageId
            row.saidFor = m.saidFor
            row.saidInstead = m.saidInstead
            row.saidParts = m.saidParts
            row.added = m.added
            row.textWithoutContext = m.textWithoutContext
            row.injectedAfter = m.injectedAfter
            row.injectedBefore = m.injectedBefore
            row.sentTo = m.sentTo
            row.about = m.about
            row.aboutTagged = m.aboutTagged
            row.thread = m.thread
            row.opensTurn = m.opensTurn
            row.taskReport = m.taskReport
            row.reactions = m.reactions
            row.hidden = m.hidden
            row.cards = m.cards
            return row
        }
    }

    /// The incoming rows, except that a CLIPPED copy of a text row never replaces
    /// the whole text this page already holds for it.
    ///
    /// Reads clip at different budgets: a rich read (open, turn end, Load earlier)
    /// at the phone's row bound, 16K, while the slim 5s poll, the cached first
    /// phase and a replica's synced file keep the pushed tail's 4K
    /// (core/sessions/transcript-clip.ts on the server). Without this, a degraded
    /// page cut a reply the rich read had delivered whole back to its first 4,000
    /// characters plus "…" on every poll. Same row = same role and time, a text
    /// row on both sides, a held text longer than the server's smallest budget
    /// (nothing shorter was ever clipped, so a reply that really ends in "…" is
    /// left alone), and the clipped text minus its "…" starts the held one. The
    /// prefix is compared in Unicode scalars: the server cuts on a code-point
    /// boundary, which can fall inside a grapheme cluster. A provisional reply is
    /// never a source: it holds the whole turn's streamed text, which can span
    /// several of the server's rows.
    static func keepingWholeText(_ messages: [SessionTranscript.Message],
                                 held: [ChatMessage]) -> [ChatMessage] {
        keepingHidden(keepingWholeInjected(keepingWholeRowText(messages, held: held), held: held), held: held)
    }

    /// The lines Walnut hid from a reply ride only a rich read (`hidden`): a slim poll's copy of
    /// the same reply (same role, time and text) keeps the ones a rich read delivered, so the
    /// developer's "Hidden by Walnut" row never blinks out between rich reads.
    static func keepingHidden(_ rows: [ChatMessage], held: [ChatMessage]) -> [ChatMessage] {
        guard rows.contains(where: { $0.kind == nil && $0.hidden == nil }) else { return rows }
        var known: [String: String] = [:]
        for m in held where m.kind == nil && !isProvisional(m) {
            if let hidden = m.hidden { known["\(m.role)|\(m.createdAt)|\(m.text)"] = hidden }
        }
        guard !known.isEmpty else { return rows }
        return rows.map { m in
            guard m.kind == nil, m.hidden == nil, let hidden = known["\(m.role)|\(m.createdAt)|\(m.text)"] else { return m }
            var kept = m
            kept.hidden = hidden
            return kept
        }
    }

    private static func keepingWholeRowText(_ messages: [SessionTranscript.Message],
                                            held: [ChatMessage]) -> [ChatMessage] {
        func clipped(_ m: SessionTranscript.Message) -> Bool {
            m.kind == nil && m.text.unicodeScalars.last == "\u{2026}"
        }
        guard messages.contains(where: clipped) else { return messages.map { row(from: $0) } }
        var whole: [String: [ChatMessage]] = [:]
        for m in held where m.kind == nil && !isProvisional(m) && m.text.utf16.count > slimTextMax {
            whole["\(m.role)|\(m.createdAt)", default: []].append(m)
        }
        guard !whole.isEmpty else { return messages.map { row(from: $0) } }
        return messages.map { m in
            guard clipped(m), let candidates = whole["\(m.role)|\(m.timestamp)"] else { return row(from: m) }
            let head = m.text.unicodeScalars.dropLast()
            guard let longer = candidates.first(where: {
                $0.text.utf8.count > m.text.utf8.count && $0.text.unicodeScalars.starts(with: head)
            }) else { return row(from: m) }
            // What Walnut added was read off that whole text too: the clipped read's
            // copy of it may be cut the same way.
            var kept = row(from: m, text: longer.text)
            kept.added = longer.added ?? m.added
            kept.textWithoutContext = longer.textWithoutContext ?? m.textWithoutContext
            // Offsets into the very text they came with.
            kept.cards = longer.cards
            return kept
        }
    }

    /// The same rule for the lines the CLI put in after (or before) a row: each is
    /// clipped on its own, at the read's budget, so a slim poll cut a skill's text a
    /// rich read had delivered whole, whatever the row it rides. A clipped line keeps
    /// the whole text held for it at the same place (the row's role, time and kind,
    /// the line's kind and label, the clipped text minus its "…" starting the held one).
    static func keepingWholeInjected(_ rows: [ChatMessage], held: [ChatMessage]) -> [ChatMessage] {
        func clipped(_ item: CliInjectedItem) -> Bool { item.text.unicodeScalars.last == "\u{2026}" }
        guard rows.contains(where: { ($0.injectedAfter ?? []).contains(where: clipped)
            || ($0.injectedBefore ?? []).contains(where: clipped) }) else { return rows }
        func place(_ m: ChatMessage) -> String { "\(m.role)|\(m.createdAt)|\(m.kind?.rawValue ?? "")" }
        var whole: [String: [CliInjectedItem]] = [:]
        for m in held where !isProvisional(m) {
            let items = (m.injectedBefore ?? []) + (m.injectedAfter ?? [])
            if !items.isEmpty { whole[place(m), default: []] += items }
        }
        guard !whole.isEmpty else { return rows }
        func keep(_ items: [CliInjectedItem]?, candidates: [CliInjectedItem]) -> [CliInjectedItem]? {
            items?.map { item in
                guard clipped(item) else { return item }
                let head = item.text.unicodeScalars.dropLast()
                guard let longer = candidates.first(where: {
                    $0.kind == item.kind && $0.label == item.label
                        && $0.text.utf8.count > item.text.utf8.count && $0.text.unicodeScalars.starts(with: head)
                }) else { return item }
                return longer
            }
        }
        return rows.map { m in
            guard let candidates = whole[place(m)] else { return m }
            var kept = m
            kept.injectedAfter = keep(m.injectedAfter, candidates: candidates)
            kept.injectedBefore = keep(m.injectedBefore, candidates: candidates)
            return kept
        }
    }

    /// The CLI's abort line, in both forms it writes.
    static func isInterruptMarker(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return t == "[Request interrupted by user]" || t == "[Request interrupted by user for tool use]"
    }

    /// One transcript row as a timeline message. Ids are assigned after a merge
    /// (`assignStableIDs`), because they must be unique across it.
    static func row(from m: SessionTranscript.Message, text: String? = nil) -> ChatMessage {
        if m.role == "user", isInterruptMarker(text ?? m.text) {
            // The CLI writes this line into the conversation when a turn is stopped
            // (the phone's Stop, an interrupting send, or the person at the terminal).
            // It is plumbing, not words the person typed: a card, like the web console's.
            var stop = ChatMessage(
                id: "", role: "user", text: "Turn stopped before it finished.",
                createdAt: m.timestamp, kind: .notification, source: "interrupt"
            )
            stop.opensTurn = m.opensTurn
            return stop
        }
        if m.cliError == true, m.role != "user" {
            // Claude Code's own error reply ("Claude Code: Prompt is too long"): the model never
            // answered. Its error notice, as the live `cli-error` frame draws it. It may be all a
            // wake-up wrote: it keeps the turn start, or the error would end the turn before it.
            var notice = ChatMessage.cliErrorNotice(text: text ?? m.text, createdAt: m.timestamp)
            notice.opensTurn = m.opensTurn
            return notice
        }
        var row = ChatMessage(
            id: "",
            role: m.role,
            text: text ?? m.text,
            createdAt: m.timestamp,
            kind: mapKind(m.kind),
            detail: m.detail,
            resultPreview: m.resultPreview,
            agent: m.agent,
            thinkingText: m.thinkingText,
            inputPreview: m.inputPreview,
            detailRef: m.detailRef,
            isError: m.isError
        )
        row.sentBy = m.sentBy
        row.walnutMessageId = m.walnutMessageId
        row.saidFor = m.saidFor
        row.saidInstead = m.saidInstead
        row.saidParts = m.saidParts
        row.added = m.added
        row.textWithoutContext = m.textWithoutContext
        row.injectedAfter = m.injectedAfter
        row.injectedBefore = m.injectedBefore
        row.sentTo = m.sentTo
        row.about = m.about
        row.aboutTagged = m.aboutTagged
        row.thread = m.thread
        row.opensTurn = m.opensTurn
        row.taskReport = m.taskReport
        row.reactions = m.reactions
        row.hidden = m.hidden
        row.cards = m.cards
        return row
    }

    /// Mirror of the server's LIVE transcript budget (core/sessions/transcript-clip.ts
    /// `'live'`, which the turn-end rich refetch uses): keep a reply up to the
    /// phone's own row bound whole, so the provisional row is byte-identical to the
    /// canonical row the refetch swaps in (identical text → identical stable id →
    /// no visible flash). This used to mirror the pushed tail's 4K, which cut
    /// finished replies short (seen 2026-10-10): every reply past 4,000
    /// characters streamed in whole, then snapped to its head plus "…" here.
    /// Lengths are UTF-16 units, as the server counts them.
    static let liveTextMax = MarkdownParser.oversizedRowClipLimit
    static let liveRichTextMax = LiveMarkdownWindow.windowMax
    /// The server's pushed-tail budget (TRANSCRIPT_TEXT_MAX): it only ever clips
    /// a text longer than this.
    static let slimTextMax = 4_000

    /// The finished turn's provisional reply: its text, and the tasks an Org chat's
    /// line named. The line leaves the text and rides as `about` before the clip, as
    /// the server's history parse does, so the provisional row matches the canonical
    /// one and the turn-end duplicate check compares like with like.
    static func provisionalReply(_ liveText: String, truncated: Bool, listHidden: Bool) -> (text: String, about: [String]?) {
        guard !truncated else { return ("", nil) }
        // Walnut's own lines leave first, as the history parse drops them before it reads the tag.
        let reading = SessionOwedRows.words(liveText, listHidden: listHidden)
        return (clipProvisional(reading.text), reading.ids.isEmpty ? nil : reading.ids)
    }

    static func clipProvisional(_ text: String) -> String {
        guard text.utf16.count > liveTextMax else { return text }
        let limit = looksLikeMarkup(text) ? liveRichTextMax : liveTextMax
        guard text.utf16.count > limit else { return text }
        // Where the server cuts (core/text-cut.ts cutEnd): `limit` UTF-16 units,
        // one back when that splits a surrogate pair. A markup reply past 48K also
        // loses its unfinished trailing tag on the server, which this does not
        // copy: the refetch then swaps the row once.
        let utf16 = text.utf16
        var cut = utf16.index(utf16.startIndex, offsetBy: limit)
        if cut.samePosition(in: text.unicodeScalars) == nil { cut = utf16.index(before: cut) }
        return String(String.UnicodeScalarView(text.unicodeScalars[..<cut])) + "…"
    }

    /// The server's choice of budget (transcript-clip.ts `looksLikeMarkup`): a
    /// closing tag, a start tag with an attribute, or a self-closing tag. Ported
    /// rather than approximated with `RichHTMLSegments.isRich`, which skips tags in
    /// code and so picks the prose budget for a reply the server gives 48K.
    static func looksLikeMarkup(_ text: String) -> Bool {
        guard text.utf8.contains(UInt8(ascii: "<")) else { return false }
        return text.range(of: #"</[a-zA-Z]"#, options: .regularExpression) != nil
            || text.range(of: #"<[a-zA-Z][a-zA-Z0-9:-]*\s[^<>]*>"#, options: .regularExpression) != nil
            || text.range(of: #"<[a-zA-Z][a-zA-Z0-9:-]*\s*/>"#, options: .regularExpression) != nil
    }

    private static func mapKind(_ raw: String?) -> ChatMessage.Kind? {
        switch raw {
        case "tool": return .tool
        case "thinking": return .thinking
        default: return nil
        }
    }

    // MARK: - Send

    /// Voice mode: what the session says beside its running step to `text`, which was just sent. nil when it
    /// says nothing there, or could not be asked: then the message is answered once the step ends, as before.
    func answerBeside(_ text: String, unsaid: String?) async -> VoiceBeside.Answer? {
        guard let sent = lastSpoken, sent.text == text, let id = sent.messageID else { return nil }
        do {
            guard let words = try await api.voiceAnswerBeside(id: sessionId, text: text, messageId: id, unsaid: unsaid) else { return nil }
            return VoiceBeside.Answer(words: words, messageID: id) { [weak self] in
                self?.saidBeside.append(SaidBeside(
                    words: words, bubbleID: sent.bubbleID, messageID: id, instead: unsaid,
                    createdAt: ISO8601DateFormatter().string(from: AppClock.now())))
            }
        } catch {
            if !Task.isCancelled {
                AppLog.info("voice-mode", "no answer beside the step", ["error": String(describing: error)])
            }
            return nil
        }
    }

    /// Voice mode: the person cut a reading short after hearing `heard`. Best effort.
    func reportVoiceCut(heard: String, unheard: String?) async {
        do {
            try await api.reportVoiceCut(id: sessionId, heard: heard, unheard: unheard)
        } catch {
            AppLog.info("voice-mode", "the server did not take where the reading was cut", [
                "error": String(describing: error),
            ])
        }
    }

    /// Optimistic user bubble → POST. Composer stays enabled (sessions accept
    /// mid-turn messages). On failure the bubble STAYS in the timeline marked
    /// failed (tap to retry / copy / delete) — the user's text never vanishes.
    ///
    /// Idempotency: the bubble carries a `qm-mobile-*` id minted ONCE here, and
    /// every re-send of it (automatic backoff below, or a manual tap) POSTs the
    /// SAME id. The server's durable queue dedupes on it, so a retry after a
    /// lost ack collapses onto the original row instead of delivering the turn
    /// twice. See SendRetryPolicy.
    ///
    /// The page need not be on screen. Voice mode's words are often in hand only
    /// after the person locked the phone or switched apps (the recorder holds
    /// background time for exactly that), and a guard on the page state here
    /// returned before any bubble existed: the words went nowhere, and their
    /// recording was already deleted (App Store gate r9, finding 1). The bubble
    /// and the POST are this store's own state, an acceptance while away is
    /// written as any other (`deliver`), and a failure leaves the failed bubble,
    /// to retry under the same id when the page is back.
    @discardableResult
    func send(_ text: String, images: [SelectedImage] = [], files: [ComposerFile] = [],
              voice: Bool = false, interrupt: Bool = false,
              savedClaim: SavedClaim? = nil) async -> Bool {
        guard canSend else { return false }
        errorMessage = nil
        let jpegDatas = images.map(\.jpegData)
        var optimistic = ChatMessage(
            id: "pending-\(Date().timeIntervalSince1970)",
            role: "user", text: text,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
        )
        optimistic.pending = true
        optimistic.clientMessageId = SendRetryPolicy.newMessageId()
        // The takes in the box belong to the box's own send, not to a spoken turn or a saved message sent beside it.
        if !voice && savedClaim == nil {
            DictatedTakes.claim(surface: ComposerSurfaceID.session(sessionId).raw, message: optimistic.clientMessageId)
        }
        // Spoken (voice mode): every attempt of this bubble, retries included,
        // goes out with `voice: true`.
        if voice {
            voiceBubbleIDs.insert(optimistic.id)
            voiceTurns.said(optimistic.clientMessageId)
            lastSpoken = (text, optimistic.id, optimistic.clientMessageId)
        }
        if interrupt { interruptBubbleIDs.insert(optimistic.id) }
        if let savedClaim { savedClaims[optimistic.id] = savedClaim }
        // Carry thumbnails so the bubble shows them at once and a failed send
        // retains them for retry (the user's attachments never vanish).
        if !jpegDatas.isEmpty { optimistic.localImages = jpegDatas }
        // Files are uploaded first, then the message names their paths (`deliver`).
        if !files.isEmpty { optimistic.localFiles = files }
        // Until the server has it, the send exists only here: keep it on disk, words
        // alone too, so the app being ended (mid-upload, or while a send waits out a
        // Mac that is away, then settles as not sent) does not lose it
        // (`PendingFileSends`). 2026-11-25: a words-only send lived in memory only.
        // A saved message's send keeps none: if the app ends mid-send, the saved message (its claim
        // lapses) is the copy, not a failed bubble a relaunch would offer to send again.
        if savedClaim == nil {
            PendingFileSends.save(PendingFileSends.Entry(
                bubbleID: optimistic.id, messageID: optimistic.clientMessageId, sessionID: sessionId,
                text: text, createdAt: optimistic.createdAt, voice: voice,
                files: files.map(PendingFileSends.ref), held: [:], imageCount: jpegDatas.count, savedAt: Date()
            ), images: jpegDatas)
        }
        sendBaselines[optimistic.id] = Set(historyMessages.lazy.filter(\.isUser).map(\.id))
        closeRun(before: optimistic.id, messageID: optimistic.clientMessageId)
        pendingUser.append(optimistic)
        // His own send goes to the newest message only where he is there already, with the
        // experiment on (SendKeepsPlace); off, every send re-pins, as before.
        if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {
            bottomPinned = true
            if isActive { scrollToBottomSignal += 1 }
        }
        return await deliver(
            bubbleID: optimistic.id, messageId: optimistic.clientMessageId,
            text: text, jpegDatas: jpegDatas, attempt: 0, firstFailureAt: nil
        )
    }

    /// A message is going out: what the live region shows of the running turn now
    /// stays above it, and only what streams in afterwards is drawn below it. The
    /// live region starts empty again; a call still running finishes in its run.
    private func closeRun(before bubbleID: String, messageID: String?) {
        pinOwedRows(beforeSend: messageID)
        tailSeq += 1
        let runID = "sent-run-\(tailSeq)"
        guard streaming else {
            sentRuns.send(bubbleID, runID: runID, rows: ([], [:]), streaming: false)
            return
        }
        flushPendingDelta()
        flushLiveThinking()
        let rows = SessionSentRuns.rows(
            runID: runID,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()),
            thinking: live.thinkingText, text: Self.clipProvisional(liveText), tools: live.tools)
        sentRuns.send(bubbleID, runID: runID, rows: rows, text: liveText, streaming: true)
        liveText = ""
        trimLiveLead = true
        liveTextTruncated = false
        liveTextBound = LiveMarkdownWindow.TailBound()
        live.reset()
        if !liveThinking.isEmpty { liveThinking = "" }
        setLiveTools([])
        // The activity row keeps naming a call that is still running: it finishes
        // in its run, and its result clears the label (`process`).
        FreezeContext.shared.setLiveText(chars: 0, truncated: false, on: freezeSurface)
    }

    /// One delivery attempt for an existing bubble. `attempt` counts AUTOMATIC
    /// retries already made (0 = the user's original send); `firstFailureAt`
    /// anchors the retry budget so the whole ladder is bounded in wall-clock
    /// time, not just in attempts.
    ///
    /// A bubble with files is delivered by one store at a time in this process
    /// (`FileSendFlights`): a store that finds another's attempt running waits for
    /// its outcome, and the whole attempt, uploads, POST and the kept copy's
    /// removal, holds background time, so a phone locked after the uploads still
    /// gets the server's answer and the kept copy is not sent again later.
    /// A send of words alone goes the same way (no uploads): it is kept on disk as well
    /// (`send`), so a page opened again while it runs must wait for it, never post it again.
    @discardableResult
    private func deliver(
        bubbleID: String, messageId: String?, text: String, jpegDatas: [Data],
        attempt: Int, firstFailureAt: Date?
    ) async -> Bool {
        let files = pendingUser.first(where: { $0.id == bubbleID })?.localFiles ?? []
        let me = ObjectIdentifier(self)
        // A page of this session already got it taken (this one was left and
        // opened again): it is delivered, and its files are gone from the phone.
        if FileSendFlights.wasAccepted(bubbleID) {
            markAccepted(bubbleID)
            return true
        }
        let watch = UUID()
        for file in files {
            FileSendFlights.watch(file.id, by: watch) { [weak self] held in
                self?.noteUploadHeld(file.id, bubbleID: bubbleID, held: held)
            }
        }
        defer { for file in files { FileSendFlights.unwatch(file.id, by: watch) } }
        let generation = FileSendFlights.generation
        while !FileSendFlights.begin(bubbleID, owner: me) {
            // Another page's store is sending this message: its outcome is ours.
            if await FileSendFlights.outcome(of: bubbleID) {
                markAccepted(bubbleID)
                return true
            }
            // The pairing went while it waited (`FileSendFlights.forgetAll`): the
            // send was the old server's, and nothing of it goes now.
            guard FileSendFlights.generation == generation else {
                if savedClaims[bubbleID] != nil { dropSavedSend(bubbleID) }
                return false
            }
        }
        var accepted = false
        defer { FileSendFlights.end(bubbleID, owner: me, accepted: accepted) }
        accepted = await SessionFileUploader.withBackgroundTime("session-send") {
            await deliverAttempt(bubbleID: bubbleID, messageId: messageId, text: text, jpegDatas: jpegDatas,
                                 attempt: attempt, firstFailureAt: firstFailureAt)
        }
        return accepted
    }

    @discardableResult
    private func deliverAttempt(
        bubbleID: String, messageId: String?, text: String, jpegDatas: [Data],
        attempt: Int, firstFailureAt: Date?
    ) async -> Bool {
        lastDeliveryToken += 1
        let token = lastDeliveryToken
        deliveryOwners[bubbleID] = token
        attemptsRunning.insert(bubbleID)
        defer {
            if deliveryOwners[bubbleID] == token {
                attemptsRunning.remove(bubbleID)
                attemptsBehind.remove(bubbleID)
            }
        }
        let heldAtStart = heldTotal(bubbleID)
        let payloads = await Self.buildImagePayloads(jpegDatas)
        // Encoding is a real suspension point (5 large photos take a moment).
        // If this attempt was cancelled meanwhile, do NOT fire the request: the
        // bubble waits for its retry (`pauseDelivery`). A page that went away does
        // not stop it: the message is the person's, the bubble is this store's own
        // state (see `send`), and a running process can post it. Automatic
        // retries never start while away (`scheduleRetry`, `cancelRetryTasks`).
        guard !Task.isCancelled else {
            guard deliveryOwners[bubbleID] == token else { return false }
            pauseDelivery(bubbleID: bubbleID, messageId: messageId, text: text,
                          jpegDatas: jpegDatas, attempt: attempt, firstFailureAt: firstFailureAt)
            return false
        }
        do {
            // Attached files go to the host first; the message then names where
            // they landed. A failure here is a failure of this attempt like any
            // other (the ladder below), and a retry resumes where this one stopped.
            let wireText = try await textWithUploadedFiles(bubbleID: bubbleID, text: text)
            let interrupting = interruptBubbleIDs.contains(bubbleID)
            // A message with files sent before this one, still going up, goes
            // first: the server gets messages in the order they were sent. An
            // interrupt is meant to cut in, so it does not wait.
            if !interrupting {
                guard await waitForEarlierFileSends(bubbleID) else {
                    guard deliveryOwners[bubbleID] == token else { return false }
                    // The page went away while it waited: it goes on when it is back.
                    pauseDelivery(bubbleID: bubbleID, messageId: messageId, text: text,
                                  jpegDatas: jpegDatas, attempt: attempt, firstFailureAt: firstFailureAt)
                    return false
                }
                // A manual retry took over while this one waited: that one posts.
                guard deliveryOwners[bubbleID] == token else { return false }
            }
            let receipt: SessionSendReceipt
            if let claim = savedClaims[bubbleID] {
                // The server removes the saved message itself once it accepts this send.
                receipt = try await api.sendSavedSessionMessage(
                    id: sessionId, text: wireText, messageId: messageId, savedClaim: claim
                )
            } else {
                receipt = try await api.sendSessionMessage(
                    id: sessionId, text: wireText, images: payloads, messageId: messageId,
                    voice: voiceBubbleIDs.contains(bubbleID), interrupt: interruptBubbleIDs.contains(bubbleID),
                    afterTurn: afterTurnBubbleIDs.contains(bubbleID)
                )
            }
            savedClaims[bubbleID] = nil
            voiceBubbleIDs.remove(bubbleID)
            interruptBubbleIDs.remove(bubbleID)
            afterTurnBubbleIDs.remove(bubbleID)
            if interrupting, let messageId { onInterruptAccepted?(messageId) }
            // Accepted: the server holds the message under this bubble's id, so
            // what follows is written whatever the page is doing: on screen, in the
            // background, closed, or this attempt's task cancelled (a manual retry
            // superseded an automatic one). All three steps are the store's own
            // state and start nothing. An early return here once skipped them while
            // the page was away, and a bubble left pending is never absorbed
            // (`bubblesAbsorbed`) and cannot be retried: its row and a grey copy
            // both stayed on the page for good (App Store gate r8, finding 1).
            //
            // 1. The bubble stops "sending". 2. Its row may already be on the page:
            // the turn can write it before the answer to the POST arrives.
            // Otherwise the next transcript read (resume, open) absorbs it.
            markAccepted(bubbleID, follow: !interrupting)
            // 3. A relayed 202 proves the bridge is up: clear an outage a previous
            // attempt raised, same reasoning as a delivered snapshot, so a page that
            // comes back shows no stale outage. A BANKED 202 proves the opposite
            // (the replica queued it because the bridge is down), so it leaves the
            // link state alone. Away, there is no stream and no grace timer to stop.
            if !receipt.queued { noteBridgeUp() }
            return true
        } catch {
            // A newer attempt of this bubble (a manual retry that superseded this
            // automatic one) owns its state: this one's failure says nothing now.
            guard deliveryOwners[bubbleID] == token else { return false }
            // A saved message's send that did not go: no failed bubble, no retry. The saved message
            // is the copy; its model lets the claim go and says so.
            if savedClaims[bubbleID] != nil {
                dropSavedSend(bubbleID)
                return false
            }
            // A file upload's own transient answers (a hop's 504, the Mac away for a
            // moment) ride the same ladder as a POST's.
            let hasFiles = pendingUser.first(where: { $0.id == bubbleID })?.localFiles?.isEmpty == false
            let retryable = SendRetryPolicy.isRetryable(error) || (hasFiles && SessionFileUploader.clearsOnItsOwn(error))
            // Bytes reached the host in this attempt: the link works again, so the
            // ladder starts over (two drops in a long upload do not stop it).
            let progressed = heldTotal(bubbleID) > heldAtStart
            let ladderAttempt = progressed ? 0 : attempt
            let ladderStart = progressed ? nil : firstFailureAt
            // PAUSED, NEVER ABANDONED (see `suspend`). An attempt the app's going
            // away cut short (`cancelRetryTasks` cancels a retry's task; a request in
            // flight ends cancelled), or one that met a condition the ladder rides
            // out while the page is away, keeps its waiting notice: `resume` and
            // `open` re-arm it under the same id, and the server answers a repeat of
            // a message it already has once. Settling it as the terminal "Not sent"
            // left nothing to re-arm, so a message the server had stayed on the page
            // as a second, failed copy (App Store gate r8, Q1r).
            if Self.isCancellation(error) || (!isActive && retryable) {
                pauseDelivery(bubbleID: bubbleID, messageId: messageId, text: text,
                              jpegDatas: jpegDatas, attempt: ladderAttempt, firstFailureAt: ladderStart)
                return false
            }
            // Anything else while away is settled silently, but must NOT leave a
            // forever-pending bubble: the draft is already cleared, so the failed
            // bubble (tap to retry) is the only copy of the text.
            if !isActive {
                settleFailed(bubbleID)
                return false
            }
            // Two shapes ride the same ladder, for the same reason — nothing is
            // wrong with the message and the condition clears on its own:
            //  - 503 bridge_offline / needs_leader: the host's bridge, or the Mac, is
            //    not answering right now (APIError.isLeaderUnreachableForNow).
            //  - a TRANSPORT failure (timeout / connection lost): the request
            //    never got an answer. This was the 2026-08-20 gap — the phone
            //    abandoned two 30s POSTs mid-outage and jumped straight to the
            //    red "Not sent" while the session was healthy and streaming,
            //    because the ladder only reacted to a 503 RESPONSE. Safe to
            //    retry only because the bubble's `qm-*` id makes the send
            //    idempotent end-to-end (see SendRetryPolicy).
            if retryable {
                if (error as? APIError)?.isLeaderUnreachableForNow == true {
                    noteBridgeDown()
                }
                // Retryable: ride it out on the backoff ladder rather than
                // making the user the retry loop. The bubble stays visible and
                // manually retryable throughout (same id, so a manual tap
                // racing the timer still can't double-deliver).
                let failedAt = ladderStart ?? Date()
                let next = ladderAttempt + 1
                let elapsed = Date().timeIntervalSince(failedAt)
                if SendRetryPolicy.shouldRetry(attempt: next, elapsed: elapsed) {
                    markWaitingForRetry(bubbleID)
                    scheduleRetry(
                        bubbleID: bubbleID, messageId: messageId, text: text,
                        jpegDatas: jpegDatas, attempt: next, firstFailureAt: failedAt
                    )
                    return false
                }
                // Budget spent — settle on the honest "Not sent" copy.
                settleFailed(bubbleID)
                return false
            }
            settleFailed(bubbleID)
            if let apiError = error as? APIError, apiError.isSessionDead {
                dead = true
            } else if let apiError = error as? APIError, apiError.code == "images_not_supported_cloud" {
                errorMessage = "Images can only be sent to sessions while your Mac is online."
            } else if let apiError = error as? APIError, apiError.code == "files_need_daemon_upgrade" {
                errorMessage = "This session's host can't take files yet. It updates itself the next time your Mac connects to it; then tap the message to send it again."
            } else {
                errorMessage = error.localizedDescription
            }
            return false
        }
    }

    /// A saved message's send that did not go: its bubble, kept copy and retry go, as if it had never
    /// been tried (`discardFailed` without telling the held-send record anything: nothing was
    /// thrown away, the saved message still holds the words).
    private func dropSavedSend(_ bubbleID: String) {
        savedClaims[bubbleID] = nil
        retryTasks[bubbleID]?.cancel()
        retryTasks[bubbleID] = nil
        voiceBubbleIDs.remove(bubbleID)
        interruptBubbleIDs.remove(bubbleID)
        afterTurnBubbleIDs.remove(bubbleID)
        PendingFileSends.remove(session: sessionId, bubble: bubbleID)
        pendingUser.removeAll { $0.id == bubbleID }
        sentRuns.discarded(bubbleID)
        sendBaselines[bubbleID] = nil
        attemptsRunning.remove(bubbleID)
        attemptsBehind.remove(bubbleID)
        deliveryOwners[bubbleID] = nil
    }

    /// The server has this bubble's message: it stops "sending", the app's copies
    /// of its files and its kept copy go (the host and the server hold them now),
    /// and its row takes its place once the transcript has it.
    private func markAccepted(_ bubbleID: String, follow: Bool = true) {
        acceptedSends &+= 1
        if let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) {
            // An interrupt goes in at once (`hideWhileGoingOut`): no Queued on its bubble.
            if follow, let messageId = pendingUser[idx].clientMessageId { onAccepted?(messageId) }
            if let id = pendingUser[idx].clientMessageId {
                acceptedMessageIDs.insert(id)
                noteHeldSend(id, .delivered)
            }
            pendingUser[idx].pending = false
            pendingUser[idx].failed = false
            pendingUser[idx].retryNotice = nil
            for file in pendingUser[idx].localFiles ?? [] { forgetUpload(file) }
        }
        PendingFileSends.remove(session: sessionId, bubble: bubbleID)
        absorbDelivered()
    }

    /// Terminal failed state: red bubble + "Not sent — tap to retry".
    private func settleFailed(_ bubbleID: String) {
        guard let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) else { return }
        pendingUser[idx].pending = false
        pendingUser[idx].failed = true
        pendingUser[idx].retryNotice = nil
        // Kept that way: the next run puts it back as not sent, never sends it by itself,
        // and with how far each upload got (the progress saves come every few seconds).
        PendingFileSends.updateHeld(session: sessionId, bubble: bubbleID, held: pendingUser[idx].uploadHeld ?? [:])
        PendingFileSends.markFailed(session: sessionId, bubble: bubbleID, failed: true,
                                    file: pendingUser[idx].uploadFailedID)
    }

    /// Non-terminal failed state: still red (the message is genuinely not
    /// delivered, and pretending otherwise is the ghost-bubble bug) but the
    /// notice says an automatic retry is coming, and tapping it retries NOW.
    private func markWaitingForRetry(_ bubbleID: String) {
        guard let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) else { return }
        pendingUser[idx].pending = false
        pendingUser[idx].failed = true
        pendingUser[idx].retryNotice = SendRetryPolicy.waitingNotice(host: hostLabel)
        PendingFileSends.updateHeld(session: sessionId, bubble: bubbleID, held: pendingUser[idx].uploadHeld ?? [:])
    }

    /// An attempt that did not finish, for a reason that is not the message's: it
    /// waits for its retry. Away, that is all (the page coming back re-arms it).
    /// On screen with no retry armed (nothing else would re-arm it), the ladder
    /// goes on from here, within its budget.
    private func pauseDelivery(
        bubbleID: String, messageId: String?, text: String, jpegDatas: [Data],
        attempt: Int, firstFailureAt: Date?
    ) {
        // A saved message's send waits for nothing: it is dropped, and the saved message stays.
        if savedClaims[bubbleID] != nil {
            dropSavedSend(bubbleID)
            return
        }
        markWaitingForRetry(bubbleID)
        guard isActive, !viewClosed, retryTasks[bubbleID] == nil else { return }
        let failedAt = firstFailureAt ?? Date()
        let next = attempt + 1
        guard SendRetryPolicy.shouldRetry(attempt: next, elapsed: Date().timeIntervalSince(failedAt)) else {
            settleFailed(bubbleID)
            return
        }
        scheduleRetry(bubbleID: bubbleID, messageId: messageId, text: text,
                      jpegDatas: jpegDatas, attempt: next, firstFailureAt: failedAt)
    }

    /// The request was cancelled, not answered: URLSession's cancellation in any
    /// of the shapes it reaches here.
    nonisolated static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if (error as? APIError)?.isCancelled == true { return true }
        return (error as? URLError)?.code == .cancelled
    }

    /// Sleep, then re-attempt. Tracked so backgrounding/close cancels it —
    /// which is exactly the "app goes to background → pause" requirement: the
    /// bubble stays a visible failed one, and `resume()` re-arms the ladder for
    /// any bubble still waiting (see rearmPendingRetries).
    private func scheduleRetry(
        bubbleID: String, messageId: String?, text: String, jpegDatas: [Data],
        attempt: Int, firstFailureAt: Date
    ) {
        let delay = SendRetryPolicy.delay(forAttempt: attempt)
        let id = UUID()
        retryTasks[bubbleID]?.cancel()
        let task = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            guard let self, self.isActive else { return }
            // Bubble gone (user deleted it, or the transcript absorbed it):
            // nothing left to deliver.
            guard self.pendingUser.contains(where: { $0.id == bubbleID }) else {
                self.retryTasks[bubbleID] = nil
                return
            }
            self.retryTasks[bubbleID] = nil
            await self.deliver(
                bubbleID: bubbleID, messageId: messageId, text: text,
                jpegDatas: jpegDatas, attempt: attempt, firstFailureAt: firstFailureAt
            )
        }
        retryTasks[bubbleID] = task
        _ = id
    }

    /// Cancel every pending automatic retry (suspend / close). Bubbles keep
    /// their `retryNotice`, so a foregrounded app re-arms them.
    private func cancelRetryTasks() {
        for task in retryTasks.values { task.cancel() }
        retryTasks.removeAll()
    }

    /// Foreground: resume the ladder for bubbles that were mid-backoff when the
    /// app suspended. Attempt counting restarts (a background stretch is not
    /// evidence about the bridge), which is the forgiving direction — the id is
    /// stable, so extra attempts still can't double-deliver.
    private func rearmPendingRetries() {
        let waiting = pendingUser.filter { $0.retryNotice != nil && $0.failed == true }
        for bubble in waiting {
            guard retryTasks[bubble.id] == nil else { continue }
            scheduleRetry(
                bubbleID: bubble.id, messageId: bubble.clientMessageId, text: bubble.text,
                jpegDatas: bubble.localImages ?? [], attempt: 1, firstFailureAt: Date()
            )
        }
    }

    // MARK: - Attached files

    /// Waits while a message with files sent before `bubbleID` has not gone yet
    /// (it uploads, or waits for its automatic retry). False only when this
    /// attempt was cancelled (the caller pauses it, as any cancelled attempt).
    ///
    /// Away (the page left or in the background), only an attempt that runs
    /// still moves: one waiting for its retry, or put back and not sent yet,
    /// waits for the page, and a page opened again is a new store. Then this
    /// message goes now, out of order rather than lost: the composer already let
    /// go of it, and nothing kept it but this store.
    private func waitForEarlierFileSends(_ bubbleID: String) async -> Bool {
        // Until this attempt ends (`deliverAttempt`), a message sent after this
        // one waits for it as well: each wakes on its own timer, and the later
        // one could otherwise post first.
        if earlierFileSendInFlight(bubbleID) != nil { attemptsBehind.insert(bubbleID) }
        while let earlier = earlierFileSendInFlight(bubbleID) {
            if Task.isCancelled { return false }
            if !isActive, !attemptsRunning.contains(earlier) { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return true
    }

    /// The first bubble before `bubbleID` with files still on its way, or one
    /// waiting behind such a bubble whose attempt has not ended (`attemptsBehind`), or a
    /// put-back send not yet tried (`restoredWaiting`, `restoredGoing`: words alone too), or nil.
    func earlierFileSendInFlight(_ bubbleID: String) -> String? {
        guard let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) else { return nil }
        return pendingUser[..<idx].first { earlier in
            attemptsBehind.contains(earlier.id)
                || (earlier.pending == true && (restoredWaiting.contains(earlier.id) || restoredGoing.contains(earlier.id)))
                || (earlier.localFiles?.isEmpty == false
                    && (earlier.pending == true || (earlier.failed == true && earlier.retryNotice != nil)))
        }?.id
    }

    /// Bytes the host holds of the bubble's files, all together.
    private func heldTotal(_ bubbleID: String) -> Int64 {
        pendingUser.first(where: { $0.id == bubbleID })?.uploadHeld?.values.reduce(0, +) ?? 0
    }

    /// The words this bubble sends: with attached files, the paths the host saved
    /// them at under the files header (`ComposerFile.messageText`), each file
    /// uploaded first. Files run one after another, so progress reads in order.
    private func textWithUploadedFiles(bubbleID: String, text: String) async throws -> String {
        guard let files = pendingUser.first(where: { $0.id == bubbleID })?.localFiles, !files.isEmpty else { return text }
        var paths: [String] = []
        for file in files {
            do {
                paths.append(try await uploadedPath(for: file, bubbleID: bubbleID))
            } catch {
                // Its card says it is the one that failed (`TimelineFileChip.local`).
                if let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) {
                    pendingUser[idx].uploadFailedID = file.id
                }
                throw error
            }
        }
        return ComposerFile.messageText(text, files: files, paths: paths)
    }

    /// One file's path on the host: known already, joined while an upload of it
    /// runs (from any store), or uploaded now from where the host's copy stands.
    private func uploadedPath(for file: ComposerFile, bubbleID: String) async throws -> String {
        let start = pendingUser.first(where: { $0.id == bubbleID })?.uploadHeld?[file.id] ?? 0
        return try await FileSendFlights.resumedPath(for: file, target: .session(sessionId), transport: uploads, held: start)
    }

    private func noteUploadHeld(_ uploadID: String, bubbleID: String, held: Int64) {
        guard let idx = pendingUser.firstIndex(where: { $0.id == bubbleID }) else { return }
        let before = pendingUser[idx].uploadHeld?[uploadID]
        if before == held { return }
        pendingUser[idx].uploadHeld = (pendingUser[idx].uploadHeld ?? [:]).merging([uploadID: held]) { _, new in new }
        // The kept copy learns how far it got every few seconds: a send put back
        // after the app ended resumes near there (an older offset only costs
        // chunks the host acknowledges without writing).
        let now = Date()
        if now.timeIntervalSince(heldSavedAt[bubbleID] ?? .distantPast) > 3 || held == pendingUser[idx].localFiles?.first(where: { $0.id == uploadID })?.size {
            heldSavedAt[bubbleID] = now
            PendingFileSends.updateHeld(session: sessionId, bubble: bubbleID, held: pendingUser[idx].uploadHeld ?? [:])
        }
        // A retry whose bytes are moving again is being sent, not waiting: the
        // card shows the upload's progress, and a new failure marks it again.
        if pendingUser[idx].failed == true, let before, held > before {
            pendingUser[idx].failed = false
            pendingUser[idx].pending = true
            pendingUser[idx].retryNotice = nil
            pendingUser[idx].uploadFailedID = nil
        }
    }

    /// The app's copy goes once its message is accepted or the person deletes the
    /// bubble; the host keeps its own copy in the task's directory.
    private func forgetUpload(_ file: ComposerFile) {
        FileSendFlights.forget(file.id)
        ComposerFileStore.remove(file)
    }

    /// Sequential, budgeted, off-MainActor — see SelectedImage.buildPayloads.
    private nonisolated static func buildImagePayloads(_ datas: [Data]) async -> [ImagePayload] {
        await SelectedImage.buildPayloads(datas)
    }

    // MARK: - Failed-bubble actions

    /// Re-send a failed bubble. Reuses the bubble's ORIGINAL `qm-mobile-*` id:
    /// the server's queue is idempotent by that id, so if the first attempt
    /// actually landed and only its ack was lost, this retry collapses onto the
    /// same queued row instead of delivering the message twice. Minting a fresh
    /// id here would bypass the dedupe entirely.
    ///
    /// Deliberately NOT gated on the link state. A bridge_offline is the single
    /// most likely reason a bubble is sitting here failed, and gating on it (as
    /// `canSend` once did) made "tap to retry" a no-op in precisely the case it
    /// exists for. Attempting the POST is also how we FIND OUT the bridge is back
    /// (a relayed 202 clears the outage in deliver()).
    /// Only a session the server itself declared unresumable (409 → `dead`) is
    /// hopeless enough to refuse.
    func retry(_ message: ChatMessage) async {
        guard message.failed == true, !dead else { return }
        // Sent again now: it goes below whatever the turn has shown since.
        closeRun(before: message.id, messageID: message.clientMessageId)
        // A manual tap supersedes any scheduled automatic attempt for this
        // bubble (and resets the budget: the user asked for it now).
        retryTasks[message.id]?.cancel()
        retryTasks[message.id] = nil
        errorMessage = nil
        guard let idx = pendingUser.firstIndex(where: { $0.id == message.id }) else { return }
        pendingUser[idx].pending = true
        pendingUser[idx].failed = false
        pendingUser[idx].retryNotice = nil
        pendingUser[idx].uploadFailedID = nil
        PendingFileSends.markFailed(session: sessionId, bubble: message.id, failed: false)
        // Backfill an id for a bubble that predates this field (a failed send
        // from an older build restored into this session) so the retry is still
        // idempotent from here on.
        let messageId = message.clientMessageId ?? SendRetryPolicy.newMessageId()
        pendingUser[idx].clientMessageId = messageId
        await deliver(
            bubbleID: message.id, messageId: messageId, text: message.text,
            jpegDatas: message.localImages ?? [], attempt: 0, firstFailureAt: nil
        )
    }

    /// Drop one file from a send that has not gone (its card's Remove): its copy
    /// on the phone goes, the kept send forgets it, and the rest is sent again
    /// at once. A send left with nothing at all is discarded; one left with words
    /// or photos only goes as a plain message.
    func removeFile(_ fileID: String, from message: ChatMessage) async {
        guard message.failed == true,
              let idx = pendingUser.firstIndex(where: { $0.id == message.id }),
              let removal = pendingUser[idx].removeFailedFile(fileID) else { return }
        // A recorded video goes with its stills.
        guard case .removed(let gone, let rest) = removal else {
            discardFailed(pendingUser[idx])
            return
        }
        gone.forEach(forgetUpload)
        if rest.isEmpty {
            PendingFileSends.remove(session: sessionId, bubble: message.id)
        } else {
            PendingFileSends.updateFiles(session: sessionId, bubble: message.id, files: rest.map(PendingFileSends.ref))
        }
        AppLog.info("session-upload", "file removed from a send", [
            "sessionId": sessionId, "bubbleId": message.id, "uploadId": fileID, "left": String(rest.count),
        ])
        await retry(pendingUser[idx])
    }

    /// The page shows these words as a failed message the person can retry (or
    /// delete): voice mode then keeps no second copy of them.
    func showsFailedSend(of text: String) -> Bool {
        pendingUser.contains { $0.failed == true && $0.text == text }
    }

    func discardFailed(_ message: ChatMessage) {
        if let id = pendingUser.first(where: { $0.id == message.id })?.clientMessageId { noteHeldSend(id, .notSent) }
        // Deleting the bubble must also kill its pending automatic retry, or a
        // timer would re-deliver text the user just threw away.
        retryTasks[message.id]?.cancel()
        retryTasks[message.id] = nil
        voiceBubbleIDs.remove(message.id)
        interruptBubbleIDs.remove(message.id)
        afterTurnBubbleIDs.remove(message.id)
        if let files = pendingUser.first(where: { $0.id == message.id })?.localFiles {
            for file in files { forgetUpload(file) }
        }
        PendingFileSends.remove(session: sessionId, bubble: message.id)
        pendingUser.removeAll { $0.id == message.id }
        sentRuns.discarded(message.id)
        sendBaselines[message.id] = nil
        deliveryOwners[message.id] = nil
    }

    // MARK: - SSE

    private func connectStream() {
        guard isActive else { return }
        sse?.stop()
        sse = nil
        guard let url = WalnutAPI.sessionStreamURL(id: sessionId),
              let token = AppConfig.token
        else { return }
        let sid = sessionId
        streamKey = url.absoluteString
        let resumeFrom = resumeIDForNextConnection()
        if gate.lastAppliedID == nil, let resumeFrom { gate = SessionStreamReplayGate(lastAppliedID: resumeFrom) }
        sse = SSEClient(
            url: url,
            token: token,
            lastEventID: resumeFrom.map(String.init),
            onEvent: { [weak self] event in
                Task { @MainActor in self?.handle(event) }
            },
            // Counted for the composer's model pill only (see `streamConnects`).
            onConnectionChange: { [weak self] ok in
                guard ok else { return }
                Task { @MainActor in self?.streamConnects &+= 1 }
            },
            onHTTPError: { [weak self] status in
                // Older server without the stream route: abandon SSE, poll.
                if status == 404 {
                    Task { @MainActor in self?.startPolling() }
                }
            }
        )
        sse?.start()
        AppLog.info("session-chat", "stream attached", [
            "sessionId": sid, "resumedFrom": resumeFrom.map(String.init) ?? "-",
        ])
    }

    /// The stream URL the resume id is stored under (server + session).
    @ObservationIgnored private var streamKey: String?

    /// The Last-Event-ID the live stream client will send on its next connect.
    /// Internal for WalnutTests.
    var currentStreamResumeID: String? { sse?.resumeEventID }

    /// Last-Event-ID for the next connection. Only a CLOUD stream resumes: the
    /// primary's attach snapshot plus its turn-scoped replay is already exact,
    /// and a resumed primary connection would append the missed deltas on top
    /// of a snapshot that already contains them. Internal for WalnutTests.
    func resumeIDForNextConnection() -> Int? {
        switch streamKind {
        case .primary: return nil
        case .cloud: return gate.lastAppliedID
        case .unknown:
            // A fresh page: the id this device last applied on this stream,
            // which is only ever stored for a cloud stream.
            return gate.lastAppliedID ?? streamKey.flatMap { resumeIDs.id(for: $0) }
        }
    }

    private func rememberResumeID() {
        guard streamKind == .cloud, let key = streamKey, let id = gate.lastAppliedID else { return }
        resumeIDs.save(id, for: key)
    }

    private struct DeltaPayload: Codable { let delta: String }
    private struct CompactingPayload: Codable { let on: Bool }
    private struct StatusPayload: Codable { let processStatus: String }
    private struct ErrorPayload: Codable { let message: String }
    private struct SnapshotPayload: Codable {
        let blocks: [SnapshotBlock]
        let isStreaming: Bool
        let completedLen: Int
        let processStatus: String
    }
    /// The subset of a StreamingBlock the phone renders (see session-stream-buffer.ts).
    private struct SnapshotBlock: Codable {
        let type: String
        let content: String?
        let name: String?
        let status: String?
        let parentToolUseId: String?
        var variant: String?
        var progress: Bool?
        /// `user_line`: the session took a line here (`VoiceTurns.Line`).
        var rowIds: [String]?
        var taskReport: Bool?
    }

    /// Payloads at or above this many JSON bytes decode OFF the MainActor
    /// (handle → decodeSnapshotAsync). Below it the fully synchronous path is
    /// kept — zero behavior change for normal-size sessions.
    private static let asyncSnapshotBytes = 262_144

    /// Non-nil while a large snapshot decodes off-main. Internal (not
    /// private(set)-only) so WalnutTests can await deterministic completion.
    @ObservationIgnored private(set) var snapshotDecodeTask: Task<Void, Never>?
    /// Frames up to this id happened before this connection (the `replay` frame; all of them until it came).
    @ObservationIgnored private var replayedThrough = Int.max
    /// The turn on the page may be over with no end said: frames of it were lost, or the session said it is idle.
    @ObservationIgnored private var missedFrames = false
    /// It said so, and no line was taken since: the next one is a new turn's.
    @ObservationIgnored private var idleInTurn = false
    /// Generation gate for decode completions: a task cancelled by suspend()
    /// must not, on late completion, clear a NEWER task's pointer or replay
    /// its queue (same late-arrival-needs-a-generation lesson as turnGen).
    @ObservationIgnored private var snapshotDecodeGen = 0
    /// Events that arrive mid-decode. The snapshot RESETS the live region, so
    /// a delta must never apply before the snapshot it follows — buffering
    /// everything and replaying after application preserves arrival order.
    @ObservationIgnored private var queuedWhileDecoding: [SSEEvent] = []

    /// Internal (not private) for WalnutTests: WatchdogRegressionTests drives
    /// the store with scripted SSE events (snapshot / text-delta) to measure
    /// main-thread cost of the attach + live-tick paths against real payloads.
    func handle(_ event: SSEEvent) {
        guard isActive else { return }
        let admitted = gate.admit(event, now: clock.now())
        armGateExpiry()
        for frame in admitted { process(frame) }
    }

    /// Release held replay candidates once the gate's window has passed (a
    /// restarted server's new frames never present the old anchor).
    private func armGateExpiry() {
        guard let deadline = gate.holdDeadline else {
            gateExpiryTask?.cancel()
            gateExpiryTask = nil
            return
        }
        guard gateExpiryTask == nil else { return }
        let clock = self.clock
        gateExpiryTask = Task { [weak self] in
            try? await clock.sleep(seconds: deadline - clock.now())
            guard !Task.isCancelled, let self, self.isActive else { return }
            self.gateExpiryTask = nil
            let released = self.gate.expire(now: clock.now())
            if !released.isEmpty {
                AppLog.info("session-chat", "stream ids restarted, applying held frames", [
                    "sessionId": self.sessionId, "count": String(released.count),
                ])
            }
            for frame in released { self.process(frame) }
            self.armGateExpiry()
        }
    }

    /// Apply one admitted frame. Internal only through handle(); the decode
    /// queue below replays through here so a frame is never gated twice.
    private func process(_ event: SSEEvent) {
        guard isActive else { return }
        if snapshotDecodeTask != nil {
            queuedWhileDecoding.append(event)
            return
        }
        // Giant in-flight live regions (the build-34 field crash attached to
        // a 206MB one) made the synchronous decode the single biggest
        // main-thread stall of the attach path — push it off-main. Checked
        // BEFORE the Data conversion below: even that copy is O(payload).
        // (utf8.count is O(1) on Swift-native strings.)
        if event.event == "snapshot", event.data.utf8.count >= Self.asyncSnapshotBytes {
            decodeSnapshotAsync(event.data)
            return
        }
        let data = Data(event.data.utf8)
        // Its end may have been missed: anything else the session does says it as well. Not what is sent once
        // more after a snapshot that found it going on.
        if compacting, clock.now() > compactingSeenUntil, ["bridge-online", "thinking", "tool", "text-delta", "turn-end", "error"].contains(event.event) { compacting = false }
        // A tool call ends the words before it for the thread cards, a call a sent message's run
        // claims too; a replayed one (inside the twin's window after a snapshot) is in the snapshot's
        // blocks already.
        if event.event == "tool", !replayTwinOpen { cardStream.feedTool() }
        // A call that was running when a message went out lives in that message's
        // run now; its later frames go there, not to the live region.
        if event.event == "tool" || event.event == "tool-result", !sentRuns.isEmpty,
           let call = try? JSONDecoder().decode(RunToolPayload.self, from: data),
           let id = call.toolUseId, sentRuns.holdsTool(id) {
            if event.event == "tool-result" {
                sentRuns.finishTool(id, resultPreview: call.resultPreview)
                setActivity(live.activityLabel)
            } else {
                setStreaming(true)
            }
            return
        }
        // A tool call between two stretches of words: the next words are a new paragraph, not a
        // continuation ("...shard-1-doneStep 2 complete" read as one sentence).
        if event.event == "tool", !liveText.isEmpty || !pendingDelta.isEmpty {
            liveTextBreaksBeforeNext = true
            // As for the cards: a replayed call is in the snapshot already (`applySeedTracked`).
            if !replayTwinOpen { closePart(liveText + pendingDelta) }
        }
        // The three arms both live streams share. This store DOES honour
        // `impliesStreaming` (a CLI tool call is proof its own turn is running,
        // which is why the page has always flipped `streaming` here); the chat
        // store deliberately does not — see the note there.
        if let handled = LiveStreamEvents.apply(event: event.event, data: data, to: &live) {
            if handled.impliesStreaming { setStreaming(true) }
            setActivity(live.activityLabel)
            setLiveTools(live.tools)
            if handled.needsFlush { scheduleLiveFlush() }
            return
        }
        switch event.event {
        case "compacting":
            if let p = try? JSONDecoder().decode(CompactingPayload.self, from: data), p.on != compacting { compacting = p.on }
        case "snapshot":
            streamKind = .primary
            replayedThrough = .max
            if let snap = try? JSONDecoder().decode(SnapshotPayload.self, from: data) {
                applySeed(Self.computeSeed(snap))
            }
        case "turn-start":
            if var twin = replayTwin {
                if twin.untouched, !twin.turnStartSeen, clock.now() <= twin.until {
                    // The snapshot's turn once more: its text is placed already.
                    twin.noteTurnStart()
                    replayTwin = twin
                    break
                }
                endReplayTwin()
            }
            awaitingFirstTurn = false // the real turn takes over the indicator
            if startsNoTurn { break }
            (missedFrames, idleInTurn) = (false, false)
            if !(streamKind == .primary && isReplay(event)) { voiceTurns.turnStarted(after: streaming ? liveText + pendingDelta : "") }
            setStreaming(true)
            cardStream.feedTurnStart()
            markTurnStart()
            liveText = ""
            liveTextTruncated = false
            pendingDelta = ""
            liveTextBreaksBeforeNext = false
            clearLiveThinking()
            setActivity(nil)
        case "line-taken":
            // Said once more after a snapshot, which held it.
            if streamKind == .primary, isReplay(event) { break }
            if let line = try? JSONDecoder().decode(VoiceTurns.Line.self, from: data) {
                // A new turn's line may come before its `turn-start`.
                if streaming, idleInTurn { voiceTurns.lost() }
                idleInTurn = false
                voiceTurns.took(line, shown: streaming ? liveText + pendingDelta : "", isLate: isReplay(event))
            }
        case "replay":
            if let p = try? JSONDecoder().decode(ReplayPayload.self, from: data) {
                if let through = p.through { replayedThrough = through }
                // The snapshot has it all; the companion has none.
                if p.gap == true, streamKind != .primary {
                    missedFrames = true
                    voiceTurns.lost()
                }
            }
        case "text-delta":
            if let p = try? JSONDecoder().decode(DeltaPayload.self, from: data) {
                setStreaming(true)
                appendReplayAware(p.delta)
            }
        case "status":
            if let p = try? JSONDecoder().decode(StatusPayload.self, from: data) {
                if !p.processStatus.isEmpty { streamStatusCount += 1 }
                applyStatus(p.processStatus)
                if streaming, SessionStatus(p.processStatus) == .idle { (missedFrames, idleInTurn) = (true, true) }
            }
        case "turn-end":
            finalizeTurn()
            cardStream.feedTurnEnd()
        case "cli-error":
            if let p = try? JSONDecoder().decode(ErrorPayload.self, from: data) {
                showLiveCliError(p.message)
            }
        case "error":
            let p = try? JSONDecoder().decode(ErrorPayload.self, from: data)
            awaitingFirstTurn = false
            cardStream.feedError()
            if sentRuns.hasUnsettled { sentRuns.settle(); turnEndedAt = clock.now(); owedReadsLeft = Self.owedReads }
            streaming = false
            clearStopRequest()
            activity = nil
            errorMessage = p?.message ?? "The session turn failed."
        case "bridge-offline":
            if event.id == nil {
                streamKind = .cloud
                replayedThrough = .max
            }
            // Keep the SSE socket: it reaches the CLOUD fine, it is the
            // cloud-to-daemon bridge that dropped, and bridge-online arrives on
            // THIS stream. The notice waits for continuous absence (see
            // noteBridgeDown); polling starts with the chip.
            noteBridgeDown()
        case "bridge-online":
            let attachFrame = event.id == nil
            if attachFrame {
                streamKind = .cloud
                replayedThrough = .max
            }
            let wasDown = noteBridgeUp()
            // Catch up on what the bridge gap hid. Not on the attach frame of a
            // stream's FIRST connection: open()/resume() is already reading.
            if wasDown || !attachFrame || event.reconnect {
                requestTranscriptRefresh()
            }
        case "reply-sent-back":
            // A turn-end check sent the reply this turn ended on back to be written again (it told a
            // cause or a number nothing read backs): the words of it drawn here leave the live turn,
            // as they left the web chat. The rewrite streams after it.
            if let p = try? JSONDecoder().decode(SentBackPayload.self, from: data) {
                cardStream.feedSentBack(p.text)
                takeBackLiveText(p.text)
            }
        default:
            break
        }
    }

    private func closePart(_ live: String) {
        closedLive = live.trimmingCharacters(in: .whitespacesAndNewlines)
        if !closedLive.isEmpty { onPartClosed?(closedLive) }
    }

    private struct SentBackPayload: Codable { let text: String }
    private struct ReplayPayload: Codable {
        let through: Int?
        let gap: Bool?
    }

    /// A `turn-start` in the middle of the turn that runs (a message was queued during it): no end came, and none
    /// can have been missed, since this server says so (`replay`). Its words stay, and so does what it is for.
    private var startsNoTurn: Bool {
        streaming && !missedFrames && replayedThrough != .max && !(liveText.isEmpty && pendingDelta.isEmpty)
    }

    private func isReplay(_ event: SSEEvent) -> Bool { event.id.flatMap { Int($0) }.map { $0 <= replayedThrough } ?? false }

    /// Take the words of a reply the server sent back out of the live region. `words` is that reply
    /// as this stream sent it (the server says it once per reply). Only the end of what is drawn is
    /// ever taken, and only when it is those words, or the live region was cut to a bounded tail
    /// (`liveTextTruncated`) and is the end of them: anything else is left as drawn, so a short line
    /// that happens to read as the reply's end stays.
    private func takeBackLiveText(_ words: String) {
        // Words a replay kept back are drawn first: they may be part of the reply.
        endReplayTwin()
        flushPendingDelta()
        let gone = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !gone.isEmpty else { return }
        var drawn = Substring(liveText)
        while let last = drawn.last, last.isWhitespace || last.isNewline { drawn.removeLast() }
        if drawn.hasSuffix(gone) {
            drawn.removeLast(gone.count)
            while let last = drawn.last, last.isWhitespace || last.isNewline { drawn.removeLast() }
        } else if liveTextTruncated, !drawn.isEmpty, gone.hasSuffix(drawn) {
            drawn = ""
        } else {
            return
        }
        liveText = String(drawn)
        // The rewrite is a block of its own: after what stays, or at the top as after a send.
        liveTextBreaksBeforeNext = !liveText.isEmpty
        if liveText.isEmpty { trimLiveLead = true }
        FreezeContext.shared.setLiveText(chars: liveText.utf8.count, truncated: liveTextTruncated, on: freezeSurface)
    }

    private struct RunToolPayload: Decodable {
        let toolUseId: String?
        let resultPreview: String?
    }

    /// Pure result of digesting a snapshot payload — everything applySeed
    /// needs, computed WITHOUT touching MainActor state so the giant-payload
    /// path can run it off-main.
    private struct SnapshotSeed {
        let liveText: String
        let liveTextTruncated: Bool
        let activityName: String?
        let compacting: Bool
        let isStreaming: Bool
        let processStatus: String
        let hasBlocks: Bool
        /// The words after the newest tool call; nil with no call.
        let openPart: String?
        /// The lines the running turn took, each with the turn's words before it.
        var linesTaken: [VoiceTurns.Took] = []
        /// The live turn as the thread cards read it (threads_card_stream: OrgCardTurnFeed).
        var cardSeed = OrgCardTurnFeed.Seed()
    }

    /// Digest a snapshot into a seed. Only the region after `completedLen` is
    /// the in-flight turn — the rest is already in the transcript, so seeding
    /// it would duplicate history. nonisolated + pure: safe to run detached.
    ///
    /// Bounded join: walk the live text blocks from the END and keep only
    /// enough to fill the liveText cap — a 200MB live region must never be
    /// joined into one giant string just to throw most of it away.
    private nonisolated static func computeSeed(_ snap: SnapshotPayload) -> SnapshotSeed {
        // completedLen is server-supplied — clamp both ends so a malformed
        // (negative / oversized) value can't index-crash the slice.
        let liveStart = max(0, min(snap.completedLen, snap.blocks.count))
        let live = snap.blocks[liveStart...]
        // Main lane only (no parentToolUseId) — subagent lanes aren't shown here.
        let texts = live
            .filter { $0.type == "text" && $0.parentToolUseId == nil }
            .compactMap { $0.content }
        var kept: [String] = []
        var keptBytes = 0
        let budget = LiveMarkdownWindow.liveTextCap + LiveMarkdownWindow.liveTextTrimSlack
        for t in texts.reversed() {
            kept.append(t)
            keptBytes += t.utf8.count + 2
            if keptBytes > budget { break }
        }
        let (joined, trimmed) = LiveMarkdownWindow.boundedTail(kept.reversed().joined(separator: "\n\n"))
        let activityName = live.last(where: {
            $0.type == "tool_call" && $0.parentToolUseId == nil && $0.status == "calling"
        })?.name
        let lastMain = live.last { $0.parentToolUseId == nil && ($0.type == "text" || $0.type == "tool_call") }
        let isCut = trimmed || kept.count < texts.count
        let took = live.indices.compactMap { at -> VoiceTurns.Took? in
            guard live[at].type == "user_line" else { return nil }
            let before = live[..<at].filter { $0.type == "text" && $0.parentToolUseId == nil }.compactMap(\.content)
            // Words before it that are cut here can not be told from the ones after it.
            return .init(line: .init(messageIds: live[at].rowIds ?? [], taskReport: live[at].taskReport),
                         shown: before.isEmpty ? "" : isCut ? nil : before.joined(separator: "\n\n"))
        }
        return SnapshotSeed(
            liveText: joined,
            liveTextTruncated: isCut,
            activityName: activityName,
            compacting: snap.isStreaming && live.contains { $0.type == "system" && $0.variant == "compact" && $0.progress == true },
            isStreaming: snap.isStreaming,
            processStatus: snap.processStatus,
            hasBlocks: !snap.blocks.isEmpty,
            openPart: live.lastIndex { $0.type == "tool_call" && $0.parentToolUseId == nil }.map { call in
                live[(call + 1)...].filter { $0.type == "text" && $0.parentToolUseId == nil }.compactMap(\.content)
                    .joined(separator: "\n\n")
            },
            linesTaken: took,
            cardSeed: .of(texts, endsOnTool: lastMain?.type == "tool_call", from: snap.completedLen)
        )
    }

    /// Apply a digested snapshot to the live region (MainActor).
    private func applySeed(_ seed: SnapshotSeed) {
        MainWork.track("sc.applySeed", count: seed.liveText.utf8.count) {
            applySeedTracked(seed)
        }
    }

    /// A read during the turn: hand its newly saved rows from the runs and the
    /// live region over to the history (`SessionSentRuns.takeSaved`).
    private func takeSavedTurnRows(_ history: [ChatMessage]) {
        guard var mark = turnMark, let rows = turnRows(history) else { return }
        let text = rows.filter(Self.isReplyText).map(\.text)
        guard text.count > mark.accounted else { return }
        var runs = sentRuns
        let rest = runs.takeSaved(Array(text[mark.accounted...]), tools: rows.filter { $0.kind == .tool },
                                  live: liveText, clip: Self.clipProvisional)
        if runs != sentRuns { sentRuns = runs }
        if rest != liveText {
            liveText = rest
            // The live region starts over, as after a send.
            if rest.isEmpty { trimLiveLead = true }
        }
        mark.accounted = text.count
        turnMark = mark
    }

    /// The live text a snapshot leaves. Its text is the running turn's from the
    /// start, so it holds what the history, the runs and the live region already
    /// show of the turn: a seed that continues them (the usual case: the app came
    /// back from the background) gives only its new text to the live region. One
    /// that does not makes the runs give way, their bubbles below it.
    private func seededLiveText(_ seed: SnapshotSeed) -> String {
        guard !seed.liveTextTruncated else {
            if sentRuns.reseedMoves { sentRuns.reseeded() }
            return seed.liveText
        }
        let known = streaming ? turnRows(historyMessages) : nil
        let rows = (known ?? historyMessages).filter(Self.isReplyText).suffix(known == nil ? 40 : Int.max)
        let texts = rows.map(\.text)
        var hit = sentRuns.seedRest(seed.liveText, saved: texts, anyStart: known == nil)
        if hit == nil, sentRuns.reseedMoves {
            sentRuns.reseeded()
            hit = sentRuns.seedRest(seed.liveText, saved: texts, anyStart: known == nil)
        }
        if streaming {
            if known == nil {
                // Where the turn began: just before the first saved row it holds.
                let first = hit.flatMap { $0.start < rows.count ? rows[rows.startIndex + $0.start].id : nil }
                let floor = first.flatMap { id in historyMessages.firstIndex { $0.id == id } }
                    .map { $0 > 0 ? historyMessages[$0 - 1].id : nil }
                    ?? historyMessages.last(where: { !Self.isProvisional($0) })?.id
                turnMark = TurnMark(floorID: floor, accounted: hit.map { rows.count - $0.start } ?? 0)
            } else if hit != nil {
                turnMark?.accounted = texts.count
            }
        }
        return hit?.rest ?? seed.liveText
    }

    private func applySeedTracked(_ seed: SnapshotSeed) {
        // A snapshot only rides the PRIMARY box's stream attach (the cloud
        // path emits bridge-online/offline instead) — receiving one is proof
        // this store talks to the session's host right now. A sticky offline
        // flag from an earlier bridge-offline must not survive it: nothing on
        // the primary stream ever cleared the flag, so the page stayed
        // "unreachable, read-only" on a healthy session (2026-08-16 field
        // report, plain claude session).
        noteBridgeUp()
        missedFrames = false
        if compacting != seed.compacting { compacting = seed.compacting }
        compactingSeenUntil = compacting ? clock.now() + 2 : 0
        // Snapshot content is PROOF a turn ran — retire the pre-spawn wait
        // BEFORE applyStatus so a terminal status in the same snapshot (app
        // backgrounded through the whole spawn→run→idle-reap arc) doesn't
        // synthesize the died-before-start banner over a finished session,
        // and so the seed below actually applies instead of the early-return.
        if awaitingFirstTurn && seed.hasBlocks {
            awaitingFirstTurn = false
        }
        // The turn this page was drawing ended while no stream was listening: its
        // turn-end frame went to the stream this attach replaced (a control's success
        // reopens the page right as the server ends the turn it cut), and a primary
        // attach replays no ended turn. End it here as that frame would have, so its
        // streamed reply stays one provisional row until a read holds it (`carried`),
        // instead of this seed wiping the live region with nothing in its place (CI
        // 2026-12-11, Retry). Only a seed that brings no live text of its own: one that
        // does carries the reply itself, and a provisional row beside it would draw it twice.
        if streaming, !awaitingFirstTurn, seed.liveText.isEmpty,
           !(seed.isStreaming && SessionStatus(seed.processStatus).isAlive) {
            AppLog.info("session-chat", "turn ended unheard, ended from the attach", [
                "sessionId": sessionId, "liveBytes": String(liveText.utf8.count),
            ])
            voiceTurns.lost()
            finalizeTurn()
        }
        if !seed.processStatus.isEmpty { streamStatusCount += 1 }
        applyStatus(seed.processStatus)
        // Pre-spawn gap of a just-created session: the buffer truthfully says
        // "not streaming" because the CLI isn't up yet — but the first turn IS
        // coming (the launch message rode SESSION_START). Keep the Starting-
        // session row instead of letting the snapshot blank the page.
        if awaitingFirstTurn && !seed.isStreaming {
            setStreaming(true)
            if activity == nil { setActivity(Self.startingActivity) }
            return
        }
        // Gate on liveness, not the buffer flag alone: a CLI that dies MID-turn
        // never emits turn-end, so the server buffer's isStreaming stays true
        // forever. Trusting it painted an eternal "Thinking…" row on a session
        // whose nav bar already said "Ended" (applyStatus above cleared
        // streaming; the unguarded assignment put it right back).
        seeding = true
        setStreaming(seed.isStreaming && SessionStatus(seed.processStatus).isAlive)
        seeding = false
        if streaming { voiceTurns.started(over: seed.linesTaken) } else { voiceTurns.lost() }
        cardStream.feedSeed(seed.cardSeed, streaming: seed.isStreaming && SessionStatus(seed.processStatus).isAlive)
        pendingDelta = "" // snapshot resets the live region wholesale
        // Reasoning is part of that live region, and the snapshot carries none
        // (the buffer keeps text and tool_call blocks only) — so a stale
        // accumulation must go rather than be stitched under a fresh seed. A
        // mid-turn re-attach refills it from the CLI's next thinking delta.
        clearLiveThinking()
        liveText = seededLiveText(seed)
        liveTextTruncated = seed.liveTextTruncated
        endReplayTwin(release: false)
        replayTwin = streaming && !seed.liveTextTruncated
            ? SessionReplayTwin(snapshotText: seed.liveText, until: clock.now() + SessionReplayTwin.window)
            : nil
        setActivity(seed.activityName)
        FreezeContext.shared.setLiveText(chars: liveText.utf8.count, truncated: liveTextTruncated, on: freezeSurface)
        FreezeContext.shared.note("snapshot-seeded", liveText.utf8.count)
        if streaming, !liveTextTruncated, let open = seed.openPart, liveText.hasSuffix(open) {
            closePart(String(liveText.dropLast(open.count)))
        }
    }

    /// Large-payload attach: JSON decode + block join run OFF the MainActor;
    /// only applySeed (cheap, bounded) hops back. Events arriving mid-decode
    /// are queued and replayed after application so a delta can never land
    /// before the snapshot that resets the live region (arrival order holds).
    private func decodeSnapshotAsync(_ json: String) {
        snapshotDecodeGen += 1
        let gen = snapshotDecodeGen
        snapshotDecodeTask = Task { [weak self] in
            // nonisolated async → runs on the global executor, off-main
            // (including the String→Data copy, itself O(payload)).
            let seed = await Self.decodeSeed(json)
            guard let self, self.snapshotDecodeGen == gen else { return }
            self.streamKind = .primary
            self.replayedThrough = .max
            self.snapshotDecodeTask = nil
            if self.isActive, !Task.isCancelled, let seed { self.applySeed(seed) }
            self.replayQueuedEvents()
        }
    }

    private nonisolated static func decodeSeed(_ json: String) async -> SnapshotSeed? {
        guard let snap = try? JSONDecoder().decode(SnapshotPayload.self, from: Data(json.utf8)) else { return nil }
        return computeSeed(snap)
    }

    /// Drain the mid-decode queue in order. handle() re-queues (and this loop
    /// stops) if a replayed event starts another async decode.
    private func replayQueuedEvents() {
        guard !queuedWhileDecoding.isEmpty else { return }
        MainWork.track("sc.replayQueued", count: queuedWhileDecoding.count) {
            while snapshotDecodeTask == nil, !queuedWhileDecoding.isEmpty {
                process(queuedWhileDecoding.removeFirst())
            }
            if snapshotDecodeTask == nil { queuedWhileDecoding = [] }
        }
    }

    private func applyStatus(_ status: String) {
        guard !status.isEmpty else { return }
        // Same-value gate: the daemon re-emits session_state on every bridge
        // reconcile, and processStatus feeds the nav-bar subtitle — redundant
        // writes invalidate that view for free.
        if processStatus != status { processStatus = status }
        cardStream.feedStatus(status)
        if !SessionStatus(status).isAlive {
            // Terminal status ends the pre-spawn wait too: a failed spawn must
            // not leave "Starting session" shimmering forever. And since 201 =
            // accepted-not-spawned, a bad path/host surfaces exactly here — as
            // a session that dies before its first turn. Say so: bare "Ended"
            // right after tapping Start reads as a mystery.
            //
            // historyMessages.isEmpty guard: a terminal status with transcript
            // rows on screen is a session that RAN (e.g. backgrounded through
            // the spawn gap, turn completed, CLI idle-reaped; the resumed
            // snapshot's "stopped" races ahead of the transcript reload) — the
            // banner would be a lie there. Wording stays cause-neutral: the
            // phone can't distinguish bad-path from SSH failure from eviction.
            if awaitingFirstTurn && errorMessage == nil && historyMessages.isEmpty {
                errorMessage = "The session ended before it could start. Open it on your desktop to see why."
            }
            awaitingFirstTurn = false
            if sentRuns.hasUnsettled { sentRuns.settle(); turnEndedAt = clock.now(); owedReadsLeft = Self.owedReads }
            setStreaming(false)
            setActivity(nil)
        }
    }

    /// The session record's status, from the page's detail read (`GET /sessions/:id`,
    /// which the Mac answers, liveness-corrected).
    ///
    /// The stream alone cannot be trusted to say it: on the cloud companion it attaches
    /// with no status at all and only reports changes, so the page kept whatever its
    /// opener handed it, and an opener's copy can be days old. The Recently opened
    /// drawer reopens a session from the snapshot it saved, and an Ask Walnut session is
    /// never in the session list that would refresh it: "Ended" on a live session that
    /// had been resumed since (2026-10-10).
    ///
    /// Skipped when it cannot be the newer word: a stream status landed while the read
    /// was out (`streamStatusCountAtRead`), or a just-launched session is still waiting
    /// for its first turn (its record can read stopped until the CLI is up, and a
    /// terminal status there would raise the died-before-start banner). A `degraded`
    /// reply (the companion answering while the Mac is away) knows liveness only, so it
    /// corrects the page only where liveness disagrees.
    func adoptRecordStatus(_ status: String?, degraded: Bool, streamStatusCountAtRead: Int) {
        guard let status, SessionStatus(status) != .unknown, status != processStatus else { return }
        guard streamStatusCountAtRead == streamStatusCount, !awaitingFirstTurn else { return }
        if degraded, SessionStatus(status).isAlive == statusKind.isAlive { return }
        AppLog.info("session-chat", "status corrected from the session record", [
            "sessionId": sessionId, "from": processStatus, "to": status,
            "degraded": String(degraded),
        ])
        applyStatus(status)
    }

    /// Buffer a streamed text delta and schedule a coalesced flush — SwiftUI
    /// sees `liveText` change at a bounded cadence regardless of delta rate.
    private func appendDelta(_ delta: String) {
        cardStream.feedDelta(delta)
        if liveTextBreaksBeforeNext {
            liveTextBreaksBeforeNext = false
            if let last = (pendingDelta.isEmpty ? liveText : pendingDelta).last, !last.isNewline,
               let first = delta.first, !first.isNewline {
                pendingDelta += "\n\n"
            }
        }
        pendingDelta += delta
        scheduleLiveFlush()
    }

    /// A streamed delta. Right after a snapshot the stream says the end of its turn once more
    /// (`SessionReplayTwin`): those words are kept back until they are known to be the snapshot's own,
    /// and dropped; anything else goes on the live region as it always did.
    private func appendReplayAware(_ delta: String) {
        guard var twin = replayTwin else { return appendDelta(delta) }
        if twin.untouched, clock.now() > twin.until {
            replayTwin = nil
            return appendDelta(delta)
        }
        let first = twin.untouched
        switch twin.take(delta) {
        case .held:
            replayTwin = twin
            if first { armReplayHold() }
        case .finished(let rest):
            endReplayTwin(release: false)
            if !rest.isEmpty { appendDelta(rest) }
        case .differs(let release):
            endReplayTwin(release: false)
            for words in release { appendDelta(words) }
        }
    }

    /// The replay twin still stands: what `appendReplayAware` checks, its window run out with no
    /// replayed words taken counting as over (it is ended lazily, at the next delta).
    private var replayTwinOpen: Bool {
        guard let twin = replayTwin else { return false }
        return !(twin.untouched && clock.now() > twin.until)
    }

    /// The replay is not going to end where the snapshot does: what was kept back is new text.
    private func endReplayTwin(release: Bool = true) {
        replayHoldTask?.cancel()
        replayHoldTask = nil
        guard var twin = replayTwin else { return }
        replayTwin = nil
        if release { for words in twin.release() { appendDelta(words) } }
    }

    /// What is kept back waits a little for the replay to run to its end; a stream that goes quiet in
    /// between gets its words shown.
    private func armReplayHold() {
        replayHoldTask?.cancel()
        let clock = self.clock
        replayHoldTask = Task { [weak self] in
            try? await clock.sleep(seconds: SessionReplayTwin.holdSpan)
            guard !Task.isCancelled, let self, self.isActive else { return }
            self.replayHoldTask = nil
            self.endReplayTwin()
        }
    }

    /// One coalescing timer for BOTH live buffers (reply text and reasoning):
    /// they arrive interleaved from the same stream, and two timers would just
    /// double the invalidation rate of the same views.
    private func scheduleLiveFlush() {
        guard deltaFlushTask == nil else { return }
        deltaFlushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(120))
            guard let self else { return }
            self.deltaFlushTask = nil
            self.flushPendingDelta()
            self.flushLiveThinking()
        }
    }

    /// Publish the shared handler's bounded reasoning accumulation.
    /// Equality-gated for the same reason `setActivity` is: an unconditional
    /// write at CLI thinking-delta rate is a full-page invalidation storm.
    /// Internal (not private) for WalnutTests, which flush deterministically
    /// rather than waiting on the 120ms coalesce timer.
    func flushLiveThinking() {
        guard live.flush() else { return }
        if liveThinking != live.thinkingText { liveThinking = live.thinkingText }
    }

    /// Drop the live reasoning region. Called at a turn boundary, on teardown,
    /// and — the load-bearing one — from `reconcile` once canonical transcript
    /// rows have landed, so the reasoning and the fetched `kind:"thinking"` rows
    /// are never both on screen.
    private func clearLiveThinking() {
        live.reset()
        if !liveThinking.isEmpty { liveThinking = "" }
        // `live.reset()` already dropped the turn's calls; the observed mirror has
        // to go with it or a finished turn's tool rows outlive their turn.
        setLiveTools([])
    }

    /// Internal (not private) for WalnutTests — lets the watchdog repro tests
    /// flush deterministically instead of waiting on the 120ms coalesce timer.
    ///
    /// Trims BEFORE appending: a giant retained liveText (e.g. seeded by an
    /// old code path, or grown past the cap) is cut to the bounded tail first,
    /// so the append never copy-on-writes a multi-MB string. boundedTail's
    /// fast path is O(1), so per-flush overhead is nil until a trim is due.
    func flushPendingDelta() {
        guard !pendingDelta.isEmpty else { return }
        MainWork.track("sc.deltaFlush", count: pendingDelta.utf8.count) {
            flushPendingDeltaTracked()
        }
    }

    private func flushPendingDeltaTracked() {
        let (bounded, trimmed) = liveTextBound.bound(liveText)
        if trimmed {
            liveText = bounded
            liveTextTruncated = true
        }
        if trimLiveLead, liveText.isEmpty {
            // The first text after a send starts a new block on screen: the space
            // the model put between two sentences would indent it.
            let lead = pendingDelta.drop { $0.isWhitespace || $0.isNewline }
            if !lead.isEmpty { trimLiveLead = false }
            pendingDelta = String(lead)
        }
        liveText += pendingDelta
        pendingDelta = ""
        // Freeze-report context (counts only, O(1) utf8 length): the live turn's
        // size is the single most useful number for a layout/text-measurement
        // freeze. Runs at the coalesced ~8Hz flush rate, not per delta.
        FreezeContext.shared.setLiveText(chars: liveText.utf8.count, truncated: liveTextTruncated, on: freezeSurface)
        reassertPinnedFollow()
    }

    /// Hysteresis state for the liveText retention cap (see TailBound).
    @ObservationIgnored private var liveTextBound = LiveMarkdownWindow.TailBound()

    @ObservationIgnored private var lastPinReassertAt: Date?
    /// Above the view's 250ms programmatic-geometry freeze — see the long note on
    /// ChatStore.pinReassertInterval.
    private static let pinReassertInterval: TimeInterval = 0.7

    /// Keep a PINNED reader following streamed growth. Mirrors ChatStore — see
    /// the long explanation there. Driven from the delta flush (store side), NEVER
    /// from ScrollBottomTracking's geometry callback, which must stay free of
    /// observable writes (P0-2).
    private func reassertPinnedFollow() {
        guard isActive, streaming, bottomPinned else { return }
        let now = Date()
        if let last = lastPinReassertAt, now.timeIntervalSince(last) < Self.pinReassertInterval {
            return
        }
        lastPinReassertAt = now
        scrollToBottomSignal += 1
    }

    /// Turn ended — fold the finished turn into history and clear the live turn.
    /// Append the streamed text as a PROVISIONAL bubble first, then refetch. The
    /// old code cleared `liveText` and awaited the transcript reload, so the
    /// assistant's reply blinked out for the round-trip (visible flash + a
    /// "message appears all at once" feel). Keeping the text on screen makes the
    /// live bubble settle in place; the refetch quietly swaps in canonical rows.
    private func finalizeTurn() {
        MainWork.track("sc.finalizeTurn", count: liveText.utf8.count) {
            finalizeTurnTracked()
        }
    }

    private func finalizeTurnTracked() {
        awaitingFirstTurn = false // covers a turn-end with no observed turn-start
        endReplayTwin() // words kept back in case they were a replay are the turn's own now
        flushPendingDelta() // `finished` below must include the delta tail
        flushLiveThinking() // …and the reasoning row must show its last delta
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        let wasPinned = bottomPinned
        // Its purpose goes with the flag: read first.
        var ending = voiceTurns
        let words = liveText
        var madeUp: String?
        streaming = false
        clearStopRequest()
        activity = nil
        // Clip to the rich read's row limit (clipProvisional: 16K prose, 48K
        // markup): the refetch below replaces this row with the canonical
        // version anyway, and parsing a multi-MB reply as ONE static markdown row
        // here was the second unbounded main-thread parse on the page (the
        // windowed live row being the first).
        // Truncated liveText lost the reply's HEAD — clipProvisional takes a
        // PREFIX, which would no longer match the canonical transcript row
        // (the server keeps the reply's FIRST 16K/48K), so the stable-id swap would flash a
        // mismatched bubble. Skip the provisional row and let the refetch
        // below paint the canonical one (a brief gap on multi-100KB replies
        // is acceptable; a wrong-text flash is not).
        let (finished, finishedAbout) = Self.provisionalReply(liveText, truncated: liveTextTruncated,
                                                                    listHidden: ServerClientSettings.shared.listHidden)
        // Whose words are whose, while the card lines are still at hand: the saved row says it itself.
        let finishedCards = ChatCardPieces.places(written: liveText, text: finished)
        liveText = ""
        liveTextTruncated = false
        FreezeContext.shared.setLiveText(chars: 0, truncated: false, on: freezeSurface)
        FreezeContext.shared.note("turn-end")
        if !sentRuns.isEmpty {
            // A message sent during this turn split it: its last stretch is a run
            // of its own, below that message, until the refetch below replaces it.
            tailSeq += 1
            let shown = turnRowsEnd(with: finished)
            var tailRow = ChatMessage(
                id: "provisional-tail-\(tailSeq)", role: "assistant", text: finished,
                createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil)
            tailRow.about = finishedAbout
            tailRow.cards = finishedCards
            let tail = finished.isEmpty || shown ? [] : [tailRow]
            madeUp = tail.first?.id
            sentRuns.endTurn(rows: (tail, [:]), tailID: "sent-run-tail-\(tailSeq)")
        } else if !finished.isEmpty {
            if !turnRowsEnd(with: finished) {
                // A minted id, never one made from the words: the next turn may say
                // the same words, and its row must not pass for this one (voice mode
                // keeps the ids it read).
                tailSeq += 1
                var provisional = ChatMessage(
                    id: "provisional-reply-\(tailSeq)", role: "assistant",
                    text: finished, createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
                )
                provisional.about = finishedAbout
                provisional.cards = finishedCards
                madeUp = provisional.id
                historyMessages.append(provisional)
            }
        }
        // The live row disappearing + provisional row appearing shifts layout;
        // keep the reader glued to the end of the reply they were watching.
        if isActive && wasPinned { scrollToBottomSignal += 1 }
        turnEnds += 1
        ending.turnEnded(live: words, row: madeUp)
        voiceTurns = ending
        owedReadsLeft = Self.owedReads
        turnEndedAt = clock.now()
        if !turnRowsPending { turnRowsPending = true }
        requestTranscriptRefresh()
    }

    /// The history already ends with this turn's reply (a read landed before the
    /// turn-end frame): no provisional row then. Only this turn's rows count: the
    /// turn before may have said the very same words ("Done.", a demo's fixed
    /// reply), and taking its row for this one left the new answer with no row
    /// until the read. When the page does not know where the turn began, the
    /// history's last row decides.
    private func turnRowsEnd(with finished: String) -> Bool {
        let rows = turnRows(historyMessages) ?? historyMessages.filter { !Self.isProvisional($0) }
        let listHidden = ServerClientSettings.shared.listHidden
        return rows.last.map { $0.role == "assistant" && ($0.text == finished || SessionOwedRows.words($0.text, listHidden: listHidden).text == finished) } ?? false
    }

    /// Claude Code's own error reply arrived live (`cli-error`): it never streams as text, so
    /// the turn would show nothing of it until the transcript read. Its notice shows at once, as
    /// a provisional row the read replaces with the canonical one (the same shape, built by
    /// `ChatMessage.cliErrorNotice`, so nothing moves). Skipped when the turn's own text or a
    /// run of it is still live (the notice would land above words that came first) and when the
    /// rows of this turn already hold it; the read draws it then.
    private func showLiveCliError(_ message: String) {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        defer { requestTranscriptRefresh() }
        guard !text.isEmpty, liveText.isEmpty, pendingDelta.isEmpty, sentRuns.isEmpty else { return }
        let turn = historyMessages.reversed().prefix { !$0.isUser }
        guard !turn.contains(where: { $0.isCliError && $0.text == text }) else { return }
        let notice = ChatMessage.cliErrorNotice(
            text: text, createdAt: ISO8601DateFormatter().string(from: AppClock.now()),
            id: "provisional-cli-error-\(text.hashValue)")
        // Its id is made from its words: a place an earlier notice of the same words took is not its.
        owedPlaces[notice.id] = nil
        historyMessages.append(notice)
        if isActive && bottomPinned { scrollToBottomSignal += 1 }
    }

    // MARK: - Polling fallback

    /// 5s `fresh=1` transcript polling. Two callers: SSE 404 (older server —
    /// drop the stream for good) and bridge-offline (keep the stream: it's the
    /// carrier for bridge-online). Idempotent: a second call is a no-op.
    /// `afterPause`: the first read comes one lap from now (a read has just landed).
    private func startPolling(keepStream: Bool = false, afterPause: Bool = false) {
        guard isActive, pollTask == nil else { return }
        if !keepStream {
            sse?.stop()
            sse = nil
        }
        let clock = self.clock
        pollTask = Task { [weak self] in
            if afterPause { try? await clock.sleep(seconds: Self.pollSeconds) }
            while !Task.isCancelled {
                guard let self, self.isActive else { return }
                // NOT rich: this loop runs every 5s while degraded, and the
                // fields it would add cost ~48 KB/min there. The chevron a
                // reader taps was already put on the row by the open / turn-end
                // read; a poll only has to keep the text current. A tick that
                // finds a read running or about to run skips (single flight).
                // Except while an ended turn is owed: the read that carries it is the
                // only one its rows come with, so it asks for their fields (bounded by
                // `owedReads`).
                if !self.refreshInFlight && self.refreshDebounce == nil {
                    await self.runFreshLoad(rich: self.endedTurnOwed && self.owedReadsLeft > 0)
                }
                try? await clock.sleep(seconds: Self.pollSeconds)
            }
        }
    }

    private func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    // MARK: - Transcript refresh (single flight)

    /// Every STREAM-driven transcript read comes through here: turn-end,
    /// bridge-online. At most one read runs; a trigger while it runs marks it
    /// dirty and exactly one follow-up runs after it. The first read of a burst
    /// waits `refreshDebounceSeconds`, so a replay or a run of turn-ends costs
    /// one read. Internal for WalnutTests.
    func requestTranscriptRefresh() {
        guard isActive else { return }
        if refreshInFlight {
            refreshDirty = true
            return
        }
        guard refreshDebounce == nil else { return }
        let clock = self.clock
        refreshDebounce = Task { [weak self] in
            try? await clock.sleep(seconds: Self.refreshDebounceSeconds)
            guard !Task.isCancelled, let self else { return }
            self.refreshDebounce = nil
            await self.runFreshLoad(rich: true)
        }
    }

    /// The one place a `fresh=1` read starts. A read that STARTS now reflects
    /// every trigger that arrived before it, so a rich read also satisfies a
    /// pending debounced one (open() racing the attach frame costs one read, not
    /// two). A non-rich poll does not: the turn-end read must carry the fields.
    @discardableResult
    private func runFreshLoad(rich: Bool, visible: Int? = nil) async -> Bool {
        guard isActive, !Task.isCancelled else { return false }
        if let visible {
            refreshVisible = max(refreshVisible ?? 0, visible)
        }
        if refreshInFlight {
            refreshDirty = true
            return false
        }
        // A queued initial window is a rich read even if a slim poll gets here first.
        let readRich = rich || refreshVisible != nil
        let readVisible = refreshVisible
        refreshVisible = nil
        if readRich {
            refreshDebounce?.cancel()
            refreshDebounce = nil
        }
        refreshInFlight = true
        let gen = refreshGen
        let endsBefore = turnEnds
        let loaded = await loadTranscript(fresh: true, rich: readRich, visible: readVisible)
        guard gen == refreshGen else { return false }
        refreshInFlight = false
        // A read that started after the latest turn end holds that turn's rows. A
        // failed one ends the wait too: hands-free must not wait for ever on a read
        // that does not work (the poll it starts brings the rows later).
        if endsBefore == turnEnds, isActive, turnRowsPending { turnRowsPending = false }
        if refreshDirty {
            refreshDirty = false
            requestTranscriptRefresh()
        }
        return loaded && !Task.isCancelled && isActive
    }

    /// True while a fresh read runs or waits on its debounce. Internal for
    /// WalnutTests.
    var transcriptRefreshPending: Bool { refreshInFlight || refreshDebounce != nil }

    // MARK: - Bridge grace

    /// The host's bridge is down (bridge-offline frame, 503 bridge_offline). The
    /// notice waits for CONTINUOUS absence: the chip after 3 s, the banner after
    /// 10 s, polling from the chip on. A second report while already down keeps
    /// the original start, so an outage is measured from its first evidence.
    private func noteBridgeDown() {
        guard !bridgeDown else { return }
        bridgeDown = true
        bridgeDownSince = clock.now()
        AppLog.info("session-chat", "bridge down, grace started", ["sessionId": sessionId])
        scheduleBridgeGrace()
    }

    /// The host is reachable again (bridge-online, a snapshot, a relayed 202).
    /// Returns whether it had been down.
    @discardableResult
    private func noteBridgeUp() -> Bool {
        bridgeGraceTask?.cancel()
        bridgeGraceTask = nil
        let wasDown = bridgeDown
        bridgeDown = false
        if wasDown, let since = bridgeDownSince {
            AppLog.info("session-chat", "bridge back", [
                "sessionId": sessionId, "downMs": String(Int((clock.now() - since) * 1_000)),
            ])
        }
        bridgeDownSince = nil
        setConnectionNotice(.none)
        // An owed turn's reads go on: they end themselves (`loadTranscript`).
        if wasDown && sse != nil && !endedTurnOwed { stopPolling() }
        return wasDown
    }

    /// (Re)arm the notice timer from the outage's ORIGINAL start (resume() calls
    /// this after a suspend cancelled it).
    private func scheduleBridgeGrace() {
        bridgeGraceTask?.cancel()
        bridgeGraceTask = nil
        guard isActive, bridgeDown, let since = bridgeDownSince else { return }
        let clock = self.clock
        bridgeGraceTask = Task { [weak self] in
            let chipAt = since + SessionConnectionNotice.reconnectingAfter
            if clock.now() < chipAt { try? await clock.sleep(seconds: chipAt - clock.now()) }
            guard !Task.isCancelled, let self, self.isActive, self.bridgeDown else { return }
            if self.connectionNotice == .none { self.setConnectionNotice(.reconnecting) }
            self.startPolling(keepStream: true)
            let bannerAt = since + SessionConnectionNotice.unreachableAfter
            if clock.now() < bannerAt { try? await clock.sleep(seconds: bannerAt - clock.now()) }
            guard !Task.isCancelled, self.isActive, self.bridgeDown else { return }
            self.setConnectionNotice(.unreachable)
        }
    }

    private func setConnectionNotice(_ notice: SessionConnectionNotice) {
        if connectionNotice != notice { connectionNotice = notice }
    }

    private func trackTask(_ operation: @escaping @MainActor () async -> Void) {
        guard isActive else { return }
        let id = UUID()
        trackedTasks[id] = Task { [weak self] in
            await operation()
            self?.trackedTasks[id] = nil
        }
    }

    private func cancelTrackedTasks() {
        for task in trackedTasks.values { task.cancel() }
        trackedTasks.removeAll()
    }
}

extension SessionConversationStore: LifecycleSuspendable {
    var staysAwake: Bool { staysAwakeFor?() ?? false }
    func suspendForBackground() { suspend() }
    func resumeForForeground() { resume() }
}

extension SessionConversationStore {
    /// The composer's send. True whenever this store holds the words: delivered, or
    /// kept as this send's own bubble (failed, or waiting for its automatic retry).
    /// The composer gives the words back only on false, so a message is never in
    /// two places. `send` answers false for a first attempt the host's bridge
    /// refused, while its bubble rides the retry ladder; the composer then put the
    /// same words back with "That message was not sent", the retry delivered the
    /// bubble, and a second tap would have sent the message again under a new id
    /// (send-once r2, seen on the simulator in SendOnceUITests).
    func sendFromComposer(
        _ text: String, images: [SelectedImage] = [], files: [ComposerFile] = [], interrupt: Bool = false
    ) async -> Bool {
        let before = Set(pendingUser.map(\.id))
        if await send(text, images: images, files: files, interrupt: interrupt) { return true }
        return pendingUser.contains { !before.contains($0.id) && $0.text == text }
    }

    /// A saved message's send (Save for later): the words go as typed, carrying the saved message's
    /// claim. True only when the server accepted it; on false nothing is left on the page (no failed
    /// bubble, no retry, no kept copy), so the saved message is still the only copy.
    func sendSaved(_ text: String, claim: SavedClaim) async -> Bool {
        await send(text, savedClaim: claim)
    }

    /// The send of a sender that keeps its own copy of the words until they are
    /// delivered (the diff review): the server has them, a bubble holds them for
    /// its retry (its message id, to ask about later), or nothing holds them. The
    /// sender still keeps its copy on `.held`: the bubble's kept record
    /// (`PendingFileSends`) comes back only when this session's page opens again.
    func sendKeepingCopy(_ text: String) async -> ReviewSendResult {
        let before = Set(pendingUser.map(\.id))
        if await send(text) { return .delivered }
        if let bubble = pendingUser.first(where: { !before.contains($0.id) && $0.text == text }),
           let id = bubble.clientMessageId {
            noteHeldSend(id, .waiting)
            return .held(messageID: id)
        }
        return .notSent
    }

    /// Where a held send stands now. Its end is kept on disk (`noteHeldSend`), so
    /// another page or a relaunch reads it too: delivered, or its bubble deleted.
    /// Else its bubble still waits, or the server has it (accepted here, or its row
    /// is in the transcript); with neither, the bubble went with an app that ended
    /// or the row is outside the transcript on hand: this phone cannot tell.
    func heldSendState(_ messageID: String) -> HeldSendState {
        switch heldSendRecords().first(where: { $0.id == messageID })?.state {
        case .delivered?: return .delivered
        case .notSent?: return .notSent
        default: break
        }
        if pendingUser.contains(where: { $0.clientMessageId == messageID }) { return .waiting }
        if acceptedMessageIDs.contains(messageID) { return .delivered }
        if historyMessages.contains(where: { $0.walnutMessageId == messageID }) { return .delivered }
        return .unknown
    }

    /// One held send's last known state, kept on disk per session.
    struct HeldSendRecord: Codable, Equatable {
        let id: String
        var state: HeldSendState
    }

    private var heldSendsKey: String { "review-held-sends.\(sessionId)" }

    private func heldSendRecords() -> [HeldSendRecord] {
        if let cached = heldSendCache { return cached }
        let loaded = DurableStore.load([HeldSendRecord].self, key: heldSendsKey) ?? []
        heldSendCache = loaded
        return loaded
    }

    /// Records a held send (`.waiting`), and later its end; ids never held are
    /// not recorded. The newest 100 are kept.
    private func noteHeldSend(_ messageID: String, _ state: HeldSendState) {
        var records = heldSendRecords()
        if let i = records.firstIndex(where: { $0.id == messageID }) {
            guard records[i].state != state else { return }
            records[i].state = state
        } else {
            guard state == .waiting else { return }
            records.append(HeldSendRecord(id: messageID, state: state))
            if records.count > 100 { records.removeFirst(records.count - 100) }
        }
        heldSendCache = records
        DurableStore.save(records, key: heldSendsKey)
    }

    // MARK: - Queued messages

    /// A queued message was withdrawn on the queue page: its bubble goes with it, or it
    /// would sit on the page for good (no transcript row will ever absorb it).
    func queuedMessageWithdrawn(_ messageId: String) {
        guard let bubble = pendingUser.first(where: { $0.clientMessageId == messageId }) else { return }
        discardFailed(bubble)
    }

    /// A queued message was edited: its bubble shows the new words, and the transcript row
    /// the server writes will carry them, which is what absorbs the bubble.
    func queuedMessageEdited(_ messageId: String, text: String) {
        guard let idx = pendingUser.firstIndex(where: { $0.clientMessageId == messageId }),
              pendingUser[idx].text != text else { return }
        pendingUser[idx].text = text
    }

    // MARK: - Stop and Interrupt & send

    /// The composer's Stop: ends the running turn and nothing else. The process, the
    /// session and what is queued stay (a terminate kills the process; this does not).
    /// The page learns the turn ended from the stream like any turn end, so this only
    /// marks the request (Stop shows "stopping") and reports a failure.
    func stopTurn() async {
        guard streaming, stopRequestedAt == nil else { return }
        stopRequestedAt = Date()
        stopResetTask?.cancel()
        stopResetTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.stopWait))
            guard !Task.isCancelled else { return }
            self?.stopRequestedAt = nil
        }
        do {
            let result = try await api.interruptSession(id: sessionId)
            AppLog.info("session", "turn stopped", [
                "sessionId": sessionId, "wasRunning": String(result.wasRunning),
            ])
            // The server says nothing ran: this page was out of date (a turn end it
            // never heard). Read the transcript so the page settles.
            if !result.wasRunning { _ = await open() }
        } catch {
            clearStopRequest()
            guard !Self.isCancellation(error) else { return }
            errorMessage = Self.stopFailureText(error)
        }
    }

    /// A stop failed: the sentence says what to do, never a status code.
    static func stopFailureText(_ error: Error) -> String {
        guard let apiError = error as? APIError else { return error.localizedDescription }
        if apiError.isLeaderUnreachableForNow { return "Can't reach your Mac to stop it. Try again in a moment." }
        switch apiError.code {
        case "not_found": return "This session no longer exists on the server."
        case "session_control_needs_upgrade":
            return "Your Mac needs a Walnut update before this phone can stop a turn."
        default: return apiError.localizedDescription
        }
    }

    /// Forget a Stop request: the turn ended (or the request failed).
    func clearStopRequest() {
        stopResetTask?.cancel()
        stopResetTask = nil
        if stopRequestedAt != nil { stopRequestedAt = nil }
    }
}
