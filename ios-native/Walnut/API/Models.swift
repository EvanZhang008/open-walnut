import Foundation
import os

// MARK: - Models for the frozen /api/v1 REST+SSE contract (docs/reference/api-v1.md)

struct ServerStatus: Codable, Equatable {
    enum Mode: String, Codable {
        case live = "LIVE"
        case replica = "REPLICA"
    }

    /// One daemon dialled into a cloud companion. Additive AND replica-only:
    /// the primary never sends the key at all (see the /api/v1/status route), so
    /// nil means "this server can't tell us", which is NOT the same as an empty
    /// list ("it can tell us, and nothing is connected").
    struct BridgeHost: Codable, Equatable {
        /// The primary box registers under the reserved alias "__local__".
        let hostAlias: String
        let since: Double?
    }

    /// Can the cloud companion answer a chat message ITSELF when the Mac is out
    /// of reach? Additive and replica-only (the /status route's `cloudChat`,
    /// computed from the same check its fallback runs before answering a turn).
    /// nil = the server does not say: the primary never sends it, and neither does
    /// a replica older than the field.
    enum CloudChat: String, Codable, Equatable {
        case available
        case unavailable
    }

    let mode: Mode
    let cloud: Bool
    let version: String
    let serverTime: String
    let lastSyncAt: String?
    let bridgeHosts: [BridgeHost]?
    let cloudChat: CloudChat?
    /// What the server is, in its own words (additive, see ServerFacts.swift). nil = an
    /// older server that does not say; read through `isReplica`, `isOnCloud`, `leaderReach`.
    let role: Role?
    let placement: Placement?
    /// The server's capabilities (`public-door`, `bridge-door`, `cloud-exec`, `backup-leader`).
    /// The wire key is `serverCapabilities`: `capabilities` on /status is the v1 feature list.
    let serverCapabilities: [String]?
    let leader: LeaderPresence?
    /// The v1 features this server offers, by name (`OrgThreadItems.capability`).
    let features: [String]?

    private enum CodingKeys: String, CodingKey {
        case mode, cloud, version, serverTime, lastSyncAt, bridgeHosts, cloudChat
        case role, placement, serverCapabilities, leader, features = "capabilities"
    }

    init(mode: Mode, cloud: Bool, version: String, serverTime: String,
         lastSyncAt: String? = nil, bridgeHosts: [BridgeHost]? = nil,
         cloudChat: CloudChat? = nil, role: Role? = nil, placement: Placement? = nil,
         serverCapabilities: [String]? = nil, leader: LeaderPresence? = nil,
         features: [String]? = nil) {
        self.mode = mode
        self.cloud = cloud
        self.version = version
        self.serverTime = serverTime
        self.lastSyncAt = lastSyncAt
        self.bridgeHosts = bridgeHosts
        self.cloudChat = cloudChat
        self.role = role
        self.placement = placement
        self.serverCapabilities = serverCapabilities
        self.leader = leader
        self.features = features
    }

    /// Lenient on the additive fields only: `mode`/`cloud`/`version` stay
    /// required (they are the frozen core of /status), but a malformed
    /// `bridgeHosts` from a mixed-version box must not fail the whole probe and
    /// take the app offline.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = try c.decode(Mode.self, forKey: .mode)
        cloud = try c.decode(Bool.self, forKey: .cloud)
        version = try c.decode(String.self, forKey: .version)
        serverTime = (try? c.decode(String.self, forKey: .serverTime)) ?? ""
        lastSyncAt = try? c.decodeIfPresent(String.self, forKey: .lastSyncAt)
        bridgeHosts = try? c.decodeIfPresent([BridgeHost].self, forKey: .bridgeHosts)
        // An unknown value from a newer server reads as "does not say", never as
        // a failed probe.
        cloudChat = try? c.decodeIfPresent(CloudChat.self, forKey: .cloudChat)
        // The server facts: each one alone, so one a newer server words differently
        // reads as "does not say" and never fails the probe.
        role = try? c.decodeIfPresent(Role.self, forKey: .role)
        placement = try? c.decodeIfPresent(Placement.self, forKey: .placement)
        serverCapabilities = try? c.decodeIfPresent([String].self, forKey: .serverCapabilities)
        leader = try? c.decodeIfPresent(LeaderPresence.self, forKey: .leader)
        features = try? c.decodeIfPresent([String].self, forKey: .features)
    }
}

struct ConversationSummary: Codable, Identifiable, Equatable {
    let id: String
    let title: String?
    let updatedAt: String
    let messageCount: Int
    /// The ask this chat is (additive, 2026-10): every chat with a session is one
    /// of the agent's asks, listed by `GET /api/v1/asks`. Absent = a chat with no
    /// session yet, or the agent's main conversation. The drawer places chats by
    /// the asks list, not by this field (see `ChatStore.earlier`).
    var askTaskId: String? = nil
}

/// One console agent from GET /api/v1/agents (additive endpoint).
struct AgentSummary: Codable, Identifiable, Equatable {
    let id: String
    let name: String
    let description: String?
    let isMain: Bool
}

/// One image attached to an outgoing message. Base64 JPEG/PNG bytes + its media
/// type — the additive `images` field on the two message POST endpoints.
struct ImagePayload: Codable, Equatable {
    let data: String       // raw base64
    let mediaType: String  // "image/jpeg", "image/png", …
}

struct ChatMessage: Codable, Identifiable, Equatable {
    enum Kind: String, Codable {
        case tool
        case thinking
        case notification
        /// A line the CLI put into the conversation itself (a loaded skill's text, a
        /// hook's added context, a continuation summary): one closed row that opens
        /// to its text. Never on the wire: the timeline makes these rows from a
        /// carrier's `injectedAfter` / `injectedBefore` (`TimelineInjectedLines`),
        /// with `detail` the label, `source` the item's kind and `text` its words.
        case injected
    }

