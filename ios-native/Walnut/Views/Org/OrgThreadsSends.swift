import SwiftUI

/// What he sends from a card of the list (`OrgThreadsView`): his words to the thread, to one reply of it, and his choice. Each
/// greys on the card what it answers once it goes, and takes the grey back when the server did not take it.
extension OrgThreadsView {
    private var stays: Bool { lightOn || OrgAckStay.inForce(ServerClientSettings.shared.isOn) }

    /// `decision`: his words answer the question the card waits on. `on`: the reply that says so, on the lighter page.
    func followUp(_ t: OrgThread, _ text: String, images: [SelectedImage], decision: OrgThreadCard.DecisionAnswer?, draftKey: String?, stayed: Bool,
                  on: OrgThreadSent.On? = nil) async -> Bool {
        // A card greyed whole (his Acknowledge or his choice held) sends nothing: its field is
        // inert (`OrgAckStayInert`), and this refuses a send that reached it anyway.
        guard !stayed, let sessionId else { return false }
        feed.acted(t.id)
        // His words in the field of a card waiting on his decision answer it: the card is held
        // greyed as at his send, saying "Replied" (`holdChoice`); not sent, it is live again.
        let undo: (() -> Void)? = stays ? decision.map { holdChoice(t, word: OrgStatusWords.replied, owed: $0.owed) } : nil
        let ok = await store.followUp(t.id, sessionId: sessionId, text: text, images: images, staysInPlace: undo != nil || on != nil, draftKey: draftKey, on: on)
        if !ok { undo?() }
        return ok
    }

    func boxFollowUp(_ t: OrgThread, _ ref: OrgThreadBoxes.Ref, draftKey: String, text: String, images: [SelectedImage], stayed: Bool,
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
        let outcome = await store.followUpBox(t.id, sessionId: sessionId, box: ref, draftKey: draftKey, text: text, images: images,
                                              staysInPlace: stays, on: on) {
            if stays, let seen = ref.seen { press = pressFollowed(t, seen) }
        }
        if outcome == .taken, let key = press?.key {
            let threads = store.threads ?? []
            ackStays.landed(t.id, press: key, live: threads.first { $0.id == t.id }, place: placeOf(threads)(t.id))
        }
        return outcome
    }

    /// A choice tapped is his answer in words, with what he typed for it (`AnswerFields`),
    /// filed under the thread like a Follow up. The card is held greyed where it stands,
    /// saying what he chose (`holdChoice`); a refused write takes the grey back, and the card
    /// says why, or the box his words are still in.
    /// `names`: a question before the one the card waits on; his answer names it, and only it greys.
    func pick(_ t: OrgThread, _ pick: OrgThreadCard.Pick, stayed: Bool, names: OrgLightCard.Decision? = nil, on: OrgThreadSent.On? = nil) async -> Bool {
        guard !stayed, let sid = sessionId else { return false }
        feed.acted(t.id)
        let undo: (() -> Void)? = stays && names == nil ? holdChoice(t, word: OrgAckStay.choseWord(pick.label), owed: pick.owed) : nil
        let words = AnswerFields.optionWithWords(pick.label, pick.words)
        let ok = await store.followUp(t.id, sessionId: sid, text: names?.answer(words) ?? words, images: pick.images,
                                      marksCard: pick.draftKey == nil || !stays, staysInPlace: undo != nil || on != nil, draftKey: pick.draftKey, asMessage: false, on: on)
        if !ok { undo?() }
        return ok
    }
}
