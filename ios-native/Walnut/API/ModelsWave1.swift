import Foundation

// MARK: - Wave 1 models (additive /api/v1 endpoints, docs/reference/api-v1.md)
//
// Session lifecycle (detail/patch/terminate/restart/retry/permission), task
// detail + batch + focus pins, Personal AI conversation management, and global
// search. All decode leniently: absent fields are optional so a newer server
// never breaks an older app.

// MARK: - Minimal JSON value (permission-request tool input is arbitrary JSON)

/// Tiny recursive JSON value used only where the wire shape is open-ended
/// (pending permission `input`). Not a general-purpose AnyCodable: it exists
/// so decode never fails on unknown structures and the UI can derive a short
/// human summary.
enum JSONValue: Codable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let b = try? container.decode(Bool.self) { self = .bool(b) }
        else if let n = try? container.decode(Double.self) { self = .number(n) }
        else if let s = try? container.decode(String.self) { self = .string(s) }
        else if let o = try? container.decode([String: JSONValue].self) { self = .object(o) }
        else if let a = try? container.decode([JSONValue].self) { self = .array(a) }
        else { self = .null }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }

    var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    /// Non-empty string only — the shape most callers actually want (a blank
    /// `header` or `description` is the same as an absent one).
    var nonEmptyString: String? {
        guard let s = stringValue, !s.isEmpty else { return nil }
        return s
    }

    var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }
}

// MARK: - Session lifecycle

/// One live tool-permission prompt from GET /v1/sessions/:id.
struct PendingPermission: Codable, Identifiable, Equatable {
    let requestId: String
    let toolName: String?
    let input: [String: JSONValue]?
    let reason: String?
    /// The answers the prompt offers beyond the plain Allow / Deny: an ACP
    /// adapter's own options, or a Claude prompt's built by the server from the
    /// CLI's suggested rules (src/providers/claude-permission-options.ts). Absent
    /// on older servers and on a Claude prompt with nothing to remember.
    var acpOptions: [PermissionOption]? = nil

    var id: String { requestId }

    /// Keys tried for the one-line input summary, mirroring the server's
    /// tool-summary heuristic (command/path/url first, generic text after).
    private static let summaryKeys = [
        "command", "description", "file_path", "path", "url", "query",
        "pattern", "prompt", "text", "title", "message",
    ]

    /// Parsed AskUserQuestion payload, or nil for every other tool. Non-nil
    /// means the card must render the full ask (and answer via `answers`), NOT
    /// the generic Allow/Deny pair.
    var askQuestions: [AskQuestion]? {
        guard toolName == AskUserQuestion.toolName else { return nil }
        return AskUserQuestion.parse(input)
    }

    /// Short human summary of what the tool wants to do ("ls docs/").
    /// Nil for a parseable AskUserQuestion: its card renders every question in
    /// full, and a one-line summary next to that is just noise.
    var inputSummary: String? {
        guard let input else { return nil }
        if askQuestions != nil { return nil }
        for key in Self.summaryKeys {
            if let value = input[key]?.stringValue, !value.isEmpty {
                let oneLine = value.replacingOccurrences(of: "\n", with: " ")
                return oneLine.count > 160 ? String(oneLine.prefix(160)) + "…" : oneLine
            }
        }
        return nil
    }

    /// The answers the generic card offers, in order. The options when the
    /// prompt lists any (plus a plain Deny when none of them refuses: a prompt
    /// the phone cannot refuse is a trap), else the plain Allow / Deny pair. The
    /// plain pair only appears on a Claude prompt (an ACP prompt always lists its
    /// options), and its Deny carries a note, as the web card's does.
    var choices: [PermissionChoice] {
        let options = (acpOptions ?? []).filter { !$0.optionId.isEmpty }
        guard !options.isEmpty else { return [.plainAllow, .plainDeny(takesNote: true)] }
        var out = options.map(PermissionChoice.init(option:))
        if !options.contains(where: \.isReject) { out.append(.plainDeny(takesNote: false)) }
        return out
    }