    let id: String
    let role: String // "user" | "assistant"
    /// `var` for one reason: a queued message the person edited keeps its bubble, with the new words.
    var text: String
    let createdAt: String
    let kind: Kind?
    /// Notification provenance ("session-error", "cron", …) — drives card styling.
    let source: String?
    /// kind == .tool only — one-line input summary ("ls docs/"), additive.
    let detail: String?
    /// kind == .tool only — clipped tool output for the expanded card, additive.
    let resultPreview: String?
    /// kind == .tool only — subagent name for Task/Agent delegation rows
    /// (session transcripts, additive 2026-08); nil on plain tool rows.
    let agent: String?
    /// kind == .thinking only — the fuller reasoning excerpt behind the
    /// collapsed one-line `text` (server-capped, additive 2026-09). nil on an
    /// older server, which is why a thinking row must still render from `text`
    /// alone: absent means "no more to show", never "broken row".
    let thinkingText: String?
    /// An assistant reply (kind == nil) only — the lines Walnut left out of `text` (its status
    /// lines; additive 2026-11-25, rich reads). Drawn as one closed "Hidden by Walnut" row under
    /// the reply only while the server's `ui.show_hidden_lines` is on. nil = nothing was hidden.
    var hidden: String? = nil
    /// kind == .tool only — compact, redacted rendering of the tool INPUT
    /// (additive 2026-09). `detail` is the one-line summary on the capsule;
    /// this is what the expanded card's Input section shows.
    let inputPreview: String?
    /// kind == .tool / .thinking only — OPAQUE token for "read this row's whole
    /// text" (additive 2026-09; see `TimelineActivityFullText`). Present only when
    /// there is more than the excerpt above, so nil means "the excerpt IS all of it".
    ///
    /// nil is also what an older PRIMARY sends. The cloud replica normally relays this
    /// list to the primary and hands back its rows, so its own age does not matter —
    /// except on the one path where the relay fails and it serves its locally mirrored
    /// history instead, which it projects with its own code. Either way nil is the
    /// NORMAL case and never an error: the drawer shows the excerpt it has.
    let detailRef: String?
    /// True while this row belongs to the turn that is CURRENTLY IN FLIGHT
    /// (additive 2026-09-17): the assistant, thinking and tool rows after the
    /// last user row, never the user row itself. Absent once the turn is over,
    /// and absent on an older server.
    ///
    /// WHY THE CLIENT NEEDS IT: a lane transcript now includes the model's
    /// intermediate text MID-TURN, so "an assistant text row after my user
    /// message" stopped proving the turn ended. Without this flag a mid-turn
    /// refetch looked settled, the live region retired, and the still-running
    /// tool row was rendered from the list with no `resultPreview` yet, which
    /// the drawer reported as "No output".
    let inFlight: Bool?
    /// Who computed this assistant reply when it was NOT the Mac: `"cloud"` for a
    /// turn the cloud companion answered on its own while the Mac was out of reach
    /// (additive 2026-09, history rows of such turns; the live turn's SSE frames
    /// carry the same word). nil means the Mac answered, and is also what an older
    /// server sends. `var` because a live turn stamps its provisional reply before
    /// the canonical row lands (see ChatStore.finalizeTurn).
    var answeredBy: String?
    /// kind == .tool only — the call's result came back as an error (additive
    /// 2026-10). The folded "Ran 3 commands" row counts these for its "N failed"
    /// badge, exactly as the web console does. nil on a succeeded call and on an
    /// older server, where every run simply reports no failures.
    let isError: Bool?
    /// User rows of a chat only: the `messageId` the message was POSTed under
    /// (additive 2026-10). It is how a local copy of a message (pending, failed or
    /// an echo, all of which carry the id as `clientMessageId`) recognises its OWN
    /// server row, whatever order the row and the POST's answer arrive in; see
    /// `ChatStore.carryLocalRows`. nil on a message sent without one and on an
    /// older server, where the words are all there is to go by.
    var messageId: String? = nil
    /// Session transcript user rows only: who put the row into the session
    /// (additive 2026-10, `sentBy` on `/sessions/:id/transcript`). `"person"` is a
    /// person's own message, `"agent"` a delivery from another task or from Walnut
    /// (a peer note, a reply, a notification, a trigger), `"cli"` a line the CLI
    /// wrote itself. The server decides it from the row's whole stored text, so the
    /// phone never guesses it from a clipped preview. nil on an older server, and
    /// a list with no sender at all is drawn exactly as before (`TimelineTurnShape`).
    var sentBy: String? = nil
    /// Session transcript user rows only: the id of the queued message the row was
    /// delivered from (additive 2026-11-06, `walnutMessageId` on the transcript), the
    /// `qm-mobile-…` id a phone send was POSTed under. A sent bubble gives way to the row
    /// carrying its own `clientMessageId` whatever the row's text looks like
    /// (`SessionConversationStore.bubblesAbsorbed`). nil on an older server.
    var walnutMessageId: String? = nil
    /// Session transcript `aside` rows only (additive 2026-12-29): the message whose answer beside the step
    /// this is, and the ones it answers too, whose own words were never said (`SaidBeside`).
    var saidFor: String? = nil
    var saidInstead: [String]? = nil
    /// The words of several messages in one row, each to be drawn as its own (`SaidBeside.apart`).
    var saidParts: [SaidPart]? = nil
    /// Session transcript user rows only: what Walnut added to the row besides its
    /// notes in front (additive 2026-10-29, server `src/lib/walnut-added.ts`): the
    /// context blocks it put first (its message hints too until 2026-11-01; a current
    /// server sends no hint item, since no chat shows a hint). The
    /// chat hides them by default and shows them on request
    /// (`TimelineTurnFold.Additions`). nil on a row with none and on an older server.
    var added: [WalnutAddedItem]? = nil
    /// With context blocks in `added`: `text` without them, Walnut's notes in front
    /// kept (additive 2026-10-29). `text` stays whole for older apps. nil when no
    /// block came off and on an older server.
    var textWithoutContext: String? = nil
    /// Session transcript rows, any kind: the lines the CLI put in right after this
    /// row, in order (additive 2026-10-30, server `transcript-injected.ts`). They are
    /// never rows of their own on the wire, so an older app never draws a skill's
    /// text as the person's bubble; the timeline draws each as one closed row.
    var injectedAfter: [CliInjectedItem]? = nil
    /// The first row of a read only: such lines from before every row of it.
    var injectedBefore: [CliInjectedItem]? = nil
    /// Tool rows of a send only (additive 2026-10-30, server `session-projection.ts`):
    /// whom it went to, in order, each with its task's title when the server
    /// resolved it. A loop over several tasks is one row with several.
    var sentTo: [SentTarget]? = nil
    /// Assistant text rows (additive 2026-10-31, server `src/core/org/message-about.ts`):
    /// the tasks the reply is about, at most 6, drawn under it as live pills in Main's
    /// and a lead's chat (`MessageAboutTag`). `aboutTagged` says the reply named them
    /// itself with its `<walnut-about>` line (taken off `text`), not the turn's fallback.
    var about: [String]? = nil
    var aboutTagged: Bool? = nil
    /// User and assistant text rows (additive 2026-11-20, experiment `reply_thread_line`,
    /// server `src/core/org/reply-thread.ts`): the thread his message was filed under, or
    /// the one the answer answers, as it is now. Drawn as a curved arrow and the title under the row.
    /// nil with the experiment off and on an older server.
    var thread: ReplyThread? = nil
    /// Assistant text rows (additive 2026-12-29): the threads' parts of `text`. See `ReplyCardPlace`.
    var cards: [ReplyCardPlace]? = nil
    /// Any row (additive 2026-11-19, server `history-parse.ts`): the CLI began a new turn
    /// on this row from a line no row shows (a background agent's notification). The turn
    /// shape starts a turn here as at a sent user row (`TimelineTurnShape.shape`).
    var opensTurn: Bool? = nil
    /// User rows (additive 2026-12-29, server `sessions/line-taken.ts`): the row brought the report of a task
    /// this session handed work to. Voice mode reads the answer to it aloud. nil on an older server.
    var taskReport: Bool? = nil
    /// His own rows (additive): the emoji the agent put on this message in place of a written answer.
    /// Drawn under his bubble, never read as a state. nil with none and on an older server.
    var reactions: MessageReactions? = nil

    /// The bubble's long-press item that shows or hides what Walnut added to this
    /// message (set by `TimelineTurnFold` on the copy it draws; never on the wire).
    var walnutAddedToggle: WalnutAddedToggle? = nil

    // Client-only flags for optimistic user bubbles (not part of the wire format).
    var pending: Bool? = nil
    /// Send failed — the bubble stays in the timeline (tap to retry / copy /
    /// delete) so composed text is never lost to a network error.
    var failed: Bool? = nil
    /// Client-only thumbnails (JPEG datas) for images the user attached to THIS
    /// message. Local to the current app session — server history carries no
    /// image references, so historical messages never show these. Excluded from
    /// Codable so it never rides the wire or the disk cache.
    var localImages: [Data]? = nil
    /// Client-only: files attached to THIS message (a video, a PDF, a log),
    /// uploaded to the session's host, or for the main chat to the machine Walnut
    /// runs on, before the message goes (`SessionFileUploader`). Not in Codable,
    /// like `localImages`.
    var localFiles: [ComposerFile]? = nil
    /// Client-only: bytes the session's host holds of each of `localFiles`, by
    /// upload id, while they upload. Drawn as each file's progress.
    var uploadHeld: [String: Int64]? = nil
    /// Client-only: the one of `localFiles` whose upload ended the last attempt,
    /// so its card says it failed and the others read as not sent yet.
    var uploadFailedID: String? = nil
    /// Client-only: the `qm-mobile-*` id this bubble was POSTed under. EVERY
    /// re-send of this bubble (auto-retry after a bridge_offline, or the user
    /// tapping "retry") must reuse it — the server's durable message queue is
    /// idempotent BY THIS ID, so a fresh id per attempt is what turns a lost
    /// ack into a genuinely double-delivered turn (the "conversation repeats"
    /// family). nil on canonical history rows, which are never re-sent.
    var clientMessageId: String? = nil
    /// Client-only: replaces the "Not sent — tap to retry" copy while an
    /// automatic retry is still pending ("Waiting for Mac…"). nil = the plain
    /// give-up copy.
    var retryNotice: String? = nil
    /// "Waiting for <name>", from this message's queue row (`SessionQueuedMessage.waitsNote`); set
    /// where the page draws it, never stored.
    var waitsNote: String? = nil
    /// The bubble reads as the red "Not sent": it failed and no automatic retry is coming. A failed
    /// bubble that still carries a `retryNotice` reads as the grey "Waiting for ..." and sends itself.
    var showsNotSent: Bool { failed == true && retryNotice == nil }

    private enum CodingKeys: String, CodingKey {
        case id, role, text, createdAt, kind, source, detail, resultPreview, agent
        case thinkingText, inputPreview, detailRef, inFlight, answeredBy, isError
        case messageId, sentBy, added, textWithoutContext, injectedAfter, injectedBefore, sentTo
        case about, aboutTagged, walnutMessageId, saidFor, saidInstead, saidParts, opensTurn, thread, hidden, cards
        case taskReport, reactions
    }

    init(id: String, role: String, text: String, createdAt: String, kind: Kind?, source: String? = nil,
         detail: String? = nil, resultPreview: String? = nil, agent: String? = nil,
         thinkingText: String? = nil, inputPreview: String? = nil, detailRef: String? = nil,
         inFlight: Bool? = nil, answeredBy: String? = nil, isError: Bool? = nil) {
        self.id = id
        self.role = role
        self.text = text
        self.createdAt = createdAt
        self.kind = kind
        self.source = source
        self.detail = detail
        self.resultPreview = resultPreview
        self.agent = agent
        self.thinkingText = thinkingText
        self.inputPreview = inputPreview
        self.detailRef = detailRef
        self.inFlight = inFlight
        self.answeredBy = answeredBy
        self.isError = isError
    }

    var isUser: Bool { role == "user" }

    /// An assistant reply the cloud companion computed, not the Mac.
    var answeredOnCloud: Bool { !isUser && kind == nil && answeredBy == "cloud" }

    /// The notice source of Claude Code's own error reply ("Claude Code: Prompt is too long").
    static let cliErrorSource = "cli-error"

    /// Claude Code's own error reply as the timeline draws it: its error notice on a row of its
    /// own, never the assistant's bubble (the web console's grey line with its amber "!"). One
    /// shape for every way it arrives: a session transcript row marked `cliError`, the live
    /// stream's `cli-error` frame, and a chat row the server already sends as this notice.
    static func cliErrorNotice(text: String, createdAt: String, id: String = "") -> ChatMessage {
        ChatMessage(id: id, role: "assistant", text: text, createdAt: createdAt,
                    kind: .notification, source: cliErrorSource)
    }

    /// Claude Code's own error reply (`cliErrorNotice`).
    var isCliError: Bool { kind == .notification && source == Self.cliErrorSource }
}

