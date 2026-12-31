import Combine
import SwiftUI

/// Where he is in the Card view of one node's threads (`OrgCardFlow` holds the rules), for as long as Walnut runs: what has not gone
/// yet can be taken back also after he left the page. The one he is on is kept on the phone, so the app opened again has it too.
@Observable
@MainActor
final class OrgCardPage {
    private(set) var flow: OrgCardFlow
    @ObservationIgnored private let node: String?
    init(_ node: String? = nil) {
        self.node = node
        flow = OrgCardFlow(ViewMemory.read("org", "threads.card.unit", initial: .request), at: node.flatMap { ViewMemory.readId("org", "threads.card.place", id: $0) })
    }
    @ObservationIgnored private static var pages: [String: OrgCardPage] = [:]
    static func of(_ node: String) -> OrgCardPage {
        if let page = pages[node] { return page }
        let page = OrgCardPage(node)
        pages[node] = page
        return page
    }
    /// This phone was unpaired.
    static func eraseAll() { pages = [:] }
    /// The next one comes from the right; he went back, or took one back: from the left.
    private(set) var forward = true
    /// His words are still being made as he presses: what gives them, for the send that press makes (`ReplyBox.handsOver`).
    @ObservationIgnored var speech: ReplyBox.Spoken?
    /// The mic is on, on the one he is at. Off once he turned it off with nothing said, went on without an answer, or left.
    @ObservationIgnored var speaks = false
    /// The one that comes with its mic on: he answered the one before with his on. Once (`listens(_:)`).
    private(set) var listens: String?
    func listens(_ id: String) -> Bool {
        guard listens == id else { return false }
        listens = nil
        return true
    }
    /// The fields on the screen: what stands in one goes with his press, and keeps its thing in front.
    @ObservationIgnored let fields = AnswerFields()
    /// His press on what stands in front that is still being done, and the one that brought the next one there; none once he steps himself.
    @ObservationIgnored private var pressedAt: Date?
    @ObservationIgnored private var dealtAt = Date.distantPast
    @ObservationIgnored private var dragged = Date.distantPast
    /// A table or a code block is moved sideways under his finger, or was till then.
    @ObservationIgnored private var inner: (on: Bool, till: Date) = (false, .distantPast)
    /// Its sends that wait, by their id: what each was for, and where the words of one the server held come back to.
    @ObservationIgnored private var held: [String: (part: OrgCardFlow.Part, draft: String)] = [:]
    @ObservationIgnored private var settles: AnyCancellable?

    /// A press of his. False: a second tap meant for the one before (`OrgCardFlow.early`), or the end of a swipe over a key, is none.
    func presses(at now: Date = Date()) -> Bool {
        guard !OrgCardFlow.early(now, dealtAt: dealtAt), now.timeIntervalSince(dragged) > 0.2 else { return false }
        pressedAt = now
        return true
    }
    func drags() { dragged = Date() }
    /// His swipe is Skip or back, and not the end of moving what stands in the card.
    var takesSwipe: Bool { !inner.on && Date().timeIntervalSince(inner.till) > 0.3 }
    func movesInner(_ on: Bool) { inner = (on, inner.on && !on ? Date() : inner.till) }

    /// `pressed`: he is through with the one in front by a press of his on it.
    func moves(forward: Bool = true, pressed: Bool = false, _ change: (inout OrgCardFlow) -> Void) {
        if pressed { OrgHisScroll.pressed() }
        var next = flow
        change(&next)
        guard next != flow else { return }
        if next.at != flow.at || next.page != flow.page {
            // A send of the field says no press of its own.
            dealtAt = pressed ? pressedAt ?? Date() : .distantPast
            pressedAt = nil
            inner.on = false
            self.forward = forward
        }
        if next.place != flow.place, let node { ViewMemory.writeId(next.place, "org", "threads.card.place", id: node) }
        let on = flow.left.first?.id
        flow = next
        if flow.left.first?.id != on {
            listens = pressed && speaks ? flow.left.first?.id : nil
            speaks = false
        }
    }

    /// The page is left, or another tab is in front of it.
    func leaves() { speaks = false; listens = nil }
    /// The page is opened again.
    func opensAgain() { leaves(); moves { $0.opensAgain { if case .held(let key) = $0.way { OrgDecisionAcks.shared.stages[key] != nil } else { false } } } }