    /// The choice drawn as the card's strong yes (a filled option row), or nil for a neutral list.
    /// The choice filled in the accent: always the first Allow, whatever the list names (the
    /// team's rule, 2026-11-26: when a set of keys is made one look, the main action and the
    /// recommended choice stay filled in the main colour). The web's twin is
    /// `strongChoiceId` (web/src/contexts/notifications/notification-model.ts). Pure.
    static func strongChoiceID(_ choices: [PermissionChoice]) -> String? {
        choices.first(where: \.allow)?.id
    }
}

/// One option on a permission prompt, as the server lists it (`acpOptions`).
/// Decoded leniently: an option with a field of the wrong type keeps the rest,
/// and one without an id is dropped by `PendingPermission.choices`, so one bad
/// entry never fails the whole session detail.
struct PermissionOption: Codable, Equatable, Identifiable {
    let optionId: String
    /// ACP's kind: `allow_once`, `allow_always`, `reject_once`, `reject_always`, ...
    let kind: String?
    let name: String?
    /// What a remembering option allows, in the CLI's rule words (`Bash(npm test:*)`).
    let detail: String?
    /// A deny that carries the person's note to the agent as the tool's result.
    let takesNote: Bool?
    /// The settings file a standing rule is written to (`.claude/settings.local.json`).
    var savedTo: String? = nil

    enum CodingKeys: String, CodingKey { case optionId, kind, name, detail, takesNote, savedTo }

    var id: String { optionId }

    /// Whether the option means "no". ACP names its refusals `reject_once` /
    /// `reject_always`, so the prefix covers both (as the web client's check does).
    var isReject: Bool { kind?.hasPrefix("reject") ?? false }
}

extension PermissionOption {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        optionId = (try? c.decodeIfPresent(String.self, forKey: .optionId)) ?? ""
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        detail = try? c.decodeIfPresent(String.self, forKey: .detail)
        takesNote = try? c.decodeIfPresent(Bool.self, forKey: .takesNote)
        savedTo = try? c.decodeIfPresent(String.self, forKey: .savedTo)
    }
}

/// One answer on the generic permission card: a listed option, or the plain
/// Allow / Deny. Pure, so the card's labels and wire values are unit-tested.
struct PermissionChoice: Equatable, Identifiable {
    /// The option's id, or `allow` / `deny` for the plain pair.
    let id: String
    let label: String
    let detail: String?
    let allow: Bool
    /// Sent as `optionId`; nil for the plain pair.
    let optionId: String?
    /// This deny carries the note field's words to the agent.
    let takesNote: Bool
    /// The settings file a lasting rule is written to: such a choice takes a second tap.
    var savedTo: String? = nil

    static let plainAllow = PermissionChoice(
        id: "allow", label: "Allow", detail: nil, allow: true, optionId: nil, takesNote: false
    )

    static func plainDeny(takesNote: Bool) -> PermissionChoice {
        PermissionChoice(id: "deny", label: "Deny", detail: nil, allow: false, optionId: nil, takesNote: takesNote)
    }

    init(id: String, label: String, detail: String?, allow: Bool, optionId: String?, takesNote: Bool, savedTo: String? = nil) {
        self.id = id
        self.label = label
        self.detail = detail
        self.allow = allow
        self.optionId = optionId
        self.takesNote = takesNote
        self.savedTo = savedTo
    }

    init(option: PermissionOption) {
        let name = option.name ?? ""
        // Where a standing rule is kept reads under the rule itself.
        let saved = (option.savedTo ?? "").isEmpty ? "" : "Saves to \(option.savedTo ?? "")"
        let detail = [option.detail ?? "", saved].filter { !$0.isEmpty }.joined(separator: "\n")
        self.init(
            id: option.optionId,
            label: name.isEmpty ? option.optionId : name,
            detail: detail.isEmpty ? nil : detail,
            allow: !option.isReject,
            optionId: option.optionId,
            // Only a deny carries a note: an allow with a message is not a thing.
            takesNote: option.isReject && option.takesNote == true,
            savedTo: (option.savedTo ?? "").isEmpty ? nil : option.savedTo
        )
    }

