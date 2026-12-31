import SwiftUI

/// Action needed under a task's row, the phone's copy of the web's block (web
/// components/actions/ActionNeeded.tsx, server core/action-needed.ts): one line per thing the task
/// asks of the user, its kind and what it asks, its answer right there, and its own Snooze.
///
/// Each kind is answered the way the phone already answers it (`ActionNeededModel.answer`): an
/// approval in its sheet (one tap), a letter's actions, a one-question
/// prompt's options; the rest open the task's session, where its own card answers it.
///
/// Each item also takes the user's words in its own box, always shown (`ReplyBox`, the web's
/// ask card): `@` names a task or a session, `/` lists the asking session's commands, pictures
/// go with the words. What the words do per kind is `ActionNeededModel.words`.
/// tests/core/action-needed-ratchet.test.ts reads `ActionNeededModel.answer` for every kind.
enum ActionNeededModel {
    enum Answer: Equatable { case approvalSheet, letterOptions, promptOptions, askOptions, openSession }

    /// How a kind is answered on the phone's row.
    static func answer(_ item: WalnutActionItem) -> Answer {
        switch item.kind {
        case "approval": return .approvalSheet
        case "letter": return (item.options ?? []).isEmpty ? .openSession : .letterOptions
        case "question": return (item.options ?? []).isEmpty || item.multi == true || item.question == nil ? .openSession : .promptOptions
        // An ask in its one-click shape gets its keys, as on the web (org-ask-form.ts formOptions);
        // one of several picks or words only is answered in its box or its session.
        case "ask": return askOptions(item).isEmpty ? .openSession : .askOptions
        case "permission", "choice": return .openSession
        default: return .openSession
        }
    }

    /// The status's own Needs you line is one of its items (the block says it); a failure or a
    /// person's own mark is no item, so its line stays (server action-needed.ts ownLineIsItem).
    static func ownLineIsItem(_ s: WalnutUserStatus?) -> Bool {
        guard let s, s.state == "needs", let source = s.source else { return false }
        let kinds: [String: [String]] = [
            "prompt": ["question", "permission"], "letter": ["letter"], "choice": ["choice"],
            "session": ["ask"], "approval": ["approval"],
        ]
        guard let mine = kinds[source] else { return false }
        return (s.actions ?? []).contains { mine.contains($0.kind) }
    }

    /// An ask's keys: Yes and No for a yes/no ask, a one-pick ask's own options, else none.
    static func askOptions(_ item: WalnutActionItem) -> [WalnutAskOption] {
        switch item.formKind {
        case "yes_no": return [.init(id: "yes", label: "Yes"), .init(id: "no", label: "No")]
        case "single": return item.options ?? []
        default: return []
        }
    }

    static func label(_ kind: String) -> String {
        switch kind {
        case "approval": return "Approval"
        case "question": return "Question"
        case "permission": return "Permission"
        case "letter": return "Letter"
        case "choice": return "Choice"
        case "ask": return "Ask"
        default: return "Action"
        }
    }

    /// How an item's words box answers it (the web's OrgInlineAnswer, one rule per kind).
    enum Words: Equatable {
        /// A reply to the letter: it answers the letter as a pick does.
        case letterReply
        /// A message to its session; the approval still waits for Approve or Deny.
        case approvalNote
        /// The tool step is declined with the words (what to do instead).
        case declineStep
        /// The one question's answer, in the user's words.
        case questionAnswer
        /// A message to its session: `Answer to "<summary>": <words>`.
        case sessionAnswer
        /// No box: the item is answered in its session (a prompt of several questions).
        case none
    }

    static func words(_ item: WalnutActionItem, hasSession: Bool) -> Words {
        switch item.kind {
        case "letter": return .letterReply
        case "approval": return hasSession ? .approvalNote : .none
        case "permission": return hasSession ? .declineStep : .none
        case "question": return hasSession && item.question != nil ? .questionAnswer : .none
        default: return hasSession ? .sessionAnswer : .none
        }
    }

    /// What his Acknowledge of a decision he can close without choosing waits under (`OrgDecisionAck`). Nil: it has none, an
    /// approval, a tool's permission or its question, and one that does not say enough to tell. A letter is asked itself
    /// (`Letter.takesAck`), as on its own page: the item does not say which letters only their own keys end.
    static func ackKey(_ item: WalnutActionItem, taskId: String, hasSession: Bool, letter: Letter?, replyEnds: Bool) -> String? {
        switch item.kind {
        case "letter": return letter?.id == item.id && letter?.takesAck(replyEnds: replyEnds) == true ? OrgDecisionAck.letterKey(item.id) : nil
        case "ask": return hasSession ? OrgDecisionAck.askKey(item.id, in: taskId) : nil
        case "choice": return item.board.map { OrgDecisionAck.boardKey($0, item.id) }
        default: return nil
        }
    }

