import SwiftUI

/// What the keys of a reply do; the card gives them (`OrgThreadCard.lightActs`).
struct OrgLightActs {
    var ack: (OrgLightCard.Row, OrgThreadAckSeen) -> Void = { _, _ in }
    var undo: (OrgLightCard.Row, OrgLightCard.Undo) -> Void = { _, _ in }
    var pick: (OrgLightCard.Row, OrgThread.Option) -> Void = { _, _ in }
    /// Closes its question with nothing chosen.
    var ackDecision: (OrgLightCard.Row) -> Void = { _ in }
    /// Opens the writing sheet: his reply, or his own answer to its question.
    var write: (OrgLightCard.Row) -> Void = { _ in }
    var snooze: (OrgLightCard.Row, Date) -> Void = { _, _ in }
    var chat: ((OrgLightCard.Row) -> Void)? = nil
    var draft: (OrgLightCard.Row) -> String = { _ in "" }
}

/// One reply of the lighter page (`OrgLight`): its title, his words, the reply whole, and its keys at its end.
///
///   How should the beds be watered?
///   You · 9:12  How often in the heat ...
///   AI · 9:30                          ...
///   (the reply)
///   ------------------------------------
///   . Needs you        Reply  ( Acknowledge )
///
/// A press changes no height: the words for what he did stand in the room of the keys, over them.
struct OrgLightBox: View {
    let thread: OrgThread
    let row: OrgLightCard.Row
    let now: Date
    let busy: Bool
    let canReply: Bool
    /// A reply can be put aside alone (experiment threads_conversation_status).
    let canSnooze: Bool
    var live: OrgCardStreamLive.BoxLive? = nil
    var taskOf: (String) -> (title: String, working: Bool)? = { _ in nil }
    let acts: OrgLightActs
    /// Its words alone, for a page that draws its name, its ground and its keys itself (`OrgCardPiece`).
    var bare = false

    @OrgOpened private var his
    @Environment(\.dynamicTypeSize) private var typeSize

    private var box: OrgThreadBoxes.Box { row.box }
    private var id: String { OrgLight.id(thread.id, box.key) }
    private var ended: OrgLightCard.Ended? { row.state.ended }
    /// His own words are open (`OrgListVisit.Card.open`), beside the keys of the boxes there.
    private var wordsKey: String { "\nwords\n\(box.key)" }
    private var saidKey: String { "\nsaid\n\(box.key)" }

    var body: some View {
        if bare { VStack(alignment: .leading, spacing: 8) { words }.frame(maxWidth: .infinity, alignment: .leading) } else { whole }
    }