    /// The UI test handle: the plain pair keeps the identifiers it always had.
    var accessibilityID: String {
        optionId.map { "session.permission.option.\($0)" } ?? "session.permission.\(id)"
    }

    /// The button's words: a deny that will carry the typed note says so.
    func displayLabel(note: String) -> String {
        takesNote && PermissionNote.message(note) != nil ? "\(label) with note" : label
    }

    /// What answering with this choice sends, the note included when it carries one.
    func reply(note: String) -> PermissionReply {
        PermissionReply(allow: allow, optionId: optionId, message: takesNote ? PermissionNote.message(note) : nil)
    }
}

/// An answer to a permission prompt, as POST /v1/sessions/:id/permission takes it.
struct PermissionReply: Equatable {
    let allow: Bool
    var optionId: String? = nil
    /// A deny's reason: the agent reads it as the tool's result.
    var message: String? = nil
}

/// The note a deny carries to the agent.
enum PermissionNote {
    /// The same words the web client sends (web/src/components/sessions/prompt-keys.ts),
    /// so the agent reads one sentence whichever surface answered.
    static let prefix = "The user denied this tool call and said: "

    /// The deny message for a typed note, nil when nothing but space was typed.
    static func message(_ note: String) -> String? {
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : prefix + trimmed
    }

    /// Whether this edit was the return key: one newline added and nothing else.
    /// A vertical-axis TextField inserts the newline instead of firing onSubmit,
    /// and a pasted note with line breaks in it is not a send.
    static func isReturnKey(old: String, new: String) -> Bool {
        guard new.count == old.count + 1 else { return false }
        return new.filter(\.isNewline).count == old.filter(\.isNewline).count + 1
    }
}

// MARK: - AskUserQuestion (the CLI's multiple-choice tool)
//
// `AskUserQuestion` is a requiresUserInteraction tool: its permission check
// ALWAYS returns 'ask' (even under bypassPermissions), and the tool echoes the
// `answers` field back out of the permission response's `updatedInput`. So
// answering it is not "allow vs deny" — the ALLOW response IS the answer
// payload, and an allow with no `answers` tells the model the user answered
// nothing. A phone that only rendered Allow/Deny therefore both hid the
// question and, on Allow, told the agent "no answer".
//
// Parsing + `answers` construction here MIRROR the web console's
// web/src/components/sessions/ask-user-question.ts so both surfaces put the
// same bytes on the wire.

struct AskQuestionOption: Equatable, Identifiable {
    let label: String
    let description: String?

    var id: String { label }
}

struct AskQuestion: Equatable, Identifiable {
    let question: String
    let header: String?
    let options: [AskQuestionOption]
    let multiSelect: Bool

    /// The `answers` map is keyed by question TEXT (that is the wire contract),
    /// so the text is also the stable identity for ForEach.
    var id: String { question }
}

enum AskUserQuestion {
    /// Tool name the CLI uses. Matching is exact — the server forwards
    /// `request.tool_name` verbatim.
    static let toolName = "AskUserQuestion"

    /// Parse an AskUserQuestion tool input into questions, or nil when the input
    /// doesn't look like one (then the generic Allow/Deny card renders instead).
    /// A question with blank text is dropped: it has no usable `answers` key.
    /// An option with a blank label is dropped: it can't be picked.
    static func parse(_ input: [String: JSONValue]?) -> [AskQuestion]? {
        guard let raw = input?["questions"]?.arrayValue else { return nil }
        let parsed: [AskQuestion] = raw.compactMap { entry in
            guard let q = entry.objectValue else { return nil }
            guard let text = q["question"]?.nonEmptyString else { return nil }
            let options: [AskQuestionOption] = (q["options"]?.arrayValue ?? []).compactMap { opt in
                guard let o = opt.objectValue, let label = o["label"]?.nonEmptyString else { return nil }
                return AskQuestionOption(label: label, description: o["description"]?.nonEmptyString)
            }
            return AskQuestion(
                question: text,
                header: q["header"]?.nonEmptyString,
                options: options,
                multiSelect: q["multiSelect"]?.boolValue == true
            )
        }
        return parsed.isEmpty ? nil : parsed
    }

