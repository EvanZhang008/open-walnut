import SwiftUI

/// One chat page's thread cards ("On, as cards"), for as long as it is open: what its timeline draws
/// (`TimelineCards`, read off the task's threads), his presses, and what stood acknowledged as he came. It
/// writes nothing of its own: every press goes through the task's `OrgThreadsStore`, as on the Threads page.
@Observable
@MainActor
final class ChatCardsModel {
    let taskId: String
    let sessionId: String
    @ObservationIgnored let threads: OrgThreadsStore
    /// How his last press on a card went, by `TimelineCards.foldKey`: a line of its foot.
    private(set) var notes: [String: String] = [:]
    /// Why the last send from a card's box was refused, in the server's words.
    private(set) var refusals: [String: String] = [:]

    init(taskId: String, sessionId: String, threads: OrgThreadsStore? = nil) {
        self.taskId = taskId
        self.sessionId = sessionId
        self.threads = threads ?? .forNode(taskId)
    }

    // MARK: - What the timeline draws

    @ObservationIgnored private var folded: Set<String> = []
    @ObservationIgnored private var met: Set<String> = []
    @ObservationIgnored private var facts: (named: Set<String>, of: [OrgThread], switches: [Bool], cards: [String: ChatCardFact])?

    /// The cards for the threads the page's replies name. Read in the page's body, so a thread that changes
    /// draws them again; worked out only when the names or the threads changed.
    func cards(messages: [ChatMessage], liveText: String) -> TimelineCards {
        var named = ChatCardPieces.threads(in: liveText)
        for m in messages where ChatCardPieces.mayHold(m) {
            named.formUnion(m.cards?.map(\.thread) ?? Array(ChatCardPieces.threads(in: m.text)))
        }
        let settings = ServerClientSettings.shared
        let list = threads.threads ?? [], switches = [settings.acksByReply, settings.listsNoWords, OrgKeysBelow.inForce(settings.isOn)]
        if facts == nil || facts?.named != named || facts?.of != list || facts?.switches != switches {
            facts = (named, list, switches, Self.facts(named, in: list, byReply: settings.acksByReply, now: AppClock.now()))
            for fact in Set(facts!.cards.values) where met.insert(fact.threadId).inserted {
                for a in fact.answers where a.acknowledged { folded.insert(TimelineCards.foldKey(fact.threadId, a.key)) }
            }
        }
        return TimelineCards(taskId: taskId, facts: facts!.cards, folded: folded, notes: notes)
    }

    /// What the chat needs of each thread named, under every id it goes by.
    static func facts(_ named: Set<String>, in list: [OrgThread], byReply: Bool, now: Date) -> [String: ChatCardFact] {
        guard !named.isEmpty else { return [:] }
        let shared = OrgThreadModel.sharedAnswers(list)
        var out: [String: ChatCardFact] = [:]
        for t in list {
            let ids = named.intersection([t.id] + (t.closed == nil ? t.was ?? [] : []))
            guard !ids.isEmpty else { continue }
            let fact = fact(t, shared: shared, byReply: byReply, now: now)
            // A thread that went into another stays on the list as a closed record: the one it went into answers.
            for id in ids where id != t.id || out[id] == nil { out[id] = fact }
        }
        return out
    }

