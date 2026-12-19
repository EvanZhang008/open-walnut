import CoreGraphics
import Foundation
import Observation

/// The ONE network read whose APPLY-TIME ordering this store has to get right:
/// a conversation's page of messages. Injectable so WalnutTests can hold
/// conversation A's fetch open, switch to conversation B, and only then release
/// it — the ordering that painted A's messages under B's title cannot be staged
/// through a live URLSession.
///
/// Same shape as `WalnutTaskTransport`: `WalnutAPI` already has the method, so
/// conformance is an empty extension.
protocol ChatMessagesTransport {
    func messages(
        conversationID: String, agentID: String, limit: Int, before: String?
    ) async throws -> [ChatMessage]
}

extension WalnutAPI: ChatMessagesTransport {}

/// The two WRITES the send flow makes, behind a seam for the same reason reads
/// have one: the send queue's whole promise is "nothing reaches the server until
/// the running turn ends", and a claim about what did NOT go out cannot be made
/// against a live URLSession. A scripted transport is also the only way to stage
/// the 409 race the drain has to survive (a turn starting between the settle and
/// the POST).
protocol ChatSendTransport {
    func createConversation(agentID: String, title: String?) async throws -> String
    /// `messageId` is the message's own id, the same on every attempt of it: a server
    /// that already took the message answers the repeat with its first 202
    /// (`ChatSendReceipt.duplicate`) and starts no second turn. An older server
    /// ignores the field.
    func sendMessage(
        conversationID: String, agentID: String, text: String, images: [ImagePayload],
        messageId: String?
    ) async throws -> ChatSendReceipt
    /// Behind the seam for the queue's sake: a STOP is one of the moments that has to
    /// drain (see `stopTurn`), and a stop that cannot succeed cannot be shown to.
    func stopConversation(id: String, agentID: String) async throws -> ConversationStopped
    /// The same POST with `join: true`: a message for the conversation's running turn
    /// (ChatLaneJoin.swift). Throws `turn_active` when that turn cannot take it now.
    func joinMessage(
        conversationID: String, agentID: String, text: String, messageId: String
    ) async throws -> ChatJoinReceipt
    /// Whether a send during a turn is offered to that turn (`joinMessage`) at all.
    /// The real API always offers it (an older server answers 409, and the words wait
    /// here as before); a transport that cannot keeps the old line.
    var sendsIntoRunningTurn: Bool { get }
}

extension WalnutAPI: ChatSendTransport {
    var sendsIntoRunningTurn: Bool { true }
}

/// A chat POST's 202. `duplicate`: the server had already taken this message (same
/// `messageId`) and started no turn for this request.
struct ChatSendReceipt: Equatable, Sendable {
    let turnId: String
    var duplicate = false
}

/// A `join` POST's 202. `joined`: the message went into the running turn `turnId`,
/// on the lane session `sessionId`. Without it the turn had just ended and the
/// message started a turn of its own (or the server had it already: `duplicate`).
struct ChatJoinReceipt: Equatable, Sendable {
    let turnId: String
    var joined = false
    var sessionId: String?
    var duplicate = false
}

/// Chat state — conversation list, active conversation's messages, one live
/// SSE stream, and the send flow (POST → 202 → deltas over SSE).
///
/// Caching: the conversation list and each conversation's message tail are
/// written to DiskCache so relaunches render instantly (stale-while-revalidate).
@Observable
@MainActor
final class ChatStore {
    private let api = WalnutAPI()
    /// Message reads go through the seam, not `api`: in production they are the
    /// same object, and a hosted test can script the ordering (see
    /// `ChatMessagesTransport`).
    @ObservationIgnored private let transport: ChatMessagesTransport
    /// Writes go through their own seam — see `ChatSendTransport`.
    @ObservationIgnored private let sendTransport: ChatSendTransport
    /// Where attached files go before their message (`sendWithFiles`).
    @ObservationIgnored private let uploads: SessionUploadTransport
    private var sse: SSEClient?
    @ObservationIgnored private var trackedTasks: [UUID: Task<Void, Never>] = [:]
    /// In-flight send()s. Kept separate from `trackedTasks` only because they
    /// return a value; they are cancelled by the same teardown path.
    @ObservationIgnored private var trackedSends: [UUID: Task<SendAttempt, Never>] = [:]
    private var isActive = true
    weak var connection: ConnectionStore?
    /// Bumps once per successful conversation-stream connection (first connect
    /// and every reconnect). Observed by exactly one reader, the composer's model
    /// pill, which re-asks the engine then: a reconnect is when a box that was
    /// unreachable can answer again. Edge-rate (per connection), never event-rate.
    private(set) var streamConnects = 0

    /// Last time ANY SSE event arrived — feeds the turn-stall reconciler.
    private var lastSSEEventAt = Date()
    /// Watches an in-flight turn: if SSE goes silent, reconcile via REST so a
    /// dead stream can never leave `streaming` stuck true (frozen composer).
    private var turnWatchdog: Task<Void, Never>?
    /// Text of the user message whose turn is being watched — the reconciler
    /// only trusts an assistant reply that comes AFTER this message in server
    /// history (guards against a queued turn misreading the PREVIOUS turn's
    /// trailing assistant message as completion).
    private var watchedUserText: String?
    /// Did the LAST applied messages fetch prove the watched turn is over? nil
    /// until one lands (and reset before each fetch, so a failed or dropped read
    /// never settles a turn on the previous read's evidence).
    ///
    /// It exists because the watchdog's question has to be asked of the FULL
    /// fetched list, while `messages` deliberately holds only the settled prefix
    /// mid-turn (see `settledRows`), and asking the truncated list would answer
    /// "not over" forever and the composer would stay frozen after a genuinely
    /// lost message-end, which is the freeze this watchdog exists to break.
    private var lastFetchSettledTurn: Bool?

    // MARK: Sends into the running turn (ChatLaneJoin.swift)

    @ObservationIgnored private let laneQueueMaker: (String) -> SessionQueueModel
    /// The line of the lane session a message went into, read while one is followed:
    /// its bubble's Queued and Delivered come from it.
    private(set) var laneQueue: SessionQueueModel?
    @ObservationIgnored private var laneFollow: Task<Void, Never>?
    /// Each bubble sent into a turn, by bubble id: the message id it went in under.
    private(set) var joinedBubbles: [String: String] = [:]
    /// The last send into a turn: the next one goes out after it, so two sends made
    /// in a row reach the server, and so the lane, in the order they were made.
    @ObservationIgnored private var joinChain: Task<Void, Never>?
    /// Sends into a turn still on their way, by conversation: anything sent there
    /// meanwhile that does not go into the turn too waits behind them.
    private(set) var joinsOut: [String: Int] = [:]
    /// How often a followed send's line is read: fast for `laneFollowLimit`, then slower,
    /// but never stopped while a bubble still reads Queued (2026-11-11: a follow that ran
    /// out on the wall clock, or was cut by the app going away, left a delivered message
    /// Queued with nothing left to read its line).
    nonisolated(unsafe) static var laneFollowPoll: Duration = .milliseconds(1500)
    nonisolated(unsafe) static var laneFollowLimit: TimeInterval = 10 * 60
    nonisolated(unsafe) static var laneFollowSlowPoll: Duration = .seconds(15)

    /// The wait before the next read of a followed line, `elapsed` into the follow.
    static func laneFollowDelay(elapsed: TimeInterval) -> Duration {
        elapsed < laneFollowLimit ? laneFollowPoll : laneFollowSlowPoll
    }

    var conversations: [ConversationSummary] = []
    /// The agent's asks exactly as the Mac's Ask drawer lists them
    /// (`GET /api/v1/asks`): the drawer's Recents. Every chat with a session is one
    /// of them (it names its `conversationId`), and so is every ask started on the
    /// Mac, so the two lists are the same list.
    var asks: [AskSummary] = []
    /// The server answered the asks list (now or in a cached copy). False on a
    /// server that predates it, where Recents stays the plain conversation list.
    var asksListed = false
    var activeID: String?
    var messages: [ChatMessage] = []
    var hasOlder = false

    /// Which conversation each LOCAL row in `messages` belongs to, keyed by row
    /// id. The `local-…` optimistic user bubble and the `turn-…` provisional
    /// reply are the only rows this store invents, and they are exactly the rows
    /// `carryLocalRows` keeps across a canonical refetch.
    ///
    /// The owner is what makes that decision answerable. "The fetch has not
    /// caught up with this row yet" (a replica lagging git-sync — keep it) and
    /// "this row belongs to the conversation you just left" (drop it) look
    /// IDENTICAL from the row alone, and guessing wrong the second way is how a
    /// previous conversation's text ends up rendered under the new
    /// conversation's title. Cleared whenever the conversation or the agent
    /// changes; pruned after every merge to the rows still on screen, so it
    /// cannot grow. Internal for WalnutTests.
    @ObservationIgnored private(set) var localRowConversation: [String: String] = [:]

    /// Failed bubbles whose POST may have reached the server: it went out and no
    /// answer came back (the app went to the background, the connection dropped
    /// mid-flight, a restart cut it). The conversation's own row then proves the
    /// server has the words, and the bubble gives way to it (`carryLocalRows`), or
    /// the message showed twice: the server's row and a red "Not sent" beside it
    /// (App Store gate r8, Q1chat-x). Pruned with `localRowConversation`.
    @ObservationIgnored private(set) var inconclusiveSends: Set<String> = []

    /// Local rows the server's own row of the same message (`messageId`) has taken
    /// the place of, while their send may still be in flight. The send then reads
    /// as arrived whatever its POST says next: a 202 that lands after the turn is
    /// over, or an error from a POST whose answer was lost (send-once gate r1,
    /// MEDIUM-2: the server row came first over the stream's refetch, then the POST
    /// failed, and "Not sent. Tap to retry." stood under the message's own row).
    /// Cleared with `inconclusiveSends`.
    @ObservationIgnored private(set) var sendsShownByServer: Set<String> = []
    /// Words sends whose POST is still out (`performSend`), so a chat opened again meanwhile
    /// draws their kept copy as going, never as failed (`restoreFileSends`).
    @ObservationIgnored private var wordSendsInFlight: Set<String> = []

    /// Console agents (Walnut = main, Mentor, Note Assistant, …).
    var agents: [AgentSummary] = []
    var activeAgentID = "general"

    var activeAgent: AgentSummary? {
        agents.first(where: { $0.id == activeAgentID })
    }

    /// Nav-bar title: the agent's name ("Walnut" for the Personal AI).
    var activeAgentName: String {
        activeAgent?.name ?? (activeAgentID == "general" ? "Walnut" : activeAgentID)
    }

