import Foundation

/// What he pressed on in the Card view of Threads, fixed at the press: his send goes to that, or to nothing.
struct OrgCardTarget {
    /// As he saw it.
    let thread: OrgThread
    let row: OrgLightCard.Row
    /// The question he answered already, by its id, whose choice he changes.
    var change: String? = nil
    /// Its question waits for him; else what he sends is a reply on it.
    var answers = true
    /// What a reply on it names, as he had it at his press (`OrgHadOnScreen.ref`).
    var ref: OrgThreadBoxes.Ref? = nil
    var words: OrgThreadBoxes.Ref { ref ?? OrgKeysBelow.replyRef(row.box, reads: true) }

    static func gone(wrote: Bool) -> String { "Not sent: it is not there to answer any more." + (wrote ? " What you wrote is still here." : "") }

    /// The question it answers; nil: he writes on a reply, or changes his choice.
    var asks: OrgLightCard.Decision? { answers && row.state == .decides ? row.decision : nil }

    /// What the question it answers goes by: its id, else its words.
    var question: String? { asks.map { $0.asked.id ?? $0.question ?? "" } }

    /// It is on `t`, as the thread is now, still: that very question, asked in the same words, or that very reply. `rows`: what its
    /// card draws, for a server that names no replies. Pure.
    func reached(on t: OrgThread?, rows: [OrgLightCard.Row]) -> Bool {
        guard let t else { return false }
        if let change { return OrgThreadRepick.place(change, on: t) != nil }
        let drawn = OrgLightCard.drawn(row.box, thread)
        if let asked = asks?.asked {
            let his = OrgDecisionAck.question(asked, on: thread)
            guard t.closed == nil, OrgDecisionAck.question(asked, on: t) == his else { return false }
            return (his != nil && asked.id != nil) || OrgLightCard.drawn(row.box, t) == drawn
        }
        if let id = OrgLightCard.reply(row.box, thread).flatMap({ OrgThreadItems.idOf($0, first: thread.opener?.id) }) {
            return OrgCardSend.holds(id, on: t)
        }
        return rows.contains { $0.box.key == row.box.key && $0.box.at == row.box.at && OrgLightCard.drawn($0.box, t) == drawn }
    }
}

/// What a send of the Card view was pressed on, kept with it (`KeptWrites.Words.card`): it goes, also after Walnut ended, only while that
/// is there as he saw it.
struct OrgCardSend: Codable, Equatable {
    /// What he did, on which reply.
    let on: OrgThreadSent.On
    /// It answers a question, `asks` where that has words of its own; else he wrote on a reply.
    let decides: Bool
    /// It changes the choice he made on this question.
    var change: String? = nil
    var asks: OrgDecisionAck.Pressed? = nil

    init(_ to: OrgCardTarget, on: OrgThreadSent.On) {
        self.on = on
        decides = to.asks != nil
        change = to.change
        if let asked = to.asks?.asked { asks = Self.pressed(asked, on: to.thread) }
    }
    /// A choice on the question `asked` of `t`, from its card in the chat.
    init(_ asked: OrgThreadAsked, of t: OrgThread, on: OrgThreadSent.On) {
        self.on = on
        decides = true
        asks = Self.pressed(asked, on: t)
    }
    private static func pressed(_ asked: OrgThreadAsked, on t: OrgThread) -> OrgDecisionAck.Pressed? {
        OrgDecisionAck.question(asked, on: t).map { .init(on: $0, place: .thread(id: asked.id, to: asked.to)) }
    }

    static func holds(_ reply: String, on t: OrgThread) -> Bool {
        let all = (t.opener?.replies?.list ?? []) + t.messages.flatMap { $0.replies?.list ?? [] }
        return all.contains { OrgThreadItems.idOf($0, first: t.opener?.id) == reply }
    }

    /// What its question asks on `t` now; nil: nothing any more.
    private func question(on t: OrgThread?) -> OrgDecisionAck.Question? {
        guard case .thread(let id, let to)? = asks?.place else { return nil }
        return OrgDecisionAck.question(.init(id: id, to: to), on: t)
    }
    /// It answers a question that waits for him still, in the same words or in others.
    func waits(on t: OrgThread?) -> Bool { question(on: t) != nil }
    /// `t`, as the server has it, has it as he saw it. Nil: this server names neither, so it cannot be told. Pure.
    func stands(on t: OrgThread?) -> Bool? {
        guard let t else { return false }
        if let change { return OrgThreadRepick.place(change, on: t) != nil }
        if let asks { return asks.on == question(on: t) }
        return decides ? nil : on.id.map { Self.holds($0, on: t) }
    }
}