    private var whole: some View {
        let _ = OrgThreadsPerf.count(.boxRow)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) { words }
                .padding(.horizontal, row.plain && ended == nil ? 0 : 11)
                .padding(.top, 10)
                .padding(.bottom, row.state == .plain ? 10 : 8)
            foot
        }
        .modifier(OrgLightInk(on: ended != nil))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background { if ended != nil { OrgLightStripes() } else if !row.plain { OrgLightLook.reply } }
        .clipShape(OrgLightLook.box)
        .modifier(OrgLightMark(id: id, part: .box))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.box.\(box.kind.rawValue)")
    }

    // MARK: - What it says

    @ViewBuilder
    private var words: some View {
        let titled = row.titled
        let title = bare ? nil : titled.title, called = bare ? row.name : titled.title
        if title != nil || titled.about != nil { heading(title, about: titled.about, first: true) }
        ForEach(box.messages, id: \.drawnId) { m in
            let later = row.later[m.id]
            if let later { heading(later.title, about: later.about, first: false).padding(.top, 4) }
            if let to = row.replyTo[m.id] { note("Reply to: \(to)", id: "org.thread.box.replyTo").lineLimit(1) }
            if !OrgThreadRequestTitle.isTitle(m, later?.title ?? (m.id == box.messages.first?.id ? called : nil)) {
                OrgLightHisWords(message: m, time: orgBoxClock(m.at, now: now), open: his.isOpen([wordsKey + m.id])) {
                    his.set([wordsKey + m.id], open: !his.isOpen([wordsKey + m.id]))
                }
            }
            MessageReactionChips(reactions: m.reactions)
        }
        if let question = box.asks(on: thread), !bare || (row.state != .decides && !OrgThreadRequestTitle.same(question, row.name)) {
            Text(MarkdownParser.inline(question)).font(.headline).fixedSize(horizontal: false, vertical: true)
                .handlingFilePathLinks().accessibilityIdentifier("org.thread.box.question").modifier(OrgSightMark(thread.id, box))
        }
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                (Text("AI").fontWeight(.semibold) + Text(live != nil || box.at.isEmpty ? "" : " \u{00B7} \(orgBoxClock(box.at, now: now))"))
                    .font(.footnote)
                    .foregroundStyle(OrgLightLook.quiet)
                    .accessibilityIdentifier("org.thread.box.time")
                if box.wip, live == nil { OrgLightWip(draft: acts.draft(row), dot: true).font(.footnote) }
                Spacer(minLength: 0)
                if live == nil { menu }
            }
            // Its three dots leave his words over them alone. The reply under them can be selected, and takes the touches around it too.
            .walnutTouchRoom(WalnutTouchRoom(top: 8))
            .zIndex(1)
            if let live {
                OrgCardLiveWords(slot: live.slot, sid: live.sid)
            } else if let text = box.text, !text.isEmpty, !bare || row.asks(on: thread).map({ OrgThreadRequestTitle.same($0, text) }) != true {
                LetterMarkdownBody(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(text), listHidden: ServerClientSettings.shared.listHidden))
                    .linked(from: source)
                    .markdownBodyFont(.body)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.thread.box.text")
                    .modifier(OrgSightMark(thread.id, box))
            }
        }
        if let over = box.over { note(over, id: "org.thread.box.over") }
        if let ids = box.handedTo, !ids.isEmpty { note("Handed to \(ids.map { taskOf($0)?.title ?? $0 }.joined(separator: ", "))", id: "org.thread.box.handed") }
        if box.shared { note("One reply to this and another thread", id: "org.thread.box.shared") }
    }

    /// What his Request is called, and the one grey line about it, never cut: nothing else on the card says it.
    private func heading(_ title: String?, about: String?, first: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let title {
                Text(MarkdownParser.inline(title))
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .handlingFilePathLinks()
                    .accessibilityAddTraits(.isHeader)
                    .modifier(OrgLightFocus(id: first ? id : ""))
                    .accessibilityIdentifier("org.thread.box.asks")
            }
            if let about { note(about, id: "org.thread.box.about").fixedSize(horizontal: false, vertical: true) }
        }
    }

    private func note(_ words: String, id: String) -> some View {
        Text(MarkdownParser.inline(words)).font(.footnote).foregroundStyle(OrgLightLook.quiet).handlingFilePathLinks().accessibilityIdentifier(id)
    }

    private var source: LinkSource {
        if box.kind == .opener, let o = thread.opener { return OrgThreadModel.openerSource(o) }
        return box.answer.map { OrgThreadModel.answerSource($0) } ?? OrgThreadModel.summarySource(thread)
    }

    /// Reply (where it has no key), where it is in the chat, and its snooze.
    @ViewBuilder
    private var menu: some View {
        let reply = canReply && !row.state.waits, snooze = canSnooze && box.named?.reply != nil && row.state.waits
        let chat = box.messages.isEmpty ? nil : acts.chat
        if reply || snooze || chat != nil {
            Menu {
                if reply { Button("Reply", systemImage: "arrowshape.turn.up.left") { acts.write(row) }.accessibilityIdentifier("org.thread.box.reply") }
                if let chat { Button("Show in chat", systemImage: "text.bubble") { chat(row) }.accessibilityIdentifier("org.thread.box.chat") }
                if snooze {
                    Section("Snooze this reply") {
                        ForEach(OrgLight.snoozes(now: Date()), id: \.label) { s in Button(s.label) { acts.snooze(row, s.until) } }
                    }
                }
            } label: { OrgLightDots() }
            .walnutMenuTouch()
            .accessibilityLabel("More for this reply")
            .accessibilityIdentifier("org.thread.box.more")
        }
    }

    // MARK: - Its keys

    @ViewBuilder
    private var foot: some View {
        if let d = row.decision, row.state == .decides || ended != nil {
            decision(d)
        } else if case .over(let why) = row.state {
            OrgLightStatus(words: why, asks: false)
                .foregroundStyle(OrgLightLook.quiet)
                .accessibilityIdentifier("org.thread.box.status")
                .modifier(OrgLightKeyRoom())
                .padding(EdgeInsets(top: 7, leading: 11, bottom: 8, trailing: 11))
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(OrgLightFoot(handled: false))
        } else if row.state != .plain, row.state != .words {
            VStack(alignment: .leading, spacing: 6) {
                // Its keys keep their room, whatever stands in it.
                keys(ended == nil ? row.state : .reads(OrgThreadAckSeen(id: "", at: "")))
                    .opacity(ended == nil ? 1 : 0)
                    .allowsHitTesting(ended == nil)
                    .accessibilityHidden(ended != nil)
                    .overlay(alignment: .leading) { if let ended { done(ended) } }
                    .zIndex(1)
                if let said = ended?.said, his.isOpen([saidKey]) { Text(said).font(.body).textSelection(.enabled).accessibilityIdentifier("org.thread.box.said") }
            }
            .padding(EdgeInsets(top: 7, leading: 11, bottom: 8, trailing: 11))
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(OrgLightFoot(handled: ended != nil))
            .modifier(OrgLightMark(id: id, part: .keys))
        }
    }

    private func keys(_ state: OrgLightCard.State) -> some View {
        let stacks = OrgThreadCardLayout.actionsStack(typeSize)
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            OrgLightStatus(words: OrgStatusWords.needsYou, asks: true).accessibilityIdentifier("org.thread.box.status")
            if !stacks { Spacer(minLength: 0) }
            HStack(spacing: 6) {
                if canReply {
                    OrgLightReplyKey(draft: acts.draft(row)) { acts.write(row) }
                        .accessibilityLabel(OrgThreadBoxes.replyLabel(box))
                }
                Button("Acknowledge") {
                    OrgThreadsPerf.tapped()
                    if case .reads(let seen) = state { acts.ack(row, seen) }
                }
                .buttonStyle(.orgLight(.outlined))
                .allowsHitTesting(!busy)
                .accessibilityLabel("Acknowledge this message")
                .accessibilityIdentifier("org.thread.box.ack")
            }
            .fixedSize()
        }
    }

    private func done(_ e: OrgLightCard.Ended) -> some View {
        HStack(spacing: 6) {
            Button { his.set([saidKey], open: !his.isOpen([saidKey])) } label: {
                OrgLightStatus(words: e.said.map { "\(e.word) \u{00B7} \($0.split(whereSeparator: \.isNewline).joined(separator: " "))" } ?? e.word, asks: false)
            }
            .buttonStyle(.orgLightWords)
            .disabled(e.said == nil)
            .accessibilityHint(e.said == nil ? "" : "Shows all you wrote")
            .accessibilityIdentifier("org.thread.acked")
            Spacer(minLength: 0)
            // He came back to a reply he was through with: he can write on.
            OrgLightReplyKey(draft: acts.draft(row), onlyDraft: true) { acts.write(row) }
            if let undo = e.undo { undoKey(undo) }
        }
    }

    private func undoKey(_ undo: OrgLightCard.Undo) -> some View {
        OrgAckUndoPress { acts.undo(row, undo) } key: { Button(OrgAckStay.undoWord, action: $0) }
            .buttonStyle(.orgLight(.tinted))
            .fixedSize()
            .allowsHitTesting(!busy)
            .accessibilityHint("Takes back what you did here")
            .accessibilityIdentifier("org.thread.ackUndo")
    }

    // MARK: - Its choices

    private func decision(_ d: OrgLightCard.Decision) -> some View {
        let acks = ServerClientSettings.shared.takesDecisionAck
        // The largest letters leave no room for the key beside the word.
        let head = acks && OrgThreadCardLayout.actionsStack(typeSize) ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
        return VStack(alignment: .leading, spacing: 6) {
            head {
                OrgLightStatus(words: ended.map { $0.snoozed || $0.word == OrgStatusWords.acknowledged ? $0.word : $0.refused ? OrgLight.changeRefused : "Decided" } ?? (d.options.isEmpty ? "Your answer" : "Choose one"), asks: ended == nil, strong: ended?.snoozed == false)
                    .accessibilityIdentifier("org.thread.box.status")
                HStack(spacing: 6) {
                    Spacer(minLength: 0)
                    // Words he had begun when he chose stay his, to send as a reply.
                    if ended != nil { OrgLightReplyKey(draft: acts.draft(row), onlyDraft: true) { acts.write(row) } }
                    if let undo = ended?.undo { undoKey(undo) }
                    if acks, ended == nil {
                        Button("Acknowledge") { OrgThreadsPerf.tapped(); acts.ackDecision(row) }
                            .buttonStyle(.orgLight(.outlined))
                            .fixedSize()
                            .allowsHitTesting(!busy)
                            .accessibilityHint(OrgDecisionAckKey.hint)
                            .accessibilityIdentifier(OrgDecisionAckKey.id)
                    }
                }
                .modifier(OrgLightKeyRoom())
            }
            .modifier(OrgLightKeyRoom())
            .modifier(OrgLightMark(id: id, part: .status))
            VStack(spacing: 0) {
                ForEach(d.options) { o in
                    choice(o)
                    Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5)
                }
                own
            }
            .background { if ended == nil { OrgLightLook.reply } }
            .clipShape(OrgLightLook.box)
            .overlay { OrgLightLook.box.strokeBorder(ended == nil ? Color(uiColor: .label) : Color(uiColor: .systemGray3), lineWidth: OrgLightLook.edge) }
        }
        .padding(EdgeInsets(top: 4, leading: 11, bottom: 11, trailing: 11))
        .modifier(OrgLightFoot(handled: ended != nil))
    }

    private func choice(_ o: OrgThread.Option) -> some View {
        let taken = ended?.chosen == o.id, shown = WalnutOptionLabel.shown(o.label)
        return Button { acts.pick(row, o) } label: {
            VStack(alignment: .leading, spacing: 2) {
                // All the ways it can read are laid out, so his pick changes no height.
                ZStack(alignment: .topLeading) {
                    Text(shown.label).font(.headline).opacity(ended == nil ? 1 : 0).accessibilityHidden(ended != nil)
                    Text(shown.label).font(.body).opacity(ended != nil && !taken ? 1 : 0).accessibilityHidden(ended == nil || taken)
                    (Text("\(OrgStatusWords.chose) ").font(.subheadline) + Text(shown.label).font(.headline)).opacity(taken ? 1 : 0).accessibilityHidden(!taken)
                }
                if let detail = o.detail, !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(OrgLightLook.quiet) }
                if o.recommended == true || shown.marked { Text(WalnutOptionLabel.recommendedWord).font(.footnote).foregroundStyle(OrgLightLook.quiet) }
            }
            .multilineTextAlignment(.leading)
            .modifier(OrgLightChoice())
        }
        .buttonStyle(.orgLightWords)
        // Another one is his while the agent wrote nothing since.
        .disabled(ended != nil && (taken || row.change == nil))
        .allowsHitTesting(!busy)
        .accessibilityHint(ended != nil && !taken && row.change != nil ? "Changes your choice" : "")
        .accessibilityIdentifier(ended == nil ? "org.thread.option.\(o.id)" : taken ? "org.thread.acked" : "org.thread.option.left")
        .modifier(OrgLightMark(id: id, part: .choice(o.id)))
    }

    private var own: some View {
        let replied = ended.flatMap { $0.word == OrgStatusWords.replied ? $0 : nil }
        // A long answer of his stands on one line; a tap shows it whole.
        let whole = his.isOpen([saidKey])
        return Button { if replied == nil { acts.write(row) } else { his.set([saidKey], open: !whole) } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "pencil").font(.subheadline).accessibilityHidden(true)
                if let replied {
                    (Text("\(OrgStatusWords.replied) ").font(.subheadline) + Text(replied.said ?? "").font(.headline)).lineLimit(whole ? nil : 1).multilineTextAlignment(.leading)
                } else if ended != nil {
                    // As tall as the words he could press: a pick changes no height.
                    ZStack(alignment: .leading) { Text(OrgLight.ownAnswer).font(.headline).hidden(); Text(OrgLight.ownAnswer).font(.body) }.lineLimit(1)
                } else {
                    OrgLightDraftWords(draft: acts.draft(row), empty: OrgLight.ownAnswer).font(.headline)
                }
            }
            .modifier(OrgLightChoice())
        }
        .buttonStyle(.orgLightWords)
        .disabled(ended != nil && replied?.said == nil)
        .accessibilityHint(replied?.said == nil ? "" : whole ? "Shows one line of it" : "Shows all you wrote")
        .accessibilityIdentifier(ended == nil ? "org.thread.option.own" : replied != nil ? "org.thread.acked" : "org.thread.option.left")
        .modifier(OrgLightMark(id: id, part: .choice(OrgLight.ownChoice)))
    }
}

