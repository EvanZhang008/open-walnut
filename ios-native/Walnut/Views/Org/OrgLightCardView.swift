import SwiftUI

/// What the user does on a card of the lighter page. The list answers each (`OrgThreadsLight.swift`).
enum OrgLightAct {
    case ack(OrgLightCard.Row, OrgThreadAckSeen)
    /// The card's own Acknowledge.
    case ackCard
    case undo(box: String, OrgLightCard.Undo)
    case pick(OrgLightCard.Row, OrgThread.Option)
    /// Acknowledge on a question: nothing is chosen.
    case ackDecision(OrgLightCard.Row)
    /// The writing sheet: on a reply, or (nil) to the thread.
    case write(OrgLightCard.Row?)
    case snooze(OrgLightCard.Row, Date)
    /// What the card's three dots do to the thread. They stay live on a handled card.
    case edit(OrgThreadEdit)
    /// Folds what was handled just now.
    case clear
}

/// The card of the lighter page (`OrgLight`): a title and three dots, one grey line, its tasks folded, every reply as a white
/// box, and at its foot the handled ones and "Reply to thread". The rest of what a card can say (its parent, what
/// an agent did to it, an approval, why a write was refused, a closed card's Reopen) is drawn by the views the other card uses.
extension OrgThreadCard {
    func lightCard(_ c: OrgLightCard) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            // A place of its own in the list: a line that comes or goes here while he reads further down moves nothing.
            OrgLightPlace(thread: t.id, box: "\nhead", shows: true) {
                VStack(alignment: .leading, spacing: 2) {
                    OrgLightHeading(title: t.title, done: !c.waits, menu: lightMenu(c), focus: $titleFocus).modifier(OrgLightUnderHeading(card: t.id)).walnutTouchRoom(.open).zIndex(1)
                    OrgThreadDescriptionRow(text: t.description, canEdit: !closed, draftKey: OrgThreadDescriptionRow.draftKey(card: followUpKey),
                                            light: .some(latestLine), onSave: onDescribe)
                    lightLines
                    lightTasks
                }
                .overlay(alignment: .bottomTrailing) { if !closed { OrgNewsKey(thread: t, boxes: c.rows.map(\.box), his: his, ground: OrgLightLook.card) } }
                // A key never takes a tap from the line over it, nor the grey line one from the three dots.
                .walnutTouchRoom(WalnutTouchRoom(top: 1))
            }
            .padding(.horizontal, 3.5)
            ForEach(c.approvals) { a in
                OrgLightPlace(thread: t.id, box: a.key, shows: a) {
                    OrgThreadApprovals(thread: t, mine: approvals.filter { $0.id == a.id }, keysOf: OrgLight.id(t.id, a.key))
                }
            }
            OrgLightRows(thread: t, card: c, name: name, now: now, busy: busy, canReply: canFollowUp, live: live, taskOf: handedTask, acts: lightActs)
            if let ack = c.ack {
                OrgLightPlace(thread: t.id, box: OrgLightCard.ackKey, shows: ack) {
                    OrgLightCardAck(id: OrgLight.id(t.id, OrgLightCard.ackKey), state: ack, busy: busy) { onLight(.ackCard) } onUndo: { onLight(.undo(box: OrgLightCard.ackKey, $0)) }
                }
            }
            if refused {
                Label(refusedWords, systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(Theme.needsText)
                    .accessibilityIdentifier("org.thread.refused")
            }
            if closed { keys.padding(.horizontal, 3.5) }
            VStack(alignment: .leading, spacing: 0) {
                if !c.past.isEmpty { OrgLightPast(thread: t, past: c.past, now: now, busy: busy, canReply: canFollowUp, taskOf: handedTask, acts: lightActs) }
                if canFollowUp {
                    let reply = OrgLightThreadReply(draft: followUpKey) { onLight(.write(nil)) }
                    if !closed, c.requests > 1 { reply } else { OrgWordsBack(keys: [followUpKey], closed: closed) { reply } }
                }
            }
            .padding(.horizontal, 3.5)
            OrgBackLines(node: nodeTaskId ?? "", thread: t.id).padding(.horizontal, 3.5)
            if keptHere { OrgKeptHereLine().padding(.horizontal, 3.5) }
        }
        .foregroundStyle(.primary, OrgLightLook.quiet, OrgLightLook.quiet)
        .padding(.horizontal, 10.5)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            Self.shape.fill(OrgLightLook.card)
            if highlighted { Self.shape.fill(Theme.tintSoft.opacity(OrgThreadRevealModel.highlightTint)) }
        }
        .overlay { if highlighted { Self.shape.strokeBorder(Theme.tint, lineWidth: 2.5).allowsHitTesting(false) } }
        #if DEBUG
        .overlay(alignment: .topTrailing) { if testMarked { DebugRevealMarker(threadId: t.id) } }
        .overlay(alignment: .topLeading) { if highlighted { DebugRevealMarker(threadId: t.id, visible: true, outlineOf: highlightFocus) } }
        #endif
        .modifier(OrgLightRehome(card: t.id, open: decisionLock, go: rehomeAnswer))
        .modifier(OrgWholeWords(thread: t, wants: c.boxes.map { $0.clippedBesideUpdate || c.rows.contains { $0.box.cut } || (c.boxes?.anyCut == true && his.isOpen(c.past.flatMap(\.keys))) } ?? false,
                                onWhole: onWhole))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.\(t.id)")
    }

    func lightMenu(_ c: OrgLightCard) -> OrgLightMenu {
        OrgLightMenu(thread: t, snoozed: snoozed, watched: c.over || closed ? nil : OrgThreadModel.hisWatch(t), now: now, writes: canFollowUp && !closed && c.requests < 2 ? followUpKey : nil,
                     clears: c.handled, onEdit: { onLight(.edit($0)) }, onWrite: { onLight(.write(nil)) }, onClear: { onLight(.clear) })
    }

    private var lightActs: OrgLightActs {
        OrgLightActs(ack: { onLight(.ack($0, $1)) }, undo: { onLight(.undo(box: $0.box.key, $1)) }, pick: { onLight(.pick($0, $1)) },
                     ackDecision: { onLight(.ackDecision($0)) },
                     write: { onLight(.write($0)) }, snooze: { onLight(.snooze($0, $1)) },
                     chat: chatJump.map { jump in { jump.asked = $0.box.messages.last } },
                     draft: { OrgThreadFollowUpDraft.boxKey(card: followUpKey, box: $0.box.key) })
    }

    /// Where it stands, where that is more than its replies say, and what an agent did to it. Never that his words went: the
    /// reply he sent them on says it.
    @ViewBuilder
    private var lightLines: some View {
        if snoozed, let s = t.snoozed { lightLine(OrgStatusWords.snoozedUntil(s.until, now: now), id: "org.thread.snoozedUntil") }
        if let follows = t.follows, let earlier = all.first(where: { $0.id == follows }) { lightLine("Asks again about \u{201C}\(earlier.title)\u{201D}", id: "org.thread.follows") }
        if !replyAfterAck, let line = OrgThreadModel.ackCardLine(t) { lightLine(line, id: "org.thread.ackLine") }
        if known, OrgThreadModel.placedSinceAck(t) != nil { OrgThreadKnownBlock(thread: t, name: name) }
        changeLines
    }

    private func lightLine(_ words: String, id: String) -> some View {
        Text(words).font(.footnote).foregroundStyle(OrgLightLook.quiet).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(id)
    }

    /// "3 tasks", and under it each of them; one opens its session.
    @ViewBuilder
    private var lightTasks: some View {
        let ids = taskIDs
        if !ids.isEmpty {
            Button {
                list?.hold(card: row)
                chipsOpen.toggle()
            } label: { OrgLightFold(words: "\(ids.count) \(ids.count == 1 ? "task" : "tasks")", open: chipsOpen) }
                .buttonStyle(.plain)
                .accessibilityLabel("\(ids.count) \(ids.count == 1 ? "task works" : "tasks work") on this")
                .accessibilityValue(chipsOpen ? "Shown" : "Hidden")
                .accessibilityIdentifier("org.thread.tasks")
            if chipsOpen {
                VStack(alignment: .leading, spacing: 7) {
                    ForEach(ids, id: \.self) { id in
                        let task = tasks.taskRows.row(id)
                        let title = task.map { AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole) } ?? id
                        Button { onOpenTask(TaskOpenTarget(id: id, title: title)) } label: {
                            HStack(spacing: 6) {
                                if let task { Circle().fill(UserStatePill.color(TeamStatusModel.state(of: task))).frame(width: 7, height: 7) }
                                Text(title).font(.footnote).lineLimit(1)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .overlay { Capsule().strokeBorder(Color(uiColor: .systemGray3), lineWidth: 1) }
                            .walnutTouchTarget()
                        }
                        .buttonStyle(.plain)
                        .accessibilityValue(task.map { TeamStatusModel.state(of: $0).label } ?? "")
                        .accessibilityIdentifier("org.thread.task")
                    }
                }
                .walnutTouchRoom(.gaps(horizontal: 7, vertical: 7))
                .padding(.bottom, 6)
            }
        }
    }
}

