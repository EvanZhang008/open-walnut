import SwiftUI

/// What the user does on a card of the lighter page; the list gives them (`OrgThreadsView.lightActs`).
struct OrgLightActs {
    /// Reads these replies: the one he presses on, or of all those he has had.
    var ack: ([OrgLightCard.Row]) -> Void = { _ in }
    /// The card's own Acknowledge.
    var ackCard: () -> Void = {}
    var undo: (_ box: String, OrgLightCard.Undo) -> Void = { _, _ in }
    /// A choice, with what he typed for the question and the draft it is in; false: not sent, his words stay.
    var pick: (OrgLightCard.Row, OrgThread.Option, String, [SelectedImage], _ draft: String?) async -> Bool = { _, _, _, _, _ in false }
    /// Closes its question with nothing chosen.
    var ackDecision: (OrgLightCard.Row) -> Void = { _ in }
    /// Folds what he handled of a Request.
    var hide: (_ request: String) -> Void = { _ in }
    var snooze: (OrgLightCard.Row, Date) -> Void = { _, _ in }
    /// What the card's three dots do to the thread.
    var edit: (OrgThreadEdit) -> Void = { _ in }
    /// "Mark unread": what he handled of it is his to read again.
    var unread: ((OrgLightCard.Row) -> Void)? = nil
    var chat: ((OrgLightCard.Row) -> Void)? = nil

