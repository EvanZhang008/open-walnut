import Foundation

/// His words from a card of a thread, on the Threads page or in the chat: the one way they are sent.
extension OrgThreadsStore {
    /// How far the card before him went: as he began the words of `draftKey` (nil: the card's own field), or, for an
    /// option he `picked`, as the list draws it. `cardAt`: the card shows nothing written after that time (a reply
    /// in the chat, which stays as it was written), so nothing newer is read by words sent from it. Less what of the thread has not been
    /// on his screen (`OrgHadOnScreen`), but for what he `acts` on now.
    func cardDrew(_ t: OrgThread, _ draftKey: String?, picked: Bool, cardAt: String? = nil, acts: [String?] = [], drafts: ComposerDrafts = .shared, seen: OrgHadOnScreen = .shared) -> String? {
        let page = (picked ? nil : drafts.begun(draftKey ?? OrgThreadFollowUpDraft.key(nodeId: taskId, threadId: t.id))) ?? t.drawn_to
        return OrgDrew.less(Self.earlier(cardAt, page), seen.notHad(t, acts: acts))
    }

    /// The earlier of two times, as it is written; the one there is when the other is none. Pure.
    nonisolated static func earlier(_ a: String?, _ b: String?) -> String? {
        guard let a, let b else { return a ?? b }
        guard let x = WalnutTask.parseISO(a), let y = WalnutTask.parseISO(b) else { return min(a, b) }
        return x <= y ? a : b
    }

    /// Sends his words, or the option he pressed (`pick`), from a card of `t`: to the reply `to` names, else to the thread.
    /// `question`: they answer that one, which `to` asks; `press`: they answer the thread's own. `reaches`: they are for
    /// the rest of that Request too (`OrgThreadItems.reach`), never of one they read nothing of. `drew`: how far the card went at a press
    /// that waited since; nil: he sends it now.
    func sendFromCard(_ t: OrgThread, to: OrgThreadBoxes.Ref?, sessionId: String, draftKey: String?, text: String, images: [SelectedImage],
                      pick: String? = nil, cardAt: String? = nil, marksCard: Bool = false, staysInPlace: Bool, asMessage: Bool = true, reaches: Bool = true,
                      question: String? = nil, press: OrgThreadPress? = nil, drew: String? = nil, on: OrgThreadSent.On? = nil,
                      heard: (@MainActor () -> Void)? = nil, shown: (@MainActor () -> Void)? = nil,
                      later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        let drew = drew ?? cardDrew(t, draftKey, picked: pick != nil, cardAt: cardAt, acts: (to?.names ?? []) + [question, press?.ask])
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
                        drew: String? = nil, on: OrgThreadSent.On? = nil, later: (@MainActor (FollowUpOutcome) -> Void)? = nil) async -> FollowUpOutcome {
        await sendFromCard(t, to: asked?.to, sessionId: sessionId, draftKey: draftKey, text: text, images: images, pick: pick,
                           cardAt: cardAt, marksCard: marksCard, staysInPlace: staysInPlace, asMessage: asMessage, reaches: asked?.to == nil,
                           question: asked?.to == nil ? nil : asked?.id, press: asked?.press(pick), drew: drew, on: on, later: later)
    }

    /// A press of the Card view on `to`, as it goes and is kept: what `answerFromCard` and `sendFromCard` make of it. `option`: the one
    /// he pressed, with his `words`; `typed`: what stood in the field `draftKey`; `visit`: his look at the page.
    func cardWords(_ to: OrgCardTarget, _ option: OrgThread.Option?, _ words: String, typed: String, pictures: [ImagePayload], draftKey: String?, sessionId: String, visit: UUID) -> KeptWrites.Words {
        let t = to.thread, asked = to.asks?.asked, change = to.change.flatMap { id in threads?.first { $0.id == t.id }.flatMap { OrgThreadRepick.place(id, on: $0) } }
        let box = change ?? (asked == nil ? OrgKeysBelow.replyRef(to.row.box, reads: true) : asked?.to), press = asked?.press(option?.label)
        let text = (option.map { AnswerFields.optionWithWords($0.label, words) } ?? words).trimmingCharacters(in: .whitespacesAndNewlines)
        var out = sendWords(t.id, sessionId: sessionId, text, pictures: pictures, box: box, press: press, question: box == nil ? press?.ask : asked?.id,
                            typedIn: draftKey, typed: typed, asMessage: option == nil, drew: cardDrew(t, draftKey, picked: option != nil, acts: (box?.names ?? []) + [asked?.id, to.change]))
        let said = option == nil ? (words.isEmpty ? "A picture" : ComposerRefs.inline(words).body) : nil
        let on = OrgLightCard.on(to.row.box, of: t, said: said, option: option, visit: visit)
        out.card = .init(to, on: on)
        out.drawn = OrgThreadSent(text, on: t, ref: box, says: on, now: Date()).message
        return out
    }

    /// A choice pressed on a card of the chat, the same way: what `answerFromCard` makes of it. `box`: what draws its question there.
    func chosenWords(_ t: OrgThread, _ asked: OrgThreadAsked, _ option: OrgThread.Option, _ words: String, typed: String, pictures: [ImagePayload], draftKey: String?,
                     sessionId: String, cardAt: String?, box: OrgThreadBoxes.Box?) -> KeptWrites.Words {
        let press = asked.press(option.label)
        var out = sendWords(t.id, sessionId: sessionId, AnswerFields.optionWithWords(option.label, words), pictures: pictures, box: asked.to, press: press,
                            question: asked.to == nil ? press?.ask : asked.id, typedIn: draftKey, typed: typed, asMessage: false,
                            drew: cardDrew(t, draftKey, picked: true, cardAt: cardAt, acts: (asked.to?.names ?? []) + [asked.id]))
        if let box { out.card = .init(asked, of: t, on: OrgLightCard.on(box, of: t, option: option, visit: UUID())) }
        return out
    }
}