/// One thing Walnut added to a person's message (`added` on a transcript user row):
/// a message hint (`kind` "hint", `name` its kind, e.g. "rich-output"; only an older
/// server, before 2026-11-01, sends one) or a context
/// block it put first (`kind` "context", `name` the block's name). `label` is how
/// it is named to the person ("Rich output", "Context"). Every field
/// decodes leniently, so a row a newer server shapes differently still reads.
struct WalnutAddedItem: Codable, Equatable, Hashable {
    let kind: String
    let name: String
    let label: String
    let text: String

    init(kind: String, name: String, label: String, text: String) {
        self.kind = kind
        self.name = name
        self.label = label
        self.text = text
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? ""
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
        let label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? ""
        self.label = label.isEmpty ? name : label
        text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case kind, name, label, text }
}

/// One line the CLI put into a session's conversation itself (`injectedAfter` /
/// `injectedBefore` on a transcript row, server `CliAddedItem`): `kind` "skill" (a
/// loaded skill's text), "hook" (a hook's added context) or "context" (anything
/// else, e.g. a continuation summary); `label` names it ("Loaded skill
/// release-notes"); `text` is its words. Decodes leniently, like `WalnutAddedItem`.
/// One target of a send (`ChatMessage.sentTo`): the ref the call or its answer
/// printed (an id or id prefix), and the task it resolved to.
/// The thread a chat row belongs to (additive 2026-11-20, server `src/core/org/reply-thread.ts`).
/// `node`: the task holding it when not the session's own; `closed`: a closed one; `gone`: no
/// longer kept. Every field but `id` may be absent.
/// Which of a saved reply's words are which thread's (`cards` on an assistant text row, server
/// `src/lib/reply-card-places.ts`): UTF-16 offsets into that row's own `text`, `to` past the last unit.
/// `also`: its later words, where other words stand between.
struct ReplyCardPlace: Codable, Equatable, Hashable {
    struct Run: Codable, Equatable, Hashable { var from: Int; var to: Int }
    var thread: String
    var from: Int
    var to: Int
    var also: [Run]? = nil
}

struct ReplyThread: Codable, Equatable, Hashable {
    let id: String
    var title: String? = nil
    var node: String? = nil
    var closed: Bool? = nil
    var gone: Bool? = nil
}

struct SentTarget: Codable, Equatable, Hashable {
    let ref: String
    var taskId: String? = nil
    var title: String? = nil
}

struct CliInjectedItem: Codable, Equatable, Hashable {
    let kind: String
    let label: String
    let text: String

    init(kind: String, label: String, text: String) {
        self.kind = kind
        self.label = label
        self.text = text
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "context"
        text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? ""
        let label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? ""
        self.label = label.isEmpty ? "Injected context" : label
    }

    private enum CodingKeys: String, CodingKey { case kind, label, text }
}

/// The bubble's "Show what Walnut added (N)" / "Hide what Walnut added" item:
/// how many things it stands for, whether they show now, and the place key the
/// reveal is remembered under (`TimelineTurnFold.revealRowID`).
struct WalnutAddedToggle: Equatable, Hashable {
    let count: Int
    let shown: Bool
    let key: String
}

struct NoteTreeNode: Codable, Identifiable, Equatable {
    enum NodeType: String, Codable {
        case file
        case folder
    }

    let name: String
    let path: String
    let type: NodeType
    let kind: String? // "note" | "attachment" (files only)
    let children: [NoteTreeNode]?

    var id: String { path }
    var isAttachment: Bool { kind == "attachment" }
}

struct NoteContent: Codable {
    let content: String
    let contentHash: String
    let updatedAt: String
}

struct NoteWriteResult: Codable {
    let contentHash: String
    let updatedAt: String
}

// MARK: - Notes search (GET /api/v1/notes/search)

struct NoteSearchResult: Codable, Identifiable, Equatable {
    let id: String
    let path: String
    let title: String
    /// May contain `<mark>` tags around query matches.
    let snippet: String
    let matchType: String
}

struct NoteSearchResponse: Codable {
    let results: [NoteSearchResult]
    let degraded: String?
}

// MARK: - Favorites (GET /api/v1/favorites — the bookmark store shared with the web UI)

struct FavoritesResponse: Codable {
    let notes: [String]
}

// MARK: - Attachment upload (POST /api/v1/notes/attachment)

struct AttachmentUploadBody: Codable {
    let notePath: String
    let data: String
    let mediaType: String
}

struct AttachmentUploadResult: Codable {
    let ok: Bool
    let path: String
    let name: String
}

// MARK: - Tasks (read-only /api/v1/tasks projection)

/// One task from the frozen projection. All timestamps are ISO-8601 strings
/// (decoded lazily to `Date` via the computed helpers below) to match the rest
/// of this file, which keeps wire dates as strings and parses on demand.
struct WalnutTask: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let status: String   // "todo" | "in_progress" | "done"
    let phase: String     // "TODO" | "IN_PROGRESS" | "NEED_ACTION" | …
    let priority: String  // "immediate" | "important" | "backlog" | "none"
    /// The single grouping layer. "" = Inbox (no project).
    let project: String
    let dueDate: String?
    // Optional: pre-migration tasks in the projection can lack these stamps.
    let createdAt: String?
    let updatedAt: String?
    let completedAt: String?
    let starred: Bool?
    let pinned: Bool?
    let tags: [String]?
    let summary: String?
    /// Additive (projection ships them since Wave 1): "when to begin" /
    /// "when it ends" — the Calendar view places tasks by these + due_date.
    /// `var … = nil` keeps the synthesized memberwise init source-compatible
    /// with pre-existing call sites (they simply leave the dates nil).
    var startDate: String? = nil
    var endDate: String? = nil
    /// The read marker: `true` when the agent produced output the human has not
    /// opened yet. The projection sends it only when true, so a read task decodes
    /// nil. Every copy of a row (`TasksStore.applyEdit`, `withPinned`) must carry it,
    /// or an unrelated edit would clear the board's unread dot until the next refresh.
    var unread: Bool? = nil
    /// The parent task's id, subtasks only (additive). The board's "Now" filter
    /// inherits the parent's start date through it, as the console does. A server
    /// that predates the field sends nothing, and the subtask then reads as having
    /// no inherited start. Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var parentTaskId: String? = nil
    /// The one status the user sees (additive, 2026-10; server `src/core/user-status.ts`),
    /// open rows only: the same four states and counts as the web Board, the Org page and
    /// the task list. nil from a server that predates it: the phase rule is the fallback.
    /// Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var userStatus: WalnutUserStatus? = nil
    /// "main" (the CEO) or "lead" (a VP): the session menu offers its memory and
    /// instructions. Absent on other tasks and from an older server (additive, 2026-10).
    var orgRole: String? = nil
    /// When an Org node's Brief was last written (additive, 2026-11-25; server `brief_at`): the
    /// Brief tab wears a dot for a rewrite this phone has not read (`OrgBriefSeen`). nil on other
    /// tasks, a node with no Brief, and from an older server.
    var briefAt: String? = nil
    /// The user turned Threads on for this task (additive, 2026-11-18; server
    /// `src/core/org/keeps-threads.ts`): its session menu opens them. nil when unset, and from an
    /// older server; Main's and a lead's since 2026-12-01 (threads_modes can turn theirs off).
    var threadsOn: Bool? = nil
    /// The user set Threads only for this task (additive, 2026-12-01, experiment threads_modes;
    /// `ThreadsMode`): its session page is its threads. nil when unset and from an older server,
    /// which shows the task as On. Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var threadsOnly: Bool? = nil
    /// The user's Director choice (additive, 2026-11-20; `DirectorRule`): `yes` or `no`, nil = auto
    /// and from an older server. Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var director: DirectorChoice? = nil
    /// What its running session does now (additive, 2026-10; server `src/core/live-activity.ts`):
    /// the tool, since when, the turn's length and cost. Running rows only; nil from an older
    /// server. The feed's `task-activity` frame keeps it current (TasksStore).
    var liveActivity: WalnutLiveActivity? = nil
    /// Its latest result left things not done (additive, 2026-10; server
    /// `src/core/peers/structured-reply.ts`): sent only while that is so, nil otherwise.
    var resultReport: WalnutResultReport? = nil
    /// A team stop is in force under it (additive, 2026-10; server `src/core/sessions/team-stop.ts`):
    /// the Team section offers Resume. nil otherwise and from an older server.
    var teamStop: WalnutTeamStop? = nil
    /// The clock on a WAITING task (additive; the projection sends it only with phase WAITING):
    /// the board's Waiting / snoozed section puts the soonest wake first.
    var waitUntil: String? = nil
    /// When the user started watching the task (additive, 2026-10): a watched task stays in
    /// the board's Watching section, on top, whatever its state. nil = not watched, and from
    /// a server that predates it. Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var watchedAt: String? = nil
    /// When the user moved the task to Background (additive, 2026-11-11; server
    /// `Task.background_at`): an open task with it is drawn in the board's Background section
    /// only, whatever its state. nil = not there, and from a server that predates it. The server
    /// keeps it and `watchedAt` apart. Every copy of a row (`applyEdit`, `withPinned`) carries it.
    var backgroundAt: String? = nil
    /// The outside service it syncs to (a plugin id), sent only when it is not local (additive,
    /// 2026-11-01; server `src/core/private-tasks/`). Every copy of a row carries it.
    var source: String? = nil
    /// Why a task in a project that syncs is kept local (additive, 2026-11-01). Every copy of a
    /// row carries it.
    var syncHold: WalnutSyncHold? = nil
    /// The session that wrote `summary` (additive, 2026-11-07): a path in the summary opens from
    /// there. nil from an older server: not known, never the task's current session. Every copy
    /// of a row (`applyEdit`, `withPinned`) carries it.
    var summarySessionID: String? = nil
    /// Walnut's read of where its last turn stopped, with the session it read it from (additive).
    /// Every copy of a row carries it.
    var lastWords: WalnutLastWords? = nil

    private enum CodingKeys: String, CodingKey {
        case id, title, status, phase, priority, project
        case summarySessionID = "summary_session_id"
        case lastWords = "last_words"
        case dueDate = "due_date"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case completedAt = "completed_at"
        case starred, pinned, tags, summary
        case startDate = "start_date"
        case endDate = "end_date"
        case unread
        case parentTaskId = "parent_task_id"
        case userStatus = "user_status"
        case orgRole = "org_role"
        case briefAt = "brief_at"
        case threadsOn = "threads_on"
        case threadsOnly = "threads_only"
        case director
        case liveActivity = "live_activity"
        case resultReport = "result_report"
        case teamStop = "team_stop"
        case waitUntil = "wait_until"
        case watchedAt = "watched_at"
        case backgroundAt = "background_at"
        case source
        case syncHold = "sync_hold"
    }
}

