import Foundation

/// A thread card as a stack of boxes, one per follow-up of his (experiment `threads_card_boxes`),
/// the phone's side of the web's `thread-card-boxes-model.ts`. Since 2026-12-05 a follow-up's box
/// holds only its question and the answer to it, boxes are acknowledged separately, and the card
/// shows everything at once, with no To follow up part and no scrolling inside it. Pure: the
/// drawing (`OrgThreadBoxStack`) reads only this.
///
///   answer    an unread answer to his messages: its own Acknowledge
///   holding   his messages on holding words ("still looking"): no Acknowledge, "No answer yet";
///             threads_holding_ack in force (`OrgHoldingAck`), words he can read there he has not
///             read: their own Acknowledge, "Still working" or "Still waiting" with their time
///   waiting   his messages with no answer yet: "No answer yet", no Acknowledge
///   update    the node's own news that answers no question of his, with its own Acknowledge
///   opener    the node's first post on a thread it opened, with its own Acknowledge while unread
///   decision  on a card waiting on his decision: the first box, its question
///
/// Open boxes are oldest first. Behind one "Earlier · N" row goes what he already read and his
/// messages that wait for nothing (a plain "ok, thanks"): nothing there is his to acknowledge.
///
/// The summary a newer one replaced (`history`, the node's earlier update) is never a part of a box
/// (2026-12-05, one reply is one thing, point 7). The earlier note a write carried is never a box of
/// its own, read or not (2026-12-06, one thing is one box): it is one entry behind Earlier, marked
/// `unread` while its summary is (that summary's Acknowledge reads both), and the Earlier row carries
/// the unread dot. An older summary under a newer answer he has not read keeps its own box with its
/// own Acknowledge (an update and an answer are two things).
enum OrgThreadBoxes {
    /// The key of the box of the question a card asks, whichever question that is.
    static let decisionKey = "decision"
    static let experimentID = "threads_card_boxes"

    /// In force as the web reads it: the switch and "the reply is the card" (web OrgThreads.tsx `boxed`).
    static func inForce(_ isOn: (String) -> Bool) -> Bool {
        isOn(experimentID) && OrgThreadEntries.inForce(isOn)
    }

    enum Kind: String, CaseIterable, Equatable { case answer, holding, waiting, update, opener, decision }

    struct Box: Equatable, Identifiable {
        /// Stable within the card: its first message's id, `opener`, `description` or `decision`.
        let key: String
        var kind: Kind
        /// His words, each drawn as the chat's own bubble; none on a box of the node's own words.
        var messages: [OrgThreadMessage]
        /// Those of them that are only the option he picked: kept for every status and count, not drawn (`drawn`).
        var picked: Set<String> = []
        /// The answer (or the node's words), whole; nil while no answer came.
        var text: String?
        /// The question those words are of, by the message's own record: it stands also once he answered it.
        var question: String?
        /// Why it asks him no more, where nothing on this card says so (`OrgThreadReply.voidWhy`): a line under those words.
        var over: String?
        /// When those words were written; his message's time on a box with no answer.
        let at: String
        /// When he asked (his first message's time); nil on a node box.
        var asked: String?
        /// What its Acknowledge reads (`ack_answers`' item); nil: no Acknowledge on this box.
        var ack: OrgThreadAckSeen?
        /// Holding words for him he has not read: marked seen once the box was on his screen.
        var seen: OrgThreadAckSeen?
        /// The tasks a reply handed his request to.
        var handedTo: [String]?
        /// The node's earlier update: a summary a newer one replaced (`Input.history`).
        var history = false
        /// On the carried earlier note's entry: the time of the summary it sits under ("before <time>").
        var before: String?
        /// Behind Earlier, words he has not read (the carried earlier note while its summary is unread).
        var unread = false
        /// One reply that spoke for this and another thread (an Earlier box only).
        var shared = false
        /// The answer it draws, for where its links open.
        var answer: OrgThreadMessage.Answer?
        /// The words came cut by the list read (an answer's `clipped`, or the summary's head alone): the card reads its thread whole.
        var cut = false
        /// A box of his that still waits as he is told (`OrgThreadEntries.toldWaits`); false: the server
        /// marked it answered past, so its time line is its time alone (web CardBox.waits).
        var waits = true
        /// The status of the one message it draws, and what a reply on it names (`OrgThreadItems`); nil
        /// from a server that reads no reply by its own id.
        var status: String?
        var named: Named?
        /// What he did on it where that was no plain Acknowledge, and when it comes back once put aside.
        var did: OrgStatusWords.Did?
        var snoozedUntil: String?
        /// Its last words are not on the thread as read yet (`OrgThreadSent`), and how far they got. Nil: every
        /// word of it is.
        var sending: OrgThreadSent.Stage?
        var id: String { key }
        /// What its row is drawn under: his question that took over the row of his send keeps that one, answered
        /// too, so the Reply he types in it is the same field.
        var drawnId: String { messages.first?.drawnAs ?? key }

