import Foundation

/// "One reply is one thing" (2026-12-05, the user; threads_reply_is_card), the phone's twin of the
/// server's rules: which answer the stored summary is (`summaryHost`, sent as `reply_of`), when held
/// words are history (`holdReplaced`), and the earlier note a write carried with the summary
/// (`carriedNote`, `drawnSummary`). Ported from `src/core/org/thread-reply-view.ts` and
/// `thread-answer-facts.ts`; both sides run `tests/fixtures/thread-one-thing/cases.json`
/// (`OrgThreadOneThingParityTests` here, `tests/core/org/thread-one-thing-parity.test.ts` there).
extension OrgThreadEntries {
    // MARK: - When the summary was written

    /// When the node wrote the summary (server summaryAt): its `replyAt`, else, written by the node,
    /// the thread's last change; none for no summary.
    static func summaryAt(_ t: OrgThread) -> String? {
        guard !(t.reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        if let at = t.replyAt { return at }
        guard let by = t.by, by != "human" else { return nil }
        return t.updatedAt
    }

    // MARK: - Held words the node's result replaced

    /// His messages sent this close together are one request typed in several (server SAME_REQUEST_MS).
    static let sameRequestSeconds: TimeInterval = 120

    /// Holding words (or a hand-off row) under `m` that the node's own result for the same request
    /// replaced: the thread is answered, a real answer came after them under a message of his sent
    /// within `sameRequestSeconds` of one they answer, he read that result, and the node's own line said
    /// answered after he read it. History, never what keeps his question waiting (server holdReplaced). Pure.
    static func holdReplaced(_ t: OrgThread, _ m: OrgThreadMessage?) -> Bool {
        // The server's word first (it reads the request records the phone never sees); the rule
        // below only for an older server that does not send it.
        if m?.hold_replaced == true { return true }
        guard let a = m?.answer, !a.at.isEmpty, t.state == "answered", let line = t.lineState, !line.isEmpty else { return false }
        guard a.interim == true || a.handedTo != nil else { return false }
        let held = t.messages.filter { $0.answer?.at == a.at && $0.answer?.text == a.text && !$0.at.isEmpty }.compactMap { WalnutTask.parseISO($0.at) }
        func sameRequest(_ at: String) -> Bool {
            guard let d = WalnutTask.parseISO(at) else { return false }
            return held.contains { abs(d.timeIntervalSince($0)) <= sameRequestSeconds }
        }
        let results = t.messages.compactMap { o -> String? in
            guard let r = o.answer, !r.at.isEmpty, r.interim != true, r.handedTo == nil, r.at > a.at, sameRequest(o.at) else { return nil }
            return r.at
        }
        guard let resultAt = results.max(),
              let readAt = t.messages.compactMap({ $0.readAt }).filter({ $0 >= resultAt }).max(), !readAt.isEmpty else { return false }
        return line > readAt
    }

    /// `m` holds only holding words the node still owes an answer to (server heldOpen). Pure.
    static func heldOpen(_ t: OrgThread, _ m: OrgThreadMessage) -> Bool {
        m.answer?.interim == true && !holdReplaced(t, m)
    }

    /// His message still waits for its answer as the record holds it: none under it, or only holding
    /// words (server waitsForAnswer). Pure.
    static func waitsForAnswer(_ t: OrgThread, _ m: OrgThreadMessage) -> Bool {
        m.answer == nil || heldOpen(t, m)
    }

    /// His message still waits as he is TOLD (server still-waits.ts toldWaits): as the record holds it,
    /// unless the server marked it answered past (`result_since`). The phone never judges that from
    /// its own copy of the thread, which can be a window of it; an older server sends no mark and the
    /// record's reading stands. Only what a box's time line and a holding row say read it. Pure.
    static func toldWaits(_ t: OrgThread, _ m: OrgThreadMessage) -> Bool {
        m.result_since != true && waitsForAnswer(t, m)
    }

    /// The exchange's question still waits on holding words (server heldOpen of its first message). Pure.
    static func heldOpen(_ t: OrgThread, _ x: OrgThreadModel.Exchange) -> Bool {
        isInterim(x) && !holdReplaced(t, x.messages.first)
    }

    // MARK: - The answer the summary is

    /// How far apart a summary and the answer it is may be written (server HOST_MS).
    static let hostSeconds: TimeInterval = 60

    /// Some answer, or the node's first post, was written with the summary, so it may have a host
    /// (server mayHaveHost). Pure.
    static func mayHaveHost(_ t: OrgThread) -> Bool {
        guard let at = summaryAt(t), let when = WalnutTask.parseISO(at) else { return false }
        if let o = t.opener, let w = WalnutTask.parseISO(o.at), abs(w.timeIntervalSince(when)) <= hostSeconds { return true }
        return t.messages.contains { m in
            guard let a = m.answer, let w = WalnutTask.parseISO(a.at) else { return false }
            return abs(w.timeIntervalSince(when)) <= hostSeconds
        }
    }

    /// The exchange whose answer the stored summary is, the newest such under any message of his,
    /// written within `hostSeconds` of it (server summaryHost). A cut answer (an older server's list
    /// read) names it by its head, as `answerIsDescription` reads one. The node's first post is a
    /// host too when its very words are the summary (2026-12-06, samewords: a decision card whose
    /// first post is its question): no reply's part, no cut head. Pure.
    static func summaryHost(_ t: OrgThread, _ xs: [OrgThreadModel.Exchange], shared: Set<String> = [], sharedToo: Bool = false) -> OrgThreadModel.Exchange? {
        let stored = splitEarlier(descriptionOf(t)).head
        guard !stored.isEmpty, let at = summaryAt(t), let when = WalnutTask.parseISO(at) else { return nil }
        let isReply = t.replyIs == "reply"
        for x in xs.reversed() {
            if let o = x.opener, x.answer == nil {
                guard let w = WalnutTask.parseISO(o.at), abs(w.timeIntervalSince(when)) <= hostSeconds else { continue }
                if answerIsDescription(o.text, stored, isReply: false) { return x }
                continue
            }
            guard let a = x.answer, !a.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            if !sharedToo && x.messages.contains(where: { shared.contains($0.id) }) { continue }
            guard let w = WalnutTask.parseISO(a.at), abs(w.timeIntervalSince(when)) <= hostSeconds else { continue }
            if answerIsDescription(x, stored, isReply: isReply) { return x }
        }
        return nil
    }

    /// The summary's host: the exchange the server names (`reply_of`, judged on the whole texts),
    /// else, from a server that sends none, the same rule here. Pure.
    static func hostOf(_ t: OrgThread, _ xs: [OrgThreadModel.Exchange], shared: Set<String> = [], sharedToo: Bool = true) -> OrgThreadModel.Exchange? {
        // The exchange that holds that message (its first one on the server's card; a message the card
        // leaves out, such as a join not checked yet, may come before it here).
        if let id = t.reply_of, !id.isEmpty { return xs.first { $0.messages.contains { $0.id == id } } }
        return summaryHost(t, xs, shared: shared, sharedToo: sharedToo)
    }

    // MARK: - The earlier note a write carried

    /// The summary as its own words and the earlier note a write carried into its end; where the thread
    /// keeps the note beside it, a label whose words are not that note is the node's own quote and stays
    /// its words (server carriedNote). Pure.
    static func carriedNote(_ t: OrgThread) -> (head: String, note: String?) {
        let split = splitEarlier(t.reply ?? "")
        guard let note = split.note else { return split }
        let kept = earlierNote(t)
        let cut = String(flat(note).replacingOccurrences(of: "\u{2026}$", with: "", options: .regularExpression)
            .reversed().drop(while: \.isWhitespace).reversed())
        let writers = kept.map { flat($0).hasPrefix(cut) || cut.hasPrefix(flat($0)) } ?? true
        return writers ? split : ((t.reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines), nil)
    }

    /// The words his reaction must have had time to read for the summary to read as read (server
    /// summaryReadText): the summary above the note when a merge marked the note as one he had read
    /// (`seenNote` names this very `reply`); else the summary and its earlier note joined as the
    /// writer joins them, the same text whether the note came inside `reply` (as stored) or beside
    /// it in `replyEarlier` (as a client is sent it); else `reply` as is. Pure.
    static func summaryReadText(_ t: OrgThread) -> String {
        let (head, note) = carriedNote(t)
        if let mark = t.seenNote, !mark.isEmpty, mark == replyKeyOf(t.reply) { return head }
        if let kept = earlierNote(t) ?? note, !kept.isEmpty, !head.isEmpty { return joinedNote(head, kept) }
        return t.reply ?? ""
    }

    /// `head` with `note` under it, as the writer joins them: a blank line, the label in the card's
    /// language, the note (server joinedNote). Pure.
    static func joinedNote(_ head: String, _ note: String) -> String {
        "\(head)\n\n\(earlierLabel(head, note)) \(note)"
    }

    /// The earlier note's label in the card's own language: Chinese when the words hold a CJK
    /// ideograph, else English (server earlierHeadFor). Pure.
    static func earlierLabel(_ main: String, _ before: String) -> String {
        let cjk = (main + before).unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }
        return cjk ? "**\u{8FD9}\u{5F20}\u{5361}\u{4E4B}\u{524D}\u{FF1A}**" : "**Earlier on this card:**"
    }

