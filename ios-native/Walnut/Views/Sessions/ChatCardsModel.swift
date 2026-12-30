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
    /// The record of each Acknowledge he pressed here, for its Undo, by `foldKey` (`OrgAckStay.filedPress`).
    private(set) var presses: [String: OrgThreadAckPress] = [:]
    /// What he chose here, by its thread: it stands on its card for the visit, or till it is known not to have gone.
    private(set) var picks: [String: Pick] = [:]
    struct Pick: Equatable {
        /// The words of the answer that asked: its card is known by them once the question is over.
        let words: String
        let choice: ChatCardFact.Choice
    }
    @ObservationIgnored private var undoing: Set<String> = []

    /// Why the last send from a card's box was refused, in the server's words, by its draft.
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
    /// What was handed out last: made again only from other facts or notes.
    @ObservationIgnored private var made: (cards: TimelineCards, picks: [String: Pick])?
    @ObservationIgnored private var names = ChatCardNames()

    /// The cards for the threads the page's replies name. Read in the page's body, so a thread that changes
    /// draws them again; worked out only when the names or the threads changed.
    func cards(messages: [ChatMessage], liveText: String) -> TimelineCards {
        var named = names.of(live: liveText)
        for m in messages { named.formUnion(names.of(m)) }
        let settings = ServerClientSettings.shared
        let list = threads.threads ?? [], switches = [settings.acksByReply, settings.listsNoWords, OrgKeysBelow.inForce(settings.isOn)]
        if facts == nil || facts?.named != named || facts?.of != list || facts?.switches != switches {
            made = nil
            facts = (named, list, switches, Self.facts(named, in: list, byReply: settings.acksByReply, now: AppClock.now()))
            for fact in Set(facts!.cards.values) where met.insert(fact.threadId).inserted {
                for a in fact.answers where a.acknowledged { folded.insert(TimelineCards.foldKey(fact.threadId, a.key)) }
            }
        }
        let undoable = Set(presses.keys)
        if let made, made.cards.notes == notes, made.cards.undoable == undoable, made.picks == picks { return made.cards }
        let drawn = picks.isEmpty ? facts!.cards : facts!.cards.mapValues { f in picks[f.threadId].map { Self.picked($0, on: f) } ?? f }
        let cards = TimelineCards(taskId: taskId, facts: drawn, folded: folded, notes: notes, undoable: undoable)
        made = (cards, picks)
        return cards
    }

    /// `fact` with his choice standing on the answer that asked it, also once the thread has moved on; never on
    /// another question it asks now. Pure.
    static func picked(_ pick: Pick, on fact: ChatCardFact) -> ChatCardFact {
        var fact = fact
        for i in fact.answers.indices where fact.answers[i].words == pick.words && (fact.answers[i].choice.map { $0.ask == pick.choice.ask } ?? true) {
            fact.answers[i].choice = pick.choice
        }
        return fact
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

    static func fact(_ held: OrgThread, shared: Set<String>, byReply: Bool, now: Date) -> ChatCardFact {
        // The one question the Threads page's card asks now: another that waits, while its own is put aside.
        let (t, asked) = OrgThreadItems.asking(held)
        let reads = OrgThreadReads(thread: t, shared: shared, now: now)
        let boxes = reads.boxes(byReply: byReply, sent: [])
        let below = OrgKeysBelow.inForce(ServerClientSettings.shared.isOn)
        let snoozed = t.snoozed.flatMap { WalnutTask.parseISO($0.until) }.map { $0 > now } ?? false
        let status = OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: boxes, closed: reads.closed, snoozed: snoozed, cardKey: false,
                                             whole: t.status5?.boxes != nil)
        func answer(_ b: OrgThreadBoxes.Box, earlier: Bool) -> ChatCardFact.Answer {
            let said = OrgKeysBelow.status(b, earlier: earlier, closed: reads.closed, served: t.status5?.boxes)
            let decides = b.kind == .decision && !reads.closed && !earlier
            let options = decides && reads.waitsOnHim ? reads.choices : []
            return ChatCardFact.Answer(
                key: b.key, words: OrgThreadEntries.flat(b.text ?? ""), at: ChatCardFact.milliseconds(b.answer?.at ?? b.at),
                answersHim: b.answer != nil, cut: b.cut, ackAt: decides || earlier ? nil : b.ack?.at,
                // An older update that newer words took the place of was not read for that.
                acknowledged: said == .acknowledged && !b.history && !decides,
                decides: decides, question: decides ? OrgThreadBoxes.ownQuestion(t.ask, title: t.title, words: b.text) : nil,
                choice: options.isEmpty ? nil : .init(ask: Self.askKey(asked, t), options: options))
        }
        return ChatCardFact(
            threadId: t.id, title: t.title,
            word: status?.word ?? OrgThreadTriage.tagLabel(t, inView: reads.inView, now: now, doneKinds: reads.doneKinds),
            answers: ([boxes?.decision].compactMap { $0 } + (boxes?.open ?? [])).map { answer($0, earlier: false) }
                + (boxes?.earlier ?? []).map { answer($0, earlier: true) },
            takesWords: below || !reads.waitsOnHim)
    }

    /// What tells one question of a thread from its next.
    private static func askKey(_ asked: OrgThreadAsked, _ t: OrgThread) -> String { asked.id ?? t.ask ?? "" }

    // MARK: - His presses

    func act(_ act: TimelineCardAct) {
        switch act {
        case .open(let threadId, let title):
            OrgNodeLink.shared.open(taskId: taskId, threadId: threadId, tab: .threads, title: title)
        case .acknowledge(let foot, let at): Task { await acknowledge(foot, at: at) }
        case .undo(let foot): Task { await undo(foot) }
        case .choose(let row, let option): choose(row, option)
        case .write: break // the timeline's own (`TimelineCardField`)
        }
    }

    /// The Acknowledge of the very answer the card draws: that box's own write, none when newer words took its place.
    func acknowledge(_ foot: TimelineCardFoot, at: String) async {
        guard let t = thread(foot.threadId), let answer = foot.answer, let box = Self.box(answer, on: t, in: threads.threads ?? []),
              box.ack?.at == at, let edit = OrgThreadBoxes.ackEdit(box) else { return }
        notes[foot.foldKey] = nil
        var wrote: OrgThreadWriteAnswer?
        guard await threads.edit(t.id, edit, tells: false, filed: { wrote = $0 }) else { return notes[foot.foldKey] = Self.ackRefused }
        // Only a server that records the press can take it back, and then it says so.
        presses[foot.foldKey] = wrote.flatMap { OrgAckStay.filedPress($0.ackUndo, boxes: OrgAckStay.ackIDs(edit)) }
    }

    /// His Undo of the Acknowledge he pressed on this card, as on the Threads page: the server puts it back.
    func undo(_ foot: TimelineCardFoot) async {
        guard let press = presses[foot.foldKey], let t = thread(foot.threadId), undoing.insert(foot.foldKey).inserted else { return }
        defer { undoing.remove(foot.foldKey) }
        notes[foot.foldKey] = nil
        let outcome = await threads.undo(t.id, at: press.at, boxes: press.boxes)
        if outcome != .failed { presses[foot.foldKey] = nil }
        guard outcome != .done else { return }
        let why = threads.refusedWhy ?? OrgThreadsStore.refusedWords
        notes[foot.foldKey] = why
        AccessibilityNotification.Announcement(why).post()
    }

    /// An option of the question his thread waits on, pressed on its card: the Threads page's own answer, with the
    /// words he typed for that very question. The card says it at once, and takes it back when it did not go.
    func choose(_ row: TimelineCardOptions, _ option: OrgThread.Option) {
        guard let held = thread(row.threadId), picks[row.threadId]?.choice.ask != row.choice.ask else { return }
        let (t, asked) = OrgThreadItems.asking(held), list = threads.threads ?? []
        let reads = OrgThreadReads(thread: t, shared: OrgThreadModel.sharedAnswers(list), now: AppClock.now())
        // Asked and answered elsewhere since: the card draws that next.
        guard reads.waitsOnHim, Self.askKey(asked, t) == row.choice.ask else { return }
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id), drafts = ComposerDrafts.shared
        let boxes = reads.boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [])
        let field = OrgKeysBelow.fieldTarget(boxes, open: reads.decisionLock, lock: OrgThreadFollowUpDraft.lock(card: card), greyed: [])
        let draft = OrgKeysBelow.decisionDrafts(card: card, field: field, decision: boxes?.decision, open: reads.decisionLock).first(where: drafts.holds)
        guard OrgThreadFollowUpSends.shared.begin(card, from: draft) else { return }
        var choice = row.choice
        choice.picked = option.id
        choice.word = OrgAckStay.choseWord(option.label)
        picks[row.threadId] = Pick(words: row.words, choice: choice)
        notes[row.foldKey] = nil
        let words = draft.map(drafts.draft) ?? "", pictures = draft.map(drafts.images) ?? []
        Task {
            defer { OrgThreadFollowUpSends.shared.end(card) }
            let typed = draft.map { key in
                let suggest = ComposerSuggestController()
                suggest.attach(draftKey: key)
                return suggest.outgoing(words)
            } ?? ""
            let outcome = await threads.answerFromCard(t, AnswerFields.optionWithWords(option.label, typed), images: pictures, asked: asked, pick: option.label,
                                                       sessionId: sessionId, draftKey: draft, staysInPlace: true, asMessage: false)
            switch outcome {
            case .notSent(let why):
                picks[row.threadId] = nil
                notes[row.foldKey] = why ?? Self.choiceRefused
            case .taken, .queued:
                if outcome == .queued { notes[row.foldKey] = Self.queued }
                guard let draft else { return }
                let after = ReplyBox.afterReceipt(sent: words, sentPictures: pictures.map(\.id), draft: drafts.draft(draft), draftPictures: drafts.images(draft).map(\.id))
                drafts.setImages(drafts.images(draft).filter { after.pictures.contains($0.id) }, key: draft)
                drafts.setDraft(after.words, key: draft)
            }
        }
    }
    static let choiceRefused = "Not sent. Try again."

    static let ackRefused = "Couldn\u{2019}t acknowledge. Try again."
    static let sent = "Sent"
    static let queued = "Goes when your Mac is back"

    /// What his words from one box name, fixed as he touched it (`TimelineCardAim`): the answer his card drew then.
    struct Aim {
        let foot: TimelineCardFoot
        let answer: String?
        /// Nil: his card drew words the thread holds as no answer.
        let ref: OrgThreadBoxes.Ref?
        /// How far his card goes: no words written after it.
        let cardAt: String?
    }

    func aim(_ foot: TimelineCardFoot, answer: String? = nil) -> Aim {
        let answer = foot.answer ?? answer
        guard let answer, let t = thread(foot.threadId), let box = Self.box(answer, on: t, in: threads.threads ?? []) else {
            return Aim(foot: foot, answer: answer, ref: nil, cardAt: foot.rowAt)
        }
        return Aim(foot: foot, answer: answer, ref: OrgKeysBelow.replyRef(box, reads: true),
                   cardAt: Self.cardAt(rowAt: foot.rowAt, answered: OrgThreadBoxes.wholeAt(box, on: t)))
    }

    /// How far a card of the chat goes: to when its reply was written, and to when the thread had all of the answer it
    /// is, which the server files a moment later. A row that is not saved yet has this phone's own time, which says
    /// nothing: its answer's alone. Pure.
    static func cardAt(rowAt: String?, answered: String?) -> String? {
        guard let rowAt, let answered else { return rowAt ?? answered }
        return OrgThreadsStore.earlier(rowAt, answered) == rowAt ? answered : rowAt
    }

    /// The thread as it is now: one that went into another answers there.
    private func thread(_ id: String) -> OrgThread? {
        let list = threads.threads ?? []
        return list.first { $0.closed == nil && $0.was?.contains(id) == true } ?? list.first { $0.id == id }
    }

    static func box(_ answer: String, on t: OrgThread, in list: [OrgThread]) -> OrgThreadBoxes.Box? {
        let boxes = OrgThreadReads(thread: OrgThreadItems.asking(t).0, shared: OrgThreadModel.sharedAnswers(list), now: AppClock.now())
            .boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [])
        return ((boxes?.open ?? []) + (boxes?.earlier ?? [])).first { $0.key == answer }
    }

    /// His words from a card's box, by the Threads page's own send. `drawn`: that card as it is now. True once they
    /// left the box.
    func send(_ aim: Aim, drawn: TimelineCardFoot, _ text: String, _ images: [SelectedImage]) async -> Bool {
        let answer = TimelineCardAim.answer(of: aim.foot, drawn: drawn)
        let aim = answer == aim.answer ? aim : self.aim(aim.foot, answer: answer), key = TimelineCards.foldKey(aim.foot.threadId, aim.answer)
        guard let t = thread(aim.foot.threadId), OrgThreadFollowUpSends.shared.begin(aim.foot.cardKey, from: aim.foot.draftKey) else { return false }
        defer { OrgThreadFollowUpSends.shared.end(aim.foot.cardKey) }
        refusals[aim.foot.draftKey] = nil
        let outcome = await threads.sendFromCard(t, to: Self.ref(t, aim, in: threads.threads ?? []), sessionId: sessionId, draftKey: aim.foot.draftKey,
                                                 text: text, images: images, cardAt: aim.cardAt, staysInPlace: true)
        switch outcome {
        case .notSent(let words): refusals[aim.foot.draftKey] = words
        case .taken: notes[key] = Self.sent
        case .queued: notes[key] = Self.queued
        }
        return outcome.went
    }

    /// What a send from the card names, the web's `replyTargetOf`: the answer he touched. With none, the thread's
    /// newest box and no reply of it, so nothing is read; on a thread that waits on his decision its summary, so
    /// the words are never taken for the decision's answer. Nil: a plain follow up on the thread.
    static func ref(_ t: OrgThread, _ aim: Aim, in list: [OrgThread]) -> OrgThreadBoxes.Ref? {
        guard t.closed == nil else { return nil }
        if let ref = aim.ref { return ref }
        guard OrgThreadBoxes.takesBoxInput(t) else { return .init(re: "description", at: nil) }
        let boxes = OrgThreadReads(thread: t, shared: OrgThreadModel.sharedAnswers(list), now: AppClock.now())
            .boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [])
        return boxes?.open.last { OrgThreadBoxes.ref($0) != nil }.flatMap(OrgThreadBoxes.ref).map { .unread($0.re, card: aim.cardAt) }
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

