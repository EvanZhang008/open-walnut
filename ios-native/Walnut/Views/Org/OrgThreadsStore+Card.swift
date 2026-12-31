import Foundation

/// His words from a card of a thread, on the Threads page or in the chat: the one way they are sent.
extension OrgThreadsStore {
    /// How far the card before him went: as he began the words of `draftKey` (nil: the card's own field), or, for an
    /// option he `picked`, as the list draws it. `cardAt`: the card shows nothing written after that time (a reply
    /// in the chat, which stays as it was written), so nothing newer is read by words sent from it.
    func cardDrew(_ t: OrgThread, _ draftKey: String?, picked: Bool, cardAt: String? = nil, drafts: ComposerDrafts = .shared) -> String? {
        let page = (picked ? nil : drafts.begun(draftKey ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id))) ?? t.drawn_to
        return Self.earlier(cardAt, page)
    }

    /// The earlier of two times, as it is written; the one there is when the other is none. Pure.
    nonisolated static func earlier(_ a: String?, _ b: String?) -> String? {
        guard let a, let b else { return a ?? b }
        guard let x = WalnutTask.parseISO(a), let y = WalnutTask.parseISO(b) else { return min(a, b) }
        return x <= y ? a : b
    }

    /// Sends his words, or the option he pressed (`pick`), from a card of `t`: to the reply `to` names, else to the thread.
    /// `question`: they answer that one, which `to` asks; `press`: they answer the thread's own. `reaches`: they are for
    /// the rest of that Request too (`OrgThreadItems.reach`), never of one they read nothing of.
    func sendFromCard(_ t: OrgThread, to: OrgThreadBoxes.Ref?, sessionId: String, draftKey: String?, text: String, images: [SelectedImage],
                      pick: String? = nil, cardAt: String? = nil, marksCard: Bool = false, staysInPlace: Bool, asMessage: Bool = true, reaches: Bool = true,
                      question: String? = nil, press: OrgThreadPress? = nil, on: OrgThreadSent.On? = nil,
                      heard: (@MainActor () -> Void)? = nil, shown: (@MainActor () -> Void)? = nil,
                      later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        let drew = cardDrew(t, draftKey, picked: pick != nil, cardAt: cardAt)
        let reach = OrgThreadItems.reach(text, pick: pick, on: t, drew: drew)
        guard let to else {
            return await followUp(t.id, sessionId: sessionId, text: text, images: images, marksCard: marksCard, staysInPlace: staysInPlace,
                                  draftKey: draftKey, asMessage: asMessage, press: press, on: on, reach: reach, drew: drew, later: later)
        }
        return await followUpBox(t.id, sessionId: sessionId, box: to, draftKey: draftKey, text: text, images: images, marksCard: marksCard,
                                 staysInPlace: staysInPlace, asMessage: asMessage, question: question, on: on,
                                 reach: reaches && !to.readsNone ? reach : nil, drew: drew, heard: heard, shown: shown, later: later)
    }

    /// His answer to the question `asked` of `t`, by an option (`pick`), in words, or both: to the reply that asks it when that is
    /// not the card's own. `asked` nil: words to the thread. An option is marked on its decision, no message drawn (`asMessage`).
    func answerFromCard(_ t: OrgThread, _ text: String, images: [SelectedImage], asked: OrgThreadAsked?, pick: String? = nil, sessionId: String,
                        draftKey: String?, cardAt: String? = nil, marksCard: Bool = false, staysInPlace: Bool, asMessage: Bool = true,
                        on: OrgThreadSent.On? = nil, later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        await sendFromCard(t, to: asked?.to, sessionId: sessionId, draftKey: draftKey, text: text, images: images, pick: pick,
                           cardAt: cardAt, marksCard: marksCard, staysInPlace: staysInPlace, asMessage: asMessage, reaches: asked?.to == nil,
                           question: asked?.to == nil ? nil : asked?.id, press: asked?.press(pick), on: on, later: later)
    }
}