/// `sync_hold` on a task row: a task kept local in a project that syncs to `target`.
/// state: checking (being checked before its first push) | private | unjudged | chosen;
/// `outside`: kept | archived | neutralized, the copy a task turned local left in the service.
struct WalnutSyncHold: Codable, Equatable {
    let state: String
    let target: String
    var reason: String? = nil
    var outside: String? = nil
    /// What decided (`words`, `model`, `user`) and `project` when a project-level step made it
    /// (additive): the menu's short line when the reason is too long for it.
    var by: String? = nil
    var via: String? = nil
}

/// `team_stop` on a task row: when its team was stopped, and by whom ("human" or "task:<id>").
struct WalnutTeamStop: Codable, Equatable {
    var at: String? = nil
    var by: String? = nil
}

/// `result_report` on a task row: the not-done list of a Partial result, and its one-line result.
struct WalnutResultReport: Codable, Equatable {
    var at: String? = nil
    var notDone: [String]? = nil
    var result: String? = nil
    /// Set once the not-done items were taken up or dropped. The list projection leaves a settled
    /// report out; the full row (GET /v1/tasks/:id) keeps it with this mark.
    var settled: Settled? = nil
    /// Who gave it, `human` or `task:<id>`, and the giving session (additive, 2026-11-07): a path
    /// in its words opens from there; nil reads as not known.
    var by: String? = nil
    var sessionId: String? = nil
    /// `local` when a person on the primary gave it (additive): a `human` without it is an older
    /// record whose writer is not known.
    var host: String? = nil
    /// Who wrote `not_done` when not the giver of `result` (`unknown` when Walnut could not name
    /// one; additive, 2026-11-07).
    var notDoneBy: String? = nil

    struct Settled: Codable, Equatable {
        var at: String? = nil
    }

    private enum CodingKeys: String, CodingKey {
        case at, result, settled, by, sessionId, host
        case notDone = "not_done"
        case notDoneBy = "not_done_by"
    }

    /// The server's spelling of the session id is read either way; an odd one reads as unknown.
    private enum LegacyKeys: String, CodingKey {
        case sessionIdSnake = "session_id"
    }

    /// Partial: a non-empty not-done list nobody settled (the server's `isPartial`).
    var isPartial: Bool { !(notDone ?? []).isEmpty && settled == nil }
}

extension WalnutResultReport {
    /// In an extension, so the memberwise init stays.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        notDone = try c.decodeIfPresent([String].self, forKey: .notDone)
        result = try c.decodeIfPresent(String.self, forKey: .result)
        settled = try c.decodeIfPresent(Settled.self, forKey: .settled)
        by = (try? c.decodeIfPresent(String.self, forKey: .by)) ?? nil
        host = (try? c.decodeIfPresent(String.self, forKey: .host)) ?? nil
        notDoneBy = (try? c.decodeIfPresent(String.self, forKey: .notDoneBy)) ?? nil
        let camel = (try? c.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
        let snake = (try? decoder.container(keyedBy: LegacyKeys.self).decodeIfPresent(String.self, forKey: .sessionIdSnake)) ?? nil
        sessionId = camel ?? snake
    }
}

/// `live_activity` on a task row: what its running session does now, read by the server from
/// the session's stream (never the model's words). Timestamps only; the phone computes the spans.
struct WalnutLiveActivity: Codable, Equatable {
    /// tool | thinking | writing
    let kind: String
    var tool: String? = nil
    var target: String? = nil
    let since: String
    var turnStartedAt: String? = nil
    var lastToolAt: String? = nil
    var costUsd: Double? = nil
    var sessionId: String? = nil
}

/// `user_status` on a task row: needs | read | working | waiting | done, with what the user must do
/// (`ask`), on whom or what a waiting task waits (`kind`, `waitingOn`, `until`), and the
/// session's own words (`now`, `next`, written `at`; `stale` when a day old and not running).
struct WalnutUserStatus: Codable, Equatable {
    let state: String
    var kind: String? = nil
    var ask: String? = nil
    /// needs: prompt | letter | choice | error | session | thread (where the ask lives). `thread`:
    /// a CEO or VP whose own Threads wait on the user (`threads`); its ask is that thread's title.
    var source: String? = nil
    var waitingOn: String? = nil
    var now: String? = nil
    var next: String? = nil
    var until: String? = nil
    var at: String? = nil
    var stale: Bool? = nil
    /// Past its due date (`overdue`) or due within a day (`soon`); nil otherwise or from an
    /// older server (additive, 2026-10-28).
    var due: WalnutDue? = nil
    /// needs from its own session: when the session last confirmed the ask (ISO); `unverified`
    /// once that is too old to be fact; `watchedAt` when a trigger of the task last ran, shown
    /// beside it but never a check (additive, 2026-10-28).
    var checkedAt: String? = nil
    var checkedBy: String? = nil
    var unverified: Bool? = nil
    var watchedAt: String? = nil
    /// Snoozed by a start date still to come (its own or an ancestor's): such a status is always
    /// `waiting`, never Needs you or To read until then (additive, 2026-10-30).
    var snoozed: WalnutSnooze? = nil
    /// To read (`state: "read"`): what there is to read, `result` | `answer` | `turn`, its words
    /// in `waitingOn`. A server from before the To read state sends it as `waiting` with this set
    /// (additive, 2026-11-02).
    var toRead: String? = nil
    /// Working with no turn running: its own work carries on, `process` | `watch` | `clock`
    /// (additive, 2026-11-02).
    var carriesOn: String? = nil
    /// needs and To read: what kind of thing the user does, `look` | `decide` | `review` |
    /// `close`, the word that leads the row's third line. Absent from an older server, which
    /// the phone derives (`TeamStatusModel.needCategory`; additive, 2026-11-03).
    var category: String? = nil
    /// The CEO or a VP: what its Threads (the user's own requests to it) hold for him. nil on
    /// other tasks, on a node with none shown, and from an older server (additive, 2026-11-03).
    var threads: WalnutThreadCounts? = nil
    /// Between a turn's end and its report: `waitingOn` is Walnut's placeholder ("Its report on
    /// the turn that just ended"), never words to show the user (additive, 2026-10).
    var transient: Bool? = nil
    /// Who wrote the report `now` / `next` (and a session's own ask) come from: `self`, `human`,
    /// `unknown` or `task:<id>`, and the session that wrote it when recorded. A path in those words
    /// opens from that session, never the task's current one; nil from an older server reads as
    /// not known (additive, 2026-11-07; `LinkSource.forTaskText`).
    var reportBy: String? = nil
    var reportSessionId: String? = nil
    /// Who wrote `waitingOn` when a report said it (its own waiting words, or words it quoted), and
    /// that session. Absent when Walnut made the words itself or the record predates the field:
    /// not known, and never borrowed from the report's `now` / `next` writer (additive, 2026-11-07).
    var waitingBy: String? = nil
    var waitingSessionId: String? = nil
    /// Who wrote a session's own `ask`, and that session (additive, 2026-11-07). Absent when the
    /// ask is not a report's words or the record predates the field: not known.
    var askBy: String? = nil
    var askSessionId: String? = nil
    /// The task's own line and its writer (additive, 2026-11-07).
    var line: WalnutStatusLine? = nil
    /// Its question a lead, VP or Main answered in the user's place: `by` is the answering task's
    /// id or `human`, `sessionId` the session that answered (additive, 2026-11-07).
    var answeredFor: WalnutAnsweredFor? = nil
    /// Every open thing the task asks of the user, each answered and snoozed on its own
    /// (server core/action-needed.ts): an approval, a session's prompt, a decision letter, a Board
    /// choice, its own ask. nil from an older server (additive, 2026-11-19).
    var actions: [WalnutActionItem]? = nil
    /// Needs you through an action while its turn still runs: its row says Working too (additive, 2026-11-19).
    var working: Bool? = nil
}

