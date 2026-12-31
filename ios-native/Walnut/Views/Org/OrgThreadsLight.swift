import SwiftUI

/// The lighter Threads page (`OrgLight`) in the list that hosts it: its cards and groups in their order, the bar and the key
/// over them, where it opens, and what each press does. The list itself (its reads, its presses held grey, its scroll) is
/// `OrgThreadsView`'s as ever.
extension OrgThreadsView {
    typealias LightCard = (thread: OrgThread, card: OrgLightCard)

    /// Card `t` as it is drawn now.
    func lightCard(_ t: OrgThread, shared: Set<String>, now: Date) -> OrgLightCard {
        let s = ackStays.stays[t.id]
        let stay = OrgLightCard.Stay(whole: s?.whole == true, snoozed: s?.snoozed?.word,
                                     undoCard: ackStays.undoOf(t.id) != nil || (s?.snoozed != nil && s?.pending == false) || ackStays.cardOut(t.id),
                                     boxes: ackStays.greyedBoxes(t.id), followed: ackStays.followedBoxes(t.id), undo: ackStays.undoBoxes(t.id).union(ackStays.boxesOut(t.id)),
                                     chose: ackStays.choseWord(t.id, box: true) ?? ackStays.choseWord(t.id),
                                     acks: OrgDecisionAcks.shared.stages)
        let sent = store.sent(on: t), t = OrgThreadSent.drawn(t, sent)
        let asks = t.closed == nil ? (drawn.approvals[t.id] ?? []).map { OrgLightCard.Approval(id: $0.id, name: $0.lead.text) } : []
        let live = s == nil ? nil : store.threads?.first { $0.id == t.id }
        var c = lightPage.card(t, reads: OrgThreadReads(thread: t, shared: shared, now: now), sent: sent, stay: stay, approvals: asks, canReply: sessionId != nil,
                              live: live, drafts: OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id), byReply: ServerClientSettings.shared.acksByReply, drawn: drawnOpen)
        c.over = (live ?? t).closed != nil
        return c
    }

    /// The page's cards: the open part (what is for him, and what waits for him among the threads not placed yet, in this visit's
    /// order), and those that stand open among the rows of the groups below.
    struct LightCards { var lead: [LightCard] = []; var rows: [String: OrgLightCard] = [:] }

    func lightCards(_ s: OrgThreadModel.Sections, shared: Set<String>, now: Date) -> LightCards {
        _ = lightPage.look.turn
        lightPage.window = cardWindow
        lightPage.feed = feed
        lightPage.visit = stay
        let open = OrgThreadModel.openGroups.flatMap { OrgThreadModel.openCards($0, in: s, now: now) }
        let unplaced = s.triage.filter { lightCard($0, shared: shared, now: now).waits }
        // As the list has them: with its folds off, today's page has the threads not placed yet first.
        let all = lightPageOn || ServerClientSettings.shared.isOn(OrgThreadGroupFolds.experimentID) ? open + unplaced : unplaced + open
        let lead = lightPage.ordered(all).map { (thread: $0, card: lightCard($0, shared: shared, now: now)) }
        let here = Set(lead.map(\.thread.id)), written = OrgThreadFollowUpDraft.threads(nodeId: store.taskId)
            .union(KeptBacks.shared.all.filter { $0.node == store.taskId }.map(\.thread))
        let rows = (Self.lightGroups.flatMap { $0.threads(in: s) } + s.triage).filter { t in
            !here.contains(t.id) && lightPage.stands(t.id, now: drawn.approvals[t.id]?.isEmpty == false || written.contains(t.id) || store.refusedThreadId == t.id || store.waiting[t.id] != nil)
        }.map { (thread: $0, card: lightCard($0, shared: shared, now: now)) }
        // A page he has not seen yet (the phone's own copy, before the first read) keeps no order.
        lightPage.draws(lead.map { ($0.thread, $0.card) }, rows: rows.map { ($0.thread, $0.card) }, keeps: !store.fromCache)
        return LightCards(lead: lead, rows: Dictionary(rows.map { ($0.thread.id, $0.card) }) { a, _ in a })
    }
    private static let lightGroups: [Fold] = [.waiting, .working, .finished, .known, .closed, .archived]

    @ViewBuilder
    func lightList(_ cards: LightCards, sections: OrgThreadModel.Sections, shared: Set<String>, now: Date, proxy: ScrollViewProxy,
                   parents: [String: OrgThreadLayers.Parent], first: OrgThreadsFirstDraw.Draw) -> some View {
        let lead = cards.lead
        ForEach(lead.filter { first.shows($0.thread.id) }, id: \.thread.id) { x in
            card(x.thread, shared: shared, now: now, snoozed: OrgThreadModel.snoozedNow(x.thread, now: now), parent: parents[x.thread.id], light: x.card).id(x.thread.id)
        }
        let here = Set(lead.map(\.thread.id))
        ForEach(Self.lightGroups, id: \.self) { f in
            lightGroup(f.rawValue, f.group.label(doneKinds), f.threads(in: sections), count: f == .archived ? archivedTotal(sections) : nil,
                       identifier: "org.threads.fold.\(f.rawValue)", shared: shared, now: now, parents: parents, stand: cards.rows)
        }
        lightGroup(OrgThreadGroupFolds.triage, OrgThreadTriage.label, sections.triage.filter { !here.contains($0.id) }, sends: pending.reversed(),
                   identifier: "org.threads.group.triage", shared: shared, now: now, parents: parents, stand: cards.rows)
        Color.clear.frame(height: 0)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(OrgThreadFeedHold.space)).maxY } action: { lightPage.laid(end: $0) }
        OrgLightTail(page: lightPage)
    }

    /// Folds the card he opened from a row of group `group`, back to that row; nil for one that `stands` open by itself.
    private func foldBack(_ card: String, in group: String, stands: Bool) -> (@MainActor () -> Void)? {
        guard !stands else { return nil }
        return {
            feed.hold(head: group)
            stay.card(card).opened = false
        }
    }

    /// A group with nothing in it for him now: its head, and a row for each card, which opens in its place. Those of `stand` are open,
    /// the group folded or not.
    @ViewBuilder
    private func lightGroup(_ id: String, _ label: String, _ list: [OrgThread], count: Int? = nil, sends: [ThreadsOnlySend] = [], identifier: String,
                            shared: Set<String>, now: Date, parents: [String: OrgThreadLayers.Parent], stand: [String: OrgLightCard] = [:]) -> some View {
        let open = foldBinding(id), n = (count ?? list.count) + sends.count
        if n > 0 {
            VStack(alignment: .leading, spacing: 0) {
                OrgLightGroupHead(label: label, count: n, open: open.wrappedValue, identifier: identifier) {
                    feed.hold(head: id)
                    open.wrappedValue.toggle()
                }
                .id("fold.\(id)")
                .modifier(OrgThreadFeedHeadMark(hold: feed, key: id, spacing: Self.cardSpacing) { _ in })
                if open.wrappedValue {
                    ForEach(sends) { send in
                        ThreadsOnlyPendingCard(send: send, name: name)
                            .modifier(ThreadsOnlyPlaceMark(places: flightPlaces, threadId: ThreadsOnlyPendingCard.placeKey(send.id)))
                            .padding(.top, 8)
                    }
                }
                ForEach(list.filter { open.wrappedValue || stand[$0.id] != nil }) { t in
                    let his = stay.card(t.id), stands = stand[t.id]
                    let shown = stands != nil || his.opened ?? (t.id == focusThreadId)
                    // The card takes its row's place, so its title and its line stand once; the key by its title gives the row back.
                    if !shown {
                        OrgLightGroupRow(thread: t, snoozed: OrgThreadModel.snoozedNow(t, now: now), now: now) {
                            feed.hold(head: id)
                            his.opened = true
                        }
                        .id("row-\(t.id)")
                    }
                    if shown {
                        card(t, shared: shared, now: now, snoozed: OrgThreadModel.snoozedNow(t, now: now), parent: parents[t.id],
                             light: stands ?? lightCard(t, shared: shared, now: now))
                            .environment(\.orgLightFold, foldBack(t.id, in: id, stands: stands != nil))
                            .onAppear { lightPage.opens(t.id, true) }
                            .onDisappear { lightPage.opens(t.id, false) }
                            .id(t.id)
                            .padding(.bottom, 8)
                    }
                }
                if open.wrappedValue, let count, count > list.count {
                    Text("The newest \(list.count) are here; all \(count) are on the web.").font(.footnote).foregroundStyle(OrgLightLook.quiet)
                        .padding(.horizontal, 14).padding(.vertical, 8).accessibilityIdentifier("org.threads.closed.more")
                }
            }
        }
    }

    /// The list with the bar over it, the pinned heading, the floating key and the writing sheet. `shown`: it stands where it opens.
    @ViewBuilder
    func lightFrame(_ list: some View, shown: Bool, all: [OrgThread], now: Date) -> some View {
        if lightOn {
            let watched = lightWatched()
            list
                .background(OrgLightLook.page)
                .overlay {
                    OrgLightOver(page: lightPage, first: lightPage.order.first, shown: shown, glass: onClose == nil && ComposerCard.glass, onUndo: lightUndo,
                                 watched: watched, onWatched: openWatched, onMoveWatched: { moveWatched(watched, from: $0, to: $1) }) { id in
                        if let t = all.first(where: { $0.id == id }), let c = lightPage.card(id) {
                            OrgLightHeading(title: t.title, done: !c.waits,
                                            menu: OrgLightMenu(thread: t, snoozed: OrgThreadModel.snoozedNow(t, now: now), watched: store.threads?.first { $0.id == id }?.closed == nil && t.closed == nil ? OrgThreadModel.hisWatch(t) : nil, now: now,
                                                               writes: sessionId != nil && t.closed == nil && c.requests < 2 ? OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: id) : nil,
                                                               clears: c.handled, onEdit: { lightAct(t, .edit($0)) },
                                                               onWrite: { lightAct(t, .write(nil)) }, onClear: { lightAct(t, .clear) }),
                                            pinned: true, news: t.closed == nil ? OrgNewsKey(thread: t, boxes: c.rows.map(\.box), his: stay.card(t.id), ground: OrgLightLook.card) : nil)
                                .environment(\.orgLightPage, lightPage)
                        }
                    }
                }
                .safeAreaInset(edge: .top, spacing: 0) { OrgLightBar(page: lightPage, watched: watched, onClose: onClose, onCard: toCard) }
                .modifier(OrgLightWatchReads(store: store))
                .modifier(OrgLightWriteSheet(page: lightPage, scope: .init(selfTaskId: store.taskId, commands: sessionId != nil, commandsCwd: drawn.place.cwd, commandsHost: drawn.place.host),
                                             drew: { lightThread($0.card)?.drawn_to }, onSend: lightSend))
        } else {
            list
        }
    }

    // MARK: - Where it opens

    /// The first read is in, or it took the place of the phone's own copy, or he is back in the app: the page stands where he is
    /// to go on, unless he is on his way already.
    func lightOpen() {
        guard !lightPage.his, !owesFocus else { cameBack = true; return }
        let to = lightPage.opening(store.lightLeft)
        guard to != nil || cardWindow.scroll.map({ $0.contentOffset.y + $0.adjustedContentInset.top > 1 }) == true else {
            cameBack = true
            lightPage.opened(at: nil)
            return
        }
        stay.ride.start {
            if let to {
                await stay.comeBack(to: to.place, cardWindow, feed) { if !cameBack { cameBack = true } }
            } else if let scroll = cardWindow.scroll {
                feed.pageScrolls()
                scroll.setContentOffset(CGPoint(x: 0, y: -scroll.adjustedContentInset.top), animated: false)
                cameBack = true
            }
            if !Task.isCancelled { lightPage.opened(at: to?.id) }
        }
    }

    /// He is back in the app after he left it: what he handled folds, and he stands at the reply he was at, as on a page made
    /// anew. Not while he writes or speaks.
    func lightReturned() {
        guard lightPage.look.writing == nil, !feed.isWriting else { return }
        let brought = stay.ride.isOn || owesFocus
        store.lightLeft = lightPage.left
        Task {
            let kept = ackStays.unanswered.union(store.writing)
            await releaseAckStays(animated: false, but: kept, clears: true)
            drawnOpen.startOver(keeping: kept)
            lightPage.startOver(keeping: kept)
            // A card asked for (a push that opened the app) is where he goes.
            if brought { lightPage.brought() } else { cameBack = false; lightVisit += 1 }
        }
    }

    // MARK: - What he presses

    func lightAct(_ t: OrgThread, _ act: OrgLightAct) {
        func at(_ box: String) {
            lightPage.pressed(OrgLight.id(t.id, box))
            feed.stands(t.id)
        }
        switch act {
        case .ack(let row, let seen):
            at(row.box.key)
            sendEdit(t, .ackAnswers([seen]), card: false, stayed: false)
        case .ackCard:
            at(OrgLightCard.ackKey)
            sendEdit(t, .acknowledge, card: true, stayed: false)
        case .undo(let box, let undo):
            at(box)
            switch undo {
            case .press(let id): undoPress(t, box: id)
            case .card: undoPress(t, box: nil)
            case .snooze: lightSnooze(t, box, until: nil)
            case .decision: if let d = lightPage.row(box, on: t.id)?.decision { OrgDecisionAcks.shared.undo(OrgDecisionAck.key(d.asked, on: t)) }
            }
        case .snooze(let row, let until):
            at(row.box.key)
            lightSnooze(t, row.box.key, until: until)
        case .pick(let row, let option):
            at(row.box.key)
            lightPick(t, row, option)
        case .ackDecision(let row):
            guard let d = row.decision else { return }
            at(row.box.key)
            let on = OrgLightCard.on(row.box, of: t, visit: lightPage.visit(t.id).id)
            decisionAck(t, d.asked, on: on)?.press()
        case .write(let row): lightWrite(t, row)
        case .edit(let edit): sendEdit(t, edit, card: false, stayed: false)
        case .clear:
            Task {
                let kept = ackStays.unanswered.union(store.writing)
                await releaseAckStays(animated: false, but: kept, clears: true)
                let gone = Set(lightPage.order).subtracting(kept)
                drawnOpen.clear(gone)
                lightPage.putAway(gone)
            }
        }
    }

    private func lightUndo(_ id: String) {
        let p = id.split(separator: "\n", maxSplits: 1).map(String.init)
        guard p.count == 2, let t = lightThread(p[0]), let c = lightPage.card(p[0]) else { return }
        let undo = p[1] == OrgLightCard.ackKey ? c.ack?.ended?.undo : lightPage.row(p[1], on: p[0])?.state.ended?.undo
        if let undo { lightAct(t, .undo(box: p[1], undo)) }
    }

    /// Thread `id` as the list draws it now.
    func lightThread(_ id: String) -> OrgThread? { ackStays.drawn(store.threads ?? []).first { $0.id == id } }

    /// The id of the node's message a reply draws.
    private func lightReplyId(_ t: OrgThread, _ box: String) -> String? {
        guard let b = lightPage.row(box, on: t.id)?.box, let r = OrgLightCard.reply(b, t) else { return nil }
        return OrgThreadItems.idOf(r, first: t.opener?.id)
    }

    /// His Snooze of the reply in `box` (`until` nil: taken back), on a card he pressed on before too.
    private func lightSnooze(_ t: OrgThread, _ box: String, until: Date?) {
        guard let id = lightReplyId(t, box) else { return }
        let was = lightPage.row(box, on: t.id)?.box.snoozedUntil, put = until.map { ISO8601DateFormatter().string(from: $0) }, key = OrgLight.id(t.id, id), at = OrgThreadModel.stamp(AppClock.now())
        ackStays.puts(t.id, reply: id, until: put, now: at)
        let press = lightPage.puts.press(key, was: was)
        Task {
            let ok = await store.edit(t.id, .snoozeReply(id, put), tells: false)
            if case .back(let until)? = lightPage.puts.answered(key, press, ok: ok, put: put) { ackStays.puts(t.id, reply: id, until: until, now: at) }
        }
    }

    private func lightPick(_ t: OrgThread, _ row: OrgLightCard.Row, _ option: OrgThread.Option) {
        guard row.change == nil else { return lightRepick(t, row, option) }
        guard let d = row.decision else { return }
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        guard OrgThreadFollowUpSends.shared.begin(lock, from: lock) else { return }
        let on = OrgLightCard.on(row.box, of: t, option: option, visit: lightPage.visit(t.id).id)
        Task {
            defer { OrgThreadFollowUpSends.shared.end(lock) }
            _ = await pick(t, .init(label: option.label, words: "", images: [], owed: true, draftKey: nil), asked: d.asked, stayed: false, holds: d.cards, on: on)
        }
    }

    /// Another choice on a question he picked on: his words to the reply that asks it. Refused, the one before it stands again.
    private func lightRepick(_ t: OrgThread, _ row: OrgLightCard.Row, _ option: OrgThread.Option) {
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        guard let to = row.change, row.state.ended?.chosen != option.id, OrgThreadFollowUpSends.shared.begin(lock, from: lock) else { return }
        let on = OrgLightCard.on(row.box, of: t, option: option, visit: lightPage.visit(t.id).id)
        lightPage.changes(t.id, on.reply, refused: false)
        Task {
            defer { OrgThreadFollowUpSends.shared.end(lock) }
            guard case .notSent = await boxFollowUp(t, to, draftKey: nil, text: option.label, images: [], stayed: false, on: on) else { return }
            lightPage.changes(t.id, on.reply, refused: true)
            AccessibilityNotification.Announcement(OrgLight.changeRefused).post()
        }
    }

    private func lightWrite(_ t: OrgThread, _ row: OrgLightCard.Row?) {
        let card = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        guard let row else {
            OrgThreadFollowUpDraft.setLock("card", card: card)
            lightPage.look.writing = .init(what: .thread, card: t.id, title: t.title, draftKey: card)
            return
        }
        lightPage.pressed(OrgLight.id(t.id, row.box.key))
        lightPage.look.writing = lightWriting(t, row)
    }

    /// What words he writes on `row` answer, and the draft they are kept in.
    func lightWriting(_ t: OrgThread, _ row: OrgLightCard.Row) -> OrgLightWriting {
        let card = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        let answers = row.state == .decides, asked = answers ? row.decision?.question : nil, draft = OrgThreadFollowUpDraft.boxKey(card: card, box: row.box.key)
        // Words left there for a question that is over are none for this one.
        OrgThreadFollowUpDraft.rehomeAnswer(card: card, open: OrgThreadReads(thread: t, shared: [], now: Date()).decisionLock)
        OrgThreadFollowUpDraft.setLock(answers ? OrgKeysBelow.decisionLock(asked) : row.box.key, card: draft)
        let words = MessageAboutTag.strip(CardTagLines.strip(row.titled.text ?? row.box.text ?? ""))
        return .init(what: answers ? .answer : .reply, card: t.id, box: row.box.key, reply: OrgLightCard.drawn(row.box, t),
                     title: answers ? row.name : OrgLight.firstSentence(words) ?? row.name, asked: asked, names: answers ? row.decision?.asked : nil,
                     // Asked with no question of its own, its whole words stand there.
                     question: answers ? [asked ?? words].first { !$0.isEmpty && !OrgThreadRequestTitle.same($0, row.name) } : nil,
                     draftKey: draft)
    }

    /// His words from the writing sheet, to what he began them on (`OrgLightCard.takes`).
    func lightSend(_ w: OrgLightWriting, _ text: String, _ images: [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome {
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: w.card)
        guard let t = lightThread(w.card), OrgThreadFollowUpSends.shared.begin(lock, from: w.draftKey) else { return .notSent(nil) }
        defer { OrgThreadFollowUpSends.shared.end(lock) }
        feed.stands(t.id)
        lightPage.sends(w)
        let outcome = await lightSends(t, w, text, images)
        if case .notSent = outcome { lightPage.refused(w) }
        return outcome
    }

    private func lightSends(_ t: OrgThread, _ w: OrgLightWriting, _ text: String, _ images: [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome {
        guard let row = lightPage.card(t.id)?.takes(w, on: t) else {
            // The question is on the card no more: his answer is its own still, by its id.
            if let asked = w.names, asked.id != nil || asked.to != nil { return await answers(t, text, images: images, asked: asked, draftKey: w.draftKey) }
            // To the thread: it reads nothing and answers nothing.
            return await boxFollowUp(t, .init(re: "description", at: nil), draftKey: w.draftKey, text: text, images: images, stayed: false)
        }
        lightPage.pressed(OrgLight.id(t.id, row.box.key))
        let on = OrgLightCard.on(row.box, of: t, said: text.isEmpty ? "A picture" : ComposerRefs.inline(text).body, visit: lightPage.visit(t.id).id)
        if w.what == .answer, row.state == .decides, let d = row.decision {
            return await answers(t, text, images: images, asked: w.names ?? d.asked, word: d.cards ? OrgStatusWords.replied : nil, owed: true, draftKey: w.draftKey, on: on)
        }
        // On a reply that waits they stand where its keys were; on one he handled they are a message of their own.
        var reads = false
        if case .reads = row.state { reads = true }
        return await boxFollowUp(t, OrgKeysBelow.replyRef(row.box, reads: reads), draftKey: w.draftKey, text: text, images: images, stayed: false, on: reads ? on : nil)
    }
}
