import Foundation

/// THE list of a thread's messages, the user's and the node's as they are stored, each once, in time order,
/// and the card's boxes read off it: the phone's side of the server's `thread-status5.ts`
/// (`threadItems`) and `thread-card-boxes.ts` (`cardBoxesOf`). Each message's status is the one the
/// server serves (`status5.messages`), and one reply filed twice is one message (`once`).
///
/// A card that draws one answer of a message with several must not let its Acknowledge read the
/// undrawn ones too. So every unread one is a box with its own Acknowledge, which names
/// that one reply as the server's record of the press does (`Name`). Used with a server that says it
/// reads one reply by its name (`capability`); an older one keeps `OrgThreadBoxes.boxes`. Pure.
enum OrgThreadItems {
    /// What `GET /api/v1/status` lists when `ack_replies` reads the named replies alone.
    static let capability = "thread-ack-by-name"

    /// A reply as a press names it: its request's number, the node that gave the number, its name
    /// there. `id` is the server's own word for it (thread-requests.ts replyBox), in its record of the
    /// press too, so Undo finds the press by it: `#5 A3`, `box-one#5 A3`.
    struct Name: Equatable {
        let req: Int
        var node: String? = nil
        let name: String
        var id: String { "\(node ?? "")#\(req) \(name)" }