    static func fact(_ t: OrgThread, shared: Set<String>, byReply: Bool, now: Date) -> ChatCardFact {
        let reads = OrgThreadReads(thread: t, shared: shared, now: now)
        let boxes = reads.boxes(byReply: byReply, sent: [])
        let below = OrgKeysBelow.inForce(ServerClientSettings.shared.isOn)
        let snoozed = t.snoozed.flatMap { WalnutTask.parseISO($0.until) }.map { $0 > now } ?? false
        let status = OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: boxes, closed: reads.closed, snoozed: snoozed, cardKey: false,
                                             whole: t.status5?.boxes != nil)
        func answer(_ b: OrgThreadBoxes.Box, earlier: Bool) -> ChatCardFact.Answer {
            let said = OrgKeysBelow.status(b, earlier: earlier, closed: reads.closed, served: t.status5?.boxes)
            let decides = b.kind == .decision && !reads.closed && !earlier
            return ChatCardFact.Answer(
                key: b.key, words: OrgThreadEntries.flat(b.text ?? ""), at: ChatCardFact.milliseconds(b.answer?.at ?? b.at),
                answersHim: b.answer != nil, cut: b.cut, ackAt: decides || earlier ? nil : b.ack?.at,
                // An older update that newer words took the place of was not read for that.
                acknowledged: said == .acknowledged && !b.history && !decides,
                decides: decides, question: decides ? OrgThreadBoxes.ownQuestion(t.ask, title: t.title, words: b.text) : nil)
        }
        return ChatCardFact(
            threadId: t.id, title: t.title,
            word: status?.word ?? OrgThreadTriage.tagLabel(t, inView: reads.inView, now: now, doneKinds: reads.doneKinds),
            answers: ([boxes?.decision].compactMap { $0 } + (boxes?.open ?? [])).map { answer($0, earlier: false) }
                + (boxes?.earlier ?? []).map { answer($0, earlier: true) },
            takesWords: below || !reads.waitsOnHim)
    }

    // MARK: - His presses

    func act(_ act: TimelineCardAct) {
        switch act {
        case .open(let threadId, let title):
            OrgNodeLink.shared.open(taskId: taskId, threadId: threadId, tab: .threads, title: title)
        case .acknowledge(let foot, let at): Task { await acknowledge(foot, at: at) }
        case .write: break // the timeline's own (`TimelineCardField`)
        }
    }

    private func box(_ foot: TimelineCardFoot) -> (thread: OrgThread, box: OrgThreadBoxes.Box?)? {
        guard let t = threads.threads?.first(where: { $0.id == foot.threadId }) else { return nil }
        let reads = OrgThreadReads(thread: t, shared: OrgThreadModel.sharedAnswers(threads.threads ?? []), now: AppClock.now())
        let boxes = reads.boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [])
        return (t, ((boxes?.open ?? []) + (boxes?.earlier ?? [])).first { $0.key == foot.answer })
    }

    /// The Acknowledge of the very answer the card draws: that box's own write, none when newer words took its place.
    func acknowledge(_ foot: TimelineCardFoot, at: String) async {
        guard let box = box(foot)?.box, box.ack?.at == at, let edit = OrgThreadBoxes.ackEdit(box) else { return }
        notes[foot.foldKey] = nil
        if await !threads.edit(foot.threadId, edit, tells: false) { notes[foot.foldKey] = Self.ackRefused }
    }

    static let ackRefused = "Couldn\u{2019}t acknowledge. Try again."
    static let sent = "Sent"
    static let queued = "Goes when your Mac is back"

    /// His words from a card's box: to the answer it draws, by the Threads page's own send. True once they left the box.
    func send(_ foot: TimelineCardFoot, _ text: String, _ images: [SelectedImage]) async -> Bool {
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: foot.threadId)
        guard let (t, box) = box(foot), OrgThreadFollowUpSends.shared.begin(card, from: foot.draftKey) else { return false }
        defer { OrgThreadFollowUpSends.shared.end(card) }
        refusals[foot.foldKey] = nil
        let drew = ComposerDrafts.shared.begun(foot.draftKey) ?? t.drawn_to
        let reach = OrgThreadItems.reach(text, pick: nil, on: t, drew: drew)
        let outcome: OrgThreadsStore.FollowUpOutcome
        if let ref = Self.ref(t, box, below: OrgKeysBelow.inForce(ServerClientSettings.shared.isOn)) {
            outcome = await threads.followUpBox(t.id, sessionId: sessionId, box: ref, draftKey: foot.draftKey, text: text, images: images,
                                                staysInPlace: true, reach: reach, drew: drew)
        } else {
            outcome = await threads.followUp(t.id, sessionId: sessionId, text: text, images: images, staysInPlace: true,
                                             draftKey: foot.draftKey, reach: reach, drew: drew)
        }
        switch outcome {
        case .notSent(let words): refusals[foot.foldKey] = words
        case .taken: notes[foot.foldKey] = Self.sent
        case .queued: notes[foot.foldKey] = Self.queued
        }
        return outcome.went
    }

    /// What a send from the card names, as the Threads page names it: the answer it draws. With none, on a thread
    /// that waits on his decision, its summary, reading nothing, so the words are never taken for the decision's
    /// answer. Nil: a plain follow up on the thread.
    static func ref(_ t: OrgThread, _ box: OrgThreadBoxes.Box?, below: Bool) -> OrgThreadBoxes.Ref? {
        guard t.closed == nil else { return nil }
        if below {
            if let box { return OrgKeysBelow.replyRef(box, reads: true) }
            return t.state == "needs" ? .init(re: "description", at: nil) : nil
        }
        return OrgThreadBoxes.takesBoxInput(t) ? box.flatMap(OrgThreadBoxes.ref) : nil
    }

    // MARK: - While the page is open

    func appeared() {
        threads.viewerAppeared()
        Task {
            await threads.hydrate()
            await threads.load()
        }
    }

    func left() { threads.viewerLeft() }
}

