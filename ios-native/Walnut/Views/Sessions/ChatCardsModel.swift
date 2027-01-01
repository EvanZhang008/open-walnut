import Combine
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
    var notes: [String: String] = [:]
    /// The record of each Acknowledge he pressed here, for its Undo, by `foldKey` (`OrgAckStay.filedPress`).
    private(set) var presses: [String: OrgThreadAckPress] = [:]
    /// What he answered here, by its thread: it stands on its card for the visit, or till it is known not to have gone.
    private(set) var picks: [String: ChatCardPick] = [:]
    /// What waits for his Mac, by its message id: its card says so till then.
    @ObservationIgnored private var held: [String: ChatCardHeld] = [:]
    @ObservationIgnored private var heldWatch: AnyCancellable?
    /// The way an answer is sent; a seam for the unit tests.
    @ObservationIgnored private let answering: (@MainActor (ChatCardAnswer) async -> OrgThreadsStore.FollowUpOutcome)?
    /// The box on screen, for an option pressed beside it (its words go along, `ReplyBox`'s own send).
    @ObservationIgnored let answerFields = AnswerFields()
    /// How often the words of a box went with an option, by its draft: it lets go then, as after its own Send.
    var went: [String: Int] = [:]
    @ObservationIgnored private var undoing: Set<String> = []

    /// Why the last send from a card's box was refused, in the server's words, by its draft.
    private(set) var refusals: [String: String] = [:]

    init(taskId: String, sessionId: String, threads: OrgThreadsStore? = nil,
         answering: (@MainActor (ChatCardAnswer) async -> OrgThreadsStore.FollowUpOutcome)? = nil) {
        self.taskId = taskId
        self.sessionId = sessionId
        self.threads = threads ?? .forNode(taskId)
        self.answering = answering
        heldWatch = HeldSessionSends.settled.sink { [weak self] one in MainActor.assumeIsolated { self?.heldSettled(one.messageId, delivered: one.delivered) } }
    }

    // MARK: - What the timeline draws

    @ObservationIgnored var folded: Set<String> = []
    @ObservationIgnored var met: Set<String> = []
    /// Of the new look (ChatCardLight.swift): since when he is through with each answer, and how often some were folded.
    @ObservationIgnored var since: [String: Date] = [:]
    var folds = 0
    /// Since when words of a reply come in, and the cards they were of (ChatCardHold.swift).
    @ObservationIgnored var wroteSince: Date?
    @ObservationIgnored var wrote: [String: Date] = [:]
    @ObservationIgnored private let opened = AppClock.now()
    @ObservationIgnored private var facts: (named: Set<String>, of: [OrgThread], switches: [Bool], sent: [String: [OrgThreadSent]], cards: [String: ChatCardFact])?
    /// What was handed out last: made again only from other facts or notes.
    @ObservationIgnored private var made: (cards: TimelineCards, presses: Set<String>, picks: [String: ChatCardPick], acks: [String: OrgDecisionAcks.Stage], folds: Int, held: [String: OrgDecisionAcks.Pick], writing: [String: Date])?
    @ObservationIgnored private var names = ChatCardNames()

    /// The cards for the threads the page's replies name. Read in the page's body, so a thread that changes
    /// draws them again; worked out only when the names or the threads changed.
    func cards(messages: [ChatMessage], liveText: String) -> TimelineCards {
        var named = names.of(live: liveText)
        for m in messages { named.formUnion(names.of(m)) }
        let settings = ServerClientSettings.shared
        let light = settings.isOn(TimelineCards.lightExperiment)
        let list = threads.threads ?? [], switches = [settings.acksByReply, settings.listsNoWords, OrgKeysBelow.inForce(settings.isOn), light]
        let sent = light ? sending(named, in: list) : [:]
        if facts == nil || facts?.named != named || facts?.of != list || facts?.switches != switches || facts?.sent != sent {
            made = nil
            facts = (named, list, switches, sent, Self.facts(named, in: list, byReply: settings.acksByReply, now: AppClock.now(), sent: light ? sent : nil))
            for fact in Set(facts!.cards.values) where !light && met.insert(fact.threadId).inserted {
                for a in fact.answers where (a.acknowledged || a.over != nil) && !a.wip { folded.insert(TimelineCards.foldKey(fact.threadId, a.key)) }
            }
        }
        let held = OrgDecisionAcks.shared.picks, writing = light ? writes(names.of(live: liveText).compactMap { facts!.cards[$0]?.threadId }, liveText) : [:]
        let acks = OrgDecisionAcks.shared.stages, waiting = OrgDecisionAcks.shared.waiting, takesAck = settings.takesDecisionAck
        var notes = notes
        // One that waits here says so, also one pressed on another page or before Walnut ended.
        if !waiting.isEmpty {
            for f in Set(facts!.cards.values) {
                guard let (key, ask) = ackKey(f.threadId), waiting[key] != nil, let a = f.answers.first(where: { $0.choice?.ask == ask }) else { continue }
                notes[TimelineCards.foldKey(f.threadId, a.key)] = KeptWrites.waitingWords
            }
        }
        if let made, made.cards.notes == notes, made.presses == Set(presses.keys), made.picks == picks, made.acks == acks, made.folds == folds, made.held == held, made.writing == writing, made.cards.acksDecisions == takesAck { return made.cards }
        var drawn = picks.isEmpty ? facts!.cards : facts!.cards.mapValues { f in picks[f.threadId].map { Self.picked($0.choice, on: f) } ?? f }
        var undoable = Set(presses.keys)
        // The question he acknowledged, here or on another page, reads so from his press on.
        if !acks.isEmpty {
            drawn = drawn.mapValues { f in
                guard let (key, ask) = ackKey(f.threadId), let stage = acks[key] else { return f }
                var f = f
                for i in f.answers.indices where f.answers[i].choice?.ask == ask {
                    f.answers[i].choice?.word = OrgStatusWords.acknowledged
                    if stage == .undoable { undoable.insert(TimelineCards.foldKey(f.threadId, f.answers[i].key)) }
                }
                return f
            }
        }
        // So does the one he chose on, till it went.
        if !held.isEmpty { drawn = drawn.mapValues { Self.held($0, ackKey($0.threadId), held, undoable: &undoable) } }
        let since = light ? through(Set(drawn.values), notes: notes) : [:]
        let cards = TimelineCards(taskId: taskId, facts: drawn, folded: folded, notes: notes, undoable: undoable, acksDecisions: takesAck,
                                  light: light, since: since, opened: opened, writing: writing)
        made = (cards, Set(presses.keys), picks, acks, folds, held, writing)
        return cards
    }

    /// `fact` with his choice standing on the answer that asked it, also once the thread has moved on; never on
    /// another question it asks now. Pure.
    static func picked(_ pick: ChatCardFact.Choice, on fact: ChatCardFact) -> ChatCardFact {
        var fact = fact
        for i in fact.answers.indices where fact.answers[i].words == pick.words && (fact.answers[i].choice.map { $0.ask == pick.ask } ?? true) {
            fact.answers[i].choice = pick
        }
        return fact
    }

    /// What the chat needs of each thread named, under every id it goes by.
    /// `sent`: his words on their way, by thread, for the new look; nil: the old one.
    static func facts(_ named: Set<String>, in list: [OrgThread], byReply: Bool, now: Date, sent: [String: [OrgThreadSent]]? = nil) -> [String: ChatCardFact] {
        guard !named.isEmpty else { return [:] }
        let shared = OrgThreadModel.sharedAnswers(list)
        var out: [String: ChatCardFact] = [:]
        for t in list {
            let ids = named.intersection([t.id] + (t.closed == nil ? t.was ?? [] : []))
            guard !ids.isEmpty else { continue }
            let fact = fact(t, shared: shared, byReply: byReply, now: now, sent: sent.map { $0[t.id] ?? [] })
            // A thread that went into another stays on the list as a closed record: the one it went into answers.
            for id in ids where id != t.id || out[id] == nil { out[id] = fact }
        }
        return out
    }

    static func fact(_ held: OrgThread, shared: Set<String>, byReply: Bool, now: Date, sent: [OrgThreadSent]? = nil) -> ChatCardFact {
        // The one question the Threads page's card asks now: another that waits, while its own is put aside.
        let (t, asked) = OrgThreadItems.asking(sent.map { OrgThreadSent.drawn(held, $0) } ?? held)
        let reads = OrgThreadReads(thread: t, shared: shared, now: now)
        let boxes = reads.boxes(byReply: byReply, sent: [])
        let below = OrgKeysBelow.inForce(ServerClientSettings.shared.isOn)
        let snoozed = t.snoozed.flatMap { WalnutTask.parseISO($0.until) }.map { $0 > now } ?? false
        let status = OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: boxes, closed: reads.closed, snoozed: snoozed, cardKey: false,
                                             whole: t.status5?.boxes != nil)
        let lighter = sent.map { ChatCardLighter(t, boxes: [boxes?.decision].compactMap { $0 } + (boxes?.open ?? []) + (boxes?.earlier ?? []), sent: $0) }
        func answer(_ b: OrgThreadBoxes.Box, earlier: Bool) -> ChatCardFact.Answer {
            let said = OrgKeysBelow.status(b, earlier: earlier, closed: reads.closed, served: t.status5?.boxes)
            let decides = b.kind == .decision && !reads.closed && !earlier
            let words = OrgThreadEntries.flat(b.text ?? ""), question = decides ? OrgThreadBoxes.ownQuestion(t.ask, title: t.title) : nil
            let plain = ChatCardFact.Answer(
                key: b.key, words: words, at: ChatCardFact.milliseconds(b.answer?.at ?? b.at),
                answersHim: b.answer != nil, cut: b.cut, ackAt: decides || earlier ? nil : b.ack?.at,
                // An older update that newer words took the place of was not read for that.
                acknowledged: said == .acknowledged && !b.history && !decides && b.asksNoMore == nil, wip: b.wip, over: b.asksNoMore,
                decides: decides, question: question,
                choice: decides && reads.waitsOnHim ? .init(ask: Self.askKey(asked, t), words: words, question: question, options: reads.choices) : nil)
            return lighter?.of(plain, b) ?? plain
        }
        return ChatCardFact(
            threadId: t.id, title: t.title,
            word: status?.word ?? OrgThreadTriage.tagLabel(t, inView: reads.inView, now: now, doneKinds: reads.doneKinds),
            answers: ([boxes?.decision].compactMap { $0 } + (boxes?.open ?? [])).map { answer($0, earlier: false) }
                + (boxes?.earlier ?? []).map { answer($0, earlier: true) },
            takesWords: below || !reads.waitsOnHim, writing: lighter?.writing)
    }

    /// What tells one question of a thread from its next: its id and its words, for one asked in other words under the
    /// same id is not the one he answered.
    static func askKey(_ asked: OrgThreadAsked, _ t: OrgThread) -> String { [asked.id, t.ask].compactMap { $0 }.joined(separator: "\n") }

    // MARK: - His presses

    func act(_ act: TimelineCardAct) {
        switch act {
        case .open(let threadId, let title):
            OrgNodeLink.shared.open(taskId: taskId, threadId: threadId, tab: .threads, title: title)
        case .acknowledge(let foot, let at): Task { await acknowledge(foot, at: at) }
        case .undo(let foot): Task { if foot.light?.snoozes != nil { await snooze(foot, until: nil) } else { await undo(foot) } }
        case .snooze(let foot, let until): Task { await snooze(foot, until: until) }
        case .fold(let keys): fold(keys)
        case .choose(let row, let option): choose(row, option)
        case .ackDecision(let foot): ackDecision(foot)
        case .saw(let foot):
            if let answer = foot.answer, let t = thread(foot.threadId), let box = Self.box(answer, on: t, in: threads.threads ?? []), let r = OrgHadOnScreen.Reply(box, on: t.id) { OrgHadOnScreen.shared.saw(r) }
        case .write: break // the timeline's own (`TimelineCardField`)
        }
    }

    /// The Acknowledge of the very answer the card draws: that box's own write, none when newer words took its place.
    func acknowledge(_ foot: TimelineCardFoot, at: String) async {
        guard let t = thread(foot.threadId), let answer = foot.answer, let box = Self.box(answer, on: t, in: threads.threads ?? []),
              box.ack?.at == at, let edit = OrgThreadBoxes.ackEdit(box) else { return }
        notes[foot.foldKey] = nil
        var wrote: OrgThreadWriteAnswer?
        guard await threads.edit(t.id, edit, tells: false, waits: keptHere(foot.foldKey), filed: { wrote = $0 }) else { return notes[foot.foldKey] = Self.ackRefused }
        notes[foot.foldKey] = nil
        // Only a server that records the press can take it back, and then it says so.
        presses[foot.foldKey] = wrote.flatMap { OrgAckStay.filedPress($0.ackUndo, boxes: OrgAckStay.ackIDs(edit)) }
    }

    /// The card says that his press on it is not saved yet, till it is (`KeptWrites`).
    func keptHere(_ card: String) -> () -> Void { { [weak self] in self?.notes[card] = KeptWrites.waitingWords } }

    /// What a press on the question thread `threadId` asks now waits under (`OrgDecisionAcks`), and that question.
    func ackKey(_ threadId: String) -> (key: String, ask: String)? {
        guard let held = thread(threadId) else { return nil }
        let (t, asked) = OrgThreadItems.asking(held)
        return (OrgDecisionAck.key(asked, on: t), Self.askKey(asked, t))
    }

    /// Acknowledge on the question `foot` asks: it goes as his words for it go, with nothing he typed there.
    private func ackDecision(_ foot: TimelineCardFoot) {
        guard let choice = foot.asks, let (t, asked, _) = asking(foot.threadId, choice.ask), let key = ackKey(foot.threadId)?.key else { return }
        notes[foot.foldKey] = nil
        var said = choice
        said.word = OrgStatusWords.acknowledged
        let at = aim(foot).cardAt
        OrgDecisionAckKeys.of(key, on: OrgDecisionAck.question(asked, on: t)) { [self] in threads.ackPress(t, asked, on: $0, key: key, sessionId: sessionId, cardAt: at) { [self] _ in
            let outcome = await answers(t, foot.threadId, card: foot.foldKey, said, OrgDecisionAck.text, [], asked: asked, pick: nil,
                                        draftKey: key, cardAt: at)
            switch outcome {
            case .notSent(let why):
                notes[foot.foldKey] = why ?? OrgDecisionAck.notSent
                AccessibilityNotification.Announcement(why ?? OrgDecisionAck.notSent).post()
            case .queued: notes[foot.foldKey] = Self.queued
            case .taken, .elsewhere: break
            }
        } }?.press()
    }

    /// His Undo of the Acknowledge he pressed on this card, as on the Threads page: the server puts it back. One of a
    /// question has not left the phone yet.
    func undo(_ foot: TimelineCardFoot) async {
        if presses[foot.foldKey] == nil, let key = ackKey(foot.threadId)?.key {
            return OrgDecisionAcks.shared.takesBack(key)
        }
        guard let press = presses[foot.foldKey], let t = thread(foot.threadId), undoing.insert(foot.foldKey).inserted else { return }
        defer { undoing.remove(foot.foldKey) }
        notes[foot.foldKey] = nil
        let outcome = await threads.undo(t.id, at: press.at, boxes: press.boxes, waits: keptHere(foot.foldKey))
        notes[foot.foldKey] = nil
        if outcome != .failed { presses[foot.foldKey] = nil }
        guard outcome != .done else { return }
        let why = threads.refusedWhy ?? OrgThreadsStore.refusedWords
        notes[foot.foldKey] = why
        AccessibilityNotification.Announcement(why).post()
    }

    /// The thread as its card asks him now, while question `ask` still waits there and he has not answered it here.
    func asking(_ threadId: String, _ ask: String) -> (t: OrgThread, asked: OrgThreadAsked, reads: OrgThreadReads)? {
        guard let held = thread(threadId), picks[threadId]?.choice.ask != ask else { return nil }
        let (t, asked) = OrgThreadItems.asking(held)
        let reads = OrgThreadReads(thread: t, shared: OrgThreadModel.sharedAnswers(threads.threads ?? []), now: AppClock.now())
        return reads.waitsOnHim && Self.askKey(asked, t) == ask ? (t, asked, reads) : nil
    }

    /// An option of the question his thread waits on, pressed on its card: the Threads page's own answer, with the
    /// words he typed for that very question.
    func choose(_ row: TimelineCardOptions, _ option: OrgThread.Option) {
        // Asked and answered elsewhere since: the card draws that next.
        guard let (t, asked, reads) = asking(row.threadId, row.choice.ask) else { return }
        let card = OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id), drafts = ComposerDrafts.shared
        let boxes = reads.boxes(byReply: ServerClientSettings.shared.acksByReply, sent: [])
        // The words of the decision's own box, which his card shows him. What he left in the thread's field on the Threads
        // page is not on it, so it stays there: an option sends nothing he does not see.
        let keys = OrgKeysBelow.decisionDrafts(card: card, field: .card, decision: boxes?.decision, open: reads.decisionLock)
        let at = Self.cardAt(rowAt: row.rowAt, answered: boxes?.decision.map { OrgThreadBoxes.wholeAt($0, on: t) })
        var choice = row.choice
        choice.picked = option.id
        choice.word = OrgAckStay.choseWord(option.label)
        let goes: @MainActor (String, [SelectedImage], String?) async -> Bool = { [self] words, images, draft in
            if ServerClientSettings.shared.isOn(TimelineCards.lightExperiment) {
                return await holds(row, choice, option, t, asked, box: boxes?.decision, cardAt: at, words, images, draft)
            }
            guard OrgThreadFollowUpSends.shared.begin(card, from: draft) else { return false }
            defer { OrgThreadFollowUpSends.shared.end(card) }
            notes[row.foldKey] = nil
            let outcome = await answers(t, row.threadId, card: row.foldKey, choice, AnswerFields.optionWithWords(option.label, words), images, asked: asked,
                                        pick: option.label, draftKey: draft, cardAt: at)
            chose(outcome, row.foldKey)
            if outcome.went, let draft { went[draft, default: 0] += 1 }
            return outcome.went
        }
        // The box he types in sends its own words, a dictation still coming in with them.
        if answerFields.holds(keys) { return answerFields.press(keys, send: goes) }
        guard let draft = keys.first(where: drafts.holds) else { Task { _ = await goes("", [], nil) }; return }
        let words = drafts.draft(draft), pictures = drafts.images(draft), suggest = ComposerSuggestController()
        suggest.attach(draftKey: draft)
        Task {
            guard await goes(suggest.outgoing(words), pictures, draft) else { return }
            let after = ReplyBox.afterReceipt(sent: words, sentPictures: pictures.map(\.id), draft: drafts.draft(draft), draftPictures: drafts.images(draft).map(\.id))
            drafts.setImages(drafts.images(draft).filter { after.pictures.contains($0.id) }, key: draft)
            drafts.setDraft(after.words, key: draft)
        }
    }

    /// His answer to a question of thread `threadId`, by an option or in words, the way the Threads page sends one. The
    /// `card` says it from the press on (`said`), and takes it back when it did not go.
    func answers(_ t: OrgThread, _ threadId: String, card: String, _ said: ChatCardFact.Choice, _ text: String, _ images: [SelectedImage],
                 asked: OrgThreadAsked, pick: String?, draftKey: String?, cardAt: String?, drew: String? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        let was = picks[threadId]
        picks[threadId] = ChatCardPick(said, card: card, since: t.updatedAt)
        let one = ChatCardAnswer(thread: t, text: text, images: images, asked: asked, pick: pick, draftKey: draftKey, cardAt: cardAt)
        let draft = draftKey ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id), here = ChatCardHeld(card: card, threadId: threadId, choice: said)
        let outcome: OrgThreadsStore.FollowUpOutcome
        if let answering { outcome = await answering(one) } else {
            outcome = await threads.answerFromCard(t, text, images: images, asked: asked, pick: pick, sessionId: sessionId, draftKey: draftKey,
                                                   cardAt: cardAt, staysInPlace: true, asMessage: pick == nil && !OrgDecisionAck.reads(text), drew: drew,
                                                   later: { [weak self] in self?.keptSettled($0, text, from: draft, here) })
        }
        // An Acknowledge kept for his Mac closes nothing yet: the question waits, and its card says that it goes later.
        if !outcome.went || (outcome == .queued && OrgDecisionAck.reads(text)), picks[threadId]?.choice == said { picks[threadId] = was }
        if outcome == .queued { waits(text, from: draft, here) }
        followPicks()
        return outcome
    }

    // MARK: - What became of them

    /// The server holds a send of his for his Mac: remembered till it says what became of it.
    private func waits(_ text: String, from draft: String, _ one: ChatCardHeld) {
        guard let id = ChatCardHeld.id(of: text, from: draft, in: HeldSessionSends.all()) else { return }
        held[id] = one
    }

    /// It went, or came back: its card no longer says that it waits. An answer that never left asks him again; the words
    /// of a reply are in their box again, and its card says so.
    func heldSettled(_ messageId: String, delivered: Bool) {
        if let one = held.removeValue(forKey: messageId) { settled(one, delivered: delivered) }
    }
    /// What Walnut, back, said of a send this phone had kept (`KeptWrites`): the companion may hold it on from here.
    private func keptSettled(_ outcome: OrgThreadsStore.FollowUpOutcome, _ text: String, from draft: String, _ one: ChatCardHeld) {
        switch outcome {
        case .queued: waits(text, from: draft, one)
        // Its question was answered or changed meanwhile: the thread says what became of it, never his choice.
        case .elsewhere:
            waitsNoMore(one.card)
            if let choice = one.choice, picks[one.threadId]?.choice == choice { picks[one.threadId] = nil }
        case .notSent(let why) where OrgDecisionAck.reads(text): notes[one.card] = why ?? OrgDecisionAck.notSent
        case .taken, .notSent: settled(one, delivered: outcome.went)
        }
    }
    private func settled(_ one: ChatCardHeld, delivered: Bool) {
        if !held.values.contains(where: { $0.card == one.card }) { waitsNoMore(one.card) }
        guard !delivered, let choice = one.choice, picks[one.threadId]?.choice == choice else { return }
        picks[one.threadId] = nil
        notes[one.card] = Self.choiceRefused
    }
    private func waitsNoMore(_ card: String) { if notes[card] == Self.queued { notes[card] = nil } }

    @ObservationIgnored private var following = false
    /// Reads the threads again for his answers here whenever they change, while there are any.
    private func followPicks() {
        readPicks()
        guard !following, !picks.isEmpty else { return }
        following = true
        withObservationTracking { _ = threads.threads } onChange: { [weak self] in
            Task { @MainActor in
                self?.following = false
                self?.followPicks()
            }
        }
    }

    /// An answer whose thread went on and asks the same again stands no more (`ChatCardPick.stands`). A thread with a
    /// change of his on its way reads as he left it, not as the server has it: it says nothing yet.
    func readPicks() {
        for (id, pick) in picks {
            guard let held = thread(id), !threads.writing.contains(held.id) else { continue }
            let (t, asked) = OrgThreadItems.asking(held), waits = OrgThreadReads(thread: t, shared: [], now: AppClock.now()).waitsOnHim
            var now = pick
            let stands = now.stands(ask: waits ? Self.askKey(asked, t) : nil, at: t.updatedAt)
            if !stands { picks[id] = nil } else if now != pick { picks[id] = now }
            // An answer the server never tells the end of (`ChatCardHeld.id`): the thread that went on says it.
            if now.moved, !self.held.values.contains(where: { $0.card == pick.card }) { waitsNoMore(pick.card) }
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
        /// The question it asked him then, which his words in its box answer.
        var asks: Asks? = nil
        struct Asks {
            let choice: ChatCardFact.Choice
            let asked: OrgThreadAsked
            /// What words begun for it are kept with (`OrgThreadFollowUpDraft.lock`).
            let lock: String
        }
        /// What words he begins in its box are for.
        var begins: String { asks?.lock ?? answer ?? "card" }
    }

    /// He opened the box of `foot`: words left there for a question that is over are none for this one.
    func opened(_ foot: TimelineCardFoot) {
        guard let ask = foot.asks?.ask, let open = asking(foot.threadId, ask)?.reads.decisionLock else { return }
        OrgThreadFollowUpDraft.rehomeAnswer(card: foot.cardKey, open: open)
    }

    func aim(_ foot: TimelineCardFoot, answer: String? = nil) -> Aim {
        let answer = foot.answer ?? answer
        guard let answer, let t = thread(foot.threadId), let box = Self.box(answer, on: t, in: threads.threads ?? []) else {
            return Aim(foot: foot, answer: answer, ref: nil, cardAt: foot.rowAt)
        }
        let asks: Aim.Asks? = foot.asks.flatMap { choice in
            guard let (_, asked, reads) = asking(foot.threadId, choice.ask), let lock = reads.decisionLock else { return nil }
            return .init(choice: choice, asked: asked, lock: lock)
        }
        // Words under a decision that are no answer to it read nothing of it, as on the Threads page.
        return Aim(foot: foot, answer: answer, ref: OrgKeysBelow.replyRef(box, reads: box.kind != .decision),
                   cardAt: Self.cardAt(rowAt: foot.rowAt, answered: OrgThreadBoxes.wholeAt(box, on: t)), asks: asks)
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
        return ([boxes?.decision].compactMap { $0 } + (boxes?.open ?? []) + (boxes?.earlier ?? [])).first { $0.key == answer }
    }

    /// His words from a card's box, by the Threads page's own send. `drawn`: that card as it is now. True once they
    /// left the box.
    func send(_ aim: Aim, drawn: TimelineCardFoot, _ text: String, _ images: [SelectedImage]) async -> Bool {
        let answer = TimelineCardAim.answer(of: aim.foot, drawn: drawn)
        let aim = answer == aim.answer ? aim : self.aim(aim.foot, answer: answer), key = TimelineCards.foldKey(aim.foot.threadId, aim.answer)
        if let key = ackKey(aim.foot.threadId)?.key { await OrgDecisionAcks.shared.goFirst([key]) }
        guard let t = thread(aim.foot.threadId), OrgThreadFollowUpSends.shared.begin(aim.foot.cardKey, from: aim.foot.draftKey) else { return false }
        defer { OrgThreadFollowUpSends.shared.end(aim.foot.cardKey) }
        refusals[aim.foot.draftKey] = nil
        if let asks = aim.asks, answersIt(asks, aim) {
            var said = asks.choice
            said.word = OrgStatusWords.replied
            let outcome = await answers(OrgThreadItems.asking(t).0, aim.foot.threadId, card: key, said, text, images, asked: asks.asked, pick: nil,
                                        draftKey: aim.foot.draftKey, cardAt: aim.cardAt)
            return settles(outcome, aim, key)
        }
        let here = ChatCardHeld(card: key, threadId: aim.foot.threadId, choice: nil)
        let outcome = await threads.sendFromCard(t, to: Self.ref(t, aim, in: threads.threads ?? []), sessionId: sessionId, draftKey: aim.foot.draftKey,
                                                 text: text, images: images, cardAt: aim.cardAt, staysInPlace: true,
                                                 later: { [weak self] in self?.keptSettled($0, text, from: aim.foot.draftKey, here) })
        if outcome == .queued { waits(text, from: aim.foot.draftKey, here) }
        return settles(outcome, aim, key)
    }

    /// His words from the box of a decision answer it: begun for it, not answered here since (they are a reply then),
    /// and the question still there, or one the server knows by its id: that one is credited, whatever stands in its place.
    private func answersIt(_ asks: Aim.Asks, _ aim: Aim) -> Bool {
        guard OrgKeysBelow.answersDecision(open: asks.lock, lock: OrgThreadFollowUpDraft.lock(card: aim.foot.draftKey)),
              picks[aim.foot.threadId]?.choice.ask != asks.choice.ask else { return false }
        return asks.asked.id != nil || asks.asked.to != nil || asking(aim.foot.threadId, asks.choice.ask) != nil
    }

    private func settles(_ outcome: OrgThreadsStore.FollowUpOutcome, _ aim: Aim, _ key: String) -> Bool {
        switch outcome {
        case .notSent(let words): refusals[aim.foot.draftKey] = words
        // In the new look his words stand on the card.
        case .taken: notes[key] = aim.foot.light == nil ? Self.sent : nil
        case .queued: notes[key] = Self.queued
        case .elsewhere: break
        }
        return outcome.went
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
