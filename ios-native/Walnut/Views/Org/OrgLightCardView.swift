import SwiftUI

/// The card of the lighter page (`OrgLight`): a title and three dots, one grey line that opens what the thread is about and its
/// tasks, the Requests that are handled whole behind one line, the live ones with a hairline between them, and its foot. The rest
/// of what a card can say (its parent, what an agent did to it, an approval, why a write was refused, a closed card's Reopen) is
/// drawn by the views the other card uses.
extension OrgThreadCard {
    func lightCard(_ c: OrgLightCard) -> some View {
        let acts = lightActs, past = his.isOpen([OrgLightCard.pastKey]), live = live, writing = live.flatMap { c.writing($0.his?.id) }?.id
        return VStack(alignment: .leading, spacing: 10) {
            // A place of its own in the list: a line that comes or goes here while he reads further down moves nothing.
            OrgLightPlace(thread: t.id, box: OrgLightCard.headKey, shows: true) {
                VStack(alignment: .leading, spacing: 2) {
                    OrgLightHeading(title: t.title, done: !c.waits, menu: lightMenu(c), focus: $titleFocus).walnutTouchRoom(.open).zIndex(1)
                    OrgThreadDescriptionRow(text: t.description, canEdit: !closed, draftKey: OrgThreadDescriptionRow.draftKey(card: followUpKey),
                                            light: .some(latestLine), thread: t, onSave: onDescribe)
                    // With no line to open them under, the tasks stand.
                    if his[.description] || (latestLine == nil && (t.description ?? "").isEmpty) { lightTasks }
                    lightLines
                }
                // A key never takes a tap from the line over it, nor the grey line one from the three dots.
                .walnutTouchRoom(WalnutTouchRoom(top: 1))
            }
            if let closed = t.closed, let why = OrgLightCard.closedWhy(t) {
                OrgThreadChangeText(prefix: closed.how == "acked" ? "Closed by " : "Dropped by ", by: closed.by, after: ": \(why)", nodeTaskId: nodeTaskId)
                    .font(.footnote).foregroundStyle(OrgLightLook.quiet).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("org.thread.closedWhy")
            }
            if !c.past.isEmpty { lightPast(c, acts, open: past) }
            ForEach(c.approvals) { a in
                OrgLightPlace(thread: t.id, box: a.key, shows: a) { OrgThreadApprovals(thread: t, mine: approvals.filter { $0.id == a.id }) }
            }
            requests(c.live, acts, after: past && !c.past.isEmpty, live: live, in: writing)
            if let live, writing == nil { OrgLightPlace(thread: t.id, box: "\nlive", shows: live.writing) { OrgLightLive(live: live, thread: t.id) } }
            if let ack = c.ack {
                OrgLightPlace(thread: t.id, box: OrgLightCard.ackKey, shows: ack) { OrgLightCardAck(state: ack, busy: busy, acts: acts) }
            }
            if refused {
                Label(refusedWords, systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(Theme.needsText)
                    .accessibilityIdentifier("org.thread.refused")
            }
            if closed { keys }
            if canFollowUp {
                OrgLightPlace(thread: t.id, box: OrgLightCard.footKey, shows: c.live.count) {
                    let foot = OrgLightFoot(thread: t.id, card: c, busy: busy, acts: acts, asked: his.isOpen([OrgLightCard.footKey]))
                    if closed { OrgWordsBack(keys: [followUpKey], closed: true) { foot } } else { foot }
                }
            }
            OrgBackLines(node: nodeTaskId ?? "", thread: t.id)
            if keptHere { OrgKeptHereLine() }
        }
        .foregroundStyle(.primary, OrgLightLook.quiet, OrgLightLook.quiet)
        .padding(EdgeInsets(top: 14, leading: OrgLightLook.gutter, bottom: 14, trailing: OrgLightLook.side))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            OrgLightLook.cardShape.fill(OrgLightLook.card)
            if highlighted { OrgLightLook.cardShape.fill(Theme.tintSoft.opacity(OrgThreadRevealModel.highlightTint)) }
        }
        .overlay { OrgLightLook.cardShape.strokeBorder(highlighted ? AnyShapeStyle(Theme.tint) : AnyShapeStyle(Color(uiColor: .separator)), lineWidth: highlighted ? 2.5 : 1).allowsHitTesting(false) }
        #if DEBUG
        .overlay(alignment: .topTrailing) { if testMarked { DebugRevealMarker(threadId: t.id) } }
        .overlay(alignment: .topLeading) { if highlighted { DebugRevealMarker(threadId: t.id, visible: true, outlineOf: highlightFocus) } }
        #endif
        .onChange(of: questions(c), initial: true) { wordsFollow(c) }
        .modifier(OrgWholeWords(thread: t, wants: c.boxes.map { $0.clippedBesideUpdate || c.requests.contains { $0.rows.contains { $0.box.cut } } } ?? false, onWhole: onWhole))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.\(t.id)")
    }

    private var inQuestion: Bool { his.isOpen([OrgLightCard.usedKey(OrgThreadBoxes.decisionKey, own: true), OrgLightCard.usedKey(OrgThreadBoxes.decisionKey, own: false)]) }
    /// Which question stands in which row, and whether he is in the box of the card's own.
    private func questions(_ c: OrgLightCard) -> [String] {
        c.requests.flatMap(\.rows).compactMap { r in r.decision.map { "\(r.box.key)\n\($0.question ?? "")" } } + [inQuestion ? "used" : ""]
    }
    /// Words he left in the box of the card's question go where that question stands now, never while he is in it or they are on their way.
    private func wordsFollow(_ c: OrgLightCard) {
        guard canFollowUp, !closed, !inQuestion, !OrgThreadFollowUpSends.shared.inFlight.contains(followUpKey) else { return }
        OrgThreadFollowUpDraft.follows(c, on: t, card: followUpKey)
    }