/// The page's model, made with its first frame: the cards stand in the first rows it lays out.
@MainActor
final class ChatCardsHolder {
    private var model: ChatCardsModel?

    /// Nil with the choice off. Picked again, it is a new visit.
    func model(taskId: String?, sessionId: String?) -> ChatCardsModel? {
        guard let taskId, let sessionId else { model = nil; return nil }
        if let model, model.taskId == taskId, model.sessionId == sessionId { return model }
        let made = ChatCardsModel(taskId: taskId, sessionId: sessionId)
        model = made
        return made
    }
}

/// The real input box, over the foot of a card he touched: the Threads page's shape and its very field.
struct ChatCardField: View {
    let model: ChatCardsModel
    let foot: TimelineCardFoot
    let hooks: TimelineCardField.Hooks
    @State private var focus = 0
    /// His words went: the box lets go of the keyboard.
    @State private var went = false

    var body: some View {
        OrgBoxFieldRow(writing: true) {
            TimelineCardFootLine(foot: foot, writing: true)
        } stand: {
            EmptyView()
        } field: {
            ReplyBox(
                placeholder: "Reply\u{2026}", draftKey: foot.draftKey, idPrefix: "chat.card.box.\(foot.threadId)",
                scope: .init(selfTaskId: model.taskId, commands: true),
                fieldLabel: "Reply to \(foot.title)", voiceBox: "thread-box-follow-up",
                draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                busy: OrgThreadFollowUpSends.shared.inFlight.contains(OrgThreadFollowUpDraft.key(nodeId: model.taskId, threadId: foot.threadId)),
                failureNote: "Not sent. Your words and pictures are still here.",
                // The box is as big as its row: a list floating over it would take no touch there.
                requiresWords: false, listOpensBelow: true, letsGo: went, slim: true, failureWords: model.refusals[foot.foldKey], focusRequest: focus,
                onEmpty: hooks.empty,
                drew: { model.threads.threads?.first { $0.id == foot.threadId }?.drawn_to }
            ) { text, images in
                let sent = await model.send(foot, text, images)
                went = sent
                return sent
            }
        } ack: {
            TimelineCardKey(foot: foot, act: model.act)
        } smallAck: {
            TimelineCardKey(foot: foot, small: true, act: model.act)
        }
        .padding(.horizontal, TimelineMetrics.hMargin)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { hooks.height($0) }
        .frame(maxHeight: .infinity, alignment: .top)
        .walnutPalette(.chat)
        .task {
            // A moment later: the tap that opened it also puts any keyboard away.
            try? await Task.sleep(for: .milliseconds(60))
            focus += 1
        }
        .onChange(of: went) { _, gone in
            guard gone else { return }
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(600))
                went = false
            }
        }
    }
}
