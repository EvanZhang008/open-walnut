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
                                     undoCard: ackStays.undoOf(t.id) != nil || (s?.snoozed != nil && s?.pending == false),
                                     boxes: ackStays.greyedBoxes(t.id), followed: ackStays.followedBoxes(t.id), undo: ackStays.undoBoxes(t.id),
                                     chose: ackStays.choseWord(t.id, box: true) ?? ackStays.choseWord(t.id))
        return lightPage.card(t, reads: OrgThreadReads(thread: t, shared: shared, now: now), sent: store.sent(on: t), stay: stay, canReply: sessionId != nil,
                              drafts: OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id), byReply: ServerClientSettings.shared.acksByReply, drawn: drawnOpen)
    }

    /// The page's open part: what is for him, and what waits for him among the threads not placed yet, in this visit's order.
    func lightLead(_ s: OrgThreadModel.Sections, shared: Set<String>, now: Date) -> [LightCard] {
        _ = lightPage.look.turn
        lightPage.window = cardWindow
        lightPage.feed = feed
        lightPage.visit = stay
        let open = OrgThreadModel.openGroups.flatMap { OrgThreadModel.openCards($0, in: s, now: now) }
        let all = open + s.triage.filter { lightCard($0, shared: shared, now: now).waits }
        let lead = lightPage.ordered(all).map { (thread: $0, card: lightCard($0, shared: shared, now: now)) }
        // A page he has not seen yet (the phone's own copy, before the first read) keeps no order.
        lightPage.draws(lead.map { ($0.thread, $0.card) }, keeps: !store.fromCache)
        return lead
    }

    @ViewBuilder
    func lightList(_ lead: [LightCard], sections: OrgThreadModel.Sections, shared: Set<String>, now: Date, proxy: ScrollViewProxy,
                   parents: [String: OrgThreadLayers.Parent], first: OrgThreadsFirstDraw.Draw) -> some View {
        ForEach(lead.filter { first.shows($0.thread.id) }, id: \.thread.id) { x in
            card(x.thread, shared: shared, now: now, snoozed: OrgThreadModel.snoozedNow(x.thread, now: now), parent: parents[x.thread.id], light: x.card).id(x.thread.id)
        }
        let here = Set(lead.map(\.thread.id))
        ForEach([Fold.waiting, .working, .finished, .known, .closed, .archived], id: \.self) { f in
            lightGroup(f.rawValue, f.group.label(doneKinds), f.threads(in: sections), count: f == .archived ? archivedTotal(sections) : nil,
                       identifier: "org.threads.fold.\(f.rawValue)", shared: shared, now: now, parents: parents)
        }
        lightGroup(OrgThreadGroupFolds.watching, "Watching", sections.watching, identifier: "org.threads.group.watching", shared: shared, now: now, parents: parents, copies: true)
        lightGroup(OrgThreadGroupFolds.triage, OrgThreadTriage.label, sections.triage.filter { !here.contains($0.id) }, sends: pending.reversed(),
                   identifier: "org.threads.group.triage", shared: shared, now: now, parents: parents)
        Color.clear.frame(height: 0)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(OrgThreadFeedHold.space)).maxY } action: { lightPage.laid(end: $0) }
        OrgLightTail(page: lightPage)
    }

    /// A group with nothing in it for him now: its head, and a row for each card, which opens under it.
    @ViewBuilder
    private func lightGroup(_ id: String, _ label: String, _ list: [OrgThread], count: Int? = nil, sends: [ThreadsOnlySend] = [], identifier: String,
                            shared: Set<String>, now: Date, parents: [String: OrgThreadLayers.Parent], copies: Bool = false) -> some View {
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
                    ForEach(Array(list.enumerated()), id: \.element.id) { i, t in
                        let key = copies ? "\(id)|\(t.id)" : t.id, his = stay.card(key)
                        let shown = his.opened ?? (t.id == focusThreadId)
                        OrgLightGroupRow(thread: t, snoozed: OrgThreadModel.snoozedNow(t, now: now), now: now, open: shown) {
                            feed.hold(head: id)
                            his.opened = !shown
                        }
                        .contextMenu {
                            if copies, i > 0 { Button("Move up") { move(list, from: i, to: i - 1) } }
                            if copies, i < list.count - 1 { Button("Move down") { move(list, from: i, to: i + 1) } }
                        }
                        .id(copies ? "\(id)-\(t.id)" : "row-\(t.id)")
                        if shown {
                            card(t, shared: shared, now: now, snoozed: OrgThreadModel.snoozedNow(t, now: now), parent: parents[t.id], feedKey: copies ? key : nil,
                                 light: lightCard(t, shared: shared, now: now))
                                .id(copies ? "\(id)-card-\(t.id)" : t.id)
                                .padding(.bottom, 8)
                        }
                    }
                    if let count, count > list.count {
                        Text("The newest \(list.count) are here; all \(count) are on the web.").font(.footnote).foregroundStyle(OrgLightLook.quiet)
                            .padding(.horizontal, 14).padding(.vertical, 8).accessibilityIdentifier("org.threads.closed.more")
                    }
                }
            }
        }
    }

    /// The list with the bar over it, the pinned heading, the floating key and the writing sheet. `shown`: it stands where it opens.
    @ViewBuilder
    func lightFrame(_ list: some View, shown: Bool, all: [OrgThread], now: Date) -> some View {
        if lightOn {
            list
                .overlay {
                    OrgLightOver(page: lightPage, onUndo: lightUndo) { id in
                        if let t = all.first(where: { $0.id == id }), let c = lightPage.card(id) {
                            OrgLightHeading(title: t.title, done: !c.waits,
                                            menu: OrgLightMenu(thread: t, snoozed: OrgThreadModel.snoozedNow(t, now: now), watched: OrgThreadModel.watchedNow(t), now: now,
                                                               writes: sessionId != nil && c.requests < 2 ? OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: id) : nil,
                                                               clears: c.handled, onEdit: { sendEdit(t, $0, card: false, stayed: false) },
                                                               onWrite: { lightAct(t, .write(nil)) }, onClear: { lightAct(t, .clear) }),
                                            pinned: true)
                        }
                    }
                    .opacity(shown ? 1 : 0)
                    .allowsHitTesting(shown)
                }
                .safeAreaInset(edge: .top, spacing: 0) { OrgLightBar(page: lightPage, onClose: onClose) }
                .modifier(OrgLightWriteSheet(page: lightPage, scope: .init(selfTaskId: store.taskId, commands: sessionId != nil, commandsCwd: drawn.place.cwd, commandsHost: drawn.place.host),
                                             onSend: lightSend))
        } else {
            list
        }
    }

    // MARK: - Where it opens

    /// The first read is in, or it took the place of the phone's own copy: the page stands where he is to go on, unless he is on
    /// his way already.
    func lightOpen() {
        guard !lightPage.his, !owesFocus else { cameBack = true; return }
        guard let to = lightPage.opening(store.lightLeft) else { cameBack = true; return }
        landing?.cancel()
        landing = Task { @MainActor in
            await stay.comeBack(to: to.place, cardWindow, feed) { if !cameBack { cameBack = true } }
            guard !Task.isCancelled else { return }
            lightPage.opened(at: to.id)
            landing = nil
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
            case .snooze: if let id = lightReplyId(t, box) { Task { await store.edit(t.id, .snoozeReply(id, nil), tells: false) } }
            }
        case .snooze(let row, let until):
            at(row.box.key)
            if let id = lightReplyId(t, row.box.key) { Task { await store.edit(t.id, .snoozeReply(id, ISO8601DateFormatter().string(from: until)), tells: false) } }
        case .pick(let row, let option):
            at(row.box.key)
            lightPick(t, row, option)
        case .write(let row): lightWrite(t, row)
        case .chat: break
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
        return r.id ?? (r.from == "opener" ? t.opener?.id : nil)
    }

    private func lightPick(_ t: OrgThread, _ row: OrgLightCard.Row, _ option: OrgThread.Option) {
        guard let d = row.decision, let sid = sessionId else { return }
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        guard OrgThreadFollowUpSends.shared.begin(lock, from: lock) else { return }
        Task {
            defer { OrgThreadFollowUpSends.shared.end(lock) }
            if d.cards {
                _ = await pick(t, .init(label: option.label, words: "", images: [], owed: true, draftKey: nil), stayed: false)
                return
            }
            // A question before the one the card waits on: his answer names it, and only it greys.
            let words = d.answer(option.label)
            feed.acted(t.id)
            lightPage.picked(option.label, as: words, card: t.id, box: row.box.key)
            if await !store.followUp(t.id, sessionId: sid, text: words, marksCard: true, staysInPlace: true, asMessage: false) {
                lightPage.picked(nil, as: nil, card: t.id, box: row.box.key)
            }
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
        let answers = row.state == .decides, draft = OrgThreadFollowUpDraft.boxKey(card: card, box: row.box.key)
        // What his words are begun for, as the card's own fields keep it.
        OrgThreadFollowUpDraft.setLock(answers && row.decision?.cards == true ? OrgKeysBelow.decisionLock(t.ask) : row.box.key, card: draft)
        let words = MessageAboutTag.strip(row.titled.text ?? row.box.text ?? "")
        lightPage.look.writing = .init(what: answers ? .answer : .reply, card: t.id, box: row.box.key,
                                       title: answers ? row.name : OrgLight.firstSentence(words) ?? row.name,
                                       question: answers ? row.decision?.question.flatMap { OrgThreadRequestTitle.same($0, row.name) ? nil : $0 } ?? OrgLight.question(in: words) : nil,
                                       draftKey: draft)
    }

    /// His words from the writing sheet. What they answer is what he began them for: a reply that has become a question since is
    /// replied to, never answered, by them.
    func lightSend(_ w: OrgLightWriting, _ text: String, _ images: [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome {
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: w.card)
        guard let t = lightThread(w.card), OrgThreadFollowUpSends.shared.begin(lock, from: w.draftKey) else { return .notSent(nil) }
        defer { OrgThreadFollowUpSends.shared.end(lock) }
        feed.stands(t.id)
        guard let box = w.box, let row = lightPage.row(box, on: w.card) else {
            // To the thread: it reads nothing and answers nothing.
            return await boxFollowUp(t, .init(re: "description", at: nil), draftKey: w.draftKey, text: text, images: images, stayed: false)
        }
        lightPage.pressed(OrgLight.id(t.id, box))
        let page = lightPage, shown = text.isEmpty ? "A picture" : ComposerRefs.inline(text).body
        if w.what == .answer, row.state == .decides, let d = row.decision {
            let words = d.answer(text)
            page.said(shown, as: d.cards ? shown : words, card: t.id, box: box)
            let ok = await followUp(t, words, images: images, decision: d.cards ? .init(owed: true) : nil, draftKey: w.draftKey, stayed: false)
            if !ok { page.said(nil, as: nil, card: t.id, box: box) }
            return ok ? .taken : .notSent(nil)
        }
        var reads = false
        if case .reads = row.state { reads = true }
        if reads { page.said(shown, as: shown, card: t.id, box: box) }
        let outcome = await boxFollowUp(t, OrgKeysBelow.replyRef(row.box, reads: reads), draftKey: w.draftKey, text: text, images: images, stayed: false)
        if reads, outcome != .taken { page.said(nil, as: nil, card: t.id, box: box) }
        return outcome
    }
}