        static func == (a: Box, b: Box) -> Bool {
            a.key == b.key && a.kind == b.kind && a.messages == b.messages && a.text == b.text && a.question == b.question && a.over == b.over && a.at == b.at
                && a.asked == b.asked && a.ack == b.ack && a.seen == b.seen && a.handedTo == b.handedTo
                && a.history == b.history && a.before == b.before && a.unread == b.unread
                && a.shared == b.shared && a.answer == b.answer && a.cut == b.cut && a.waits == b.waits
                && a.status == b.status && a.named == b.named && a.did == b.did && a.snoozedUntil == b.snoozedUntil && a.sending == b.sending
        }
    }

    struct Boxes: Equatable {
        var decision: Box? = nil
        var open: [Box] = []
        var earlier: [Box] = []
        /// The list read cut an answer of the card while an update is drawn: the two may be one reply
        /// a cut head could not tell apart, so the card reads its thread whole to match them.
        var clippedBesideUpdate = false
        /// They are the thread's list, each Acknowledge naming one reply (`OrgThreadItems`).
        var byReply = false
        var isEmpty: Bool { decision == nil && open.isEmpty && earlier.isEmpty }
        /// Some box carries its own Acknowledge (the card then draws no card-wide one).
        var hasAck: Bool { decision?.ack != nil || open.contains { $0.ack != nil } }
        /// How many entries behind Earlier he has not read (the count behind the Earlier row's dot).
        var earlierNew: Int { earlier.filter(\.unread).count }
        /// A box's words came cut by the list read.
        var anyCut: Bool { ([decision].compactMap { $0 } + open + earlier).contains { $0.cut } }
    }

    // MARK: - What still asks the node (server thread-view.ts cardView `asks`)

    /// When a message reached the thread it is in (server reachedAt).
    static func reachedAt(_ m: OrgThreadMessage) -> String {
        if let a = m.arrivedAt, a > m.at { return a }
        return m.at
    }

    /// When he sent his newest message that has an answer of its own (holding words are none), "" when
    /// none: a message of his sent after it with no answer still waits for its own. By his messages' own
    /// times, never their place in the thread (one filed later with a past time) nor an answer's time (a
    /// question queued while the turn ran was sent before that turn's answer to the one before it).
    /// Server thread-answer-facts.ts answeredUpTo. Pure.
    static func answeredUpTo(_ t: OrgThread) -> String {
        t.messages.reduce("") { up, m in m.answer != nil && !OrgThreadEntries.heldOpen(t, m) && m.at > up ? m.at : up }
    }