/// One `user_status.actions` item. Decoded leniently: an odd item reads as an unknown kind with
/// no words, never a failed task list.
struct WalnutActionItem: Codable, Equatable, Identifiable {
    /// question | permission | approval | letter | choice | ask (an unknown one is shown, opened in its task).
    var kind: String = ""
    var id: String = ""
    var summary: String = ""
    /// Its why under the question (a letter's preview, an ask's more, an approval's summary).
    var detail: String? = nil
    var at: String? = nil
    var sessionId: String? = nil
    var blocking: Bool? = nil
    var options: [WalnutAskOption]? = nil
    /// An ask's one-click shape: `yes_no` (Yes and No), `single` or `multi` (its options), `text`.
    var formKind: String? = nil
    var multi: Bool? = nil
    /// A one-question prompt's question word for word: the key its answer goes under.
    var question: String? = nil
    var board: String? = nil
    var snoozedUntil: String? = nil
    /// A thing a close left for the user (server sessions/hold-box.ts): the id the words of its own box name (`threadAsk`),
    /// so they end this one and no other. nil on every other item and from an older server (additive, 2026-12-29).
    var hold: String? = nil
    /// The question of the task's report: when it began to be asked without a break. Later than it was: asked anew, in the same
    /// words too. nil on every other item and from an older server (additive).
    var since: String? = nil

    init(kind: String, id: String, summary: String, at: String? = nil, sessionId: String? = nil, blocking: Bool? = nil,
         options: [WalnutAskOption]? = nil, multi: Bool? = nil, board: String? = nil, snoozedUntil: String? = nil,
         detail: String? = nil, formKind: String? = nil) {
        self.kind = kind; self.id = id; self.summary = summary; self.at = at; self.sessionId = sessionId
        self.blocking = blocking; self.options = options; self.multi = multi; self.board = board
        self.snoozedUntil = snoozedUntil; self.detail = detail; self.formKind = formKind
    }

    private enum CodingKeys: String, CodingKey {
        case kind, id, summary, detail, at, sessionId, blocking, options, multi, question, board, snoozedUntil, form, hold, since
    }
    private enum FormKeys: String, CodingKey { case kind }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(kind, forKey: .kind); try c.encode(id, forKey: .id); try c.encode(summary, forKey: .summary)
        try c.encodeIfPresent(detail, forKey: .detail); try c.encodeIfPresent(at, forKey: .at)
        try c.encodeIfPresent(sessionId, forKey: .sessionId); try c.encodeIfPresent(blocking, forKey: .blocking)
        try c.encodeIfPresent(options, forKey: .options); try c.encodeIfPresent(multi, forKey: .multi)
        try c.encodeIfPresent(question, forKey: .question); try c.encodeIfPresent(board, forKey: .board)
        try c.encodeIfPresent(snoozedUntil, forKey: .snoozedUntil); try c.encodeIfPresent(hold, forKey: .hold)
        try c.encodeIfPresent(since, forKey: .since)
        if let formKind {
            var f = c.nestedContainer(keyedBy: FormKeys.self, forKey: .form)
            try f.encode(formKind, forKey: .kind)
        }
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c?.decodeIfPresent(String.self, forKey: .kind)) ?? ""
        id = (try? c?.decodeIfPresent(String.self, forKey: .id)) ?? ""
        summary = (try? c?.decodeIfPresent(String.self, forKey: .summary)) ?? ""
        detail = (try? c?.decodeIfPresent(String.self, forKey: .detail)) ?? nil
        at = (try? c?.decodeIfPresent(String.self, forKey: .at)) ?? nil
        sessionId = (try? c?.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
        blocking = (try? c?.decodeIfPresent(Bool.self, forKey: .blocking)) ?? nil
        options = (try? c?.decodeIfPresent([WalnutAskOption].self, forKey: .options)) ?? nil
        multi = (try? c?.decodeIfPresent(Bool.self, forKey: .multi)) ?? nil
        question = (try? c?.decodeIfPresent(String.self, forKey: .question)) ?? nil
        board = (try? c?.decodeIfPresent(String.self, forKey: .board)) ?? nil
        snoozedUntil = (try? c?.decodeIfPresent(String.self, forKey: .snoozedUntil)) ?? nil
        hold = (try? c?.decodeIfPresent(String.self, forKey: .hold)) ?? nil
        since = (try? c?.decodeIfPresent(String.self, forKey: .since)) ?? nil
        let form = try? c?.nestedContainer(keyedBy: FormKeys.self, forKey: .form)
        formKind = (try? form?.decodeIfPresent(String.self, forKey: .kind)) ?? nil
    }
}

/// One answer an item offers in one tap (server AskOption).
struct WalnutAskOption: Codable, Equatable, Identifiable {
    var id: String
    var label: String
    var recommended: Bool? = nil
    /// Its line of why (the server's `AskOption.detail`), shown beside the label on its row.
    var detail: String? = nil
}

/// `user_status.line` (server `StatusLine`). Decoded leniently: an odd shape reads as no writer
/// (unknown), never a failed task list.
struct WalnutStatusLine: Codable, Equatable {
    var text: String? = nil
    /// self | human | unknown | task:<id>
    var by: String? = nil
    var byName: String? = nil
    var at: String? = nil
    var sessionId: String? = nil

    init(text: String? = nil, by: String? = nil, byName: String? = nil, at: String? = nil, sessionId: String? = nil) {
        self.text = text
        self.by = by
        self.byName = byName
        self.at = at
        self.sessionId = sessionId
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        text = (try? c?.decodeIfPresent(String.self, forKey: .text)) ?? nil
        by = (try? c?.decodeIfPresent(String.self, forKey: .by)) ?? nil
        byName = (try? c?.decodeIfPresent(String.self, forKey: .byName)) ?? nil
        at = (try? c?.decodeIfPresent(String.self, forKey: .at)) ?? nil
        sessionId = (try? c?.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
    }
}

/// `user_status.answeredFor` (server same-ask.ts answeredAbove). Decoded leniently.
struct WalnutAnsweredFor: Codable, Equatable {
    var by: String? = nil
    var byTitle: String? = nil
    var at: String? = nil
    var ask: String? = nil
    var sessionId: String? = nil

    init(by: String? = nil, byTitle: String? = nil, at: String? = nil, ask: String? = nil, sessionId: String? = nil) {
        self.by = by
        self.byTitle = byTitle
        self.at = at
        self.ask = ask
        self.sessionId = sessionId
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        by = (try? c?.decodeIfPresent(String.self, forKey: .by)) ?? nil
        byTitle = (try? c?.decodeIfPresent(String.self, forKey: .byTitle)) ?? nil
        at = (try? c?.decodeIfPresent(String.self, forKey: .at)) ?? nil
        ask = (try? c?.decodeIfPresent(String.self, forKey: .ask)) ?? nil
        sessionId = (try? c?.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
    }
}

/// `last_words` on a task row (server `sessions/last-words.ts`): where its last turn stopped, as
/// Walnut read it from `session_id`. Decoded leniently.
struct WalnutLastWords: Codable, Equatable {
    var text: String? = nil
    var at: String? = nil
    var sessionId: String? = nil

    private enum CodingKeys: String, CodingKey {
        case text, at
        case sessionId = "session_id"
    }

    init(text: String? = nil, at: String? = nil, sessionId: String? = nil) {
        self.text = text
        self.at = at
        self.sessionId = sessionId
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        text = (try? c?.decodeIfPresent(String.self, forKey: .text)) ?? nil
        at = (try? c?.decodeIfPresent(String.self, forKey: .at)) ?? nil
        sessionId = (try? c?.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
    }
}

/// `user_status.threads` (server `src/core/org/thread-view.ts` `ThreadCounts`): how many threads
/// his view shows, how many of those wait on him and how many he watches, and the newest waiting
/// on him (else the newest watched, else the newest shown), `titleWatched` when that one is watched.
/// Decoded leniently: a missing or odd field reads as 0, false or nil, never a failed task list.
/// A server of 2026-11-03 to 11-23 named the watch a pin (`pinned`, `titlePinned`): read as one.
struct WalnutThreadCounts: Codable, Equatable {
    var shown = 0
    var needs = 0
    /// Watched threads among the shown ones (additive; 0 from an older server).
    var watched = 0
    var title: String? = nil
    var id: String? = nil
    /// The thread `title` names is watched: the row wears the eye (additive).
    var titleWatched = false

    enum CodingKeys: String, CodingKey { case shown, needs, watched, title, id, titleWatched, pinned, titlePinned }

    init(shown: Int = 0, needs: Int = 0, watched: Int = 0, title: String? = nil, id: String? = nil, titleWatched: Bool = false) {
        self.shown = shown
        self.needs = needs
        self.watched = watched
        self.title = title
        self.id = id
        self.titleWatched = titleWatched
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        let int = { (k: CodingKeys) in (try? c?.decodeIfPresent(Int.self, forKey: k)) ?? nil }
        let bool = { (k: CodingKeys) in (try? c?.decodeIfPresent(Bool.self, forKey: k)) ?? nil }
        shown = max(0, int(.shown) ?? 0)
        needs = max(0, int(.needs) ?? 0)
        title = (try? c?.decodeIfPresent(String.self, forKey: .title)) ?? nil
        id = (try? c?.decodeIfPresent(String.self, forKey: .id)) ?? nil
        watched = max(0, int(.watched) ?? int(.pinned) ?? 0)
        titleWatched = bool(.titleWatched) ?? bool(.titlePinned) ?? false
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(shown, forKey: .shown)
        try c.encode(needs, forKey: .needs)
        try c.encode(watched, forKey: .watched)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(id, forKey: .id)
        try c.encode(titleWatched, forKey: .titleWatched)
    }
}

/// `user_status.snoozed`: until when, and the ask it holds back meanwhile. Decoded leniently: a
/// shape this build does not know still reads as snoozed, never as a failed task list.
struct WalnutSnooze: Codable, Equatable {
    var until: String? = nil
    var ask: String? = nil