    /// Sticky USER intent; geometry changes caused by content or keyboard do
    /// not alter it unless a user scroll phase crosses the hysteresis bounds.
    ///
    /// NOT observed on purpose: it is written from inside the scroll view's own
    /// layout pass (`ScrollBottomTracking`) and is only ever read imperatively —
    /// never from a view body. Observing it made every geometry sample invalidate
    /// the timeline that produced it, which spun the main thread forever (P0-2).
    @ObservationIgnored var bottomPinned = true {
        didSet { updateReadsEarlier() }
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
    /// Bumped after layout-shifting mutations that should restore pinned intent.
    private(set) var scrollToBottomSignal = 0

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

    /// A send of his own that did not go sits at the end, out of sight when he reads earlier: the
    /// jump says so. Only the bubbles drawn as "Not sent" count (`ChatMessage.showsNotSent`), never
    /// one waiting for its automatic retry. Only the last rows are read (a failed bubble stays where
    /// it was put, and what follows it is a turn's rows), so a redraw never scans the history.
    var hasFailedSend: Bool { messages.suffix(Self.failedSendLookback).contains { $0.showsNotSent } }
    private static let failedSendLookback = 40

    /// First-paint pin guard. The first canonical load asks ScrollPosition to
    /// establish its bottom edge after variable-height rows have laid out.
    private var initialPaintDone = false

    var loadingList = false
    /// Which list read owns `loadingList`. A read an agent switch has made stale
    /// must not lower it under the new agent, or a quick second tap showed "No
    /// conversations yet" while that agent's list was still on its way.
    @ObservationIgnored private var listReadGeneration = 0
    /// Which agent switch is current. A switch's task can outlive two more
    /// switches that land back on the SAME agent, so the agent id alone cannot
    /// tell it is stale (it then reopened that agent's newest chat).
    @ObservationIgnored private var agentSwitchGeneration = 0
    /// The lists each agent showed when the user left it, so switching back
    /// paints them at once: the disk cache read alone left the drawer blank for a
    /// frame or two on every switch (gate, 12 of 12).
    /// `open` is the chat that agent had open (nil: a new chat), so a return puts
    /// the user back where they were instead of in its newest old chat.
    @ObservationIgnored private var listsByAgent: [String: (chats: [ConversationSummary], asks: [AskSummary]?, open: String?)] = [:]
    var loadingMessages = false
    /// True from the instant a conversation is selected until its first page
    /// RESOLVES — landed, empty, or failed.
    ///
    /// WHY IT IS NOT `loadingMessages`: that flag is store-wide and only goes up
    /// once the fetch task actually runs, and it is also raised by the 5s poll and
    /// the turn-end refetch. This one answers exactly one question — "is this
    /// conversation's transcript still unknown?" — which is what the skeleton needs.
    /// Measured cold on a 200-row page: 3.23s of pure white, 1845ms of it the
    /// server's first JSONL parse, with no skeleton and no spinner. A blank screen
    /// for three seconds is read as a broken app, and nothing can paint sooner
    /// because there is genuinely nothing to paint yet.
    private(set) var firstPageInFlight = false
    var sending = false
    /// A turn is running on the active conversation.
    ///
    /// THE DRAIN IS TRIGGERED EXPLICITLY, AND THIS OBSERVER IS ONLY A NET.
    ///
    /// Six places in this file put the flag down and they are not one choke point:
    /// `message-end`, the SSE `error` arm, the stall WATCHDOG reconciling a lost
    /// `message-end`, an explicit stop, a conversation switch, and teardown. A queue
    /// drained from the `message-end` handler alone sits stuck forever on exactly
    /// the turn whose `message-end` never arrived, which is the turn a user is most
    /// likely to have queued behind — so every one of those sites, plus foreground
    /// resume and stream reconnect (neither of which touches this flag at all),
    /// calls `scheduleQueueDrain()` for itself.
    ///
    /// THE CONSTRAINT THIS COMMENT EXISTS FOR: nothing may depend on `didSet` firing
    /// for a SAME-VALUE write. It does fire for one today, and an earlier cut leaned
    /// on that (`select` writing false over false was the only thing that delivered a
    /// queue banked in a conversation the user came back to) — which put it in direct
    /// conflict with `setStreaming`'s equality gate below, so anyone obeying that
    /// comment, or adding `guard streaming != newValue` here, silently stopped
    /// delivering the user's messages. The explicit calls are the contract; this
    /// observer only catches a FUTURE site that forgets one.
    var streaming = false {
        didSet { if !streaming { scheduleQueueDrain() } }
    }
    /// Messages banked while a turn was running, oldest first. Delivered one at a
    /// time as turns settle; persisted so an app kill cannot eat them.
    ///
    /// Written only through `setQueue` (which keeps `queuedRowStates` and the disk
    /// copy in step); internal rather than private so WalnutTests can read it.
    private(set) var queuedSends: [QueuedSend] = []
    /// Where each banked bubble is in its life, for the timeline's badge. A stored
    /// mirror of `queuedSends` rather than a computed map: the timeline reads it on
    /// every update pass, and a queued row must not cost a rebuild per frame.
    private(set) var queuedRowStates: [String: QueuedSend.Status] = [:]
    /// Convenience for the paths that only ask "is this row banked at all".
    var queuedRowIDs: Set<String> { Set(queuedRowStates.keys) }
    /// Single-flight drain. Two settles landing together must not both start
    /// posting the same head of the queue.
    @ObservationIgnored private var queueDrainTask: Task<Void, Never>?

    // File sends (`sendWithFiles`), by bubble id. Kept apart from `messages`
    // because a send outlives its bubble: `select` empties the timeline while
    // the upload goes on.
    /// The outbox key each is kept under (`PendingFileSends.chatKey`), which names its chat.
    @ObservationIgnored private var fileSendKeys: [String: String] = [:]
    /// The ones that have not handed their words over and are going to by
    /// themselves (uploading, or waiting for their automatic retry): what is
    /// sent after one in its chat waits behind it.
    @ObservationIgnored private var fileSendsInFlight: [String: String] = [:]
    /// The ones whose `deliverFiles` runs now.
    @ObservationIgnored private var fileDeliveriesRunning: Set<String> = []
    /// The ones whose words are being handed over now (`handOverFileSend`): their
    /// bubble gave way to the message's own, so a return to their chat must not
    /// draw the kept copy again (`restoreFileSends`).
    @ObservationIgnored private var fileSendsHandingOver: Set<String> = []
    /// Send order, so each hands its words over after the ones before it.
    @ObservationIgnored private var fileSendSeq: [String: Int] = [:]
    @ObservationIgnored private var nextFileSendSeq = 0
    /// The banked sends made before each: these go before it, the rest after.
    @ObservationIgnored private var fileSendQueuedBefore: [String: Set<String>] = [:]
    /// Bytes the host holds of each file, by upload id, on screen or not.
    @ObservationIgnored private var fileSendHeld: [String: [String: Int64]] = [:]
    /// Automatic retries armed, and where each is on the ladder.
    @ObservationIgnored private var fileRetryTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var fileRetryLadder: [String: (attempt: Int, firstFailureAt: Date)] = [:]
    /// Accumulated live assistant text for the in-flight turn. Bounded like
    /// SessionConversationStore.liveText (LiveMarkdownWindow.boundedTail in
    /// flushPendingDelta) — retaining an unbounded reply makes every append +
    /// segments() O(reply), the 0x8BADF00D saturation mechanism.
    var streamText = ""
    /// True when streamText dropped its head to stay under the retention cap
    /// (drives the live row's "earlier output hidden" chip).
    private(set) var streamTextTruncated = false
    /// Reasoning the agent has emitted during the in-flight turn — published on
    /// the same coalesced cadence as `streamText`, from the shared
    /// `LiveAgentActivity` below. Empty = nothing to show.
    private(set) var liveThinking = ""
    /// Every tool call THIS TURN has made, UNFOLDED — the same pairs `activity`
    /// carries one at a time as a "name · detail" string. The timeline needs the
    /// parts to build real tool rows (see `TimelineInput.liveTools`); the folded
    /// string could only ever be a status line, which is why a tool used mid-turn
    /// left no trace once the turn ended.
    ///
    /// A finished call STAYS in this list until the canonical transcript replaces
    /// it (`clearLiveThinking`). Retiring it on its own `tool-result` is what made
    /// the chip vanish the instant the tool returned — see `LiveToolCall`.
    private(set) var liveTools: [LiveToolCall] = []
    /// The `thinking` / `tool` / `tool-result` arms, shared with
    /// SessionConversationStore. NOT observed: the accumulation is a hot buffer
    /// (the stream repeats `thinking` at whatever rate the agent emits), and only
    /// `flushLiveThinking` publishes it.
    @ObservationIgnored private var live = LiveAgentActivity()
    /// Delta coalescing (freeze fix): applying every SSE text-delta straight
    /// to `streamText` re-rendered the live markdown row PER DELTA — a full
    /// MarkdownParser.parse of the ever-growing reply on the main thread,
    /// dozens of times a second. Long replies saturated the main thread and
    /// froze the app. Deltas buffer here (non-observed via ObservationIgnored)
    /// and flush on a ~8Hz cadence instead.
    @ObservationIgnored private var pendingDelta = ""
    @ObservationIgnored private var deltaFlushTask: Task<Void, Never>?
    /// Images attached to messages sent in THIS app session, keyed by message
    /// text. Server history carries no image bytes, so when a canonical row
    /// replaces the optimistic bubble the thumbnails would otherwise vanish
    /// mid-conversation. Re-attached in `loadMessages`; bounded so a long
    /// session can't accumulate photo data.
    @ObservationIgnored private var sentImages: [(text: String, datas: [Data])] = []
    private static let maxRememberedSentImages = 12
    /// Replies the phone watched the cloud companion answer, for servers whose
    /// history rows do not say so (see CloudAnswerMarks). Persisted and bounded.
    @ObservationIgnored private var cloudMarks: CloudAnswerMarks
    /// Latest tool/thinking status, e.g. "Read" — shown as an activity row.
    var activity: String?
    var errorMessage: String?
    /// True while the agent is blocked on a user_ask structured question.
    /// Set when the SSE `tool` event names user_ask; cleared on answer/stop/
    /// turn end. CONTRACT GAP: the v1 stream carries only the tool NAME — no
    /// question text or options — so the phone renders a generic answer card
    /// (free text) instead of option buttons.
    var pendingQuestion = false

    /// Rows per page of `/conversations/:id/messages`.
    ///
    /// `limit` COUNTS ROWS, NOT MESSAGES, and a row is now a prose message OR a
    /// tool row OR a thinking row. Measured over 25 real conversations on the
    /// primary: 897 rows for 222 prose messages, i.e. **4.0 rows per prose
    /// message** on average, 6-8 on a tool-heavy one and 50 on the worst outlier
    /// (100 rows carrying 2 prose messages). So the 50 that shipped here bought
    /// 9-13 prose messages on the long conversations — five or six exchanges,
    /// after which "Load earlier messages" appears. Before history carried
    /// tool/thinking rows, the same 50 bought 50 prose messages, so this is a
    /// regression in felt depth that arrived with the richer payload rather than
    /// a new bug.
    ///
    /// 200 restores it: on the two genuinely long conversations measured it
    /// yields 46 and 41 prose messages (against 13 and 9) for 202KB and 278KB,
    /// and for 23 of the 25 it simply fetches the WHOLE conversation (≤60 rows,
    /// ≤60KB) — the byte cost lands only where the depth is needed. Server time
    /// does not move at all (40-270ms, uncorrelated with the limit): the route
    /// parses the whole JSONL before the slice is applied, so the page size buys
    /// bytes, not work. Still well inside the timeline's own ≤400-message design
    /// ceiling (see TimelineLayoutActor's row cache).
    ///
    /// Re-measure before raising it further: this page is refetched at every turn
    /// end (`loadMessages` from the turn-end path), so it is a per-turn cost on
    /// cellular, not a one-time open cost.
    private static let pageSize = 200
    /// Rows per page of `/conversations`. Spelled here rather than left to the
    /// API's default because the queue's prune has to know whether the answer it is
    /// judging was TRUNCATED (see `ChatSendQueueRules.pruned`).
    /// The server's maximum: the chats that are not asks yet (Earlier) are the
    /// OLDEST ones, so a shorter page would never reach them.
    static let conversationListLimit = 200
    private static let cacheTail = 60

    // MARK: - Lifecycle

    /// `transport` / `sendTransport` nil (production) = this store's own
    /// `WalnutAPI` instance. WalnutTests pass scripted ones to drive the real
    /// conversation-switch ordering and the real queue drain without a network.
    init(transport: ChatMessagesTransport? = nil, sendTransport: ChatSendTransport? = nil,
         uploads: SessionUploadTransport? = nil,
         laneQueueMaker: ((String) -> SessionQueueModel)? = nil,
         cloudMarksDefaults: UserDefaults = .standard) {
        self.transport = transport ?? api
        self.sendTransport = sendTransport ?? api
        self.uploads = uploads ?? api
        self.laneQueueMaker = laneQueueMaker ?? { SessionQueueModel(sessionId: $0) }
        self.cloudMarks = CloudAnswerMarks(defaults: cloudMarksDefaults)
        LifecycleHub.shared.register(self)
    }

    /// Is `conversationID` STILL the conversation on screen?
    ///
    /// Every async result here resolves later than the tap that asked for it,
    /// and the user can open another conversation in between — so a request
    /// captures its conversation when it starts and re-checks it HERE, when the
    /// result lands. Applying a result without this check renders one
    /// conversation's messages under another conversation's title, and since
    /// nothing refetches afterwards the mismatch is stable rather than a flash
    /// (2026-09-07 drawer UI gate).
    private func stillViewing(_ conversationID: String?) -> Bool {
        isActive && conversationID == activeID
    }

    /// A launch opens the chat the user left (`ChatPlace`; the user, 2026-11-02,
    /// replacing the 2026-08-16 call that always opened a new chat on the main
    /// agent): that agent and that conversation, or a new chat when that is what
    /// they left. An agent that is gone falls back to the main one
    /// (`refreshAgents`), a deleted conversation to a new chat. A new chat is
    /// created lazily on first send, so it never litters the server.
    func initialize() async {
        await adoptCache()
        await refreshAfterLaunch()
    }

    /// The phone's own copy, with no network before it (`hydrateStores` reads every store's copy
    /// first: offline, a request waits out its timeout).
    func adoptCache() async {
        // Reactivate explicitly: Settings disconnect calls closeStream()
        // (isActive=false) and re-pairing runs initialize() in the SAME
        // foreground session — without this the chat tab is dead until the
        // next background/foreground cycle.
        isActive = true
        activeAgentID = ChatPlace.launchAgent(
            saved: AppPrefs.defaults.string(forKey: ChatPlace.agentKey), mainAgentID: Self.mainAgentID
        )
        // Cache hydration is ASYNC (P0-1): decoding these on the MainActor was
        // part of the cold-start work that got a background/prewarm launch
        // killed for blowing the scene-update allowance.
        if let cachedAgents = await DiskCache.loadAsync([AgentSummary].self, key: "agents") {
            guard isActive else { return }
            agents = cachedAgents
        }
        if let cachedList = await DiskCache.loadAsync([ConversationSummary].self, key: conversationsCacheKey) {
            guard isActive else { return }
            conversations = cachedList
        }
        if let cachedAsks = await DiskCache.loadAsync([AskSummary].self, key: asksCacheKey) {
            guard isActive else { return }
            asks = cachedAsks
            asksListed = true
        }
        guard isActive else { return }
        // Before anything is selected: a queue restored after the first `select`
        // would have no bubbles until the next switch.
        await restoreQueuedSendsFromDisk()
        cacheRead = true
    }

    /// `adoptCache` ran to its end (it stops early when a disconnect closed the store meanwhile),
    /// and the launch's server part has not run yet. Still true when the app went to the background
    /// before that part could run (the status probe waits out its timeout offline):
    /// `resumeStream` runs it when the app is back.
    @ObservationIgnored private var cacheRead = false

    /// After `adoptCache` (and the launch's status probe): the chat the user left, then the
    /// server's agents and list.
    func refreshAfterLaunch() async {
        guard cacheRead, isActive else { return }
        cacheRead = false
        // The conversation the user left on this agent (nil: they left a new chat,
        // or were never here).
        let remembered = ChatPlace.remembered(agentID: activeAgentID).conversationID
        let launchAgent = activeAgentID
        select(remembered)
        await refreshAgents()
        let listed = await refreshConversations()
        // Only on a list the server just answered (a cached list may predate a
        // chat the last run created), and only while the launch's own pick still
        // stands: a tap or an agent switch since then is the user's.
        guard listed, isActive, activeAgentID == launchAgent, activeID == remembered else { return }
        let kept = ChatPlace.conversationAfterList(
            remembered: remembered, listed: conversations.map(\.id), pageLimit: Self.conversationListLimit
        )
        if kept != activeID { select(kept) }
    }

    /// The server marks the main agent with `isMain` (id "general"); this is
    /// the same fallback id the API defaults to when none is sent.
    static let mainAgentID = "general"

    /// Per-agent persistence keys — each agent remembers its own thread.
    private var conversationsCacheKey: String { "conversations-\(activeAgentID)" }
    private var asksCacheKey: String { "asks-\(activeAgentID)" }

    /// The chats Recents does not list: ones no session has answered yet (written
    /// before chats had one, or only the cloud did), the agent's main conversation
    /// (its background channel, never an ask), and any whose ask is past the list's
    /// limit. The drawer keeps them under Earlier, so no chat is ever unreachable.
    var earlierConversations: [ConversationSummary] {
        Self.earlier(conversations, asks: asks)
    }

    /// `earlierConversations` as a pure rule: a chat is in Recents only when a
    /// LISTED ask names it. A chat's own `askTaskId` is not enough: its ask may be
    /// gone, or beyond the page the server answered.
    nonisolated static func earlier(_ conversations: [ConversationSummary], asks: [AskSummary]) -> [ConversationSummary] {
        let listed = Set(asks.compactMap(\.conversationId))
        return conversations.filter { !listed.contains($0.id) }
    }

    func refreshAgents() async {
        guard isActive else { return }
        do {
            let fetched = try await api.agents()
            guard isActive, !Task.isCancelled else { return }
            if !fetched.isEmpty {
                agents = fetched
                DiskCache.save(agents, key: "agents")
                // The active agent can vanish (deleted on the console) — fall home.
                if !agents.contains(where: { $0.id == activeAgentID }) {
                    switchAgent("general")
                }
            }
        } catch {
            // Older servers don't have /agents — chat still works on general.
            reportIfNetwork(error)
        }
    }

    /// Another conversation on screen follows its end: where he read the last one is not its
    /// place. A new chat loads no page that would pin it, and a send no longer pins by itself
    /// (`SendKeepsPlace`), so its first reply would stream out of sight.
    private func followFreshConversation() {
        bottomPinned = true
        endGap = SendKeepsPlace.unknownGap
    }

    /// Switch console agent: park the current stream, swap conversation scope.
    func switchAgent(_ agentID: String) {
        guard agentID != activeAgentID else { return }
        followFreshConversation()
        listsByAgent[activeAgentID] = (conversations, asksListed ? asks : nil, activeID)
        agentSwitchGeneration &+= 1
        let thisSwitch = agentSwitchGeneration
        activeAgentID = agentID
        AppPrefs.defaults.set(agentID, forKey: ChatPlace.agentKey)
        activeID = nil
        conversations = []
        asks = []
        asksListed = false
        messages = []
        localRowConversation.removeAll()
        inconclusiveSends.removeAll()
        sendsShownByServer.removeAll()
        hasOlder = false
        // This path clears `activeID` without going through `select`, so it owns
        // the reset too — otherwise the outgoing conversation's in-flight flag
        // would keep a skeleton up over the new agent's (empty) resting state.
        firstPageInFlight = false
        // The lists are being read: the drawer must not say "No conversations
        // yet" over an agent with 153 asks while they load (gate: 151 ms of it on
        // every switch). refreshConversations clears this when its read is in.
        listReadGeneration &+= 1
        loadingList = true
        let kept = listsByAgent[agentID]
        if let kept {
            conversations = kept.chats
            if let keptAsks = kept.asks {
                asks = keptAsks
                asksListed = true
            }
        }
        // Back where the user left this agent, a new chat included (picking its
        // newest chat put the next message into an old conversation): where this
        // process left it, else where the last one did.
        let place = kept.map { $0.open.map(ChatPlace.Remembered.conversation) ?? .newChat }
            ?? ChatPlace.remembered(agentID: agentID)
        if let open = place.conversationID {
            select(open)
        } else {
            // Back on the agent's new chat, which `select` is not asked for: its
            // kept file sends come back here, and what was banked behind them waits.
            restoreFileSends()
            scheduleQueueDrain()
        }
        let returning = place != .nothing
        trackTask { [weak self] in
            guard let self else { return }
            // Cached lists first (off-main), then the network truth. Both caches
            // are read before either is shown: the chats alone would list as
            // Recents (or all under Earlier) for the frame before the asks land.
            // Only adopt a cache while nothing canonical has landed.
            let key = self.conversationsCacheKey
            let asksKey = self.asksCacheKey
            let cachedChats = await DiskCache.loadAsync([ConversationSummary].self, key: key)
            let cachedAsks = await DiskCache.loadAsync([AskSummary].self, key: asksKey)
            // Another switch since: this task speaks for a switch no longer current.
            // Selecting from here wrote over the new agent's saved chat (gate).
            guard thisSwitch == self.agentSwitchGeneration else { return }
            if let cachedAsks, !self.asksListed {
                self.asks = cachedAsks
                self.asksListed = true
            }
            if let cachedChats, self.conversations.isEmpty {
                self.conversations = cachedChats
                if self.activeID == nil, !returning { self.select(cachedChats.first?.id) }
            }
            let listed = await self.refreshConversations()
            guard thisSwitch == self.agentSwitchGeneration else { return }
            if let open = self.activeID {
                // Judged only on a list the server just answered: a saved chat a
                // complete list no longer holds was deleted and gives way to a new
                // chat, as at launch (`ChatPlace.conversationAfterList`).
                guard listed else { return }
                let after = ChatPlace.conversationAfterList(
                    remembered: open, listed: self.conversations.map(\.id), pageLimit: Self.conversationListLimit
                )
                if after != open { self.select(after) }
            } else if !returning, !self.conversations.isEmpty {
                // A first visit to this agent: its newest chat. A return to a new
                // chat stays a new chat.
                self.select(self.conversations.first?.id)
            }
        }
    }

    /// True when the server answered with the list (false: kept as it was).
    @discardableResult
    func refreshConversations() async -> Bool {
        guard isActive else { return false }
        listReadGeneration &+= 1
        let generation = listReadGeneration
        loadingList = true
        defer { if generation == listReadGeneration { loadingList = false } }
        var asksRead = false
        do {
            let agentID = activeAgentID
            let fetched = try await api.conversations(
                agentID: agentID, limit: Self.conversationListLimit
            )
            guard isActive, !Task.isCancelled else { return false }
            connection?.reportReachability(true, source: "chat-rest")
            guard agentID == activeAgentID else { return false }
            // An agent's first lists land together: its chats alone would list as
            // Recents for the frame before its asks (gate, a first visit to Mentor).
            if !asksListed {
                await refreshAsks()
                asksRead = true
                guard isActive, !Task.isCancelled, agentID == activeAgentID else { return false }
            }
            conversations = fetched
            DiskCache.save(conversations, key: conversationsCacheKey)
            pruneQueue(against: fetched)
        } catch {
            reportIfNetwork(error)
            if !asksRead { await refreshAsks() }
            return false
        }
        if !asksRead { await refreshAsks() }
        return true
    }

    /// Re-read the agent's asks. Kept as they were when the server cannot answer:
    /// nil is a server that predates the list (Recents stays the conversations),
    /// and a thrown error (the Mac unreachable behind the companion) keeps the
    /// last list on screen rather than emptying the drawer.
    func refreshAsks() async {
        guard isActive else { return }
        let agentID = activeAgentID
        do {
            guard let list = try await api.asks(agentID: agentID, limit: Self.conversationListLimit) else { return }
            guard isActive, !Task.isCancelled, agentID == activeAgentID else { return }
            asks = list.asks
            asksListed = true
            DiskCache.save(asks, key: asksCacheKey)
        } catch {
            reportIfNetwork(error)
        }
    }

    /// The ask a conversation is, when it is one.
    func ask(forConversation id: String?) -> AskSummary? {
        guard let id else { return nil }
        return asks.first { $0.conversationId == id }
    }

    /// The open chat's title in the bar: its ask's title, the row the drawer
    /// listed and the name the Mac shows, else the chat's own. The two drift
    /// apart (a chat promoted to a task the task's work renamed), and a bar that
    /// read the chat's would look like the tap opened something else.
    nonisolated static func barTitle(
        conversationID: String?, conversations: [ConversationSummary], asks: [AskSummary]
    ) -> String? {
        guard let id = conversationID else { return nil }
        let candidates = [
            asks.first { $0.conversationId == id }?.title,
            conversations.first { $0.id == id }?.title,
        ]
        return candidates
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
    }

    /// Switch the active conversation: render cache instantly, reconnect SSE,
    /// then revalidate messages from the network.
    func select(_ id: String?) {
        guard id != activeID || sse == nil else { return }
        if id != activeID { followFreshConversation() }
        activeID = id
        // A new chat is remembered as such: a return to it stays a new chat.
        ChatPlace.save(conversation: id, agentID: activeAgentID)
        turnWatchdog?.cancel()
        turnWatchdog = nil
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        pendingDelta = ""
        streaming = false
        streamText = ""
        streamTextTruncated = false
        clearLiveThinking()
        activity = nil
        errorMessage = nil
        forgetLiveTurn()
        stallNotice = nil
        initialPaintDone = false
        messages = []
        // `hasOlder` belongs to the conversation that was on screen, and NOTHING
        // reset it here: opening New chat straight after a long conversation left
        // it true, so a brand-new empty chat offered "Load earlier messages" at the
        // top of nothing (2026-09-12 gate). The first page for the new selection is
        // what re-establishes it.
        hasOlder = false
        // A conversation being opened is on the hook for its first page from THIS
        // instant, not from whenever the fetch task gets scheduled — the gap is what
        // let the "Your Personal AI is listening" empty state flash during a switch,
        // and it is where the skeleton has to start.
        firstPageInFlight = id != nil
        // Nothing the previous conversation invented may outlive it: the owner
        // map is what tells a later merge that a leftover echo is not ours, and
        // an entry whose row is gone would be a lie about the next conversation.
        localRowConversation.removeAll()
        inconclusiveSends.removeAll()
        sendsShownByServer.removeAll()
        forgetLane()
        // Banked sends outlive a conversation switch (they are the user's words,
        // not a view state), so the rows that picture them are rebuilt here — the
        // wipe above removed the bubbles, never the queue.
        restoreQueuedBubbles(for: id)
        // Before the drain below and the stream's: a kept file send holds back
        // what was banked after it.
        restoreFileSends()
        connectStream()
        // Explicit, not via the flag above: the conversation being opened may have
        // messages banked from a previous visit and there is no turn here to end.
        scheduleQueueDrain()
        if let id {
            // Cached tail hydrates OFF-MAIN (P0-1) and only wins while nothing
            // canonical has landed for this conversation yet — loadMessages runs
            // concurrently and its result is authoritative whichever finishes
            // first. `stillViewing` is the apply-time check: this read can land
            // several conversation switches later.
            trackTask { [weak self] in
                guard let self else { return }
                if let cached = await DiskCache.loadAsync([ChatMessage].self, key: "messages-\(id)"),
                   !cached.isEmpty, self.stillViewing(id),
                   self.messages.isEmpty, !self.initialPaintDone {
                    self.messages = cached
                    // Cached rows landed — force the bottom rows to instantiate
                    // (the blank-list bug hits the cold-launch cache path
                    // hardest).
                    if self.isActive { self.scrollToBottomSignal += 1 }
                }
            }
            trackTask { [weak self] in await self?.loadMessages(id) }
        }
    }

    func startNewConversation() {
        // Lazy: created server-side on first send.
        select(nil)
    }

    /// Nav-bar title — the agent's name; the conversation title rides subtitle-style.
    var activeTitle: String {
        guard let activeID else { return activeAgentName }
        return conversations.first(where: { $0.id == activeID })?.title ?? activeAgentName
    }

    // MARK: - Messages

    func loadMessages(_ id: String) async {
        // Refuse a load for a conversation nobody is looking at, BEFORE flipping
        // `loadingMessages`: that flag is store-wide, so a stale conversation's
        // fetch would redact the timeline of the conversation the user did open.
        guard stillViewing(id) else { return }
        loadingMessages = true
        // Resolved either way — landed, empty, or thrown. A skeleton that outlives
        // a FAILED first page is a permanent fake-loading screen, which is the one
        // way a placeholder is worse than the blank it replaced. Deliberately after
        // the `stillViewing` guard: a load for a conversation nobody is looking at
        // must not clear the flag the VISIBLE conversation's own load raised.
        defer {
            loadingMessages = false
            firstPageInFlight = false
        }
        // Cleared BEFORE the read: a verdict is only ever this read's own.
        lastFetchSettledTurn = nil
        do {
            let agentID = activeAgentID
            let page = try await transport.messages(
                conversationID: id, agentID: agentID, limit: Self.pageSize, before: nil
            )
            // Before anything reads the page: every consumer below (the install,
            // the disk cache, the settle verdict) sees the same attribution.
            let fetched = cloudMarks.apply(to: page, conversationID: id)
            guard isActive, !Task.isCancelled else { return }
            connection?.reportReachability(true, source: "chat-rest", endpoint: "/api/v1/conversations/messages")
            // Apply-time check, not request-time: this answer describes `id`, and
            // `id` is only allowed to write `messages` while it is still the
            // conversation on screen. A fetch that raced a drawer tap is DROPPED
            // — the conversation the user actually opened has its own fetch, and
            // that one is the authority for what is rendered under its title.
            guard stillViewing(id), agentID == activeAgentID else { return }
            // A read that landed retracts the previous read's banner (and only that
            // one), so pull-to-refresh visibly resolves instead of leaving a stale
            // complaint above a transcript that is now correct.
            retractMessagesLoadFailure()
            // The verdict is the FULL list's answer, banked for the watchdog
            // before anything is dropped (see `lastFetchSettledTurn`).
            let settled = Self.turnSettled(history: fetched, watched: watchedUserText)
            lastFetchSettledTurn = settled
            // Mid-turn, the rows of the turn in flight stay OUT of the timeline:
            // the live region owns that turn and renders it with what the stream
            // knows (see `settledRows`). Once the turn is over (message-end has
            // already cleared `streaming`, or this very fetch proves it), the full
            // list is installed exactly as before.
            let installed = (streaming && !settled)
                ? Self.settledRows(fetched, watched: watchedUserText)
                : fetched
            // Carry local-only bubbles across the replace — server history
            // doesn't know about them and a refetch must never erase them.
            // Besides failed/in-flight optimistic bubbles, this keeps
            // SOLIDIFIED local echoes (the `local-…` user bubble after its 202,
            // and finalizeTurn's `turn-…` provisional reply) that the fetch
            // doesn't contain yet: a cloud replica's GET /messages serves a
            // LAGGING copy until git-sync converges, and adopting that copy
            // wholesale erased the user's just-sent message AND the fresh
            // reply right after the turn ended (2026-08-23 dogfood round 10).
            let localOnly = Self.carryLocalRows(
                current: messages, fetched: fetched, installed: installed,
                conversationID: id, owners: localRowConversation,
                mayHaveArrived: inconclusiveSends
            )
            // The local rows this fetch shows the server's own row of, by id.
            let shownByServer = Self.localRowsShownByServer(current: messages, shown: installed)
                .filter { (self.localRowConversation[$0] ?? id) == id }
            sendsShownByServer.formUnion(shownByServer)
            // A failed send this fetch shows the server has. One restored from a POST
            // that died with the process is still an `undecided` queue entry, and it
            // leaves the disk with its bubble, or the next switch brings it back. A
            // banked entry whose message the server shows by id is delivered: it
            // leaves the disk too, so nothing automatic posts it again.
            let keptIDs = Set(localOnly.map(\.id))
            let keptFileSends = Set(messages.filter { $0.localFiles?.isEmpty == false }.map(\.id))
            let arrivedSends = messages.map(\.id).filter { rowID in
                (self.inconclusiveSends.contains(rowID) || shownByServer.contains(rowID))
                    && !keptIDs.contains(rowID)
                    && (self.localRowConversation[rowID] ?? id) == id
            }
            let wasAtBottom = bottomPinned
            let changed = installed.count + localOnly.count != messages.count
                || installed.last?.id != messages.dropLast(localOnly.count).last?.id
            MainWork.track("chat.loadMessages", count: installed.count) {
                messages = Self.reattachSentImages(to: installed, from: sentImages) + localOnly
                // HANDOFF: the live reasoning region retires HERE, in the same
                // synchronous block that installs the fetched `kind:"thinking"`
                // rows — so the same reasoning is never rendered twice, and a
                // refetch that fails or arrives late leaves the reasoning on
                // screen instead of blanking the spot it occupied. Gated on
                // `streaming` because this also runs from the 5s poll / watchdog
                // paths, and a mid-turn load must not wipe reasoning that is
                // still accumulating.
                if !streaming { clearLiveThinking() }
            }
            // The owner map describes rows that are ON SCREEN and nothing else:
            // an echo the fetch just absorbed has no owner left to record.
            let survivingLocalIDs = Set(localOnly.map(\.id))
            localRowConversation = localRowConversation.filter { survivingLocalIDs.contains($0.key) }
            inconclusiveSends.formIntersection(survivingLocalIDs)
            for rowID in arrivedSends {
                dropQueueEntry(rowID)
                if !keptFileSends.contains(rowID) { dropKeptWords(rowID, conversationID: id, agentID: activeAgentID) }
            }
            // Freeze-report context: rows handed to SwiftUI for layout.
            FreezeContext.shared.setHistoryRows(messages.count, on: .chat)
            // The PAGE decides whether there is more history, so this stays the
            // full fetch: a truncated mid-turn install would claim there is no
            // earlier page on a conversation shorter than one page plus a turn.
            hasOlder = fetched.count >= Self.pageSize
            // Replacing rows with canonical ids/heights displaces the viewport
            // once the bottom anchor's auto-pin has lapsed (any manual scroll)
            // — glue the reader back only if they were already at the bottom.
            // The FIRST load always pins: see initialPaintDone (blank-list fix).
            if isActive && (!initialPaintDone || (changed && wasAtBottom)) { scrollToBottomSignal += 1 }
            initialPaintDone = true
            // Cache what was INSTALLED. The cache is a picture of the timeline for
            // the next launch, and there is no live region then to correct an
            // in-flight tool row rendered as a finished one.
            DiskCache.save(Array(installed.suffix(Self.cacheTail)), key: "messages-\(id)")
        } catch {
            reportIfNetwork(error)
            noteMessagesLoadFailure(error, conversationID: id)
        }
    }

    /// A MESSAGES FETCH THAT DID NOT LAND HAS TO BE SEEN.
    ///
    /// `reportIfNetwork` only reacts to `APIError.network`, so every other failure left
    /// the transcript showing "Your Personal AI is listening" — no banner, no retry,
    /// nothing in the log. That is the honest empty state for an empty conversation and
    /// a lie for a failed read, and it is how a server emitting one lone surrogate
    /// escape (which `JSONDecoder` rejects for the whole document) blanked a
    /// conversation with 24 messages in it (2026-09-12 gate).
    ///
    /// Two failures stay mute on purpose: a CANCELLATION is the app's own doing (a
    /// conversation switch tears the previous fetch down), and a TRANSPORT failure is
    /// already the offline banner's sentence — saying it twice, in two different
    /// registers, is worse than saying it once.
    private func noteMessagesLoadFailure(_ error: Error, conversationID: String) {
        guard isActive, !Task.isCancelled, stillViewing(conversationID) else { return }
        if error is CancellationError { return }
        if let apiError = error as? APIError {
            if apiError.isCancelled { return }
            if case .network = apiError { return }
        }
        AppLog.error("chat", "messages load failed", [
            "conversation": conversationID,
            "agent": activeAgentID,
            "error": String(describing: error),
            "detail": Self.messagesLoadFailureBanner(error),
        ])
        errorMessage = Self.messagesLoadFailureBanner(error)
    }

    /// ONE sentence for a failed read, and it names the retry the transcript really
    /// offers: pull-to-refresh re-runs `loadMessages` (see `MessageListView.onRefresh`).
    /// The cause is carried through verbatim from `APIError` rather than replaced with a
    /// generic apology — "Unexpected server response" is what tells a reporter that the
    /// body was undecodable rather than the server refusing them.
    nonisolated static func messagesLoadFailureBanner(_ error: Error) -> String {
        let cause = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        return "\(messagesLoadFailurePrefix) \(cause). Pull down to try again."
    }

    /// How a load-failure banner is RECOGNISED later, so a load that finally succeeds can
    /// retract its own sentence and nothing else. A send error ("Still replying…") and a
    /// turn error belong to the reader's last action and must survive a background poll.
    nonisolated static let messagesLoadFailurePrefix = "Couldn't load this conversation:"

    /// Take down a load-failure banner once a load has actually landed.
    private func retractMessagesLoadFailure() {
        if errorMessage?.hasPrefix(Self.messagesLoadFailurePrefix) == true { errorMessage = nil }
    }

    /// How long a solidified local echo (the user bubble after its 202, the
    /// provisional reply after message-end) survives refetches that don't
    /// contain its canonical row yet. Replica sync lag is ~30-60s; well past
    /// that, dropping the echo beats risking a stale duplicate forever.
    /// Failed/pending bubbles never expire — they are the only copy of the text.
    static let localEchoTTL: TimeInterval = 10 * 60

    /// Which of the CURRENT rows must survive a canonical refetch. Three classes:
    ///  - pending/failed bubbles: kept unconditionally (unsent text, no TTL);
    ///  - solidified `local-…` user echoes whose canonical row the fetch does
    ///    not carry YET — a cloud replica's GET /messages serves a copy that
    ///    lags git-sync, and adopting it wholesale erased the user's just-sent
    ///    message right after every relayed turn (2026-08-23 dogfood);
    ///  - `turn-…` provisional replies, retired only once the fetch's LAST
    ///    plain assistant row differs from the last one we already held
    ///    canonically — proof the canonical reply landed. Matching the reply's
    ///    text against the echo would be fragile (the server normalizes text —
    ///    entity-ref stripping etc. — so the SSE fullText and the canonical row
    ///    need not be byte-identical); two canonical fetches, by contrast, are
    ///    normalization-consistent with each other.
    ///
    /// User-echo matching is COUNT-aware per (role, text): a fetch only absorbs
    /// an echo when it carries MORE matching rows than the canonical rows we
    /// already had — an identical older message ("ok", "continue") can never
    /// absorb the new echo and vanish it. Internal for WalnutTests.
    ///
    /// `conversationID` is the conversation the FETCH is for, and `owners` says
    /// which conversation each local row belongs to (`localRowConversation`).
    /// Every rule below asks a question about this conversation's fetch ("has the
    /// canonical copy landed yet"), which is unanswerable for a row that came
    /// from a DIFFERENT conversation — such a row is not lagging, it is simply
    /// somebody else's, and carrying it forward is what renders the previous
    /// conversation's text under the new conversation's title. A row with no
    /// recorded owner counts as this conversation's: the store tags every local
    /// row it invents and drops the whole map on a switch, so untagged means
    /// canonical (or a caller with no conversation scope, e.g. a pure-logic test).
    ///
    /// `installed` is what the caller puts on screen from this fetch (a mid-turn
    /// install leaves out the rows the server flags in flight); nil means the
    /// whole fetch. A stalled turn's late answer (`lateAnswerPrefix`) is judged
    /// against it, not the fetch: that answer can come back flagged in flight
    /// while a later turn runs, and retiring the local row for a row the install
    /// then drops left no answer on screen until the later turn ended (build 84
    /// gate, P2).
    nonisolated static func carryLocalRows(
        current: [ChatMessage], fetched: [ChatMessage],
        installed: [ChatMessage]? = nil,
        conversationID: String? = nil,
        owners: [String: String] = [:],
        /// Failed rows whose POST may have arrived (`inconclusiveSends`).
        mayHaveArrived: Set<String> = [],
        // The shown clock: the echoes are stamped on it (App Store r7 gate, C1).
        now: Date = AppClock.now()
    ) -> [ChatMessage] {
        func key(_ m: ChatMessage) -> String { "\(m.role)|\(m.text)" }
        let isEcho: (ChatMessage) -> Bool = {
            $0.id.hasPrefix("local-") || $0.id.hasPrefix("turn-")
                || $0.id.hasPrefix("queued-")
        }
        func lastPlainAssistant(_ rows: [ChatMessage], skipEchoes: Bool) -> ChatMessage? {
            rows.last(where: {
                $0.role == "assistant" && $0.kind == nil && (!skipEchoes || !isEcho($0))
            })
        }
        // A server row that NAMES a local row's message id is that message, so the
        // local copy (pending, failed, or a solid echo) gives way to it, in whatever
        // order the row and the POST's answer arrived: by id, never by words or by
        // timing (send-once gate r1, MEDIUM-2). Only a row this fetch puts on
        // screen counts, as for the failed bubble below.
        let shownByServer = localRowsShownByServer(current: current, shown: installed ?? fetched)
        // A row that carries a message id is matched BY it, above, and never by its
        // words: it takes nothing from the word budgets below, so it cannot stand
        // for a local copy of another message that happens to say the same thing
        // (an identical one sent under another id, from here or another device).
        // Rows without one (an older server, a message sent without an id) are
        // counted by their words exactly as before.
        let accounted: (ChatMessage) -> Bool = { $0.messageId != nil }
        // Budget = canonical rows the fetch ADDS beyond what we already had.
        var budget: [String: Int] = [:]
        for row in fetched where !accounted(row) { budget[key(row), default: 0] += 1 }
        for row in current where !isEcho(row) && !accounted(row) {
            let k = key(row)
            if let b = budget[k], b > 0 { budget[k] = b - 1 }
        }
        // The same count over what this fetch puts ON SCREEN: a failed bubble gives
        // way only to a row the person can see, never to one a mid-turn install
        // leaves out (the words would be on screen nowhere until the turn ends).
        var shownBudget: [String: Int] = [:]
        for row in installed ?? fetched where !accounted(row) { shownBudget[key(row), default: 0] += 1 }
        for row in current where !isEcho(row) && !accounted(row) {
            let k = key(row)
            if let b = shownBudget[k], b > 0 { shownBudget[k] = b - 1 }
        }
        // Did the fetch advance past our canonical view of the reply stream?
        // Positional ids change per fetch, so compare (text, createdAt).
        let knownReply = lastPlainAssistant(current, skipEchoes: true)
        let fetchedReply = lastPlainAssistant(fetched, skipEchoes: false)
        let replyAdvanced: Bool
        if let fetchedReply {
            replyAdvanced = knownReply == nil
                || fetchedReply.text != knownReply!.text
                || fetchedReply.createdAt != knownReply!.createdAt
        } else {
            replyAdvanced = false
        }
        var retireBudget = replyAdvanced ? 1 : 0
        let parseISO = ISO8601DateFormatter()
        var out: [ChatMessage] = []
        for row in current {
            // Another conversation's row is dropped FIRST, ahead of every other
            // rule: not kept for being pending, not kept for being failed, not
            // kept for being inside the TTL. Those rules all mean "this
            // conversation's fetch has not caught up yet", which cannot be true
            // of a row that was never part of this conversation.
            if let owner = owners[row.id], let conversationID, owner != conversationID {
                continue
            }
            // Its own server row is on screen: that row stands for it now.
            if shownByServer.contains(row.id) { continue }
            // A failed send that may have arrived, and the fetch adds a row of its
            // words: the server has it, and its own row stands for it now. Counted
            // like an echo, so an identical OLDER message never takes its place.
            if row.failed == true, mayHaveArrived.contains(row.id) {
                let k = key(row)
                if let b = budget[k], b > 0, let shown = shownBudget[k], shown > 0 {
                    budget[k] = b - 1
                    shownBudget[k] = shown - 1
                    continue
                }
            }
            if row.failed == true || row.pending == true {
                out.append(row)
                continue
            }
            guard isEcho(row) else { continue }
            // TTL backstop: a stray echo (compaction rewrote history, tail
            // window slid) must self-heal rather than duplicate forever.
            if let created = parseISO.date(from: row.createdAt),
               now.timeIntervalSince(created) > localEchoTTL {
                continue
            }
            if row.id.hasPrefix(lateAnswerPrefix) {
                // Retired only once an installed row carries its text, so the
                // answer is on screen exactly once at every point. Entity refs
                // are normalized on both sides, as finalizeTurn's duplicate check
                // does. It takes nothing from `retireBudget`: that belongs to the
                // turn that just ended.
                let text = MarkdownParser.replaceEntityRefs(row.text, bold: false)
                let landed = (installed ?? fetched).contains {
                    $0.role == "assistant" && $0.kind == nil
                        && MarkdownParser.replaceEntityRefs($0.text, bold: false) == text
                }
                if !landed { out.append(row) }
                continue
            }
            if row.id.hasPrefix("turn-") {
                if retireBudget > 0 {
                    retireBudget -= 1 // canonical reply landed — echo retires
                } else {
                    out.append(row)
                }
                continue
            }
            let k = key(row)
            if let b = budget[k], b > 0 {
                budget[k] = b - 1 // canonical row replaces this echo
            } else {
                out.append(row) // fetch is stale — keep the echo
            }
        }
        return out
    }

    /// The LOCAL rows of `current` (they carry `clientMessageId`) whose message the
    /// server shows a row of in `shown`, matched by `messageId`. Internal for
    /// WalnutTests.
    nonisolated static func localRowsShownByServer(
        current: [ChatMessage], shown: [ChatMessage]
    ) -> Set<String> {
        let ids = Set(shown.compactMap { $0.isUser ? $0.messageId : nil })
        guard !ids.isEmpty else { return [] }
        return Set(current.compactMap { row -> String? in
            guard row.messageId == nil, let id = row.clientMessageId, ids.contains(id) else { return nil }
            return row.id
        })
    }

    func loadOlder() async {
        guard isActive, let id = activeID, hasOlder, !loadingMessages,
              let oldest = messages.first(where: { $0.pending != true })
        else { return }
        loadingMessages = true
        defer { loadingMessages = false }
        do {
            let olderPage = try await transport.messages(
                conversationID: id, agentID: activeAgentID,
                limit: Self.pageSize, before: oldest.id
            )
            guard !Task.isCancelled, stillViewing(id) else { return }
            let older = cloudMarks.apply(to: olderPage, conversationID: id)
            messages.insert(contentsOf: older, at: 0)
            hasOlder = older.count >= Self.pageSize
        } catch {
            reportIfNetwork(error)
        }
    }

    // MARK: - Send flow (POST → 202 {turnId} → SSE deltas)

    /// Public entry point. The actual work runs inside a TRACKED task so
    /// `closeStream()` (backgrounding, disconnect) cancels it like every other
    /// store task — an untracked send kept a network round-trip alive across
    /// suspension and then wrote UI state into a store that had already been
    /// torn down.
    /// Would `send` take a new turn right now, or refuse it having kept NOTHING?
    ///
    /// Exposed because the difference is invisible in `send`'s Bool and the caller
    /// sometimes has to know: a refusal here appends no bubble at all, while every
    /// failure PAST this point runs `markSendFailed` first, so the text survives as
    /// a retryable red bubble. A caller holding the only copy of some text (the
    /// voice transcript — its audio is already deleted) must rescue it on the first
    /// and must not on the second, or the same sentence exists twice and can be
    /// sent twice. See `ComposerBar.voiceRescueReason`.
    ///
    /// NOTE it is no longer the whole answer to "will my words survive this
    /// send": a turn in flight now BANKS them (`SendOutcome.queued`) instead of
    /// refusing, so the only refusal that keeps nothing is a store that cannot
    /// take words at all. Ask `sendReportingOutcome` for that distinction.
    var acceptsNewTurn: Bool { isActive && !sending && !streaming }

    /// What happened to the WORDS — which is not the same question as whether a
    /// turn started, and conflating the two is how a dictated sentence ends up
    /// either deleted or sent twice.
    enum SendOutcome: Equatable {
        /// A turn was attempted for them. `accepted` is the server's answer; false
        /// still means the words are SAFE, as a retryable failed bubble.
        case started(accepted: Bool)
        /// Banked behind the running turn, with a bubble on screen. Delivered at
        /// the next settle.
        case queued
        /// Nothing anywhere is holding them: the store is torn down, there is no
        /// conversation to bank them against, or the queue is at its ceiling.
        case refusedKeepingNothing

        /// Did anything at all keep these words? The question a caller holding the
        /// only copy has to ask (see `ComposerBar.voiceRescueReason`).
        var keptTheWords: Bool { self != .refusedKeepingNothing }
    }

    @discardableResult
    func send(_ text: String, images: [SelectedImage] = [], messageId: String? = nil) async -> Bool {
        // Preserved exactly: "did the server take this turn", which is what every
        // existing caller of this Bool asks.
        if case .started(let accepted) = await sendReportingOutcome(text, images: images, messageId: messageId) {
            return accepted
        }
        return false
    }

    /// `messageId`: the id an earlier attempt of these words went out under (a
    /// failed bubble's retry), so the server can answer the repeat once. nil mints one.
    func sendReportingOutcome(
        _ text: String, images: [SelectedImage] = [], messageId: String? = nil
    ) async -> SendOutcome {
        // Agent blocked on a structured question: route the composer text to
        // the answer endpoint (mirrors the web chat's interception — posting
        // a new message would 409 turn_active and deadlock the flow).
        if pendingQuestion, !text.isEmpty {
            return .started(accepted: await answerQuestion(text))
        }
        // A turn is in flight and the store is otherwise healthy: bank the words.
        // The composer's primary button is a SEND again in this state, so refusing
        // here would be offering a seat that leads nowhere.
        // A turn is in flight, or something is already waiting here. Both bank: the
        // second is the ORDERING INVARIANT (`hasQueuedSendsHere`), without which a
        // send made between one turn settling and the next starting overtakes
        // messages the user typed earlier.
        // A message with files still going up is ahead of these words too: they
        // are banked behind it, so the server gets them in the order they were sent.
        // Not in a new chat: there is no conversation to bank against, so the words
        // go now and make it, and the file send moves to it (`moveNewChatFileSends`).
        let fileSendAhead = activeID != nil && hasFileSendAheadHere
        // A turn is running here: the words go straight into it, as on the web. The
        // server decides whether it can take them; when it cannot, they wait here.
        if isActive, sendTransport.sendsIntoRunningTurn, ChatLaneJoinRules.mayJoin(
            streaming: streaming, joining: joinsOutHere > 0, sending: sending,
            waitingHere: hasQueuedSendsHere || fileSendAhead, pendingQuestion: pendingQuestion,
            online: connection?.online != false, hasConversation: activeID != nil, hasImages: !images.isEmpty
        ) {
            return joinRunningTurn(text, images: images, messageId: messageId)
        }
        // Also behind a send into the turn still on its way: a new turn must not
        // overtake it.
        if isActive, sending || streaming || hasQueuedSendsHere || fileSendAhead || joinsOutHere > 0 {
            return enqueue(text, images: images, messageId: messageId) ? .queued : .refusedKeepingNothing
        }
        guard acceptsNewTurn else { return .refusedKeepingNothing }
        let id = UUID()
        let task = Task { @MainActor [weak self] in
            guard let self else { return SendAttempt.failed(provenNeverArrived: true, refused: false) }
            return await self.performSend(text, images: images, messageId: messageId)
        }
        trackedSends[id] = task
        let attempt = await task.value
        trackedSends[id] = nil
        return .started(accepted: attempt == .accepted)
    }

    /// Mark the optimistic bubble as a failed one (tap to retry) — the text and
    /// its images must never disappear, whatever went wrong.
    private func markSendFailed(_ messageID: String) {
        guard let idx = messages.firstIndex(where: { $0.id == messageID }) else { return }
        messages[idx].pending = false
        messages[idx].failed = true
    }

    /// How far a single POST got. Three answers rather than a Bool because the
    /// drain has to treat a 409 differently from every other failure: a turn that
    /// started in the gap between the settle and the POST is not the message's
    /// fault, so the entry goes BACK to the front of the queue instead of becoming
    /// a failed bubble.
    enum SendAttempt: Equatable {
        case accepted
        /// The POST did not land. The two flags are everything the drain needs to
        /// know about the error, classified here where the error still exists (an
        /// `Error` is not `Sendable`, so it cannot ride the result):
        /// `provenNeverArrived` decides whether the entry may be re-banked, and
        /// `refused` says the server read THIS message and declined it, so the
        /// failure is the message's own and the entries behind it are unaffected.
        case failed(provenNeverArrived: Bool, refused: Bool)
        case turnActive
    }

    /// This send is a DRAINED queue entry. Its bubble already exists (so nothing
    /// is appended, and the row the user has been looking at since they typed is
    /// the one that solidifies), and a 409 leaves it alone for the caller to
    /// re-bank.
    private struct DrainContext {
        let rowID: String
        /// The entry's `postedMessageId`.
        let messageId: String
    }

    /// `position`: where its bubble goes (a file send's words take the place of
    /// its bubble, above what was banked while its files went up); nil appends.
    /// `keep`: the words go on disk until accepted (`PendingFileSends`); a file send's words
    /// pass false, as its own kept copy holds them until they go (`deliverFiles`).
    private func performSend(
        _ text: String, images: [SelectedImage], drain: DrainContext? = nil,
        messageId: String? = nil, insertAt position: Int? = nil, keep: Bool = true
    ) async -> SendAttempt {
        sending = true
        errorMessage = nil
        // ONE id for this message, on every attempt of it (see ChatSendTransport).
        let messageId = drain?.messageId ?? messageId ?? SendRetryPolicy.newMessageId()
        /// The POST went out: from here a failure cannot say the server lacks it.
        var posted = false

        let jpegDatas = images.map(\.jpegData)
        var convID = activeID
        // THE AGENT IS CAPTURED HERE, beside the conversation, and for the same
        // reason: everything below runs after at least one suspension point, and the
        // user can switch console agent in that gap. Reading `activeAgentID` at POST
        // time sent conversation A's message under agent B, which is a message
        // delivered to a persona that never saw the thread.
        let agentID = activeAgentID
        // The conversation this send belongs to, captured BEFORE the first
        // suspension point (nil = the lazy new chat, whose id only exists once
        // createConversation answers). A POST easily outlives a drawer tap, so
        // every write below re-checks it: this send's echo, streaming flag and
        // watchdog all describe ONE conversation, and writing them into whatever
        // happens to be on screen afterwards is the same class of bug as
        // adopting a stale fetch.
        let target = convID
        var optimistic = ChatMessage(
            id: drain?.rowID ?? "local-\(Date().timeIntervalSince1970)",
            role: "user", text: text, createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
        )
        optimistic.pending = true
        optimistic.clientMessageId = messageId
        // Carry thumbnails so the bubble shows them immediately and a failed
        // send retains them for retry (the store owns no-loss preservation).
        if !jpegDatas.isEmpty { optimistic.localImages = jpegDatas }

        if drain == nil {
            // Append FIRST — even payload preparation or createConversation failure
            // must leave the text + images on screen as a failed bubble, never lose them.
            if let position {
                messages.insert(optimistic, at: min(max(0, position), messages.count))
            } else {
                messages.append(optimistic)
            }
            // Tag the echo with its conversation (a new chat has none yet — tagged
            // below, once createConversation names it).
            if let target { localRowConversation[optimistic.id] = target }
            // On disk until the server has it, like a file send (`PendingFileSends`): a failed
            // bubble lived only in memory, so an app that ended lost the words (2026-11-25).
            if keep {
                PendingFileSends.save(outboxEntry(for: optimistic, key: PendingFileSends.chatKey(conversationID: target, agentID: agentID)),
                                      images: jpegDatas)
            }
            wordSendsInFlight.insert(optimistic.id)
        }
        defer { if drain == nil { wordSendsInFlight.remove(optimistic.id) } }
        // His own send goes to the newest message only where he is there already, with the
        // experiment on (SendKeepsPlace); off, every send re-pins, as before.
        if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {
            bottomPinned = true
            if isActive { scrollToBottomSignal += 1 }
        }
        do {
            let payloads = await Self.buildImagePayloads(jpegDatas)
            // Every await is a suspension point where the store can be torn
            // down (background / disconnect). Writing `streaming = true` after
            // that teardown is exactly what leaves the composer frozen on
            // resume, so bail out at each hop instead — the bubble stays as a
            // retryable failed one.
            // Nothing has left the device at these three exits, so a drained entry
            // may safely be re-banked from them.
            guard isActive, !Task.isCancelled else {
                sending = false
                markSendFailed(optimistic.id)
                return .failed(provenNeverArrived: true, refused: false)
            }
            if convID == nil {
                let created = try await sendTransport.createConversation(
                    agentID: agentID, title: nil
                )
                guard isActive, !Task.isCancelled else {
                    sending = false
                    markSendFailed(optimistic.id)
                    return .failed(provenNeverArrived: true, refused: false)
                }
                convID = created
                // Adopt the new conversation as the active one ONLY while the
                // user is still on the new chat this send started from. If they
                // opened another conversation while POST /conversations was in
                // flight, hijacking their view IS the bug — the message still
                // goes out below (nothing is lost) and the new conversation
                // appears in the drawer on the next list refresh.
                if stillViewing(target) {
                    activeID = created
                    ChatPlace.save(conversation: created, agentID: activeAgentID)
                    localRowConversation[optimistic.id] = created
                    // The new chat's other file sends belong to this conversation now.
                    moveNewChatFileSends(agentID: agentID, to: created)
                    connectStream()
                }
            }
            guard let convID else {
                sending = false
                markSendFailed(optimistic.id)
                return .failed(provenNeverArrived: true, refused: false)
            }
            posted = true
            let receipt = try await sendTransport.sendMessage(
                conversationID: convID, agentID: agentID, text: text, images: payloads,
                messageId: messageId
            )
            // Accepted by the server, so its bubble stops "sending" whatever the
            // app is doing: the bubble's own state (and the photos kept for its
            // canonical row) is written even while the store is torn down. The
            // merge keeps every pending row (`carryLocalRows`), so a bubble left
            // pending stayed beside its canonical row for good (the session page's
            // App Store gate r8 finding 1, the same shape here). An id lookup, so a
            // bubble that left with its conversation is a no-op.
            if let idx = messages.firstIndex(where: { $0.id == optimistic.id }) {
                messages[idx].pending = false
            }
            if drain == nil { dropKeptWords(optimistic.id, conversationID: convID, agentID: agentID) }
            rememberSentImages(text: text, datas: jpegDatas)
            // If the store went inactive meanwhile the turn is genuinely running:
            // do NOT mark it failed (that would duplicate the message on retry);
            // skip the turn's UI state, which resumeStream() rebuilds from
            // canonical history.
            guard isActive, !Task.isCancelled else {
                sending = false
                return .accepted
            }
            connection?.reportReachability(true, source: "chat-rest")
            sending = false
            // Accepted — but the user may be reading another conversation by now.
            // The turn is genuinely running over THERE, so none of the state
            // below describes what is on screen: setting `streaming` would freeze
            // the new conversation's composer with no message-end coming to
            // release it, and the watchdog would be armed against a conversation
            // nobody is watching. Report success and write nothing.
            guard stillViewing(convID) else { return .accepted }
            // The bubble is solid (above); message-start arrives on SSE shortly.
            streaming = true
            streamText = ""
            streamTextTruncated = false
            activity = nil
            watchedUserText = text
            startTurnWatchdog(conversationID: convID)
            // A repeat the server had already taken: its turn may be long over, and
            // no `message-start` is coming for it. One read now settles that instead
            // of the watchdog's 30 s of silence with the composer held. The same when
            // the conversation already showed this message's own row before the 202
            // came back: its turn can be over too (the stream beat a slow answer).
            if receipt.duplicate || sendsShownByServer.contains(optimistic.id) {
                settleRepeatedSend(conversationID: convID)
            }
            return .accepted
        } catch {
            sending = false
            // The server already shows this message's own row (by its id): it has
            // the message, so this error is about an answer that never came back,
            // not about the message. Nothing is marked failed (its bubble is gone,
            // the row stands for it), nothing is banked again, and no banner says it
            // was not sent (send-once gate r1, MEDIUM-2).
            if sendsShownByServer.contains(optimistic.id) {
                AppLog.info("chat", "a send whose answer was lost is on the server", [
                    "messageId": messageId, "conversationID": convID ?? "-",
                ])
                if drain == nil { dropKeptWords(optimistic.id, conversationID: convID, agentID: agentID) }
                return .accepted
            }
            if posted && Self.sendMayHaveArrived(error) {
                inconclusiveSends.insert(optimistic.id)
                // Should its row land, it shows the photos as an accepted one would.
                rememberSentImages(text: text, datas: jpegDatas)
            }
            // Is the failure still about the conversation on screen? If the user
            // switched away, the bubble this describes left with its conversation
            // (select clears `messages`), so an error banner and a frozen
            // composer would land on a conversation that never sent anything.
            // `markSendFailed` stays unconditional either way: it is an id lookup,
            // so it is exactly a no-op once the row is gone.
            let mine = stillViewing(convID ?? target)
            // Cancelled/suspended sends settle silently but must NOT leave a
            // forever-pending bubble: the draft is already cleared, so the
            // failed bubble (tap to retry) is the only copy of the text.
            // A cancelled or suspended send is INCONCLUSIVE: the request was on its
            // way out and nothing came back to say whether it arrived.
            if !isActive || (error as? APIError)?.isCancelled == true {
                markSendFailed(optimistic.id)
                return .failed(provenNeverArrived: false, refused: false)
            }
            if let apiError = error as? APIError, apiError.isTurnActive {
                // Another turn is running. A DRAINED entry keeps its bubble pending
                // and goes back to the front of the queue (the caller re-banks it),
                // because it already carries a promise of delivery and a turn that
                // started in the gap is not a reason to break it. An ordinary send
                // has made no such promise, so it keeps today's behaviour: the text
                // survives as a failed bubble to retry after message-end.
                if drain == nil { markSendFailed(optimistic.id) }
                guard mine else { return .turnActive }
                streaming = true
                watchedUserText = nil
                if let convID { startTurnWatchdog(conversationID: convID) }
                if drain == nil {
                    errorMessage = "The assistant is already replying. Tap the message to retry when it finishes."
                }
                return .turnActive
            }
            // KEEP the bubble, marked failed — the user's text must never
            // vanish on a network error. Tap to retry / copy / delete.
            markSendFailed(optimistic.id)
            reportIfNetwork(error)
            let neverArrived = ChatSendQueueRules.earnsAutomaticRetry(error)
            let refused = ChatSendQueueRules.isConclusiveRefusal(error)
            guard mine else { return .failed(provenNeverArrived: neverArrived, refused: refused) }
            errorMessage = error.localizedDescription
            return .failed(provenNeverArrived: neverArrived, refused: refused)
        }
    }

    /// After a POST went out, does this failure leave open that the server has the
    /// message? A cancellation (the app went to the background, a teardown), a
    /// connection lost mid-flight, a timeout, a proxy's own 502 or 504 page, or a
    /// 2xx that would not decode: yes. The server's own answer (a refusal, a 409, a
    /// 5xx with its error body) or a request that never left the device: no.
    /// Internal for WalnutTests.
    nonisolated static func sendMayHaveArrived(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError {
            return !ChatSendQueueRules.neverOpenedConnection(urlError as NSError)
        }
        guard let apiError = error as? APIError else { return false }
        switch apiError {
        case .cancelled, .badResponse:
            return true
        case .network(let underlying):
            return !ChatSendQueueRules.neverOpenedConnection(underlying as NSError)
        case .server(let status, let code, _, _, _):
            // `http_error`: a body that is not the server's envelope, so a proxy
            // in front of it answered, and a gateway error says nothing of the server.
            return code == "http_error" && (status == 502 || status == 504)
        case .unauthorized, .notConfigured, .rateLimited:
            return false
        }
    }

    /// A repeated send's turn: still running (its frames keep streaming here), or
    /// already over, which only the conversation's rows can say.
    private func settleRepeatedSend(conversationID: String) {
        trackTask { [weak self] in
            guard let self else { return }
            await self.loadMessages(conversationID)
            guard self.streaming, self.stillViewing(conversationID),
                  self.lastFetchSettledTurn == true else { return }
            AppLog.info("chat", "a repeated send's turn was already over", [
                "conversationID": conversationID,
            ])
            self.adoptLostTurnEnd()
        }
    }

    /// Remember a sent message's image bytes so the canonical server row that
    /// replaces the optimistic bubble can still show its thumbnails.
    private func rememberSentImages(text: String, datas: [Data]) {
        guard !datas.isEmpty else { return }
        sentImages.removeAll { $0.text == text }
        sentImages.append((text: text, datas: datas))
        if sentImages.count > Self.maxRememberedSentImages {
            sentImages.removeFirst(sentImages.count - Self.maxRememberedSentImages)
        }
    }

    /// Re-attach remembered image bytes to canonical user rows. Matched on text
    /// because the server assigns its own id — the optimistic `local-…` id never
    /// survives the swap.
    private nonisolated static func reattachSentImages(
        to fetched: [ChatMessage], from remembered: [(text: String, datas: [Data])]
    ) -> [ChatMessage] {
        guard !remembered.isEmpty else { return fetched }
        var out = fetched
        for index in out.indices where out[index].isUser && out[index].localImages == nil {
            let text = out[index].text
            if let match = remembered.last(where: { $0.text == text }) {
                out[index].localImages = match.datas
            }
        }
        return out
    }

    /// Sequential, budgeted, off-MainActor — see SelectedImage.buildPayloads.
    private nonisolated static func buildImagePayloads(_ datas: [Data]) async -> [ImagePayload] {
        await SelectedImage.buildPayloads(datas)
    }

    // MARK: - Failed-bubble actions

    /// Re-send a failed bubble: remove it and run the normal send flow with
    /// the same text (a fresh optimistic bubble appears immediately).
    /// Precondition-guarded — send()'s busy guard returns without appending,
    /// so removing the bubble first would LOSE the text mid-turn.
    func retry(_ message: ChatMessage) async {
        guard message.failed == true else { return }
        // Files not on the host yet: the uploads resume in this bubble, and the
        // message then goes the usual way, banked if a turn is running by then.
        if message.localFiles?.isEmpty == false {
            guard let idx = messages.firstIndex(where: { $0.id == message.id }) else { return }
            messages[idx].pending = true
            messages[idx].failed = false
            messages[idx].retryNotice = nil
            messages[idx].uploadFailedID = nil
            errorMessage = nil
            // The person's own try: the ladder starts over, and a later run puts
            // the send back to go by itself again.
            fileRetryLadder[message.id] = nil
            fileRetryTasks.removeValue(forKey: message.id)?.cancel()
            if let key = fileSendKeys[message.id] {
                PendingFileSends.markFailed(session: key, bubble: message.id, failed: false)
            }
            _ = await deliverFiles(bubbleID: message.id)
            return
        }
        guard !sending, !streaming else {
            errorMessage = "Still replying. Retry when the turn finishes."
            return
        }
        // Rebuild the attached images from the retained JPEG datas so retry
        // re-sends them (no loss); silently drop any that no longer decode.
        let images = (message.localImages ?? []).compactMap { SelectedImage(jpegData: $0) }
        // Its kept copy goes with it: the send below keeps the words again, under its new bubble.
        dropKeptWords(message.id, conversationID: localRowConversation[message.id] ?? activeID, agentID: activeAgentID)
        messages.removeAll { $0.id == message.id }
        localRowConversation[message.id] = nil
        inconclusiveSends.remove(message.id)
        // The user has taken charge of this row. If it was still a queue entry (an
        // `undecided` one, restored from a POST that died in flight), it must leave
        // the disk with the bubble, or it reappears on the next conversation switch.
        dropQueueEntry(message.id)
        errorMessage = nil
        // Under the id its first POST carried: if that one did arrive, the server
        // answers this one once instead of starting the turn again.
        await send(message.text, images: images, messageId: message.clientMessageId)
    }

    func discardFailed(_ message: ChatMessage) {
        for file in messages.first(where: { $0.id == message.id })?.localFiles ?? [] { forgetUpload(file) }
        if let key = fileSendKeys[message.id] {
            PendingFileSends.remove(session: key, bubble: message.id)
            forgetFileSend(message.id)
        } else {
            dropKeptWords(message.id, conversationID: localRowConversation[message.id] ?? activeID, agentID: activeAgentID)
        }
        messages.removeAll { $0.id == message.id }
        localRowConversation[message.id] = nil
        inconclusiveSends.remove(message.id)
        dropQueueEntry(message.id)
    }

    // MARK: - Attached files

    /// The outbox record key of the conversation on screen (`PendingFileSends.chatKey`).
    private var activeFileOutboxKey: String {
        PendingFileSends.chatKey(conversationID: activeID, agentID: activeAgentID)
    }

    /// A file send of the conversation on screen has not handed its words over
    /// yet (uploading, or waiting for its automatic retry): a message sent now
    /// goes after it, banked (`sendReportingOutcome`), in a chat that has its
    /// conversation.
    var hasFileSendAheadHere: Bool {
        let key = activeFileOutboxKey
        return fileSendsInFlight.values.contains(key)
    }

    /// A message with attached files. Each file goes up first, in chunks, through
    /// the uploads route that has no session (`UploadTarget.unbound`): it lands on
    /// the machine Walnut runs on, where the main chat's agent reads it. The
    /// message then goes the usual way naming the saved paths under the files
    /// header, in the order the person sent it: after the sends made before it,
    /// ahead of the ones made while its files went up (`handOverFileSend`).
    ///
    /// Until then the bubble is this store's own and the send is kept on disk
    /// (`PendingFileSends`), like a session's: switching chats, or the app being
    /// ended, brings it back when its chat is open again (`restoreFileSends`),
    /// going on from where its uploads stood. A failure that clears on its own
    /// (no answer, the Mac away for a moment) is retried on the session page's
    /// ladder (`SendRetryPolicy`); any other leaves the bubble failed with its
    /// files, to retry or to drop one file from (`removeFile`).
    func sendWithFiles(_ text: String, images: [SelectedImage] = [], files: [ComposerFile]) async -> SendOutcome {
        guard !files.isEmpty else { return await sendReportingOutcome(text, images: images) }
        guard isActive else { return .refusedKeepingNothing }
        // An answer to a blocked question goes to another endpoint, which takes
        // words only: the composer keeps the files for the next message.
        if pendingQuestion {
            errorMessage = "Answer the question first. Files can go in the next message."
            return .refusedKeepingNothing
        }
        var bubble = ChatMessage(
            id: "local-files-\(UUID().uuidString.lowercased())", role: "user", text: text,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
        )
        bubble.pending = true
        // The id the message itself goes out under once the files are up, on every
        // attempt of it, so a repeat is answered once (see ChatSendTransport).
        bubble.clientMessageId = SendRetryPolicy.newMessageId()
        bubble.localFiles = files
        let jpegDatas = images.map(\.jpegData)
        if !jpegDatas.isEmpty { bubble.localImages = jpegDatas }
        let key = activeFileOutboxKey
        PendingFileSends.save(outboxEntry(for: bubble, key: key), images: jpegDatas)
        adoptFileSend(bubble.id, key: key, queuedBefore: Set(
            queuedSends.filter { $0.conversationID == activeID && $0.agentID == activeAgentID }.map(\.id)))
        messages.append(bubble)
        if let activeID { localRowConversation[bubble.id] = activeID }
        // His own send: to the newest message only where he is there already (SendKeepsPlace).
        if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {
            bottomPinned = true
            scrollToBottomSignal += 1
        }
        AppLog.info("chat-upload", "send with files", ["files": String(files.count), "conversationID": activeID ?? "-"])
        return await deliverFiles(bubbleID: bubble.id)
    }

    /// The bookkeeping every file send this store knows carries, made once.
    private func adoptFileSend(_ bubbleID: String, key: String, queuedBefore: Set<String>) {
        fileSendKeys[bubbleID] = key
        if fileSendSeq[bubbleID] == nil {
            nextFileSendSeq += 1
            fileSendSeq[bubbleID] = nextFileSendSeq
        }
        if fileSendQueuedBefore[bubbleID] == nil { fileSendQueuedBefore[bubbleID] = queuedBefore }
    }

    /// A words send's kept copy goes (the server has it, or the person retried or deleted it).
    /// It is kept under its chat's key, a new chat's until its conversation is made (and moved
    /// with the new chat's file sends only when that chat was still on screen), so both are looked in.
    private func dropKeptWords(_ bubbleID: String, conversationID: String?, agentID: String) {
        PendingFileSends.remove(session: PendingFileSends.chatKey(conversationID: nil, agentID: agentID), bubble: bubbleID)
        if let conversationID {
            PendingFileSends.remove(session: PendingFileSends.chatKey(conversationID: conversationID, agentID: agentID), bubble: bubbleID)
        }
    }

    private func outboxEntry(for bubble: ChatMessage, key: String, failed: Bool = false) -> PendingFileSends.Entry {
        PendingFileSends.Entry(
            bubbleID: bubble.id, messageID: bubble.clientMessageId, sessionID: key, text: bubble.text,
            createdAt: bubble.createdAt, voice: false, files: (bubble.localFiles ?? []).map(PendingFileSends.ref),
            held: bubble.uploadHeld ?? [:], imageCount: bubble.localImages?.count ?? 0, savedAt: Date(), failed: failed
        )
    }

    /// The file sends kept for the conversation now on screen, back as bubbles
    /// (`select` empties `messages`, and an app that was ended has none). One
    /// whose delivery still runs is drawn as it goes; one that failed for good
    /// comes back failed; any other goes on by itself from where its uploads
    /// stood, its finished ones answering their path again.
    private func restoreFileSends() {
        let key = activeFileOutboxKey
        for entry in PendingFileSends.entries(session: key) where !messages.contains(where: { $0.id == entry.bubbleID })
            && !fileSendsHandingOver.contains(entry.bubbleID) {
            let kept = entry.files.map(PendingFileSends.file)
            var bubble = ChatMessage(id: entry.bubbleID, role: "user", text: entry.text,
                                     createdAt: entry.createdAt, kind: nil)
            bubble.clientMessageId = entry.messageID
            if entry.files.isEmpty {
                // Words alone (`performSend`), back as they were left and never sent again by
                // themselves: still going, it shows going; any other is the person's to retry
                // (under the same id, which the server answers once) or delete.
                // Every new chat of an agent shares one key, so words still going from a new
                // chat are drawn in no other: once they fail, the next one opened shows them.
                if wordSendsInFlight.contains(entry.bubbleID), key == PendingFileSends.chatKey(conversationID: nil, agentID: activeAgentID) { continue }
                let jpegs = PendingFileSends.images(of: entry)
                if !jpegs.isEmpty { bubble.localImages = jpegs }
                bubble.pending = wordSendsInFlight.contains(entry.bubbleID)
                bubble.failed = bubble.pending != true
                messages.append(bubble)
                if let activeID { localRowConversation[entry.bubbleID] = activeID }
                AppLog.info("chat", "kept words put back", ["key": key, "going": bubble.pending == true ? "true" : "false"])
                continue
            }
            bubble.localFiles = kept.map(\.file)
            bubble.uploadHeld = fileSendHeld[entry.bubbleID] ?? entry.held
            let jpegs = PendingFileSends.images(of: entry)
            if !jpegs.isEmpty { bubble.localImages = jpegs }
            // After a relaunch the banked sends made before this one are known by
            // their time only.
            adoptFileSend(entry.bubbleID, key: key, queuedBefore: Set(queuedSends.filter {
                $0.conversationID == activeID && $0.agentID == activeAgentID && $0.createdAt < entry.createdAt
            }.map(\.id)))
            if let activeID { localRowConversation[entry.bubbleID] = activeID }
            let running = fileDeliveriesRunning.contains(entry.bubbleID)
            let waiting = fileRetryLadder[entry.bubbleID] != nil && fileRetryTasks[entry.bubbleID] != nil
            if running || waiting {
                bubble.pending = running
                bubble.failed = !running
                if waiting, !running { bubble.retryNotice = Self.fileWaitingNotice }
                messages.append(bubble)
                fileSendsInFlight[entry.bubbleID] = key
                continue
            }
            if entry.failed || kept.contains(where: { !$0.present }) {
                // A copy that is gone (storage was cleared) is said by its retry.
                bubble.failed = true
                bubble.uploadFailedID = entry.failedFile
                messages.append(bubble)
                continue
            }
            bubble.pending = true
            messages.append(bubble)
            fileSendsInFlight[entry.bubbleID] = key
            AppLog.info("chat-upload", "file send put back", ["files": String(entry.files.count), "key": key])
            let id = entry.bubbleID
            Task { @MainActor [weak self] in _ = await self?.deliverFiles(bubbleID: id) }
        }
    }

    /// Upload the bubble's files, then hand its words over with their paths. The
    /// bubble gives way to the message's own bubble the moment the words go.
    private func deliverFiles(bubbleID: String) async -> SendOutcome {
        guard let files = messages.first(where: { $0.id == bubbleID })?.localFiles, !files.isEmpty,
              var key = fileSendKeys[bubbleID] else {
            return .refusedKeepingNothing
        }
        // One delivery of a bubble at a time; a second ask joins the first.
        guard !fileDeliveriesRunning.contains(bubbleID) else { return .started(accepted: false) }
        fileDeliveriesRunning.insert(bubbleID)
        defer { fileDeliveriesRunning.remove(bubbleID) }
        fileSendsInFlight[bubbleID] = key
        fileRetryTasks.removeValue(forKey: bubbleID)?.cancel()
        let watch = UUID()
        for file in files {
            FileSendFlights.watch(file.id, by: watch) { [weak self] held in
                self?.noteUploadHeld(file.id, bubbleID: bubbleID, held: held)
            }
        }
        defer { for file in files { FileSendFlights.unwatch(file.id, by: watch) } }
        let paths: [String]
        do {
            // A phone locked mid-upload keeps going for the time iOS gives.
            paths = try await SessionFileUploader.withBackgroundTime("chat-upload") {
                try await self.uploadedPaths(files, bubbleID: bubbleID)
            }
        } catch {
            return fileSendFailed(bubbleID, key: fileSendKeys[bubbleID] ?? key, error: error)
        }
        let whole = Dictionary(uniqueKeysWithValues: files.map { ($0.id, $0.size) })
        fileSendHeld[bubbleID] = whole
        PendingFileSends.updateHeld(session: fileSendKeys[bubbleID] ?? key, bubble: bubbleID, held: whole)
        if let idx = messages.firstIndex(where: { $0.id == bubbleID }) { messages[idx].uploadHeld = whole }
        // The file sends made before this one hand their words over first.
        await waitForEarlierFileSends(bubbleID, key: key)
        // A new chat that got its conversation meanwhile moved this send's key
        // (`moveNewChatFileSends`).
        key = fileSendKeys[bubbleID] ?? key
        guard isActive, key == activeFileOutboxKey, let idx = messages.firstIndex(where: { $0.id == bubbleID }) else {
            if key == activeFileOutboxKey, let idx = messages.firstIndex(where: { $0.id == bubbleID }) {
                // The app is in the background: the words wait, their files on the
                // host, and go when it is back (`rearmFileSends`).
                messages[idx].pending = false
                messages[idx].failed = true
                messages[idx].retryNotice = Self.fileWaitingNotice
                if fileRetryLadder[bubbleID] == nil { fileRetryLadder[bubbleID] = (attempt: 0, firstFailureAt: Date()) }
                return .started(accepted: false)
            }
            // Its chat is not on screen (another one was opened): the words wait,
            // their files on the host, and go when the chat is open again
            // (`restoreFileSends`). The kept copy holds them; nothing is lost.
            parkFileSend(bubbleID)
            AppLog.info("chat-upload", "files uploaded; the message waits for its chat", ["key": key])
            return .started(accepted: false)
        }
        // A question the agent asked meanwhile would take these words as its
        // answer: the bubble waits, its files on the host, for a retry after it.
        if pendingQuestion {
            messages[idx].pending = false
            messages[idx].failed = true
            settleFileSend(bubbleID, failedForGood: true)
            if stillViewing(localRowConversation[bubbleID] ?? activeID) {
                errorMessage = "Answer the question first, then tap the message to send it."
            }
            return .started(accepted: false)
        }
        let bubble = messages[idx]
        messages.remove(at: idx)
        let owner = localRowConversation.removeValue(forKey: bubbleID)
        // Still in flight until the words are handed over: a later file send, and
        // the banked sends made after this one, wait until then.
        fileRetryLadder[bubbleID] = nil
        // The kept copy stays until something holds the words, so they are never
        // nowhere. Marked as not sent first: if the app ends while they go, the
        // next run shows them for the person to send or delete, never sends them
        // again by itself (the server may already have them).
        PendingFileSends.markFailed(session: key, bubble: bubbleID, failed: true)
        let images = (bubble.localImages ?? []).compactMap { SelectedImage(jpegData: $0) }
        fileSendsHandingOver.insert(bubbleID)
        let outcome = await handOverFileSend(
            ComposerFile.messageText(bubble.text, files: files, paths: paths), images: images,
            messageId: bubble.clientMessageId, bubbleID: bubbleID, createdAt: bubble.createdAt, at: idx
        )
        fileSendsHandingOver.remove(bubbleID)
        // The pairing went meanwhile (`eraseLocalState`): nothing of it is kept again.
        guard let keptKey = fileSendKeys[bubbleID] else { return outcome }
        if Self.wordsHeld(after: outcome, clientMessageId: bubble.clientMessageId, bubbleID: bubbleID, in: messages) {
            // The words are an ordinary message now (the server's, the queue, or a
            // failed bubble to retry under the same id), naming the host's copies:
            // the kept copy and the phone's copies are done. A bubble drawn for
            // the kept copy meanwhile would stay pending for good: it goes too.
            messages.removeAll { $0.id == bubbleID }
            localRowConversation[bubbleID] = nil
            PendingFileSends.remove(session: keptKey, bubble: bubbleID)
            // Words that failed go on disk in its place, like any send's (`performSend`).
            if let words = messages.first(where: { $0.failed == true && $0.localFiles == nil
                && $0.clientMessageId != nil && $0.clientMessageId == bubble.clientMessageId }) {
                PendingFileSends.save(outboxEntry(for: words, key: keptKey), images: words.localImages ?? [])
            }
            for file in files { forgetUpload(file) }
            forgetFileSend(bubbleID)
            scheduleQueueDrain()
            return outcome
        }
        // Nothing holds the words but the kept copy, marked not sent above: the
        // store went away, the queue is full, or the POST failed while another
        // chat was open (its failed bubble left with that chat). With its chat on
        // screen the bubble comes back, failed with every file on the host, so its
        // retry sends at once; elsewhere its chat brings it back (`restoreFileSends`).
        if keptKey == activeFileOutboxKey {
            if let shown = messages.firstIndex(where: { $0.id == bubbleID }) {
                messages[shown].pending = false
                messages[shown].failed = true
                messages[shown].uploadHeld = whole
            } else {
                var back = bubble
                back.pending = false
                back.failed = true
                back.uploadHeld = whole
                messages.insert(back, at: min(idx, messages.count))
                if let conversation = owner ?? activeID { localRowConversation[bubbleID] = conversation }
            }
        }
        parkFileSend(bubbleID)
        return .started(accepted: false)
    }

    /// After a file send's handover, does anything but its kept copy hold the
    /// words? Banked, or taken by the server, yes. A POST that failed holds them
    /// only while its failed bubble (the same `clientMessageId`) is still on
    /// screen: a chat switch while it went took that bubble away. Internal for
    /// WalnutTests.
    static func wordsHeld(
        after outcome: SendOutcome, clientMessageId: String?, bubbleID: String, in messages: [ChatMessage]
    ) -> Bool {
        switch outcome {
        case .queued:
            return true
        case .refusedKeepingNothing:
            return false
        case .started(let accepted):
            if accepted { return true }
            guard let clientMessageId else { return false }
            return messages.contains { $0.id != bubbleID && $0.clientMessageId == clientMessageId && $0.failed == true }
        }
    }

    /// The words of a file send whose files are up, in the order they were sent:
    /// straight out when nothing is ahead of them, else banked right after the
    /// banked sends made before them, ahead of the ones made while the files
    /// went up. Not `sendReportingOutcome`: that banks every send behind
    /// whatever waits, and the words would go after messages typed later.
    private func handOverFileSend(
        _ text: String, images: [SelectedImage], messageId: String?, bubbleID: String,
        createdAt: String, at position: Int
    ) async -> SendOutcome {
        let before = fileSendQueuedBefore[bubbleID] ?? []
        let earlierWaiting = queuedSends.contains { before.contains($0.id) }
        if sending || streaming || earlierWaiting {
            let placement = QueuePlacement(after: before, createdAt: createdAt, bubbleIndex: position)
            guard let rowID = enqueue(text, images: images, messageId: messageId, placement: placement) else {
                return .refusedKeepingNothing
            }
            // A later file send goes after this one: its banked words count as
            // made before it.
            let mine = fileSendSeq[bubbleID] ?? 0
            for (other, seq) in fileSendSeq where seq > mine { fileSendQueuedBefore[other, default: []].insert(rowID) }
            return .queued
        }
        guard acceptsNewTurn else { return .refusedKeepingNothing }
        let id = UUID()
        let task = Task { @MainActor [weak self] in
            guard let self else { return SendAttempt.failed(provenNeverArrived: true, refused: false) }
            // Where the file send's bubble was, above what was banked meanwhile.
            return await self.performSend(text, images: images, messageId: messageId, insertAt: position, keep: false)
        }
        trackedSends[id] = task
        let attempt = await task.value
        trackedSends[id] = nil
        return .started(accepted: attempt == .accepted)
    }

    /// The new chat on screen got its conversation (the first send created it):
    /// the file sends it holds that have not handed their words over move to
    /// that conversation, on disk and here, so they go there instead of waiting
    /// for a new chat that is no longer on screen.
    private func moveNewChatFileSends(agentID: String, to conversationID: String) {
        let old = PendingFileSends.chatKey(conversationID: nil, agentID: agentID)
        let new = PendingFileSends.chatKey(conversationID: conversationID, agentID: agentID)
        for (bubbleID, key) in fileSendKeys where key == old {
            fileSendKeys[bubbleID] = new
            if fileSendsInFlight[bubbleID] != nil { fileSendsInFlight[bubbleID] = new }
            if messages.contains(where: { $0.id == bubbleID }) { localRowConversation[bubbleID] = conversationID }
        }
        PendingFileSends.move(from: old, to: new)
    }

    /// Waits while a file send of the same chat made before this one has not
    /// handed its words over (it uploads, or waits for its retry).
    private func waitForEarlierFileSends(_ bubbleID: String, key: String) async {
        guard let mine = fileSendSeq[bubbleID] else { return }
        // Read each time: a new chat's sends move to its conversation's key.
        while !Task.isCancelled, fileSendsInFlight.contains(where: { flight in
            flight.key != bubbleID && flight.value == (fileSendKeys[bubbleID] ?? key)
                && (fileSendSeq[flight.key] ?? 0) < mine
        }) {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    /// Does a file send not yet handed over hold `entry` back? Only one made
    /// before the entry was banked does (`fileSendQueuedBefore`).
    private func fileSendHolds(_ entry: QueuedSend) -> Bool {
        let key = PendingFileSends.chatKey(conversationID: entry.conversationID, agentID: entry.agentID)
        return fileSendsInFlight.contains { flight in
            flight.value == key && !(fileSendQueuedBefore[flight.key] ?? []).contains(entry.id)
        }
    }

    /// An attempt's upload failed. Away from the screen the send stays kept for
    /// when its chat is back; on screen, a failure that clears on its own rides
    /// the retry ladder, and any other leaves the bubble failed.
    private func fileSendFailed(_ bubbleID: String, key: String, error: Error) -> SendOutcome {
        let clears = SessionConversationStore.isCancellation(error) || SessionFileUploader.clearsOnItsOwn(error)
        AppLog.warn("chat-upload", "file upload failed", ["error": String(describing: error), "clears": String(clears)])
        guard let idx = messages.firstIndex(where: { $0.id == bubbleID }) else {
            // The bubble left with its chat: the kept copy holds the send.
            parkFileSend(bubbleID)
            if !clears { PendingFileSends.markFailed(session: key, bubble: bubbleID, failed: true) }
            return .started(accepted: false)
        }
        messages[idx].pending = false
        messages[idx].failed = true
        if clears {
            let ladder = fileRetryLadder[bubbleID] ?? (attempt: 0, firstFailureAt: Date())
            let next = ladder.attempt + 1
            if !isActive || SendRetryPolicy.shouldRetry(attempt: next, elapsed: Date().timeIntervalSince(ladder.firstFailureAt)) {
                // Still in flight: what was sent after it keeps waiting behind it.
                fileRetryLadder[bubbleID] = (attempt: next, firstFailureAt: ladder.firstFailureAt)
                messages[idx].retryNotice = Self.fileWaitingNotice
                // In the background nothing is armed: the app coming back is (`rearmFileSends`).
                if isActive { scheduleFileRetry(bubbleID, attempt: next) }
                return .started(accepted: false)
            }
        }
        messages[idx].retryNotice = nil
        settleFileSend(bubbleID, failedForGood: true)
        if stillViewing(localRowConversation[bubbleID] ?? activeID) {
            errorMessage = error.localizedDescription
        }
        return .started(accepted: false)
    }

    /// Shown under a file send that waits for its automatic retry.
    static let fileWaitingNotice = SendRetryPolicy.waitingNotice(host: "Walnut")

    private func scheduleFileRetry(_ bubbleID: String, attempt: Int) {
        let delay = SendRetryPolicy.delay(forAttempt: attempt)
        fileRetryTasks[bubbleID]?.cancel()
        fileRetryTasks[bubbleID] = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.fileRetryTasks[bubbleID] = nil
            guard self.isActive else { return }
            guard let idx = self.messages.firstIndex(where: { $0.id == bubbleID }) else {
                // Its chat was left: the kept copy brings it back, to go on then.
                self.parkFileSend(bubbleID)
                return
            }
            guard self.messages[idx].failed == true else { return }
            self.messages[idx].pending = true
            self.messages[idx].failed = false
            self.messages[idx].retryNotice = nil
            self.messages[idx].uploadFailedID = nil
            _ = await self.deliverFiles(bubbleID: bubbleID)
        }
    }

    /// The app is back: file sends that waited for it go on, the ladder starting over
    /// (time in the background says nothing about the Mac).
    private func rearmFileSends() {
        for message in messages where message.localFiles?.isEmpty == false && message.failed == true
            && fileRetryLadder[message.id] != nil && fileRetryTasks[message.id] == nil {
            fileRetryLadder[message.id] = (attempt: 1, firstFailureAt: Date())
            scheduleFileRetry(message.id, attempt: 1)
        }
    }

    /// The send stops being in flight here; its kept copy brings it back.
    private func parkFileSend(_ bubbleID: String) {
        fileSendsInFlight[bubbleID] = nil
        fileRetryLadder[bubbleID] = nil
        fileRetryTasks.removeValue(forKey: bubbleID)?.cancel()
        scheduleQueueDrain()
    }

    /// The send waits for the person: it no longer holds anything back, and a
    /// later run brings it back as not sent.
    private func settleFileSend(_ bubbleID: String, failedForGood: Bool) {
        parkFileSend(bubbleID)
        if failedForGood, let key = fileSendKeys[bubbleID] {
            PendingFileSends.markFailed(session: key, bubble: bubbleID, failed: true,
                                        file: messages.first(where: { $0.id == bubbleID })?.uploadFailedID)
        }
    }

    /// Everything this store kept about a file send that is done or dropped.
    private func forgetFileSend(_ bubbleID: String) {
        parkFileSend(bubbleID)
        fileSendKeys[bubbleID] = nil
        fileSendSeq[bubbleID] = nil
        fileSendQueuedBefore[bubbleID] = nil
        fileSendHeld[bubbleID] = nil
    }

    /// The paths of `files` on the host, in order, each uploaded from where the
    /// host's copy stands. The one that fails is marked on the bubble.
    private func uploadedPaths(_ files: [ComposerFile], bubbleID: String) async throws -> [String] {
        var paths: [String] = []
        for file in files {
            let held = messages.first(where: { $0.id == bubbleID })?.uploadHeld?[file.id]
                ?? fileSendHeld[bubbleID]?[file.id] ?? 0
            do {
                paths.append(try await FileSendFlights.resumedPath(for: file, target: .unbound, transport: uploads, held: held))
            } catch {
                if let idx = messages.firstIndex(where: { $0.id == bubbleID }) { messages[idx].uploadFailedID = file.id }
                throw error
            }
        }
        return paths
    }

    private func noteUploadHeld(_ uploadID: String, bubbleID: String, held: Int64) {
        let before = fileSendHeld[bubbleID]?[uploadID] ?? 0
        guard fileSendHeld[bubbleID]?[uploadID] != held else { return }
        fileSendHeld[bubbleID, default: [:]][uploadID] = held
        // Bytes moved: the link works again, so a long upload that drops twice
        // gets the whole retry budget after each drop, not one for all of them.
        if held > before, fileRetryLadder[bubbleID] != nil {
            fileRetryLadder[bubbleID] = (attempt: 0, firstFailureAt: Date())
        }
        if let key = fileSendKeys[bubbleID], let all = fileSendHeld[bubbleID] {
            PendingFileSends.updateHeld(session: key, bubble: bubbleID, held: all)
        }
        guard let idx = messages.firstIndex(where: { $0.id == bubbleID }),
              messages[idx].uploadHeld?[uploadID] != held else { return }
        messages[idx].uploadHeld = (messages[idx].uploadHeld ?? [:]).merging([uploadID: held]) { _, new in new }
    }

    private func forgetUpload(_ file: ComposerFile) {
        FileSendFlights.forget(file.id)
        ComposerFileStore.remove(file)
    }

    /// Drop one file from a send that has not gone (its card's Remove): its copy
    /// on the phone goes, the kept send forgets it, and the rest is sent again at
    /// once. A send left with nothing at all is discarded; one left with words or
    /// photos only goes as a plain message (`retry`).
    func removeFile(_ fileID: String, from message: ChatMessage) async {
        guard message.failed == true,
              let idx = messages.firstIndex(where: { $0.id == message.id }),
              let removal = messages[idx].removeFailedFile(fileID) else { return }
        // A recorded video goes with its stills.
        guard case .removed(let gone, let rest) = removal else {
            discardFailed(messages[idx])
            return
        }
        for file in gone {
            forgetUpload(file)
            fileSendHeld[message.id]?[file.id] = nil
        }
        if let key = fileSendKeys[message.id] {
            if rest.isEmpty {
                // Words or photos only: an ordinary failed message now.
                PendingFileSends.remove(session: key, bubble: message.id)
                forgetFileSend(message.id)
            } else {
                PendingFileSends.updateFiles(session: key, bubble: message.id, files: rest.map(PendingFileSends.ref))
            }
        }
        AppLog.info("chat-upload", "file removed from a send", ["left": String(rest.count)])
        await retry(messages[idx])
    }

    // MARK: - Send queue (mid-turn sends)

    /// The composer's ceiling row, or nil. Derived rather than latched, so it
    /// appears while a ceiling is reached (before a tap is refused) and clears
    /// itself the moment a message goes out.
    var queueFullNotice: String? {
        ChatSendQueueRules.ceilingNotice(
            queuedSends, conversationID: activeID, agentID: activeAgentID
        )
    }

    /// Is anything already waiting for the conversation on screen?
    ///
    /// The ORDERING INVARIANT, and the reason it is a property rather than a
    /// detail of the send path: while a queue exists for this conversation, a new
    /// send must join the BACK of it rather than post immediately, or a send made
    /// in the window between one turn settling and the next starting jumps the line
    /// and the agent reads the user's instructions out of order. The web console
    /// gets this for free by holding `isStreaming` true until its queue empties;
    /// asking the queue directly is the same invariant without a flag that lies.
    var hasQueuedSendsHere: Bool {
        queuedSends.contains {
            $0.status != .undecided && $0.conversationID == activeID
                && $0.agentID == activeAgentID
        }
    }

    /// Where a file send's words go in the queue (`handOverFileSend`): right
    /// after the banked sends made before it (`after`), with its own time, and
    /// its bubble where the file send's bubble was.
    private struct QueuePlacement {
        let after: Set<String>
        let createdAt: String
        let bubbleIndex: Int
    }

    /// Bank a message behind the running turn. Returns false only when nothing
    /// kept it, which is the answer a caller holding the only copy of the text
    /// acts on (see `SendOutcome.keptTheWords`).
    private func enqueue(_ text: String, images: [SelectedImage], messageId: String? = nil) -> Bool {
        enqueue(text, images: images, messageId: messageId, placement: nil) != nil
    }

    /// `enqueue`, at the end of the queue or where `placement` says; the banked
    /// row's id, nil when nothing kept the words.
    private func enqueue(
        _ text: String, images: [SelectedImage], messageId: String?, placement: QueuePlacement?
    ) -> String? {
        let jpegDatas = images.map(\.jpegData)
        guard ChatSendQueueRules.hasContent(text: text, images: jpegDatas) else { return nil }
        let bytes = jpegDatas.reduce(0) { $0 + $1.count }
        if let refusal = ChatSendQueueRules.refusal(
            toEnqueueInto: queuedSends, conversationID: activeID,
            agentID: activeAgentID, newBytes: bytes
        ) {
            AppLog.info("chat", "send refused rather than banked", [
                "reason": String(describing: refusal),
                "conversationID": activeID ?? "-", "queued": "\(queuedSends.count)",
            ])
            return nil
        }
        guard let conversationID = activeID else { return nil }
        let rowID = "queued-\(UUID().uuidString)"
        let createdAt = placement?.createdAt ?? ISO8601DateFormatter().string(from: AppClock.now())
        let entry = QueuedSend(
            id: rowID, conversationID: conversationID, agentID: activeAgentID,
            text: text, images: jpegDatas, createdAt: createdAt, messageId: messageId
        )
        // DISK FIRST. The composer clears its draft on the strength of this answer,
        // so "banked" has to mean the words are somewhere that survives a kill. A
        // write that did not land is a refusal, and the composer puts the text back.
        var queue = queuedSends
        if let placement {
            queue.insert(entry, at: queue.lastIndex(where: { placement.after.contains($0.id) }).map { $0 + 1 } ?? 0)
        } else {
            queue.append(entry)
        }
        guard setQueue(queue) else {
            AppLog.error("chat", "refused a send because it could not be persisted", [
                "conversationID": conversationID,
            ])
            return nil
        }
        if let placement {
            messages.insert(bubble(for: entry), at: min(placement.bubbleIndex, messages.count))
        } else {
            messages.append(bubble(for: entry))
        }
        localRowConversation[rowID] = conversationID
        // His own send goes to the newest message only where he is there already, with the
        // experiment on (SendKeepsPlace); off, every send re-pins, as before.
        if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {
            bottomPinned = true
            if isActive { scrollToBottomSignal += 1 }
        }
        return rowID
    }

    /// The optimistic bubble for a banked message: the SAME shape `performSend`
    /// appends, so nothing downstream has to know the difference. It keeps the id
    /// it was created with all the way through delivery, so a message can never be
    /// on screen twice.
    ///
    /// `localImages` here is NOT a second copy of the photo. `Data` is
    /// copy-on-write, so this array and the queue entry's reference the same bytes.
    private func bubble(for entry: QueuedSend) -> ChatMessage {
        var bubble = ChatMessage(
            id: entry.id, role: "user", text: entry.text,
            createdAt: entry.createdAt, kind: nil
        )
        // An `undecided` entry is one whose POST was in flight when the process
        // died: it renders as the retryable failed bubble, never as a promise.
        if entry.status == .undecided {
            bubble.failed = true
            // Its POST was out when the process died: the server may have it.
            inconclusiveSends.insert(entry.id)
        } else {
            bubble.pending = true
        }
        bubble.clientMessageId = entry.postedMessageId
        if !entry.images.isEmpty { bubble.localImages = entry.images }
        return bubble
    }

    /// The ONE writer. Keeps the status mirror and the disk copy in step, and
    /// reports whether the DISK copy landed — the callers that are about to stop
    /// holding the words elsewhere check it.
    @discardableResult
    private func setQueue(_ queue: [QueuedSend]) -> Bool {
        let landed = ChatSendQueueStore.persist(queue, previous: queuedSends)
        queuedSends = queue
        queuedRowStates = Dictionary(uniqueKeysWithValues: queue.map { ($0.id, $0.status) })
        return landed
    }

    /// Take a banked message back.
    ///
    /// Only a `pending` entry: once a POST is out the server may already have the
    /// message, so there is nothing here that could take it back. The control is
    /// removed from the row at the same moment (`queuedRowStates` drives the badge),
    /// because a Withdraw button that silently does nothing is worse than no button.
    func withdrawQueued(_ rowID: String) {
        if queuedRowStates[rowID] == nil, let messageID = joinedBubbles[rowID] {
            withdrawJoined(messageID)
            return
        }
        guard queuedRowStates[rowID] == .pending else { return }
        setQueue(queuedSends.filter { $0.id != rowID })
        messages.removeAll { $0.id == rowID }
        localRowConversation[rowID] = nil
    }

    /// Forget a queue entry whose bubble the user has taken charge of (a retry, a
    /// discard). Without this an `undecided` row would come back on the next
    /// conversation switch, after the user had already dealt with it.
    private func dropQueueEntry(_ rowID: String) {
        guard queuedRowStates[rowID] != nil else { return }
        setQueue(queuedSends.filter { $0.id != rowID })
    }

    /// Re-materialise the bubbles for a conversation's banked messages.
    ///
    /// `select` empties `messages`, and a restored queue has no bubbles at all, so
    /// the rows are DERIVED from the queue rather than being the thing that
    /// survives. The queue is the record; the bubble is a picture of it.
    private func restoreQueuedBubbles(for conversationID: String?) {
        guard let conversationID else { return }
        for entry in queuedSends where entry.conversationID == conversationID
            && entry.agentID == activeAgentID {
            // Idempotent: the launch path and a conversation switch can both ask,
            // and a second bubble for one entry would be the same words twice.
            guard !messages.contains(where: { $0.id == entry.id }) else { continue }
            messages.append(bubble(for: entry))
            localRowConversation[entry.id] = entry.conversationID
        }
    }

    /// Adopt a queue persisted by an earlier run. Separate from the disk read so a
    /// test can hand over a queue without depending on cache timing.
    func adoptQueuedSends(_ restored: [QueuedSend]) {
        guard !restored.isEmpty || !queuedSends.isEmpty else { return }
        setQueue(ChatSendQueueRules.restored(restored))
        restoreQueuedBubbles(for: activeID)
    }

    private func restoreQueuedSendsFromDisk() async {
        guard queuedSends.isEmpty else { return }
        let restored = await ChatSendQueueStore.restore()
        guard !restored.isEmpty, isActive else { return }
        AppLog.info("chat", "restored banked sends", [
            "count": "\(restored.count)",
            "undecided": "\(restored.filter { $0.status == .processing }.count)",
        ])
        adoptQueuedSends(restored)
    }

    /// Drop banked messages whose conversation the server no longer lists.
    ///
    /// Only ever called with a list that LANDED (see `refreshConversations`): an
    /// empty set from a failed read means "we could not ask", and acting on it
    /// would delete the user's words on an offline launch. Internal rather than
    /// private so WalnutTests drive the real prune instead of a copy of it.
    func pruneQueue(against fetched: [ConversationSummary]) {
        guard !queuedSends.isEmpty else { return }
        let pruned = ChatSendQueueRules.pruned(
            queuedSends, listedConversations: Set(fetched.map(\.id)),
            agentID: activeAgentID,
            listWasTruncated: fetched.count >= Self.conversationListLimit
        )
        guard pruned.count != queuedSends.count else { return }
        let dropped = Set(queuedSends.map(\.id)).subtracting(pruned.map(\.id))
        AppLog.info("chat", "dropped banked sends for conversations that are gone", [
            "count": "\(dropped.count)",
        ])
        setQueue(pruned)
        messages.removeAll { dropped.contains($0.id) }
        for id in dropped { localRowConversation[id] = nil }
    }

    /// Start a drain if this is a moment one belongs in.
    ///
    /// Called explicitly from every path that can END a turn or RESTORE the app's
    /// ability to talk to the server; the `didSet` on `streaming` is only a net for
    /// a future site that forgets (see that property's comment).
    ///
    /// Each guard is a state some caller really is in: teardown (`closeStream`
    /// clears `isActive` first, which is what makes it distinguishable), a POST
    /// still in flight, a turn still running, a conversation with nothing banked,
    /// and OFFLINE — draining with no network turns ten banked messages into ten
    /// red bubbles in a tight loop, which is the queue destroying exactly what it
    /// exists to protect.
    private func scheduleQueueDrain() {
        guard isActive, !sending, !streaming, !queuedSends.isEmpty else { return }
        guard joinsOutHere == 0 else { return }
        guard connection?.online != false else { return }
        guard let next = ChatSendQueueRules.nextDeliverable(
            queuedSends, conversationID: activeID, agentID: activeAgentID
        ), !fileSendHolds(queuedSends[next]) else { return }
        guard queueDrainTask == nil else { return }
        queueDrainTask = Task { @MainActor [weak self] in
            await self?.drainQueue()
            self?.queueDrainTask = nil
        }
    }

    /// Deliver banked messages, one at a time, each as an ordinary new turn. The
    /// server contract is untouched: nothing here batches, merges, or interleaves.
    ///
    /// STOPS ON THE FIRST FAILURE. Marching on turned one network blip into a wall
    /// of red bubbles; the entries left behind keep their promise instead, and the
    /// next settle, reconnect or foreground tries again.
    private func drainQueue() async {
        while true {
            guard isActive, !sending, !streaming, !Task.isCancelled else { return }
            guard joinsOutHere == 0 else { return }
            guard connection?.online != false else { return }
            guard let index = ChatSendQueueRules.nextDeliverable(
                queuedSends, conversationID: activeID, agentID: activeAgentID
            ) else { return }
            let entry = queuedSends[index]
            // Made after a message whose files still go up: it goes after that one
            // (`handOverFileSend`, which drains again once the words are out).
            guard !fileSendHolds(entry) else { return }
            // `processing`, ON DISK, before the POST goes out. Removing it here (the
            // first cut did) opens a window where a kill leaves the words in no
            // queue, no cache and possibly no server: the pending bubble is never
            // persisted, because the message cache only holds server rows.
            var marked = queuedSends
            marked[index] = entry.with(status: .processing)
            setQueue(marked)
            let images = entry.images.compactMap { SelectedImage(jpegData: $0) }
            let attempt = await performSend(
                entry.text, images: images,
                drain: DrainContext(rowID: entry.id, messageId: entry.postedMessageId)
            )
            switch attempt {
            case .accepted:
                // Known landed: only now may it leave the disk.
                dropQueueEntry(entry.id)
                continue
            case .turnActive:
                // A turn started between the settle and the POST. That answer PROVES
                // the message was refused, so it goes back to the front of the queue
                // rather than becoming a failure the user has to notice.
                requeueAtFront(entry)
                return
            case .failed(let provenNeverArrived, let refused):
                let reBanked = settleFailedDrain(entry, provenNeverArrived: provenNeverArrived)
                // Stop on a failure that says something about the NETWORK or the
                // server (re-banked, or an inconclusive outcome): the next entry would
                // meet the same fate, and ten of those is a wall of red. A refusal is
                // about this one message, and the entry behind it is a different
                // message, so that one still gets its turn.
                if reBanked || !refused { return }
                continue
            }
        }
    }

    /// A drained POST failed. Decide between the two honest outcomes, and report
    /// which: true when the entry went back to the queue.
    ///
    /// The rule is `ChatSendQueueRules.earnsAutomaticRetry`: this endpoint takes no
    /// client-minted message id, so an automatic re-send of a request that MIGHT
    /// have arrived can hand the agent the same instruction twice, and a re-send of
    /// one the server already REFUSED just earns the same refusal while blocking
    /// the queue behind it. Only a failure that proves nothing arrived AND that a
    /// later identical attempt can clear buys another automatic attempt; anything
    /// else becomes the retryable failed bubble a human decides about.
    @discardableResult
    private func settleFailedDrain(_ entry: QueuedSend, provenNeverArrived: Bool) -> Bool {
        // THE BUBBLE, NOT THE CONVERSATION, is the question. `markSendFailed` is an
        // id lookup, so it is a silent no-op once the row is gone — and the row can
        // be gone while the conversation is back on screen (switch to B, switch back
        // to A: `restoreQueuedBubbles` cannot rebuild a row whose entry has left the
        // queue). Asking whether the row is actually there is the only judge that
        // does not lose the words to a proxy.
        let bubbleSurvived = messages.contains { $0.id == entry.id }
        if provenNeverArrived || !bubbleSurvived {
            AppLog.info("chat", "re-banked a drained send", [
                "reason": provenNeverArrived ? "never-arrived" : "bubble-gone",
                "conversationID": entry.conversationID,
            ])
            requeueAtFront(entry)
            return true
        }
        // Inconclusive or refused, and the row is on screen: leave it as the failed
        // bubble `performSend` already made, and take the entry off the disk so
        // nothing automatic can send it a second time.
        dropQueueEntry(entry.id)
        return false
    }

    private func requeueAtFront(_ entry: QueuedSend) {
        let others = queuedSends.filter { $0.id != entry.id }
        setQueue([entry.with(status: .pending)] + others)
        // The row may have been rebuilt or removed while the POST was out; either
        // way it must read as banked again, not as failed.
        if let idx = messages.firstIndex(where: { $0.id == entry.id }) {
            messages[idx].failed = false
            messages[idx].pending = true
        } else if entry.conversationID == activeID, entry.agentID == activeAgentID {
            messages.append(bubble(for: entry.with(status: .pending)))
            localRowConversation[entry.id] = entry.conversationID
        }
    }

    /// Test seam: await whatever drain the last trigger started. Production code
    /// never needs this — the drain is fire-and-forget.
    func awaitQueueDrainForTesting() async {
        await queueDrainTask?.value
    }

    // MARK: - Sends into the running turn (ChatLaneJoin.swift)

    /// Each bubble's state for the timeline: a banked row's own, else the lane's for a
    /// message sent into the turn.
    var bubbleSendStates: [String: QueuedSend.Status] {
        ChatLaneJoinRules.bubbleStates(
            banked: queuedRowStates, lane: laneQueue?.sendStates ?? [:], joined: joinedBubbles
        )
    }

    /// Sends into a turn still on their way in the conversation on screen.
    private var joinsOutHere: Int { activeID.map { joinsOut[$0] ?? 0 } ?? 0 }

    /// The conversation on screen changed: the lane line followed is not this one's.
    private func forgetLane() {
        laneFollow?.cancel()
        laneFollow = nil
        laneQueue?.stop()
        laneQueue = nil
        joinedBubbles.removeAll()
    }

    /// Send these words into the running turn: their bubble at once, then the send,
    /// after any earlier one into it.
    private func joinRunningTurn(_ text: String, images: [SelectedImage], messageId: String?) -> SendOutcome {
        guard let conversationID = activeID else { return .refusedKeepingNothing }
        guard ChatSendQueueRules.hasContent(text: text, images: []) else { return .refusedKeepingNothing }
        let messageId = messageId ?? SendRetryPolicy.newMessageId()
        var bubble = ChatMessage(
            id: "local-\(UUID().uuidString)", role: "user", text: text,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
        )
        bubble.pending = true
        bubble.clientMessageId = messageId
        messages.append(bubble)
        localRowConversation[bubble.id] = conversationID
        joinsOut[conversationID, default: 0] += 1
        // His own send goes to the newest message only where he is there already, with the
        // experiment on (SendKeepsPlace); off, every send re-pins, as before.
        if SendKeepsPlace.goesToEnd(pinned: bottomPinned, gap: endGap) {
            bottomPinned = true
            if isActive { scrollToBottomSignal += 1 }
        }
        let send = JoinedSend(
            bubbleID: bubble.id, text: text, messageId: messageId,
            conversationID: conversationID, agentID: activeAgentID, createdAt: bubble.createdAt
        )
        let previous = joinChain
        joinChain = Task { @MainActor [weak self] in
            await previous?.value
            await self?.deliverJoin(send)
        }
        return .queued
    }

    private struct JoinedSend {
        let bubbleID: String
        let text: String
        let messageId: String
        let conversationID: String
        let agentID: String
        let createdAt: String
    }

    /// Deliver one send into the turn. Whatever happens, the words stay somewhere: in
    /// the turn, in a turn of their own, back in the line here (the turn could not
    /// take them, or nothing reached the server), or a failed bubble to retry (the
    /// server may have them; a retry under the same id is answered once).
    private func deliverJoin(_ send: JoinedSend) async {
        defer {
            let left = max(0, (joinsOut[send.conversationID] ?? 0) - 1)
            joinsOut[send.conversationID] = left == 0 ? nil : left
            if left == 0 { scheduleQueueDrain() }
        }
        // An earlier one went back in the line here: this one waits behind it.
        if queuedSends.contains(where: {
            $0.conversationID == send.conversationID && $0.agentID == send.agentID && $0.status != .undecided
        }) {
            bankJoin(send)
            return
        }
        do {
            let receipt = try await sendTransport.joinMessage(
                conversationID: send.conversationID, agentID: send.agentID, text: send.text,
                messageId: send.messageId
            )
            if let idx = messages.firstIndex(where: { $0.id == send.bubbleID }) { messages[idx].pending = false }
            connection?.reportReachability(true, source: "chat-rest")
            if receipt.joined {
                AppLog.info("chat", "a message went into the running turn", [
                    "conversationID": send.conversationID, "messageId": send.messageId,
                ])
                if let laneID = receipt.sessionId, !laneID.isEmpty, stillViewing(send.conversationID) {
                    joinedBubbles[send.bubbleID] = send.messageId
                    followLane(laneID).watch(send.messageId)
                }
            } else {
                // The turn had just ended: the message started the next one.
                adoptJoinAsTurn(send, receipt: receipt)
            }
        } catch {
            if ChatLaneJoinRules.keepsForAfterTheTurn(error) || ChatSendQueueRules.earnsAutomaticRetry(error) {
                bankJoin(send)
                return
            }
            if Self.sendMayHaveArrived(error) { inconclusiveSends.insert(send.bubbleID) }
            markSendFailed(send.bubbleID)
            reportIfNetwork(error)
            if stillViewing(send.conversationID) { errorMessage = error.localizedDescription }
        }
    }

    /// A send into the turn that the server ran as a turn of its own (the turn it was
    /// meant for had ended): the screen follows that turn as it does any send's.
    private func adoptJoinAsTurn(_ send: JoinedSend, receipt: ChatJoinReceipt) {
        guard isActive, stillViewing(send.conversationID), !streaming else { return }
        streaming = true
        streamText = ""
        streamTextTruncated = false
        activity = nil
        watchedUserText = send.text
        startTurnWatchdog(conversationID: send.conversationID)
        if receipt.duplicate { settleRepeatedSend(conversationID: send.conversationID) }
    }

    /// The words go back in the line here, in their bubble's place and ahead of every
    /// send made after them, and go out as a turn of their own once the running one
    /// is over.
    private func bankJoin(_ send: JoinedSend) {
        joinedBubbles[send.bubbleID] = nil
        let entry = QueuedSend(
            id: "queued-\(UUID().uuidString)", conversationID: send.conversationID, agentID: send.agentID,
            text: send.text, images: [], createdAt: send.createdAt, messageId: send.messageId
        )
        // Where its bubble stands: entries whose bubbles stand below it were sent after it.
        let position = messages.firstIndex(where: { $0.id == send.bubbleID }) ?? Int.max
        let shown = Dictionary(messages.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        let queue = ChatLaneJoinRules.inserting(entry, into: queuedSends) { (shown[$0.id] ?? Int.max) > position }
        guard setQueue(queue) else {
            markSendFailed(send.bubbleID)
            return
        }
        AppLog.info("chat", "a send into the running turn waits for the turn to end", [
            "conversationID": send.conversationID,
        ])
        guard let idx = messages.firstIndex(where: { $0.id == send.bubbleID }) else { return }
        messages[idx] = bubble(for: entry)
        localRowConversation[send.bubbleID] = nil
        localRowConversation[entry.id] = send.conversationID
    }

    /// Read the lane's line while a send into it is followed, until each has shown
    /// Delivered: fast at first, slower after `laneFollowLimit`, and never given up while
    /// a bubble still reads Queued (`laneFollowDelay`).
    private func followLane(_ laneID: String) -> SessionQueueModel {
        let queue: SessionQueueModel
        if let current = laneQueue, current.sessionId == laneID {
            queue = current
        } else {
            laneFollow?.cancel()
            laneFollow = nil
            laneQueue?.stop()
            queue = laneQueueMaker(laneID)
            queue.onWithdrawn = { [weak self] messageID in self?.joinedWithdrawn(messageID) }
            laneQueue = queue
        }
        if laneFollow == nil { startLaneFollow(readFirst: false) }
        return queue
    }

    /// The follow loop. `readFirst`: the line is read at once (the screen is back, and what
    /// it last read may be long gone).
    private func startLaneFollow(readFirst: Bool) {
        laneFollow?.cancel()
        laneFollow = Task { @MainActor [weak self] in
            let began = Date()
            var wait = !readFirst
            while !Task.isCancelled {
                if wait { try? await Task.sleep(for: Self.laneFollowDelay(elapsed: Date().timeIntervalSince(began))) }
                wait = true
                guard let self, let queue = self.laneQueue, !Task.isCancelled else { return }
                if queue.sendStates.isEmpty { break }
                await queue.refresh()
            }
            guard !Task.isCancelled else { return }
            self?.laneFollow = nil
        }
    }

    /// The screen is back: a send still followed is read again now, and followed on. Its
    /// follow stopped when the screen went away (`closeStream`), and nothing else reads the line.
    private func resumeLaneFollow() {
        guard laneFollow == nil, let queue = laneQueue, !queue.sendStates.isEmpty else { return }
        startLaneFollow(readFirst: true)
    }

    /// Take back a message sent into the turn that is still waiting to go in.
    private func withdrawJoined(_ messageID: String) {
        guard let queue = laneQueue, queue.sendStates[messageID] == .pending else { return }
        Task { @MainActor in
            if !queue.rows.contains(where: { $0.id == messageID }) { await queue.refresh() }
            if let row = queue.rows.first(where: { $0.id == messageID }) { await queue.withdraw(row) }
        }
    }

    private func joinedWithdrawn(_ messageID: String) {
        let gone = joinedBubbles.filter { $0.value == messageID }.map(\.key)
        for id in gone {
            joinedBubbles[id] = nil
            messages.removeAll { $0.id == id }
            localRowConversation[id] = nil
        }
    }

    /// Test seam: await the last send into a turn.
    func awaitLaneJoinsForTesting() async {
        await joinChain?.value
    }

    // MARK: - SSE

    func connectStream() {
        guard isActive else { return }
        sse?.stop()
        sse = nil
        guard let convID = activeID,
              let base = AppConfig.serverURL,
              let token = AppConfig.token,
              let url = URL(string: "\(base.absoluteString)/api/v1/conversations/\(convID)/stream?agentId=\(activeAgentID)")
        else { return }

        sse = SSEClient(
            url: url,
            token: token,
            onEvent: { [weak self] event in
                Task { @MainActor in
                    self?.handle(event, conversationID: convID)
                }
            },
            onConnectionChange: { [weak self] ok in
                Task { @MainActor in
                    // SSE churn is diagnostic only; ConnectionStore never counts
                    // it toward the REST transport failure gate.
                    self?.connection?.reportReachability(ok, source: "chat-sse")
                    if ok { self?.streamConnects &+= 1 }
                }
            }
        )
        sse?.start()
        // A reconnect is the other moment the app can talk again after not being
        // able to (offline, a dropped stream), and the drain refuses to run offline.
        scheduleQueueDrain()
    }

    func closeStream() {
        isActive = false
        // Armed again when the app is back (`rearmFileSends`).
        for task in fileRetryTasks.values { task.cancel() }
        fileRetryTasks.removeAll()
        sse?.stop()
        sse = nil
        turnWatchdog?.cancel()
        turnWatchdog = nil
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        pendingDelta = ""
        cancelTrackedTasks()
        sending = false
        streaming = false
        clearLiveThinking()
        activity = nil
        forgetLiveTurn()
        // The lane line is read only while the screen shows it; a send into the turn
        // still on its way finishes on its own, and a followed one is read again when the
        // screen is back (`resumeLaneFollow`). A read already on its way is dropped too.
        laneFollow?.cancel()
        laneFollow = nil
        laneQueue?.stopReading()
    }

    private func resumeStream() {
        guard !isActive else { return }
        isActive = true
        connectStream()
        if cacheRead {
            // The launch went to the background before its server part ran: it opens the chat the
            // user left and reads the lists now.
            trackTask { [weak self] in await self?.refreshAfterLaunch() }
        } else if let id = activeID {
            trackTask { [weak self] in await self?.loadMessages(id) }
        }
        resumeLaneFollow()
        // Nothing here assigns `streaming`, so a message banked mid-turn and left
        // while the turn ended off-screen has no flag transition to ride: the badge
        // kept promising "delivers when the current reply finishes" with no reply to
        // finish. `connectStream()` above is what delivers it (it drains on every
        // reconnect, this one included); the refetch then settles `streaming` from
        // canonical history as the second trigger.
    }

    private struct DeltaPayload: Codable { let delta: String }
    /// `answeredBy` / `engine` are additive: `"cloud"` when the cloud companion
    /// computed the reply itself, and `walnut-agent-fallback` as the engine of an
    /// older replica answering with its built-in agent (see CloudAnswerMarks).
    private struct EndPayload: Codable {
        let turnId: String
        let fullText: String
        let answeredBy: String?
        let engine: String?
    }
    private struct ErrorPayload: Codable { let message: String }

    /// Equality-gated writes for the per-SSE-event flags — same fix as
    /// SessionConversationStore.setStreaming/setActivity (build-36 field
    /// freeze): @Observable has no same-value suppression, and the Personal AI
    /// stream repeats `thinking` at whatever rate the agent emits, so an
    /// unconditional `activity = "Thinking"` invalidates every body that
    /// reads it (ChatView reads `streaming` in its ScrollView body) at
    /// event rate. Route ALL streaming/activity writes through these.
    private func setStreaming(_ value: Bool) {
        if streaming != value { streaming = value }
    }

    private func setActivity(_ value: String?) {
        if activity != value { activity = value }
    }

    /// Mirror the shared handler's tool list onto the observed field.
    /// Equality-gated for exactly the reason `setActivity` is: this runs per SSE
    /// event and @Observable has no same-value suppression.
    private func setLiveTools(_ tools: [LiveToolCall]) {
        if liveTools != tools { liveTools = tools }
    }

    /// Test seam: WalnutTests drives the REAL handler (it is private because
    /// its guard needs activeID; tests set that up first). Production code
    /// must keep calling `handle` via the SSE callback only.
    func handleForTesting(_ event: SSEEvent, conversationID: String) {
        handle(event, conversationID: conversationID)
    }

    /// Test seam: the state a real send leaves behind for the watchdog. Private
    /// in production because only the send path may claim a turn; a test staging
    /// a mid-turn refetch needs the same starting point.
    func setWatchedUserTextForTesting(_ text: String?) {
        watchedUserText = text
    }

    private func handle(_ event: SSEEvent, conversationID: String) {
        // Same apply-time rule as every fetch: an event is dispatched onto the
        // MainActor from the SSE callback, so a switch can land in between.
        guard stillViewing(conversationID) else { return }
        lastSSEEventAt = Date()
        let data = Data(event.data.utf8)
        // The three arms both live streams share. `impliesStreaming` is
        // deliberately IGNORED here: the Personal AI chat has never taken a
        // tool/thinking event as proof a turn of its own is running (only
        // message-start and queued do that), and adopting the session store's
        // policy would freeze this composer on somebody else's turn.
        if let handled = LiveStreamEvents.apply(event: event.event, data: data, to: &live) {
            setActivity(live.activityLabel)
            setLiveTools(live.tools)
            if handled.needsFlush { scheduleLiveFlush() }
            // The agent is now blocked on a structured question — surface the
            // answer card. (The stream carries only the tool name; the question
            // text/options are not on the v1 wire.)
            if handled.toolName == "user_ask" { pendingQuestion = true }
            return
        }
        if routeTurnFrame(event.event, data: data, conversationID: conversationID) { return }
        switch event.event {
        case "message-start":
            setStreaming(true)
            streamText = ""
            streamTextTruncated = false
            pendingDelta = ""
            clearLiveThinking()
            setActivity(nil)
        case "text-delta":
            if let payload = try? JSONDecoder().decode(DeltaPayload.self, from: data) {
                appendDelta(payload.delta)
            }
        case "queued":
            // Another turn holds the agent right now — the wait before
            // message-start is expected, not a stall. Tell the user.
            setStreaming(true)
            setActivity("Waiting for another task")
        case "message-end":
            let payload = try? JSONDecoder().decode(EndPayload.self, from: data)
            flushPendingDelta() // the streamText fallback must include the tail
            flushLiveThinking() // …and the reasoning row must show its last delta
            // A truncated streamText lost the reply's head — as a provisional
            // bubble it would render a mid-sentence fragment. Skip it and let
            // loadMessages paint the canonical row (fullText, when present,
            // is server-authoritative and unaffected).
            let fallback = streamTextTruncated ? "" : streamText
            finalizeTurn(
                conversationID: conversationID, fullText: payload?.fullText ?? fallback,
                answeredOnCloud: CloudAnswerMarks.frameSaysCloud(
                    answeredBy: payload?.answeredBy, engine: payload?.engine
                )
            )
        case "error":
            let payload = try? JSONDecoder().decode(ErrorPayload.self, from: data)
            AppLog.error("chat", "turn failed", ["message": payload?.message ?? "?"])
            streaming = false
            activity = nil
            pendingQuestion = false
            errorMessage = Self.readableTurnError(payload?.message)
            scheduleQueueDrain()
        default:
            break
        }
    }

    /// Turn out a human-readable banner for a provider rejection. A raw
    /// `400 messages.62.content.3.image.source.base64.data: …` string tells the
    /// user nothing and, worse, hides the fact that it is an ATTACHMENT problem
    /// they can act on. The server now clamps image dimensions on both ingest
    /// and replay, so this path should be unreachable for new uploads; the
    /// friendly text exists for old servers / other provider image rejections.
    static func readableTurnError(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "The turn failed." }
        let lower = raw.lowercased()
        if lower.contains("image") && (lower.contains("dimension") || lower.contains("exceed") || lower.contains("too large")) {
            return "An attached image was rejected by the model (too large). Update the server so it downscales attachments, then try again."
        }
        return raw
    }

    // MARK: - Turn-aware frames (a stalled turn's late answer)

    /// The turn the live region is streaming, from its `message-start`. Only a
    /// start proves which turn is live: a send's own turn id is not compared,
    /// so an end that names a turn nobody started still ends the turn on screen
    /// (the server starts a turn sent after a stall before the stalled turn's
    /// late end can arrive).
    @ObservationIgnored private var liveTurnID: String?
    /// The stall notice on screen, and the turn it is about.
    @ObservationIgnored private var stallNotice: (turnID: String, text: String)?

    /// No turn is live any more (it ended, stopped, or the stream closed). The
    /// stall notice is kept: its turn's answer can still arrive, on replay too.
    private func forgetLiveTurn() {
        liveTurnID = nil
    }

    /// The fields the turn-aware frames carry. All optional: `error` names its
    /// turn only on newer servers, and a frame with no turn to compare keeps its
    /// old meaning.
    private struct TurnFrame: Decodable {
        let turnId: String?
        let fullText: String?
        let message: String?
        let laneStillRunning: Bool?
    }

    /// Frames that name their turn, read against the turn on screen. True when
    /// the frame was handled here; false leaves it to the ordinary arms.
    ///
    /// A turn can stall while its lane keeps running (docs/reference/api-v1.md,
    /// "A turn that stalls"): an `error` with `laneStillRunning: true` is a notice,
    /// the next message may be sent, and the stalled turn's answer can land much
    /// later as `message-late` then `message-end`, while that next turn streams.
    /// The server then sends the streaming turn's `message-start` again. Read
    /// without turn ids, the late end finalized the streaming turn, the repeated
    /// start wiped its text, and the notice stayed up after the answer came.
    private func routeTurnFrame(_ name: String, data: Data, conversationID: String) -> Bool {
        guard name == "message-start" || name == "message-end" || name == "message-late" || name == "error"
        else { return false }
        let frame = try? JSONDecoder().decode(TurnFrame.self, from: data)
        let turnID = frame?.turnId
        switch name {
        case "message-start":
            // The turn already streaming, started again: the same turn, so its
            // text, reasoning and tools stay. The start does end its wait: the
            // server queued it behind the stalled turn and starts it again once
            // that turn's answer is in, so "Waiting for another task" goes, and
            // the row says what the stream says (a running tool, else Thinking),
            // as at an ordinary start.
            if let turnID, turnID == liveTurnID, streaming {
                setActivity(live.activityLabel)
                return true
            }
            liveTurnID = turnID
            return false
        case "message-late":
            // Always followed by the ordinary `message-end`, which lands the answer.
            if let turnID { retractStallNotice(for: turnID) }
            return true
        case "message-end":
            if let turnID { retractStallNotice(for: turnID) }
            if let turnID, let live = liveTurnID, turnID != live, streaming {
                landLateAnswer(frame?.fullText ?? "", turnID: turnID, conversationID: conversationID)
                return true
            }
            liveTurnID = nil
            return false
        default: // "error"
            guard frame?.laneStillRunning == true else {
                liveTurnID = nil
                return false
            }
            noteStalledTurn(turnID, message: frame?.message)
            return true
        }
    }

    /// A turn that went quiet while its lane still runs: not a failed turn. The
    /// composer takes the next message (it waits for this turn on the lane), and
    /// the notice stays until this turn's answer lands.
    private func noteStalledTurn(_ turnID: String?, message: String?) {
        AppLog.info("chat", "turn stalled, its lane is still running", ["turnId": turnID ?? "-"])
        if turnID == nil || liveTurnID == nil || turnID == liveTurnID {
            setStreaming(false)
            setActivity(nil)
            pendingQuestion = false
            liveTurnID = nil
        }
        let text = Self.readableTurnError(message)
        errorMessage = text
        stallNotice = turnID.map { ($0, text) }
        scheduleQueueDrain()
    }

    private func retractStallNotice(for turnID: String) {
        guard let notice = stallNotice, notice.turnID == turnID else { return }
        stallNotice = nil
        if errorMessage == notice.text { errorMessage = nil }
    }

    /// The id prefix of a late answer's local row (see `landLateAnswer`).
    nonisolated static let lateAnswerPrefix = "turn-late-"

    /// An earlier turn's answer, ending while a later turn streams: its own row,
    /// above the streaming turn's question (where history puts it), with the
    /// live region left exactly as it was. The refetch then brings the
    /// canonical row, which the server wrote before sending the frame. The
    /// local row stays until a row the timeline INSTALLS carries the answer
    /// (`carryLocalRows`): mid-turn the server can flag that row in flight, and
    /// an install leaves it out.
    private func landLateAnswer(_ fullText: String, turnID: String, conversationID: String) {
        AppLog.info("chat", "a stalled turn's answer arrived during a later turn", [
            "turnId": turnID, "liveTurnId": liveTurnID ?? "-",
        ])
        if !fullText.isEmpty, !messages.contains(where: { $0.role == "assistant" && $0.text == fullText }) {
            let id = Self.lateAnswerPrefix + turnID
            let row = ChatMessage(
                id: id, role: "assistant", text: fullText,
                createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil
            )
            let question = watchedUserText.flatMap { watched in
                messages.lastIndex { $0.role == "user" && $0.text == watched }
            }
            messages.insert(row, at: question ?? messages.endIndex)
            localRowConversation[id] = conversationID
        }
        trackTask { [weak self] in await self?.loadMessages(conversationID) }
    }

    /// Buffer a streamed text delta and schedule a coalesced flush. SwiftUI
    /// only sees `streamText` change ~8x/second regardless of delta rate, so
    /// the live markdown row re-renders at a bounded cadence.
    private func appendDelta(_ delta: String) {
        pendingDelta += delta
        scheduleLiveFlush()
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
    /// Equality-gated like every other per-event write — @Observable has no
    /// same-value suppression, and the timeline body reads this. Internal (not
    /// private) for WalnutTests, which flush deterministically rather than
    /// waiting on the 120ms coalesce timer.
    func flushLiveThinking() {
        guard live.flush() else { return }
        if liveThinking != live.thinkingText { liveThinking = live.thinkingText }
    }

    /// Drop the live reasoning region. Called at a turn boundary, on teardown,
    /// and — the load-bearing one — from `loadMessages` once canonical history
    /// has landed, so the reasoning and the fetched `kind:"thinking"` rows are
    /// never both on screen.
    private func clearLiveThinking() {
        live.reset()
        if !liveThinking.isEmpty { liveThinking = "" }
        // `live.reset()` already dropped the turn's calls; the observed mirror has
        // to go with it or a finished turn's tool rows outlive their turn (this is
        // the handoff point where the canonical `kind:"tool"` rows take over).
        setLiveTools([])
    }

    private func flushPendingDelta() {
        guard !pendingDelta.isEmpty else { return }
        MainWork.track("chat.deltaFlush", count: pendingDelta.utf8.count) {
            flushPendingDeltaTracked()
        }
    }

    private func flushPendingDeltaTracked() {
        // Trim before appending so the append never copies a giant string
        // (same bound as SessionConversationStore.flushPendingDelta).
        let (bounded, trimmed) = streamTextBound.bound(streamText)
        if trimmed {
            streamText = bounded
            streamTextTruncated = true
        }
        streamText += pendingDelta
        pendingDelta = ""
        // Freeze-report context (counts only, O(1) utf8 length; ~8Hz flush rate).
        FreezeContext.shared.setLiveText(chars: streamText.utf8.count, truncated: streamTextTruncated, on: .chat)
        reassertPinnedFollow()
    }

    /// Hysteresis state for the streamText retention cap (see TailBound).
    @ObservationIgnored private var streamTextBound = LiveMarkdownWindow.TailBound()

    /// Last time a streaming flush re-asserted the bottom edge — throttles the
    /// re-assert so it can't run at the full 8Hz flush rate.
    @ObservationIgnored private var lastPinReassertAt: Date?
    /// Must stay comfortably ABOVE the view's 250ms programmatic-geometry freeze
    /// (`MessageListView.scrollToBottom`). Re-asserting faster than that would
    /// keep geometry frozen for most of a streaming turn, and a user trying to
    /// scroll back into history mid-reply would find their drags ignored (intent
    /// tracking is deliberately suppressed while frozen). At 700ms there is
    /// always a ~450ms clear window per cycle — hundreds of geometry samples —
    /// for a real drag to cross the unpin threshold, after which `bottomPinned`
    /// is false and this stops firing entirely.
    private static let pinReassertInterval: TimeInterval = 0.7

    /// Keep a PINNED reader glued to the bottom as streamed content grows.
    ///
    /// `ScrollPosition`'s bottom-edge association is not permanent: once the user
    /// has scrolled manually, growing the content no longer moves the viewport,
    /// so a reader who scrolled back to within the re-pin threshold (intent =
    /// pinned again) simply stopped following the reply — the classic "it follows
    /// at 0pt and above 200pt but not in between". Re-asserting the edge is cheap
    /// and idempotent, so do it from the flush.
    ///
    /// This lives on the STORE side on purpose. `ScrollBottomTracking`'s geometry
    /// callback runs inside the scroll view's layout pass; writing observable
    /// state from there does not converge and spins the main thread (P0-2), so
    /// the re-assert must never be driven from that callback.
    private func reassertPinnedFollow() {
        guard isActive, streaming, bottomPinned else { return }
        let now = Date()
        if let last = lastPinReassertAt, now.timeIntervalSince(last) < Self.pinReassertInterval {
            return
        }
        lastPinReassertAt = now
        scrollToBottomSignal += 1
    }

    /// Mid-turn freeze breaker. The composer is disabled while `streaming` is
    /// true, so a lost `message-end` (stream died at the wrong moment, app
    /// suspend race, server restart) would freeze the chat forever. Transport
    /// death itself is SSEClient's watchdog's job — this one only reconciles
    /// STATE: if no SSE event lands for 30s during a turn, ask REST history
    /// whether the turn already finished, and adopt the result if so.
    /// How often the watchdog looks, and how long a stream has to be silent before
    /// it reconciles. Named so a test can drive the REAL loop on a short clock
    /// instead of replacing it (see `startTurnWatchdogForTesting`).
    private static let watchdogPoll: Duration = .seconds(15)
    private static let watchdogSilence: TimeInterval = 30

    private func startTurnWatchdog(
        conversationID: String,
        poll: Duration = ChatStore.watchdogPoll,
        silentFor: TimeInterval = ChatStore.watchdogSilence
    ) {
        turnWatchdog?.cancel()
        lastSSEEventAt = Date()
        turnWatchdog = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: poll)
                guard let self, self.isActive, !Task.isCancelled else { return }
                guard self.streaming, self.activeID == conversationID else { return }
                guard Date().timeIntervalSince(self.lastSSEEventAt) > silentFor else { continue }
                // Silent too long: reconcile against server history. What counts
                // as proof lives in `turnSettled` (the server's `inFlight` flag
                // first, the older-server heuristic behind it) and is banked by
                // the fetch below.
                await self.loadMessages(conversationID)
                guard self.streaming, self.activeID == conversationID else { return }
                // The verdict that fetch banked, NOT a re-read of `messages`: mid
                // turn the timeline deliberately holds only the settled prefix, so
                // asking it would answer "not over" forever.
                let turnOver = self.lastFetchSettledTurn == true
                if turnOver {
                    AppLog.error("chat", "turn watchdog reconciled a lost message-end", [
                        "conversationID": conversationID,
                        "silentFor": "\(Int(Date().timeIntervalSince(self.lastSSEEventAt)))s",
                    ])
                    self.adoptLostTurnEnd()
                    return
                }
            }
        }
    }