    /// It did not go, and no one said why.
    static let notSent = "Not sent. It still waits for you."
    static let elsewhere = "Handled elsewhere"
    static let notUndone = "Couldn't undo it."
    /// Nothing was heard yet in what he said: the recording is kept.
    private static let notHeard = "Not sent: no words from your recording yet. It is kept. Try it again, or type instead."
    /// An older recording of his was heard meanwhile: he reads its words first.
    private static let notRead = "Not sent. Read what was heard, then send it."
    static let stillGoing = "Your answer before this one is still being sent. Nothing of this one went yet."

    /// Nothing of his press on `p` goes: it stands as it is.
    func waitsForFirst(_ p: OrgCardFlow.Part) {
        pressedAt = nil
        moves { $0.says(p.id, Self.stillGoing) }
        AccessibilityNotification.Announcement(Self.stillGoing).post()
    }

    /// The next one comes now; what he sent goes once he can take it back no more, and is on disk till then and till the server
    /// answered (`KeptWrites`): what `makes` makes of his words and pictures. The words of a recording join it once they are made;
    /// till then what he typed stays in its field `draft`. Taken back or not sent, it is all in the field again. `heldId`: the id the
    /// server holds it by for his Mac, whose words come back to `noteAt`.
    func holds(_ p: OrgCardFlow.Part, key: String, said: String, node: String, lock: String, draft: String?, noteAt: String, _ words: String, _ images: [SelectedImage], acks: OrgDecisionAcks = .shared,
               makes: @escaping @MainActor (_ words: String, _ typed: String, [ImagePayload]) -> KeptWrites.Words,
               send: @escaping @MainActor (KeptWrites.Write, _ later: @escaping @MainActor (OrgThreadsStore.FollowUpOutcome) -> Void) async -> OrgThreadsStore.FollowUpOutcome,
               heldId: @escaping @MainActor () -> String?) {
        let drafts = ComposerDrafts.shared, speech = speech
        self.speech = nil
        var typed = draft.map(drafts.draft) ?? "", away = false, undone = false
        let leaves = { @MainActor in
            guard let draft, !away else { return }
            away = true
            drafts.leaves(draft, typed, images)
        }
        let returns = { @MainActor in
            guard let draft, away else { return }
            away = false
            drafts.returns(draft, typed, images)
        }
        var press = OrgDecisionAcks.Press(on: nil, lock: lock, node: node, thread: p.thread.id, words: { _ in speech == nil && images.isEmpty ? makes(words, typed, []) : nil }) { [self] w in
            let outcome = await send(w) { [self] in became(p, $0, noteAt: noteAt, heldId) }
            // Not one try was made: it is all his again here.
            if !outcome.went, KeptWrites.isKept(w.id) {
                KeptWrites.drop(w.id)
                returns()
            } else if outcome.went { leaves() }
            became(p, outcome, noteAt: noteAt, heldId)
        }
        press.says = said
        press.kept = { _ in leaves() }
        press.undone = { undone = true; returns() }
        press.made = { [self] in
            var words = words
            if let heard = await speech?() {
                if !heard.words.isEmpty, let draft { drafts.adds(heard.words, to: draft) }
                guard !undone else { return nil }
                guard heard.how == .sentAfterWords, !heard.words.isEmpty else {
                    fails(p, heard.how == .heldForReview ? Self.notRead : Self.notHeard)
                    return nil
                }
                words = VoiceDictationText.appending(heard.words, to: words) ?? words
                typed = draft.map(drafts.draft) ?? ""
            }
            let payloads = await SelectedImage.buildPayloads(images.map(\.jpegData)), id = KeptWrites.newId(), whole = await KeptWrites.keepPictures(payloads, of: id)
            return .init(words: makes(words, typed, payloads), id: id, whole: whole)
        }
        guard acks.press(key, press) else {
            // What he said is still for this box.
            if let speech, let draft { Task { @MainActor in drafts.adds(await speech().words, to: draft) } }
            return waitsForFirst(p)
        }
        moves(pressed: true) { $0.finish(p, said, .held(key)) }
    }

    /// What became of what he sent on `p`, also after this phone kept it for a while.
    func became(_ p: OrgCardFlow.Part, _ outcome: OrgThreadsStore.FollowUpOutcome, noteAt: String, _ heldId: @MainActor () -> String?) {
        switch outcome {
        case .taken: moves { $0.change(p.id) { $0.onItsWay = false; $0.takenAt = Date() } }
        case .queued: waits(p, for: heldId(), draft: noteAt)
        case .notSent(let why): fails(p, why)
        case .elsewhere: moves { $0.change(p.id) { $0.onItsWay = false; $0.takenAt = Date(); $0.note = Self.elsewhere } }
        }
    }