    /// Build the `answers` map (question text → answer string) the server merges
    /// into the tool's input. Free text WINS over the option pills (an "Other"
    /// answer is a deliberate override); multi-select options join with ", " the
    /// way the CLI's own multi-select summary reads. Questions left entirely
    /// blank are OMITTED rather than sent as "" — the tool then reports only
    /// real answers.
    static func buildAnswers(
        questions: [AskQuestion],
        selections: [String: [String]],
        otherText: [String: String]
    ) -> [String: String] {
        var answers: [String: String] = [:]
        for q in questions {
            let custom = (otherText[q.question] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let picked = (selections[q.question] ?? []).filter { !$0.isEmpty }
            let answer = custom.isEmpty ? picked.joined(separator: ", ") : custom
            if !answer.isEmpty { answers[q.question] = answer }
        }
        return answers
    }

    /// True when every question has an answer — gates the Submit button.
    static func allAnswered(
        questions: [AskQuestion],
        selections: [String: [String]],
        otherText: [String: String]
    ) -> Bool {
        let answers = buildAnswers(questions: questions, selections: selections, otherText: otherText)
        return !questions.isEmpty && questions.allSatisfy { answers[$0.question] != nil }
    }

    /// Apply a tap on an option pill. Single-select replaces the selection (and
    /// tapping the selected pill again clears it); multi-select toggles.
    static func toggleSelection(
        current: [String]?,
        label: String,
        multiSelect: Bool
    ) -> [String] {
        let cur = current ?? []
        if multiSelect {
            return cur.contains(label) ? cur.filter { $0 != label } : cur + [label]
        }
        return cur.first == label ? [] : [label]
    }
}

/// GET /v1/sessions/:id → { session, pendingPermissions }. The record is the
/// full server-side SessionRecord; only the fields the phone renders decode.
///
/// This is also the app's ONLY way to reach a session the session LIST does not carry
/// (one that aged out of the projection), which is why the block below grew past the
/// four fields the permission card needs: those extra fields are what let the phone
/// build a list-shaped row for a by-id lookup and push the conversation page
/// (`WalnutSession.fromDetail`). They match `SessionRecord`'s own spelling on the wire
/// — camelCase everywhere except `process_status`.
///
/// EVERY added field is optional, and that is not defensive habit: the cloud
/// companion answers this route from a DEGRADED path when its bridge to the primary is
/// down, and that reply carries only `claudeSessionId` / `process_status` / `title` /
/// `mode`. A required field would turn "the Mac is asleep" into a decode failure.
struct SessionDetail: Codable, Equatable {
    struct Record: Codable, Equatable {
        let claudeSessionId: String
        let processStatus: String?
        let title: String?
        let mode: String?
        let archived: Bool?
        // Additive (2026-08) — `var … = nil` keeps the memberwise initializer
        // source-compatible with the call sites that build a Record from a PATCH reply.
        var taskId: String? = nil
        var project: String? = nil
        /// "" = the primary box; otherwise a host alias (same meaning as WalnutSession).
        var host: String? = nil
        var cwd: String? = nil
        var startedAt: String? = nil
        var lastActiveAt: String? = nil
        var messageCount: Int? = nil
        var model: String? = nil
        var description: String? = nil
        /// The user's own note about the session (the `+` menu's Note).
        var humanNote: String? = nil
        /// The session recap the turn-complete self-report writes: `overview` is the
        /// whole session, `recap` the last turn(s). Shown by the `+` menu's Latest update.
        var overview: String? = nil
        var overviewAt: String? = nil
        var recap: String? = nil
        var recapAt: String? = nil
        // Additive (2026-11): the model sheet's Speed and Details (ModelSheetFacts).
        // `lastTurnSpeed` decodes field by field (SessionTurnSpeed), so one odd
        // field never fails the record.
        var lastTurnSpeed: SessionTurnSpeed? = nil
        /// The session's average speed per model (additive, 2026-11); absent from older servers.
        var speedTotals: SessionSpeedTotals? = nil
        /// An ACP session's model id with its effort ("openai.gpt-6.2-sol[max]"); `model` otherwise.
        var acpModel: String? = nil
        /// Tokens in context at the last model call, from an engine that reports it
        /// as a number (ACP); a Claude Code session has `promptCache.tokens`.
        var contextTokens: Double? = nil
        /// The model's whole context window, the percentage's denominator.
        var modelMaxWindow: Double? = nil
        var promptCache: SessionPromptCache? = nil
        /// claude | codex | opencode | …; absent = claude.
        var engine: String? = nil