    /// Put the turn down after the watchdog proved it already ended.
    ///
    /// Factored out of the watchdog loop so the transition is reachable without
    /// waiting on the 15-second poll. It matters that the SAME code runs: a queue
    /// drained only from the `message-end` handler would strand on exactly the turn
    /// whose `message-end` was lost, and this is that turn.
    private func adoptLostTurnEnd() {
        streaming = false
        forgetLiveTurn()
        streamText = ""
        streamTextTruncated = false
        // Canonical history already landed, so the reasoning's handoff is
        // complete — retire the live region.
        clearLiveThinking()
        activity = nil
        scheduleQueueDrain()
    }

    /// Test seam: the watchdog's settle, run directly. Production code must reach
    /// it only through `startTurnWatchdog`.
    func adoptLostTurnEndForTesting() {
        adoptLostTurnEnd()
    }

    /// Test seam: the REAL watchdog loop, with only its two CLOCKS shortened.
    ///
    /// Production waits 15s between looks and wants 30s of silence, which no test
    /// can sit through — and replacing the loop would prove nothing about the loop,
    /// which is exactly the gap that let "the watchdog does not drain" ship once.
    func startTurnWatchdogForTesting(
        conversationID: String, silentFor: TimeInterval, poll: Duration
    ) {
        startTurnWatchdog(conversationID: conversationID, poll: poll, silentFor: silentFor)
    }