    func fails(_ p: OrgCardFlow.Part, _ why: String?) {
        moves { $0.fails(p.id, why ?? Self.notSent) }
        AccessibilityNotification.Announcement("\(p.says). \(why ?? Self.notSent)").post()
    }

    /// This phone, or the server, holds the send `id` for his Mac: `p` is on its way till that got there, and back with why if it never does.
    func waits(_ p: OrgCardFlow.Part, for id: String?, draft: String) {
        moves { $0.change(p.id) { $0.onItsWay = true } }
        guard let id else { return }
        held[id] = (p, draft)
        settles = settles ?? HeldSessionSends.settled.sink { [weak self] one in MainActor.assumeIsolated { self?.settled(one.messageId, delivered: one.delivered) } }
    }
    private func settled(_ id: String, delivered: Bool) {
        guard let one = held.removeValue(forKey: id) else { return }
        if delivered { moves { $0.change(one.part.id) { $0.onItsWay = false; $0.takenAt = Date() } } } else { fails(one.part, ComposerDrafts.shared.returnNote(one.draft)) }
    }

    /// The server answered his Undo of a press on `box` of `thread` (`undoPress`): it is his again, or it stays done and says why.
    /// While he types or speaks on another, that one stays in front.
    func undone(_ thread: String, box: String?, _ ok: Bool, why: String? = nil) {
        guard let d = flow.done.last(where: { $0.undoing && $0.part.thread.id == thread && $0.way == .pressed(box: box) }) else { return }
        if ok { isBack(d) } else { moves(forward: false) { $0.change(d.id) { $0.undoing = false; $0.note = why ?? Self.notUndone } } }
    }

    /// What he did is taken back: it is in front of him, but while he writes or speaks on another, which stays.
    func isBack(_ d: OrgCardFlow.Done, writing: Bool? = nil) {
        let writing = writing ?? fields.writing
        moves(forward: false) { $0.undo(d.id, writing: writing) }
        if writing { AccessibilityNotification.Announcement("\(d.part.says) is back").post() }
    }

    func looks(by unit: OrgCardFlow.Unit) {
        moves { $0.looks(by: unit) }
        ViewMemory.write(unit, "org", "threads.card.unit")
    }

    /// His press on an option goes now; false: it is none, or what came on the whole thread is not in sight yet.
    func goes(at now: Date = Date()) -> Bool {
        guard presses(at: now) else { return false }
        guard flow.unit == .thread, !flow.fresh.isEmpty else { return true }
        moves { $0.showsFresh() }
        pressedAt = nil
        return false
    }
}

/// What the Card view asks of the list that hosts it.
struct OrgCardActs {
    var pick: (OrgCardFlow.Part, OrgThread.Option, String, [SelectedImage]) -> Void
    var words: (OrgCardFlow.Part, String, [SelectedImage]) -> Void
    var ack: (OrgCardFlow.Part) -> Void
    /// Closes its question with nothing chosen (`OrgDecisionAck`); nil: the server knows none.
    var ackDecision: ((OrgCardFlow.Part) -> Void)?
    var edit: (OrgCardFlow.Part, OrgThreadEdit) -> Void
    var undo: (OrgCardFlow.Done) -> Void
    /// The thread is closed by now.
    var closed: (String) -> Bool
    /// He can choose another on it still.
    var changes: (OrgCardFlow.Part) -> Bool
    var canUndo: (OrgCardFlow.Done) -> Bool
    /// The draft his words on it are kept in; nil: nothing takes them.
    var draft: (OrgCardFlow.Part) -> String?
    /// The field for them is on the screen: words left there for another question go to the thread's own.
    var opens: (OrgCardFlow.Part) -> Void
    var whole: (OrgCardFlow.Part) async -> Void
    /// What of its Request (nil: of its thread) he is through with.
    var past: (OrgCardFlow.Part, _ thread: Bool) -> [OrgLightCard.Request]
    var approvals: (OrgCardFlow.Part) -> [Approval]
    var taskOf: (String) -> (title: String, working: Bool)?
    var look: (OrgThreadsLook) -> Void
    /// What the list says where nothing is left in the places he chose, and his press on its key (`OrgThreadPlaces`). An approval that
    /// waits there is one of the things of this view, so none is left where they are said.
    var notes: [OrgThreadPlaces.Now.Note]
    var choose: (OrgThreadPlaces.Choice) -> Void
    var scope: ComposerSuggestController.Scope
    /// The task whose threads these are.
    var node: String
    var close: (() -> Void)?
}