        private enum CodingKeys: String, CodingKey {
            case claudeSessionId, title, mode, archived
            case processStatus = "process_status"
            case taskId, project, host, cwd, startedAt, lastActiveAt, messageCount
            case model, description
            case humanNote = "human_note"
            case overview, overviewAt, recap, recapAt
            case lastTurnSpeed, speedTotals, acpModel, contextTokens, modelMaxWindow, promptCache, engine
        }

        /// Overall and Latest, trimmed; nil when the session has no recap yet.
        var latestUpdate: (overall: String?, latest: String?)? {
            let o = overview?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let r = recap?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if o.isEmpty && r.isEmpty { return nil }
            return (o.isEmpty ? nil : o, r.isEmpty ? nil : r)
        }

        /// When the shown text was last written: the newer of the two stamps, as
        /// the web's "Latest update" header reads it.
        var latestUpdateAt: Date? {
            [overviewAt, recapAt].compactMap { WalnutTask.parseISO($0) }.max()
        }
    }

    let session: Record
    let pendingPermissions: [PendingPermission]
    /// True on the companion's degraded reply: the record is its session-list row
    /// with liveness asked of the host's daemon, which knows alive or dead but not
    /// whether a turn is running.
    var degraded: Bool? = nil
    /// True when the session's host answered through the companion, not the Mac.
    var viaHost: Bool? = nil

    /// The session's note, empty when it has none; nil when the box that answered does not know it
    /// (the Mac's own answer leaves out a note only when there is none).
    var knownNote: String? {
        session.humanNote ?? (degraded == true || viaHost == true ? nil : "")
    }
}

/// POST /v1/sessions/:id/terminate → 200.
struct SessionTerminated: Codable {
    let status: String // "terminated"
    let sessionId: String
    let tookMs: Int?
}

/// POST /v1/sessions/:id/restart → 200.
struct SessionRestarted: Codable {
    let status: String // "restarted"
    let sessionId: String
    let pendingMessages: Int
}

/// POST /v1/sessions/:id/retry → 200 (three shapes share one struct).
struct SessionRetried: Codable {
    let status: String // "reconnected" | "resuming" | "pending"
    let sessionId: String?
    let taskId: String?
    let oldSessionId: String?
    let restoredMessages: Int?
}

/// POST /v1/sessions/:id/permission → 200.
struct PermissionResolved: Codable {
    let status: String // "resolved"
    let requestId: String
    let allow: Bool
    /// How many pictures went with the answers. Absent when none did, and on a
    /// server that predates pictures with an answer (it drops them).
    var pictures: Int? = nil
}

/// PATCH /v1/sessions/:id → 200 { session }.
struct SessionPatched: Codable {
    let session: SessionDetail.Record
}

// MARK: - Task detail / batch / focus

/// GET /v1/tasks/:id → the FULL task row + relation decorations. This is the
/// description/note READBACK the slim list projection deliberately omits.
struct TaskDetail: Codable {
    struct Relative: Codable, Identifiable, Equatable {
        let id: String
        let title: String
        let phase: String?
        let status: String?
    }