/// A line that opens something under it: its words, and a chevron after them, or before them (`leads`).
struct OrgLightFold: View {
    let words: String
    let open: Bool
    var leads = false
    var body: some View {
        let mark = Image(systemName: "chevron.right").font(.caption.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
        HStack(spacing: 5) {
            if leads { mark }
            Text(words)
            if !leads { mark }
        }
        .font(.subheadline)
        .foregroundStyle(OrgLightLook.quiet)
        .frame(minHeight: 36)
        .walnutTouchTarget()
    }
}

/// A card's title and its three dots, in its place and pinned under the bar.
struct OrgLightHeading: View {
    let title: String
    /// Nothing on it waits for him.
    let done: Bool
    let menu: OrgLightMenu
    var pinned = false
    /// "1 new" of a card whose own head is over the view; it stands in the line of the pinned one.
    var news: OrgNewsKey<Color>? = nil
    var focus: AccessibilityFocusState<Bool>.Binding? = nil
    @Environment(\.orgLightFold) private var fold

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            words.frame(maxWidth: .infinity, alignment: .leading).overlay(alignment: .trailing) { news }
            if let fold {
                Button(action: fold) { Image(systemName: "chevron.up").font(.caption.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).walnutTouchTarget() }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Fold \(title)")
                    .accessibilityIdentifier("org.thread.fold")
            }
            if let on = menu.watched { OrgLightEye(title: title, on: on) { menu.onEdit(.watch(!on)) } }
            if let draft = menu.writes { OrgLightThreadDraft(draft: draft, action: menu.onWrite) }
            menu
        }
        // Each key's finger room ends half way to the next.
        .walnutTouchRoom(.gaps(horizontal: 16))
    }

    @ViewBuilder
    private var words: some View {
        let text = Text(title).font(.title3.weight(.semibold)).foregroundStyle(done ? AnyShapeStyle(OrgLightLook.quiet) : AnyShapeStyle(.primary))
            .lineLimit(pinned ? 1 : nil)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(pinned ? "org.threads.pinned" : "org.thread.title")
        if let focus { text.accessibilityFocused(focus) } else { text }
    }
}