    init(until: String? = nil, ask: String? = nil) {
        self.until = until
        self.ask = ask
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        until = (try? c?.decodeIfPresent(String.self, forKey: .until)) ?? nil
        ask = (try? c?.decodeIfPresent(String.self, forKey: .ask)) ?? nil
    }
}

/// `user_status.due`: the due date as set (a bare date or an ISO time) and how near it is.
struct WalnutDue: Codable, Equatable {
    let at: String
    /// overdue | soon
    let state: String
}

struct TasksResponse: Codable {
    let tasks: [WalnutTask]
    let syncedAt: String
}

/// POST /api/v1/tasks → 201 { task } — the created task in the same slim
/// ProjectedTask shape GET /tasks serves (additive endpoint, primary box only).
struct TaskCreated: Codable {
    let task: WalnutTask
}

/// Coarse status used for the circle indicator and the smart-list filters.
enum TaskStatus {
    case todo, inProgress, done, unknown
    init(_ raw: String) {
        switch raw {
        case "todo": self = .todo
        case "in_progress": self = .inProgress
        case "done": self = .done
        default: self = .unknown
        }
    }
}

/// Priority, with a rank for section sorting (lower = higher priority).
enum TaskPriority {
    case immediate, important, backlog, none, unknown
    init(_ raw: String) {
        switch raw {
        case "immediate": self = .immediate
        case "important": self = .important
        case "backlog": self = .backlog
        case "none": self = .none
        default: self = .unknown
        }
    }

    var sortRank: Int {
        switch self {
        case .immediate: return 0
        case .important: return 1
        case .backlog: return 2
        case .none, .unknown: return 3
        }
    }
}

extension WalnutTask {
    // Cached: parseISO runs inside sort comparators (recencySort) and
    // per-render filters, so per-call formatter allocation is thousands of
    // allocations per render with a few hundred sessions. The formatters are
    // documented thread-safe.
    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoPlain = ISO8601DateFormatter()
    /// Bare "YYYY-MM-DD" (the PATCH due_date contract accepts date-only) —
    /// ISO8601DateFormatter rejects it, so without this a mobile-set due date
    /// round-tripped as "no date" in the UI.
    private static let isoDayOnly: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current // a due DAY means the user's local day
        return f
    }()

    #if DEBUG
    /// Formatter-invocation counter for perf gates (TasksDerivedPerfTests):
    /// a formatter parse is ~26-59µs and sort comparators call parseISO
    /// O(n log n) times per pass, so the gate asserts a warm derived-list
    /// pass runs ZERO formatter parses. Counts MISSES only (cache hits are
    /// the point), so it directly measures the thing the budget depends on.
    static let isoFormatterParses = OSAllocatedUnfairLock(initialState: 0)
    #endif

    /// Memoized ISO string → Date. The wire keeps dates as strings and the
    /// derived Tasks/Sessions lists re-parse them inside sort comparators and
    /// per-render filters — measured 30,588 formatter parses / ~324ms for ONE
    /// TasksView body pass at field scale (766 tasks / 351 sessions) before
    /// this cache. Timestamps are heavily repeated across body evaluations,
    /// so a memo table turns the steady state into pure dictionary hits.
    /// Negative results are cached too (a malformed stamp must not re-run
    /// three formatters per render). Wholesale reset on overflow — cheaper
    /// than LRU bookkeeping and the working set (~4 stamps x rows) fits.
    private static let dateCache = OSAllocatedUnfairLock(initialState: [String: Date?]())
    private static let dateCacheLimit = 16_384

    /// ISO-8601 parse tolerant of fractional seconds (same shape as NotesStore)
    /// and of bare dates ("2026-08-08"), memoized (thread-safe).
    static func parseISO(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        if let hit = dateCache.withLock({ $0[iso] }) { return hit }
        #if DEBUG
        isoFormatterParses.withLock { $0 += 1 }
        #endif
        let parsed = isoFractional.date(from: iso)
            ?? isoPlain.date(from: iso)
            ?? isoDayOnly.date(from: iso)
        dateCache.withLock {
            if $0.count >= Self.dateCacheLimit { $0.removeAll(keepingCapacity: true) }
            $0[iso] = parsed
        }
        return parsed
    }

    var statusKind: TaskStatus { TaskStatus(status) }
    var priorityKind: TaskPriority { TaskPriority(priority) }
    var isDone: Bool { statusKind == .done }
    /// Parked until something happens (`WAITING`, the server's held phase). The board
    /// hides these by default, as the console does.
    var isWaiting: Bool { phase == "WAITING" }
    var isUnread: Bool { unread == true }

    var dueDateValue: Date? { Self.parseISO(dueDate) }
    var startDateValue: Date? { Self.parseISO(startDate) }
    var createdAtValue: Date? { Self.parseISO(createdAt) }
    var updatedAtValue: Date? { Self.parseISO(updatedAt) }
    var completedAtValue: Date? { Self.parseISO(completedAt) }

    /// Due before the start of today (and still open).
    var isOverdue: Bool {
        guard !isDone, let due = dueDateValue else { return false }
        return due < AppClock.startOfToday()
    }

    var isDueToday: Bool {
        guard let due = dueDateValue else { return false }
        return AppClock.isToday(due)
    }

    /// Open-task order: pinned first, then priority, then most-recently updated.
    static func openSort(_ a: WalnutTask, _ b: WalnutTask) -> Bool {
        let ap = a.pinned == true, bp = b.pinned == true
        if ap != bp { return ap }
        if a.priorityKind.sortRank != b.priorityKind.sortRank {
            return a.priorityKind.sortRank < b.priorityKind.sortRank
        }
        return (a.updatedAtValue ?? .distantPast) > (b.updatedAtValue ?? .distantPast)
    }

    /// Done-task order: most-recently completed first.
    static func doneSort(_ a: WalnutTask, _ b: WalnutTask) -> Bool {
        (a.completedAtValue ?? a.updatedAtValue ?? .distantPast)
            > (b.completedAtValue ?? b.updatedAtValue ?? .distantPast)
    }

    // Decorate-sort-undecorate versions of the comparators above. The
    // comparator forms compute their keys (incl. a parseISO) on EVERY
    // comparison — O(n log n) key computations per sort per body eval, the
    // dominant term of the Tasks tab's 300ms+ derived recompute (audit
    // MAIN-5). These extract keys once per row and compare cheap tuples.
    // Semantics are gated identical by TasksDerivedPerfTests.

    /// Same order as `openSort`, with O(n) key extraction.
    static func openSorted(_ tasks: [WalnutTask]) -> [WalnutTask] {
        tasks
            .map { (task: $0, pinned: $0.pinned == true, rank: $0.priorityKind.sortRank,
                    updated: $0.updatedAtValue ?? .distantPast) }
            .sorted { a, b in
                if a.pinned != b.pinned { return a.pinned }
                if a.rank != b.rank { return a.rank < b.rank }
                return a.updated > b.updated
            }
            .map(\.task)
    }

    /// Same order as `doneSort`, with O(n) key extraction.
    static func doneSorted(_ tasks: [WalnutTask]) -> [WalnutTask] {
        tasks
            .map { (task: $0, key: $0.completedAtValue ?? $0.updatedAtValue ?? .distantPast) }
            .sorted { $0.key > $1.key }
            .map(\.task)
    }
}

// MARK: - Sessions (read-only /api/v1/sessions projection)

/// One agent session from the frozen projection — same wire conventions as
/// WalnutTask (snake_case keys, ISO strings parsed on demand).
struct WalnutSession: Codable, Identifiable, Equatable {
    let id: String
    let title: String?
    let taskId: String?
    let taskTitle: String?
    /// The owning task's project — absent for Inbox / task-less sessions.
    let project: String?
    /// "" = the primary box (Mac); otherwise the remote host alias.
    let host: String
    let processStatus: String // "running" | "idle" | "stopped" | "error"
    let model: String?
    let mode: String?
    let startedAt: String
    let lastActiveAt: String
    let messageCount: Int
    let cwd: String?
    let pinned: Bool?
    let focusTier: String?
    let description: String?

    private enum CodingKeys: String, CodingKey {
        case id, title, project, host, model, mode, cwd, pinned, description
        case taskId = "task_id"
        case taskTitle = "task_title"
        case processStatus = "process_status"
        case startedAt = "started_at"
        case lastActiveAt = "last_active_at"
        case messageCount = "message_count"
        case focusTier = "focus_tier"
    }
}

struct SessionsResponse: Codable {
    let sessions: [WalnutSession]
    let syncedAt: String
}

/// GET /api/v1/sessions/launch-options — where a new session can run and the
/// user's frequent working directories (additive endpoint, primary box only).
struct SessionLaunchOptions: Codable {
    struct Host: Codable, Identifiable, Hashable {
        /// "" = the primary box (Mac); otherwise a config.hosts alias.
        let alias: String
        let label: String
        var id: String { alias }
    }

    struct Dir: Codable, Identifiable, Hashable {
        let cwd: String
        /// "" = the primary box — matches WalnutSession.host semantics.
        let host: String
        let hostLabel: String?
        let lastUsed: String
        let count: Int
        var id: String { "\(host)|\(cwd)" }
    }

