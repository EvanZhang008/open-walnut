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
}