        init(req: Int, node: String?, name: String) { self.req = req; self.node = node; self.name = name }
        /// Nil: `id` names something else (his message, a node entry).
        init?(_ id: String) {
            guard let hash = id.lastIndex(of: "#") else { return nil }
            let rest = id[id.index(after: hash)...].split(separator: " ", omittingEmptySubsequences: false)
            guard rest.count == 2, let req = Int(rest[0]), !rest[1].isEmpty else { return nil }
            self.init(req: req, node: hash == id.startIndex ? nil : String(id[..<hash]), name: String(rest[1]))
        }
    }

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
        /// What his Acknowledge of it names (`Name.id`), as it is drawn.
        var name: String? = nil
        /// decide, read, wait or acknowledged.
        var status = "acknowledged"
        /// Its words are only their head: the list read left the rest out.
        var cut = false
        /// The same reply where it is filed too (`once`).
        var copies: [Item] = []
        var decision: Bool { reply == nil ? message == nil : reply?.kind == "ask" && status == "decide" }
    }

    static func isReply(_ id: String) -> Bool { Name(id) != nil }

    /// What "Mark unread" of the reply `r` names: itself and its copies, once he is through with it by a press or words of his
    /// (web request-each.ts `unread`). None for a question, or for words that only tell how the work goes.
    static func handled(_ r: OrgThreadReply, in items: [Item], first: String?) -> [String] {
        guard let i = items.first(where: { $0.reply == r || $0.copies.contains { $0.reply == r } }), i.status == "acknowledged" else { return [] }
        return ([i] + i.copies).compactMap { one in
            guard let r = one.reply, r.kind != "ask", let how = r.acted.map({ $0.how ?? "" }), how != "told", how != "done" else { return nil }
            return one.name ?? idOf(r, first: first)
        }
    }

    /// `id` names words the server lists apart from the messages (`status5.unrecorded`).
    static func lists(_ id: String, _ t: OrgThread) -> Bool { t.status5?.unrecorded?[id] != nil }

    /// The name of the reply `r` kept under a message (or first post) numbered `req` by `node`.
    private static func nameOf(_ r: OrgThreadReply, _ req: Int?, _ node: String?) -> String? {
        guard let req, let n = r.name else { return nil }
        return Name(req: req, node: node, name: n).id
    }

    /// The list; nil when the server judged no message of it, or a reply of it has no name to press by.
    /// `unlisted`: from a server that never lists the words no reply records.
    static func of(_ t: OrgThread, unlisted: Bool = false) -> [Item]? {
        guard let served = t.status5?.messages else { return nil }
        var out: [Item] = []
        // Words of the node no reply records (an older writer's, a card this server never numbered) have no
        // name: they stand here too, read by the old marks. With no reply at all the old boxes draw it.
        func own(_ text: String) -> String { OrgThreadEntries.flat(OrgThreadEntries.splitEarlier(text).head) }
        let said = ([t.opener?.replies] + t.messages.map(\.replies)).flatMap { $0?.list ?? [] }.map { own($0.text) }
        // `whole`: only a reply with every word of it counts, never one that says a sentence of it.
        func recorded(_ text: String, cut: Bool = false, whole: Bool = false) -> Bool {
            var words = own(text)
            if cut, words.hasSuffix("\u{2026}") { words.removeLast() }
            return words.isEmpty || said.contains { $0.contains(words) || (!whole && !$0.isEmpty && words.contains($0)) }
        }
        // A server that lists those words (`status5.unrecorded`) says which they are and how each stands: they are
        // drawn, and nothing it does not name.
        let listed = t.status5?.unrecorded
        func unnamed(_ text: String, at: String, kind: String, from: String, head: String, unread: Bool, told: Bool? = nil, _ m: OrgThreadMessage? = nil) -> Item {
            Item(id: "\(from)-\(head)", at: at, reply: OrgThreadReply(at: at, text: text, kind: kind, from: from, sid: m?.answer?.sid, host: m?.answer?.host, told: told),
                 head: head, req: m?.req, reqNode: m?.reqNode, status: unread && t.closed == nil ? "read" : "acknowledged",
                 cut: m?.answer?.clipped == true || (head == "description" && OrgThreadEntries.descriptionCut(t)))
        }
        func add(_ replies: OrgThreadReplies?, under head: String, req: Int?, node: String?) -> Bool {
            for r in replies?.list ?? [] {
                guard let id = idOf(r, first: t.opener?.id), let name = nameOf(r, req, node) else { return false }
                out.append(Item(id: id, at: r.at, reply: r, head: head, req: req, reqNode: node, name: name,
                                status: asksNoMore(r, in: t) != nil ? "acknowledged" : served[id] ?? (r.acted != nil || r.onlyTells ? "acknowledged" : "read")))
            }
            return true
        }
        if let status = listed?["opener"], let o = t.opener {
            out.append(unnamed(o.text, at: o.at, kind: "update", from: "opener", head: "opener", unread: status == "read"))
        }
        guard add(t.opener?.replies, under: "opener", req: t.opener?.req, node: t.opener?.reqNode) else { return nil }
        for m in t.messages {
            out.append(Item(id: m.id, at: m.at, message: m))
            guard add(m.replies, under: m.id, req: m.req, node: m.reqNode) else { return nil }
            if let listed {
                if let status = listed[m.id], let a = m.answer {
                    out.append(unnamed(a.text, at: a.at, kind: "answer", from: "answer", head: m.id, unread: status == "read", told: a.interim, m))
                }
            } else if let a = m.answer, a.interim != true, !recorded(a.text, cut: a.clipped == true) {
                if said.isEmpty { return nil }
                out.append(unnamed(a.text, at: a.at, kind: "answer", from: "answer", head: m.id, unread: (m.readAt ?? "") < a.at, m))
            }
        }
        let summary = OrgThreadEntries.splitEarlier(OrgThreadEntries.descriptionOf(t)).head
        // A card whose words no reply holds at all is the old boxes' to draw.
        if listed == nil, said.isEmpty, t.state != "needs", !summary.isEmpty,
           !t.messages.contains(where: { $0.answer.map { own($0.text) == own(summary) } == true }) { return nil }
        // THE rule of the card's `reply`: it is drawn only where the server says that no message holds its words. A message has
        // them otherwise, and after several were made one `reply` can still be the old words. A server before `unrecorded` says
        // it by the box it names for them while he has not read them.
        if let status = listed == nil && t.state != "needs" ? t.status5?.boxes?["description"] : listed?["description"] {
            out.append(unnamed(summary, at: OrgThreadEntries.describedAt(t) ?? t.createdAt, kind: "update", from: "summary", head: "description",
                               unread: listed == nil ? OrgThreadEntries.descriptionUnread(t) : status == "read"))
        } else if unlisted, listed == nil, t.state != "needs", !recorded(summary, cut: OrgThreadEntries.descriptionCut(t), whole: true) {
            // Such a server names them no more once he has read them: they are kept as words he read.
            out.append(unnamed(summary, at: OrgThreadEntries.describedAt(t) ?? t.createdAt, kind: "update", from: "summary", head: "description", unread: false))
        }
        if let held = served[OrgAckStay.decisionBox] {
            out.append(Item(id: OrgAckStay.decisionBox, at: t.replyAt ?? out.last?.at ?? t.createdAt, status: held))
        }
        return once(listed: listed != nil, out.enumerated().sorted { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }.map(\.element))
    }

    /// `items` with a reply filed twice (under two of his messages, or as the answer and as the update)
    /// once, where the later one stands: the same words within a minute (server one-reply.ts sameEnd,
    /// web request-each.ts eachOf). It is unread while either is, and his press names both. `listed`: of the words the server
    /// lists apart, a first post and the summary that says it are one whenever each was written.
    private static func once(listed: Bool, _ items: [Item]) -> [Item] {
        var out: [Item] = []
        for var x in items {
            if let r = x.reply, r.kind != "ask", !r.text.isEmpty,
               let i = out.lastIndex(where: { $0.reply.map { $0.kind != "ask" && same($0.text, r.text) } == true && (near($0.at, x.at) || (listed && $0.name == nil && x.name == nil)) }) {
                var before = out.remove(at: i)
                x.copies = before.copies
                before.copies = []
                x.copies.append(before)
                if let open = ["read", "wait"].first(where: { $0 == x.status || $0 == before.status }) { x.status = open }
                // The words stand as the reply they are, where one of the two only told how the work goes.
                if r.onlyTells, before.reply?.onlyTells == false { x.reply?.told = nil }
            }
            out.append(x)
        }
        return out
    }

    /// The same words, whatever the white space and the earlier note under them.
    private static func same(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        guard a.prefix(8) == b.prefix(8) else { return false }
        return OrgThreadEntries.flat(OrgThreadEntries.splitEarlier(a).head) == OrgThreadEntries.flat(OrgThreadEntries.splitEarlier(b).head)
    }

    private static func near(_ a: String, _ b: String) -> Bool {
        guard a != b else { return true }
        guard let a = WalnutTask.parseISO(a), let b = WalnutTask.parseISO(b) else { return false }
        return abs(a.timeIntervalSince(b)) <= 60
    }

    /// What his Acknowledge of `x` names: itself (words no reply records by the old marks' names), with
    /// its copies he has not read.
    private static func ack(_ x: Item) -> OrgThreadAckSeen {
        OrgThreadAckSeen(id: x.name ?? x.head ?? "description", at: x.at, words: x.reply?.text ?? "",
                         copies: x.copies.filter { $0.status == "read" || $0.status == "wait" }.map(ack))
    }

    // MARK: - The boxes

    /// The card's boxes (server cardBoxesOf): one per message of the node, with his lines right before
    /// it; his lines nothing came after are a box of their own. Open: every one he has not read, the
    /// decision, and the newest; the older ones he read are behind Earlier. Nil: `of` has no list.
    /// `decides`: the card asks him its decision. `bodyless`: its body is its acknowledgement or the
    /// task that asks it, so only what he has not read is open. `question`: the words of a decision
    /// held by reference. `sending`: his words this list does not hold yet, where they will stand once it does.
    /// `aside`: each question that waits stands as itself (the lighter page).
    static func boxes(_ t: OrgThread, decides: Bool, bodyless: Bool = false, question: String? = nil, sending: [OrgThreadSent] = [], aside: Bool = false, unlisted: Bool = false) -> OrgThreadBoxes.Boxes? {
        guard let items = of(t, unlisted: unlisted) else { return nil }
        let picks = Self.picks(items), requests = OrgThreadHeadings.requests(of: t)
        /// The last box of each Request.
        var last: [String: String] = [:]
        let closed = t.closed != nil
        let node = items.filter { $0.message == nil }
        let newest = node.last?.id, newestWords = node.last { $0.reply?.onlyTells != true }?.id
        var out = OrgThreadBoxes.Boxes(byReply: true)
        var his: [OrgThreadMessage] = []
        let card = cards(items, t)
        // Put aside, it is no open question of the card, whatever words and choices the card keeps of it.
        let put = card?.status == "wait" ? card?.id : nil
        for x in items {
            if let m = x.message { his.append(m); continue }
            let working = x.reply?.onlyTells == true
            // Progress says nothing for him, and his question still waits for what comes after it.
            let (lines, passed) = working && x.id != newest ? ([], []) : said(&his, before: x, on: t, requests)
            // Asked before these and answered past, with no reply of its own: never in another question's box.
            out.earlier += waiting(passed, [], on: t, requests)
            let unread = !closed && (x.status == "read" || x.status == "wait")
            var b = OrgThreadBoxes.Box(key: lines.first?.id ?? x.id, kind: kind(x.reply), messages: lines,
                                       text: x.reply?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? question, at: x.at, asked: lines.first?.at)
            b.question = x.reply?.kind == "ask" ? x.reply?.ask : nil
            if x.id == put, decides, let ask = t.ask { b.question = ask }
            b.over = x.decision ? nil : over(x.reply, in: t)
            b.picked = picks.intersection(lines.map(\.id))
            // What an agent's close took from him unread he never acknowledged: it says nothing of itself, and asks nothing.
            b.status = closed ? t.closed?.unread?.contains(x.id) == true ? "wip" : "acknowledged" : x.status
            if b.status == "acknowledged" { b.did = did(x.reply, in: t); b.ticked = x.reply?.acted?.pick?.each?.map(\.label) ?? [] }
            if b.status == "wait" { b.snoozedUntil = (x.reply?.snoozed ?? (x.reply?.from == "opener" ? t.opener?.snoozed : nil))?.until }
            b.named = .init(re: x.head ?? "description", reply: x.reply?.name, id: x.id, copies: x.copies.map(ack))
            b.named?.asksToo = x.id == put || (x.reply?.kind == "ask" && x.status == "wait") || (aside && besides(x, card))
            b.answer = x.reply.map { .init(text: $0.text, at: $0.at, sid: $0.sid, host: $0.host, interim: working ? true : nil, handedTo: $0.handedTo) }
            b.handedTo = x.reply?.handedTo.flatMap { $0.isEmpty ? nil : $0 }
            b.waits = !working || (x.id == newest && !closed)
            b.cut = x.cut || (x.reply == nil && OrgThreadEntries.descriptionCut(t))
            if let its = requests.of(x.id, under: x.head) { last[its] = b.key }
            if decides, x.decision {
                // Another that stands beside the card's own is its words: the card's choices are none of its.
                guard x.id == card?.id else { out.open.append(b.asUpdate); continue }
                b.kind = .decision
                out.decision = b
                continue
            }
            if unread, !x.decision { b.ack = ack(x) }
            // Unread is always in sight with its key, the news that led to a decision too (the server's rule
            // folds that behind Earlier, where the phone draws no key).
            if b.ack != nil || x.id == newest || x.id == newestWords { out.open.append(b) } else { out.earlier.append(b) }
        }
        let left = waiting(his, sending, on: t, requests).map { b in
            var b = b
            b.picked = picks.intersection(b.messages.map(\.id))
            return b
        }
        for b in left where !b.onlyPicked { if let its = b.messages.lazy.compactMap(requests.of).first { last[its] = b.key } }
        // A Request that is worked on says so on its last box, which stands in sight.
        let works = closed ? [] : Set(last.filter { requests[$0.key]?.works == true }.values)
        for b in out.earlier where works.contains(b.key) { out.open.insert(b, at: out.open.firstIndex { $0.at > b.at } ?? out.open.count) }
        out.earlier.removeAll { works.contains($0.key) }
        out.open = (out.open + left).map { b in var b = b; b.wip = works.contains(b.key); return b }
        if let d = out.decision { out.decision?.wip = works.contains(d.key) }
        if decides, out.decision == nil, put == nil, card?.reply.flatMap({ asksNoMore($0, in: t) }) == nil {
            var b = OrgThreadBoxes.Box(key: OrgAckStay.decisionBox, kind: .decision, messages: [], text: question, at: t.replyAt ?? "")
            b.status = "decide"
            b.cut = OrgThreadEntries.descriptionCut(t)
            b.named = .init(re: "description", reply: nil)
            out.decision = b
        }
        if bodyless {
            if let d = out.decision { out.open.append(d.asUpdate); out.decision = nil }
            out.earlier += out.open.filter { $0.ack == nil && $0.sending == nil }
            out.open.removeAll { $0.ack == nil && $0.sending == nil }
        } else if out.decision == nil, !out.open.contains(where: { $0.ack != nil || $0.stillWaits || $0.sending != nil || $0.wip }) {
            // Nothing on it is open.
            out.earlier += out.open
            out.open = []
        }
        return out
    }

    /// Whether his line `m` goes on in the box of `lines`, the ones right before it: one he typed in no box, or in
    /// theirs, of the same request. What he writes under another question is a question of its own, whatever stands
    /// before it (server same-question.ts joinsAfter). 2026-12-26: his Reply on an answered question stood in the box
    /// of the next one, under its time. Read only for one the server puts in no Request. Pure.
    static func together(_ lines: some BidirectionalCollection<OrgThreadMessage>, _ m: OrgThreadMessage) -> Bool {
        if let re = m.re, !lines.contains(where: { $0.id == re || ($0.re == re && $0.replyTo == m.replyTo) }) { return false }
        if m.reactsTo != nil { return true }
        guard let req = m.req, let before = lines.last(where: { $0.req != nil }) else { return true }
        return before.req == req && before.reqNode == m.reqNode
    }

    /// His lines nothing came after, `his` and those on their way, one box for each Request the server puts
    /// them in, or for each question (`together`). Pure.
    static func waiting(_ his: [OrgThreadMessage], _ sending: [OrgThreadSent], on t: OrgThread, _ requests: OrgRequests) -> [OrgThreadBoxes.Box] {
        func request(_ m: OrgThreadMessage) -> String? { requests.served.isEmpty ? nil : requests.of(m) }
        var runs: [[OrgThreadMessage]] = []
        // His Acknowledge of a decision asks nothing: no words of his wait there, and no work of the agent's.
        for m in his + sending.compactMap(\.message) where !OrgDecisionAck.reads(m.text) {
            if let its = request(m) {
                if let i = runs.firstIndex(where: { request($0[0]) == its }) { runs[i].append(m) } else { runs.append([m]) }
                continue
            }
            if let last = runs.last, together(last, m) { runs[runs.count - 1].append(m) } else { runs.append([m]) }
        }
        return runs.map { lines in
            let own = sending.filter { s in lines.contains { $0.id == s.message?.id } }
            let filed = lines.last { m in !own.contains { $0.message?.id == m.id } }
            var b = OrgThreadBoxes.Box(key: lines[0].id, kind: .waiting, messages: lines, text: nil, at: lines.last!.at, asked: lines[0].at)
            b.named = .init(re: (filed ?? lines.last!).id, reply: nil)
            b.says = requests[lines.lazy.compactMap(request).first]?.waits
            b.waits = t.closed == nil && (b.says.map { $0 != .acknowledged } ?? lines.contains { $0.reactsTo == nil && OrgThreadEntries.toldWaits(t, $0) })
            b.sending = own.map(\.stage).min { $0.rawValue < $1.rawValue }
            return b
        }
    }

    /// What he did on the node's message `r`: his words in place of an option are a reply (the server stores
    /// both as his answer, at the time of his message). One he answered on another card has no message of his here:
    /// the option is the question's own record. Nil: a plain Acknowledge, or nothing.
    static func did(_ r: OrgThreadReply?, in t: OrgThread) -> OrgStatusWords.Did? {
        if let r, let why = asksNoMore(r, in: t) { return .over(why) }
        guard let r, let acted = r.acted else { return nil }
        if acted.how == "reply" { return .replied }
        guard acted.how == "choice" else { return nil }
        // The option, or those ticked together as one pick: the server's own record, whatever his message says beside it.
        if let label = acted.pick?.label { return .chose(label) }
        guard let said = t.messages.first(where: { $0.at == acted.at })?.text else { return .chose(nil) }
        // An option takes the words he typed with it: they stand under it in his message.
        return r.options?.first { said == $0 || said.hasPrefix("\($0)\n") }.map { .chose($0) } ?? .replied
    }

    /// What `r` says of itself where the server says it waits no more with no answer of his (`Status5.ended`), in the web's words
    /// (decision-ended.ts endedOf, endedWord): the same question put again elsewhere, another put after it here, or taken back. Nil: not so. Pure.
    static func asksNoMore(_ r: OrgThreadReply, in t: OrgThread) -> String? {
        // Brought back with its card, and never read. A question says how it ended, as any other (web decision-ended.ts PutBack).
        if r.kind != "ask", let back = t.status5?.putBack, let id = idOf(r, first: t.opener?.id), back.ids.contains(id) { return OrgStatusWords.putBack }
        guard let ended = t.status5?.ended, let id = idOf(r, first: t.opener?.id), ended.how[id] == "history" else { return nil }
        let all = ([t.opener?.replies] + t.messages.map(\.replies)).map { $0?.list ?? [] }
        let home = all.firstIndex { $0.contains { idOf($0, first: t.opener?.id) == id } }
        func after(_ x: OrgThreadReply) -> Bool { x.kind == "ask" && x.at > r.at }
        if let ask = r.askId, all.indices.contains(where: { i in i != home && all[i].contains { after($0) && $0.askId == ask } }) { return OrgStatusWords.askedAgain }
        let newer = home.map { all[$0].filter(after) } ?? []
        guard !newer.isEmpty else { return OrgStatusWords.noLongerAsked }
        // One letter or Board choice the thread still holds, known by its very choices.
        let held = [t.letter.flatMap { $0.done == true || $0.off == true ? nil : $0.options.map(\.label) },
                    t.choice.flatMap { $0.done == true || $0.off == true ? nil : $0.options.map(\.label) }].compactMap { $0 }
        func item(_ x: OrgThreadReply) -> Bool { x.choices.map { held.contains($0.list.map(\.label)) } ?? false }
        return newer.contains(where: item) && (r.choices == nil || item(r)) ? OrgStatusWords.askedAnew : OrgStatusWords.replaced
    }

    /// Why the question of `r` asks him no more, in the web's words (request-decided.ts `over`): the server's one
    /// sentence, on one he answered elsewhere the card and his choice, on one the agent took back its reason.
    private static func over(_ r: OrgThreadReply?, in t: OrgThread) -> String? {
        guard let r, let why = r.voidWhy?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty else { return nil }
        return "\(r.kind == "ask" && did(r, in: t) != nil ? OrgStatusWords.reason : OrgStatusWords.noLongerAsked): \(why)"
    }

    /// His messages that are an option of the decision right before them, to the letter: `did` says them on it
    /// ("Chose Oak"). The server records typed words that name an option as the same choice, so only that
    /// place tells a press: one after anything else, or with a word or a picture of his own, is drawn.
    private static func picks(_ items: [Item]) -> Set<String> {
        Set(zip(items, items.dropFirst()).compactMap { before, x in
            guard let r = before.reply, r.acted?.how == "choice", let m = x.message, r.acted?.at == m.at,
                  m.images?.isEmpty != false, r.options?.contains(m.text) == true else { return nil }
            return m.id
        })
    }
    static func picks(_ t: OrgThread) -> Set<String> { of(t).map(picks) ?? [] }

    private static func kind(_ r: OrgThreadReply?) -> OrgThreadBoxes.Kind {
        if r?.onlyTells == true { return .holding }
        switch r?.kind {
        case "answer": return r?.from == "opener" ? .opener : .answer
        default: return r?.from == "opener" ? .opener : .update
        }
    }

    /// Takes off `his` the lines the node's message `x` follows: up to the last of its own request, or
    /// of one it answers too (`for`), with an "ok, thanks" after them. A question of another request that
    /// still waits for its own reply stays, asked before those or after; `passed`: one the node answered past. Where the server puts
    /// both a line and `x` in a Request, that alone says whether they go together.
    private static func said(_ his: inout [OrgThreadMessage], before x: Item, on t: OrgThread, _ requests: OrgRequests) -> (lines: [OrgThreadMessage], passed: [OrgThreadMessage]) {
        let served = !requests.served.isEmpty, its = served ? Set(([x] + x.copies).compactMap { requests.of($0.id, under: $0.head) }) : []
        func named(_ m: OrgThreadMessage) -> String? { its.isEmpty ? nil : requests.of(m.id) }
        func asked(_ m: OrgThreadMessage) -> Bool { named(m) != nil || (m.reactsTo == nil && m.req != nil) }
        func own(_ m: OrgThreadMessage) -> Bool {
            if let one = named(m) { return its.contains(one) }
            return ([x] + x.copies).contains { x in
                m.id == x.head || (asked(m) && m.reqNode == x.reqNode && ((x.head != "opener" && m.req == x.req) || x.reply?.answers?.contains(m.req!) == true))
            }
        }
        var upTo = his.count, others: [OrgThreadMessage] = []
        if !its.isEmpty || (x.head ?? "description") != "description" {
            upTo = (his.lastIndex(where: own) ?? -1) + 1
            while upTo < his.count, !asked(his[upTo]) { upTo += 1 }
            others = his.prefix(upTo).filter { asked($0) && !own($0) }
        }
        let lines = his.prefix(upTo).filter { m in !others.contains { $0.id == m.id } && !OrgDecisionAck.reads(m.text) }
        func stays(_ m: OrgThreadMessage) -> Bool { named(m) != nil || OrgThreadEntries.toldWaits(t, m) }
        his = others.filter(stays) + his.dropFirst(upTo)
        return (lines, others.filter { !stays($0) })
    }

    // MARK: - His Acknowledge, before the server answers

    /// Every reply of `t` with its name, for `change` to change; true from it when it did. Its served
    /// status goes with it, to `status`.
    private static func each(_ t: inout OrgThread, status: String, _ change: (String, inout OrgThreadReply) -> Bool) {
        var changed: [String] = []
        func go(_ rs: inout OrgThreadReplies?, _ req: Int?, _ node: String?, first: String?) {
            for i in rs?.list.indices ?? 0..<0 {
                guard let name = nameOf(rs!.list[i], req, node), change(name, &rs!.list[i]) else { continue }
                if let id = idOf(rs!.list[i], first: first) { changed.append(id) }
            }
        }
        go(&t.opener.replies, t.opener?.req, t.opener?.reqNode, first: t.opener?.id)
        for i in t.messages.indices { go(&t.messages[i].replies, t.messages[i].req, t.messages[i].reqNode, first: nil) }
        for id in changed { t.status5?.messages?[id] = status }
    }

    /// `t` with the replies `ids` read at `now`, each alone, by his Acknowledge or his words (`how`).
    static func reading(_ t: OrgThread, ids: Set<String>, now: String, how: String = "ack") -> OrgThread {
        var t = t
        each(&t, status: "acknowledged") { name, r in
            guard ids.contains(name) else { return false }
            if r.acted == nil { r.acted = .init(at: now, how: how) }
            return true
        }
        for id in ids where lists(id, t) { t.status5?.unrecorded?[id] = "acknowledged" }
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
        var t = reading(t, ids: Set(seen.flatMap(\.ids)), now: now)
        for s in seen.flatMap({ [$0] + $0.copies }) where !isReply(s.id) { t = OrgThreadEntries.readingAcks(t, seen: [s], now: now).thread }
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

    /// What the user sends from a card is for all that it drew in that Request (server request-replied.ts): every reply up to `upTo` is read
    /// by it, and `decisions`, the other questions that wait there too.
    /// What he says in the chat and an agent files here is no send of a card: it ends a question only where the server says so (`status5`).
    /// `not`: what of it had not been on his screen (`OrgHadOnScreen`).
    struct Reach: Equatable { let upTo: String; var not: Set<String> = []; let decisions: Bool }

    /// How far `words` reach on `t`. The user's own words, whatever they are, are for all of the Request, for the agent asks again what
    /// it still needs; an option he pressed (`pick`), or its name alone, with no words beside it, answers its one question, and the others wait on.
    /// Nil: his Acknowledge of one question, which is for that one. `drew`: how far the card before him went (`drawn_to`).
    static func reach(_ words: String, pick: String?, on t: OrgThread, drew: String? = nil) -> Reach? {
        if OrgDecisionAck.reads(words) { return nil }
        let said = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let named = said == pick || t.options?.contains { $0.label == said } == true || of(t)?.contains { $0.reply?.options?.contains(said) == true } == true
        return .init(upTo: drew.map(OrgDrew.time) ?? OrgThreadModel.stamp(Date()), not: OrgDrew.not(drew), decisions: !named)
    }

    /// What his answer to the question `ask` reads beside it. None for a letter's or a Board's: that answer is no message in a Request.
    static func besides(_ ask: String?, _ reach: Reach?, on t: OrgThread) -> Set<String> {
        guard let ask, let reach, OrgThreadHeld.answered(by: ask, on: t) == nil,
              let name = of(t)?.filter({ $0.reply?.askId == ask }).max(by: { $0.at < $1.at })?.name else { return [] }
        return Set(ofRequest(t, of: [name], reach)).subtracting([name])
    }

    /// `ids`, and with them what `reach` reads of the same Request. A reply he put aside stays.
    static func ofRequest(_ t: OrgThread, of ids: [String], _ reach: Reach) -> [String] {
        func names(_ i: Item) -> [String] { ([i] + i.copies).compactMap(\.name) }
        let all = of(t) ?? [], requests = OrgThreadHeadings.requests(of: t)
        func request(_ i: Item) -> String? { requests.of(i.id, under: i.head) }
        guard let its = all.first(where: { names($0).contains(where: ids.contains) }).flatMap(request) else { return ids }
        let rest = all.filter { i in (i.status == "read" || (reach.decisions && i.status == "decide")) && max(i.at, i.reply?.filedAt ?? i.at) <= reach.upTo && !reach.not.contains(i.id) && request(i) == its }
        return ids + rest.flatMap(names).filter { !ids.contains($0) }
    }

    /// The thread once the server took his words on the reply `ids` names, its copies with it (server
    /// boxFollowUpOn): that one read, and with nothing left to read it is the node's turn.
    static func afterWords(_ t: OrgThread, on ids: [String], now: String) -> OrgThread {
        /// The question its card waits on.
        func asks(_ t: OrgThread) -> Bool { t.state == "needs" && of(t).flatMap { cards($0, t) }?.status == "decide" }
        let asked = asks(t)
        var t = reading(t, ids: Set(ids), now: now, how: "reply")
        if asked, !asks(t) {
            // They ended it: the card waits on another that is open, or what is left is his to read.
            if let r = of(t)?.last(where: \.decision)?.reply { t = asking(t, r) } else { t.state = "answered" }
        }
        if let left = left(t), left != "wait" { t.status5?.thread = left; return t }
        t.state = "working"
        t.status5?.thread = "wip"
        t.updatedAt = now
        t.shown = false
        t.counted = false
        return t
    }

    /// The thread once he acknowledged its question `ask` and chose nothing (server thread-picked.ts ackedOn): that question is
    /// over, and the card asks no more unless another waits.
    static func afterDecisionAck(_ t: OrgThread, ask: String?, now: String) -> OrgThread {
        var t = reading(t, ids: Set((of(t) ?? []).filter { ask != nil && $0.reply?.askId == ask }.compactMap(\.name)), now: now, how: "close")
        guard ask == t.askId else { return t }
        if t.status5?.messages?[OrgAckStay.decisionBox] != nil { t.status5?.messages?[OrgAckStay.decisionBox] = "acknowledged" }
        let left = Self.left(t)
        guard left != "decide" else { return t }
        // Nothing is asked of the agent by it: its turn only where an older question of his has no answer yet.
        let owes = OrgThreadBoxes.of(t, shared: [], decision: false, now: WalnutTask.parseISO(now) ?? Date(), byReply: true).open.contains(where: \.stillWaits)
        t.state = owes ? "working" : "answered"
        t.status5?.thread = left ?? (owes ? "wip" : "done")
        t.updatedAt = now
        t.shown = left == "read" ? nil : false
        t.counted = t.shown
        return t
    }

    /// The reply his press names `id` on `t`.
    static func reply(_ id: String, on t: OrgThread) -> OrgThreadReply? {
        func find(_ rs: OrgThreadReplies?, _ req: Int?, _ node: String?) -> OrgThreadReply? { rs?.list.first { nameOf($0, req, node) == id } }
        if let r = find(t.opener?.replies, t.opener?.req, t.opener?.reqNode) { return r }
        for m in t.messages { if let r = find(m.replies, m.req, m.reqNode) { return r } }
        return nil
    }

    /// `t` with the words `id`, which his press read and no message holds, listed as on `was`. A press of his on another
    /// message, before the server read this one, files them as a message of their own: that one is left out, for they are drawn here.
    static func relisting(_ t: inout OrgThread, _ id: String, as was: OrgThread) {
        if !lists(id, t) {
            let said = id == "opener" ? was.opener.map { ($0.at, $0.text) } : was.messages.first { $0.id == id }?.answer.map { ($0.at, $0.text) }
            let filed = { (r: OrgThreadReply) in said.map { $0.0 == r.at && same($0.1, r.text) } == true }
            t.opener?.replies?.list.removeAll(where: filed)
            for i in t.messages.indices { t.messages[i].replies?.list.removeAll(where: filed) }
        }
        var words = t.status5?.unrecorded ?? [:]
        words[id] = was.status5?.unrecorded?[id]
        t.status5?.unrecorded = words
    }

    /// `live` with the replies `ids`, which his presses read, drawn as before them (`OrgAckStay.asAtPress`).
    static func unreading(_ live: OrgThread, ids: Set<String>) -> OrgThread {
        var t = live
        each(&t, status: "read") { name, r in
            guard ids.contains(name) else { return false }
            r.acted = nil
            return true
        }
        return t
    }
}