extension OrgThreadFollowUpDraft {
    private nonisolated static let asks = ":asks:"

    /// Where the Card view keeps what he writes or says for `to`: a question's is its own, though two questions of a thread stand in
    /// one box, one after the other.
    nonisolated static func cardKey(_ to: OrgCardTarget, nodeId: String) -> String {
        to.question.map { key(nodeId: nodeId, threadId: to.thread.id) + asks + $0 } ?? boxKey(nodeId: nodeId, threadId: to.thread.id, box: to.row.box.key)
    }

    /// The question of `to` is in front of him: what the list keeps in its box for that very question goes on there.
    @MainActor
    static func toCard(_ to: OrgCardTarget, nodeId: String, drafts: ComposerDrafts = .shared) {
        let box = boxKey(nodeId: nodeId, threadId: to.thread.id, box: to.row.box.key), began = lock(card: box, drafts: drafts)
        guard let d = to.asks, drafts.holds(box), began == nil || began == to.row.box.key || began == OrgKeysBelow.decisionLock(d.question) else { return }
        moves(box, into: cardKey(to, nodeId: nodeId), drafts)
        setLock(nil, card: box, drafts: drafts)
    }

    /// The drafts of the closed thread `t` that hold words of his: no card draws a field of theirs any more. Each with the reply of `card`
    /// it stands under, else its last.
    @MainActor
    static func unsent(on t: OrgThread, _ card: OrgLightCard, nodeId: String, drafts: ComposerDrafts = .shared) -> [(draft: String, row: OrgLightCard.Row?)] {
        let own = key(nodeId: nodeId, threadId: t.id), rows = card.past.flatMap(\.rows) + card.rows
        return Set(drafts.holding { $0 == own || $0.hasPrefix(own + ":") }).sorted().map { one in
            (one, rows.last { boxKey(card: own, box: $0.box.key) == one || own + asks + OrgLightCard.thing($0.box, t) == one } ?? rows.last)
        }
    }

    /// The list draws the closed card `card` with no field but its own: the words of all its others go there.
    @MainActor
    static func closes(card: String, drafts: ComposerDrafts = .shared) {
        for one in Set(drafts.holding { $0.hasPrefix(boxKey(card: card, box: "")) }).sorted() {
            let began = lock(card: one, drafts: drafts), w = drafts.holds(card) ? nil : OrgLightWriting.kept(one, drafts: drafts)
            if !drafts.holds(card) { setLock(began, card: card, drafts: drafts) }
            rehome([one], into: card, drafts: drafts)
            if let began { w?.moved(into: card).keep(began, drafts: drafts) }
            if !drafts.holds(one) { setLock(nil, card: one, drafts: drafts) }
        }
    }

    /// The list again: it draws no field for a question's own words. They go to the box that asks it (`rows`: what a thread's card
    /// draws), or once it is asked no more to the thread's field, always with what they were begun for. One that holds other words
    /// takes none.
    @MainActor
    static func toList(nodeId: String, threads: [OrgThread], rows: (String) -> [OrgLightCard.Row], drafts: ComposerDrafts = .shared) {
        for one in Set(drafts.holding { $0.hasPrefix("\(prefix)\(nodeId)/") && $0.contains(asks) }) {
            guard let cut = one.range(of: asks), let t = threads.first(where: { $0.id == threadId(of: one, nodeId: nodeId) }) else { continue }
            let card = String(one[..<cut.lowerBound]), question = String(one[cut.upperBound...])
            let row = rows(t.id).first { OrgCardTarget(thread: t, row: $0).question == question }
            // As it asks now; nil: it asks no more.
            let asked = row.map { (box: $0.box.key, words: $0.decision?.question) }
                ?? (t.closed == nil && t.state == "needs" && (t.askId ?? t.ask) == question ? (box: OrgThreadBoxes.decisionKey, words: t.ask) : nil)
            let into = asked.map { boxKey(card: card, box: $0.box) } ?? card, began = OrgKeysBelow.decisionLock(asked.map(\.words) ?? question)
            guard !drafts.holds(into) else { continue }
            moves(one, into: into, drafts)
            setLock(began, card: into, drafts: drafts)
        }
    }

    @MainActor
    private static func moves(_ from: String, into: String, _ drafts: ComposerDrafts) {
        let note = drafts.returnNote(from)
        rehome([from], into: into, drafts: drafts)
        if let note { drafts.setReturnNote(note, key: into) }
    }
}