    let id: String
    let title: String
    let status: String?
    let phase: String?
    let priority: String?
    let project: String?
    let description: String?
    let summary: String?
    let note: String?
    let tags: [String]?
    let starred: Bool?
    let pinned: Bool?
    let dependsOn: [String]?
    let isBlocked: Bool?
    let resolvedDependencies: [Relative]?
    let dependents: [Relative]?
    let children: [Relative]?
    let parent: Relative?
    let sessionIds: [String]?
    var dueDate: String? = nil
    var startDate: String? = nil
    var endDate: String? = nil
    var unread: Bool? = nil
    var createdAt: String? = nil
    var updatedAt: String? = nil
    var completedAt: String? = nil
    /// The link tags as the console draws them (additive, server-computed: a name each, its
    /// kind, whether the file is gone). An older server sends none, and the pills read the tags.
    var links: [LinkTagView]? = nil
    /// The one user status (additive, 2026-10; see `WalnutUserStatus`).
    var userStatus: WalnutUserStatus? = nil
    var parentTaskId: String? = nil
    /// "main" (the CEO) or "lead" (a VP); absent on other tasks (additive, 2026-10).
    var orgRole: String? = nil
    /// Threads on for this task (additive, 2026-11-18; see `WalnutTask.threadsOn`).
    var threadsOn: Bool? = nil
    /// Threads only for this task (additive, 2026-12-01; see `WalnutTask.threadsOnly`).
    var threadsOnly: Bool? = nil
    /// The user's Director choice (additive, 2026-11-20; see `WalnutTask.director`).
    var director: DirectorChoice? = nil
    /// The user's own standing instructions for the CEO or a VP (additive, 2026-10).
    var orgInstructions: OrgInstructions? = nil
    /// The task's current sessions by slot, when it has one (the web's `resolveTaskSessionId`
    /// reads these before `session_ids`). Absent from an older server and on a task without one.
    var sessionId: String? = nil
    var execSessionId: String? = nil
    var planSessionId: String? = nil
    /// The latest result as stored (additive, 2026-10; may carry `settled`).
    var resultReport: WalnutResultReport? = nil
    /// The WAITING clock, the watch and the Background mark (additive; see `WalnutTask.waitUntil`
    /// / `watchedAt` / `backgroundAt`).
    var waitUntil: String? = nil
    var watchedAt: String? = nil
    var backgroundAt: String? = nil
    /// Who wrote `summary`, and Walnut's read of its last turn (additive; see `WalnutTask`).
    var summarySessionID: String? = nil
    var lastWords: WalnutLastWords? = nil
    /// Where a task with no session starts, and a change of it still copying its files (additive, 2026-12-30).
    struct StartHost: Codable, Equatable {
        let host: String
        var cwd: String? = nil
    }
    var startHost: StartHost? = nil
    var startMove: StartHost? = nil
    /// The task's folder, and the host it is on.
    var cwd: String? = nil
    var cwdPlace: StartHost? = nil

