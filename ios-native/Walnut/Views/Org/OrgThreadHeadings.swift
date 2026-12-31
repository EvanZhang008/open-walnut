import Foundation

/// What stands over the user's words on a card for each of the user's Requests (`OrgThread.requests`): its title and the
/// grey line, once, before the first of the user's messages drawn of it, and again only where the one before is of
/// another. Which messages are one Request is the server's word alone.
/// The Requests of a thread, those with no title yet too, and which of them each thing of it is in.
struct OrgRequests: Equatable, ExpressibleByArrayLiteral {
    let list: [OrgThreadRequest]
    /// The server's word (`in`) for each message, his and the agent's, by its id here (`OrgThreadItems.Item.id`). Empty: an older
    /// server, so the boxes work out from its marks which of his words go together.
    let served: [String: String]
    /// By the `ids` they list; and each by its own id.
    private let listed: [String: String], at: [String: Int]

    init(_ list: [OrgThreadRequest], served: [String: String] = [:]) {
        let names = list.enumerated().map { $1.id ?? "#\($0)" }
        self.list = list
        self.served = served
        listed = Dictionary(zip(list, names).flatMap { r, name in r.ids.map { ($0, name) } }, uniquingKeysWith: { a, _ in a })
        at = Dictionary(zip(names, list.indices), uniquingKeysWith: { a, _ in a })
    }
    init(arrayLiteral list: OrgThreadRequest...) { self.init(list) }

    /// THE one rule for the Request of what stands under `id`: its own word; else, where it has none, that of what it is stored
    /// under (`head`); else the Request that lists it. It can name one that is not in `list`. Nil: none.
    func of(_ id: String?, under head: String? = nil) -> String? {
        let ids = [id, head].compactMap { $0 }
        return ids.lazy.compactMap { served[$0] }.first ?? ids.lazy.compactMap { listed[$0] }.first
    }
    /// His message `m`; one on its way is in the Request of what he wrote it on.
    func of(_ m: OrgThreadMessage) -> String? { of(m.id) ?? of(m.replyTo?.id) ?? of(m.re) }

    /// The place in `list` of the Request of `id`. Nil: it is in none of them.
    func place(_ id: String?, under head: String? = nil) -> Int? { of(id, under: head).flatMap { at[$0] } }
    /// The same of the agent's message in box `b`.
    func answer(_ b: OrgThreadBoxes.Box) -> Int? { place(b.named?.id, under: b.named?.re) }
    /// The Request `name` (`of`), where the server lists it.
    subscript(_ name: String?) -> OrgThreadRequest? { name.flatMap { at[$0] }.map { list[$0] } }
}

extension OrgThreadRequest {
    /// The server says it is worked on.
    var works: Bool { says == .wip || atWork == true }

    /// What his last words in it say: at work, put aside or over. Nil: the server says none of these.
    var waits: OrgKeysBelow.Status? {
        if works { return .wip }
        switch says {
        case .wait: return .wait
        case .done: return .acknowledged
        default: return nil
        }
    }
}

enum OrgThreadHeadings {
    /// Nil in either: it is on the card already.
    struct Heading: Equatable { var title: String?; var about: String? }

    struct Place: Equatable {
        /// Over the box's first message (or its answer, with none of the user's words in it).
        var first: Heading?
        /// Over a later message of a box that answers several, by its id.
        var later: [String: Heading] = [:]
        var isEmpty: Bool { first == nil && later.isEmpty }
    }

    /// The `in` of each message of `t`.
    private static func served(_ t: OrgThread) -> [String: String] {
        var out: [String: String] = [:]
        func add(_ replies: OrgThreadReplies?) {
            for r in replies?.list ?? [] { if let id = OrgThreadItems.idOf(r, first: t.opener?.id) { out[id] = r.in?.id } }
        }
        add(t.opener?.replies)
        for m in t.messages {
            out[m.id] = m.in?.id
            out["answer-\(m.id)"] = m.answer?.in?.id
            add(m.replies)
        }
        return out
    }

    /// THE one place that decides who says which Request a thing of `t` is in: the server by its word for each (`in`), or, where it
    /// sends none, the Requests it lists, each with its messages and those in which the user answered a question of it, where the server puts those in none: what the agent asks under such an answer is of the
    /// Request that asked (web light-request.ts homeOf).
    /// What stands under none of the user's messages, the first post and the card's own words, is of the Request the agent opened the card with. Pure.
    static func requests(of t: OrgThread) -> OrgRequests {
        var list = (t.requests?.list ?? []) + (t.requests_untitled?.list ?? [])
        if let i = list.firstIndex(where: { $0.first == true }) {
            let own = ["opener", "description"].filter { id in !list.contains { $0.ids.contains(id) } }
            list[i].ids += own
        }
        let served = Self.served(t)
        guard served.isEmpty else { return OrgRequests(list, served: served) }
        var known = Set(list.flatMap(\.ids))
        for (id, replies) in [("opener", t.opener?.replies)] + t.messages.map({ ($0.id, $0.replies) }) {
            guard let i = list.firstIndex(where: { $0.ids.contains(id) }) else { continue }
            let answered = Set((replies?.list ?? []).filter { $0.kind == "ask" }.compactMap { $0.acted?.at })
            let his = answered.isEmpty ? [] : t.messages.filter { answered.contains($0.at) && !known.contains($0.id) }.map(\.id)
            guard !his.isEmpty else { continue }
            known.formUnion(his)
            list[i].ids += his
        }
        return OrgRequests(list)
    }

    /// The card's own words where the agent opened the card with no Request, or one with no title yet: one plain message in its place in time, with no
    /// frame and no title. A message of the user's in none is a Request the agent has not titled yet, its replies with it, and a
    /// decision that waits keeps its choices in its box. Pure.
    static func plain(_ b: OrgThreadBoxes.Box, in requests: OrgRequests) -> Bool {
        !requests.list.isEmpty && b.messages.isEmpty && b.kind != .decision && b.named?.re == "description" && requests[requests.of("description")]?.title == nil
    }

    /// The place of each box of `drawn` (what is on the card now, in order: never one inside a folded line),
    /// by its key; none for a box of no Request, which is drawn as it was. One with no title yet has nothing over it. `card`, `line`: the card's own title
    /// and the grey line under it, which no heading says again. Pure.
    static func places(card: String? = nil, line: String? = nil, _ drawn: [OrgThreadBoxes.Box], in requests: OrgRequests) -> [String: Place] {
        guard !requests.list.isEmpty else { return [:] }
        var out: [String: Place] = [:]
        var before: Int?
        for b in drawn {
            var place = Place(), named = false
            // One of the agent's is of the message it is stored under, where none of his words over it are of a Request.
            let his = b.messages.map { (id: $0.id, at: requests.place($0.id)) }
            for (n, (id, i)) in (his.contains { $0.at != nil } ? his : [("", requests.answer(b))]).enumerated() {
                defer { before = i }
                guard let i else { continue }
                named = true
                let r = requests.list[i]
                guard let title = r.title else { continue }
                guard i != before else { continue }
                let h = Heading(title: r.first == true || OrgThreadRequestTitle.same(title, card ?? "") ? nil : title,
                                about: r.about.flatMap { OrgThreadRequestTitle.same($0, line ?? "") ? nil : $0 })
                guard h != Heading() else { continue }
                if n == 0 { place.first = h } else { place.later[id] = h }
            }
            if named { out[b.key] = place }
        }
        return out
    }
}