    /// When the node's summary was written, as a reply: its words, its time, by the node, not him; ""
    /// when none (server replyStanding `summaryRepliedAt`). Pure.
    static func summaryRepliedAt(_ t: OrgThread) -> String {
        let words = (t.reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, let s = t.replyAt, t.reply_by != "human" else { return "" }
        return s
    }

    /// His messages still asking the node for an answer: on holding words, or with none yet, sent after
    /// his newest answered one and reaching the thread after the node's summary, of which one asks an
    /// answer (not a plain "ok, thanks", not a letter's). Server thread-view.ts cardView `asks`. Pure.
    static func asks(_ t: OrgThread, exchanges xs: [OrgThreadModel.Exchange]) -> [OrgThreadModel.Exchange] {
        let upTo = answeredUpTo(t), since = summaryRepliedAt(t)
        let waiting = xs.filter { x in
            OrgThreadEntries.heldOpen(t, x)
                || (x.answer == nil && x.opener == nil && x.messages.contains { $0.at > upTo && reachedAt($0) > since })
        }
        return waiting.filter { $0.answer != nil || $0.messages.contains(where: asksAnswer) }
    }

    /// His message asks an answer: not one of a letter, not a plain reaction (server asksAnswer), nor his Acknowledge of a decision.
    static func asksAnswer(_ m: OrgThreadMessage) -> Bool {
        m.via != "letter" && !OrgPlainReaction.reads(m.text) && !OrgDecisionAck.reads(m.text)
    }

    // MARK: - The boxes

    private static func keyOf(_ x: OrgThreadModel.Exchange) -> String {
        x.messages.first?.id ?? (x.opener != nil ? "opener" : "n\(x.n)")
    }

    private static func cut(_ a: OrgThreadMessage.Answer?) -> Bool { a?.clipped == true }

    /// An exchange of his messages as a box. `open`: among the open boxes of an open card: a real
    /// answer he has not read gets its Acknowledge, and holding words for him he has not read
    /// (unreadReplyOf) are marked seen once read, or with threads_holding_ack in force
    /// (`OrgHoldingAck`) get their own Acknowledge, as an answer does (web plainBox).
    private static func plainBox(_ x: OrgThreadModel.Exchange, shared: Bool, open: Bool, waits: Bool = true) -> Box {
        let asked = x.messages.first?.at ?? ""
        if let o = x.opener {
            return Box(key: "opener", kind: .opener, messages: [], text: o.text, at: o.at)
        }
        let ans = x.answer
        let kind: Kind = ans == nil ? .waiting : OrgThreadEntries.isInterim(x) ? .holding : .answer
        let id = x.messages.last?.id
        var b = Box(key: keyOf(x), kind: kind, messages: x.messages, text: ans?.text.trimmingCharacters(in: .whitespacesAndNewlines),
                    at: ans?.at ?? asked, asked: asked)
        let heldForHim = open && kind == .holding && ans != nil && OrgThreadEntries.unreadReplyOf(x)
        let heldAck = heldForHim && OrgHoldingAck.inForce
        if open, kind == .answer || heldAck, let ans, let id { b.ack = OrgThreadAckSeen(id: id, at: ans.at) }
        if heldForHim, !heldAck, let ans { b.seen = OrgThreadAckSeen(id: id ?? keyOf(x), at: ans.at) }
        if let h = ans?.handedTo, !h.isEmpty { b.handedTo = h }
        b.shared = shared
        b.answer = ans
        b.cut = cut(ans)
        b.waits = waits || kind == .answer
        return b
    }

    /// A box's time line (web boxFootOf), the ONE place it is decided for every kind: a box of his
    /// still waiting says so with when he asked, except, with threads_holding_ack in force, a box with
    /// any words of the node or a hand-off: there "Still working" or "Still waiting" (the card waits,
    /// `state` pending, or the row handed it on to no known task) with their time, and the time alone
    /// under a hand-off's "Waiting for the result from" line (`handedTo`). A box of his that no longer
    /// waits (`waits` false: the server marked it answered past) says none of these: its time alone,
    /// and so does one with words of the node that draws its status word (`word`).
    /// Every other box: its time, else "before" the summary it sits under. Pure but for the switch.
    static let noAnswerWords = "No answer yet"

    static func foot(_ b: Box, earlier: Bool, state: String?, word: Bool = false, clock: (String) -> String) -> String {
        let waits = !earlier && (b.kind == .waiting || b.kind == .holding) && b.waits
        // In force: "No answer yet" only where no words of the node are (web boxFootOf hasNodeWords).
        if waits, b.kind == .holding, let held = b.answer, OrgHoldingAck.inForce,
           OrgThreadEntries.hasNodeWords(held.text) || !(b.handedTo ?? []).isEmpty {
            if word || !(b.handedTo ?? []).isEmpty { return clock(b.at) }
            return "\(state == "pending" || held.handedTo != nil ? "Still waiting" : "Still working") \u{00B7} \(clock(b.at))"
        }
        if waits { return "\(noAnswerWords) \u{00B7} \(clock(b.asked ?? b.at))" }
        // The carried earlier note has no time of its own: when it was, before the summary it sits under.
        if b.at.isEmpty, let before = b.before { return "before \(clock(before))" }
        return clock(b.at)
    }

    /// A cut answer that is the stored description reads the description whole.
    private static func whole(_ b: Box, _ wholeOf: [String: String]) -> Box {
        guard b.cut, let w = wholeOf[b.key] else { return b }
        var out = b
        out.text = w
        out.cut = false
        return out
    }

    /// Oldest first; a box with no time keeps its place.
    private static func byTime(_ xs: [Box]) -> [Box] {
        xs.enumerated().sorted { a, b in
            if !a.element.at.isEmpty, !b.element.at.isEmpty, a.element.at != b.element.at { return a.element.at < b.element.at }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// A summary newer words replaced (the web's EarlierUpdate).
    struct EarlierUpdate: Equatable {
        let key: String
        let text: String
        var at: String? = nil
        /// Its own Acknowledge (an older summary under a newer answer: the description's).
        var ack: OrgThreadAckSeen? = nil
        /// The key of the box it is drawn directly before while open.
        var before: String? = nil
        /// The carried note while its summary is unread: behind Earlier, drawn unread.
        var unread = false
        /// The time of the summary it sits under.
        var under: String? = nil
    }

    /// The key of the carried earlier note's entry behind Earlier.
    static let noteKey = "earlier-note"

    struct Input {
        var exchanges: [OrgThreadModel.Exchange]
        var entries: [OrgThreadEntries.Entry]
        var waiting: [OrgThreadModel.Exchange]
        var shared: Set<String>
        var decision: Bool
        var decisionText: (text: String, at: String?)?
        var readUpdate: (text: String, at: String)?
        var closed: Bool
        /// An answer the list read cut that is the stored description: its words whole, by box key,
        /// so the question's single box reads the reply whole, never cut.
        var wholeOf: [String: String] = [:]
        /// The node's earlier updates (`historyOf`).
        var history: [EarlierUpdate] = []
        /// An exchange of his still waits as he is told (`toldWaits`); left out, every one does.
        var toldWaits: ((OrgThreadModel.Exchange) -> Bool)? = nil
    }

    /// The card's boxes (web cardBoxesOf). Pure.
    static func boxes(_ x: Input) -> Boxes {
        var open: [Box] = []
        var drawn = Set<String>()
        var decision: Box? = nil
        let skip = x.decision ? x.decisionText?.text.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        for e in x.entries {
            if e.kind == .exchange, let ex = e.exchange {
                drawn.insert(keyOf(ex))
                // The node's reply that asks his decision: that box is the decision, answered by its choices.
                let asks = x.decision && (e.described || (skip.map { OrgThreadEntries.flat(e.text) == OrgThreadEntries.flat($0) } ?? false))
                var b = Box(key: e.key, kind: asks ? .decision : .answer, messages: ex.messages, text: e.text, at: e.at,
                            asked: ex.messages.first?.at ?? e.at)
                if !asks, !x.closed, let id = e.ackId { b.ack = OrgThreadAckSeen(id: id, at: e.at) }
                if let h = ex.answer?.handedTo, !h.isEmpty { b.handedTo = h }
                b.answer = ex.answer
                b.cut = cut(ex.answer) && !e.described
                if asks && decision == nil { decision = b } else { open.append(b) }
                continue
            }
            if e.kind == .opener {
                drawn.insert("opener")
                // On a decision card, a first post that is its question is the decision box (samewords).
                if x.decision && decision == nil && e.described {
                    decision = Box(key: decisionKey, kind: .decision, messages: [], text: e.text, at: e.at)
                    continue
                }
                var b = Box(key: "opener", kind: .opener, messages: [], text: e.text, at: e.at)
                if !x.closed { b.ack = OrgThreadAckSeen(id: "opener", at: e.at) }
                open.append(b)
                continue
            }
            // The node's own news, no question of his: an update; on a decision card, the question (never a result a merge brought).
            if x.decision && decision == nil && !e.joined {
                decision = Box(key: decisionKey, kind: .decision, messages: [], text: e.text, at: e.at)
                continue
            }
            var b = Box(key: "description", kind: .update, messages: [], text: e.text, at: e.at)
            if !x.closed { b.ack = OrgThreadAckSeen(id: "description", at: e.at) }
            open.append(b)
        }
        for w in x.waiting {
            let k = keyOf(w)
            guard !drawn.contains(k) else { continue }
            drawn.insert(k)
            // A question still waiting has no Acknowledge; holding words for him are marked seen once
            // read, or with threads_holding_ack in force keep their own Acknowledge.
            var b = plainBox(w, shared: false, open: !x.closed, waits: x.toldWaits?(w) ?? true)
            if b.kind == .answer { b.ack = nil }
            open.append(whole(b, x.wholeOf))
        }
        if x.decision && decision == nil {
            let d = x.decisionText
            let words = d?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            decision = Box(key: decisionKey, kind: .decision, messages: [], text: words.isEmpty ? nil : words, at: d?.at ?? "")
        }
        var earlier: [Box] = []
        for ex in x.exchanges {
            guard !drawn.contains(keyOf(ex)) else { continue }
            if ex.opener == nil && ex.messages.isEmpty { continue }
            let shared = ex.messages.contains { x.shared.contains($0.id) }
            // An answer he has not read stays a box of its own; what he read, and his messages that
            // wait for nothing, go behind Earlier.
            let waits = x.toldWaits?(ex) ?? true
            if !ex.known && ex.answer != nil { open.append(whole(plainBox(ex, shared: shared, open: !x.closed, waits: waits), x.wholeOf)) }
            else if ex.known || ex.opener == nil { earlier.append(whole(plainBox(ex, shared: shared, open: false, waits: waits), x.wholeOf)) }
        }
        if let u = x.readUpdate, !u.text.isEmpty, !x.decision {
            earlier.append(Box(key: "description", kind: .update, messages: [], text: u.text, at: u.at))
        }
        // The node's earlier updates: one with its own Acknowledge, an open box before what replaced it;
        // every other one history after the folded exchanges, oldest first (one with no time last).
        let updates = x.history.filter { u in
            let w = u.text.trimmingCharacters(in: .whitespacesAndNewlines)
            return !w.isEmpty && w != skip
        }.enumerated().sorted { a, b in
            switch (a.element.at, b.element.at) {
            case let (l?, r?) where l != r: return l < r
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.offset < b.offset
            }
        }.map(\.element)
        func box(_ h: EarlierUpdate, _ ack: OrgThreadAckSeen?) -> Box {
            var b = Box(key: h.key, kind: .update, messages: [], text: h.text.trimmingCharacters(in: .whitespacesAndNewlines), at: h.at ?? "")
            b.ack = ack
            b.history = true
            b.before = h.under
            b.unread = h.unread
            return b
        }
        var opened = byTime(open)
        var folded: [EarlierUpdate] = []
        for h in updates {
            guard h.ack != nil else { folded.append(h); continue }
            // Before what replaced it: the box it names, else by its time, else first.
            let i = h.before.flatMap { k in opened.firstIndex { $0.key == k } }
            let b = box(h, x.closed ? nil : h.ack)
            if let i { opened.insert(b, at: i) } else if h.at != nil { opened = byTime(opened + [b]) } else { opened.insert(b, at: 0) }
        }
        return Boxes(decision: decision, open: opened, earlier: byTime(earlier) + folded.map { box($0, nil) })
    }

    /// The node's earlier updates (the web's historyOf): an older summary he has not read under a newer
    /// answer (an entry's `previous`: its own Acknowledge reads the description), and the earlier note a
    /// write carried with the summary (`carriedNoteText`), unless an answer or the summary there says it
    /// already. The note has no read state of its own and is never an open box: it is history behind
    /// Earlier, `unread` while the summary is (the summary's box, whose Acknowledge reads both), never on
    /// a closed card (nothing there to acknowledge it with). Pure.
    static func historyOf(_ t: OrgThread, entries: [OrgThreadEntries.Entry], exchanges xs: [OrgThreadModel.Exchange]) -> [EarlierUpdate] {
        var out: [EarlierUpdate] = []
        for e in entries {
            guard let p = e.previous, !p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            out.append(EarlierUpdate(key: "previous:\(e.key)", text: p.text.trimmingCharacters(in: .whitespacesAndNewlines), at: p.at,
                                     ack: OrgThreadAckSeen(id: "description", at: p.at), before: e.key))
        }
        // A result a merge brought that is an entry of its own is that box.
        guard !entries.contains(where: \.joined), let note = OrgThreadEntries.carriedNoteText(t) else { return out }
        let said = [OrgThreadEntries.splitEarlier(OrgThreadEntries.descriptionOf(t)).head, t.opener?.text] + xs.map { $0.answer?.text } + out.map(\.text)
        if said.contains(where: { $0.map { saysNote($0, note) } ?? false }) { return out }
        out.append(EarlierUpdate(key: noteKey, text: note, unread: OrgThreadEntries.descriptionUnread(t) && t.closed == nil && !OrgThreadEntries.noteSeen(t)
                                     && t.entriesRead?.description != OrgThreadEntries.summaryAt(t),
                                 under: OrgThreadEntries.summaryAt(t)))
        return out
    }

    /// A note this long or longer, inside other words, is said by them (the web's SAID_MIN).
    static let saidMin = 40

    /// Other words say the note already: the same words, or words that hold a note long enough to be
    /// the same thing (a short "Done." inside a longer answer is not it). Pure.
    static func saysNote(_ s: String, _ note: String) -> Bool {
        let n = String(OrgThreadEntries.flat(note).replacingOccurrences(of: "\u{2026}$", with: "", options: .regularExpression)
            .reversed().drop(while: \.isWhitespace).reversed())
        let f = OrgThreadEntries.flat(s)
        // In UTF-16 units, as the web counts a string's length.
        return f == n || (n.utf16.count >= saidMin && f.contains(n))
    }

    /// The card's boxes from the thread as the phone holds it (web boxesOfCard). `decision`: it
    /// waits on his decision. `bodyless`: a card whose body is its acknowledgement or the task that
    /// asks it (known, asked in a task): nothing open, its words behind Earlier (web `boxCard`).
    /// `byReply`: the server reads one reply by its name, so the boxes are the thread's list. `sent`: what he
    /// sent here; what the thread as read does not hold yet is its newest. Pure.
    static func of(_ t: OrgThread, shared: Set<String>, decision: Bool, now: Date, bodyless: Bool = false, byReply: Bool = false,
                   sent: [OrgThreadSent] = [], aside: Bool = false, unlisted: Bool = false) -> Boxes {
        OrgThreadsPerf.count(.boxes)
        let sending = sent.filter { $0.filed == nil }
        if byReply, let list = OrgThreadItems.boxes(t, decides: decision, bodyless: bodyless, question: OrgThreadEntries.descriptionOf(t), sending: sending, aside: aside, unlisted: unlisted) {
            return decision && !bodyless ? withoutRepeats(list, title: t.title, question: t.ask) : list
        }
        var shown = t
        shown.messages = OrgThreadEntries.cardMessages(t, now: now)
        let xs = OrgThreadEntries.exchanges(shown)
        let entries = bodyless ? [] : OrgThreadEntries.entries(shown, exchanges: xs, shared: shared)
        let stored = OrgThreadEntries.splitEarlier(OrgThreadEntries.descriptionOf(shown)).head
        let at = OrgThreadEntries.describedAt(shown)
        let isReply = shown.replyIs == "reply"
        // The answer the description is, by the one rule: then it is that answer's box, never an update of its own.
        let host = stored.isEmpty ? nil : OrgThreadEntries.hostOf(shown, xs)
        let readUpdate: (text: String, at: String)? = !stored.isEmpty && host == nil && !OrgThreadEntries.descriptionUnread(shown)
            ? at.map { (stored, $0) } : nil
        // On a decision card its question: the stored description, else the node's newest answer whole
        // (the card's own words, web card.summary.whole), so that answer is the decision box.
        let newest = xs.last { $0.answer != nil && !OrgThreadEntries.isInterim($0) }?.answer
        let decisionText: (text: String, at: String?)? = !stored.isEmpty ? (stored, at)
            : newest.map { ($0.text.trimmingCharacters(in: .whitespacesAndNewlines), $0.at) }
        // A cut answer whose head is the stored description: the box draws the description whole.
        var wholeOf: [String: String] = [:]
        if !stored.isEmpty {
            for x in xs where cut(x.answer) && OrgThreadEntries.answerIsDescription(x, stored, isReply: isReply) {
                wholeOf[keyOf(x)] = stored
            }
        }
        var out = boxes(Input(exchanges: xs, entries: entries, waiting: bodyless ? [] : asks(shown, exchanges: xs), shared: shared,
                              decision: decision && !bodyless, decisionText: decisionText, readUpdate: readUpdate, closed: t.closed != nil,
                              wholeOf: wholeOf, history: historyOf(shown, entries: entries, exchanges: xs),
                              toldWaits: { ex in ex.messages.contains { OrgThreadEntries.toldWaits(t, $0) } }))
        if OrgThreadEntries.descriptionCut(shown) {
            func asking(_ b: Box) -> Box { var b = b; b.cut = b.cut || b.text == stored; return b }
            out.decision = out.decision.map(asking)
            out.open = out.open.map(asking)
            out.earlier = out.earlier.map(asking)
        }
        out.open += OrgThreadItems.waiting([], sending, on: t)
        out.clippedBesideUpdate = out.open.contains { $0.kind == .update } && xs.contains { cut($0.answer) }
        return decision && !bodyless ? withoutRepeats(out, title: t.title, question: t.ask) : out
    }

    /// A decision's boxes without the node's words that only say it again: a first post or an update that
    /// is the card's title or its question (server withoutRepeats). They are the decision's own words, read
    /// by his answer. An update that tells what a question asks ("Rain stopped." under "Rain stopped?") is
    /// an answer and stays, as does one whose Acknowledge also reads the unread note behind Earlier. Pure.
    static func withoutRepeats(_ b: Boxes, title: String, question: String?) -> Boxes {
        let said = [title, question ?? ""].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        let noted = b.earlier.contains { $0.key == noteKey && $0.unread }
        func again(_ x: Box) -> Bool {
            guard x.messages.isEmpty, x.named?.asksToo != true, x.kind == .opener || (x.kind == .update && !noted), let text = x.text, !words(text).isEmpty else { return false }
            let same = said.filter { words($0) == words(text) }
            let tells = x.kind == .update && ".!\u{3002}\u{FF01}".contains(text.trimmingCharacters(in: .whitespacesAndNewlines).suffix(1))
            return !same.isEmpty && !(tells && same.contains { $0.hasSuffix("?") || $0.hasSuffix("\u{FF1F}") })
        }
        var out = b
        out.open.removeAll(where: again)
        out.earlier.removeAll(where: again)
        return out
    }

    /// The decision's question for its box, unless the title or the box's own words say it already: the same
    /// words, or every word of it that carries meaning in the title (web ownQuestionOf, questionSaysTitle). Pure.
    static func ownQuestion(_ ask: String?, title: String, words text: String?) -> String? {
        let q = (ask ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words(q).isEmpty, ![title, text ?? ""].contains(where: { words($0).contains(words(q)) }) else { return nil }
        func meaning(_ s: String) -> Set<String> {
            Set(s.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)).subtracting(commonWords)
        }
        let asked = meaning(q)
        return asked.count > 1 && asked.isSubset(of: meaning(title)) ? nil : q
    }
    private static let commonWords: Set<String> = [
        "a", "an", "the", "to", "of", "for", "in", "on", "is", "are", "do", "does", "we", "i", "you", "it", "should", "would",
        "which", "what", "one", "this", "that", "with", "and", "or",
    ]

    /// Words as they are compared for saying the same (server sameWords): no case, no end marks.
    private static func words(_ s: String) -> String {
        let ends = CharacterSet(charactersIn: ".,;:!?\u{3002}\u{FF01}\u{FF1F}\u{FF1A}\u{FF1B}\u{FF0C}").union(.whitespacesAndNewlines)
        var f = Substring(OrgThreadEntries.flat(s).lowercased())
        while let c = f.unicodeScalars.last, ends.contains(c) { f.unicodeScalars.removeLast() }
        return String(f)
    }

    /// The edit a box's own Acknowledge sends (`ack_answers`, one item, as the box drew it).
    static func ackEdit(_ b: Box) -> OrgThreadEdit? { b.ack.map { .ackAnswers([$0]) } }

    /// The edit that marks holding words seen (their read mark only; the question still waits).
    static func seenEdit(_ b: Box) -> OrgThreadEdit? { b.seen.map { .ackHeld(id: $0.id, at: $0.at) } }
}
