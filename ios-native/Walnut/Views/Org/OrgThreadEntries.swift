import Foundation

/// "The reply is the card" (experiment `threads_reply_is_card`), the phone's side. The rules ported,
/// pure, from the server's `src/core/org/thread-view.ts` (`exchangesOf`, `readAfter`, `readMsFor`,
/// `readsWhatCameBefore`, `summaryUnread`), `thread-card-entries.ts` (`cardEntriesOf`),
/// `thread-reply-view.ts` (`descriptionOf`, `splitEarlier`, `answerIsDescription`) and
/// `thread-answer-facts.ts` (`isInterim`); pinned in `OrgThreadEntriesTests`.
///
/// 2026-12-03, the user: the card's description is the answer's own words; q1, q2, q3 asked apart
/// each show their own a1, a2, a3, each to acknowledge on its own (or marked as needing him); a
/// reply is cut into parts by thread (the server does it, the phone draws the part it gets).
///
/// Every function here is a no-op for the phone until the caller passes the switch: with it off
/// `OrgThreadModel.exchanges` reads as it always did.
enum OrgThreadEntries {
    // MARK: - The switch

    static let experimentID = "threads_reply_is_card"
    /// The experiments it is in force only with (server thread-reply-view.ts REPLY_IS_CARD_NEEDS).
    static let needs = ["threads_reply_tag", "threads_one_matter"]

    /// In force as the server reads it: the experiment and each experiment it needs are on.
    static func inForce(_ isOn: (String) -> Bool) -> Bool {
        isOn(experimentID) && needs.allSatisfy(isOn)
    }

    // MARK: - When he could have read a word

    static let readCharsPerSecond = 25.0
    static let readMinMs = 2000.0

    /// How long reading `text` takes him at least, in ms (server readMsFor).
    static func readMs(_ text: String?) -> Double {
        let n = Double(text?.unicodeScalars.count ?? 0)
        return max(readMinMs, (n / readCharsPerSecond * 1000).rounded(.up))
    }

    /// His message at `hisAt` came long enough after the word written at `at` to have read it:
    /// a message seconds after a long answer, typed while it was still being written, read nothing.
    static func readAfter(at: String, text: String?, hisAt: String?) -> Bool {
        guard let hisAt, !hisAt.isEmpty else { return false }
        guard let a = WalnutTask.parseISO(at), let h = WalnutTask.parseISO(hisAt) else { return hisAt > at }
        return (h.timeIntervalSince(a) * 1000).rounded() >= readMs(text)
    }

    /// His word on its thread: not one joined only for its timing and unchecked (server readsAsReaction).
    static func readsAsReaction(_ m: OrgThreadMessage) -> Bool { m.joined != "recent" }

    /// His message says he read what came before it: a reaction, and not filed as reading nothing
    /// (server readsWhatCameBefore, read only while the switch is in force).
    static func readsWhatCameBefore(_ m: OrgThreadMessage) -> Bool {
        readsAsReaction(m) && m.readsNothing != true && !typedInBox(m)
    }

    /// Typed in one box of its card (threads_box_input): it reads that box alone, as the server
    /// filed it, never what came before it, whatever the switches (server typedInBox). Pure.
    static func typedInBox(_ m: OrgThreadMessage) -> Bool { m.inBox == true || m.re != nil }

    /// The answer is holding words from a line still at work, not the result (server isInterim).
    static func isInterim(_ x: OrgThreadModel.Exchange) -> Bool { x.answer?.interim == true }

    /// Holding words shorter than this many characters (trimmed) only say someone is on it (server
    /// thread-answer-facts.ts BARE_HOLD_MAX, measured on his data).
    static let bareHoldMax = 120