/// The Card view in the list that hosts it: what it draws comes from the lighter page's cards, and each press goes the way the
/// list's own does (`OrgThreadsLight.swift`).
extension OrgThreadsView {
    var cardOn: Bool { look.drawn(ServerClientSettings.shared.isOn) == .card }
    /// The way to it; nil: its switch is off.
    var toCard: (() -> Void)? { ServerClientSettings.shared.isOn(OrgThreadsLook.cardExperimentID) ? { looks(.card) } : nil }

    func cardScreen(now: Date) -> some View {
        let all = listed, shared = OrgThreadModel.sharedAnswers(all)
        let everything = OrgThreadModel.sections(all, now: now, doneKinds: doneKinds, shared: shared)
        let places = placesNow(all, sections: everything), sections = places?.sections ?? everything
        let _ = drawn.set(all: store.threads ?? [], approvals: OrgThreadApprovalsModel.byThread(store.threads ?? [], approvals: ApprovalCenter.shared.pending) { id in tasks.taskRows.row(id)?.parentTaskId },
                          place: nodeSessionPlace)
        let cards = lightCards(sections, shared: shared, now: now)
        let parts = OrgCardFlow.parts(cards.lead + all.compactMap { t in cards.rows[t.id].map { (thread: t, card: $0) } }) { id in Set(store.held(on: id).keys).union(cardAcksKept(id, cards.rows[id])) } unsent: { [node = store.taskId] in OrgThreadFollowUpDraft.unsent(on: $0, $1, nodeId: node) }
        let screen = OrgCardScreen(page: cardPage, read: store.threads != nil, error: store.error, now: now, acts: cardActs(now: now, places))
            // What the list tells its cards of itself is nothing to these.
            .environment(\.orgFeedHold, nil)
            .environment(\.orgLightPage, nil)
            .environment(\.orgCardWindow, nil)
            // The first live read settles the order, also where it says what the phone's own copy did.
            .onChange(of: store.threads == nil ? nil : CardRead(parts: parts, settled: !store.fromCache, began: store.lastRead.flatMap { $0.failed ? nil : $0.startedAt }, choice: places?.choice ?? .none), initial: true) { old, read in
                if !cardOpened {
                    cardOpened = true
                    cardPage.opensAgain()
                }
                guard let read else { return }
                cardPage.moves {
                    if let old, old.choice != read.choice { $0.looksElsewhere() }
                    $0.take(read.parts, settled: read.settled, began: read.began, answered: ApprovalCenter.shared.answeredHere,
                            whole: ApprovalCenter.shared.isRead, writing: cardPage.fields.writing)
                }
            }
            .onChange(of: CardAsk(at: owesFocus ? activeFocus?.at : nil, read: store.lastRead), initial: true) { _, ask in if ask.at != nil { cardAsked() } }
            .task { await ApprovalCenter.shared.refresh() }
            .onDisappear { cardPage.leaves() }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("org.threads")
        return followsPresses(screen, folded: [:], approvalGroups: [:], fillKey: nil)
    }

    /// The questions of `card` he acknowledged that this phone holds till Walnut is back.
    private func cardAcksKept(_ id: String, _ card: OrgLightCard?) -> [String] {
        let waiting = OrgDecisionAcks.shared.waiting
        guard !waiting.isEmpty, let card, let t = store.threads?.first(where: { $0.id == id }) else { return [] }
        return card.rows.compactMap { r in r.decision.flatMap { waiting[OrgDecisionAck.key($0.asked, on: t)] == nil ? nil : OrgLightCard.thing(r.box, t) } }
    }

    /// A push or a link names a thread: what of it waits comes in front; one with nothing for him is shown by the list.
    private func cardAsked() {
        guard let id = focusThreadId, store.threads != nil else { return }
        var there = false
        cardPage.moves { there = $0.go(toCard: id) }
        if there { revealedAt.wrappedValue = activeFocus?.at } else if store.lastRead?.failed == false { cardCloses(keeps: false) }
    }

