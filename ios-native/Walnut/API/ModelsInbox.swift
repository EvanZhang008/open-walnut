import Foundation

// MARK: - Human Inbox models (additive /api/v1/human-inbox)
//
// A letter is a notification whose body is a DOCUMENT: an agent writes subject
// + body once, well, for a human reader. The envelope (who sent it, from which
// task/host) is stamped server-side from the caller's session id, so nothing
// here is agent-controlled except subject/body/preview/actions.
//
// Frozen contract: docs/plan/human-inbox-todo.md → "Letter record (store)".
// Decoding is deliberately lenient (everything past id/subject optional): the
// phone must keep rendering an inbox when a newer server adds fields, and a
// single odd record must never empty the list.

/// WHY the letter exists. `unknown` keeps a future type renderable.
enum LetterKind: Equatable {
    case completion, actionRequired, review, info, unknown

    init(_ raw: String) {
        switch raw {
        case "completion": self = .completion
        case "action_required": self = .actionRequired
        case "review": self = .review
        case "info": self = .info
        default: self = .unknown
        }
    }

    /// Badge text on the envelope row and the reader header.
    var label: String {
        switch self {
        case .completion: return "Completed"
        case .actionRequired: return "Action needed"
        case .review: return "Review"
        case .info: return "Info"
        case .unknown: return "Letter"
        }
    }

    var symbol: String {
        switch self {
        case .completion: return "checkmark.seal"
        case .actionRequired: return "hand.raised"
        case .review: return "doc.text.magnifyingglass"
        case .info: return "info.circle"
        case .unknown: return "envelope"
        }
    }
}

/// One-click decision rendered as a button (action_required letters only).
struct LetterAction: Codable, Identifiable, Equatable {
    let id: String
    let label: String
    let description: String?
    /// The choice the letter recommends (the server's `LetterAction.recommended`; absent on
    /// older servers): filled in the accent as the recommended choice always is.
    var recommended: Bool? = nil
}

/// Stamped server-side from the caller's session id — an agent can't forge it.
struct LetterSender: Codable, Equatable {
    let sessionId: String?
    let sessionTitle: String?
    let taskId: String?
    let taskTitle: String?
    let project: String?
    let host: String?
    /// An Inbox Triage run stamps "triage" (absent on older servers).
    var agentId: String? = nil
    /// A plugin's letter: only a pick settles it.
    var pluginId: String? = nil
}

/// A field the phone reads only as there or not.
struct LetterMark: Codable, Equatable {}

/// Who a letter is from, as the server derives it from the stamped sender
/// (src/core/human-inbox/letter-origin.ts). Every letter is Walnut's own, never
/// outside mail, and every inbox surface leads a letter with it
/// (`LetterOriginBadge`). Kinds: task, triage, session, walnut, plugin, script.
struct LetterOrigin: Codable, Equatable {
    let kind: String
    let name: String
    let taskId: String?
    /// Walnut carries a press out itself, at once: the buttons are no request to an AI.
    var pressActs: Bool? = nil

    /// The short word the badge wears (the web's `LETTER_ORIGIN_KIND_LABEL`).
    var kindLabel: String {
        switch kind {
        case "task": return "Task"
        case "triage": return "Triage"
        case "session": return "Session"
        case "plugin": return "Plugin"
        case "script": return "API"
        default: return "Walnut"
        }
    }

    /// A user's own task or Triage run: its name reads in the walnut tint.
    var isWalnutWork: Bool { kind == "task" || kind == "triage" || kind == "session" }
}

/// The task that answered a letter, or wrote a reply turn, in the user's place.
struct LetterAnsweredBy: Codable, Equatable {
    let sessionId: String?
    let taskId: String?
    let name: String?

    /// The task's name as the inbox shows it; never its id (the web's `answeredByName`).
    var displayName: String { label(or: "a task") }

    /// The task's name, or `fallback` when it has none ("A task" to open a line).
    func label(or fallback: String) -> String {
        let n = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return n.isEmpty ? fallback : n
    }
}

/// The human's answer to an action_required letter (epoch-ms `at`).
struct LetterAnswer: Codable, Equatable {
    let actionId: String
    let label: String?
    let freeText: String?
    let at: Double?
    /// A task answered in the user's place; nil when the user answered.
    var by: LetterAnsweredBy? = nil