extension OrgThreadBoxes.Box {
    /// What his words typed on it name: the message it is stored under, and the reply's name there.
    struct Named: Equatable {
        let re: String
        let reply: String?
        /// The message it draws (`OrgThreadItems.Item.id`).
        var id: String? = nil
        /// The same reply where it is filed too: his words read it there as well.
        var copies: [OrgThreadAckSeen] = []
        /// A question of its own beside the card's, or the card's put aside: never words that only say the card's again.
        var asksToo = false
    }

    /// As it is drawn: without the option he picked, which its decision says, nor his Acknowledge of one (`OrgDecisionAck`).
    var drawn: Self {
        func said(_ m: OrgThreadMessage) -> Bool { picked.contains(m.id) || OrgDecisionAck.reads(m.text) }
        guard messages.contains(where: said) else { return self }
        var b = self
        b.messages.removeAll(where: said)
        if b.messages.isEmpty { b.asked = nil }
        return b
    }
    /// What it says of itself where it asks him no more and he did nothing on it.
    var asksNoMore: String? { if case .over(let why)? = did { return why }; return nil }
    /// Nothing of it is left to draw till its answer comes; it still counts as his words waiting.
    var onlyPicked: Bool { kind == .waiting && !messages.isEmpty && drawn.messages.isEmpty }

    /// What it asks him, where the card's title does not say it: the card's question on the decision
    /// it waits on, else the one its message put to him. Nil too where its message is that very question: it is said once.
    func asks(on t: OrgThread) -> String? {
        OrgThreadBoxes.ownQuestion(kind == .decision && t.state == "needs" ? t.ask : question, title: t.title, text: text)
    }
    /// A decision drawn as its words, its choices elsewhere.
    fileprivate var asUpdate: Self { var b = self; b.kind = .update; return b }
    /// What stands under his words that nothing came after: how far their send got, or that their Request is worked on, where
    /// the server says so.
    var waitsWord: String? { sending?.word ?? (wip ? OrgStatusWords.wip : nil) }
    /// His lines, or holding words, with the answer still to come.
    var stillWaits: Bool { waits && (kind == .waiting || kind == .holding) }
}