/// The end of a reply, where its keys are: a line over them, and plain ground under what he did.
private struct OrgLightFoot: ViewModifier {
    let handled: Bool
    func body(content: Content) -> some View {
        content
            .background { if handled { Color(uiColor: OrgLightLook.handled) } }
            .overlay(alignment: .top) { if !handled { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5) } }
    }
}

/// A line that can get a key keeps the room of one: a press changes no height.
struct OrgLightKeyRoom: ViewModifier {
    @ScaledMetric(relativeTo: .callout) private var height: CGFloat = OrgLightLook.key
    func body(content: Content) -> some View { content.frame(minHeight: height) }
}

/// One row of a question's frame.
private struct OrgLightChoice: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
    }
}

/// A handled reply's words are grey, all of them.
struct OrgLightInk: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        content.foregroundStyle(on ? AnyShapeStyle(OrgLightLook.quiet) : AnyShapeStyle(.primary),
                                AnyShapeStyle(OrgLightLook.quiet), AnyShapeStyle(OrgLightLook.quiet))
    }
}

/// The three dots of a card or a reply.
struct OrgLightDots: View {
    var body: some View {
        Image(systemName: "ellipsis").font(.callout.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).frame(width: 28, height: 20).walnutTouchTarget()
    }
}

/// A screen reader's focus comes here when the page took him to this reply.
private struct OrgLightFocus: ViewModifier {
    let id: String
    @Environment(\.orgLightPage) private var page
    @AccessibilityFocusState private var focus: Bool
    func body(content: Content) -> some View {
        content.accessibilityFocused($focus).onChange(of: page?.look.arrived) { _, at in if at == id { focus = true } }
    }
}