    /// Watchdog reconcile verdict: does fetched history PROVE the watched turn
    /// is over?
    ///
    /// FIRST, THE SERVER'S OWN ANSWER (`inFlight`, additive 2026-09-17): a row
    /// still marked in-flight is proof the turn is NOT over, whatever else the
    /// list holds. It comes first because the rule under it is no longer true on
    /// its own. "Assistant messages persist only at turn end, so a plain
    /// assistant row AFTER our watched user message is proof" held while a
    /// transcript gained its assistant text only at message-end; a lane
    /// transcript now carries the model's INTERMEDIATE text mid-turn (a
    /// "I will run the first command, then the second" row sits between two tool
    /// rows), so that premise settled a turn 30 to 44s into a tool call three
    /// times in one probe: `streaming` went false, the live region retired, the
    /// composer unlocked, and the refetched rows re-rendered the still-running
    /// tool with no output.
    ///
    /// The heuristic stays as the OLDER-SERVER fallback, unchanged, for a box
    /// that sends the field nowhere. When the watched user message is MISSING
    /// from the fetch, the copy is stale (a replica lagging git-sync) or the tail
    /// window slid past it. Never settle from evidence that predates our own
    /// send: the PREVIOUS turn's trailing reply would satisfy the naive
    /// last-is-assistant check and clear `streaming` mid-turn (2026-08-23
    /// dogfood round 10). The last-is-assistant fallback is only for the 409
    /// turn_active path, where there IS no watched text (someone else's turn).
    /// Internal for WalnutTests.
    /// The rows of a fetch that the timeline may INSTALL while a turn is running:
    /// everything up to and including the watched user row, and none of the rows
    /// belonging to the turn still in flight.
    ///
    /// WHY A MID-TURN FETCH MUST BE TRUNCATED: the LIVE region owns the current
    /// turn until message-end (or a true settle). Its tool rows know a call is
    /// still running and carry the previews the stream relays; the same call's
    /// MESSAGE row is built as a transcript row, where an absent `resultPreview`
    /// legitimately means "printed nothing". So installing the in-flight rows
    /// mid-turn replaced a correct live row with one that reported "No output"
    /// for a command that was still running (2026-09-17 gate, probe gsrnmo).
    ///
    /// Two rules, most authoritative first, mirroring `turnSettled`.
    nonisolated static func settledRows(_ fetched: [ChatMessage],
                                        watched: String?) -> [ChatMessage] {
        // The server says which rows are in flight. They are a contiguous tail by
        // contract, so cutting at the FIRST of them also keeps a row the server
        // forgot to flag from slipping in behind one it did.
        // The watched row bounds it too: a server that takes the LAST user row as the
        // turn's start leaves a message sent into the turn unflagged and the turn's
        // rows above it with it (servers before the boundary fix).
        let watchedEnd = watched.flatMap { watched in
            fetched.lastIndex(where: { $0.role == "user" && $0.kind == nil && $0.text == watched }).map { $0 + 1 }
        }
        if let first = fetched.firstIndex(where: { $0.inFlight == true }) {
            return Array(fetched[..<min(first, watchedEnd ?? first)])
        }
        // Older server: the watched user row is the only boundary there is. With
        // no watched text, or none matching, NOTHING is dropped: guessing a
        // boundary is how a finished turn's rows would vanish from the timeline.
        //
        // Reached only while the verdict says the turn is still running, so this
        // covers the shape a box with no flags CAN be read correctly in (tool rows
        // after the user row, no prose yet). Once unflagged prose lands, that box
        // is indistinguishable from a finished turn and the turn is installed
        // whole, reply included: that ambiguity is what `inFlight` removes.
        guard let watched,
              let userIdx = fetched.lastIndex(where: { $0.role == "user" && $0.text == watched })
        else { return fetched }
        return Array(fetched[...userIdx])
    }

