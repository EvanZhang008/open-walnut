import Foundation

/// The live card's pure half (experiment `threads_card_stream`), the phone's side of the web's
/// `web/src/components/org/card-stream-model.ts`: which thread's words a turn's messages hold so
/// far, when a turn ends, and when the stored card takes their place. No view, no stream: the
/// drawing (`OrgCardStreamLive`, `OrgThreadBoxStack`) reads only this; `OrgCardStreamTests` pins it.
///
/// Not ported: the web's lift of a thread being written to the top of the list (`nextLift`,
/// `nextLiftAt`, `LIFT_READ_MS`). It moves the list, and a card
/// that moves while it is being read loses the reader's place, so the phone keeps every card where it is.
enum OrgCardStream {
    static let experimentID = "threads_card_stream"

    /// In force as the server reads it (thread-reply-view.ts `cardStreamWith`): the switch, and the
    /// reply as the card in force too.
    static func inForce(_ isOn: (String) -> Bool) -> Bool {
        isOn(experimentID) && OrgThreadEntries.inForce(isOn)
    }

    /// One thread's words of the session's reply: `writing` while its end line has not come.
    struct LiveCard: Equatable {
        let thread: String
        let words: String
        let writing: Bool
    }

    /// The turn's cards in the order their threads first came (the web's `Map`).
    struct LiveCards: Equatable {
        private(set) var list: [LiveCard] = []
        static let none = LiveCards()
        var isEmpty: Bool { list.isEmpty }
        var count: Int { list.count }
        subscript(thread: String) -> LiveCard? { list.first { $0.thread == thread } }
        /// A thread read twice keeps its first place and takes the newer words (`Map.set`).
        mutating func put(_ c: LiveCard) {
            if let i = list.firstIndex(where: { $0.thread == c.thread }) { list[i] = c } else { list.append(c) }
        }
    }

    /// How soon a delta is read (the chat's own text flush is about this).
    static let streamReadMs = 150
    // The server's bound for a turn's card lines (src/core/org/reply-card-wait.ts), number for number.
    static let wholeCapMs = 8_000
    static let checkWaitMs = 800
    static let stopWriteWaitMs = 2 * wholeCapMs
    /// After the turn ended, the words wait for the server's write of the cards at most this long
    /// (`TURN_CARDS_WRITTEN_MS`); they go sooner, with the stored card, once it answers anew or the
    /// server says the turn's lines are written (`storedTookOver`).
    static let endWaitMs = checkWaitMs + stopWriteWaitMs + wholeCapMs

    // MARK: - The stream as the watch reads it

    /// One block of a session's stream (the web's StreamingBlock, the fields read here).
    struct Block: Equatable {
        var type: String
        var content: String
        var parentToolUseId: String? = nil
    }

    /// A session's stream as the web's cache holds it: its blocks, where the live turn began
    /// (`completedLen`), whether it still streams. The phone keeps its live turn in `OrgCardTurnFeed`.
    struct StreamState: Equatable {
        var blocks: [Block]
        var completedLen: Int
        var isStreaming: Bool
    }

    /// Main-lane text blocks from `from` on, each one message of the turn, oldest first, without the
    /// blocks the user is never shown (`unshown`). Pure.
    static func turnTexts(_ s: StreamState, from: Int, unshown: Set<Int> = []) -> [String] {
        var out: [String] = []
        for i in max(0, from)..<max(max(0, from), s.blocks.count) {
            let b = s.blocks[i]
            if b.type == "text", b.parentToolUseId == nil, !unshown.contains(i) { out.append(b.content) }
        }
        return out
    }

    /// What the live store follows of a session's turn.
    struct TurnWatch: Equatable {
        /// The live turn's first block (the stream's boundary when it began).
        var from = 0
        /// When the turn ended (ms), nil while it runs.
        var endedAt: Double? = nil
        /// This page saw the turn stream: an old turn's words never show on a mount.
        var seen = false
        /// The session's status said running since the last end.
        var ran = false
        /// Its status left running while the stream never ended (a stop, a lost process).
        var halted = false
        static let new = TurnWatch()
    }

    struct Step: Equatable {
        let w: TurnWatch
        /// The cards to put; nil: unchanged.
        let cards: LiveCards?
        let newTurn: Bool
        let ended: Bool
    }

    /// One read of the stream and the session's status (web `watchStep`): the next watch, the cards
    /// to put, whether a new turn began, and whether it just ended (then the words wait `endWaitMs`
    /// for the stored card at most). A turn ends at its result or error (the stream stops), and also
    /// when the status leaves running with the stream still open, so no "Writing" is left on a card. Pure.
    static func watchStep(_ w: TurnWatch, _ s: StreamState?, status: String?, now: Double, unshown: Set<Int> = []) -> Step {
        watchStep(w, stream: s.map { (isStreaming: $0.isStreaming, completedLen: $0.completedLen) }, status: status, now: now) { from, ended in
            s.map { liveCardsOf(turnTexts($0, from: from, unshown: unshown), ended: ended) } ?? .none
        }
    }

