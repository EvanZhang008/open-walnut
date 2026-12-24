import Foundation

/// THE list of a thread's messages, his and the node's as they are stored, each once, in time order,
/// and the card's boxes read off it: the phone's side of the server's `thread-status5.ts`
/// (`threadItems`) and `thread-card-boxes.ts` (`cardBoxesOf`). No words and no times are compared, and
/// each message's status is the one the server serves (`status5.messages`).
///
/// 2026-12-23, the user: "I have not read it". A card drew one answer of a message with several, and
/// its Acknowledge read them all. Here every unread one is a box with its own Acknowledge, which names
/// that one reply. Used with a server that reads one reply by its id (`capability`); an older one
/// keeps `OrgThreadBoxes.boxes`. Pure.
enum OrgThreadItems {
    /// What `GET /api/v1/status` lists when `ack_answers` takes a reply's own id.
    static let capability = "thread-ack-by-reply"

    struct Item: Equatable {
        let id: String
        let at: String
        /// His message, or the node's; neither on a decision the thread holds by reference.
        var message: OrgThreadMessage? = nil
        var reply: OrgThreadReply? = nil
        /// Where the node's message is stored: his message it is under, or `opener`.
        var head: String? = nil
        var req: Int? = nil
        var reqNode: String? = nil
        /// decide, read, wait or acknowledged.
        var status = "acknowledged"
        var decision: Bool { reply == nil ? message == nil : reply?.kind == "ask" && status == "decide" }
    }

    static func isReply(_ id: String) -> Bool { id.hasPrefix("rp-") }

    /// The list; nil when the server judged no message of it, or a reply of it has no id to name it by.
    static func of(_ t: OrgThread) -> [Item]? {
        guard let served = t.status5?.messages else { return nil }
        var out: [Item] = []
        func add(_ replies: OrgThreadReplies?, under head: String, req: Int?, node: String?) -> Bool {
            for r in replies?.list ?? [] {
                // The first post's copy among its replies is the first post: its id is on the post.
                guard let id = r.id ?? (r.from == "opener" ? t.opener?.id : nil), isReply(id) else { return false }
                out.append(Item(id: id, at: r.at, reply: r, head: head, req: req, reqNode: node,
                                status: served[id] ?? (r.acted != nil || r.onlyTells ? "acknowledged" : "read")))
            }
            return true
        }
        guard add(t.opener?.replies, under: "opener", req: t.opener?.req, node: t.opener?.reqNode) else { return nil }
        for m in t.messages {
            out.append(Item(id: m.id, at: m.at, message: m))
            guard add(m.replies, under: m.id, req: m.req, node: m.reqNode) else { return nil }
        }
        if let held = served[OrgAckStay.decisionBox] {
            out.append(Item(id: OrgAckStay.decisionBox, at: t.replyAt ?? out.last?.at ?? t.createdAt, status: held))
        }
        return out.enumerated().sorted { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }.map(\.element)
    }

    // MARK: - The boxes