    static func bareHold(_ text: String?) -> Bool {
        (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count < bareHoldMax
    }

    /// Words of the node at all: anything but blank (server hasNodeWords). "On it." counts. Pure.
    static func hasNodeWords(_ text: String?) -> Bool {
        !(text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Words he can read (threads_holding_ack in force, `OrgHoldingAck`): a result, or holding words
    /// with any words of the node, a hand-off's row with words of its own too (2026-12-08, the one
    /// rule: a box with a reply of any kind has its Acknowledge). Off: a result only (server
    /// readableWords). Pure but for the switch.
    static func readableWords(_ a: OrgThreadMessage.Answer?) -> Bool {
        guard let a else { return false }
        return a.interim != true || (OrgHoldingAck.inForce && hasNodeWords(a.text))
    }

    /// The answer has words for him to read (server answerForHim). In force: a reply's part, or
    /// holding words of any writer, with words (readableWords). Off: a reply's part only, never a row
    /// that says it was handed on, holding words only when they say more than that someone is on it.
    /// Pure but for the switch.
    static func answerForHim(_ a: OrgThreadMessage.Answer?) -> Bool {
        guard let a else { return false }
        if OrgHoldingAck.inForce { return (a.part == true || a.interim == true) && readableWords(a) }
        guard a.part == true, a.handedTo == nil else { return false }
        return a.interim != true || !bareHold(a.text)
    }

    /// A message he wrote himself, not one an agent wrote in his place (server personsReply).
    static func personsReply(_ m: OrgThreadMessage) -> Bool {
        guard let by = m.delivery?.by, !by.isEmpty else { return true }
        return by == "human"
    }

    /// The exchange holds a reply for him he has not read, whatever the thread's state (server
    /// unreadReplyOf): what keeps a working or waiting card in his sight (`group` "read", `stands`).
    static func unreadReplyOf(_ x: OrgThreadModel.Exchange) -> Bool {
        !x.known && answerForHim(x.answer) && x.messages.contains { $0.via != "letter" && personsReply($0) }
    }

    // MARK: - Exchanges

    /// The server's current `exchangesOf`: an exchange is known (context, not news) when a later
    /// message of his read it after he could (`readAfter`), he acknowledged this answer (`readAt`),
    /// his Acknowledge or close came after it, or the node's known mark covers it.
    static func exchanges(_ t: OrgThread) -> [OrgThreadModel.Exchange] {
        var out: [OrgThreadModel.Exchange] = []
        let m = t.messages
        let knownThrough = t.known.flatMap { k in m.firstIndex { $0.id == k.through } } ?? -1
        let ackedByHim = t.closed?.by == "human"
        let reacted = t.reactedAt.flatMap { $0.isEmpty ? nil : $0 }
        if let o = t.opener {
            let read = o.isHis || ackedByHim
                || (t.ackedAt.map { $0 >= o.at } ?? false)
                || t.entriesRead?.opener == o.at
                || readAfter(at: o.at, text: o.text, hisAt: reacted)
                || m.contains { readsWhatCameBefore($0) && readAfter(at: o.at, text: o.text, hisAt: $0.at) }
            out.append(.init(n: 0, messages: [], answer: nil, opener: o, known: read))
        }
        var n = 1
        var i = 0
        while i < m.count {
            let first = m[i]
            var j = i + 1
            while j < m.count && sameAnswer(first.answer, m[j].answer) && (first.answer != nil || OrgThreadItems.together(m[i..<j], m[j])) { j += 1 }
            if let answer = first.answer {
                // A message whose reply was not found, sent before the same reply covered a later one, was covered by it too.
                var k = j
                while k < m.count && m[k].answer == nil && m[k].at < answer.at {
                    if k + 1 < m.count, sameAnswer(answer, m[k + 1].answer) { j = k + 2 }
                    k += 1
                }
                while j < m.count && sameAnswer(answer, m[j].answer) { j += 1 }
            }
            let messages = Array(m[i..<j])
            let answer = first.answer
            var isKnown = false
            if let answer {
                // On this card since: what he did here before a merge brought it never read it (server joinedCardAt).
                let joined = first.mergedAt ?? ""
                let later = m[j...].contains { readsWhatCameBefore($0) && $0.at > joined && readAfter(at: answer.at, text: answer.text, hisAt: $0.at) }
                // His own Acknowledge of this answer (`ack_answer`) marks its message read.
                let read = messages.contains { ($0.readAt.map { !$0.isEmpty && $0 >= seenFrom(answer) }) ?? false }
                let marked = reacted == nil && !m.contains { !($0.readAt ?? "").isEmpty } && knownThrough >= i
                    && (t.known?.at.map { $0 >= seenFrom(answer) } ?? true) && (joined.isEmpty || (t.known?.at ?? "") > joined)
                // His Acknowledge covers every answer given before it.
                let beforeAck = t.ackedAt.map { $0 >= answer.at && $0 > joined } ?? false
                // Holding words or a hand-off row the node's later result replaced: history (holdReplaced).
                // Holding words filed before threads_holding_ack came on: read (heldBeforeSwitch); every
                // later one is read by exactly the rules above, as an answer is.
                let passed = answer.interim == true && OrgHoldingAck.inForce && OrgHoldingAck.heldBefore(answer)
                // Holding words with real words (heldForHisAct): read only by his own act on their box,
                // its read mark, his Acknowledge or close of the card; never by a later message of his
                // elsewhere (`later`) nor the node's known mark (`marked`).
                isKnown = OrgHoldingAck.heldForHisAct(answer)
                    ? read || ackedByHim || beforeAck || holdReplaced(t, first)
                    : later || read || ackedByHim || marked || beforeAck || holdReplaced(t, first) || passed
            }
            out.append(.init(n: n, messages: messages, answer: answer, opener: nil, known: isKnown))
            n += messages.count
            i = j
        }
        return out
    }

    /// When he could first see the words: the later of their time and their filing time (server
    /// thread-view.ts seenFrom). A read mark or a known mark reads them only from then on.
    static func seenFrom(_ a: OrgThreadMessage.Answer) -> String {
        if let filed = a.filedAt, filed > a.at { return filed }
        return a.at
    }

    static func sameAnswer(_ a: OrgThreadMessage.Answer?, _ b: OrgThreadMessage.Answer?) -> Bool {
        guard let a, let b else { return a == nil && b == nil }
        return a.at == b.at && a.text == b.text
    }

    /// His messages the node's check of a join has not cleared yet are not on the card (server cardMessages).
    static func cardMessages(_ t: OrgThread, now: Date) -> [OrgThreadMessage] {
        let waits = { (m: OrgThreadMessage) -> Bool in
            guard m.joined == "recent" else { return false }
            guard let at = WalnutTask.parseISO(m.at) else { return true }
            // A join the node has not checked within a day shows as his words (server JOIN_CHECK_MS).
            return at.addingTimeInterval(24 * 3600) >= now
        }
        return t.messages.contains(where: waits) ? t.messages.filter { !waits($0) } : t.messages
    }

    // MARK: - The description

    /// Words with every run of white space as one space: how a description and an answer are compared.
    static func flat(_ s: String) -> String {
        s.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// FNV-1a over UTF-16 units, 8 hex digits: the digest `replyKey` carries (server replyKeyOf).
    static func replyKeyOf(_ reply: String?) -> String {
        var h: UInt32 = 0x811c9dc5
        for u in (reply ?? "").utf16 { h = (h ^ UInt32(u)) &* 0x01000193 }
        let hex = String(h, radix: 16)
        return String(repeating: "0", count: max(0, 8 - hex.count)) + hex
    }

    /// `replyWhole` and `replyEarlier` were written beside the `reply` it holds now.
    static func besideReply(_ t: OrgThread) -> Bool {
        guard let key = t.replyKey, !key.isEmpty else { return false }
        return key == replyKeyOf(t.reply)
    }

    /// The card's description whole: the part kept whole when it was written beside this `reply`,
    /// else `reply` (server descriptionOf). A list read leaves `replyWhole` out (`answer_max`).
    static func descriptionOf(_ t: OrgThread) -> String {
        let whole = t.replyWhole.flatMap { besideReply(t) ? $0 : nil }
        return (whole ?? t.reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The description is the head of a long one (a reply's part, two results a merge kept whole) the list read left whole out of (`replyWhole`), so the
    /// card reads the thread whole once (`OrgThreadsStore.loadWhole`).
    static func descriptionCut(_ t: OrgThread) -> Bool {
        t.replyWhole == nil
            && (t.reply?.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix("\u{2026}") ?? false)
    }

    /// The earlier note a part keeps, when written beside this `reply` (server earlierNoteOf).
    static func earlierNote(_ t: OrgThread) -> String? {
        guard let note = t.replyEarlier?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty, besideReply(t) else { return nil }
        return note
    }

    private static let earlierLabels = ["**Earlier on this card:**", "**\u{8FD9}\u{5F20}\u{5361}\u{4E4B}\u{524D}\u{FF1A}**"]

    /// A summary as its own words and the earlier note the older writers wrote into its end (server splitEarlier).
    static func splitEarlier(_ summary: String) -> (head: String, note: String?) {
        let labels = earlierLabels.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")
        let head = "\\n\\n(?:\(labels)) "
        guard let re = try? NSRegularExpression(pattern: "\(head)[\\s\\S]*$"),
              let hit = re.firstMatch(in: summary, range: NSRange(summary.startIndex..., in: summary)),
              let r = Range(hit.range, in: summary) else { return (summary.trimmingCharacters(in: .whitespacesAndNewlines), nil) }
        var note = String(summary[r])
        if let heads = try? NSRegularExpression(pattern: head) {
            note = heads.stringByReplacingMatches(in: note, range: NSRange(note.startIndex..., in: note), withTemplate: "\n\n")
        }
        note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return (String(summary[..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines), note.isEmpty ? nil : note)
    }

    /// The answer is the description: the same words, or the reply the description is a part of.
    /// `clipped`: the list read cut the answer to its head (`answer_max`, ending in an ellipsis), so
    /// it is the description when the description begins with that head. Without this the phone drew
    /// one reply twice, the cut answer and the node's update in full (2026-12-05, the user: "the
    /// same thing in two places").
    static func answerIsDescription(_ answer: String?, _ description: String, isReply: Bool, clipped: Bool = false) -> Bool {
        guard let answer else { return false }
        // The earlier note a write carried into the description's end is no part of its words.
        let a = flat(answer), d = flat(splitEarlier(description).head)
        guard !d.isEmpty else { return false }
        if a == d || (isReply && a.contains(d)) { return true }
        guard clipped else { return false }
        let head = flat(String(a.hasSuffix("\u{2026}") ? a.dropLast() : Substring(a)))
        // By code points, as the server cuts: a cut inside a grapheme (an accent, an emoji's join) still matches.
        return head.unicodeScalars.count >= min(d.unicodeScalars.count, clippedHeadMin) && d.unicodeScalars.starts(with: head.unicodeScalars)
    }

    /// The shortest cut head that may name a description (a few words could begin many).
    static let clippedHeadMin = 24

    /// The exchange's answer matches the description, cut or whole. A cut head names the description
    /// only for an answer he has not read or a reply's own part (holding words the reply's part
    /// repeats): a read answer that a newer summary merely begins with is no host, so that summary
    /// stays news on the card.
    static func answerIsDescription(_ x: OrgThreadModel.Exchange, _ description: String, isReply: Bool) -> Bool {
        guard let a = x.answer else { return false }
        let cutHead = a.clipped == true && (!x.known || (isReply && a.part == true))
        return answerIsDescription(a.text, description, isReply: isReply, clipped: cutHead)
    }

    /// When the node last wrote the description (server summaryAt: `replyAt`; an older one with no
    /// mark has no time here).
    static func describedAt(_ t: OrgThread) -> String? { summaryAt(t) }

    /// His last reaction on the thread (server threadReactionAt).
    static func reactionAt(_ t: OrgThread) -> String {
        t.messages.reduce(t.reactedAt ?? "") { last, m in readsWhatCameBefore(m) && m.at > last ? m.at : last }
    }

    /// When a merge put the summary on this card, "" for one written here (server summaryJoinedAt).
    static func summaryJoinedAt(_ t: OrgThread) -> String {
        t.replyJoined.flatMap { $0.key == replyKeyOf(t.reply) ? $0.at : nil } ?? ""
    }

    /// The note under the summary holds only words he had read before a merge put it there (server noteSeen).
    static func noteSeen(_ t: OrgThread) -> Bool {
        guard let mark = t.seenNote, !mark.isEmpty else { return false }
        return mark == replyKeyOf(t.reply)
    }

    /// A merge put a result he has not read under this summary, and he has not read it since (server joinedNoteUnread).
    static func joinedNoteUnread(_ t: OrgThread) -> Bool {
        let joined = summaryJoinedAt(t)
        guard !joined.isEmpty, !noteSeen(t), let note = carriedNoteText(t), let at = describedAt(t),
              t.entriesRead?.description != at else { return false }
        let last = reactionAt(t)
        if last > joined, readAfter(at: joined, text: note, hisAt: last) { return false }
        if t.known?.by == "human", let k = t.known?.at, k > joined { return false }
        return true
    }

    /// Its summary is a status line's, written after he acknowledged its result with no word of his
    /// since: the node's routine words, never news for him (server lineWordsSinceAck). The line wrote
    /// it while `lineReplyAt` equals `replyAt`; before that mark existed, a line moved its state after the ack.
    static func lineWordsSinceAck(_ t: OrgThread) -> Bool {
        guard let acked = t.ackedAt, t.ackedResult != false, let replyAt = t.replyAt, replyAt > acked else { return false }
        // A merge brought them here since: a result of another card, no routine words about this one's.
        if summaryJoinedAt(t) > acked { return false }
        if t.messages.contains(where: { $0.at > acked && readsAsReaction($0) }) { return false }
        if let line = t.lineReplyAt { return line == replyAt }
        return t.lineState.map { $0 >= acked } ?? false
    }

    /// The description is newer than what he read of it: his reaction after he could read it, or
    /// his own Acknowledge, and not a status line's routine words since his Acknowledge (server summaryUnread).
    static func descriptionUnread(_ t: OrgThread) -> Bool {
        // One reply is one thing: a summary that is an answer there (its host) is read when that answer
        // is, and holding words are never news. His own reads only: an agent's known mark reads no summary.
        if t.reply_of != nil || mayHaveHost(t) {
            var his = t
            if let k = t.known, k.by != "human" { his.known = nil }
            // Unless a merge put another card's result under it: that is read by its own Acknowledge.
            if let host = hostOf(his, exchanges(his)) { return (!host.known && !isInterim(host)) || joinedNoteUnread(t) }
        }
        // A summary no answer holds (the node's own update) is read only by him: its own Acknowledge,
        // a whole-card press or his reaction after it; reading a later answer never reads it.
        let reply = (t.reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !reply.isEmpty, let summary = describedAt(t) else { return false }
        // He acknowledged this description on its own (its box): read while it is still the one of that time.
        if t.entriesRead?.description == summary { return false }
        // What he did here before a merge brought it never read it (server summaryJoinedAt).
        let joined = summaryJoinedAt(t)
        let last = reactionAt(t)
        let reaction = last > joined ? last : ""
        let reacted = readAfter(at: summary, text: summaryReadText(t), hisAt: reaction) ? reaction : ""
        var read = reacted
        if t.known?.by == "human", let at = t.known?.at, !at.isEmpty, at > joined, at > reacted { read = at }
        return summary > read && (t.replyAt != nil || (t.known == nil && t.reactedAt == nil)) && !lineWordsSinceAck(t)
    }

    /// The grey line under the title: the server's `latest` while it is not older than the description.
    static func latestLine(_ t: OrgThread) -> String? {
        guard let own = t.latest?.trimmingCharacters(in: .whitespacesAndNewlines), !own.isEmpty else { return nil }
        if let at = t.latest_at, let d = describedAt(t), at < d { return nil }
        return own
    }

    // MARK: - Entries

    /// One thing the card draws whole, oldest first.
    struct Entry: Equatable, Identifiable {
        /// The raw value of a node entry is how `ack_answers` names it ("opener", "description").
        enum Kind: String, Equatable { case exchange, opener, description }
        struct Previous: Equatable { let text: String; let at: String }
        /// Stable within the card: its first message's id, `opener`, or `description`.
        let key: String
        let kind: Kind
        let exchange: OrgThreadModel.Exchange?
        /// The words drawn whole.
        let text: String
        /// When they were written.
        let at: String
        /// The words are the stored description (a part of a reply, or a summary), not the answer as filed.
        var described = false
        /// The result the description replaced before he saw it, folded under the entry.
        var earlier: String? = nil
        /// A result a merge brought under the description, not its own words: never the decision (server `joined`).
        var joined = false
        /// The description older than this answer, the newest drawn: what the card said before it.
        var previous: Previous? = nil
        /// The message to acknowledge this entry by (`ack_answer`); none on a node entry.
        var ackId: String? = nil
        var id: String { key }
    }

    /// What the card draws: the unread entries, and his messages whose answer is only holding words.
    struct Body: Equatable {
        var entries: [Entry] = []
        var holding: [OrgThreadModel.Exchange] = []
        var isEmpty: Bool { entries.isEmpty && holding.isEmpty }
    }

    /// The card's body with the switch on (server cardView with `reply`, cardEntriesOf). Pure.
    static func body(_ t: OrgThread, shared: Set<String>, now: Date) -> Body {
        var shown = t
        shown.messages = cardMessages(t, now: now)
        let xs = exchanges(shown)
        return Body(entries: entries(shown, exchanges: xs, shared: shared), holding: xs.filter { heldOpen(shown, $0) })
    }

    static func entries(_ t: OrgThread, exchanges xs: [OrgThreadModel.Exchange], shared: Set<String>) -> [Entry] {
        let isReply = t.replyIs == "reply"
        let (description, inlineNote) = splitEarlier(descriptionOf(t))
        // The exchange whose answer the description is, under any message of his (hostOf: the server's `reply_of`).
        let host = description.isEmpty ? nil : hostOf(t, xs, shared: shared, sharedToo: true)
        var out: [Entry] = []
        for e in xs {
            if e.known || (e.answer == nil && e.opener == nil) || isInterim(e) { continue }
            // A first post that is the summary carries it (`described`): the description draws no entry of its own.
            if let o = e.opener { out.append(Entry(key: "opener", kind: .opener, exchange: e, text: o.text, at: o.at, described: host?.id == e.id)); continue }
            guard let answer = e.answer else { continue }
            let isHost = host.map { $0.id == e.id } ?? false
            // A whole reply that spoke for another thread too: never this card's words, unless the description is its part.
            if !isHost && e.messages.contains(where: { shared.contains($0.id) }) { continue }
            let part = isHost && flat(answer.text) != flat(description)
            out.append(Entry(key: e.messages.first?.id ?? "n\(e.n)", kind: .exchange, exchange: e,
                             text: part ? description : answer.text.trimmingCharacters(in: .whitespacesAndNewlines),
                             at: answer.at, described: part, ackId: e.messages.last?.id))
        }
        // A description no exchange answered (a thread_update's summary), while unread: its own entry
        // when newer than every answer drawn; older, the newest answer's previous summary.
        let at = describedAt(t)
        // A result a merge brought, where the description is an answer's or the decision's box: an entry of its own.
        let joined = (host != nil || t.state == "needs") && joinedNoteUnread(t) ? carriedNoteText(t) : nil
        if let joined {
            var e = Entry(key: "description", kind: .description, exchange: nil, text: joined, at: at ?? "")
            e.joined = true
            out.append(e)
        } else if !description.isEmpty, host == nil, descriptionUnread(t) {
            let newestIdx = out.indices.filter { out[$0].kind == .exchange }.max { out[$0].at < out[$1].at }
            if let i = newestIdx, let at, at < out[i].at {
                out[i].previous = .init(text: description, at: at)
            } else {
                out.append(Entry(key: "description", kind: .description, exchange: nil, text: description, at: at ?? "", described: true))
            }
        }
        // The earlier note goes with the description's entry, unless an entry already says it.
        let note = (descriptionUnread(t) ? earlierNote(t) : nil) ?? inlineNote
        if let note, joined == nil, !out.contains(where: { answerIsDescription($0.text, note, isReply: true) }) {
            let owner = out.firstIndex { $0.kind == .description || ($0.exchange != nil && host != nil && $0.exchange?.id == host?.id) }
                ?? out.firstIndex { $0.previous != nil }
            if let owner { out[owner].earlier = note }
        }
        // Oldest first; an entry with no time keeps its place.
        return out.enumerated().sorted { a, b in
            if !a.element.at.isEmpty, !b.element.at.isEmpty, a.element.at != b.element.at { return a.element.at < b.element.at }
            return a.offset < b.offset
        }.map(\.element)
    }

    // MARK: - Acknowledge

    /// Each entry has its own Acknowledge on an open card unless the card's own key reads it alone:
    /// several entries, a decision waiting on him, a question on holding words beside it, or a card
    /// still at work (no Acknowledge of its own) (web thread-card-actions.ts entryAcks).
    static func ackEach(_ t: OrgThread, entries: Int, holding: Int) -> Bool {
        t.closed == nil && (entries > 1 || t.state == "needs" || holding > 0 || !OrgThreadTriage.showsAcknowledge(t))
    }

    /// This entry shows its own Acknowledge: a message to name, and not the node's words a decision
    /// waits on (answered by its choices, not acknowledged).
    static func entryAcknowledges(_ e: Entry, thread t: OrgThread, entries: Int, holding: Int) -> Bool {
        ackEach(t, entries: entries, holding: holding) && e.ackId != nil && !(t.state == "needs" && e.described)
    }

    /// His message on holding words with words for him he has not read has its own Acknowledge: it
    /// reads those words, the question still waits (web thread-reply-entries.tsx holdAckOf).
    static func holdAcknowledges(_ h: OrgThreadModel.Exchange, thread t: OrgThread, entries: Int, holding: Int) -> Bool {
        ackEach(t, entries: entries, holding: holding) && unreadReplyOf(h) && h.messages.last != nil
    }

    /// How many Acknowledges the card's entries and holding rows draw.
    static func ackKeys(_ b: Body, thread t: OrgThread) -> Int {
        let n = b.entries.count, k = b.holding.count
        return b.holding.filter { holdAcknowledges($0, thread: t, entries: n, holding: k) }.count
            + b.entries.filter { entryAcknowledges($0, thread: t, entries: n, holding: k) }.count
    }

    /// The edit that reads those holding words (`ack_answers`, as of their own time).
    static func holdAckEdit(_ h: OrgThreadModel.Exchange) -> OrgThreadEdit? {
        guard let id = h.messages.last?.id, let at = h.answer?.at else { return nil }
        return .ackHeld(id: id, at: at)
    }

    /// The edit that reads this entry: its answer's time as the card drew it.
    static func ackEdit(_ e: Entry) -> OrgThreadEdit? {
        e.ackId.map { .ackAnswer(id: $0, at: e.at) }
    }

    /// What he saw of an entry, for `ack_answers`: his message it answers, else the node entry's
    /// kind, and the time the card drew (web thread-reply-entries.tsx ackSeenOfEntry).
    static func seen(_ e: Entry) -> OrgThreadAckSeen {
        OrgThreadAckSeen(id: e.ackId ?? e.kind.rawValue, at: e.at)
    }

    /// The card's own Acknowledge key: what it sends and its words.
    struct CardAck: Equatable {
        let edit: OrgThreadEdit
        /// The entries it reads at once; more than one reads "Acknowledge all · N".
        let count: Int
        var label: String { count > 1 ? "Acknowledge all \u{00B7} \(count)" : "Acknowledge" }
    }

    /// What the card's own Acknowledge sends (web OrgThreads.tsx ackPatch): with a question of his on
    /// holding words, the answers drawn (so the card stays, the question owed), or no key when none is
    /// his message's; with a question of his that has no answer yet (`owes`, owesHim), every entry
    /// drawn, or no key when none is drawn (the server keeps the card and refuses a close with nothing
    /// to read); else every entry drawn when there are several ("Acknowledge all · N"), or the card's
    /// close. `body`: the card's entries with threads_reply_is_card in force, nil with it off (the
    /// close, as before).
    static func cardAck(_ body: Body?, owes: Bool = false) -> CardAck? {
        let entries = body?.entries ?? []
        if !(body?.holding ?? []).isEmpty {
            guard entries.contains(where: { $0.ackId != nil }) else { return nil }
            return CardAck(edit: .ackAnswers(entries.map(seen)), count: entries.count)
        }
        if owes { return entries.isEmpty ? nil : CardAck(edit: .ackAnswers(entries.map(seen)), count: entries.count) }
        if entries.count > 1 { return CardAck(edit: .ackAnswers(entries.map(seen)), count: entries.count) }
        return CardAck(edit: .acknowledge, count: entries.count)
    }

    /// The card still owes him an answer: a question of his on holding words, or with none yet, as the
    /// card draws its messages (server owesHim of cardView). Pure.
    static func owesHim(_ t: OrgThread, now: Date) -> Bool {
        !owed(t, now: now).isEmpty
    }

    /// His questions the card still owes an answer to, as it draws them (server cardView `asks`).
    static func owed(_ t: OrgThread, now: Date) -> [OrgThreadModel.Exchange] {
        var shown = t
        shown.messages = cardMessages(t, now: now)
        return OrgThreadBoxes.asks(shown, exchanges: exchanges(shown))
    }

    /// The thread the moment he reads one answer, before the server answers: that message reads as
    /// read now, and a card with nothing left to read closes as acknowledged (the server's rule).
    /// `keptForReply`: the server listed it for him only for a reply he had not read (`group` "read" on a
    /// card that is not answered), so with nothing left to read it goes back with the work in progress.
    static func afterAckAnswer(_ t: OrgThread, id: String, at: String, now: String, held: Bool = false, keptForReply: Bool = false) -> OrgThread {
        afterAckAnswers(t, seen: [OrgThreadAckSeen(id: id, at: at)], now: now, held: held, keptForReply: keptForReply)
    }

    /// The same for several answers at once ("Acknowledge all", `ack_answers`; server ackAnswersOn):
    /// each named message reads as read now; the node's own entries he saw are read only by the
    /// card closing, when every entry left is one of them as he saw it.
    /// `seen` read on `t` and nothing else: no close, no state (the first half of
    /// `afterAckAnswers`). `read`: anything was named there. Pure.
    static func readingAcks(_ t: OrgThread, seen: [OrgThreadAckSeen], now: String, held: Bool = false) -> (thread: OrgThread, read: Bool) {
        var t = t
        var marked = false
        for s in seen {
            guard let i = t.messages.firstIndex(where: { $0.id == s.id }) else { continue }
            let answerAt = t.messages[i].answer.map(seenFrom) ?? s.at
            // Holding words read as of when he could first see them (seenFrom), never the tap's: the
            // result that replaces them is unread again (server ackAnswerOn markAt), whichever press read them.
            let interim = t.messages[i].answer?.interim == true
            t.messages[i].readAt = held || interim ? answerAt : max(now, answerAt)
            marked = true
        }
        let nodeSeen = nodeAcks(seen)
        guard marked || !nodeSeen.isEmpty else { return (t, false) }
        // Named alone (a boxed card's box), each node entry is read on its own (server nodeEntriesAck).
        if !marked, nodeSeen.count == seen.count {
            var read = t.entriesRead ?? .init()
            for s in nodeSeen {
                if s.id == Entry.Kind.opener.rawValue { read.opener = s.at } else { read.description = s.at }
            }
            t.entriesRead = read
        }
        return (t, true)
    }

    private static func nodeAcks(_ seen: [OrgThreadAckSeen]) -> [OrgThreadAckSeen] {
        seen.filter { $0.id == Entry.Kind.opener.rawValue || $0.id == Entry.Kind.description.rawValue }
    }

    /// What is left for him to read on `t` once `seen` is read (server cardView entries). Pure.
    static func leftToRead(_ t: OrgThread, seen: [OrgThreadAckSeen], now: String) -> Body {
        let nodeSeen = nodeAcks(seen)
        var left = body(t, shared: [], now: WalnutTask.parseISO(now) ?? Date())
        left.entries.removeAll { e in e.kind != .exchange && nodeSeen.contains { $0.id == e.kind.rawValue && $0.at == e.at } }
        return left
    }

    static func afterAckAnswers(_ t: OrgThread, seen: [OrgThreadAckSeen], now: String, held: Bool = false, keptForReply: Bool = false) -> OrgThread {
        let reading = readingAcks(t, seen: seen, now: now, held: held)
        guard reading.read else { return t }
        var t = reading.thread
        let left = leftToRead(t, seen: seen, now: now)
        let nothingToRead = left.entries.isEmpty && !left.holding.contains(where: unreadReplyOf)
        // A press never closes a card that still waits on a message of his with no answer (server M4).
        let owesHim = owesHim(t, now: WalnutTask.parseISO(now) ?? Date())
        if t.state == "answered", t.closed == nil, left.isEmpty, !owesHim {
            t.closed = .init(how: "acked", at: now, by: "human")
            t.changedAt = now
            t.updatedAt = now
            t.shown = false
            t.counted = false
        } else if OrgHoldingAck.inForce, t.closed == nil, nothingToRead, owesHim,
                  let next = OrgHoldingAck.owedState(t, now: WalnutTask.parseISO(now) ?? Date()), next != t.state {
            // Read, the question still owed: Waiting when every owed question went to another task,
            // Working when an answered card owes one the node is on, in the same write (server ackOwedState).
            t.state = next
            t.updatedAt = now
            t.shown = false
            t.counted = false
        } else if t.state == "answered", t.closed == nil, nothingToRead, owesHim {
            // Nothing left to read but a question of his the node owes (on holding words, or with no
            // answer at all): it stays open, back to working in the same write (server ackLeavesOwed).
            t.state = "working"
            t.updatedAt = now
            t.shown = false
            t.counted = false
        } else if keptForReply, t.state == "working" || t.state == "pending", t.closed == nil, nothingToRead {
            // Kept in his sight only for the reply he just read: back with the work in progress.
            t.shown = false
            t.counted = false
        }
        return t
    }
}
