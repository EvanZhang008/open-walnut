import SwiftUI

/// What the user does on a card of the lighter page; the list gives them (`OrgThreadsView.lightActs`).
struct OrgLightActs {
    var ack: ([OrgThreadAckSeen], _ at: String) -> Void = { _, _ in }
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
    var chat: ((OrgLightCard.Row) -> Void)? = nil

    /// The draft of the card itself, and of the box of one of its replies.
    var card = ""
    func draft(_ box: String) -> String { OrgThreadFollowUpDraft.boxKey(card: card, box: box) }
    var scope = ComposerSuggestController.Scope()
    /// How far the card is drawn, kept with his words.
    var drew: () -> String? = { nil }
    /// He begins words for a reply in a draft.
    var begins: (OrgLightCard.Row?, _ draft: String) -> OrgLightWriting? = { _, _ in nil }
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
    @Environment(\.orgLightPage) private var page
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityVoiceOverEnabled) private var reader
    @ScaledMetric(relativeTo: .body) private var dotAt: CGFloat = 7

    private var box: OrgThreadBoxes.Box { row.box }
    private var ended: OrgLightCard.Ended? { row.state.ended }
    private var waits: Bool { row.state.waits }
    private var fullKey: String { "\nfull\n\(box.key)" }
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
            let later = row.later[m.id], key = "\nwords\n\(box.key)\(m.id)"
            if let title = later?.title { Text(MarkdownParser.inline(title)).font(.body.weight(.semibold)).handlingFilePathLinks().accessibilityAddTraits(.isHeader) }
            if whole || bare, let to = row.replyTo[m.id] { note("Reply to: \(to)", id: "org.thread.box.replyTo").lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing) }
            // Over an answer that waits they are one line, and whole on a tap.
            let cut = waits && !bare && !his.isOpen([key])
            let bubble = OrgThreadBubble(message: m, time: orgBoxClock(m.at, now: now), wordless: OrgThreadRequestTitle.isTitle(m, later?.title ?? (bare ? row.name : request?.title)), short: cut)
                .opacity(row.settled && !bare ? 0.75 : 1)
                .contentShape(Rectangle())
            if cut {
                Button { his.set([key], open: true) } label: { bubble }.buttonStyle(.plain).accessibilityHint("Shows all of your words").accessibilityIdentifier("org.thread.box.bubble")
            } else {
                bubble.onTapGesture { if row.state == .words { his.set([actsKey], open: !his.isOpen([actsKey])) } else if waits, !bare { his.set([key], open: false) } }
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
        if !bare, let d = row.decision, row.state == .decides || ended != nil {
            OrgLightOptions(choices: d.options, answered: ended != nil, taken: ended?.chosen, changes: row.change != nil, disabled: busy, owns: row.own, onPick: pick) {
                OrgLightField(draft: acts.draft(box.key), words: ended == nil ? OrgLight.ownAnswer : "", label: ended == nil ? OrgLight.ownAnswer : "Reply to \(row.name)",
                              id: "org.thread.option.own", edge: .bare, row: row, acts: acts, answers: fields)
            }
            if ended?.refused == true { note(OrgLight.changeRefused, id: "org.thread.option.refused") }
        }
    }

    /// What he typed in the last row goes with the choice he presses. On a question he answered already that row holds a reply: it stays.
    private func pick(_ option: OrgThread.Option) {
        fields.press(row.state == .decides ? [acts.draft(box.key)] : []) { words, images, draft in await acts.pick(row, option, words, images, draft) }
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
        // The largest letters leave no room for the keys beside the time.
        let stacks = OrgThreadCardLayout.actionsStack(typeSize)
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            HStack(spacing: 6) {
                if !box.at.isEmpty { Text(orgBoxClock(box.at, now: now)).font(.footnote).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.box.time") }
                if his.isOpen([actsKey]) || reader { menu }
            }
            .frame(minHeight: 28)
            .contentShape(Rectangle())
            .onTapGesture { his.set([actsKey], open: !his.isOpen([actsKey])) }
            if !stacks { Spacer(minLength: 0) }
            HStack(spacing: 6) { keys }.fixedSize()
        }
        .modifier(OrgLightKeyRoom())
    }

    @ViewBuilder
    private var keys: some View {
        switch row.state {
        case .reads(let seen):
            Button("Acknowledge") { OrgThreadsPerf.tapped(); acts.ack([seen], box.key) }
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
            if e.snoozed { word(e.word) } else if !row.folded { done }
        case .over(let why): word(why)
        case .words, .plain: EmptyView()
        }
    }

    private func word(_ words: String) -> some View {
        Text(words).font(.subheadline).foregroundStyle(OrgLightLook.quiet).lineLimit(1).accessibilityIdentifier("org.thread.box.status")
    }

    /// "Acknowledged", with what is left of its minute: a press folds it now.
    private var done: some View {
        Button { if let request { acts.hide(request.id) } } label: {
            HStack(spacing: 5) {
                Text(OrgStatusWords.acknowledged).font(.subheadline).foregroundStyle(OrgLightLook.quiet)
                if let from = page?.doneAt(box.key, on: thread.id) { OrgLightRing(from: from) }
            }
            .modifier(OrgLightKeyRoom())
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .disabled(request == nil)
        .accessibilityHint("Folds it now")
        .accessibilityIdentifier("org.thread.acked")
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
            if !box.messages.isEmpty, box.sending == nil, let chat = acts.chat { Button("Show in chat", systemImage: "text.bubble") { chat(row) }.accessibilityIdentifier("org.thread.box.chat") }
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = MessageAboutTag.strip(box.text ?? box.messages.map(\.text).joined(separator: "\n")) }.accessibilityIdentifier("org.thread.box.copy")
        } label: { OrgLightDots() }
        .walnutMenuTouch()
        .accessibilityLabel("More for this message")
        .accessibilityIdentifier("org.thread.box.more")
    }
}