/// The real input box, over the foot of a card he touched: the Threads page's shape and its very field. All it
/// sends is for what he touched (`target`); its line and its key are its card's as it is `drawn` now.
struct ChatCardField: View {
    let model: ChatCardsModel
    let target: TimelineCardFoot
    let drawn: TimelineCardFoot
    let hooks: TimelineCardField.Hooks
    /// Kept from his touch, however often the card is drawn again.
    @State private var aim: ChatCardsModel.Aim
    @State private var focus = 0
    /// His words went: the box lets go of the keyboard.
    @State private var went = false

    init(model: ChatCardsModel, target: TimelineCardFoot, drawn: TimelineCardFoot, hooks: TimelineCardField.Hooks) {
        self.model = model
        self.target = target
        self.drawn = drawn
        self.hooks = hooks
        _aim = State(initialValue: model.aim(target))
    }

    var body: some View {
        OrgBoxFieldRow(writing: true) {
            TimelineCardFootWords(foot: drawn, writing: true)
        } stand: {
            EmptyView()
        } field: {
            ReplyBox(
                placeholder: "Reply\u{2026}", draftKey: target.draftKey, idPrefix: "chat.card.box.\(target.threadId)",
                scope: .init(selfTaskId: model.taskId, commands: true),
                fieldLabel: "Reply to \(target.title)", voiceBox: "thread-box-follow-up",
                draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                busy: OrgThreadFollowUpSends.shared.inFlight.contains(target.cardKey),
                failureNote: "Not sent. Your words and pictures are still here.",
                // The box is as big as its row: a list floating over it would take no touch there.
                requiresWords: false, listOpensBelow: true, letsGo: went, slim: true, failureWords: model.refusals[target.draftKey], focusRequest: focus,
                onEmpty: hooks.empty,
                drew: { model.threads.threads?.first { $0.id == target.threadId }?.drawn_to }
            ) { text, images in
                let sent = await model.send(aim, drawn: drawn, text, images)
                went = sent
                // What went has left the draft before the rest of it may move to another.
                if sent { ComposerDrafts.shared.taken(target.draftKey) }
                hooks.sent()
                return sent
            }
        } ack: {
            TimelineCardKey(foot: drawn, act: model.act)
        } smallAck: {
            TimelineCardKey(foot: drawn, small: true, act: model.act)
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
        // What his words were begun for, kept beside them as on the Threads page: a question that comes while he types is
        // not answered by them, here or there.
        .onChange(of: ComposerDrafts.shared.holds(target.draftKey), initial: true) { _, holds in
            let begun = OrgThreadFollowUpDraft.lock(card: target.draftKey) ?? target.answer ?? "card"
            OrgThreadFollowUpDraft.setLock(holds ? begun : nil, card: target.draftKey)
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