    /// The session the web opens for this task: its own slot first, else the newest linked one.
    var currentSessionId: String? {
        for id in [sessionId, execSessionId, planSessionId] {
            if let id = id?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty { return id }
        }
        return BoardModel.newestSessionId(sessionIds)
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, status, phase, priority, project, unread, links
        case userStatus = "user_status"
        case parentTaskId = "parent_task_id"
        case startHost = "start_host"
        case startMove = "start_move"
        case cwd
        case cwdPlace = "cwd_place"
        case orgRole = "org_role"
        case threadsOn = "threads_on"
        case threadsOnly = "threads_only"
        case director
        case orgInstructions = "org_instructions"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case completedAt = "completed_at"
        case dueDate = "due_date"
        case startDate = "start_date"
        case endDate = "end_date"
        case description, summary, note, tags, starred, pinned
        case dependsOn = "depends_on"
        case isBlocked = "is_blocked"
        case resolvedDependencies = "resolved_dependencies"
        case dependents, children, parent
        case sessionIds = "session_ids"
        case sessionId = "session_id"
        case execSessionId = "exec_session_id"
        case planSessionId = "plan_session_id"
        case resultReport = "result_report"
        case waitUntil = "wait_until"
        case watchedAt = "watched_at"
        case backgroundAt = "background_at"
        case summarySessionID = "summary_session_id"
        case lastWords = "last_words"
    }
}

/// One link tag as the server names it (`src/core/link-tags.ts` LinkTagView): "Fix plan r5b",
/// kind "plan", the doc icon, the whole path or URL.
struct LinkTagView: Codable, Equatable {
    let tag: String
    let name: String
    let kind: String
    /// doc | review | ticket | thread | link
    let group: String?
    let target: String
    /// The target is a file path, else a URL.
    let file: Bool?
    /// The file is no longer there (absent when nobody knows).
    let gone: Bool?
}

/// The CEO's or a VP's core instructions (`Task.org_instructions`), when they were set, and who
/// wrote them: the user (`by` "human", or absent on older rows) or an agent (`by` "task:<id>" or
/// "agent", with `by_name` as the user reads it).
struct OrgInstructions: Codable, Equatable {
    let text: String
    let at: String?
    var by: String? = nil
    var byName: String? = nil
    /// An agent wrote them because the user asked (override_user): they count as the user's.
    var forUser: Bool? = nil

    private enum CodingKeys: String, CodingKey {
        case text, at, by
        case byName = "by_name"
        case forUser = "for_user"
    }

    var byUser: Bool { by == nil || by == "human" }
    /// The user's words (written by them, or for them): they replace Walnut's default.
    var usersWords: Bool { byUser || forUser == true }

    /// "you", or the agent's name when it wrote them.
    var author: String {
        guard !byUser else { return "you" }
        let name = byName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? "an agent" : name
    }
}

/// Envelope for the endpoints answering { task: <full row> }.
struct TaskDetailEnvelope: Codable {
    let task: TaskDetail
}

/// POST /v1/tasks/:id/star → { task, starred }.
struct TaskStarred: Codable {
    let starred: Bool
}

/// Rows in batch results decode leniently (the server sends full core rows).
struct BatchTaskRow: Codable {
    let id: String
    let title: String?
}

struct BatchFailure: Codable {
    let id: String?
    let error: String?
}

/// POST /v1/tasks/batch/phase → partial success by design.
struct BatchPhaseResult: Codable {
    let changed: [BatchTaskRow]
    let failed: [BatchFailure]
    let syncFailed: [String]?
}

/// POST /v1/tasks/batch/delete → partial success by design.
struct BatchDeleteResult: Codable {
    let deleted: [BatchTaskRow]
    let failed: [BatchFailure]
}

/// GET /v1/focus/tasks (and the reorder/tier setters) → tier split of task ids.
struct FocusTierResult: Codable {
    let pinnedTasks: [String]
    let focusTasks: [String]?
    let satelliteTasks: [String]?
    let backlogTasks: [String]?
    let waitTasks: [String]?
    let customTierTasks: [String: [String]]?

    private enum CodingKeys: String, CodingKey {
        case pinnedTasks = "pinned_tasks"
        case focusTasks = "focus_tasks"
        case satelliteTasks = "satellite_tasks"
        case backlogTasks = "backlog_tasks"
        case waitTasks = "wait_tasks"
        case customTierTasks = "custom_tier_tasks"
    }
}

/// POST/DELETE /v1/focus/tasks/:id → { pinned_tasks }.
struct FocusPinResult: Codable {
    let pinnedTasks: [String]

    private enum CodingKeys: String, CodingKey {
        case pinnedTasks = "pinned_tasks"
    }
}

// MARK: - Personal AI conversation management

/// PATCH /v1/conversations/:id → { conversation } (lenient subset).
struct ConversationPatched: Codable {
    struct Meta: Codable {
        let id: String
        let title: String?
        let pinned: Bool?
    }