    /// The same step over any reader of the turn's cards (`cards(from, ended)`: the cards of the
    /// turn that began at `from`); the phone's `OrgCardTurnFeed` reads its live turn this way. Pure.
    static func watchStep(_ w: TurnWatch, stream: (isStreaming: Bool, completedLen: Int)?, status: String?, now: Double,
                          cards: (_ from: Int, _ ended: Bool) -> LiveCards) -> Step {
        var ran = w.ran, halted = w.halted
        if status == "running" { ran = true; halted = false }
        if ran, let status, status != "running" {
            ran = false
            if stream?.isStreaming == true { halted = true }
        }
        if let s = stream, s.isStreaming, !halted {
            let newTurn = w.endedAt != nil || !w.seen || s.completedLen > w.from
            let from = newTurn ? s.completedLen : w.from
            let next = TurnWatch(from: from, endedAt: nil, seen: true, ran: ran, halted: halted)
            return Step(w: next, cards: cards(from, false), newTurn: newTurn, ended: false)
        }
        var next = w
        next.ran = ran
        next.halted = halted
        if w.endedAt != nil { return Step(w: next, cards: nil, newTurn: false, ended: false) }
        // Its words read once more, nothing still being written; none for a turn this page never saw stream.
        next.endedAt = now
        return Step(w: next, cards: stream != nil && w.seen ? cards(w.from, true) : .none, newTurn: false, ended: true)
    }

    /// Each thread's words in the turn's messages, read as the server reads the turn (`CardStream`).
    /// `ended`: nothing is still being written. A thread opened with no words yet shows none. Pure.
    static func liveCardsOf(_ texts: [String], ended: Bool) -> LiveCards {
        cardsOf(CardStream.parts(texts), ended: ended)
    }

    /// The cards of a turn's parts as `CardStream` reads them. Pure.
    static func cardsOf(_ parts: [CardStream.Part], ended: Bool) -> LiveCards {
        var out = LiveCards()
        for p in parts where !p.words.isEmpty {
            out.put(LiveCard(thread: p.thread, words: p.words, writing: !p.closed && !ended))
        }
        return out
    }

    // MARK: - The stored card takes their place

    /// What the stored card answers with now: each answer under the user's messages (by message, with its
    /// time), and its description as the line's write leaves it. A new one (the turn's own write of
    /// the card) changes it; a new user message with no answer yet does not. Pure.
    static func answerSig(_ t: OrgThread) -> String {
        // JS string length: UTF-16 units.
        let desc = [t.replyAt ?? "", t.replyKey ?? "", t.latest_at ?? "", String(t.reply.map { $0.utf16.count } ?? -1)].joined(separator: ",")
        let answers = t.messages.compactMap { m in m.answer.map { "\(m.id)@\($0.at)\($0.interim == true ? "~" : "")" } }
        return ([desc] + answers).joined(separator: "|")
    }

    /// Whether the stored card has taken the live words' place: their end line came and either the
    /// card's stored answers changed since the words began (`sigAtStart`), or the server said a turn
    /// end of the session wrote its card lines since then (`readAtStart`, `readNow`: the thread's
    /// `cards_read` for the session) and this card got nothing from it, so its stored card stands. Pure.
    static func storedTookOver(writing: Bool, sigAtStart: String, sigNow: String, readAtStart: Int = 0, readNow: Int = 0) -> Bool {
        !writing && (sigNow != sigAtStart || readNow != readAtStart)
    }

    /// Whether a card shows its thread's live words. `start`: what its stored card answered with
    /// (and `cards_read`) when they first showed this turn; they show until the stored card takes
    /// their place. With none known (the card was first drawn later: in a fold, off screen), they
    /// show only while still being written in a running turn, since the stored write may already be
    /// in: a card never draws its stored answer and the same words live together. Pure.
    static func showsLive(writing: Bool, turnEnded: Bool, start: (sig: String, read: Int)?, sigNow: String, readNow: Int) -> Bool {
        guard let start else { return writing && !turnEnded }
        return !storedTookOver(writing: writing, sigAtStart: start.sig, sigNow: sigNow, readAtStart: start.read, readNow: readNow)
    }

    /// A thread's count of written turn ends for session `sid` (`cards_read`), 0 when none is known. Pure.
    static func cardsReadOf(_ t: OrgThread, sid: String?) -> Int {
        guard let sid, !sid.isEmpty else { return 0 }
        return t.cards_read?[sid] ?? 0
    }

    /// The user's message the words answer: the user's newest on the thread with no answer, or only
    /// holding words; nil when the newest is answered. Letters are skipped. Pure.
    static func answeredByLive(_ t: OrgThread) -> (m: OrgThreadMessage, n: Int)? {
        for i in t.messages.indices.reversed() {
            let m = t.messages[i]
            if m.via == "letter" { continue }
            if m.answer == nil || m.answer?.interim == true { return (m, i + 1) }
            return nil
        }
        return nil
    }

    // MARK: - Where a boxed card draws them (web thread-card-boxes-model.ts liveSlotOf)

    enum Slot: Equatable {
        /// The answer slot of the box drawn for the user's message they answer.
        case box(OrgThreadBoxes.Box)
        /// A box of their own at the end, holding the user's message only when no box on screen draws it.
        case own(key: String, messages: [OrgThreadMessage])
    }

    /// The open box whose own words the live ones cover: the user's message's, waiting or holding words only. Pure.
    static func liveBox(open: [OrgThreadBoxes.Box], his: OrgThreadMessage?) -> OrgThreadBoxes.Box? {
        guard let his else { return nil }
        return open.first { ($0.kind == .waiting || $0.kind == .holding) && $0.messages.contains { $0.id == his.id } }
    }

    /// In the open box of the user's message they answer (one waiting, or holding words only), else a box
    /// of their own, holding that message only when no box on screen (`shown`) draws it, so it is
    /// never drawn twice, and never the user's Acknowledge of a decision. Pure.
    static func liveSlot(open: [OrgThreadBoxes.Box], shown: [OrgThreadBoxes.Box], his: OrgThreadMessage?) -> Slot {
        if let box = liveBox(open: open, his: his) { return .box(box) }
        if let his, !shown.contains(where: { $0.messages.contains { $0.id == his.id } }) {
            return .own(key: his.id, messages: OrgDecisionAck.reads(his.text) ? [] : [his])
        }
        return .own(key: "live", messages: [])
    }
}