    /// The decision `item` asks, as its card draws it.
    static func question(_ item: WalnutActionItem) -> OrgDecisionAck.Question? {
        .init(item.summary, (item.kind == "ask" ? askOptions(item) : item.options ?? []).map(\.label))
    }

    /// His Acknowledge of `item` as it goes: to the letter, to that Board (a message to the session would leave it open there), else to
    /// the session that asks.
    static func ackWords(_ item: WalnutActionItem, sessionId: String?, messageId: String) -> KeptWrites.Words {
        let way: OrgThreadHeld.Way? = switch item.kind {
        case "letter": .letterWords(id: item.id, text: OrgDecisionAck.text)
        case "choice": .board(owner: item.board ?? "", id: item.id, option: nil, text: OrgDecisionAck.text)
        default: nil
        }
        return .init(sessionId: sessionId ?? "", messageId: messageId,
                     text: way == nil ? sessionMessage(.sessionAnswer, summary: item.summary, text: OrgDecisionAck.text) : OrgDecisionAck.text, way: way)
    }

    /// What the card says of an Acknowledge that did not close its decision, which it still draws. Nil: it is over.
    static func line(_ receipt: OrgDecisionAck.Receipt) -> String? {
        switch receipt {
        case .queued: return heldLine
        case .failed: return OrgDecisionAck.notSent
        case .taken, .elsewhere: return nil
        }
    }

    /// Where the pages stand once an answer to another one than the page shown came back: on the page shown.
    static func stays(_ ids: [String], at: (id: String, index: Int)?) -> (id: String, index: Int)? {
        let i = pageIndex(ids, at: at)
        return ids.indices.contains(i) ? (ids[i], i) : at
    }

    /// The why's width before Expand (`OrgThreadModel.width`: a CJK character counts two): about
    /// four lines on a phone's row, where the web's wider card shows two.
    static let detailBudget = 140

    static func placeholder(_ words: Words) -> String {
        switch words {
        case .letterReply: return "Reply…"
        case .approvalNote: return "Tell it something (Approve still needed)"
        case .declineStep: return "Tell it what to do instead"
        case .questionAnswer: return "Your answer"
        case .sessionAnswer, .none: return "Reply…"
        }
    }

    /// An approval's line says what its sheet leads with (Approval.lead) and the lines under it, from
    /// the one ApprovalCenter, so the summary Walnut writes shows here once it lands; any other item,
    /// or an approval the center has not read yet, says its own words.
    static func lineWords(_ item: WalnutActionItem, approval: Approval?) -> (summary: String, detail: String?) {
        guard item.kind == "approval", let a = approval, a.id == item.id else { return (item.summary, item.detail) }
        let under = a.underLead
        return (a.lead.text, under.isEmpty ? nil : under.joined(separator: "\n"))
    }

    /// The message a session gets for words that answer `summary` (server askAnswerText).
    static func answerMessage(summary: String, words: String) -> String {
        "Answer to \"\(summary)\": \(words)"
    }

    static func approvalMessage(summary: String, words: String) -> String {
        "About the approval \"\(summary)\": \(words)"
    }

    /// Whether the box lists the session's `/` commands: only where its words reach the
    /// session as a message of their own (`sessionMessage`). A declined step's words and a
    /// question's answer are tool answers, where a command never runs.
    static func takesCommands(_ words: Words) -> Bool {
        switch words {
        case .approvalNote, .sessionAnswer, .letterReply: return true
        case .declineStep, .questionAnswer, .none: return false
        }
    }

    /// The message a session gets for an approval note or an answer. Words that start with a
    /// `/` command go as they are: the session runs a command only at the start of a message,
    /// so the `Answer to "..."` wrapper would turn it into plain text.
    static func sessionMessage(_ words: Words, summary: String, text: String) -> String {
        if text.hasPrefix("/") { return text }
        return words == .approvalNote
            ? approvalMessage(summary: summary, words: text)
            : answerMessage(summary: summary, words: text)
    }

    /// The snooze presets, the web's "In 1 hour" first.
    static func presets(now: Date = Date(), calendar: Calendar = .current) -> [(id: String, label: String, until: Date)] {
        let nine = { (d: Date) in calendar.date(bySettingHour: 9, minute: 0, second: 0, of: d) ?? d }
        let tomorrow = nine(calendar.date(byAdding: .day, value: 1, to: now) ?? now)
        let weekday = calendar.component(.weekday, from: now) // 1 = Sunday
        let toMonday = ((9 - weekday) % 7 == 0) ? 7 : (9 - weekday) % 7
        let monday = nine(calendar.date(byAdding: .day, value: toMonday, to: now) ?? now)
        return [
            ("one-hour", "In 1 hour", now.addingTimeInterval(3600)),
            ("three-hours", "In 3 hours", now.addingTimeInterval(3 * 3600)),
            ("tomorrow", "Tomorrow 9:00", tomorrow),
            ("next-week", "Next week", monday),
        ]
    }