/// Words to the thread he has not sent, on a card whose "Reply to thread" is in its three dots.
private struct OrgLightThreadDraft: View {
    let draft: String
    let action: () -> Void
    var body: some View {
        if OrgLight.hasWords(draft) {
            Button(action: action) { Image(systemName: "pencil").font(.callout.weight(.semibold)).foregroundStyle(Theme.tint).walnutTouchTarget() }
                .buttonStyle(.plain)
                .accessibilityLabel("Draft to thread")
                .accessibilityIdentifier("org.thread.draft")
        }
    }
}

/// The three dots of a card: everything the card itself can do.
struct OrgLightMenu: View {
    let thread: OrgThread
    let snoozed: Bool
    /// He watches it (the eye by the title); nil: closed, so there is nothing to watch.
    let watched: Bool?
    let now: Date
    /// The thread's own draft, where "Reply to thread" is here and not at the card's foot.
    var writes: String?
    let clears: Bool
    let onEdit: (OrgThreadEdit) -> Void
    let onWrite: () -> Void
    let onClear: () -> Void

    var body: some View {
        Menu {
            if let writes { Button(OrgLight.hasWords(writes) ? "Draft to thread" : "Reply to thread", systemImage: "arrowshape.turn.up.left", action: onWrite).accessibilityIdentifier("org.thread.reply") }
            if thread.closed == nil {
                Section("Snooze this thread") {
                    ForEach(OrgLight.snoozes(now: Date()), id: \.label) { s in
                        Button(s.label) { onEdit(.snooze(ISO8601DateFormatter().string(from: s.until))) }
                    }
                    if snoozed { Button("Unsnooze") { onEdit(.snooze("")) } }
                }
            }
            if clears { Button(OrgAckStay.hideAll, systemImage: "rectangle.compress.vertical", action: onClear).accessibilityIdentifier("org.thread.ackClear") }
        } label: { OrgLightDots() }
        .walnutMenuTouch()
        .accessibilityLabel("More for this thread")
        .accessibilityIdentifier("org.thread.more")
    }
}

