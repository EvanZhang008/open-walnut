import SwiftUI

/// The lighter Threads page (`OrgLight`) in the list that hosts it: its cards and groups in their order, the bar over
/// them, where it opens, and what each press does. The list itself (its reads, its presses held grey, its scroll) is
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
                                     acks: OrgDecisionAcks.shared.shown, picks: OrgDecisionAcks.shared.picks)
        let sent = store.sent(on: t), t = lightPage.besides.drawn(OrgThreadSent.drawn(t, sent), live: store.threads?.first { $0.id == t.id })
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
        // A page he has not seen yet (nothing, or the phone's own copy, before the first read) keeps no order, and nothing of it is new.
        lightPage.draws(lead.map { ($0.thread, $0.card) }, rows: rows.map { ($0.thread, $0.card) }, keeps: !store.fromCache && store.threads != nil)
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

    /// The list with the bar over it, the pinned heading and the key to what came. `shown`: it stands where it opens.
    @ViewBuilder
    func lightFrame(_ list: some View, shown: Bool, all: [OrgThread], now: Date) -> some View {
        if lightOn {
            let watched = lightWatched()
            list
                .background(OrgLightLook.page)
                // At its top: the heading is as tall as its words, and centred it lay over the middle of what he reads.
                .overlay(alignment: .top) {
                    OrgLightOver(page: lightPage, first: lightPage.order.first, shown: shown,
                                 watched: watched, onWatched: openWatched, onMoveWatched: { moveWatched(watched, from: $0, to: $1) }) { id in
                        if let t = all.first(where: { $0.id == id }), let c = lightPage.card(id) {
                            OrgLightHeading(title: t.title, done: !c.waits,
                                            menu: OrgLightMenu(thread: t, snoozed: OrgThreadModel.snoozedNow(t, now: now), watched: store.threads?.first { $0.id == id }?.closed == nil && t.closed == nil ? OrgThreadModel.hisWatch(t) : nil, now: now,
                                                               onEdit: { sendEdit(t, $0, card: false, stayed: false) },
                                                               onNew: sessionId != nil && t.closed == nil && c.live.count == 1 ? { stay.card(id).set([OrgLightCard.footKey], open: true) } : nil),
                                            pinned: true)
                                .dynamicTypeSize(...OrgLightLook.barText)
                                .environment(\.orgLightPage, lightPage)
                        }
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) { OrgLightNews(page: lightPage, shown: shown).dynamicTypeSize(...OrgLightLook.barText).previewDockFloor(key: "threads-news") }
                .safeAreaInset(edge: .top, spacing: 0) { OrgLightBar(page: lightPage, watched: watched, onClose: onClose, onCard: toCard).dynamicTypeSize(...OrgLightLook.barText) }
                .modifier(OrgLightWatchReads(store: store))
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
        guard !feed.isWriting else { return }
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

    /// What each thing on card `t` does.
    func lightActs(_ t: OrgThread) -> OrgLightActs {
        func at(_ box: String) {
            lightPage.pressed(OrgLight.id(t.id, box))
            feed.stands(t.id)
        }
        var acts = OrgLightActs()
        acts.ack = { rows in
            let seen = rows.compactMap { r in if case .reads(let s) = r.state { s } else { nil } }
            guard let first = rows.first, !seen.isEmpty else { return }
            at(first.box.key)
            sendEdit(t, .ackAnswers(seen), card: false, stayed: false)
        }
        acts.ackCard = {
            at(OrgLightCard.ackKey)
            sendEdit(t, .acknowledge, card: true, stayed: false)
        }
        acts.undo = { box, undo in
            at(box)
            switch undo {
            case .press(let id): undoPress(t, box: id)
            case .card: undoPress(t, box: nil)
            case .snooze: lightSnooze(t, box, until: nil)
            case .decision: if let d = lightPage.row(box, on: t.id)?.decision { OrgDecisionAcks.shared.takesBack(OrgDecisionAck.key(d.asked, on: t)) }
            }
        }
        acts.unread = { row in
            at(row.box.key)
            lightPage.keeps(row.box.key, on: t.id)
            markUnread(t, OrgLightCard.handled(row, on: t))
        }
        acts.snooze = { row, until in
            at(row.box.key)
            lightSnooze(t, row.box.key, until: until)
        }
        acts.pick = { row, option, words, images, draft in
            at(row.box.key)
            return await lightPick(t, row, option, words, images, draft)
        }
        acts.ackDecision = { row in
            guard let d = row.decision else { return }
            at(row.box.key)
            decisionAck(t, d.asked, on: OrgLightCard.on(row.box, of: t, visit: lightPage.visit(t.id).id))?.press()
        }
        acts.hide = { request in
            feed.hold(card: t.id)
            lightPage.folds(request, on: t.id)
        }
        acts.edit = { sendEdit(t, $0, card: false, stayed: false) }
        acts.card = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id)
        acts.scope = .init(selfTaskId: store.taskId, commands: sessionId != nil, commandsCwd: drawn.place.cwd, commandsHost: drawn.place.host)
        acts.drew = { lightThread(t.id)?.drawn_to }
        acts.enters = { row in if let row { lightPage.pressed(OrgLight.id(t.id, row.box.key)) } }
        acts.begins = { row, draft, anew in
            guard let row else {
                // Words of a question that is gone from the card came here with what they are for.
                if !anew, let was = OrgLightWriting.kept(draft) { return was }
                OrgThreadFollowUpDraft.setLock("card", card: draft)
                return nil
            }
            return lightBegins(t, row, in: draft, anew: anew)
        }
        acts.send = { w, draft, text, images in await lightSend(t.id, w, draft, text, images) }
        return acts
    }

    /// The replies `names` are his to read again: the server's answer draws them, in their place.
    private func markUnread(_ t: OrgThread, _ names: [String]) {
        guard !names.isEmpty else { return }
        Task {
            guard await store.undo(t.id, at: nil, boxes: names) == .done else {
                AccessibilityNotification.Announcement(store.refusedWhy ?? OrgThreadsStore.refusedWords).post()
                return
            }
            ackStays.unreads(t.id, names)
            ackFocusCount += 1
            ackRestoreFocus = "\(t.id)\n\(names[0])#\(ackFocusCount)"
        }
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

    /// His choice, or another on a question he picked on: it waits its seconds, on disk, with Undo beside it, as in the Card view
    /// (`OrgHeldSend`). Taken back, or not sent, the one before it stands again and his words are in the row. False: nothing was pressed.
    private func lightPick(_ t: OrgThread, _ row: OrgLightCard.Row, _ option: OrgThread.Option, _ words: String, _ images: [SelectedImage], _ draft: String?) async -> Bool {
        guard let sessionId, let d = row.decision, row.state.ended?.chosen != option.id else { return false }
        let changes = row.change != nil, to = OrgCardTarget(thread: t, row: row, change: changes ? d.asked.id : nil, answers: !changes)
        let visit = lightPage.visit(t.id).id, drawn = OrgLightCard.drawn(row.box, t), key = OrgHeldSend.pickKey(OrgDecisionAck.key(d.asked, on: t))
        OrgHadOnScreen.shared.look(pressed: true)
        let reach = OrgThreadItems.reach(AnswerFields.optionWithWords(option.label, words), pick: option.label, on: t,
                                         drew: store.cardDrew(t, draft, picked: true, acts: [d.asked.id]))
        let beside = changes ? nil : lightPage.besides.press(t, OrgThreadItems.besides(d.asked.id, reach, on: t))
        let held = OrgDecisionAcks.shared.hold(OrgHeldSend(
            key: key, says: OrgAckStay.choseWord(option.label), node: store.taskId, thread: t.id, lock: OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id),
            draft: draft, words: words, images: images, option: option,
            makes: { [store] words, typed, pictures in store.cardWords(to, option, words, typed: typed, pictures: pictures, draftKey: draft, sessionId: sessionId, visit: visit) },
            send: { await cardSend(to, option, $0, images, draft: draft, later: $1) },
            became: { outcome in
                lightPage.besides.went(beside, on: t.id, outcome)
                guard case .notSent(let why) = outcome else { return }
                if changes { lightPage.changes(t.id, drawn, refused: true) } else { store.refuses(t.id, why ?? OrgThreadsStore.refusedWords) }
                AccessibilityNotification.Announcement(changes ? OrgLight.changeRefused : why ?? OrgThreadsStore.refusedWords).post()
            },
            undone: { lightPage.besides.back(beside, on: t.id) }))
        guard held else {
            lightPage.besides.back(beside, on: t.id)
            return false
        }
        if changes { lightPage.changes(t.id, drawn, refused: false) }
        // With pictures it is on disk a moment later: they leave their row then.
        return await OrgDecisionAcks.shared.made(key)
    }

    /// What the words in `draft` are for: what they were written for, where some stand there; else, or begun `anew`,
    /// `row`, and that is kept beside them.
    @discardableResult
    func lightBegins(_ t: OrgThread, _ row: OrgLightCard.Row, in draft: String? = nil, anew: Bool = false) -> OrgLightWriting {
        let card = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id), draft = draft ?? OrgThreadFollowUpDraft.boxKey(card: card, box: row.box.key)
        if !anew, let was = OrgLightWriting.kept(draft) { return was }
        // Of words that stand there already only what they were begun for is known: they answer no other question.
        let question = OrgKeysBelow.decisionLock(row.decision?.question), lock = !anew && OrgLight.hasWords(draft) ? OrgThreadFollowUpDraft.lock(card: draft) : nil
        let answers = row.state == .decides && (lock == nil || lock == question)
        let w = OrgLightWriting(what: answers ? .answer : .reply, card: t.id, box: row.box.key, reply: OrgLightCard.drawn(row.box, t),
                                asked: answers ? row.decision?.question : nil, names: answers ? row.decision?.asked : nil, draftKey: draft)
        w.keep(answers ? question : row.box.key)
        return w
    }

    /// His words from a box of card `id`, to what he began them on (`OrgLightCard.takes`); nil: to the thread.
    private func lightSend(_ id: String, _ w: OrgLightWriting?, _ draft: String, _ text: String, _ images: [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome {
        let lock = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: id)
        // A choice he can still take back goes before what he says after it.
        if let t = lightThread(id) { await OrgDecisionAcks.shared.goFirst((lightPage.card(id)?.rows ?? []).compactMap { r in r.decision.map { OrgDecisionAck.key($0.asked, on: t) } }) }
        guard let t = lightThread(id), OrgThreadFollowUpSends.shared.begin(lock, from: draft) else { return .notSent(nil) }
        defer { OrgThreadFollowUpSends.shared.end(lock) }
        feed.stands(id)
        let thread = OrgThreadBoxes.Ref.wholeThread
        guard let w else { return await boxFollowUp(t, thread, draftKey: draft, text: text, images: images, stayed: false) }
        guard let row = lightPage.card(id)?.takes(w, on: t) else {
            // The question is on the card no more: his answer is its own still, by its id.
            if let asked = w.names, asked.id != nil || asked.to != nil { return await answers(t, text, images: images, asked: asked, draftKey: draft) }
            return await boxFollowUp(t, thread, draftKey: draft, text: text, images: images, stayed: false)
        }
        lightPage.pressed(OrgLight.id(id, row.box.key))
        let on = OrgLightCard.on(row.box, of: t, said: text.isEmpty ? "A picture" : ComposerRefs.inline(text).body, visit: lightPage.visit(id).id)
        /// `names`: what they read beside the press itself, from now on.
        func sends(_ names: Set<String>, _ go: (@escaping @MainActor (OrgThreadsStore.FollowUpOutcome) -> Void) async -> OrgThreadsStore.FollowUpOutcome) async -> OrgThreadsStore.FollowUpOutcome {
            let beside = lightPage.besides.press(t, names), page = lightPage
            let outcome = await go { page.besides.went(beside, on: id, $0) }
            page.besides.went(beside, on: id, outcome)
            return outcome
        }
        OrgHadOnScreen.shared.look(pressed: true)
        if w.what == .answer, row.state == .decides, let d = row.decision {
            let asked = w.names ?? d.asked, reach = OrgThreadItems.reach(text, pick: nil, on: t, drew: store.cardDrew(t, draft, picked: false, acts: [asked.id]))
            return await sends(OrgThreadItems.besides(asked.id, reach, on: t)) {
                await answers(t, text, images: images, asked: asked, word: d.cards ? OrgStatusWords.replied : nil, owed: true, draftKey: draft, on: on, later: $0)
            }
        }
        let ref = OrgHadOnScreen.shared.ref(row.box, on: id, waits: { if case .reads = row.state { true } else { false } }())
        return await sends(OrgLightBesides.names(ref, text, on: t, drew: store.cardDrew(t, draft, picked: false, acts: ref.names))) {
            await boxFollowUp(t, ref, draftKey: draft, text: text, images: images, stayed: false, on: ref.seen == nil ? nil : on, later: $0)
        }
    }
}