    /// The card's boxes (server cardBoxesOf): one per message of the node, with his lines right before
    /// it; his lines nothing came after are a box of their own. Open: every one he has not read, the
    /// decision, and the newest; the older ones he read are behind Earlier. Nil: `of` has no list.
    /// `decides`: the card asks him its decision. `bodyless`: its body is its acknowledgement or the
    /// task that asks it, so only what he has not read is open. `question`: the words of a decision
    /// held by reference.
    static func boxes(_ t: OrgThread, decides: Bool, bodyless: Bool = false, question: String? = nil) -> OrgThreadBoxes.Boxes? {
        guard let items = of(t) else { return nil }
        let closed = t.closed != nil
        let node = items.filter { $0.message == nil }
        let newest = node.last?.id, newestWords = node.last { $0.reply?.onlyTells != true }?.id
        var out = OrgThreadBoxes.Boxes(byReply: true)
        var his: [OrgThreadMessage] = []
        for x in items {
            if let m = x.message { his.append(m); continue }
            let working = x.reply?.onlyTells == true
            // Progress says nothing for him, and his question still waits for what comes after it.
            let lines = working && x.id != newest ? [] : said(&his, before: x)
            let unread = !closed && (x.status == "read" || x.status == "wait")
            var b = OrgThreadBoxes.Box(key: lines.first?.id ?? x.id, kind: kind(x.reply), messages: lines,
                                       text: x.reply?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? question, at: x.at, asked: lines.first?.at)
            b.status = closed ? "acknowledged" : x.status
            if b.status == "acknowledged" { b.did = did(x.reply, in: t) }
            if b.status == "wait" { b.snoozedUntil = (x.reply?.snoozed ?? (x.reply?.from == "opener" ? t.opener?.snoozed : nil))?.until }
            b.named = .init(re: x.head ?? "description", reply: x.reply?.name)
            b.answer = x.reply.map { .init(text: $0.text, at: $0.at, sid: $0.sid, host: $0.host, interim: working ? true : nil, handedTo: $0.handedTo) }
            b.handedTo = x.reply?.handedTo.flatMap { $0.isEmpty ? nil : $0 }
            b.waits = !working || (x.id == newest && !closed)
            if decides, x.decision {
                // Two that stand: the newest has the card's choices, the one before is its words.
                if let before = out.decision { out.open.append(before.asUpdate) }
                b.kind = .decision
                out.decision = b
                continue
            }
            if unread, !x.decision { b.ack = OrgThreadAckSeen(id: x.id, at: x.at) }
            // Unread is always in sight with its key, the news that led to a decision too (the server's rule
            // folds that behind Earlier, where the phone draws no key).
            if b.ack != nil || x.id == newest || x.id == newestWords { out.open.append(b) } else { out.earlier.append(b) }
        }
        if let first = his.first, let last = his.last {
            var b = OrgThreadBoxes.Box(key: first.id, kind: .waiting, messages: his, text: nil, at: last.at, asked: first.at)
            b.named = .init(re: last.id, reply: nil)
            b.waits = !closed && his.contains { $0.reactsTo == nil && OrgThreadEntries.toldWaits(t, $0) }
            out.open.append(b)
        }
        if decides, out.decision == nil {
            var b = OrgThreadBoxes.Box(key: OrgAckStay.decisionBox, kind: .decision, messages: [], text: question, at: t.replyAt ?? "")
            b.status = "decide"
            b.named = .init(re: "description", reply: nil)
            out.decision = b
        }
        if bodyless {
            if let d = out.decision { out.open.append(d.asUpdate); out.decision = nil }
            out.earlier += out.open.filter { $0.ack == nil }
            out.open.removeAll { $0.ack == nil }
        } else if out.decision == nil, !out.open.contains(where: { $0.ack != nil || $0.stillWaits }) {
            // Nothing on it is open: the card draws its newest conversation from Earlier (`newestRead`).
            out.earlier += out.open
            out.open = []
        }
        return out
    }

    /// What he did on the node's message `r`: his words in place of an option are a reply (the server stores
    /// both as his answer, at the time of his message). Nil: a plain Acknowledge, or nothing.
    static func did(_ r: OrgThreadReply?, in t: OrgThread) -> OrgStatusWords.Did? {
        guard let r, let acted = r.acted else { return nil }
        if acted.how == "reply" { return .replied }
        guard acted.how == "choice" else { return nil }
        guard let said = t.messages.first(where: { $0.at == acted.at })?.text else { return .chose(nil) }
        // An option takes the words he typed with it: they stand under it in his message.
        return r.options?.first { said == $0 || said.hasPrefix("\($0)\n") }.map { .chose($0) } ?? .replied
    }

    private static func kind(_ r: OrgThreadReply?) -> OrgThreadBoxes.Kind {
        if r?.onlyTells == true { return .holding }
        switch r?.kind {
        case "answer": return r?.from == "opener" ? .opener : .answer
        default: return r?.from == "opener" ? .opener : .update
        }
    }

    /// Takes off `his` the lines the node's message `x` follows: up to the last of its own request, or
    /// of one it answers too (`for`), with an "ok, thanks" after them. A question sent after those
    /// still waits for its own reply, so it stays (server cardBoxesOf `said`).
    private static func said(_ his: inout [OrgThreadMessage], before x: Item) -> [OrgThreadMessage] {
        func asked(_ m: OrgThreadMessage) -> Bool { m.reactsTo == nil && m.req != nil }
        var upTo = his.count
        if let head = x.head {
            upTo = (his.lastIndex { m in
                m.id == head || (asked(m) && m.reqNode == x.reqNode && ((head != "opener" && m.req == x.req) || x.reply?.answers?.contains(m.req!) == true))
            } ?? -1) + 1
            while upTo < his.count, !asked(his[upTo]) { upTo += 1 }
        }
        defer { his.removeFirst(upTo) }
        return Array(his.prefix(upTo))
    }

    // MARK: - His Acknowledge, before the server answers

