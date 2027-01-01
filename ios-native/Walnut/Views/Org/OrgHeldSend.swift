import Foundation

/// What he sends from a card that can be taken back for its seconds: a choice, from any card that draws its question, or his words in
/// the Card view. It is on disk from the press on (`OrgDecisionAcks`, `KeptWrites`), and his Undo gives the field its words again.
struct OrgHeldSend {
    /// The one send under this name, over every screen.
    let key: String
    /// What he did, for a screen reader.
    let says: String
    let node: String, thread: String
    /// The sends of its card, one at a time.
    let lock: String
    /// The field his words and pictures stood in; nil: none went with it.
    let draft: String?
    let words: String
    let images: [SelectedImage]
    /// What gives the words he is still saying.
    var speech: ReplyBox.Spoken? = nil
    /// The option he pressed on the question `key` names (`pickKey`), for every card that draws it.
    var option: OrgThread.Option? = nil
    /// What goes, of his words, what stood in the field, and his pictures.
    let makes: @MainActor (_ words: String, _ typed: String, [ImagePayload]) -> KeptWrites.Words
    let send: @MainActor (KeptWrites.Write, _ later: @escaping @MainActor (OrgThreadsStore.FollowUpOutcome) -> Void) async -> OrgThreadsStore.FollowUpOutcome
    /// How it went, also after this phone kept it for a while.
    let became: @MainActor (OrgThreadsStore.FollowUpOutcome) -> Void
    /// What he said gave no words he could send: nothing goes. `read`: words were heard, and he has to read them first.
    var unheard: @MainActor (_ read: Bool) -> Void = { _ in }
    var undone: @MainActor () -> Void = {}

    /// What his choice on a question waits under, by what the question goes by on every screen (`OrgDecisionAck.key`).
    static func pickKey(_ question: String) -> String { "pick\n\(question)" }
}

extension OrgDecisionAcks {
    /// A choice that can be taken back or is being sent.
    struct Pick: Equatable {
        let option: OrgThread.Option
        let stage: Stage
    }
    /// Those choices, by `OrgHeldSend.pickKey`.
    var picks: [String: Pick] {
        var out: [String: Pick] = [:]
        for (key, stage) in stages { if let o = option(key) { out[key] = Pick(option: o, stage: stage) } }
        return out
    }

    /// He takes back what he did on `question`: his choice, else his Acknowledge.
    func takesBack(_ question: String) { if !undo(OrgHeldSend.pickKey(question)) { undo(question) } }

    /// His choices on `questions` go now, and it returns once each did: what he sends on their card next comes after them.
    func goFirst(_ questions: [String]) async {
        let keys = questions.map(OrgHeldSend.pickKey).filter { stages[$0] != nil }
        for key in keys { goAll(key) }
        while keys.contains(where: { stages[$0] != nil }) { try? await Task.sleep(for: .milliseconds(100)) }
    }

    /// False: one under its key is going still, and nothing of this one is.
    func hold(_ h: OrgHeldSend) -> Bool {
        let drafts = ComposerDrafts.shared, draft = h.draft, images = h.images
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
        var press = Press(on: nil, lock: h.lock, node: h.node, thread: h.thread, words: { _ in h.speech == nil && images.isEmpty ? h.makes(h.words, typed, []) : nil }) { w in
            let outcome = await h.send(w, h.became)
            // Not one try was made: it is all his again here.
            if !outcome.went, KeptWrites.isKept(w.id) {
                KeptWrites.drop(w.id)
                self.gaveBack(h.key)
                returns()
            } else if outcome.went { leaves() }
            h.became(outcome)
        }
        press.says = h.says
        press.option = h.option
        press.kept = { _ in leaves() }
        press.undone = { undone = true; returns(); h.undone() }
        press.made = {
            var words = h.words
            if let heard = await h.speech?() {
                if !heard.words.isEmpty, let draft { drafts.adds(heard.words, to: draft) }
                guard !undone else { return nil }
                guard heard.how == .sentAfterWords, !heard.words.isEmpty else {
                    h.unheard(heard.how == .heldForReview)
                    return nil
                }
                words = VoiceDictationText.appending(heard.words, to: words) ?? words
                typed = draft.map(drafts.draft) ?? ""
            }
            let payloads = await SelectedImage.buildPayloads(images.map(\.jpegData)), id = KeptWrites.newId(), whole = await KeptWrites.keepPictures(payloads, of: id)
            return .init(words: h.makes(words, typed, payloads), id: id, whole: whole)
        }
        return self.press(h.key, press)
    }
}
