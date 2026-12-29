import SwiftUI

/// What he sends from a card of the list (`OrgThreadsView`): his words to the thread, to one reply of it, and his choice. Each
/// greys on the card what it answers once it goes, and takes the grey back when the server did not take it.
extension OrgThreadsView {
    private var stays: Bool { lightOn || OrgAckStay.inForce(ServerClientSettings.shared.isOn) }

    /// How far the card before him went: as he began the words of `draftKey` (nil: the card's own field), an option he `picked`: as it is.
    private func cardDrew(_ t: OrgThread, _ draftKey: String?, picked: Bool) -> String? {
        (picked ? nil : ComposerDrafts.shared.begun(draftKey ?? OrgThreadFollowUpDraft.key(nodeId: store.taskId, threadId: t.id))) ?? t.drawn_to
    }

    /// `decision`: his words answer the question the card asks (`asked`).
    func followUp(_ t: OrgThread, _ text: String, images: [SelectedImage], decision: OrgThreadCard.DecisionAnswer?, asked: OrgThreadAsked, draftKey: String?, stayed: Bool) async -> Bool {
        // A card greyed whole (his Acknowledge or his choice held) sends nothing from its own field, which
        // is inert (`OrgAckStayInert`), and answers nothing twice. A Reply under one of its messages goes (`draftKey`).
        guard !stayed || (decision == nil && draftKey != nil) else { return false }
        return await answers(t, text, images: images, asked: decision == nil ? nil : asked, word: decision == nil ? nil : OrgStatusWords.replied, owed: decision?.owed,
                             draftKey: draftKey).went
    }

    /// His words to the thread, or his answer to its question `asked` (`pick`: the option he pressed). `word`: the card is held
    /// greyed as at his press, saying it, till it did not go (`holdChoice`). `on`: the reply that says so, on the lighter page.
    func answers(_ t: OrgThread, _ text: String, images: [SelectedImage], asked: OrgThreadAsked?, pick: String? = nil, word: String? = nil, owed: Bool? = nil,
                 draftKey: String?, marksCard: Bool = false, asMessage: Bool = true, on: OrgThreadSent.On? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        guard let sessionId else { return .notSent(nil) }
        feed.acted(t.id)
        let drew = cardDrew(t, draftKey, picked: pick != nil), reach = OrgThreadItems.reach(text, pick: pick, on: t, drew: drew)
        let undo: (() -> Void)? = stays ? word.map { holdChoice(t, word: $0, owed: owed, ask: asked?.id, reach: reach) } : nil
        let still = undo != nil || on != nil
        let outcome: OrgThreadsStore.FollowUpOutcome
        if let to = asked?.to {
            outcome = await store.followUpBox(t.id, sessionId: sessionId, box: to, draftKey: draftKey, text: text, images: images, marksCard: marksCard,
                                              staysInPlace: still, asMessage: asMessage, question: asked?.id, on: on, drew: drew)
        } else {
            outcome = await store.followUp(t.id, sessionId: sessionId, text: text, images: images, marksCard: marksCard, staysInPlace: still,
                                           draftKey: draftKey, asMessage: asMessage, press: asked?.press(pick), on: on, reach: reach, drew: drew)
        }
        if !outcome.went { undo?() }
        return outcome
    }

    func boxFollowUp(_ t: OrgThread, _ ref: OrgThreadBoxes.Ref, draftKey: String?, text: String, images: [SelectedImage], stayed: Bool,
                     on: OrgThreadSent.On? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        // A card greyed whole sends nothing from any of its boxes (each field is inert too), but a
        // Reply that reads nothing goes: he can reply to every conversation (threads_keys_below).
        guard !stayed || (ref.at == nil && ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID)), let sessionId else { return .notSent(nil) }
        feed.acted(t.id)
        // Once the server took it, the box it reads greys saying "Replied", never the card
        // whole, also from its last box: then the card keeps its place till the timer, his new
        // question live in it (web stayFollowed). It keeps its place while it sends, and a
        // send not sent greys nothing.
        var press: (whole: Bool, ids: [String], key: String?)?
        let drew = cardDrew(t, draftKey, picked: on?.option != nil), reach = OrgThreadItems.reach(text, pick: on?.option?.label, on: t, drew: drew)
        return await store.followUpBox(t.id, sessionId: sessionId, box: ref, draftKey: draftKey, text: text, images: images,
                                       staysInPlace: stays, on: on, reach: reach, drew: drew, heard: {
            if stays, let seen = ref.seen(upTo: drew, on: t) { press = pressFollowed(t, seen, reach: reach) }
        }, shown: {
            // He may have snoozed the card since: that press waits for its own answer.
            guard let key = press?.key, ackStays.stays[t.id]?.snoozed == nil else { return }
            let threads = store.threads ?? []
            ackStays.landed(t.id, press: key, live: threads.first { $0.id == t.id }, place: placeOf(threads)(t.id))
        })
    }

    /// A choice tapped is his answer in words, with what he typed for it (`AnswerFields`),
    /// filed under the thread like a Follow up. The card is held greyed where it stands,
    /// saying what he chose (`holdChoice`); a refused write takes the grey back, and the card
    /// says why, or the box his words are still in.
    /// `holds` false: a question before the one the card waits on; only it greys.
    func pick(_ t: OrgThread, _ pick: OrgThreadCard.Pick, asked: OrgThreadAsked, stayed: Bool, holds: Bool = true, on: OrgThreadSent.On? = nil) async -> Bool {
        guard !stayed else { return false }
        return await answers(t, AnswerFields.optionWithWords(pick.label, pick.words), images: pick.images, asked: asked, pick: pick.label,
                             word: holds ? OrgAckStay.choseWord(pick.label) : nil, owed: pick.owed, draftKey: pick.draftKey,
                             marksCard: pick.draftKey == nil || !stays, asMessage: false, on: on).went
    }
}