/// The card's replies in their order, with what is being written now.
struct OrgLightRows: View {
    let thread: OrgThread
    let card: OrgLightCard
    let name: String
    let now: Date
    let busy: Bool
    let canReply: Bool
    let live: OrgCardStreamLive.BoxLive?
    let taskOf: (String) -> (title: String, working: Bool)?
    let acts: OrgLightActs
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgCardWindowKey) private var windowKey

    private struct Drawn: Identifiable {
        let row: OrgLightCard.Row
        var live: OrgCardStreamLive.BoxLive? = nil
        var id: String { row.box.drawnId }
    }

    /// The rows, and the reply being written: in the row of his message it answers, else one of its own at the end.
    private var rows: [Drawn] {
        let all = card.rows.map { Drawn(row: $0) }
        guard let live else { return all }
        switch OrgCardStream.liveSlot(open: card.boxes?.open ?? [], shown: card.rows.map(\.box), his: live.his) {
        case .box(let b): return all.map { $0.row.box.key == b.key ? Drawn(row: $0.row, live: live) : $0 }
        case .own(let key, let messages):
            let box = OrgThreadBoxes.Box(key: key, kind: .answer, messages: messages, text: nil, at: "")
            return all + [Drawn(row: .init(box: box, state: .plain, titled: OrgThreadRequestTitle.of(box), name: ""), live: live)]
        }
    }

    var body: some View {
        ForEach(rows) { r in
            OrgWindowed(window: window, key: "\(windowKey)\n\(r.row.box.key)", thread: thread.id, shows: r.row, held: r.live != nil,
                        identifier: "org.thread.box.\(r.row.box.kind.rawValue)", card: windowKey) {
                if r.row.state == .words, r.live == nil {
                    OrgLightWaiting(row: r.row, now: now, canReply: canReply, acts: acts)
                } else {
                    OrgLightBox(thread: thread, row: r.row, now: now, busy: busy, canReply: canReply,
                                canSnooze: ServerClientSettings.shared.isOn(OrgThreadDescriptionRow.experimentID),
                                live: r.live, taskOf: taskOf, acts: acts)
                }
            }
        }
    }
}

/// His words with nothing of the agent's after them, on the card's own ground.
private struct OrgLightWaiting: View {
    let row: OrgLightCard.Row
    let now: Date
    let canReply: Bool
    let acts: OrgLightActs
    @OrgOpened private var his