/// Who and when, and his words on the same line: two lines of them, all on a tap.
struct OrgLightHisWords: View {
    let message: OrgThreadMessage
    let time: String
    let open: Bool
    let onOpen: () -> Void
    var body: some View {
        Button(action: onOpen) {
            (Text("You").font(.footnote.weight(.semibold)).foregroundStyle(OrgLightLook.quiet)
                + Text("\(time.isEmpty ? "" : " \u{00B7} \(time)")  ").font(.footnote).foregroundStyle(OrgLightLook.quiet)
                + Text(message.text.isEmpty ? "A picture" : message.text).font(.body))
                .lineLimit(open ? nil : 2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(open ? "Shows less" : "Shows all of your words")
        .accessibilityIdentifier("org.thread.box.bubble")
    }
}

/// Reply; "Draft" where words of his wait in it, "Not sent" once they did not go (`onlyDraft`: nothing while none do). It alone is drawn again as he types.
struct OrgLightReplyKey: View {
    let draft: String
    var onlyDraft = false
    let action: () -> Void
    @Environment(\.orgLightPage) private var page
    var body: some View {
        let holds = OrgLight.hasWords(draft)
        if holds || !onlyDraft {
            Button(action: action) {
                HStack(spacing: 4) {
                    Text(holds ? OrgLight.draftWord(draft, unsent: page?.look.unsent) : "Reply")
                    if holds { Image(systemName: "pencil").font(.footnote.weight(.semibold)) }
                }
                .frame(minWidth: 60)
            }
            .buttonStyle(.orgLight(holds ? .tinted : .quiet))
            .accessibilityValue(holds ? "Holds words you have not sent" : "")
            .accessibilityIdentifier("org.thread.box.reply")
        }
    }
}

/// Its Request is worked on. Never beside words of his there that did not go.
struct OrgLightWip: View {
    let draft: String
    /// It stands after a time.
    var dot = false
    @Environment(\.orgLightPage) private var page
    var body: some View {
        if page?.look.unsent.contains(draft) != true {
            Text("\(dot ? "\u{00B7} " : "")\(OrgStatusWords.wip)").foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.box.wip")
        }
    }
}

/// The words he left unsent on one line, else `empty`.
struct OrgLightDraftWords: View {
    let draft: String
    let empty: String
    @Environment(\.orgLightPage) private var page
    var body: some View {
        let words = ComposerDrafts.shared.draft(draft).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let holds = OrgLight.hasWords(draft)
        Text(holds ? "\(OrgLight.draftWord(draft, unsent: page?.look.unsent)): \(words.isEmpty ? "a picture" : words)" : empty)
            .lineLimit(1)
            .foregroundStyle(holds ? AnyShapeStyle(Theme.tint) : AnyShapeStyle(.primary))
    }
}