    /// One ask answered from here: the item as it was, what was said, its place among the pages,
    /// and the asks shown with it (it stays only beside one of them; a later ask starts afresh).
    struct Answered: Equatable {
        var item: WalnutActionItem
        var said: String?
        var index: Int
        var peers: [String]
        /// The server keeps the answer for a Mac that is away (the companion's bank): its session
        /// gets it when the Mac is back.
        var held = false
        /// The status has dropped it since, so the same id coming back is a new ask.
        var gone = false
    }

    /// What an answer the server keeps for an away Mac says under it. Said of the moment it was
    /// sent, so it stays true once the Mac is back and the session has it.
    static let heldLine = "Your Mac was away, so Walnut kept it: its session gets it once your Mac is back."

    /// The pages (the web's ask-pages.ts pagesOf): the task's asks in their order, one shown at a
    /// time, with the ones answered here kept at their place while an ask shown with them is open.
    static func pages(_ items: [WalnutActionItem], answered: [String: Answered]) -> [WalnutActionItem] {
        let open = Set(items.map(\.id))
        var pages = items
        let gone = answered.values
            .filter { a in !open.contains(a.item.id) && a.peers.contains { open.contains($0) } }
            .sorted { $0.index < $1.index }
        // After the last page that came before it when it was answered (the web's rule).
        for a in gone {
            let before = Set(a.peers.prefix(max(a.index, 0)))
            let at = (pages.lastIndex { before.contains($0.id) }).map { $0 + 1 } ?? 0
            pages.insert(a.item, at: at)
        }
        return pages
    }

    /// The marks that still hold (the web's liveMarks). A mark whose id is asked again is dropped, so that ask reads open: back
    /// after the status dropped it, asked anew by the records (its report began to ask it later, or another refused close left
    /// it), or reworded. An older server sends no `since`: there the other three tell.
    static func liveMarks(_ items: [WalnutActionItem], answered: [String: Answered]) -> [String: Answered] {
        let byId = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return answered.filter { entry in
            guard let now = byId[entry.key] else { return true }
            let was = entry.value.item
            if entry.value.gone || now.summary != was.summary || (now.detail ?? "") != (was.detail ?? "") { return false }
            if let a = was.since, let b = now.since, b > a { return false }
            if let a = was.hold, let b = now.hold, b != a { return false }
            return true
        }
    }

    /// The marks after the status said `items` (the web's noteAsksNow): one whose ask it dropped learns it is gone, and one that
    /// no longer holds is dropped for good.
    static func noted(_ items: [WalnutActionItem], answered: [String: Answered]) -> [String: Answered] {
        let open = Set(items.map(\.id))
        return Dictionary(uniqueKeysWithValues: liveMarks(items, answered: answered).map { id, mark in
            var mark = mark
            if !open.contains(id) { mark.gone = true }
            return (id, mark)
        })
    }

    /// The page to show (pageIndex): the kept one, else the one now at its place, never past the end.
    static func pageIndex(_ ids: [String], at: (id: String, index: Int)?) -> Int {
        guard !ids.isEmpty, let at else { return 0 }
        if let i = ids.firstIndex(of: at.id) { return i }
        return min(max(at.index, 0), ids.count - 1)
    }

    /// The words a screen reader hears for the page shown.
    static func placeText(_ index: Int, of count: Int) -> String { "Decision \(index + 1) of \(count)" }

    static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return iso.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
}

private struct SnoozeBody: Encodable { let until: String? }
private struct SnoozeAnswer: Decodable { let task_id: String? }

/// The card (design 1 of ten, chosen 2026-11-20; the web's
/// ask-card.css): the family's frosted card (`.walnutCard(frosted: true)`), a 7pt orange dot for
/// "needs you". Its answer (design 2 of ten whole-card designs, chosen 2026-11-21), drawn with the
/// phone's one button family (`WalnutButtonStyle`): the options as a list of rows, the one main
/// action in the accent, the box under them, "Snooze ▾" as a quiet tool at the right of the last
/// line. One ask at a time: each ask is its own page with its own words, options and box, "‹ 1/3 ›" beside Snooze
/// pages through them, and an answered page stays, marked with what was said.
struct ActionNeededView: View {
    let task: WalnutTask
    let items: [WalnutActionItem]
    var onOpenSession: () -> Void = {}

    @Environment(TasksStore.self) private var store: TasksStore?
    @Environment(InboxStore.self) private var inbox: InboxStore?

    /// Answered from here: kept, marked with what was said, until no open ask is left.
    @State private var answered: [String: ActionNeededModel.Answered] = [:]
    /// The page shown: its ask, and its place (a page that left gives its place to the next).
    @State private var at: (id: String, index: Int)?
    @State private var snoozed: [String: Date?] = [:]
    @State private var error: String?
    @State private var answerFields = AnswerFields()
    /// A line under an item its words reached without answering it (an approval's note).
    @State private var notes: [String: String] = [:]
    /// The asks whose why is opened whole (Expand).
    @State private var wholeDetail: Set<String> = []
    /// What the open asks were when the X folded the card (`foldSignature`): it stays one line while
    /// they are the same, and opens by itself for a new ask. The asks stay open and the task's.
    @State private var foldedAt: String?
    /// The approvals of these asks as the center last held them: an answered one keeps the words it
    /// showed after the center lets it go.
    @State private var seenApprovals: [String: Approval] = [:]