    /// What he can do on them: go on writing, and see them in the chat.
    @ViewBuilder
    private var tools: some View {
        // One on its way, or held for his Mac, is no message of the thread yet.
        let filed = row.box.sending == nil, chat = filed ? acts.chat : nil
        if filed, canReply { OrgLightReplyKey(draft: acts.draft(row), onlyDraft: true) { acts.write(row) } }
        if (filed && canReply) || chat != nil {
            Menu {
                if filed, canReply { Button("Reply", systemImage: "arrowshape.turn.up.left") { acts.write(row) }.accessibilityIdentifier("org.thread.box.reply") }
                if let chat { Button("Show in chat", systemImage: "text.bubble") { chat(row) }.accessibilityIdentifier("org.thread.box.chat") }
            } label: { OrgLightDots() }
            .walnutMenuTouch()
            .accessibilityLabel("More for this message")
            .accessibilityIdentifier("org.thread.box.more")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title = row.titled.title { Text(MarkdownParser.inline(title)).font(.headline).handlingFilePathLinks().accessibilityIdentifier("org.thread.box.asks") }
            ForEach(row.box.messages, id: \.drawnId) { m in
                let key = "\nwords\n\(row.box.key)\(m.id)"
                if !OrgThreadRequestTitle.isTitle(m, row.titled.title) {
                    OrgLightHisWords(message: m, time: orgBoxClock(m.at, now: now), open: his.isOpen([key])) { his.set([key], open: !his.isOpen([key])) }
                }
                MessageReactionChips(reactions: m.reactions)
            }
            HStack(spacing: 6) {
                if let word = row.box.sending?.word {
                    Text(word).font(.subheadline).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.box.waits")
                } else if row.box.wip { OrgLightWip(draft: acts.draft(row)).font(.subheadline) }
                Spacer(minLength: 0)
                tools
            }
            .modifier(OrgLightKeyRoom())
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.box.waiting")
    }
}

/// The card's own Acknowledge, where no reply on it can be read by itself.
private struct OrgLightCardAck: View {
    let id: String
    let state: OrgLightCard.State
    let busy: Bool
    let onAck: () -> Void
    let onUndo: (OrgLightCard.Undo) -> Void

    var body: some View {
        let ended = state.ended
        HStack(spacing: 6) {
            OrgLightStatus(words: ended?.word ?? OrgStatusWords.needsYou, asks: ended == nil).accessibilityIdentifier(ended == nil ? "org.thread.status" : "org.thread.acked")
            Spacer(minLength: 0)
            Button("Acknowledge") { OrgThreadsPerf.tapped(); onAck() }
                .buttonStyle(.orgLight(.outlined))
                .allowsHitTesting(!busy)
                .orgDrawnHidden(ended != nil)
                .accessibilityIdentifier("org.thread.ack")
                .overlay(alignment: .trailing) {
                    if let undo = ended?.undo { OrgAckUndoPress { onUndo(undo) } key: { Button(OrgAckStay.undoWord, action: $0) }.buttonStyle(.orgLight(.tinted)).accessibilityIdentifier("org.thread.ackUndo") }
                }
        }
        .padding(EdgeInsets(top: 7, leading: 11, bottom: 8, trailing: 11))
        .modifier(OrgLightInk(on: ended != nil))
        .background { if ended != nil { Color(uiColor: OrgLightLook.handled) } else { OrgLightLook.reply } }
        .clipShape(OrgLightLook.box)
        .modifier(OrgLightMark(id: id, part: .keys))
    }
}

/// What the user is done with: an arrow and "Acknowledged", with no number. Opened, a row for each Request; a row opens that Request. One alone opens at once.
struct OrgLightPast: View {
    let thread: OrgThread
    let past: [OrgLightCard.Past]
    let now: Date
    let busy: Bool
    let canReply: Bool
    let taskOf: (String) -> (title: String, working: Bool)?
    let acts: OrgLightActs
    /// Its rows stand open, with no line over them.
    var listed = false
    @OrgOpened private var his
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row
    private static let key = "\npast"