    var date: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// One turn of the letter's conversation. `body` rides only on GET /:id (the
/// list omits every body); `bodyFile` present with no `body` means the rich
/// turn exists on disk but wasn't inlined.
struct LetterThreadEntry: Codable, Equatable, Identifiable {
    let from: String
    let text: String?
    let bodyFormat: String?
    let bodyFile: String?
    let at: Double?
    let body: String?
    /// Size of this turn's document on disk.
    let bodyBytes: Int?
    /// The document was too big to inline; stream it from `bodyUrl` instead.
    let bodyDeferred: Bool?
    let bodyUrl: String?
    /// Human turns only: the id the phone sent the reply with, so a retry of the
    /// same reply is recognised as the same turn. Absent on older servers.
    let clientId: String?
    /// Human turns only: how far this turn got toward the agent, recorded by the
    /// server after the delivery attempt. Absent while it runs and on servers
    /// that predate the field.
    let delivery: LetterTurnDelivery?
    @LossyInboxItems var items: [InboxEmailItem]? = nil
    /// Human turns only: a task wrote this turn in the user's place.
    var by: LetterAnsweredBy? = nil
    /// Human turns only: the file names of the pictures that went with it.
    /// Absent on servers that predate pictures on letters.
    var images: [String]? = nil
    /// Agent turns: the session that wrote this turn, recorded by the server from its trusted
    /// caller (the same shape as `Letter.sender`). Absent on older turns: their writer is not
    /// known, and is never taken to be the letter's own sender.
    var sender: LetterSender? = nil

    /// Stable within one letter: the store appends turns and never reorders.
    var id: String { "\(from)|\(at ?? 0)|\(bodyFile ?? "")" }

    var isHuman: Bool { from == "human" }
    var date: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var isHTMLBody: Bool { bodyFormat == "html" }
}

/// A letter. The SAME type decodes both the envelope (list) and the detail
/// (GET /:id) — detail simply fills `body` and the thread bodies, so a row can
/// hand what it already has to the reader while the full read lands.
struct Letter: Codable, Identifiable, Equatable {
    let id: String
    let subject: String
    let type: String
    let bodyFormat: String?
    let textPreview: String?
    let sender: LetterSender?
    let createdAt: Double?
    /// Human state. `var` so the store can flip it optimistically; the server
    /// response is still adopted as truth right after.
    var read: Bool?
    /// When `read` last flipped, epoch ms (server-stamped; the store stamps an
    /// optimistic flip locally, as the console does). The clock behind a read
    /// decision's grace window in the Action needed filter. Absent on a letter
    /// whose read flag never moved, or one read before the server kept the stamp.
    var readAt: Double?
    var pinned: Bool?
    var archived: Bool?
    let actions: [LetterAction]?
    let answered: LetterAnswer?
    let thread: [LetterThreadEntry]?
    let taskRefs: [String]?
    /// Detail only: the body content read off disk. ABSENT for a big document —
    /// see `bodyDeferred`.
    let body: String?
    /// Detail only: the body file is gone, `body` holds the server's note.
    let bodyMissing: Bool?
    /// Detail only: size of the document on disk, inlined or not.
    let bodyBytes: Int?
    /// Detail only: the document was over the server's inline threshold, so it
    /// is NOT in this response. Stream it from `bodyUrl`, which is exactly how a
    /// 100MB audio digest reaches the phone without any hop having to frame it.
    let bodyDeferred: Bool?
    /// Relative path of the streaming route (`/api/v1/human-inbox/:id/body`).
    let bodyUrl: String?
    @LossyInboxItems var items: [InboxEmailItem]? = nil
    /// Who it is from (server-derived); `resolvedOrigin` covers an older server.
    var origin: LetterOrigin? = nil
    /// A sign-in ask: it needs the credential itself, so words written back settle nothing.
    var credentialAsk: LetterMark? = nil