    let hosts: [Host]
    let dirs: [Dir]
}

/// POST /api/v1/sessions → 201. The record is pre-seeded server-side, so the
/// app can open the conversation view with this id immediately.
struct SessionCreated: Codable {
    let sessionId: String
    let taskId: String
    let title: String
}

/// `POST /api/v1/sessions` answered for a client that sent `sessionIdOptional`: no `sessionId`
/// when the engine's provider issues its own (the task's session appears once it is up).
struct SessionLaunched: Codable {
    let sessionId: String?
    let taskId: String
    let title: String
    /// A start from a project (`fromProject`): its fresh workspace is being made, and the session
    /// starts once it is ready, so the answer names no session yet. nil from every other launch.
    var preparing: Bool? = nil
    /// A start from a project whose host refused to make the workspace: the provider's sentence.
    /// The task exists and shows it with Retry.
    var workspaceError: String? = nil

    init(sessionId: String?, taskId: String, title: String, preparing: Bool? = nil, workspaceError: String? = nil) {
        self.sessionId = sessionId
        self.taskId = taskId
        self.title = title
        self.preparing = preparing
        self.workspaceError = workspaceError
    }

    /// Tolerant of a preparing answer that leaves the title out.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        taskId = try c.decode(String.self, forKey: .taskId)
        let ownTitle: String? = try? c.decodeIfPresent(String.self, forKey: .title)
        title = ownTitle ?? ""
        preparing = try? c.decodeIfPresent(Bool.self, forKey: .preparing)
        let error: String? = try? c.decodeIfPresent(String.self, forKey: .workspaceError)
        workspaceError = (error ?? "").isEmpty ? nil : error
    }

    private enum CodingKeys: String, CodingKey { case sessionId, taskId, title, preparing, workspaceError }
}

// MARK: - Session control (model / effort / fork — additive, 2026-08)

/// GET /api/v1/sessions/:id/model-options — the model picker's data.
struct SessionModelOptions: Codable {
    struct Model: Codable, Identifiable, Equatable {
        let id: String
        let label: String
        let supportsEffort: Bool?
        let supportedEffortLevels: [String]?
        /// Additive: the canonical id an alias row resolves to ("opus" →
        /// "global.anthropic.claude-opus-5-5[1m]"). Row labels derive from it.
        var resolvedModel: String? = nil
    }

    let models: [Model]
    /// Active row id (or the raw runtime model when not in the catalog).
    let current: String?
    /// The record's requested effort ("low"|"medium"|"high"|"xhigh"|"max").
    let currentEffort: String?
}

/// POST /api/v1/sessions/:id/model → 200.
struct SessionModelChange: Codable {
    let model: String
    let cliModel: String?
    let appliedLive: Bool?
    /// Codex/ACP sessions reply `{ applied: true, model }` (no appliedLive) —
    /// the switch took effect immediately there too.
    let applied: Bool?
    /// The CLI's read-back truth — may differ if it substituted the value.
    let effectiveModel: String?
}

/// POST /api/v1/sessions/:id/effort → 200.
struct SessionEffortChange: Codable {
    let effort: String
    let appliedLive: Bool?
    let effectiveEffort: String?
    /// True = the CLI is using a DIFFERENT level than requested (override).
    let overridden: Bool?
}

/// POST /api/v1/sessions/:id/fork → 201 (accepted, not spawned).
struct SessionForked: Codable {
    let sessionId: String
    let taskId: String
    let title: String
}

/// Slim transcript tail for one session (`/api/v1/sessions/:id/transcript`).
struct SessionTranscript: Codable {
    struct Message: Codable, Equatable {
        let role: String
        let text: String
        let timestamp: String
        let kind: String? // "tool" | "thinking" | nil
        /// kind == "tool" only — one-line input summary, additive.
        let detail: String?
        /// kind == "tool" only — clipped tool output, additive.
        let resultPreview: String?
        /// Task/Agent delegation rows only (additive, 2026-08) — the subagent's
        /// name, rendered as a badge on the tool chip.
        let agent: String?
        /// kind == "thinking" only — fuller reasoning excerpt behind the
        /// collapsed line (additive 2026-09; nil on an older server).
        let thinkingText: String?
        /// kind == "tool" only — compact redacted tool input for the expanded
        /// card's Input section (additive 2026-09).
        let inputPreview: String?
        /// kind == "tool" only — the call's result came back as an error
        /// (additive 2026-10; nil on a succeeded call and on an older server).
        let isError: Bool?
        /// User rows only: who sent the row, "person" | "agent" | "cli"
        /// (additive 2026-10; nil on an older server). See `ChatMessage.sentBy`.
        let sentBy: String?
        /// User rows only: the queued message's id the row was delivered from (additive
        /// 2026-11-06). See `ChatMessage.walnutMessageId`.
        var walnutMessageId: String? = nil
        var saidFor: String? = nil
        var saidInstead: [String]? = nil
        var saidParts: [SaidPart]? = nil
        /// User rows only: what Walnut added besides its notes in front (additive
        /// 2026-10-29). See `ChatMessage.added`.
        var added: [WalnutAddedItem]? = nil
        /// User rows only: `text` without the context blocks (additive 2026-10-29).
        /// See `ChatMessage.textWithoutContext`.
        var textWithoutContext: String? = nil
        /// Any row: lines the CLI put in right after it (additive 2026-10-30). See
        /// `ChatMessage.injectedAfter`.
        var injectedAfter: [CliInjectedItem]? = nil
        /// The first row only: such lines from before every row of the read
        /// (additive 2026-10-30). See `ChatMessage.injectedBefore`.
        var injectedBefore: [CliInjectedItem]? = nil
        /// A send's tool row: the tasks it went to (additive 2026-10-30). See
        /// `ChatMessage.sentTo`.
        var sentTo: [SentTarget]? = nil
        /// An assistant text row: the tasks it is about (additive 2026-10-31). See
        /// `ChatMessage.about`.
        var about: [String]? = nil
        var aboutTagged: Bool? = nil
        /// User and assistant text rows: their thread (additive 2026-11-20). See
        /// `ChatMessage.thread`.
        var thread: ReplyThread? = nil
        /// Rich reads only: the drawer's handle on the full text the previews cut
        /// (additive). See `ChatMessage.detailRef`.
        var detailRef: String? = nil
        /// An assistant text row that is Claude Code's own error reply, not the model's
        /// answer (additive 2026-11-06): `text` reads "Claude Code: Prompt is too long".
        /// The timeline draws it as its error notice (`ChatMessage.cliErrorNotice`), never
        /// a reply bubble. nil on every other row and on an older server.
        var cliError: Bool? = nil
        /// Any row: the CLI began a turn here on a hidden line (additive 2026-11-19). See
        /// `ChatMessage.opensTurn`.
        var opensTurn: Bool? = nil
        /// User rows (additive 2026-12-29). See `ChatMessage.taskReport`.
        var taskReport: Bool? = nil
        /// User rows (additive). See `ChatMessage.reactions`.
        var reactions: MessageReactions? = nil
        /// Rich reads, assistant text rows: the lines Walnut left out of the reply
        /// (additive 2026-11-25). See `ChatMessage.hidden`.
        var hidden: String? = nil
        /// Assistant text rows: the threads' parts of `text` (additive 2026-12-29). See `ChatMessage.cards`.
        var cards: [ReplyCardPlace]? = nil

        init(role: String, text: String, timestamp: String, kind: String?,
             detail: String? = nil, resultPreview: String? = nil, agent: String? = nil,
             thinkingText: String? = nil, inputPreview: String? = nil, isError: Bool? = nil,
             sentBy: String? = nil, added: [WalnutAddedItem]? = nil, textWithoutContext: String? = nil,
             injectedAfter: [CliInjectedItem]? = nil, injectedBefore: [CliInjectedItem]? = nil,
             sentTo: [SentTarget]? = nil, detailRef: String? = nil,
             about: [String]? = nil, aboutTagged: Bool? = nil, cliError: Bool? = nil,
             walnutMessageId: String? = nil, saidFor: String? = nil, saidInstead: [String]? = nil,
             saidParts: [SaidPart]? = nil,
             opensTurn: Bool? = nil, taskReport: Bool? = nil, thread: ReplyThread? = nil,
             hidden: String? = nil, cards: [ReplyCardPlace]? = nil,
             reactions: MessageReactions? = nil) {
            self.role = role
            self.text = text
            self.timestamp = timestamp
            self.kind = kind
            self.detail = detail
            self.resultPreview = resultPreview
            self.agent = agent
            self.thinkingText = thinkingText
            self.inputPreview = inputPreview
            self.isError = isError
            self.sentBy = sentBy
            self.added = added
            self.textWithoutContext = textWithoutContext
            self.injectedAfter = injectedAfter
            self.injectedBefore = injectedBefore
            self.sentTo = sentTo
            self.detailRef = detailRef
            self.about = about
            self.aboutTagged = aboutTagged
            self.cliError = cliError
            self.walnutMessageId = walnutMessageId
            self.saidFor = saidFor
            self.saidInstead = saidInstead
            self.saidParts = saidParts
            self.opensTurn = opensTurn
            self.taskReport = taskReport
            self.thread = thread
            self.hidden = hidden
            self.cards = cards
            self.reactions = reactions
        }
    }

