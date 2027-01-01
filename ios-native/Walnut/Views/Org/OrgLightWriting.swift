import Foundation

/// What words he began in a box of a card go to, kept till they are sent: a reply, or his own answer to a question.
struct OrgLightWriting: Codable, Equatable {
    enum What: String, Codable { case reply, answer }
    let what: What
    let card: String
    /// The reply they are written on.
    let box: String
    /// Which reply that box drew as he began (`OrgLightCard.drawn`).
    let reply: String
    /// The question he answers, as the thread has it, and what his answer names.
    var asked: String? = nil
    var names: OrgThreadAsked? = nil
    let draftKey: String

    private static let prefix = "thread-field-target:"
    private struct Kept: Codable { let lock: String, writing: OrgLightWriting }

    /// Keeps it beside the words it is of, with what these were begun for (`OrgThreadFollowUpDraft.lock`).
    @MainActor
    func keep(_ lock: String, drafts: ComposerDrafts = .shared) {
        OrgThreadFollowUpDraft.setLock(lock, card: draftKey, drafts: drafts)
        guard let one = try? JSONEncoder().encode(Kept(lock: lock, writing: self)) else { return }
        drafts.setDraft(String(decoding: one, as: UTF8.self), key: Self.prefix + draftKey)
        drafts.trimDrafts(prefix: Self.prefix, keeping: Self.prefix + draftKey, max: OrgThreadFollowUpDraft.kept)
    }
    /// What the words that stand in `draft` were written for, however often its field was made since. Nil: none stand there, or others
    /// came in since, with a word of their own for it.
    @MainActor
    static func kept(_ draft: String, drafts: ComposerDrafts = .shared) -> OrgLightWriting? {
        guard drafts.holds(draft), let one = try? JSONDecoder().decode(Kept.self, from: Data(drafts.draft(prefix + draft).utf8)),
              one.lock == OrgThreadFollowUpDraft.lock(card: draft, drafts: drafts) else { return nil }
        return one.writing
    }

    /// The same words in another box: of `row`, where one is given.
    func moved(into draft: String, to row: OrgLightCard.Row? = nil, on t: OrgThread? = nil) -> OrgLightWriting {
        var reply = reply
        if let row, let t { reply = OrgLightCard.drawn(row.box, t) }
        return .init(what: what, card: card, box: row?.box.key ?? box, reply: reply, asked: asked, names: names, draftKey: draft)
    }
}

extension OrgThreadFollowUpDraft {
    /// Words left in the box of the card's question stay with the question they were written for. They are where it stands; where it has
    /// another row of `c` by now they go to that one's box, and where it is gone from the card to the card's own, with what they are for.
    /// Never into a box that holds others. `card`: the key of the card's own box.
    @MainActor
    static func follows(_ c: OrgLightCard, on t: OrgThread, card: String, drafts: ComposerDrafts = .shared) {
        let from = boxKey(card: card, box: OrgThreadBoxes.decisionKey)
        guard drafts.holds(from), let began = lock(card: from, drafts: drafts) else { return }
        let rows = c.requests.flatMap(\.rows), w = OrgLightWriting.kept(from, drafts: drafts)
        let row: OrgLightCard.Row? = if let w { c.takes(w, on: t) ?? rows.first { OrgLightCard.drawn($0.box, t) == w.reply || (w.asked != nil && $0.decision?.question == w.asked) } } else {
            rows.first { r in
                let asks = r.decision.map { OrgKeysBelow.decisionLock($0.question) }
                return began == r.box.key || (asks != nil && (began == asks || began == asks.map(afterChoice)))
            }
        }
        let into = row.map { boxKey(card: card, box: $0.box.key) } ?? card
        guard into != from, !drafts.holds(into) else { return }
        rehome([from], into: into, drafts: drafts)
        if let w { w.moved(into: into, to: row, on: t).keep(began, drafts: drafts) } else { setLock(began, card: into, drafts: drafts) }
        setLock(nil, card: from, drafts: drafts)
    }
}