    /// `t` with the replies `ids` read at `now`, each alone, by his Acknowledge or his words (`how`).
    static func reading(_ t: OrgThread, ids: Set<String>, now: String, how: String = "ack") -> OrgThread {
        func read(_ rs: inout OrgThreadReplies?) {
            for i in rs?.list.indices ?? 0..<0 where rs!.list[i].acted == nil && ids.contains(rs!.list[i].id ?? "") {
                rs!.list[i].acted = .init(at: now, how: how)
            }
        }
        var t = t
        read(&t.opener.replies)
        for i in t.messages.indices { read(&t.messages[i].replies) }
        for id in ids where isReply(id) { t.status5?.messages?[id] = "acknowledged" }
        return t
    }

    /// What is left on the thread once those are read: the most urgent of it, nil for nothing.
    static func left(_ t: OrgThread) -> String? {
        let all = Set((of(t) ?? []).map(\.status))
        return ["decide", "read", "wait"].first(where: all.contains)
    }

    /// Where the thread stands with nothing left to decide or read: its node's work, else it waits
    /// (server nodeStands: WIP before Wait).
    private static func stands(_ t: OrgThread) -> String { t.state == "working" || t.state == "new" ? "wip" : "wait" }

    /// The thread the moment he acknowledges the replies `seen` (server patchThread, by reply): those
    /// read and no other; with nothing left, an answered card that owes him nothing closes, else it is
    /// back with its work.
    static func afterAck(_ t: OrgThread, seen: [OrgThreadAckSeen], now: String) -> OrgThread {
        var t = reading(t, ids: Set(seen.map(\.id)), now: now)
        if let left = left(t) {
            let word = left == "wait" ? stands(t) : left
            t.status5?.thread = word
            return t
        }
        let at = WalnutTask.parseISO(now) ?? Date()
        if t.state == "answered", t.closed == nil, !OrgThreadEntries.owesHim(t, now: at) {
            t.closed = .init(how: "acked", at: now, by: "human")
            t.changedAt = now
            t.status5?.thread = "done"
        } else {
            t.state = OrgHoldingAck.owedState(t, now: at) ?? (t.state == "answered" ? "working" : t.state)
            let word = stands(t)
            t.status5?.thread = word
        }
        t.updatedAt = now
        t.shown = false
        t.counted = false
        return t
    }

    /// The thread once the server took his words on the reply `id` (server boxFollowUpOn): that one read,
    /// and with nothing left to read it is the node's turn.
    static func afterWords(_ t: OrgThread, on id: String, now: String) -> OrgThread {
        var t = reading(t, ids: [id], now: now, how: "reply")
        if let left = left(t), left != "wait" { t.status5?.thread = left; return t }
        t.state = "working"
        t.status5?.thread = "wip"
        t.updatedAt = now
        t.shown = false
        t.counted = false
        return t
    }

    /// The reply `id` on `t`.
    static func reply(_ id: String, on t: OrgThread) -> OrgThreadReply? {
        for r in t.opener?.replies?.list ?? [] where r.id == id || (r.id == nil && r.from == "opener" && t.opener?.id == id) { return r }
        for m in t.messages { if let r = m.replies?.list.first(where: { $0.id == id }) { return r } }
        return nil
    }

    /// `live` with the replies `ids`, which his presses read, drawn as before them (`OrgAckStay.asAtPress`).
    static func unreading(_ live: OrgThread, ids: Set<String>) -> OrgThread {
        func back(_ rs: inout OrgThreadReplies?) {
            for i in rs?.list.indices ?? 0..<0 where ids.contains(rs!.list[i].id ?? "") { rs!.list[i].acted = nil }
        }
        var t = live
        back(&t.opener.replies)
        for i in t.messages.indices { back(&t.messages[i].replies) }
        for id in ids where isReply(id) { t.status5?.messages?[id] = "read" }
        return t
    }
}

private extension Optional where Wrapped == OrgThread.Opener {
    /// The first post's replies, written through; nothing without a first post.
    var replies: OrgThreadReplies? {
        get { self?.replies }
        set { self?.replies = newValue }
    }
}

extension OrgThreadBoxes.Box {
    /// What his words typed on it name: the message it is stored under, and the reply's name there.
    struct Named: Equatable {
        let re: String
        let reply: String?
    }

    /// A decision drawn as its words, its choices elsewhere.
    fileprivate var asUpdate: Self { var b = self; b.kind = .update; return b }
    /// His lines, or holding words, with the answer still to come.
    var stillWaits: Bool { waits && (kind == .waiting || kind == .holding) }
}
