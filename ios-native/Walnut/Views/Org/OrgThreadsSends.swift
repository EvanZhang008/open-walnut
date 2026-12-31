import SwiftUI

/// What he sends from a card of the list (`OrgThreadsView`): his words to the thread, to one reply of it, and his choice. Each
/// greys on the card what it answers once it goes, and takes the grey back when the server did not take it.
extension OrgThreadsView {
    private var stays: Bool { lightOn || OrgAckStay.inForce(ServerClientSettings.shared.isOn) }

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
    /// `drew`: how far the card went at a press that waited since. `later`: what became of one this phone kept (`queued`).
    func answers(_ t: OrgThread, _ text: String, images: [SelectedImage], asked: OrgThreadAsked?, pick: String? = nil, word: String? = nil, owed: Bool? = nil,
                 draftKey: String?, marksCard: Bool = false, asMessage: Bool = true, drew: String? = nil, on: OrgThreadSent.On? = nil,
                 later: (@MainActor (OrgThreadsStore.FollowUpOutcome) -> Void)? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        guard let sessionId else { return .notSent(nil) }
        feed.acted(t.id)
        let drew = drew ?? store.cardDrew(t, draftKey, picked: pick != nil, acts: [asked?.id]), reach = OrgThreadItems.reach(text, pick: pick, on: t, drew: drew)
        let undo: (() -> Void)? = stays ? word.map { holdChoice(t, word: $0, owed: owed, ask: asked?.id, reach: reach) } : nil
        let outcome = await store.answerFromCard(t, text, images: images, asked: asked, pick: pick, sessionId: sessionId, draftKey: draftKey,
                                                 marksCard: marksCard, staysInPlace: undo != nil || on != nil, asMessage: asMessage, drew: drew, on: on, later: { if !$0.went { undo?() }; later?($0) })
        // An Acknowledge kept for his Mac closes nothing yet.
        if !outcome.went || (outcome == .queued && OrgDecisionAck.reads(text)) { undo?() }
        return outcome
    }

    func boxFollowUp(_ t: OrgThread, _ ref: OrgThreadBoxes.Ref, draftKey: String?, text: String, images: [SelectedImage], stayed: Bool,
                     drew: String? = nil, on: OrgThreadSent.On? = nil, later: (@MainActor (OrgThreadsStore.FollowUpOutcome) -> Void)? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        // A card greyed whole sends nothing from any of its boxes (each field is inert too), but a
        // Reply that reads nothing goes: he can reply to every conversation (threads_keys_below).
        guard !stayed || (ref.at == nil && ServerClientSettings.shared.isOn(OrgKeysBelow.experimentID)), let sessionId else { return .notSent(nil) }
        feed.acted(t.id)
        // Once the server took it, the box it reads greys saying "Replied", never the card
        // whole, also from its last box: then the card keeps its place till the timer, his new
        // question live in it (web stayFollowed). It keeps its place while it sends, and a
        // send not sent greys nothing.
        var press: (whole: Bool, ids: [String], key: String?)?
        let pick = on?.option?.label, drew = drew ?? store.cardDrew(t, draftKey, picked: pick != nil, acts: ref.names)
        let reach = OrgThreadItems.reach(text, pick: pick, on: t, drew: drew)
        return await store.sendFromCard(t, to: ref, sessionId: sessionId, draftKey: draftKey, text: text, images: images, pick: pick,
                                        staysInPlace: stays, drew: drew, on: on, heard: {
            if stays, let seen = ref.seen(upTo: drew, on: t) { press = pressFollowed(t, seen, reach: reach) }
        }, shown: {
            // He may have snoozed the card since: that press waits for its own answer.
            guard let key = press?.key, ackStays.stays[t.id]?.snoozed == nil else { return }
            let threads = store.threads ?? []
            ackStays.landed(t.id, press: key, live: threads.first { $0.id == t.id }, place: placeOf(threads)(t.id))
        }, later: later)
    }

    /// A choice tapped is his answer in words, with what he typed for it (`AnswerFields`),
    /// filed under the thread like a Follow up. The card is held greyed where it stands,
    /// saying what he chose (`holdChoice`); a refused write takes the grey back, and the card
    /// says why, or the box his words are still in.
    /// `holds` false: a question before the one the card waits on; only it greys.
    func pick(_ t: OrgThread, _ pick: OrgThreadCard.Pick, asked: OrgThreadAsked, stayed: Bool, holds: Bool = true, on: OrgThreadSent.On? = nil,
              later: (@MainActor (OrgThreadsStore.FollowUpOutcome) -> Void)? = nil) async -> OrgThreadsStore.FollowUpOutcome {
        guard !stayed else { return .notSent(nil) }
        return await answers(t, AnswerFields.optionWithWords(pick.label, pick.words), images: pick.images, asked: asked, pick: pick.label,
                             word: holds ? OrgAckStay.choseWord(pick.label) : nil, owed: pick.owed, draftKey: pick.draftKey,
                             marksCard: pick.draftKey == nil || !stays, asMessage: false, on: on, later: later)
    }

    /// Acknowledge on the question `asked` of `t` as he sees it: with no option, no picture and nothing of his drafts, it goes as
    /// words typed for that question go. `on`: the reply that says so, on the lighter page.
    /// `told`: how it went; to a question that asks something else by now it did not go, and one that is over is answered elsewhere.
    func decisionAck(_ t: OrgThread, _ asked: OrgThreadAsked, on: OrgThreadSent.On? = nil, told: (@MainActor (OrgThreadsStore.FollowUpOutcome) -> Void)? = nil) -> OrgDecisionAckKeys? {
        guard let sessionId else { return nil }
        let key = OrgDecisionAck.key(asked, on: t)
        return .of(key, on: OrgDecisionAck.question(asked, on: t)) { question in
            var press = store.ackPress(t, asked, on: question, key: key, sessionId: sessionId) { _ in
                // As it stands now: it may have gone on since the press.
                let t = ackStays.drawn(store.threads ?? []).first { $0.id == t.id } ?? t
                let holds = asked.to == nil && t.state == "needs" && t.askId == asked.id
                // `owed`: only that question greys, whatever else stands on the card.
                let outcome = await answers(t, OrgDecisionAck.text, images: [], asked: asked, word: holds ? OrgStatusWords.acknowledged : nil, owed: true,
                                            draftKey: key, asMessage: false, on: on, later: told)
                told?(outcome)
                let says: String
                switch outcome {
                case .notSent(let why): says = why ?? OrgDecisionAck.notSent
                // Kept here: the card says so itself (`waiting`).
                case .queued where OrgDecisionAcks.shared.waiting[key] != nil: return
                case .queued: says = ActionNeededModel.heldLine
                case .taken, .elsewhere: return
                }
                store.refuses(t.id, says)
                AccessibilityNotification.Announcement(says).post()
            }
            let now = press.now
            press.dropped = { told?(now() == nil ? .elsewhere : .notSent(nil)) }
            return press
        }
    }
}