    let conversation: Meta
}

/// POST /v1/conversations/:id/stop → { stopped, questionCancelled }.
struct ConversationStopped: Codable {
    let stopped: Int
    let questionCancelled: Bool
}

// MARK: - Global search

/// GET /v1/search → { results, tasks? } (an old REPLICA answers 501 not_supported_cloud).
struct GlobalSearchResult: Codable, Identifiable, Equatable {
    let type: String // "task" | "memory" | "session"
    let resultId: String?
    let title: String
    let snippet: String?
    let score: Double?
    /// The task a session row's transcript belongs to (a task row's own id is `resultId`).
    var taskId: String? = nil
    /// The field the best keyword match was in; `id` / `session_id` / … mean the
    /// query was an identifier, which answers exactly what was typed.
    var matchField: String? = nil
    /// The server's coverage tier for a multi-word query (0-4, 4 = every rare term
    /// is in the document), even when the short snippet cannot show them all.
    var coveredTermHits: Double? = nil

    private enum CodingKeys: String, CodingKey {
        case type, title, snippet, score
        // The doc says `id?` but the live server emits typed keys.
        case genericId = "id"
        case taskId, sessionId, matchField, coveredTermHits
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        title = try c.decode(String.self, forKey: .title)
        snippet = try c.decodeIfPresent(String.self, forKey: .snippet)
        score = try c.decodeIfPresent(Double.self, forKey: .score)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        resultId = try c.decodeIfPresent(String.self, forKey: .genericId)
            ?? taskId
            ?? c.decodeIfPresent(String.self, forKey: .sessionId)
        matchField = try c.decodeIfPresent(String.self, forKey: .matchField)
        coveredTermHits = try c.decodeIfPresent(Double.self, forKey: .coveredTermHits)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(type, forKey: .type)
        try c.encode(title, forKey: .title)
        try c.encodeIfPresent(snippet, forKey: .snippet)
        try c.encodeIfPresent(score, forKey: .score)
        try c.encodeIfPresent(resultId, forKey: .genericId)
        try c.encodeIfPresent(taskId, forKey: .taskId)
        try c.encodeIfPresent(matchField, forKey: .matchField)
        try c.encodeIfPresent(coveredTermHits, forKey: .coveredTermHits)
    }

    init(
        type: String, resultId: String?, title: String, snippet: String?, score: Double?,
        taskId: String? = nil, matchField: String? = nil, coveredTermHits: Double? = nil
    ) {
        self.type = type
        self.resultId = resultId
        self.title = title
        self.snippet = snippet
        self.score = score
        self.taskId = taskId
        self.matchField = matchField
        self.coveredTermHits = coveredTermHits
    }

    /// The task this row is about: a task row's own id, a session row's owning
    /// task. nil for memory rows and for a session no task owns.
    var ownerTaskId: String? {
        switch type {
        case "task": return resultId
        case "session": return taskId
        default: return nil
        }
    }

    // Search results have no guaranteed id — synthesize a stable-enough one.
    var id: String { "\(type)|\(resultId ?? title)" }
}

struct GlobalSearchResponse: Codable {
    let results: [GlobalSearchResult]
    /// `tasks=1`: the task each row names, completed ones included (the phone's own
    /// list holds only 14 days of those). Absent from an older server.
    var tasks: [WalnutTask]? = nil
    /// The companion answered from its own copy while the Mac is away: keyword
    /// matches only, no semantic ranking, no transcripts.
    var offline: Bool? = nil
    /// The query is one link (a review's number or URL): who made it. Absent for any other query.
    var links: [LinkFound]? = nil
}

// MARK: - Error helpers (Wave 1 codes)

extension APIError {
    /// 409 — the session owns armed recurring crons; retry terminate with force.
    var isCronOwner: Bool { code == "cron_owner" }
    /// 501 — the endpoint can't run on a cloud REPLICA (needs the Mac online).
    var isNotSupportedCloud: Bool { code == "not_supported_cloud" }
}