    var kind: LetterKind { LetterKind(type) }
    var isRead: Bool { read ?? false }
    var isPinned: Bool { pinned ?? false }
    var isArchived: Bool { archived ?? false }
    var isHTMLBody: Bool { bodyFormat == "html" }
    var createdDate: Date? { createdAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var threadEntries: [LetterThreadEntry] { thread ?? [] }

    /// An action_required letter nobody has answered yet, by a pick or in words (the server's
    /// open-decision.ts awaitsUserDecision): a real to-do.
    var isAwaitingDecision: Bool {
        kind == .actionRequired && answered == nil && !wroteBack && !isArchived
    }

    // MARK: - Decision rules (the console's, verbatim: web/src/api/human-inbox.ts)

    /// How long a decision the human has READ but not answered stays listed under
    /// Action needed. The console's `DECISION_SEEN_GRACE_MS`.
    static let decisionSeenGraceMs: Double = 5 * 60 * 1000

    /// A decision the human has not looked at yet: what the Action needed COUNT
    /// holds (the console's `isUnseenDecision`).
    /// Reading a decision is taking it on, so the count drops the moment it is read.
    var isUnseenDecision: Bool { isAwaitingDecision && !isRead }

    /// When a read, unanswered decision leaves the Action needed LIST, or nil when
    /// it has no such deadline (unread, answered, archived, or read before the
    /// server stamped `readAt`, which counts as seen long ago).
    var decisionGraceEndsAt: Double? {
        guard isAwaitingDecision, isRead, let readAt else { return nil }
        return readAt + Self.decisionSeenGraceMs
    }

    /// Whether the decision is still LISTED under Action needed at `nowMs`:
    /// unread, or read within the grace window (the console's `isOpenDecision`).
    func isOpenDecision(nowMs: Double) -> Bool {
        guard isAwaitingDecision else { return false }
        if !isRead { return true }
        guard let endsAt = decisionGraceEndsAt else { return false }
        return nowMs < endsAt
    }

    /// Buttons to render, as the web's LetterView (`canDecide`) does: an action_required letter
    /// nobody answered, or one a task answered in the user's place, which the user may answer over.
    /// Archived or not: an archived decision opened from the archive can still be made.
    var openActions: [LetterAction] {
        guard kind == .actionRequired, answered == nil || answered?.by != nil else { return [] }
        return actions ?? []
    }

    /// The buttons with `threads_answer_before_ask` read (`replyEnds`): his words written back ended the
    /// decision (the server's open-decision.ts userAnsweredInThread), so none are left to press.
    func openActions(replyEnds: Bool) -> [LetterAction] {
        replyEnds && wroteBackHimself ? [] : openActions
    }

    /// How a decision that no longer waits ended, in the word its title and its row say; nil: it still waits, or
    /// is no decision. "Action needed" over one the user wrote back on told them to do what they had done
    /// (2026-12-24). The web's `letterBadge` (web/src/api/human-inbox.ts).
    var endedWord: String? {
        guard kind == .actionRequired else { return nil }
        guard answered == nil else { return "Answered" }
        let last = threadEntries.last { $0.from == "human" && $0.delivery?.status != "failed" }
        return !wroteBack ? nil : OrgDecisionAck.reads(last?.text) ? OrgStatusWords.acknowledged : "Replied"
    }

    /// Words back in the letter's thread that reached its task; never on a letter only a pick settles.
    var wroteBack: Bool { wordsBack { _ in true } }
    /// His own, not a task's in his place: that answer stays his to change.
    private var wroteBackHimself: Bool { wordsBack { $0.by == nil } }

    /// Words written back can end it: a secret, a plugin's letter or a list of things takes only its own keys.
    private var endsByWords: Bool { credentialAsk == nil && sender?.pluginId == nil && items?.isEmpty ?? true }
    /// Its question can be closed without choosing (`OrgDecisionAck`), which goes as his words do.
    func takesAck(replyEnds: Bool) -> Bool { replyEnds && endsByWords && !openActions(replyEnds: replyEnds).isEmpty }

    private func wordsBack(_ counts: (LetterThreadEntry) -> Bool) -> Bool {
        guard endsByWords else { return false }
        return threadEntries.contains { $0.from == "human" && $0.delivery?.status != "failed" && counts($0) }
    }

    // MARK: - Envelope formatting (pure — unit-tested)

    /// Row/push preview: one line, whitespace collapsed, bounded. The server
    /// already caps `textPreview` at 300 chars, so this is about SHAPE (a
    /// markdown-derived preview arrives with newlines and runs of spaces).
    var previewLine: String {
        Self.oneLine(textPreview ?? "")
    }

    /// Who sent it, as the row's first line: the session's own title when it
    /// has one, else an honest stand-in. An `external` sender is a
    /// hand-started agent with no tracked session.
    var senderName: String {
        if let title = sender?.sessionTitle, !Self.oneLine(title).isEmpty {
            return Self.oneLine(title)
        }
        let sid = sender?.sessionId ?? ""
        if sid.isEmpty || sid == "external" { return "External agent" }
        return "Session \(sid.prefix(8))"
    }

    /// The letter's origin: the server's, else the same rule from the sender
    /// alone (the web's `letterOriginOf`), so no letter reads as sender-less.
    var resolvedOrigin: LetterOrigin {
        if let origin, !origin.kind.isEmpty, !Self.oneLine(origin.name).isEmpty { return origin }
        if let taskId = sender?.taskId, !taskId.isEmpty,
           sender?.agentId == "triage" || sender?.project == "Ask Inbox Triage" {
            return LetterOrigin(kind: "triage", name: "Inbox Triage", taskId: taskId)
        }
        if let taskId = sender?.taskId, !taskId.isEmpty {
            return LetterOrigin(kind: "task", name: taskTitle ?? sessionTitleLine ?? "Walnut task", taskId: taskId)
        }
        let sid = sender?.sessionId ?? ""
        if !sid.isEmpty && sid != "external" {
            return LetterOrigin(kind: "session", name: sessionTitleLine ?? "Walnut session", taskId: nil)
        }
        return LetterOrigin(kind: "walnut", name: "Walnut", taskId: nil)
    }

    private var sessionTitleLine: String? {
        guard let title = sender?.sessionTitle, !Self.oneLine(title).isEmpty else { return nil }
        return Self.oneLine(title)
    }

    /// Which box it came from, in the words the rest of the app uses.
    var hostLabel: String {
        let host = sender?.host?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if host == "local" || host == "__local__" { return "Mac" }
        if !host.isEmpty { return host }
        // A Walnut session that names no host: its machine is not known, never assumed the Mac.
        let sid = sender?.sessionId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !sid.isEmpty, sid != "external" { return Self.unknownHostLabel }
        // An external agent, or a letter with no sender: as before.
        return "Mac"
    }

    static let unknownHostLabel = "Unknown host"

    var taskTitle: String? {
        guard let title = sender?.taskTitle, !Self.oneLine(title).isEmpty else { return nil }
        return Self.oneLine(title)
    }

    /// Collapse every run of whitespace (newlines included) into one space and
    /// trim. `Letter.previewCap` bounds the result with a real ellipsis.
    static func oneLine(_ raw: String, limit: Int = previewCap) -> String {
        let collapsed = raw
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard collapsed.count > limit, limit > 0 else { return collapsed }
        return String(collapsed.prefix(limit)).trimmingCharacters(in: .whitespaces) + "…"
    }

    /// Envelope preview budget — the server's own cap (letters/types.ts).
    static let previewCap = 300

    /// Inbox order: pinned first, then newest. Same comparator the console uses,
    /// so the two surfaces agree even though the server also pre-sorts.
    static func isOrderedBefore(_ a: Letter, _ b: Letter) -> Bool {
        if a.isPinned != b.isPinned { return a.isPinned }
        return (a.createdAt ?? 0) > (b.createdAt ?? 0)
    }

    // MARK: - Body clipping for the phone

    /// Longest MARKDOWN body the phone renders inline. The cost this bounds is
    /// specific: parsing a long document into markdown blocks on the main thread
    /// is a freeze. Clipping is ANNOUNCED (`bodyWasClipped`) — a silently
    /// truncated document is worse than a short one plus a note.
    static let phoneBodyCap = 60_000

    /// The body to render.
    ///
    /// HTML is NEVER clipped, and that is the point: a WKWebView is a browser,
    /// so length is not what hurts there, while cutting an HTML body at a fixed
    /// character count lands in the middle of whatever was longest — which for
    /// a digest letter is the base64 inside `<audio src="data:audio/mpeg;base64,
    /// …">`. Half a data URI is not a shorter document, it is a corrupt one:
    /// the player renders and then fails to decode. Size is already bounded at
    /// the source (the server caps an html body at 10MB, markdown at 200KB).
    var displayBody: String {
        let raw = body ?? ""
        guard !isHTMLBody, raw.count > Self.phoneBodyCap else { return raw }
        return String(raw.prefix(Self.phoneBodyCap))
    }

    var bodyWasClipped: Bool { !isHTMLBody && (body ?? "").count > Self.phoneBodyCap }

    /// True when the server kept the document out of this response on purpose.
    /// NOT a missing body and NOT a clipped one: the whole document is available,
    /// it just arrives over its own streamed request.
    var isBodyDeferred: Bool { bodyDeferred == true && !(bodyUrl ?? "").isEmpty }

    /// Absolute URL of the streaming body route. Callers attach the Bearer header.
    var bodyStreamURL: URL? {
        guard let relative = bodyUrl, !relative.isEmpty, let base = AppConfig.serverURL else { return nil }
        return URL(string: base.absoluteString + relative)
    }

    func bodyRouteURL(server: URL? = AppConfig.serverURL) -> URL? {
        Self.routeURL(relative: bodyUrl, id: id, turn: nil, server: server)
    }

    /// `turn` is the entry's index in `thread`, which keeps the server's order.
    func turnBodyRouteURL(_ entry: LetterThreadEntry, server: URL? = AppConfig.serverURL) -> URL? {
        guard let turn = threadEntries.firstIndex(of: entry) else { return nil }
        return Self.routeURL(relative: entry.bodyUrl, id: id, turn: turn, server: server)
    }

    private static func routeURL(relative: String?, id: String, turn: Int?, server: URL?) -> URL? {
        guard let server else { return nil }
        // Only a path on this server: a relative URL is appended to the origin the token goes to.
        if let relative, relative.hasPrefix("/"), !relative.hasPrefix("//") {
            return URL(string: server.absoluteString + relative)
        }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard !id.isEmpty, let encoded = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        let path = "/api/v1/human-inbox/\(encoded)/body" + (turn.map { "?turn=\($0)" } ?? "")
        return URL(string: server.absoluteString + path)
    }
}

/// GET /api/v1/human-inbox[?archived=1] → { letters, unreadCount }.
struct LetterListResponse: Codable {
    let letters: [Letter]
    /// Unread NON-archived letters, per the store. The store derives its own
    /// count from the rows it holds, so this is only a cross-check.
    let unreadCount: Int?
}

/// GET /api/v1/human-inbox/:id and the read/pin/archive toggles → { letter }.
struct LetterResponse: Codable {
    let letter: Letter
    var servedFrom: String? = nil
    var capabilities: InboxItemCapabilities? = nil
}

/// How far a human answer/reply got toward the origin session.
///
/// `skipped` is NOT a failure: an `external` sender has no session to answer,
/// and the thread entry is written either way. `deferred` isn't one either —
/// the origin session is parked on a permission prompt, so the answer waits in
/// its queue instead of auto-denying that prompt.
struct LetterDelivery: Codable, Equatable {
    let status: String?
    let reason: String?
    let sessionId: String?
    let messageId: String?
    /// With `pending`: a replica (the cloud companion) took the reply while the
    /// Mac was away and keeps it for the Mac, which delivers it when it is back.
    /// nil from a server that predates it.
    var held: Bool? = nil

