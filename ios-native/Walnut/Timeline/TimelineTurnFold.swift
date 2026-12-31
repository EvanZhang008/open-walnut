import Foundation

/// The session timeline after turn shaping (`TimelineTurnShape`): the plan the
/// layout actor lays rows out from. Port of the web console's linear timeline
/// (`SessionChatHistory` turnShapes and its quiet folds, `fold-steps.ts`), over
/// the phone's rows. Pure, so the whole rule is testable
/// without measuring a row (`TurnFoldTests`).
///
/// What the reader gets:
///  · every stretch of quiet steps between two rows the person reads is ONE
///    folded row whatever turns it spans: turns that needed nothing, everything
///    before an answer, received and sent messages, finished steps, reasoning
///    alone. Its line counts what came in, went out and ran ("Received 12
///    messages · Sent 3 · Ran 8 tools ›", `TimelineFoldSteps`);
///  · a person's own message is always the user's bubble, holding only the
///    person's words. What Walnut added to it (its notes in front, the context
///    blocks it put first, its message hints) is hidden unless the person asked to
///    see it, for this message (the bubble's long-press item) or always (the
///    server's `ui.show_walnut_additions`); shown, each note reads as its one-line
///    description above the bubble and the rest as one "Walnut added: …" row under
///    it, which opens to each item's words (`Additions`);
///  · the message that started the session, when no person wrote it (another task's
///    hand-over, a trigger), is the first row in its own words (`openingRow`, the web's
///    `opening-message.ts`); messages received later fold as above;
///  · received messages with no step or send beside them are each their one-line
///    description, with nothing to open;
///  · a line the CLI put in itself (a loaded skill's text, a hook's added context,
///    `TimelineInjectedLines`) is a quiet step: it folds with the steps beside it,
///    and alone it is its own closed row ("Loaded skill release-notes ›").
/// Every fold starts closed and opens to its members, which keep their own rows;
/// a received member is its one-line description there too.
enum TimelineTurnFold {
    /// What a fold stands for. The row reads differently per kind.
    enum Kind: Equatable {
        /// A stretch of quiet steps: everything before a turn's answer, turns that
        /// needed nothing, received messages and finished steps between answers.
        case turn
    }

    struct Fold: Equatable {
        let kind: Kind
        /// Where the fold starts (see `locationKey`), unique in the plan.
        let key: String
        /// The closed row's words: counts of what the steps did (`TimelineFoldSteps`).
        let phrase: String
        /// The red count: failed calls and error lines apart (`TimelineFoldFailures`).
        let failures: TimelineFoldFailures
        let members: [Part]
        /// What leads the line: how long the turn worked ("Worked for 2m 16s",
        /// `TimelineFoldSteps.workedForLead`), nil when no time is known.
        var lead: String? = nil
    }

    indirect enum Part: Equatable {
        /// A row drawn as itself.
        case message(ChatMessage)
        /// A folded tool run (`TimelineToolRunFold`), unchanged.
        case run(key: String, members: [ChatMessage])
        /// A received message, drawn as its one-line description.
        case inbound(ChatMessage)
        /// The received message that started the session: its description, then its words.
        case opening(ChatMessage)
        /// An answer that was the ack line alone, inside an opened fold.
        case ack(ChatMessage)
        case fold(Fold)
        /// What Walnut added to the person's message just above (context blocks;
        /// hints only from an older server), shown: one "Walnut added: …" row that opens to each item.
        /// `key` names the message's place (`addedKey`), never its payload.
        case added(key: String, items: [WalnutAddedItem])
        /// A call a permission rule refused, lifted out above the fold it folded
        /// into, in red, where the person sees it (the web's `LiftedStep`). The call
        /// stays in the fold too.
        case lifted(ChatMessage)
    }

    /// A call that stopped on the person: a permission rule refused it (the CLI's
    /// auto mode classifier, a deny rule). The person's own no, or an interrupt,
    /// they already know of (the web's `needsPerson` / `isRuleDenied`).
    static func needsPerson(_ m: ChatMessage) -> Bool {
        guard TimelineFoldFailures.isFailedCall(m), let result = m.resultPreview else { return false }
        return result.drop(while: \.isWhitespace)
            .range(of: #"^(Permission for this action was denied|Permission to use \S+ (has been|was) denied)"#,
                   options: .regularExpression) != nil
    }