    let sessionId: String
    let exportedAt: String
    let truncated: Bool
    let messages: [Message]
    /// The server can answer an older page of this transcript (`before=`):
    /// only a rich answer built on the primary says so (additive 2026-10), and a
    /// cloud replica relays rich reads there. nil on an older server and on a
    /// read served from the exported file or the replica's own bridge tail. A
    /// `var` with a default so the synthesized decoder still reads it.
    var pageable: Bool? = nil
    /// Whether these rows carry the rich fields, on a rich request only. `false`
    /// is a fallback answer (the replica could not reach the Mac and read its own
    /// copy), which says nothing about paging either way.
    var rich: Bool? = nil
    /// On an answer to a `since` read: whether its rows reach back to `since`
    /// (additive; every such answer with rows says it since 2026-12-16). `true`:
    /// no row of the session after `since` is missing above these. `false`: the
    /// server's window or time ran out first, so rows in between are missing from
    /// this answer, not from the session. nil: an older server, or one that cannot tell.
    var sinceReached: Bool? = nil
}

/// Coarse session status for the indicator dot + grouping.
enum SessionStatus {
    case running, idle, stopped, error, unknown
    init(_ raw: String) {
        switch raw {
        case "running": self = .running
        case "idle": self = .idle
        case "stopped": self = .stopped
        case "error": self = .error
        default: self = .unknown
        }
    }

    /// Alive = a CLI process still exists for this session.
    var isAlive: Bool { self == .running || self == .idle }
}

extension WalnutSession {
    var statusKind: SessionStatus { SessionStatus(processStatus) }
    var isPinned: Bool { pinned == true }
    /// Display name: session title, else the owning task's title, else the id.
    var displayTitle: String {
        if let title, !title.isEmpty { return title }
        if let taskTitle, !taskTitle.isEmpty { return taskTitle }
        return id
    }

    /// Strip fork/session boilerplate and count fork depth from a raw title.
    /// Server titles look like "Fork of Fork of Session: walnut — first message".
    private static func stripBoilerplate(_ raw: String) -> (forkDepth: Int, name: String, preview: String?) {
        var t = raw
        var forks = 0
        while t.hasPrefix("Fork of ") { forks += 1; t.removeFirst("Fork of ".count) }
        if t.hasPrefix("Session: ") { t.removeFirst("Session: ".count) }
        if let sep = t.range(of: " — ") {
            let name = String(t[..<sep.lowerBound]).trimmingCharacters(in: .whitespaces)
            let preview = String(t[sep.upperBound...]).trimmingCharacters(in: .whitespaces)
            if !name.isEmpty { return (forks, name, preview.isEmpty ? nil : preview) }
        }
        return (forks, t, nil)
    }

    /// The headline is the OWNING TASK'S name — that's what identifies the work
    /// to the user. The session's own title ("Session: <project|dir> — <msg>") is
    /// boilerplate that surfaces the grouping, not the task, so it's never the
    /// headline; its first-message tail still makes a useful grey preview.
    private var parsedTitle: (forkDepth: Int, name: String, preview: String?) {
        // Fork depth + any first-message preview come from the session title.
        let fromSession = Self.stripBoilerplate(displayTitle)
        if let taskTitle, !taskTitle.isEmpty {
            return (fromSession.forkDepth, taskTitle, fromSession.preview)
        }
        return fromSession
    }
    var forkDepth: Int { parsedTitle.forkDepth }
    /// Headline for list rows / the nav bar — the task name (falls back to the
    /// session name only when the session has no owning task).
    var rowTitle: String { parsedTitle.name }
    /// First-message preview (the part after " — "), when the title carries one.
    var rowSubtitle: String? { parsedTitle.preview }

    var lastActiveValue: Date? { WalnutTask.parseISO(lastActiveAt) }
    var isLocal: Bool { host.isEmpty }

    /// Recency order — most recently active first.
    static func recencySort(_ a: WalnutSession, _ b: WalnutSession) -> Bool {
        (a.lastActiveValue ?? .distantPast) > (b.lastActiveValue ?? .distantPast)
    }

    /// Same order as `recencySort`, with O(n) key extraction (see
    /// WalnutTask.openSorted for why: comparator forms re-run parseISO per
    /// comparison; measured 466ms for one 351-session recency sort pre-cache).
    static func recencySorted(_ sessions: [WalnutSession]) -> [WalnutSession] {
        sessions
            .map { (session: $0, key: $0.lastActiveValue ?? Date.distantPast) }
            .sorted { $0.key > $1.key }
            .map(\.session)
    }

    /// "global.anthropic.claude-opus-4-8[1m]" → "Opus 4.8". Full version
    /// digits matter ("Opus 4.8", never a bare "Opus") — strip decorations
    /// like "[1m]" or "-v1" BEFORE parsing so they can't eat a version part.
    /// Shared by the session rows and the conversation nav subtitle.
    static func shortModelName(_ model: String) -> String {
        var lower = model.lowercased()
        while let bracket = lower.range(of: "[", options: .backwards) {
            lower = String(lower[..<bracket.lowerBound])
        }
        for family in ["opus", "sonnet", "haiku", "fable"] where lower.contains(family) {
            if let range = lower.range(of: family) {
                let tail = lower[range.upperBound...]
                let digits = tail.split(separator: "-")
                    .prefix(while: { !$0.isEmpty && $0.allSatisfy(\.isNumber) })
                    .prefix(2)
                let version = digits.joined(separator: ".")
                let name = family.prefix(1).uppercased() + family.dropFirst()
                return version.isEmpty ? name : "\(name) \(version)"
            }
        }
        return model
    }
}

// NavigationLink(value:)/navigationDestination require Hashable. Hash by id only:
// Equatable stays full-field (auto-synthesized), but session metadata churns
// (processStatus, lastActiveAt, messageCount) — hashing by identity keeps a
// pushed conversation from popping when its list-row snapshot updates.
// (equal ⇒ same id ⇒ same hash still holds, so the Hashable contract is met.)
extension WalnutSession: Hashable {
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

// MARK: - Error envelope

/// Wire shape: `{ "error": { "code", "message" }, ...extras }`.
struct APIErrorEnvelope: Codable {
    struct Inner: Codable {
        let code: String
        let message: String
    }

    let error: Inner
    // Note-conflict extras ride at the top level of the envelope.
    let serverHash: String?
    let serverContent: String?
}

/// The flat error body some routes answer: `{ "error": "<message>", "code": "<code>" }`.
struct FlatAPIErrorBody: Decodable {
    let error: String
    let code: String?
}

enum APIError: Error, LocalizedError {
    case notConfigured
    /// Expected URLSession/task cancellation, never a reachability failure.
    case cancelled
    case network(underlying: Error)
    case unauthorized
    case rateLimited
    /// Server-provided v1 error (code + message + optional conflict extras).
    case server(status: Int, code: String, message: String, serverHash: String?, serverContent: String?)
    case badResponse

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Server not configured"
        case .cancelled: return "Request cancelled"
        case .network(let underlying):
            // Transient transport hiccups (TLS handshake, timeout, connection
            // lost) already got one automatic retry in WalnutAPI.perform —
            // reaching here means it failed twice. Say that in plain words
            // instead of surfacing Apple's raw "A TLS error caused…" text.
            let code = (underlying as NSError).code
            if (underlying as NSError).domain == NSURLErrorDomain,
               code == NSURLErrorSecureConnectionFailed
                || code == NSURLErrorTimedOut
                || code == NSURLErrorNetworkConnectionLost {
                return "Network hiccup. We retried automatically but it didn't go through. Please try again."
            }
            return underlying.localizedDescription
        case .unauthorized: return "Unauthorized. Check your device token."
        case .rateLimited: return "Too many requests. Try again in a moment."
        case .server(_, _, let message, _, _): return message
        case .badResponse: return "Unexpected server response"
        }
    }

    var code: String? {
        if case .server(_, let code, _, _, _) = self { return code }
        return nil
    }

    var isCancelled: Bool {
        if case .cancelled = self { return true }
        return false
    }
    var isTurnActive: Bool { code == "turn_active" }
    var isConflict: Bool { code == "conflict" }
    /// 503 — the task projection hasn't synced yet on a fresh companion.
    var isUnavailable: Bool { code == "unavailable" }
    /// 503 — the primary box (this session's host) has no live bridge right now.
    var isBridgeOffline: Bool { code == "bridge_offline" }
    /// 409 — the session's CLI process is gone; can't accept new messages.
    var isSessionDead: Bool { code == "session_dead" }

    // MARK: The Mac is not answering the server the phone talks to

    /// The refusals that mean "this needs your Mac, and it is not answering this server
    /// right now", so the same request may go through once it is back: any replica's
    /// 503 `needs_leader` (the Walnut server on a host, a newer cloud companion), and the
    /// older codes the cloud companion still sends for it (`bridge_offline`,
    /// `primary_only`, `primary_unreachable`). The one check every retry and
    /// "try again" path reads, so a new code joins here and nowhere else.
    static let leaderAwayCodes: Set<String> = ["needs_leader", "bridge_offline", "primary_only", "primary_unreachable"]

    static func isLeaderUnreachableForNow(code: String?) -> Bool {
        code.map { leaderAwayCodes.contains($0) } ?? false
    }

    /// See `leaderAwayCodes`. `needs_leader` counts only as the 503 the server always
    /// sends it with; another status under that code is some other refusal.
    var isLeaderUnreachableForNow: Bool {
        guard case .server(let status, let code, _, _, _) = self else { return false }
        if code == "needs_leader" { return status == 503 }
        return Self.isLeaderUnreachableForNow(code: code)
    }

    /// Any refusal because the work needs the Mac and this server cannot reach it: the
    /// codes above, plus an older companion's `not_supported_cloud` and
    /// `images_not_supported_cloud` (501s: the route never runs on that box, so the send
    /// ladder explains them and never retries them; a take kept by the Action Button waits for
    /// the Mac, `TalkReason.macAway`, as that box hands the route to the Mac once it is back).
    var isLeaderUnreachable: Bool {
        isLeaderUnreachableForNow || code == "not_supported_cloud" || code == "images_not_supported_cloud"
    }
}