    /// He looks at them the other way, now and the next time.
    func looks(_ next: OrgThreadsLook) {
        guard next != look else { return }
        OrgHisScroll.pressed()
        if next == .card { look = .card } else { cardCloses() }
        ViewMemory.write(next, "org", "threads.look")
    }

    /// The list again, at the reply he was at.
    private func cardCloses(keeps: Bool = true) {
        if keeps, let p = cardPage.flow.left.first ?? cardPage.flow.front.first, let r = p.rows.first { store.lightLeft = .init(id: OrgLight.id(p.thread.id, r.box.key), y: OrgLight.View().head + OrgLight.View.gap) }
        // The list says nothing of what still waits here.
        OrgDecisionAcks.shared.goAll("\(Self.cardHead)\(store.taskId)\n")
        lightPage.startOver(keeping: ackStays.unanswered.union(store.writing))
        cameBack = false
        lightVisit += 1
        look = .list
    }

    private func cardActs(now: Date, _ places: OrgThreadPlaces.Now?) -> OrgCardActs {
        OrgCardActs(pick: cardPick, words: cardWords, ack: cardAck, ackDecision: ServerClientSettings.shared.takesDecisionAck && sessionId != nil ? cardAckDecision : nil, edit: { cardEdit($0, $1, now: now) }, undo: cardUndo,
                    closed: { id in store.threads?.first { $0.id == id }?.closed != nil }, changes: { cardChange($0) != nil }, canUndo: cardCanUndo, draft: { cardDraft($0) },
                    opens: cardOpens, whole: { await store.loadWhole($0.thread.id) }, past: cardPast,
                    approvals: { p in (drawn.approvals[p.thread.id] ?? []).filter { p.kind == .approval($0.id) } },
                    taskOf: { id in tasks.taskRows.row(id).map { (title: AskProjectName.displayTitle($0.title, project: $0.project, orgRole: $0.orgRole), working: TeamStatusModel.state(of: $0) == .working) } },
                    look: looks, notes: [places?.emptyNote(waiting: 0), places?.hiddenNote].compactMap { $0 }, choose: { c in if let places { choosePlaces(c, from: places, proxy: nil) } }, scope: .init(selfTaskId: store.taskId, commands: sessionId != nil, commandsCwd: drawn.place.cwd, commandsHost: drawn.place.host), node: store.taskId, close: lightPageOn ? onClose : nil)
    }

    // MARK: - What he presses

    /// The reply his words on it go to: its question, else its newest.
    private func cardRow(_ p: OrgCardFlow.Part) -> OrgLightCard.Row? { p.question ?? p.rows.last }
    private func cardDraft(_ p: OrgCardFlow.Part) -> String? {
        if let key = p.unsent { return key }
        guard sessionId != nil, let r = cardRow(p) else { return nil }
        return OrgThreadFollowUpDraft.cardKey(OrgCardTarget(thread: p.thread, row: r), nodeId: store.taskId)
    }
    private static let cardHead = "card\n"
    /// Where another choice on the question of `p` goes, once the server has the one he made (`OrgThreadRepick`).
    private func cardChange(_ p: OrgCardFlow.Part) -> OrgThreadBoxes.Ref? {
        guard let t = store.threads?.first(where: { $0.id == p.thread.id }) else { return nil }
        return OrgThreadRepick.place(p.question?.decision?.asked.id, on: t)
    }