    /// Whether what Walnut added to a person's message shows. `showAll` is the
    /// server's `ui.show_walnut_additions`; otherwise a message shows it only
    /// once the person revealed it from the bubble (`isRevealed` of its key).
    struct Additions {
        var showAll = false
        var isRevealed: (String) -> Bool = { _ in false }

        /// Read off a build's input: the setting, and the reveals the view keeps
        /// among its expanded row ids (`revealRowID`).
        static func of(_ input: TimelineInput) -> Additions {
            let expanded = input.expandedRowIDs
            let scope = input.scope
            return Additions(showAll: input.showWalnutAdditions,
                             isRevealed: { expanded.contains(TimelineTurnFold.revealRowID(scope: scope, key: $0)) })
        }
    }

    /// The row id a message's reveal is remembered under in `expandedRowIDs`
    /// (the bubble's long-press item toggles it). Not a drawn row.
    static func revealRowID(scope: String, key: String) -> String {
        "\(TimelineScope.namespace(scope, key))#reveal"
    }

    /// The words "Walnut added: Rich output · Context" the shown row reads.
    static func addedPhrase(_ items: [WalnutAddedItem]) -> String {
        "Walnut added: " + items.map(\.label).joined(separator: " \u{00B7} ")
    }

    /// The person's own text of a row: without the context blocks when the server
    /// took them off (`textWithoutContext`), Walnut's notes in front still in it.
    /// The whole text when nothing came off, or when nothing of the person's is
    /// left without them (a row that is only Walnut's context is drawn as before).
    static func ownText(_ m: ChatMessage) -> String {
        guard let own = m.textWithoutContext,
              !own.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return m.text }
        return own
    }

    /// The fold's row id; `expandedRowIDs` remembers it across rebuilds and refetches.
    static func rowID(scope: String, key: String) -> String {
        "\(TimelineScope.namespace(scope, key))#fold"
    }

    /// `fromStart`: the list reaches back to the session's first row, so its opening
    /// message can be told (`openingRow`).
    /// `readAloud`: how the lines voice mode read here open (`ReadAloudRows`); their rows never fold.
    static func plan(_ messages: [ChatMessage], turns: [TimelineTurnShape.Turn], additions: Additions = Additions(),
                     readAloud: [String] = [], fromStart: Bool = false) -> [Part] {
        Planner(messages: messages, additions: additions, readAloud: readAloud, fromStart: fromStart)
            .run(turns, liveTail: false).parts
    }

    /// The row that started the session, when it is a received message; nil when a person
    /// started it (their bubble always shows), or when a reply or a compaction before it says
    /// the list lost its start: a later message is never shown as the first one.
    /// On 2026-12-22 a chat opened on "Received 1 message" with its first message hidden.
    static func openingRow(_ messages: [ChatMessage]) -> Int? {
        for (i, m) in messages.enumerated() {
            if TimelineTurnShape.isSent(m) { return TimelineTurnShape.isInbound(m) ? i : nil }
            if m.source == "compaction" || (m.kind == .injected && m.detail == "Continuation summary") { return nil }
            if !m.isUser, m.kind != .notification, m.kind != .injected { return nil }
        }
        return nil
    }

    /// The live turn a received message started, while it runs: that message (and
    /// any finished steps history already holds after it) and the calls the
    /// session is making for it are ONE row, "Received 1 message · Ran 1 tool ›",
    /// keyed exactly like the turn fold it becomes once answered, so the row and
    /// its open state carry over when the turn ends (`liveTailStart` on the web).
    struct LiveTail: Equatable {
        let key: String
        /// History's rows in it, for the phrase (the live calls are added by the caller).
        let rows: [ChatMessage]
        let members: [Part]
    }

    /// `plan`, with the list's trailing received message(s) and finished runs held
    /// back as a `LiveTail` when there is one; the caller asks only while the live
    /// turn is making calls.
    static func planLive(_ messages: [ChatMessage], turns: [TimelineTurnShape.Turn], additions: Additions = Additions(),
                         readAloud: [String] = [], fromStart: Bool = false) -> (parts: [Part], tail: LiveTail?) {
        Planner(messages: messages, additions: additions, readAloud: readAloud, fromStart: fromStart)
            .run(turns, liveTail: true)
    }

    /// A row's place, never its payload: a session row's id hashes its content,
    /// which changes when a slim read is replaced by the rich one, and a fold named
    /// by it would snap shut under the reader who opened it.
    static func locationKey(_ m: ChatMessage) -> String {
        "\(m.role)|\(m.createdAt)|\(m.kind?.rawValue ?? "")|\(m.kind == .tool ? m.text : "")"
    }

    /// A message to someone else (a send to another task, to the lead, to the inbox).
    static func isOutbound(_ m: ChatMessage) -> Bool {
        guard m.kind == .tool else { return false }
        // The server read the call as a send and named its tasks (`sentTo`), also for a
        // command where the send is not first (`walnut tools help …; walnut tools call task_send …`).
        if !(m.sentTo ?? []).isEmpty { return true }
        if m.text.hasPrefix("mcp__"), outboundOps.contains(where: { m.text.hasSuffix("__\($0)") }) { return true }
        return TimelineToolRunFold.staysOutOfRuns(name: m.text, detail: m.detail, inputPreview: m.inputPreview)
            && m.text != "ExitPlanMode" && m.text != "Write"
    }

    /// The web's sends (`detectOutboundSend` + `MESSAGE_OPS`); a Board post is a tool there.
    private static let outboundOps = ["task_send", "session_send", "org_send", "human_inbox_send",
                                      "human_inbox_reply"]

    /// What a tool chip calls a Walnut send: the web's words for it, never the MCP
    /// name (`mcp__walnut__task_send` read as raw code on an opened trigger turn).
    /// Any other tool keeps its own name.
    static func toolLabel(_ name: String) -> String {
        guard name.hasPrefix("mcp__"), let cut = name.range(of: "__", options: .backwards),
              cut.lowerBound > name.index(name.startIndex, offsetBy: 4) else { return name }
        switch String(name[cut.upperBound...]) {
        case "task_send", "session_send", "org_send": return "Sent a message"
        case "human_inbox_send": return "Wrote to your inbox"
        case "human_inbox_reply": return "Replied in your inbox"
        case "board_post": return "Posted on the Board"
        default: return name
        }
    }

    /// A step row's line icon, by the tool its chip names (`toolLabel` / `sendLabel`):
    /// the web's `toolStepIcon`, in SF Symbols.
    static func stepSymbol(_ label: String) -> String {
        switch label {
        case "Bash", "BashOutput", "KillShell", "KillBash": return "terminal"
        case "Read", "NotebookRead", "LS": return "eye"
        case "Edit", "Write", "MultiEdit", "NotebookEdit": return "pencil"
        case "Grep", "Glob", "ToolSearch": return "magnifyingglass"
        case "Agent", "Task": return "arrow.triangle.branch"
        case "WebFetch", "WebSearch": return "globe"
        case "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList": return "checklist"
        case "ScheduleWakeup", "CronCreate", "CronDelete", "CronList": return "clock"
        case "AskUserQuestion": return "questionmark.circle"
        case "Skill": return "book"
        case "Sent a message", "Wrote to your inbox", "Replied in your inbox", "Posted on the Board": return "paperplane"
        default:
            if label.hasPrefix("Sent to ") { return "paperplane" }
            if label.hasPrefix("mcp__walnut__host_exec") || label.hasPrefix("mcp__walnut__host_copy") { return "desktopcomputer" }
            if label.hasPrefix("mcp__walnut__") { return "leaf" }
            return "wrench.and.screwdriver"
        }
    }

    /// A send's chip names the task it went to ("Sent to Brief task", "Sent to Brief
    /// task +2" for a loop over three) when the server resolved it (`sentTo`); nil for
    /// any other row. The chip is one line: a second name would be cut in its middle
    /// and read as one title (the iOS gate, 2026-10-30); the opened row lists them all.
    /// On 2026-10-30 a send read "another session", which did not identify the session.
    /// A title's own " · " shows as " / ", as on the fold line (`TimelineFoldSteps`).
    static func sendLabel(_ m: ChatMessage) -> String? {
        guard isOutbound(m), let targets = m.sentTo, let first = targets.compactMap(\.title).first else { return nil }
        let more = targets.count - 1
        return "Sent to " + TimelineFoldSteps.partyName(first) + (more > 0 ? " +\(more)" : "")
    }

    static func capitalized(_ s: String) -> String {
        guard let first = s.first else { return s }
        return first.uppercased() + s.dropFirst()
    }

    /// The ack line alone: a text row with nothing else to draw.
    static func isAckOnly(_ m: ChatMessage) -> Bool {
        guard !m.isUser, m.kind == nil else { return false }
        let reading = TimelineTurnMarker.read(m.text)
        return reading.ack && reading.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// One pass over the shaped list. Tool runs are folded ONCE over the whole list
/// (a run never crosses a sent row or an answer, so it never crosses a turn), so
/// their keys stay exactly what `TimelineToolRunFold` gives them everywhere else.
private final class Planner {
    typealias Part = TimelineTurnFold.Part
    /// A part of the list and the index of its first row; nil for a note Walnut put
    /// beside a person's words (a rider), which is no row of the list.
    struct Item {
        let start: Int?
        let part: TimelineToolRunFold.Part
        init(_ start: Int?, _ part: TimelineToolRunFold.Part) { self.start = start; self.part = part }
    }
    let messages: [ChatMessage]
    let additions: TimelineTurnFold.Additions
    let readAloud: [String]
    /// The row that started the session (`TimelineTurnFold.openingRow`), which never folds.
    private let opening: Int?
    /// The list's parts with the index of their first row.
    private var parts: [(start: Int, part: TimelineToolRunFold.Part)] = []
    private var keyCounts: [String: Int] = [:]
    /// Each row's turn (its index in `turns`), for how long a fold's turn worked.
    private var turnOfRow: [Int] = []
    /// The last row the reader reads that was placed: a fold after it, in the same
    /// turn, worked from there (the person's message to the fold's last step).
    private var lastVisible: (start: Int, at: String?)?
    /// The notes Walnut put after a person's words in their line, received while the
    /// line waited: they open the work that answers it, the first rows of the next
    /// fold (the web's `carried`).
    private var carried: [ChatMessage] = []

    init(messages: [ChatMessage], additions: TimelineTurnFold.Additions, readAloud: [String], fromStart: Bool) {
        self.messages = messages
        self.additions = additions
        self.readAloud = readAloud
        opening = fromStart ? TimelineTurnFold.openingRow(messages) : nil
        var at = 0
        for part in TimelineToolRunFold.fold(messages) {
            parts.append((at, part))
            if case .run(_, let members) = part { at += members.count } else { at += 1 }
        }
    }

    func run(_ turns: [TimelineTurnShape.Turn], liveTail: Bool) -> (parts: [Part], tail: TimelineTurnFold.LiveTail?) {
        turnOfRow = Array(repeating: -1, count: messages.count)
        for (k, turn) in turns.enumerated() {
            for i in max(0, turn.start)..<min(turn.end, messages.count) { turnOfRow[i] = k }
        }
        // Where the live tail starts: back over quiet rows, at least one received.
        var end = parts.count
        // A stretch that ends on an ack is a turn already answered: the live turn
        // was started by a row history does not hold yet (the person's message
        // from another device, say), so its calls ride no earlier row.
        let answered: Bool = {
            if case .message(let m)? = parts.last?.part { return TimelineTurnFold.isAckOnly(m) }
            return false
        }()
        if liveTail, !answered {
            var s = parts.count
            var inbound = false
            while s > 0, parts[s - 1].start != opening, Self.isQuiet(parts[s - 1].part) {
                if case .message(let m) = parts[s - 1].part, TimelineTurnShape.isInbound(m) { inbound = true }
                s -= 1
            }
            if inbound { end = s }
        }
        var out: [Part] = []
        // The quiet steps since the last row the person reads: ONE row whatever
        // turns they span, so that two collapsed rows never sit next to each
        // other (2026-10-27).
        var quiet: [Item] = []
        func flushQuiet(next: Item? = nil) {
            // The notes after a person's words open the stretch that answers them.
            let riders = carried.map { Item(nil, .message($0)) }
            carried = []
            quiet = riders + quiet
            defer { quiet = [] }
            guard let first = quiet.first else { return }
            // Received messages with nothing beside them are not steps to count:
            // each reads as its one-line description, with nothing to open.
            if riders.isEmpty, Self.onlyReceived(quiet.map(\.part)) {
                out += quiet.map { member($0.part) }
                quiet.forEach(markShown)
                return
            }
            if quiet.count == 1, riders.isEmpty {
                // One run or one reasoning row already is one row; a message received
                // or sent folds, also a send inside a run (the web's `sends(part)`).
                let folds = Self.rows(first.part).contains { TimelineTurnShape.isInbound($0) || TimelineTurnFold.isOutbound($0) }
                if !folds {
                    out.append(member(first.part))
                    markShown(first)
                    return
                }
            }
            let rows = quiet.flatMap { Self.rows($0.part) }
            // A step that stopped on the person stands above the fold, red, where it is seen.
            out += rows.filter(TimelineTurnFold.needsPerson).map { Part.lifted($0) }
            var made = fold(.turn, first: first.part, phrase: TimelineFoldSteps.phrase(rows.flatMap(TimelineFoldSteps.steps)),
                            members: quiet.map { member($0.part, acks: true) },
                            failures: TimelineFoldFailures.count(rows))
            made.lead = TimelineFoldSteps.workedForLead(workedSeconds(quiet, next: next))
            out.append(.fold(made))
        }
        // A person's message right after quiet steps: the notes Walnut put in front
        // of it are messages received too, so they join that row instead of drawing
        // a second one above the bubble (the web's `ridersFolded`; 2026-10-31, Main's
        // chat read "Received 13 messages" right above "Received 2 messages").
        func person(_ item: Item) {
            // A Stop's marker right before a row the person reads (their interrupting message, the
            // agent's next words) ends the stretch it closes: it stays in view, not counted among the
            // steps, so the one sign that the tap worked is not hidden in a folded count.
            var stop: Item?
            if case .message(let m)? = quiet.last?.part, TimelineTurnShape.isStopMarker(m) { stop = quiet.removeLast() }
            var folded = false
            if additions.showAll, !quiet.isEmpty, case .message(let m) = item.part, TimelineTurnShape.isPerson(m),
               m.sentBy != nil, let split = TimelineInboundMessage.splitRiders(TimelineTurnFold.ownText(m)) {
                quiet += split.riders.enumerated().map { Item(nil, .message(Self.rider($1, of: m, at: $0))) }
                folded = true
            }
            flushQuiet(next: item)
            if let stop { out += defaultParts([stop]) }
            out += defaultParts([item], ridersFolded: folded)
        }
        // The line a Stop leaves at the very end of the page stays in view too. In the middle of a
        // stretch of work it joins that stretch like any other notice.
        let endsOnStop: Bool = {
            if case .message(let m)? = parts.last?.part { return TimelineTurnShape.isStopMarker(m) }
            return false
        }()
        func place(_ item: Item) {
            if item.start == nil || item.start != opening, Self.isQuiet(item.part) {
                if endsOnStop, case .message(let m) = item.part, m.id == messages.last?.id {
                    person(item)
                    return
                }
                quiet.append(item)
                return
            }
            person(item)
        }
        var p = 0
        for turn in turns {
            var mine: [(start: Int, part: TimelineToolRunFold.Part)] = []
            while p < end, parts[p].start < turn.end { mine.append(parts[p]); p += 1 }
            guard !mine.isEmpty else { continue }
            if turn.kind == .hidden { mine.forEach { place(Item($0.start, $0.part)) }; continue }
            let answer = turn.kind == .answered ? mine.firstIndex(where: { $0.start == turn.answer }) : nil
            guard let answerAt = answer else { mine.forEach { place(Item($0.start, $0.part)) }; continue }
            var ans = answerAt
            // The person's own message always shows.
            var lead = turn.byPerson && mine[0].start == turn.start ? 1 : 0
            if lead == 1 { person(Item(mine[0].start, mine[0].part)) }
            // So does the message that started the session, after what the CLI put in before it
            // (a hook's context makes the turn start above it).
            if let at = mine.firstIndex(where: { $0.start == opening }), at < ans {
                mine[lead...at].forEach { place(Item($0.start, $0.part)) }
                lead = at + 1
            }
            // The answer's own reasoning (the same message, split into its own row on
            // the phone) stays with the answer when nothing quiet comes before it;
            // after quiet steps, or the notes after the person's words, it is their last
            // one (the web's emitCarried with the answer's thinking).
            if ans - 1 == lead, quiet.isEmpty, carried.isEmpty, case .message(let prev) = mine[ans - 1].part, prev.kind == .thinking,
               prev.createdAt == messages[turn.answer].createdAt { ans -= 1 }
            // Before the person's own message (a turn something else started), everything
            // folds; from it on, each row by the one rule, so the session's words answering
            // the person show wherever the turn's last line is (the web's `afterPerson`,
            // fold-rows.ts; 2026-11-09, a whole answer folded under "Sent 1 · Ran 2 tools").
            let personAt = mine.firstIndex { if case .message(let m) = $0.part { return TimelineTurnShape.isPerson(m) }; return false }
            let foldTo = max(lead, min(personAt ?? ans, ans))
            // Words the voice read aloud stay on screen (until 2026-12-28 the first sentence
            // was read aloud but folded out of sight).
            for step in mine[lead..<foldTo] {
                if case .message(let m) = step.part, ReadAloudRows.holds(m, readAloud) { person(Item(step.start, step.part)) }
                else { quiet.append(Item(step.start, step.part)) }
            }
            mine[foldTo..<ans].forEach { place(Item($0.start, $0.part)) }
            flushQuiet(next: Item(mine[ans].start, mine[ans].part))
            out += defaultParts(mine[ans...answerAt].map { Item($0.start, $0.part) })
            // After the answer: each row by the one rule (a line the CLI put in, a
            // notice, a call joins the quiet steps that follow; words show).
            mine[(answerAt + 1)...].forEach { place(Item($0.start, $0.part)) }
        }
        if p < end { parts[p..<end].forEach { place(Item($0.start, $0.part)) } }
        // Quiet steps right before the live turn (a hidden turn's narration, which
        // the walk back stops at) open its row, as they will once the turn ends, so
        // the row keeps its key and open state across the turn's end. So do the
        // notes after the person's words that started it.
        let live = end < parts.count
        let lead = live ? carried.map { Item(nil, .message($0)) } + quiet : []
        if live { quiet = []; carried = [] }
        flushQuiet()
        guard live else { return (out, nil) }
        let tail = lead.map(\.part) + parts[end...].map(\.part)
        let key = fold(.turn, first: tail[0], phrase: "", members: [], failures: .none).key
        return (out, TimelineTurnFold.LiveTail(key: key, rows: tail.flatMap(Self.rows),
                                               members: tail.map { member($0, acks: true) }))
    }

    /// A placed row the reader reads: a fold after it, in the same turn, worked from there.
    private func markShown(_ item: Item) {
        guard let start = item.start else { return }
        lastVisible = (start, Self.rows(item.part).last?.createdAt)
    }

    /// How long a fold's turn worked: from the row the reader read before it, when that
    /// row is of the same turn (the person's message), else its first step, to the row
    /// after it of the same turn (the answer), else its last step (the web's emitQuiet).
    private func workedSeconds(_ items: [Item], next: Item?) -> Double? {
        guard let head = items.first(where: { $0.start != nil }), let headStart = head.start,
              let last = items.last(where: { $0.start != nil }) else { return nil }
        let turn = turnOf(headStart)
        let startAt: String?
        if let seen = lastVisible, turn != nil, turnOf(seen.start) == turn { startAt = seen.at }
        else { startAt = Self.rows(head.part).first?.createdAt }
        let endAt: String?
        if let next, let at = next.start, turn != nil, turnOf(at) == turn { endAt = Self.rows(next.part).first?.createdAt }
        else { endAt = Self.rows(last.part).last?.createdAt }
        return TimelineFoldSteps.secondsBetween(startAt, endAt)
    }

    private func turnOf(_ row: Int) -> Int? {
        guard row >= 0, row < turnOfRow.count, turnOfRow[row] >= 0 else { return nil }
        return turnOfRow[row]
    }

    /// A quiet row, the web's one rule (`fold-rows.ts`): every step of the work
    /// joins the stretch around it, in every kind of turn: a finished call (a
    /// failed one too: the fold's header counts it, "1 failed"), a message
    /// received or sent, reasoning alone, the no-action line, a line the CLI put
    /// in, a notice the runtime wrote (a turn interrupted). Only a row the person
    /// reads ends a stretch: words, the person's message, a question to them, and
    /// Claude Code's own error reply ("Claude Code: Prompt is too long"), which is how
    /// its turn ended, never a step folded away (the web's fold role "reads").
    /// A failed command must not end a stretch, or one stretch would read as
    /// three rows. Every `ChatMessage.Kind` is named here
    /// (tests/web/fold-rows.test.ts reads this switch).
    private static func isQuiet(_ part: TimelineToolRunFold.Part) -> Bool {
        switch part {
        case .run(_, let members): return members.allSatisfy(isFinishedStep)
        case .message(let m):
            if TimelineTurnShape.isInbound(m) || TimelineTurnFold.isAckOnly(m) { return true }
            switch m.kind {
            case .tool: return TimelineTurnFold.isOutbound(m) && isFinishedStep(m)
            case .thinking, .injected: return true
            case .notification: return !m.isCliError
            case nil: return false
            }
        }
    }

    /// A part drawn as itself, not regrouped: what an opened fold holds. The ack
    /// line alone reads "Acknowledged" only inside a fold; anywhere else it has
    /// nothing to draw (its row strips to nothing).
    private func member(_ part: TimelineToolRunFold.Part, acks: Bool = false) -> Part {
        switch part {
        case .run(let key, let members): return .run(key: key, members: members)
        case .message(let m):
            if TimelineTurnShape.isInbound(m) { return .inbound(m) }
            if acks, TimelineTurnFold.isAckOnly(m) { return .ack(m) }
            return .message(m)
        }
    }

    /// A row the person reads, as itself. A person's row draws only the person's
    /// words in its bubble; what Walnut added to it (its notes in front, `added`)
    /// shows only when `additions` says so: each note as its one-line description
    /// above the bubble, the rest as one row under it. Hidden, the bubble carries
    /// the long-press item that shows them (`walnutAddedToggle`).
    /// `ridersFolded`: its notes already went into the fold before it.
    private func defaultParts(_ items: [Item], ridersFolded: Bool = false) -> [Part] {
        var out: [Part] = []
        for item in items {
            defer { markShown(item) }
            guard case .message(let m) = item.part, TimelineTurnShape.isPerson(m), m.sentBy != nil else {
                if let start = item.start, start == opening, case .message(let m) = item.part { out.append(.opening(m)) }
                else { out.append(member(item.part)) }
                continue
            }
            let own = TimelineTurnFold.ownText(m)
            let split = TimelineInboundMessage.splitRiders(own)
            // The notes after the person's words in the same line (splitTrailingRiders).
            let trail = TimelineInboundMessage.splitTrailingRiders(split?.body ?? own)
            let added = m.added ?? []
            let trailing = trail?.riders ?? []
            let count = (split?.riders.count ?? 0) + trailing.count + added.count
            guard count > 0 else {
                out.append(.message(own == m.text ? m : m.replacingText(own)))
                continue
            }
            let key = addedKey(m)
            let shown = additions.showAll || additions.isRevealed(key)
            var bubble = m.replacingText(trail?.body ?? split?.body ?? own)
            if !additions.showAll {
                bubble.walnutAddedToggle = WalnutAddedToggle(count: count, shown: shown, key: key)
            }
            if shown, !ridersFolded {
                out += (split?.riders ?? []).enumerated().map { Part.inbound(Self.rider($1, of: m, at: $0)) }
            }
            out.append(.message(bubble))
            if shown, !added.isEmpty { out.append(.added(key: key, items: added)) }
            guard shown, !trailing.isEmpty else { continue }
            let after = trailing.enumerated().map { Self.rider($1, of: m, at: $0, after: true) }
            // Always shown, they open the next fold, the work that answers the words;
            // revealed for this message alone, they read under it.
            if additions.showAll { carried = after } else { out += after.map { .inbound($0) } }
        }
        return out
    }

    /// One of Walnut's notes in front of a person's message, as the message it is.
    /// Named by place: the row's own id hashes its text, which a rich read replaces.
    private static func rider(_ text: String, of m: ChatMessage, at n: Int, after: Bool = false) -> ChatMessage {
        var rider = ChatMessage(id: "rider\(after ? "-after" : "")|\(m.createdAt)|\(n)", role: "user", text: text,
                                createdAt: m.createdAt, kind: nil)
        rider.sentBy = "agent"
        return rider
    }

    /// A person's message's place, for its reveal and its "Walnut added" row: the
    /// row's own id hashes its text, which a rich read replaces.
    private func addedKey(_ m: ChatMessage) -> String {
        let base = "added|\(TimelineTurnFold.locationKey(m))"
        let n = keyCounts[base, default: 0]
        keyCounts[base] = n + 1
        return "\(base)#\(n)"
    }

    /// Parts that are all received messages: no step and no send to merge them with.
    private static func onlyReceived(_ parts: [TimelineToolRunFold.Part]) -> Bool {
        !parts.isEmpty && parts.allSatisfy {
            if case .message(let m) = $0 { return TimelineTurnShape.isInbound(m) }
            return false
        }
    }

    /// A step a quiet row may fold: anything but a question to the person
    /// (`toolRole` on the web). A failed call is a step; its fold says "N failed".
    private static func isFinishedStep(_ m: ChatMessage) -> Bool {
        guard m.kind == .tool else { return true }
        return m.text != "AskUserQuestion"
    }

    private static func rows(_ part: TimelineToolRunFold.Part) -> [ChatMessage] {
        switch part {
        case .run(_, let members): return members
        case .message(let m): return [m]
        }
    }

    private func fold(_ kind: TimelineTurnFold.Kind, first: TimelineToolRunFold.Part, phrase: String,
                      members: [Part], failures: TimelineFoldFailures) -> TimelineTurnFold.Fold {
        let head = Self.rows(first)[0]
        let prefix: String
        switch kind {
        case .turn: prefix = "turn"
        }
        let base = "\(prefix)|\(TimelineTurnFold.locationKey(head))"
        let n = keyCounts[base, default: 0]
        keyCounts[base] = n + 1
        return TimelineTurnFold.Fold(kind: kind, key: "\(base)#\(n)", phrase: phrase,
                                     failures: failures, members: members)
    }
}

extension ChatMessage {
    /// The same row drawing other words (a person's message without Walnut's riders).
    func replacingText(_ text: String) -> ChatMessage {
        var copy = ChatMessage(id: id, role: role, text: text, createdAt: createdAt, kind: kind,
                               source: source, detail: detail, resultPreview: resultPreview, agent: agent,
                               thinkingText: thinkingText, inputPreview: inputPreview, detailRef: detailRef,
                               inFlight: inFlight, answeredBy: answeredBy, isError: isError)
        copy.messageId = messageId
        copy.sentBy = sentBy
        copy.walnutMessageId = walnutMessageId
        copy.saidFor = saidFor
        copy.saidInstead = saidInstead
        copy.saidParts = saidParts
        copy.pending = pending
        copy.failed = failed
        copy.localImages = localImages
        copy.localFiles = localFiles
        copy.uploadHeld = uploadHeld
        copy.uploadFailedID = uploadFailedID
        copy.clientMessageId = clientMessageId
        copy.retryNotice = retryNotice
        copy.waitsNote = waitsNote
        copy.added = added
        copy.textWithoutContext = textWithoutContext
        copy.injectedAfter = injectedAfter
        copy.injectedBefore = injectedBefore
        copy.sentTo = sentTo
        copy.about = about
        copy.aboutTagged = aboutTagged
        copy.opensTurn = opensTurn
        copy.taskReport = taskReport
        copy.reactions = reactions
        copy.walnutAddedToggle = walnutAddedToggle
        copy.thread = thread
        copy.hidden = hidden
        copy.cards = cards
        return copy
    }
}
