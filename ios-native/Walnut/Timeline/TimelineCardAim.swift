import Foundation

/// What the box he types in on a card of the chat stands for ("On, as cards"). It is fixed at his touch: the
/// foot he touched (`target`) names the thread, the answer and the draft of everything he sends from it, till he
/// leaves it empty or its send is over. What his card is made of meanwhile (a reply saved, an answer that came,
/// a decision) only moves where the box stands. Pure.
enum TimelineCardAim {
    /// The foot the box opened on `target` stands over now, by its place in `feet`: the one that is its card
    /// (`card(of:rowID:in:)`), else the thread's card when there is only one and it is no other answer's. Nil: none is it,
    /// and the box stays where it is; never another answer's row by a guess.
    static func place(of target: TimelineCardFoot, rowID: String, in feet: [(id: String, foot: TimelineCardFoot)]) -> Int? {
        if let i = card(of: target, rowID: rowID, in: feet) { return i }
        let cards = feet.indices.filter { feet[$0].foot.threadId == target.threadId }
        guard cards.count == 1, mayBe(feet[cards[0]].foot, target) else { return nil }
        return cards[0]
    }

    /// The foot that is `target`'s card for sure: its own row, else the row that draws its answer, else its very words,
    /// else its own row with other words. Only this one takes the words he left in the box.
    static func card(of target: TimelineCardFoot, rowID: String, in feet: [(id: String, foot: TimelineCardFoot)]) -> Int? {
        let own = feet.firstIndex { $0.id == rowID }
        if let own, feet[own].foot.said == target.said { return own }
        func mine(_ f: TimelineCardFoot) -> Bool { f.threadId == target.threadId }
        if let answer = target.answer, let i = feet.lastIndex(where: { mine($0.foot) && $0.foot.answer == answer }) { return i }
        if !target.said.isEmpty, let i = feet.lastIndex(where: { mine($0.foot) && $0.foot.said == target.said }) { return i }
        guard let own, mine(feet[own].foot), mayBe(feet[own].foot, target) else { return nil }
        return own
    }

    /// They are not two answers.
    private static func mayBe(_ foot: TimelineCardFoot, _ target: TimelineCardFoot) -> Bool {
        target.answer == nil || foot.answer == nil || foot.answer == target.answer
    }

    /// The answer a send names: the one he touched. A card not matched to one yet at his touch (its reply was not
    /// on the thread so far) names it once the same words are, for that is the reply he had before him.
    static func answer(of target: TimelineCardFoot, drawn: TimelineCardFoot?) -> String? {
        if let answer = target.answer { return answer }
        guard let drawn, drawn.threadId == target.threadId, !target.said.isEmpty, drawn.said == target.said else { return nil }
        return drawn.answer
    }

    /// Words he left in the box of `target` go under the draft its card has now: only once no send of either thread
    /// is on its way (its receipt takes what went off the draft it left from) and he types in neither.
    static func carries(from target: TimelineCardFoot, to drawn: TimelineCardFoot, inFlight: Set<String>, writing: Set<String>) -> Bool {
        target.draftKey != drawn.draftKey && inFlight.isDisjoint(with: [target.cardKey, drawn.cardKey])
            && writing.isDisjoint(with: [target.draftKey, drawn.draftKey])
    }

    /// One draft is said on one card: the last that keeps it.
    static func tellingOnce(_ rows: [TimelineRow]) -> [TimelineRow] {
        var out = rows
        var told: Set<String> = []
        for i in rows.indices.reversed() {
            guard case .threadCard(let row) = rows[i].content, case .foot(var foot) = row.part, !told.insert(foot.draftKey).inserted else { continue }
            foot.tellsDraft = false
            out[i] = TimelineRow(id: rows[i].id, revision: rows[i].revision,
                                 content: .threadCard(TimelineCardRow(part: .foot(foot), threadId: row.threadId, title: row.title, word: row.word, asks: row.asks)),
                                 height: rows[i].height, card: rows[i].card)
        }
        return out
    }
}
