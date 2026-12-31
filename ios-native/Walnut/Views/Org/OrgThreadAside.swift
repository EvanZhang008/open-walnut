import Foundation

/// Which question of a thread holds the card's choices, and what he put aside alone: both say of one message by its id, never
/// of whatever is left on the card.
extension OrgThreadItems {
    /// The id of reply `r`: the first post's copy among its replies is the first post, whose id is `first`.
    static func idOf(_ r: OrgThreadReply, first: String?) -> String? { r.id ?? (r.from == "opener" ? first : nil) }

    /// The question whose words and choices the card of `t` holds (`ask`, `options`): THE one rule. The server names it, by the
    /// id both hold (thread-requests.ts askStands), whatever became of it: put aside, it keeps them, and one that waits beside
    /// it never gets them. Asked again under one id, the last wording is it. A decision no message holds is its own.
    ///
    /// An older server names none: the one in the card's own words, else the newest he has not handled. Nil: none of `items`. Pure.
    static func cards(_ items: [Item], _ t: OrgThread) -> Item? {
        let asks = items.filter { $0.reply?.kind == "ask" }
        let named: [Item] = items.filter { x in
            guard let r = x.reply else { return x.message == nil }
            return r.kind == "ask" && r.askId != nil && r.askId == t.askId
        }
        if let own = named.last(where: { $0.status != "acknowledged" }) ?? named.last { return own }
        // One that names another decision is not it.
        let may = asks.filter { ($0.reply?.askId == nil || t.askId == nil) && $0.status != "acknowledged" }
        return may.last { $0.reply?.ask == t.ask } ?? may.last
    }

    /// The choices reply `r` offered, as they were offered.
    static func offered(_ r: OrgThreadReply) -> [OrgThread.Option] {
        let all = r.choices?.list ?? []
        return all.isEmpty ? (r.options ?? []).map { OrgThread.Option(id: $0, label: $0) }
            : all.map { OrgThread.Option(id: $0.id ?? $0.label, label: $0.label, detail: $0.detail, recommended: $0.recommended) }
    }

    /// `t` as a card that asks one question draws it, and what his answer to that one names: the question that waits beside the
    /// card's own while that one is put aside, with its own words and choices; else as it is. Pure.
    static func asking(_ t: OrgThread) -> (OrgThread, OrgThreadAsked) {
        let own = OrgThreadAsked(id: t.askId)
        guard t.one_card == true, t.state == "needs", t.status5?.messages?.values.contains("wait") == true,
              let items = of(t), let card = cards(items, t), card.status == "wait",
              let other = items.last(where: { besides($0, card) }), let r = other.reply, let re = other.head, let name = r.name else { return (t, own) }
        return (asking(t, r), .init(id: r.askId, to: .init(re: re, at: nil, reply: name)))
    }
    /// `t` with question `r` as the one its card waits on.
    static func asking(_ t: OrgThread, _ r: OrgThreadReply) -> OrgThread {
        var t = t
        t.ask = r.ask ?? r.text
        t.askId = r.askId
        t.options = offered(r)
        t.replyAt = r.at
        return t
    }

    /// `x` waits for an answer of its own beside `card`, the question the card waits on: another decision, not an earlier
    /// wording of that one. Pure.
    static func besides(_ x: Item, _ card: Item?) -> Bool {
        guard x.decision, let r = x.reply, x.id != card?.id else { return false }
        return r.askId == nil || r.askId != card?.reply?.askId
    }

    /// Question `r` is the one the card of `t` waits on. Pure.
    static func isCards(_ r: OrgThreadReply, _ t: OrgThread) -> Bool {
        guard t.one_card == true, t.state == "needs", let items = of(t) else { return false }
        return cards(items, t)?.reply == r
    }

    /// `t` with the node's message `id` put aside until `until`, or (nil) his to read or decide again.
    static func snoozing(_ t: OrgThread, id: String, until: String?, now: String) -> OrgThread {
        var t = t
        let put = until.map { OrgThread.Snoozed(until: $0, at: now) }
        if t.opener?.id == id { t.opener?.snoozed = put }
        // The status waits for the end: `t` cannot be written while its replies are lent to `go`.
        var status: String?
        func go(_ rs: inout OrgThreadReplies?, first: String?) {
            for i in rs?.list.indices ?? 0..<0 where idOf(rs!.list[i], first: first) == id {
                rs!.list[i].snoozed = put
                status = put != nil ? "wait" : rs!.list[i].kind == "ask" ? "decide" : "read"
            }
        }
        let first = t.opener?.id
        go(&t.opener.replies, first: first)
        for i in t.messages.indices { go(&t.messages[i].replies, first: nil) }
        if let status { t.status5?.messages?[id] = status }
        return t
    }

    /// `t` with each message of `was` put aside as it is there: its status and the time it waits for are of one moment, or it
    /// waits with no time to say. Pure.
    static func aside(_ t: OrgThread, as was: OrgThread) -> OrgThread {
        let first = was.opener?.id
        var had: Set<String> = [], put: [String: OrgThread.Snoozed] = [:]
        for rs in [was.opener?.replies] + was.messages.map(\.replies) {
            for r in rs?.list ?? [] {
                guard let id = idOf(r, first: first) else { continue }
                had.insert(id)
                put[id] = r.snoozed
            }
        }
        let known = had, times = put
        func go(_ rs: inout OrgThreadReplies?) {
            for i in rs?.list.indices ?? 0..<0 {
                if let id = idOf(rs!.list[i], first: first), known.contains(id) { rs!.list[i].snoozed = times[id] }
            }
        }
        var t = t
        go(&t.opener.replies)
        for i in t.messages.indices { go(&t.messages[i].replies) }
        if t.opener?.id == first { t.opener?.snoozed = was.opener?.snoozed }
        return t
    }
}

extension Optional where Wrapped == OrgThread.Opener {
    /// The first post's replies, written through; nothing without a first post.
    var replies: OrgThreadReplies? {
        get { self?.replies }
        set { self?.replies = newValue }
    }
}