    var body: some View {
        let one = past.count == 1 && !listed, open = listed || (one ? his.isOpen(past[0].keys) : his.isOpen([Self.key]))
        VStack(alignment: .leading, spacing: 0) {
            if !listed {
                Button { toggle(one ? past[0].keys : [Self.key], open) } label: { OrgLightFold(words: OrgStatusWords.fold(past.flatMap(\.rows).map(\.box)), open: open, leads: true).walnutTouchRoom(WalnutTouchRoom(bottom: 0)) }
                    .buttonStyle(.plain)
                    .accessibilityValue(open ? "Shown" : "Hidden")
                    .accessibilityIdentifier("org.thread.boxes.earlier")
            }
            if open {
                ForEach(past) { p in
                    if !one { line(p) }
                    if his.isOpen(p.keys) {
                        ForEach(p.rows) { r in
                            Group {
                                if r.state == .words { OrgLightWaiting(row: r, now: now, canReply: canReply, acts: acts) } else {
                                    OrgLightBox(thread: thread, row: r, now: now, busy: busy, canReply: canReply, canSnooze: false, taskOf: taskOf, acts: acts)
                                }
                            }
                            .padding(.horizontal, -3.5)
                            .padding(.bottom, 9)
                        }
                    }
                }
            }
        }
    }

    private func toggle(_ keys: [String], _ open: Bool) {
        list?.hold(card: row)
        his.set(keys, open: !open)
    }

    private func line(_ p: OrgLightCard.Past) -> some View {
        let open = his.isOpen(p.keys)
        return Button { toggle(p.keys, open) } label: {
            HStack(spacing: 8) {
                // One line, so the row stays short; the reader's own words and choices show in what it opens.
                Text(MarkdownParser.inline(p.name)).font(.callout).lineLimit(open ? nil : 1)
                .foregroundStyle(OrgLightLook.quiet)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).rotationEffect(.degrees(open ? 90 : 0))
            }
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .handlingFilePathLinks()
        .accessibilityValue(open ? "Shown" : "Hidden")
        .accessibilityIdentifier("org.thread.box.line")
    }
}

/// "Reply to thread" at the card's foot; "Draft to thread" while words of his wait in it.
private struct OrgLightThreadReply: View {
    let draft: String
    let action: () -> Void
    @Environment(\.orgLightPage) private var page
    var body: some View {
        let holds = OrgLight.hasWords(draft)
        // Words that came back: why, and what they are.
        if holds, let why = ComposerDrafts.shared.returnNote(draft) {
            Text(why).font(.footnote).foregroundStyle(Theme.needsText).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("org.thread.returned")
            OrgLightDraftWords(draft: draft, empty: "").font(.subheadline)
        }
        Button(action: action) {
            Text(holds ? "\(OrgLight.draftWord(draft, unsent: page?.look.unsent)) to thread\u{2026}" : "Reply to thread\u{2026}").font(.subheadline).foregroundStyle(Theme.tint).frame(minHeight: 36).walnutTouchTarget(WalnutTouchRoom(top: 0))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("org.thread.reply")
    }
}

/// One of a card's places he can be taken to besides its replies (an approval, the card's own Acknowledge), found as they are.
private struct OrgLightPlace<Shows: Equatable, Content: View>: View {
    let thread: String
    let box: String
    let shows: Shows
    @ViewBuilder let content: () -> Content
    @Environment(\.orgCardWindow) private var window
    @Environment(\.orgCardWindowKey) private var windowKey
    var body: some View {
        OrgWindowed(window: window, key: "\(windowKey)\n\(box)", thread: thread, shows: shows, held: true, identifier: "org.thread.place", card: windowKey) {
            content().modifier(OrgLightMark(id: OrgLight.id(thread, box), part: .box))
        }
    }
}

/// Words he began for a question that is over go to the thread's own draft, where he finds them: never while they are in the
/// writing sheet.
private struct OrgLightRehome: ViewModifier {
    let card: String
    let open: String?
    let go: () -> Void
    @Environment(\.orgLightPage) private var page
    func body(content: Content) -> some View {
        let writes = page?.look.writing?.card == card
        content.onChange(of: [open ?? "", writes ? "writes" : ""], initial: true) { if !writes { go() } }
    }
}

/// Words the list read cut are drawn: the thread is read whole, and once more a moment later for a read a newer list read
/// superseded (the store drops a whole read older than a list read).
struct OrgWholeWords: ViewModifier {
    let thread: OrgThread
    let wants: Bool
    let onWhole: () async -> Void
    func body(content: Content) -> some View {
        content.task(id: "\(thread.id)-\(wants)-\(thread.updatedAt)") {
            guard wants else { return }
            await onWhole()
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { await onWhole() }
        }
    }
}