    /// His words on `row`, or `option` with what he wrote beside it: to that and nothing else, as he saw it.
    private func cardHolds(_ p: OrgCardFlow.Part, _ row: OrgLightCard.Row, _ option: OrgThread.Option?, _ said: String, _ words: String, _ images: [SelectedImage], draft: String?) {
        guard let sessionId else { return }
        // One he answered, or that was handled elsewhere, asks nothing: another choice changes the one he made, words are a reply on it.
        let open = !cardPage.flow.isDone(p.id) && !cardPage.flow.isOver(p.id)
        let to = OrgCardTarget(thread: p.thread, row: row, change: open || option == nil ? nil : row.decision?.asked.id, answers: open), own = OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: p.thread.id), visit = lightPage.visit(p.thread.id).id
        cardPage.holds(p, key: "\(Self.cardHead)\(store.taskId)\n\(p.id)", said: said, node: store.taskId, lock: own, draft: draft, noteAt: draft ?? own, words, images) { [store] words, typed, pictures in
            store.cardWords(to, option, words, typed: typed, pictures: pictures, draftKey: draft, sessionId: sessionId, visit: visit)
        } send: { await cardSend(to, option, $0, images, draft: draft, later: $1) } heldId: { [store] in
            store.held(on: p.thread.id)[OrgLightCard.thing(row.box, p.thread)]
        }
    }

    /// The list is on the screen: words left for a question here, or that came back since, are where it shows them.
    func cardGivesToList() {
        OrgThreadFollowUpDraft.toList(nodeId: store.taskId, threads: store.threads ?? []) { lightPage.card($0)?.rows ?? [] }
    }

    /// The field for `p` is on the screen.
    private func cardOpens(_ p: OrgCardFlow.Part) {
        guard p.unsent == nil, let row = cardRow(p) else { return }
        guard p.question != nil else {
            lightBegins(p.thread, row)
            return
        }
        OrgThreadFollowUpDraft.rehomeAnswer(card: OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: p.thread.id), open: OrgThreadReads(thread: p.thread, shared: [], now: Date()).decisionLock)
        OrgThreadFollowUpDraft.toCard(OrgCardTarget(thread: p.thread, row: row), nodeId: store.taskId)
    }

    /// The kept `w` goes, if what he pressed on is there still.
    private func cardSend(_ to: OrgCardTarget, _ option: OrgThread.Option?, _ w: KeptWrites.Write, _ images: [SelectedImage], draft: String?,
                          later: @escaping @MainActor (OrgThreadsStore.FollowUpOutcome) -> Void) async -> OrgThreadsStore.FollowUpOutcome {
        let t = to.thread
        guard let words = w.words, let on = words.card?.on else { return .notSent(nil) }
        guard to.reached(on: store.threads?.first { $0.id == t.id }, rows: lightPage.card(t.id)?.rows ?? []) else {
            return .notSent(OrgCardTarget.gone(wrote: words.typed?.isEmpty == false || !images.isEmpty))
        }
        if let change = to.change {
            guard let place = store.threads?.first(where: { $0.id == t.id }).flatMap({ OrgThreadRepick.place(change, on: $0) }) else { return .notSent(OrgCardTarget.gone(wrote: false)) }
            return await boxFollowUp(t, place, draftKey: draft, text: words.text, images: images, stayed: false, drew: words.drew, on: on, later: later)
        }
        guard let d = to.asks else {
            return await boxFollowUp(t, OrgKeysBelow.replyRef(to.row.box, reads: true), draftKey: draft, text: words.text, images: images, stayed: false, drew: words.drew, on: on, later: later)
        }
        return await answers(t, words.text, images: images, asked: d.asked, pick: option?.label, word: d.cards ? option.map { OrgAckStay.choseWord($0.label) } ?? OrgStatusWords.replied : nil,
                             owed: true, draftKey: draft, marksCard: option != nil, asMessage: option == nil, drew: words.drew, on: on, later: later)
    }

    private func cardPick(_ p: OrgCardFlow.Part, _ option: OrgThread.Option, _ words: String, _ images: [SelectedImage]) {
        guard let row = p.question else { return }
        let alone = words.isEmpty && images.isEmpty && cardPage.speech == nil
        cardHolds(p, row, option, OrgAckStay.choseWord(option.label), words, images, draft: alone ? nil : cardDraft(p))
    }

    /// Only what he wrote on is done at once: what his words answer of the rest of its Request, the server says.
    private func cardWords(_ p: OrgCardFlow.Part, _ words: String, _ images: [SelectedImage]) {
        guard let row = cardRow(p) else { return }
        cardHolds(p, row, nil, OrgStatusWords.replied, words, images, draft: cardDraft(p))
    }

    private func cardAck(_ p: OrgCardFlow.Part) {
        cardPress(p, OrgStatusWords.acknowledged, box: p.kind == .ack ? nil : p.rows.first.map { OrgAckStay.stayKey($0.box) },
                  p.kind == .ack ? .acknowledge : .ackAnswers(OrgHadOnScreen.shared.seen(of: p)), card: p.kind == .ack)
    }

    /// It closes the question with nothing chosen, as the list's own does, and reads what stands with it.
    private func cardAckDecision(_ p: OrgCardFlow.Part) {
        guard let row = p.question, let d = row.decision else { return }
        let page = cardPage, on = OrgLightCard.on(row.box, of: p.thread, visit: lightPage.visit(p.thread.id).id), key = OrgDecisionAck.key(d.asked, on: p.thread)
        var seen = OrgHadOnScreen.shared.seen(of: p)
        guard let keys = decisionAck(p.thread, d.asked, on: on, told: { outcome in
            // Kept for his Mac, it has its one id still.
            page.became(p, outcome, noteAt: key) { SendAttemptIds.id(key, fingerprint: "") }
            guard outcome.went, !seen.isEmpty else { return }
            sendEdit(p.thread, .ackAnswers(seen), card: false, stayed: false)
            seen = []
        }) else { return }
        guard keys.stage == nil else { return page.waitsForFirst(p) }
        keys.press()
        page.moves(pressed: true) { $0.finish(p, OrgStatusWords.acknowledged, .held(key)) }
    }

    /// His Snooze of the thread takes all of it away.
    private func cardEdit(_ p: OrgCardFlow.Part, _ edit: OrgThreadEdit, now: Date) {
        guard case .snooze(let until) = edit else { return }
        cardPress(p, OrgStatusWords.snoozedUntil(until, now: now), box: nil, edit, card: false, with: cardPage.flow.waiting.filter { $0.id != p.id && $0.thread.id == p.thread.id })
        cardPage.moves { $0.change(p.id) { $0.until = WalnutTask.parseISO(until) } }
    }

    private func cardPress(_ p: OrgCardFlow.Part, _ said: String, box: String?, _ edit: OrgThreadEdit, card: Bool, with: [OrgCardFlow.Part] = []) {
        let page = cardPage
        page.moves(pressed: true) { $0.finish(p, said, .pressed(box: box), with: with) }
        sendEdit(p.thread, edit, card: card, stayed: false) { [store] ok in
            if ok { page.moves { $0.change(p.id) { $0.takenAt = Date() } } } else { page.fails(p, store.refusedWhy ?? OrgThreadsStore.refusedWords) }
        }
        AccessibilityNotification.Announcement(said).post()
    }

    private func cardUndo(_ d: OrgCardFlow.Done) {
        OrgHisScroll.pressed()
        switch d.way {
        case .held(let key):
            // As it was at his press: his Undo gives a field its words back.
            let writing = cardPage.fields.writing
            guard OrgDecisionAcks.shared.undo(key) else { return }
            cardPage.isBack(d, writing: writing)
        case .pressed(let box):
            // The server has it already: it is his again once that says so (`OrgCardPage.undone`).
            cardPage.moves { $0.change(d.id) { $0.undoing = true; $0.note = nil } }
            undoPress(d.part.thread, box: box)
        }
    }

    private func cardCanUndo(_ d: OrgCardFlow.Done) -> Bool {
        guard !d.undoing else { return false }
        let id = d.part.thread.id
        let box: String?
        switch d.way {
        case .held(let key): return OrgDecisionAcks.shared.stages[key] == .undoable
        case .pressed(let one): box = one
        }
        if let box { return ackStays.undoBoxes(id).union(ackStays.boxesOut(id)).contains(box) }
        return ackStays.undoOf(id) != nil || ackStays.cardOut(id) || (ackStays.stays[id].map { $0.snoozed != nil && !$0.pending } == true)
    }

    private func cardPast(_ p: OrgCardFlow.Part, thread: Bool) -> [OrgLightCard.Request] {
        guard let c = lightPage.card(p.thread.id) else { return [] }
        return c.requests.compactMap { q in
            var its = q
            its.rows = q.rows.filter { $0.folded || $0.state.ended != nil }
            guard !its.rows.isEmpty, thread || (p.request != nil && its.rows.contains { $0.request == p.request }) else { return nil }
            for i in its.rows.indices { (its.rows[i].folded, its.rows[i].own) = (true, false) }
            return its
        }
    }
}

/// When the list takes what was written in the Card view (`cardGivesToList`).
struct CardWords: Equatable {
    let list: Bool
    let back: [String: String]
}

private struct CardRead: Equatable {
    let parts: [OrgCardFlow.Part]
    let settled: Bool
    /// When the last read the server answered was asked for: the same things in a newer one still wait.
    let began: Date?
    /// Which of the threads they are of.
    let choice: OrgThreadPlaces.Choice
}

/// The thread a push asked for that is not in front of him yet, looked for again at every read.
private struct CardAsk: Equatable {
    let at: Date?
    let read: OrgThreadRevealModel.Read?
}