    init(status: String?, reason: String?, sessionId: String?, messageId: String?, held: Bool? = nil) {
        self.status = status
        self.reason = reason
        self.sessionId = sessionId
        self.messageId = messageId
        self.held = held
    }

    /// Kept for the Mac on a replica, not handed to it yet.
    var isHeldForMac: Bool { status == "pending" && held == true }

    /// One short line with no recipient and no time. The reader's status line
    /// under a reply is `LetterReplyStatus`, which names both; this is the
    /// recipient-free form for anything that only has the delivery.
    ///
    /// `queued` means handed to the session's message queue, which resumes a
    /// session that is not running, so it is honestly "Sent".
    var humanText: String {
        if isHeldForMac { return "Received. It goes to the agent when your Mac is back." }
        switch status {
        case "queued", "delivered":
            return "Sent to the agent"
        case "deferred":
            return "Queued. The agent is waiting on a permission prompt, and your reply reaches it after that."
        case "skipped":
            switch reason {
            case "no_origin_session": return "Saved. This letter has no agent session to answer, so nothing was sent."
            case "origin_session_gone": return "Saved. The agent that wrote this letter has ended, so nothing was sent."
            default: return "Saved. Nothing was sent to the agent."
            }
        case "failed":
            return "Saved in this letter, but not sent to the agent."
        default:
            return "Saved"
        }
    }

    var isProblem: Bool { status == "failed" }
}

/// The delivery outcome the server RECORDS on a human thread turn
/// (`thread[].delivery`), so the status under a reply is still right after the
/// letter is closed and reopened. Same vocabulary as `LetterDelivery`.
struct LetterTurnDelivery: Codable, Equatable {
    let status: String?
    let reason: String?
    let sessionId: String?
    /// When the attempt finished, epoch ms.
    let at: Double?
    /// See `LetterDelivery.held`.
    var held: Bool? = nil

    /// The response-shaped delivery this record stands for.
    var asDelivery: LetterDelivery {
        LetterDelivery(status: status, reason: reason, sessionId: sessionId, messageId: nil, held: held)
    }
}

/// POST answer / human-reply → { letter, delivery }. The letter is the SAME
/// body-inlined detail GET /:id returns, so the reader adopts it wholesale.
struct LetterActionResult: Codable {
    let letter: Letter?
    let delivery: LetterDelivery?
}