    /// The earlier note that goes with the summary: the one kept beside it, else the one in its end
    /// (server carriedNoteText). It has no read state of its own: it is read when the summary is. What an
    /// answer or the first post on the card says is that box, never the note's too. Pure.
    static func carriedNoteText(_ t: OrgThread) -> String? {
        guard let n = (earlierNote(t) ?? carriedNote(t).note)?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty else { return nil }
        let left = unsaid(n, [t.opener?.text] + t.messages.map { $0.answer?.text })
        return left.isEmpty ? nil : left
    }

    /// `note` without each run of its paragraphs that is one of `said`, whole (server unsaidOf). A part
    /// shorter than 40 (UTF-16) stays: a short "Done." there may be another's. Pure.
    static func unsaid(_ note: String, _ said: [String?]) -> String {
        func cut(_ s: String) -> [String] {
            s.replacingOccurrences(of: "\\n[^\\S\\n]*\\n", with: "\u{0}", options: .regularExpression)
                .components(separatedBy: "\u{0}").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        }
        let all = cut(note)
        var left = all
        for s in said {
            let own = cut(s ?? "")
            guard !own.isEmpty, own.count <= left.count, own.count == left.count || flat(s!).utf16.count >= 40 else { continue }
            guard let at = (0...(left.count - own.count)).first(where: { i in own.indices.allSatisfy { flat(left[i + $0]) == flat(own[$0]) } }) else { continue }
            left.removeSubrange(at..<(at + own.count))
        }
        return left.count == all.count ? note : left.joined(separator: "\n\n")
    }

    /// The summary as a client is sent it (server drawnSummary): without the carried note, which goes
    /// in `replyEarlier`. Pure.
    static func drawnSummary(_ t: OrgThread) -> (reply: String?, replyEarlier: String?) {
        guard let reply = t.reply, !reply.isEmpty else { return (t.reply, t.replyEarlier) }
        let (head, note) = carriedNote(t)
        guard let note, !head.isEmpty else { return (t.reply, t.replyEarlier) }
        return (head, earlierNote(t) ?? note)
    }
}