    nonisolated static func turnSettled(history: [ChatMessage], watched: String?) -> Bool {
        if history.contains(where: { $0.inFlight == true }) { return false }
        guard let watched else {
            return history.last?.role == "assistant" && history.last?.kind == nil
        }
        guard let userIdx = history.lastIndex(where: { $0.role == "user" && $0.text == watched }) else {
            return false
        }
        // A turn is over once it answered every message in it: one sent into it while
        // it ran (a user row after the watched one) needs a reply after it too.
        let lastAsked = history[(userIdx + 1)...].lastIndex { $0.role == "user" && $0.kind == nil } ?? userIdx
        return history[(lastAsked + 1)...].contains { $0.role == "assistant" && $0.kind == nil }
    }

    private func finalizeTurn(conversationID: String, fullText: String, answeredOnCloud: Bool = false) {
        turnWatchdog?.cancel()
        turnWatchdog = nil
        watchedUserText = nil
        // Drop any unflushed delta tail — `fullText` is authoritative here.
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        pendingDelta = ""
        let wasAtBottom = bottomPinned
        streaming = false
        streamText = ""
        streamTextTruncated = false
        activity = nil
        pendingQuestion = false
        FreezeContext.shared.setLiveText(chars: 0, truncated: false, on: .chat)
        FreezeContext.shared.note("turn-end")
        if !fullText.isEmpty {
            // Provisional bubble; replaced by canonical history right after.
            // Duplicate check normalizes entity refs on BOTH sides: an SSE ring
            // replay (reconnect) re-delivers the previous turn's message-end,
            // and old servers sent its fullText RAW (<task-ref …/>) while the
            // canonical row is stripped — a byte compare saw "different" and
            // re-materialized the old reply as a permanent extra bubble
            // (2026-08-23 dogfood round 13).
            let normalized = MarkdownParser.replaceEntityRefs(fullText, bold: false)
            let isDuplicate = messages.last.map {
                $0.role == "assistant"
                    && MarkdownParser.replaceEntityRefs($0.text, bold: false) == normalized
            } ?? false
            // The cloud answered this one: remember it BEFORE the refetch below,
            // so the canonical row that replaces the provisional one keeps the
            // caption even on a server whose history does not carry it.
            if answeredOnCloud {
                cloudMarks.remember(
                    conversationID: conversationID, text: fullText,
                    atMs: Date().timeIntervalSince1970 * 1000
                )
                if isDuplicate, let last = messages.indices.last, messages[last].answeredBy == nil {
                    messages[last].answeredBy = "cloud"
                }
            }
            if !isDuplicate {
                let turnID = "turn-\(Date().timeIntervalSince1970)"
                messages.append(ChatMessage(
                    id: turnID,
                    role: "assistant", text: fullText,
                    createdAt: ISO8601DateFormatter().string(from: AppClock.now()), kind: nil,
                    answeredBy: answeredOnCloud ? "cloud" : nil
                ))
                // Tag the provisional reply with its conversation, so a later
                // merge can tell "the canonical reply has not landed yet" from
                // "this reply belongs to a conversation you have left".
                localRowConversation[turnID] = conversationID
            }
        }
        // Live row → provisional row shifts layout; keep the reader glued to
        // the end of the reply they were watching.
        if isActive && wasAtBottom { scrollToBottomSignal += 1 }
        scheduleQueueDrain()
        // Reconcile with server history (real ids + tool/thinking rows).
        trackTask { [weak self] in
            await self?.loadMessages(conversationID)
            await self?.refreshConversations()
        }
    }