    /// The marks that still hold: the same id asked again is a new, open ask.
    private var marks: [String: ActionNeededModel.Answered] { ActionNeededModel.liveMarks(items, answered: answered) }
    private var pages: [WalnutActionItem] { ActionNeededModel.pages(items, answered: marks) }

    var body: some View {
        let pages = self.pages
        let index = ActionNeededModel.pageIndex(pages.map(\.id), at: at)
        let marks = self.marks
        if pages.contains(where: { marks[$0.id] == nil }) {
            let item = pages[index]
            let signature = Self.foldSignature(pages, marks: marks)
            AskFold(
                folded: Binding(get: { foldedAt == signature }, set: { foldedAt = $0 ? signature : nil }),
                accessibilityID: "action.folded.\(task.id)"
            ) {
                VStack(alignment: .leading, spacing: 8) {
                    line(item, index: index, count: pages.count)
                    if let error {
                        Text(error).font(.caption2).foregroundStyle(Theme.decideText)
                    }
                }
                // The family's card that asks: frosted, `Theme.Radius.card` corners, a hairline.
                .walnutCard(frosted: true)
                // What waits on the person keeps the app's colour, in a chat too (the web's
                // `.action-needed.is-strip` in chat-palette.css).
                .walnutPalette(.app)
                // Paged by its two arrows only for now. A sideways swipe (the web's) waits until it is
                // proven on the simulator not to set off the row's own swipe actions (a full swipe right
                // marks the task Done, BoardRowGestures) or the Tasks drawer's leftward close.
                .accessibilityElement(children: .contain)
                .accessibilityLabel(pages.count > 1 ? ActionNeededModel.placeText(index, of: pages.count) : "Action needed")
                .accessibilityIdentifier("board.row.actions.\(task.id)")
            }
            // An approval whose summary Walnut is still writing reads the center again a few times, as
            // its sheet does, so the summary takes the request's line's place here once written.
            .task(id: awaitingSummary) {
                guard awaitingSummary else { return }
                for _ in 0..<4 {
                    try? await Task.sleep(for: .seconds(2))
                    if Task.isCancelled { return }
                    await ApprovalCenter.shared.refresh()
                }
            }
            .onChange(of: items, initial: true) { _, now in
                let marks = ActionNeededModel.noted(now, answered: answered)
                if marks != answered { answered = marks }
            }
            .onChange(of: ApprovalCenter.shared.pending, initial: true) { _, now in
                for a in now where items.contains(where: { $0.id == a.id }) { seenApprovals[a.id] = a }
            }
        }
    }

    /// An approval among these asks whose summary Walnut has not written yet (Approval.awaitsSummary),
    /// or one the center has not read yet.
    private var awaitingSummary: Bool {
        items.contains { item in
            item.kind == "approval" && (ApprovalCenter.shared.pending.first { $0.id == item.id }?.awaitsSummary ?? true)
        }
    }

    /// The open asks, by id and words: a new or reworded one opens a folded card again.
    private static func foldSignature(_ pages: [WalnutActionItem], marks: [String: ActionNeededModel.Answered]) -> String {
        pages.filter { marks[$0.id] == nil }.map { "\($0.id)|\($0.summary)" }.joined(separator: "\n")
    }

    /// The X: folds the card to one line while these asks are the open ones.
    private func foldCard() {
        foldedAt = Self.foldSignature(pages, marks: marks)
    }

    /// One page on (+1) or back (-1), said to a screen reader.
    private func go(_ delta: Int, pages: [WalnutActionItem], from index: Int) {
        let to = min(max(index + delta, 0), pages.count - 1)
        guard to != index else { return }
        at = (pages[to].id, to)
        AccessibilityNotification.Announcement(ActionNeededModel.placeText(to, of: pages.count)).post()
    }

    /// Answered from here: its page stays, marked with what was said.
    private func markAnswered(_ item: WalnutActionItem, said: String?) {
        let pages = self.pages
        let i = pages.firstIndex { $0.id == item.id } ?? 0
        let words = said?.trimmingCharacters(in: .whitespacesAndNewlines)
        // An answer that comes back late leaves him on the page he went to since.
        at = ActionNeededModel.stays(pages.map(\.id), at: at)
        answered[item.id] = .init(item: item, said: (words?.isEmpty ?? true) ? nil : words, index: i,
                                  peers: pages.map(\.id).filter { $0 != item.id })
    }

