import Foundation

/// The new look of the chat's cards: a choice waits its seconds, on disk, with Undo where it stands after an Acknowledge, as on the
/// Threads page and under the same name (`OrgHeldSend`), and a card being written keeps its head as it will be once it is saved.
extension ChatCardsModel {
    /// His choice `option` on the question of `row`, with what he typed for it. False: one on it is going still.
    func holds(_ row: TimelineCardOptions, _ choice: ChatCardFact.Choice, _ option: OrgThread.Option, _ t: OrgThread, _ asked: OrgThreadAsked, box: OrgThreadBoxes.Box?,
               cardAt: String?, _ words: String, _ images: [SelectedImage], _ draft: String?) async -> Bool {
        let acks = OrgDecisionAcks.shared, key = OrgHeldSend.pickKey(OrgDecisionAck.key(asked, on: t))
        guard acks.hold(OrgHeldSend(
            key: key, says: choice.word ?? "", node: taskId, thread: t.id, lock: row.cardKey, draft: draft, words: words, images: images, option: option,
            makes: { [self] words, typed, pictures in
                threads.chosenWords(t, asked, option, words, typed: typed, pictures: pictures, draftKey: draft, sessionId: sessionId, cardAt: cardAt, box: box)
            },
            send: { [self] w, _ in
                guard let now = asking(row.threadId, row.choice.ask)?.t else {
                    // Answered elsewhere since: an option alone has nothing left to say, his words are his again.
                    return words.isEmpty && images.isEmpty ? .elsewhere : .notSent(OrgCardTarget.gone(wrote: true))
                }
                return await answers(now, row.threadId, card: row.foldKey, choice, AnswerFields.optionWithWords(option.label, words), images, asked: asked,
                                     pick: option.label, draftKey: draft, cardAt: cardAt, drew: w.words?.drew)
            },
            became: { [self] in chose($0, row.foldKey) })) else { return false }
        notes[row.foldKey] = nil
        // With pictures it is on disk a moment later: they leave their box then.
        guard await acks.made(key) else { return false }
        if let draft { went[draft, default: 0] += 1 }
        return true
    }

    /// What its card says of how his choice went.
    func chose(_ outcome: OrgThreadsStore.FollowUpOutcome, _ card: String) {
        switch outcome {
        case .notSent(let why): notes[card] = why ?? Self.choiceRefused
        case .queued: notes[card] = Self.queued
        case .taken, .elsewhere: break
        }
    }

    /// `fact` with his choice standing on the answer that asked it, also once the thread has moved on; never on
    /// another question it asks now. Pure.
    static func picked(_ pick: ChatCardFact.Choice, on fact: ChatCardFact) -> ChatCardFact {
        var fact = fact
        for i in fact.answers.indices where fact.answers[i].words == pick.words && (fact.answers[i].choice.map { $0.ask == pick.ask } ?? true) {
            fact.answers[i].choice = pick
        }
        return fact
    }

    /// `f` with the choice he can still take back, or that is going, on its question. `asks`: what that question waits under.
    static func held(_ f: ChatCardFact, _ asks: (key: String, ask: String)?, _ picks: [String: OrgDecisionAcks.Pick], undoable: inout Set<String>) -> ChatCardFact {
        guard let asks, let pick = picks[OrgHeldSend.pickKey(asks.key)] else { return f }
        var f = f
        for i in f.answers.indices where f.answers[i].choice?.ask == asks.ask {
            f.answers[i].choice?.picked = pick.option.id
            f.answers[i].choice?.word = OrgAckStay.choseWord(pick.option.label)
            if pick.stage == .undoable { undoable.insert(TimelineCards.foldKey(f.threadId, f.answers[i].key)) }
        }
        return f
    }

    /// `fact` without the message that only says the choice its question says he took: his send, and the thread's own copy of it
    /// till the server names it on the question (`saved`, the fact without what this phone adds). Pure.
    static func saysOnce(_ fact: ChatCardFact, saved: ChatCardFact? = nil) -> ChatCardFact {
        var fact = fact
        for i in fact.answers.indices {
            guard let c = fact.answers[i].choice, c.word != nil, let label = c.options.first(where: { $0.id == c.picked })?.label else { continue }
            fact.answers[i].after.removeAll { $0.isSent && $0.isBare && $0.words == label }
            guard let was = saved?.answers.first(where: { $0.key == fact.answers[i].key }), was.choice?.picked == nil,
                  let copy = fact.answers[i].after.firstIndex(where: { $0.isBare && $0.words == label }) else { continue }
            // Only while no send of it was taken off just now: one press, one message.
            if was.after.contains(where: { $0.isSent && $0.isBare && $0.words == label }) { continue }
            fact.answers[i].after.remove(at: copy)
        }
        return fact
    }

    /// The threads a card of which was being written on this visit, each since when (`TimelineCards.writing`). `live`: those now.
    func writes(_ live: [String], _ liveText: String) -> [String: Date] {
        if liveText.isEmpty { wroteSince = nil } else if wroteSince == nil { wroteSince = AppClock.now() }
        // The server wrote the first of it a moment before it was here.
        for id in live where wrote[id] == nil { wrote[id] = (wroteSince ?? AppClock.now()).addingTimeInterval(-10) }
        return wrote
    }
}