    /// The Requests handled whole: one line, which opens to a line for each, and a key that turns them all. One he writes in folds by no press.
    @ViewBuilder
    private func lightPast(_ c: OrgLightCard, _ acts: OrgLightActs, open: Bool) -> some View {
        let holds = { OrgLight.hasWords(acts.draft($0)) }, free = c.past.filter { !$0.inUse(his, holds: holds) }, shut = free.contains { !c.opens($0, his, holds: holds) }
        HStack(spacing: 12) {
            OrgLightHandled(words: OrgStatusWords.fold(c.past.flatMap(\.rows).map(\.box), light: true), open: open, id: "org.thread.boxes.earlier") {
                guard !open || free.count == c.past.count else { return }
                list?.hold(card: row)
                c.turnPast(his, open: !open)
            }
            Spacer(minLength: 0)
            if open, c.past.count > 1, !free.isEmpty {
                Button(shut ? "Expand all" : "Collapse all") { list?.hold(card: row); c.turn(nil, his, open: shut) }
                    .font(.subheadline).foregroundStyle(OrgLightLook.quiet).frame(minHeight: 32).walnutTouchTarget().buttonStyle(.plain)
                    .accessibilityIdentifier("org.thread.handled.all")
            }
        }
        if open {
            ForEach(c.past, id: \.place) { q in
                let whole = c.opens(q, his, holds: holds)
                let turn = { if !q.inUse(his, holds: holds) { list?.hold(card: row); c.turn(q, his, open: !whole) } }
                if whole {
                    OrgLightRequestView(thread: t, request: q, now: now, busy: busy, canReply: canFollowUp && !closed, taskOf: handedTask, acts: acts, onFold: c.past.count == 1 ? nil : turn)
                } else {
                    OrgLightPlace(thread: t.id, box: q.headKey, shows: q.name) { OrgLightRequestFold(request: q, open: false, now: now, action: turn) }
                }
            }
        }
    }

    private func requests(_ list: [OrgLightCard.Request], _ acts: OrgLightActs, after: Bool = false, live: OrgCardStreamLive.BoxLive? = nil, in writing: String? = nil) -> some View {
        ForEach(list, id: \.place) { q in
            OrgLightRequestView(thread: t, request: q, now: now, busy: busy, canReply: canFollowUp && !closed, taskOf: handedTask, acts: acts, lined: after || q.id != list.first?.id,
                                live: q.id == writing ? live : nil)
        }
    }

    func lightMenu(_ c: OrgLightCard) -> OrgLightMenu {
        OrgLightMenu(thread: t, snoozed: snoozed, watched: c.over || closed ? nil : OrgThreadModel.hisWatch(t), now: now, onEdit: lightDoes.edit,
                     // With more of them, or none, the box stands at the card's foot.
                     onNew: canFollowUp && !closed && c.live.count == 1 ? { his.set([OrgLightCard.footKey], open: true) } : nil)
    }

    private var lightActs: OrgLightActs {
        var acts = lightDoes
        acts.chat = chatJump.map { jump in { jump.asked = $0.box.messages.last } }
        return acts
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

    /// The tasks that work on it, a chip each; one opens its session.
    @ViewBuilder
    private var lightTasks: some View {
        let ids = taskIDs
        if !ids.isEmpty {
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
            .padding(.vertical, 6)
        }
    }
}

/// A card's title and its three dots, in its place and pinned under the bar.
struct OrgLightHeading: View {
    let title: String
    /// Nothing on it waits for him.
    let done: Bool
    let menu: OrgLightMenu
    var pinned = false
    var focus: AccessibilityFocusState<Bool>.Binding? = nil
    @Environment(\.orgLightFold) private var fold

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            words.frame(maxWidth: .infinity, alignment: .leading)
            if let fold {
                Button(action: fold) { Image(systemName: "chevron.up").font(.caption.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).walnutTouchTarget() }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Fold \(title)")
                    .accessibilityIdentifier("org.thread.fold")
            }
            if let on = menu.watched { OrgLightEye(title: title, on: on) { menu.onEdit(.watch(!on)) } }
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

/// The three dots of a card: everything the card itself can do.
struct OrgLightMenu: View {
    let thread: OrgThread
    let snoozed: Bool
    /// He watches it (the eye by the title); nil: closed, so there is nothing to watch.
    let watched: Bool?
    let now: Date
    let onEdit: (OrgThreadEdit) -> Void
    /// Opens the box for a new Request; nil: it stands at the card's foot already.
    let onNew: (() -> Void)?
    @Environment(\.artifactOpener) private var artifacts

    var body: some View {
        Menu {
            if let onNew { Button("New request", systemImage: "square.and.pencil", action: onNew).accessibilityIdentifier("org.thread.reply") }
            if let artifacts { ArtifactMenuRow(thread: thread, opener: artifacts) }
            if thread.closed == nil {
                Section("Snooze this thread") {
                    ForEach(OrgLight.snoozes(now: Date()), id: \.label) { s in
                        Button(s.label) { onEdit(.snooze(ISO8601DateFormatter().string(from: s.until))) }
                    }
                    if snoozed { Button("Unsnooze") { onEdit(.snooze("")) } }
                }
            }
        } label: { OrgLightDots() }
        .walnutMenuTouch()
        .accessibilityLabel("More for this thread")
        .accessibilityIdentifier("org.thread.more")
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