    /// One answer's words to its session, under one message id until the server took them: a retry
    /// after a lost answer is the same send (the server runs an id once), never a second one, also
    /// after the page was left (`SendAttemptIds`, on disk). Other words or pictures on the same ask
    /// go as a send of their own.
    private func sendToSession(_ sid: String, _ item: WalnutActionItem, _ text: String,
                               images: [ImagePayload]) async throws -> SessionSendReceipt {
        let key = "ask-send:\(task.id):\(item.id)"
        let messageId = SendAttemptIds.id(key, fingerprint: SendAttemptIds.fingerprint(text, images: images))
        do {
            let receipt = try await WalnutAPI().sendSessionMessage(id: sid, text: text, images: images, messageId: messageId, hold: item.hold)
            SendAttemptIds.taken(key, id: messageId)
            return receipt
        } catch {
            SendAttemptIds.settle(key, id: messageId, after: error)
            throw error
        }
    }

    /// The server keeps the answer for an away Mac: its page says so under what was said.
    private func markHeld(_ item: WalnutActionItem, _ held: Bool) {
        guard held else { return }
        answered[item.id]?.held = true
    }

    /// Its send failed: open again, where he is.
    private func reopen(_ item: WalnutActionItem) {
        at = ActionNeededModel.stays(pages.map(\.id), at: at)
        answered.removeValue(forKey: item.id)
    }

    private func until(_ item: WalnutActionItem) -> Date? {
        // A snooze set here reads at once; one that ran out reads as none, wherever it was set.
        let at: Date? = snoozed[item.id] ?? ActionNeededModel.date(item.snoozedUntil)
        return at.flatMap { $0 > Date() ? $0 : nil }
    }