    /// The draft of the card itself, and of the box of one of its replies.
    var card = ""
    func draft(_ box: String) -> String { OrgThreadFollowUpDraft.boxKey(card: card, box: box) }
    var scope = ComposerSuggestController.Scope()
    /// How far the card is drawn, kept with his words.
    var drew: () -> String? = { nil }
    /// He goes into the box that answers a reply.
    var enters: (OrgLightCard.Row?) -> Void = { _ in }
    /// What his words in a draft are for, with the reply they would answer now. `anew`: the first of them came in just now.
    var begins: (OrgLightCard.Row?, _ draft: String, _ anew: Bool) -> OrgLightWriting? = { _, _, _ in nil }
    var send: (OrgLightWriting?, _ draft: String, String, [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome = { _, _, _, _ in .notSent(nil) }
}

/// One reply of the lighter page (`OrgLight`), as a chat has it: his words at the right, the answer with no frame, and one row
/// under it.
///
///                       How often in the heat ...
///   . (the answer)
///   9:30  ...                       [ Acknowledge ]
///
/// Handled, it is grey at the same height, and the row says so with an Undo.
struct OrgLightBox: View {
    let thread: OrgThread
    let row: OrgLightCard.Row
    let now: Date
    var busy = false
    /// A reply can be put aside alone (experiment threads_conversation_status).
    var canSnooze = false
    var taskOf: (String) -> (title: String, working: Bool)? = { _ in nil }
    let acts: OrgLightActs
    /// Its words alone, for a page that draws its name, its choices and its keys itself (`OrgCardPiece`).
    var bare = false
    /// All of it stands whole: he opened what he had handled.
    var whole = false
    /// Its Request, for the word that folds it, and the title his words may be.
    var request: OrgLightCard.Request? = nil

    @OrgOpened private var his
    @State private var fields = AnswerFields()
    /// The question it drew last: its last row stays while he is in that, whatever became of the question.
    @State private var kept: OrgLightCard.Decision?
    @Environment(\.orgLightPage) private var page
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityVoiceOverEnabled) private var reader
    @ScaledMetric(relativeTo: .body) private var dotAt: CGFloat = 7

    private var box: OrgThreadBoxes.Box { row.box }
    private var ended: OrgLightCard.Ended? { row.state.ended }
    private var waits: Bool { row.state.waits }
    private var fullKey: String { OrgLightCard.fullKey(box.key) }
    private var actsKey: String { "\nacts\n\(box.key)" }
    /// Its start alone, with the lines left out counted.
    private var long: OrgLight.Long? { bare || whole || his.isOpen([fullKey]) ? nil : row.long }

    var body: some View {
        let _ = OrgThreadsPerf.count(.boxRow)
        VStack(alignment: .leading, spacing: 8) {
            hisWords
            if row.state != .words {
                VStack(alignment: .leading, spacing: 8) {
                    VStack(alignment: .leading, spacing: 8) { answer }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // The end of it: what is cut has none on the screen.
                        .background(alignment: .bottom) { if long == nil { Color.clear.frame(height: OrgHadOnScreen.line).modifier(OrgSightMark(thread.id, box)) } }
                        .foregroundStyle(waits || bare ? AnyShapeStyle(.primary) : AnyShapeStyle(OrgLightLook.quiet))
                        .overlay(alignment: .topLeading) {
                            if waits, !bare { OrgUnreadDot().offset(x: -13, y: dotAt).accessibilityElement().accessibilityLabel("Not read").accessibilityIdentifier("org.thread.box.unread") }
                        }
                    if !bare { foot }
                }
            } else if !bare, box.sending?.word != nil || his.isOpen([actsKey]) || reader {
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    if let word = box.sending?.word { Text(word).font(.footnote).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.box.waits") }
                    if his.isOpen([actsKey]) || reader { menu }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // One that is cut, or has no place for his eyes, was on no screen.
        .onAppear { OrgHadOnScreen.shared.draws(thread.id) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.box.\(box.kind.rawValue)")
    }

    // MARK: - His words

    @ViewBuilder
    private var hisWords: some View {
        ForEach(row.over + box.messages, id: \.drawnId) { m in
            let later = row.later[m.id], key = OrgLightCard.wordsKey(box.key, m.id)
            if let title = later?.title { Text(MarkdownParser.inline(title)).font(.body.weight(.semibold)).handlingFilePathLinks().accessibilityAddTraits(.isHeader) }
            if whole || bare, let to = row.replyTo[m.id] { note("Reply to: \(to)", id: "org.thread.box.replyTo").lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing) }
            // Over an answer that waits they are one line, and whole on a tap. One he is through with where it stands keeps that line, so
            // his press moves nothing; opened from its own line, it has them whole.
            let short = !bare && (waits || (ended != nil && !row.folded)), cut = short && !his.isOpen([key])
            let time = orgBoxClock(m.at, now: now)
            let bubble = Group {
                if OrgThreadRequestTitle.isTitle(m, later?.title ?? (bare ? row.name : request?.title)) { OrgThreadBubble(message: m, time: time, wordless: true) } else {
                    OrgLightAtRight {
                        OrgLightBubble(words: m.text.isEmpty ? "A picture" : m.text, line: time, short: cut, reactions: m.reactions, selects: !cut, ids: ("org.thread.box.bubble", "org.thread.box.said"))
                    }
                }
            }
                .opacity(row.settled && !bare ? 0.75 : 1)
                .contentShape(Rectangle())
            if cut {
                Button { his.set([key], open: true) } label: { bubble }.buttonStyle(.plain).accessibilityHint("Shows all of your words").accessibilityIdentifier("org.thread.box.bubble")
            } else {
                bubble.onTapGesture { if row.state == .words { his.set([actsKey], open: !his.isOpen([actsKey])) } else if short { his.set([key], open: false) } }
            }
        }
    }

    // MARK: - The answer

    @ViewBuilder
    private var answer: some View {
        let question = box.asks(on: thread), said = box.text.flatMap { $0.isEmpty ? nil : $0 }
        // A question that is all it says stands once, over its choices; the Card view says the one that waits itself.
        let asked = bare ? row.asks(on: thread) : question
        if let said, !(asked.map { OrgThreadRequestTitle.same($0, said) } ?? false) {
            LetterMarkdownBody(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(long?.start ?? said), listHidden: ServerClientSettings.shared.listHidden))
                .linked(from: source)
                .markdownBodyFont(.body)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("org.thread.box.text")
                .simultaneousGesture(TapGesture().onEnded { if !bare { his.set([actsKey], open: !his.isOpen([actsKey])) } })
        }
        if let long {
            Button { his.set([fullKey], open: true) } label: {
                HStack(spacing: 5) {
                    Text("\(long.more) more lines")
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                }
                .font(.subheadline).foregroundStyle(OrgLightLook.quiet).frame(minHeight: 32).walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows all of it")
            .accessibilityIdentifier("org.thread.box.full")
        }
        if let question, !bare || (row.state != .decides && !OrgThreadRequestTitle.same(question, row.name)) {
            Text(MarkdownParser.inline(question)).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                .handlingFilePathLinks().accessibilityIdentifier("org.thread.box.question")
        }
        if let over = box.over { note(over, id: "org.thread.box.over") }
        if let ids = box.handedTo, !ids.isEmpty { note("Handed to \(ids.map { taskOf($0)?.title ?? $0 }.joined(separator: ", "))", id: "org.thread.box.handed") }
        if box.shared { note("One reply to this and another thread", id: "org.thread.box.shared") }
        let used = !bare && his.isOpen([OrgLightCard.usedKey(box.key, own: true)])
        if !bare, let d = row.decision ?? (used ? kept : nil), row.state == .decides || ended != nil || used {
            OrgLightOptions(choices: d.options, answered: row.state != .decides, taken: ended?.chosen, ticked: ended?.ticked ?? [], changes: row.change != nil, disabled: busy,
                            // Its words have one box: the one he is in.
                            owns: used || (row.own && !his.isOpen([OrgLightCard.usedKey(box.key, own: false)])), onPick: pick) {
                OrgLightField(draft: acts.draft(box.key), words: ended == nil ? OrgLight.ownAnswer : "", label: ended == nil ? OrgLight.ownAnswer : "Reply to \(row.name)",
                              id: "org.thread.option.own", edge: .bare, row: row, acts: acts, answers: fields, used: OrgLightCard.usedKey(box.key, own: true))
            }
            .onChange(of: d, initial: true) { _, d in kept = d }
            if ended?.refused == true { note(OrgLight.changeRefused, id: "org.thread.option.refused") }
        }
    }

    /// What he typed in the last row goes with the choice he presses. On a question he answered already that row holds a reply: it stays.
    private func pick(_ option: OrgThread.Option) {
        let goes: @MainActor (String, [SelectedImage], String?) async -> Bool = { words, images, draft in await acts.pick(row, option, words, images, draft) }
        // Words written for another question, which this one took the row of, are no part of his choice on it.
        let began = OrgThreadFollowUpDraft.lock(card: acts.draft(box.key)), its = began == nil || began == OrgKeysBelow.decisionLock(row.decision?.question)
        guard its else { return fields.press([], send: goes) }
        fields.press(row.state == .decides ? [acts.draft(box.key)] : []) { await goes($0, $1, $2) }
    }

    private func note(_ words: String, id: String) -> some View {
        Text(MarkdownParser.inline(words)).font(.footnote).foregroundStyle(OrgLightLook.quiet).handlingFilePathLinks().accessibilityIdentifier(id)
    }

    private var source: LinkSource {
        if box.kind == .opener, let o = thread.opener { return OrgThreadModel.openerSource(o) }
        return box.answer.map { OrgThreadModel.answerSource($0) } ?? OrgThreadModel.summarySource(thread)
    }

    // MARK: - The row under it

    private var foot: some View {
        OrgLightAnswerRow(stacks: OrgThreadCardLayout.actionsStack(typeSize), onTime: { his.set([actsKey], open: !his.isOpen([actsKey])) }) {
            if !box.at.isEmpty { Text(orgBoxClock(box.at, now: now)).accessibilityIdentifier("org.thread.box.time") }
        } dots: {
            if his.isOpen([actsKey]) || reader { menu }
        } keys: { keys }
    }

    @ViewBuilder
    private var keys: some View {
        switch row.state {
        case .reads:
            Button("Acknowledge") { OrgThreadsPerf.tapped(); acts.ack([row]) }
                .buttonStyle(.orgLight(.key))
                .allowsHitTesting(!busy)
                .accessibilityLabel("Acknowledge this message")
                .accessibilityIdentifier("org.thread.box.ack")
        case .decides:
            if ServerClientSettings.shared.takesDecisionAck {
                Button("Acknowledge") { OrgThreadsPerf.tapped(); acts.ackDecision(row) }
                    .buttonStyle(.orgLight(.key))
                    .allowsHitTesting(!busy)
                    .accessibilityHint(OrgDecisionAckKey.hint)
                    .accessibilityIdentifier(OrgDecisionAckKey.id)
            }
        case .ended(let e):
            if let undo = e.undo { undoKey(undo) }
            if e.snoozed { word(e.word) } else if let note = e.note { word(note) } else if !row.folded {
                OrgLightDone(from: page?.doneAt(box.key, on: thread.id), id: "org.thread.acked", onFold: request.map { q in { acts.hide(q.id) } })
            }
        case .over(let why): word(why)
        case .words, .plain: EmptyView()
        }
    }

    private func word(_ words: String) -> some View {
        Text(words).font(.subheadline).foregroundStyle(OrgLightLook.quiet).lineLimit(1).minimumScaleFactor(0.7).layoutPriority(-1).accessibilityIdentifier("org.thread.box.status")
    }

    private func undoKey(_ undo: OrgLightCard.Undo) -> some View {
        OrgAckUndoPress { acts.undo(box.key, undo) } key: { Button(OrgAckStay.undoWord, action: $0) }
            .buttonStyle(.orgLight(.tinted))
            .allowsHitTesting(!busy)
            .accessibilityHint("Takes back what you did here")
            .accessibilityIdentifier("org.thread.ackUndo")
    }

    /// Its snooze, where it is in the chat, and its words to take along.
    private var menu: some View {
        Menu {
            if canSnooze, box.named?.reply != nil, waits {
                Section("Snooze this reply") {
                    ForEach(OrgLight.snoozes(now: Date()), id: \.label) { s in Button(s.label) { acts.snooze(row, s.until) } }
                }
            }
            if let unread = acts.unread, !OrgLightCard.handled(row, on: thread).isEmpty {
                Button("Mark unread", systemImage: "envelope.badge") { unread(row) }.accessibilityIdentifier("org.thread.box.markUnread")
            }
            if !box.messages.isEmpty, box.sending == nil, let chat = acts.chat { Button("Show in chat", systemImage: "text.bubble") { chat(row) }.accessibilityIdentifier("org.thread.box.chat") }
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = MessageAboutTag.strip(CardTagLines.strip(box.text ?? box.messages.map(\.text).joined(separator: "\n"))) }.accessibilityIdentifier("org.thread.box.copy")
        } label: { OrgLightDots() }
        .walnutMenuTouch()
        .accessibilityLabel("More for this message")
        .accessibilityIdentifier("org.thread.box.more")
    }
}