    // MARK: - Conversation management (Wave 1 — stop / rename / pin / delete)

    /// Stop the agent's active turn(s). The server aborts ALL turns for this
    /// agent and cancels any pending structured question; the SSE `error`
    /// event (or watchdog reconcile) settles the local streaming state, but
    /// clear it optimistically so the composer unfreezes at once.
    func stopTurn() async {
        guard let id = activeID else { return }
        do {
            let result = try await sendTransport.stopConversation(
                id: id, agentID: activeAgentID
            )
            AppLog.info("chat", "turn stopped", ["conversationID": id, "stopped": String(result.stopped)])
            streaming = false
            streamText = ""
            streamTextTruncated = false
            activity = nil
            pendingQuestion = false
            forgetLiveTurn()
            turnWatchdog?.cancel()
            turnWatchdog = nil
            // A STOP STILL DELIVERS THE QUEUE, one turn at a time, and that is a
            // DELIBERATE divergence from the web console, which clears its queue on
            // stop (`useChat.ts` `clearQueue`). Stop is aimed at the turn that is
            // running; the banked messages are separate instructions the user typed
            // and asked for, and deleting someone's instructions without saying so is
            // the worse failure. Stranding them would be worse still: the drain's
            // triggers are turn ends and reconnects, so a queue not drained here has
            // no trigger left until the user happens to send something else.
            scheduleQueueDrain()
            // Reconcile: the interrupted turn's partial output persists at abort.
            trackTask { [weak self] in await self?.loadMessages(id) }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Answer the pending structured question with free text. The blocked
    /// turn resumes and its continuation streams over the SAME SSE turn.
    /// CONTRACT GAP: /answer wants header-keyed answers but no v1 surface
    /// exposes the pending question's headers — send the text under BOTH
    /// default header spellings ("Answer" = single question, "Q1" = first of
    /// several); extra keys are ignored server-side. An agent-custom header
    /// resolves to "(no answer)" but still unblocks the turn (the agent can
    /// re-ask), which beats a deadlocked composer.
    func answerQuestion(_ text: String) async -> Bool {
        // Preserved exactly: "did this unblock the question", which is what every
        // existing caller asks. Only `.failedKeepingNothing` is a no.
        await answerQuestionReportingOutcome(text) != .failedKeepingNothing
    }

    /// What happened to THE ANSWER TEXT, which is not the same question as what
    /// happened to the QUESTION — and conflating them silently dropped words.
    ///
    /// A 409 means somebody resolved the question elsewhere first. For the question
    /// that is success (it is gone, the turn is unblocked, and the composer must
    /// stop offering to answer it), so `answerQuestion` rightly says true. But OUR
    /// text was never delivered and nothing anywhere kept it: no bubble, no draft.
    /// For typed text that is survivable (it is still on screen); for DICTATED text
    /// the audio was deleted the moment transcription succeeded, so this string was
    /// the only copy and "true" was how it got thrown away.
    enum AnswerOutcome: Equatable {
        /// Delivered and persisted server-side; history reloads to show it.
        case delivered
        /// Resolved elsewhere first (409). The turn moved on without these words.
        case supersededKeepingNothing
        /// No question to answer, or the POST failed. Nothing was appended.
        case failedKeepingNothing
    }

    func answerQuestionReportingOutcome(_ text: String) async -> AnswerOutcome {
        guard let id = activeID, pendingQuestion else { return .failedKeepingNothing }
        do {
            try await api.answerConversationQuestion(
                id: id, agentID: activeAgentID, answers: ["Answer": text, "Q1": text]
            )
            pendingQuestion = false
            setActivity(nil)
            // The answer is persisted server-side as a user entry; reload so
            // it appears in history right away.
            trackTask { [weak self] in await self?.loadMessages(id) }
            return .delivered
        } catch let error as APIError where error.isConflict {
            // Question already answered/cancelled elsewhere.
            pendingQuestion = false
            return .supersededKeepingNothing
        } catch {
            errorMessage = error.localizedDescription
            return .failedKeepingNothing
        }
    }

    /// Rename a conversation (PATCH title). Optimistic list update + reload.
    func renameConversation(_ id: String, title: String) async -> String? {
        do {
            _ = try await api.patchConversation(id: id, agentID: activeAgentID, title: title)
            await refreshConversations()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Pin/unpin a conversation. The v1 list projection carries no pinned
    /// flag (server sorts by recency), so this is fire-and-refresh.
    func setConversationPinned(_ id: String, pinned: Bool) async -> String? {
        do {
            _ = try await api.patchConversation(id: id, agentID: activeAgentID, pinned: pinned)
            await refreshConversations()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Delete a conversation. The MAIN conversation answers 409 conflict —
    /// surfaced as a readable error. Deleting the active one falls back to
    /// the most recent remaining conversation.
    func deleteConversation(_ id: String) async -> String? {
        do {
            try await api.deleteConversation(id: id, agentID: activeAgentID)
            conversations.removeAll { $0.id == id }
            DiskCache.save(conversations, key: conversationsCacheKey)
            if activeID == id {
                select(conversations.first?.id)
            }
            await refreshConversations()
            return nil
        } catch let error as APIError where error.isConflict {
            return "The main conversation can't be deleted: it receives notifications and scheduled routines."
        } catch {
            return error.localizedDescription
        }
    }

    private func reportIfNetwork(_ error: Error) {
        guard isActive else { return }
        if let apiError = error as? APIError {
            if apiError.isCancelled { return }
            if case .network = apiError {
                connection?.reportReachability(false, source: "chat-rest", error: error)
            }
        }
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
        for task in trackedSends.values { task.cancel() }
        trackedSends.removeAll()
        // The drain belongs here too, and its absence was a second entrance to the
        // lost-bubble bug: `closeStream` clears `isActive` but an already-running
        // drain does not re-check it before its POST, so a backgrounded drain
        // finished its round trip and then marked a row in a timeline that had been
        // emptied underneath it. Cancelling is safe because a cancelled drain leaves
        // its entry on disk (`processing`), and the next launch decides.
        queueDrainTask?.cancel()
        queueDrainTask = nil
    }
}

extension ChatStore: LifecycleSuspendable {
    func suspendForBackground() { closeStream() }
    func resumeForForeground() {
        resumeStream()
        rearmFileSends()
    }
}

// MARK: - Disconnect: forget everything this store holds

extension ChatStore {
    /// Drop every conversation, message, banked send and attached image, so a
    /// re-pair starts empty (`LocalDataReset`). Same file for the private state.
    /// Every file send kept on this phone (the main chat's and every session's),
    /// its uploads and its files' copies.
    static func eraseKeptFileSends() {
        FileSendFlights.forgetAll()
        PendingFileSends.eraseAll()
        ComposerFileStore.removeAll()
        // What this run learned of the old server's files: the sizes of the ones
        // sent, and which photo copy a new session's photo was uploaded as.
        SentFileSizes.shared.removeAll()
        NewSessionUploads.forgetPhotoCopies()
    }

    func eraseLocalState() {
        closeStream()
        _ = setQueue([])
        conversations = []
        asks = []
        asksListed = false
        activeID = nil
        messages = []
        hasOlder = false
        agents = []
        activeAgentID = Self.mainAgentID
        localRowConversation.removeAll()
        inconclusiveSends.removeAll()
        sendsShownByServer.removeAll()
        sentImages.removeAll()
        for task in fileRetryTasks.values { task.cancel() }
        fileRetryTasks.removeAll()
        fileRetryLadder.removeAll()
        fileSendKeys.removeAll()
        fileSendsInFlight.removeAll()
        fileSendSeq.removeAll()
        fileSendQueuedBefore.removeAll()
        fileSendHeld.removeAll()
        // Every kept file send goes with the pairing, its uploads stopped and its
        // copies removed: a new chat's key is the same on every server, and the
        // next pairing's chat would put the old words and files back and send
        // them there.
        Self.eraseKeptFileSends()
        cloudMarks.removeAll()
        liveTurnID = nil
        stallNotice = nil
        errorMessage = nil
        pendingQuestion = false
    }
}