    @ViewBuilder
    private func line(_ item: WalnutActionItem, index: Int, count: Int) -> some View {
        let later = until(item)
        let done = marks[item.id]
        let shown = ActionNeededModel.lineWords(item, approval: ApprovalCenter.shared.pending.first { $0.id == item.id } ?? seenApprovals[item.id])
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                // "Needs you": the card's one colour. Grey while put aside, a ring once answered.
                Circle()
                    .fill(done != nil ? Color.clear : later == nil ? Theme.warning : Color.secondary)
                    .overlay { if done != nil { Circle().strokeBorder(Color.secondary, lineWidth: 1.2) } }
                    .frame(width: 7, height: 7)
                    .padding(.top, 6)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(ActionNeededModel.label(item.kind))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    // The agent's own words: markdown and file links as everywhere else (LetterAgentTextTests).
                    // Whole, never cut to one line: the full title has to be readable here.
                    // Its own height in the list's cell, or the cell measures it one line high.
                    Text(MarkdownParser.inline(shown.summary))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(later == nil && done == nil ? .primary : .secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .handlingFilePathLinks(task: task, field: .needs)
                        .accessibilityIdentifier("action.summary.\(item.id)")
                    // Its why, as on the web's card: about four lines, then Expand opens it whole here.
                    if let detail = shown.detail, !detail.isEmpty, done == nil {
                        let fold = OrgThreadModel.preview(detail, budget: ActionNeededModel.detailBudget)
                        let whole = wholeDetail.contains(item.id)
                        Text(MarkdownParser.inline(whole || fold == nil ? detail : fold!))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .handlingFilePathLinks(task: task, field: .needs)
                            .accessibilityIdentifier("action.detail.\(item.id)")
                            .padding(.top, 2)
                        if fold != nil {
                            FoldToggle(whole: Binding(get: { whole }, set: { on in
                                if on { wholeDetail.insert(item.id) } else { wholeDetail.remove(item.id) }
                            }), id: "action.detail.\(item.id)")
                        }
                    }
                }
                Spacer(minLength: 0)
                // Folds the card to one line; never an answer, never a snooze.
                NoticeCloseButton("action.fold.\(item.id)", label: "Hide: the ask still waits", action: foldCard)
            }
            if let done {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "checkmark").font(.caption.weight(.semibold))
                    // On the words: on the row it would take the arrows' own names.
                    Group {
                        if OrgDecisionAck.reads(done.said) {
                            Text(OrgDecisionAck.outcome)
                        } else if let said = done.said {
                            Text("Answered: ").foregroundStyle(.secondary) + Text(said).foregroundStyle(.primary)
                        } else {
                            Text("Answered")
                        }
                    }
                    .accessibilityIdentifier("action.answered.\(item.id)")
                    Spacer(minLength: 0)
                    pager(index: index, count: count)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                if done.held {
                    Text(ActionNeededModel.heldLine).font(.caption2).foregroundStyle(.secondary)
                        .accessibilityIdentifier("action.held.\(item.id)")
                }
            } else if let later {
                HStack(spacing: 8) {
                    Text("Snoozed until \(later.formatted(date: .abbreviated, time: .shortened))\(item.blocking == true ? " · its session waits on it" : "")")
                        .font(.caption2).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    pager(index: index, count: count)
                    Button {
                        Task { await snooze(item, nil) }
                    } label: {
                        Label("Unsnooze", systemImage: "clock")
                    }
                    .buttonStyle(.walnut(.tool, size: .small))
                    .accessibilityIdentifier("action.unsnooze.\(item.id)")
                }
            } else {
                // Its options or key first, the words box under them, then the pager and Snooze at
                // the right of the last line.
                let ack = ackKeys(item)
                Group { answer(item); wordsBox(item) }
                    .modifier(OrgAckStayInert()).environment(\.orgAckStayed, ack?.stage != nil)
                let last = HStack(spacing: 8) { Spacer(minLength: 0); tools(item, index: index, count: count) }
                if let ack {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { OrgDecisionAckKey(keys: ack); last.fixedSize() }
                        VStack(alignment: .trailing, spacing: 8) { OrgDecisionAckKey(keys: ack); last }
                    }
                } else { last }
                if ack?.waits == true { OrgKeptHereLine() }
                if let note = notes[item.id] {
                    Text(note).font(.caption2).foregroundStyle(.secondary)
                        .accessibilityIdentifier("action.note.\(item.id)")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("action.item.\(item.kind).\(item.id)")
    }

    /// The pager and Snooze, at the right of the card's last line.
    @ViewBuilder
    private func tools(_ item: WalnutActionItem, index: Int, count: Int) -> some View {
        pager(index: index, count: count)
        Menu {
            ForEach(ActionNeededModel.presets(), id: \.id) { p in
                Button(p.label) { Task { await snooze(item, p.until) } }
            }
        } label: {
            WalnutMenuLabel(title: "Snooze")
        }
        .walnutMenuTouch()
        .buttonStyle(.walnut(.tool, size: .small))
        .accessibilityIdentifier("action.snooze.\(item.id)")
    }

    /// "‹ 1/3 ›" beside Snooze, when the task asks more than one thing.
    @ViewBuilder
    private func pager(index: Int, count: Int) -> some View {
        if count > 1 {
            let pages = self.pages
            HStack(spacing: 0) {
                Button { go(-1, pages: pages, from: index) } label: { Image(systemName: "chevron.left") }
                .disabled(index == 0)
                .accessibilityLabel("Previous decision")
                .accessibilityIdentifier("action.page.prev.\(task.id)")
                Text("\(index + 1)/\(count)")
                    .font(Theme.TextSize.sm.monospacedDigit())
                    .foregroundStyle(Theme.secondaryOnCard)
                    .accessibilityHidden(true)
                    .accessibilityIdentifier("action.page.at.\(task.id)")
                Button { go(1, pages: pages, from: index) } label: { Image(systemName: "chevron.right") }
                .disabled(index >= count - 1)
                .accessibilityLabel("Next decision")
                .accessibilityIdentifier("action.page.next.\(task.id)")
            }
            // The arrows are the family's quiet tools (28pt drawn, a 44pt touch).
            .buttonStyle(.walnut(.tool, size: .small))
        }
    }

    /// Its answer: the options as rows, or one key. An approval's Review (where Approve is) is the
    /// card's one accent key; Open stays grey.
    @ViewBuilder
    private func answer(_ item: WalnutActionItem) -> some View {
        switch ActionNeededModel.answer(item) {
        case .approvalSheet:
            Button("Review") { Task { await ApprovalCenter.shared.open(id: item.id) } }
                .buttonStyle(.walnut(.primary, size: .small))
        case .letterOptions:
            optionRows(item, item.options ?? []) { await answerLetter(item, $0, $1, $2) }
        case .promptOptions:
            optionRows(item, item.options ?? []) { await answerQuestion(item, $0, $1, $2) }
        case .askOptions:
            optionRows(item, ActionNeededModel.askOptions(item)) { await answerAsk(item, $0, $1, $2) }
        case .openSession:
            Button("Open") { onOpenSession() }
                .buttonStyle(.walnut(.secondary, size: .small))
        }
    }

    /// Each option a row of its own, full width; the recommended one filled in the accent. The words
    /// in the box under them go with the one he presses (`AnswerFields`).
    private func optionRows(_ item: WalnutActionItem, _ options: [WalnutAskOption],
                            pick: @escaping @MainActor (WalnutAskOption, String, [ImagePayload]) async -> Bool) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            ForEach(options) { o in
                Button {
                    answerFields.press([wordsKey(item)]) { words, images, _ in
                        await pick(o, words, images.isEmpty ? [] : await SelectedImage.buildPayloads(images.map(\.jpegData)))
                    }
                } label: {
                    WalnutOptionLabel(label: o.label, detail: o.detail, recommended: o.recommended == true)
                }
                .buttonStyle(.walnut(.option(recommended: o.recommended == true)))
            }
        }
    }

    /// The session the item asks from: its own, else the task's newest.
    private func sessionID(_ item: WalnutActionItem) -> String? {
        if let sid = item.sessionId, !sid.isEmpty { return sid }
        return store?.sessions.filter { $0.taskId == task.id }.max { $0.lastActiveAt < $1.lastActiveAt }?.id
    }

    private func wordsKey(_ item: WalnutActionItem) -> String { "ask-reply:\(task.id):\(item.id)" }

    /// The words box, always shown (the web's ask card): `@` names a task or session, `/` lists
    /// the asking session's commands, pictures go with the words where the answer takes them.
    @ViewBuilder
    private func wordsBox(_ item: WalnutActionItem) -> some View {
        let sid = sessionID(item)
        let words = ActionNeededModel.words(item, hasSession: sid != nil)
        if words != .none {
            let session = sid.flatMap { id in store?.sessions.first { $0.id == id } }
            ReplyBox(
                placeholder: ActionNeededModel.placeholder(words),
                draftKey: wordsKey(item),
                idPrefix: "action.reply.\(item.id)",
                scope: .init(selfTaskId: task.id, commands: sid != nil && ActionNeededModel.takesCommands(words),
                             commandsCwd: session?.cwd, commandsHost: session?.host),
                acceptsPictures: true,
                // Walnut's mic beside the words, as on every box he answers in.
                voiceBox: "ask-reply",
                // A failed send says so in its own box, which keeps the words and pictures.
                failureNote: "Not sent. Your words are still here. Try again.",
                // A board row is a `List` cell: the list opens in the row, under the field.
                listOpensBelow: true,
                answers: answerFields
            ) { text, images in
                await sendWords(item, words: words, sessionID: sid, text: text, images: images)
            }
        }
    }

    /// Its Acknowledge, which goes as words typed in its box go, with nothing he typed or picked there. Nil: it has none.
    private func ackKeys(_ item: WalnutActionItem) -> OrgDecisionAckKeys? {
        guard let key = ackKey(item) else { return nil }
        return .of(key, on: ActionNeededModel.question(item)) { on in
            .init(on: on, now: {
                // As the task asks it now: this card holds the items it was drawn with.
                store?.tasks.first { $0.id == task.id }?.userStatus?.actions?.first { $0.id == item.id && $0.kind == item.kind }.flatMap(ActionNeededModel.question)
            }, node: task.id, place: .item(kind: item.kind, id: item.id, hold: item.hold), words: { ActionNeededModel.ackWords(item, sessionId: sessionID(item), messageId: $0) },
                  send: { await acknowledge(item, $0) })
        }
    }

    private func ackKey(_ item: WalnutActionItem) -> String? {
        ActionNeededModel.ackKey(item, taskId: task.id, hasSession: sessionID(item) != nil, letter: item.kind == "letter" ? inbox?.letter(id: item.id) : nil,
                                 replyEnds: ServerClientSettings.shared.isOn("threads_answer_before_ask"))
    }

    private func acknowledge(_ item: WalnutActionItem, _ w: KeptWrites.Write) async {
        notes[item.id] = nil
        let receipt = await OrgDecisionAcks.shared.send(w, letter: { inbox?.adopt($0) })
        if let line = ActionNeededModel.line(receipt) {
            notes[item.id] = line
            AccessibilityNotification.Announcement(line).post()
        } else if receipt == .taken {
            markAnswered(item, said: OrgDecisionAck.text)
        } else {
            // Answered in the meantime: the task says what became of it.
            if item.kind == "letter" { _ = try? await inbox?.detail(id: item.id) }
            await store?.refreshBoard(origin: .poll)
        }
    }

    /// He answers it another way: his Acknowledge of it that has not gone yet goes no more.
    private func dropAck(_ item: WalnutActionItem) {
        if let key = item.kind == "letter" ? OrgDecisionAck.letterKey(item.id) : ackKey(item) { OrgDecisionAcks.shared.undo(key) }
    }

    /// Answer an item in words. True once the server took them; false keeps them in the box.
    private func sendWords(_ item: WalnutActionItem, words: ActionNeededModel.Words, sessionID sid: String?,
                           text: String, images: [SelectedImage]) async -> Bool {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            error = "Add a few words to go with the picture."
            return false
        }
        dropAck(item)
        var payloads: [ImagePayload] = []
        if !images.isEmpty { payloads = await SelectedImage.buildPayloads(images.map(\.jpegData)) }
        let api = WalnutAPI()
        error = nil
        do {
            switch words {
            case .none:
                return false
            case .letterReply:
                // One id per reply until it is taken, so a retry after a lost answer is the same reply.
                let key = "ask-letter-reply:\(item.id)"
                let clientId = SendAttemptIds.id(key, fingerprint: SendAttemptIds.fingerprint(text, images: payloads), mint: { UUID().uuidString })
                let result: LetterActionResult
                do {
                    result = try await api.replyToLetter(id: item.id, text: text, clientId: clientId, images: payloads)
                } catch {
                    SendAttemptIds.settle(key, id: clientId, after: error)
                    throw error
                }
                // On record and not handed on: his words stay in the box, and sent again they are the same reply.
                if OrgDecisionAck.receipt(result.delivery) == .failed { throw OrgThreadHeld.notHandedOn }
                SendAttemptIds.taken(key, id: clientId)
                markAnswered(item, said: text)
                markHeld(item, result.delivery?.isHeldForMac == true)
            case .approvalNote:
                guard let sid else { return false }
                let receipt = try await sendToSession(sid, item, ActionNeededModel.sessionMessage(words, summary: item.summary, text: text), images: payloads)
                notes[item.id] = receipt.queued
                    ? ActionNeededModel.heldLine + " The approval still waits for Approve or Deny."
                    : "Sent to its session. The approval still waits for Approve or Deny."
            case .declineStep:
                guard let sid else { return false }
                _ = try await api.respondSessionPermission(id: sid, requestId: item.id, allow: false, message: text, images: payloads)
                markAnswered(item, said: text)
            case .questionAnswer:
                guard let sid, let question = item.question else { return false }
                _ = try await api.respondSessionPermission(id: sid, requestId: item.id, allow: true, answers: [question: text], images: payloads)
                markAnswered(item, said: text)
            case .sessionAnswer:
                guard let sid else { return false }
                let receipt = try await sendToSession(sid, item, ActionNeededModel.sessionMessage(words, summary: item.summary, text: text), images: payloads)
                markAnswered(item, said: text)
                markHeld(item, receipt.queued)
            }
            AppLog.info("action-needed", "answered in words", [
                "taskId": task.id, "itemId": item.id, "kind": item.kind, "images": String(images.count),
            ])
            return true
        } catch {
            // The box says it under its words (`failureNote`); the block's line is for the rest.
            AppLog.warn("action-needed", "words not sent", ["taskId": task.id, "itemId": item.id, "error": String(describing: error)])
            return false
        }
    }

    private func answerLetter(_ item: WalnutActionItem, _ o: WalnutAskOption, _ words: String, _ images: [ImagePayload]) async -> Bool {
        dropAck(item)
        markAnswered(item, said: o.label)
        do {
            let result = try await WalnutAPI().answerLetter(id: item.id, actionId: o.id, freeText: words, images: images)
            markHeld(item, result.delivery?.isHeldForMac == true)
            AppLog.info("action-needed", "letter answered", ["taskId": task.id, "letterId": item.id, "actionId": o.id])
            return true
        } catch {
            reopen(item)
            self.error = "Not sent. Try again."
            return false
        }
    }

    /// An ask's key: its session hears `Answer to "<summary>": <label>. <his words>`, as from the web.
    private func answerAsk(_ item: WalnutActionItem, _ o: WalnutAskOption, _ words: String, _ images: [ImagePayload]) async -> Bool {
        guard let sid = sessionID(item) else { onOpenSession(); return false }
        dropAck(item)
        markAnswered(item, said: o.label)
        do {
            let receipt = try await sendToSession(sid, item, ActionNeededModel.answerMessage(summary: item.summary, words: AnswerFields.optionWithWords(o.label, words, joined: ". ")), images: images)
            markHeld(item, receipt.queued)
            AppLog.info("action-needed", "ask answered", ["taskId": task.id, "itemId": item.id, "option": o.id])
            return true
        } catch {
            reopen(item)
            self.error = "Not sent. Try again."
            return false
        }
    }

    private func answerQuestion(_ item: WalnutActionItem, _ o: WalnutAskOption, _ words: String, _ images: [ImagePayload]) async -> Bool {
        guard let sid = item.sessionId, let question = item.question else { onOpenSession(); return false }
        markAnswered(item, said: o.label)
        do {
            // The question's own words are its answer's key, as the session card sends them.
            _ = try await WalnutAPI().respondSessionPermission(id: sid, requestId: item.id, allow: true, answers: [question: AnswerFields.optionWithWords(o.label, words, joined: ". ")], images: images)
            AppLog.info("action-needed", "question answered", ["taskId": task.id, "requestId": item.id])
            return true
        } catch {
            reopen(item)
            self.error = "Not sent. Try again."
            return false
        }
    }

    private func snooze(_ item: WalnutActionItem, _ at: Date?) async {
        let before = snoozed[item.id]
        snoozed[item.id] = .some(at)
        do {
            let body = SnoozeBody(until: at.map { ActionNeededModel.iso.string(from: $0) })
            let path = "/tasks/\(WalnutAPI().escape(task.id))/actions/\(WalnutAPI().escape(item.id))/snooze"
            let _: SnoozeAnswer = try await WalnutAPI().send("PUT", path, body: body)
            AppLog.info("action-needed", at == nil ? "item unsnoozed" : "item snoozed", ["taskId": task.id, "itemId": item.id])
            // A snoozed approval's sheet does not open by itself when the app comes forward.
            if at != nil, item.kind == "approval" { ApprovalCenter.shared.snoozed(id: item.id) }
        } catch {
            if let before { snoozed[item.id] = before } else { snoozed.removeValue(forKey: item.id) }
            self.error = "\(at == nil ? "Unsnooze" : "Snooze") failed. Try again."
        }
    }
}
