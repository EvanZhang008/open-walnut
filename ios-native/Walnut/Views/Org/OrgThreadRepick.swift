import Foundation

/// His pick on a question, changed: another of its options is his pick for as long as the agent that asked wrote nothing on the
/// thread after it (server src/core/org/thread-repick.ts, whose rule this is). It goes as that option's words sent to the box the
/// question stands in, naming the reply that asks it; the server keeps what it was, and tells the agent both. Pure.
enum OrgThreadRepick {
    /// Where another option of the question `askId` goes, on `t`, the thread as it is (never a card drawn as at his press). Nil: his
    /// pick stands, or the server has none.
    static func place(_ askId: String?, on t: OrgThread) -> OrgThreadBoxes.Ref? {
        guard let askId, t.closed == nil else { return nil }
        var last: (re: String, reply: OrgThreadReply)?
        for (re, replies) in holders(t) {
            for r in replies where r.kind == "ask" && r.askId == askId && r.acted != nil && r.at >= last?.reply.at ?? "" { last = (re, r) }
        }
        guard let last, let name = last.reply.name, let acted = last.reply.acted, acted.how == "choice" else { return nil }
        let his = t.messages.first { $0.at == acted.at && isHis($0) }
        guard his?.via != "letter" else { return nil }
        // The question the card names is his to change though his message is not here, never one he answered on another card.
        let here = t.askId == askId && acted.there == nil
        let picked = his.map { m in acted.pick != nil || last.reply.options?.contains { m.text == $0 || m.text.hasPrefix("\($0)\n") } == true } ?? false
        guard here || (picked && t.state != "needs"), !wroteSince(acted.at, last.reply.by, on: t) else { return nil }
        return .init(re: last.re, at: nil, reply: name)
    }

    /// The agent that asked (`whose`) wrote on `t` after `at`: an answer, an update, a new question, or where it stands. What
    /// another task wrote is no act on his pick; words with no writer on them count as the agent's.
    static func wroteSince(_ at: String, _ whose: String?, on t: OrgThread) -> Bool {
        func its(_ by: String?) -> Bool {
            guard let by else { return true }
            return by != "human" && !(whose?.hasPrefix("task:") == true && by.hasPrefix("task:") && by != whose)
        }
        if let wrote = t.replyAt, wrote > at, its(t.reply_by) { return true }
        if t.by != nil, its(t.by), t.updatedAt > at { return true }
        if t.messages.contains(where: { ($0.answer?.at ?? "") > at }) { return true }
        return holders(t).contains { $0.replies.contains { ($0.filedAt ?? $0.at) > at && its($0.by) } }
    }

    /// His messages that are a pick and nothing more, on a question he picked on again: the question says which one stands, so none
    /// of them is drawn. The one a change took the place of is tied to it by the question's id, or by the reply both went to; the same
    /// words with no such tie are words of their own (server changedPicks).
    static func over(_ t: OrgThread) -> Set<String> {
        var out: Set<String> = []
        for m in t.messages {
            guard let change = m.repick else { continue }
            if bare(m, change.options.contains(m.text)) { out.insert(m.id) }
            let was = t.messages.last { x in
                x.at < m.at && bare(x, x.text == change.was) && (x.asked.map { $0 == change.askId } ?? sameReply(x, m))
            }
            if let was { out.insert(was.id) }
        }
        return out
    }

    private static func sameReply(_ a: OrgThreadMessage, _ b: OrgThreadMessage) -> Bool {
        a.re != nil && a.re == b.re && a.reReplies?.contains { b.reReplies?.contains($0) == true } == true
    }
    private static func bare(_ m: OrgThreadMessage, _ says: Bool) -> Bool { says && m.images?.isEmpty != false && isHis(m) }
    private static func isHis(_ m: OrgThreadMessage) -> Bool { m.delivery?.by == nil || m.delivery?.by == "human" }
    private static func holders(_ t: OrgThread) -> [(re: String, replies: [OrgThreadReply])] {
        [("opener", t.opener?.replies?.list ?? [])] + t.messages.map { ($0.id, $0.replies?.list ?? []) }
    }
}
