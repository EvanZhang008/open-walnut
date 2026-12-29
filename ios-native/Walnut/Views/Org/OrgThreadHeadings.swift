import Foundation

/// What stands over his words on a card for each of his Requests (`OrgThread.requests`): its title and the
/// grey line, once, before the first message of his drawn of it, and again only where the one before is of
/// another. Which messages are one Request is the server's word alone.
enum OrgThreadHeadings {
    /// Nil in either: it is on the card already.
    struct Heading: Equatable { var title: String?; var about: String? }

    struct Place: Equatable {
        /// Over the box's first message (or its answer, with none of his words in it).
        var first: Heading?
        /// Over a later message of a box that answers several, by its id.
        var later: [String: Heading] = [:]
        /// What is drawn over the box's answer: the titles of its Requests, and the grey lines drawn in it.
        var above: [String] = []
        var isEmpty: Bool { first == nil && later.isEmpty }
    }

    /// The Requests of `t`, each with the messages in which he answered a question of it, where the server puts those in none:
    /// what the agent asks under such an answer is of the Request that asked (the user, 2026-12-28; web light-request.ts homeOf).
    /// What stands under none of his messages, the first post and the card's own words, is of the Request the agent opened the card with. Pure.
    static func requests(of t: OrgThread) -> [OrgThreadRequest] {
        var list = t.requests?.list ?? []
        guard !list.isEmpty else { return [] }
        if let i = list.firstIndex(where: { $0.first == true }) {
            let own = ["opener", "description"].filter { id in !list.contains { $0.ids.contains(id) } }
            list[i] = OrgThreadRequest(ids: list[i].ids + own, title: list[i].title, about: list[i].about, first: true)
        }
        var known = Set(list.flatMap(\.ids))
        for (id, replies) in [("opener", t.opener?.replies)] + t.messages.map({ ($0.id, $0.replies) }) {
            guard let i = list.firstIndex(where: { $0.ids.contains(id) }) else { continue }
            let answered = Set((replies?.list ?? []).filter { $0.kind == "ask" }.compactMap { $0.acted?.at })
            let his = answered.isEmpty ? [] : t.messages.filter { answered.contains($0.at) && !known.contains($0.id) }.map(\.id)
            guard !his.isEmpty else { continue }
            known.formUnion(his)
            list[i] = OrgThreadRequest(ids: list[i].ids + his, title: list[i].title, about: list[i].about, first: list[i].first)
        }
        return list
    }

    /// The card's own words where the agent opened the card with no Request: one plain message in its place in time, with no
    /// frame and no title. A message of his in none is a Request the agent has not titled yet, its replies with it, and a
    /// decision that waits keeps its choices in its box. Pure.
    static func plain(_ b: OrgThreadBoxes.Box, in requests: [OrgThreadRequest]) -> Bool {
        !requests.isEmpty && b.messages.isEmpty && b.kind != .decision && b.named?.re == "description" && !requests.contains { $0.ids.contains("description") }
    }

    /// The place of each box of `drawn` (what is on the card now, in order: never one inside a folded line),
    /// by its key; none for a box of no Request, which is drawn as it was. `card`, `line`: the card's own title
    /// and the grey line under it, which no heading says again. Pure.
    static func places(card: String? = nil, line: String? = nil, _ drawn: [OrgThreadBoxes.Box], in requests: [OrgThreadRequest]) -> [String: Place] {
        guard !requests.isEmpty else { return [:] }
        var at: [String: Int] = [:]
        for (i, r) in requests.enumerated() { for id in r.ids where at[id] == nil { at[id] = i } }
        var out: [String: Place] = [:]
        var before: Int?
        for b in drawn {
            var place = Place(), named = false
            // One of the agent's is of the message it is stored under, where none of his words over it are of a Request.
            let his = b.messages.map(\.id)
            for (n, id) in (his.contains { at[$0] != nil } ? his : [b.named?.re ?? ""]).enumerated() {
                let i = at[id]
                defer { before = i }
                guard let i else { continue }
                named = true
                let r = requests[i]
                place.above.append(r.title)
                guard i != before else { continue }
                let h = Heading(title: r.first == true || OrgThreadRequestTitle.same(r.title, card ?? "") ? nil : r.title,
                                about: r.about.flatMap { OrgThreadRequestTitle.same($0, line ?? "") ? nil : $0 })
                guard h != Heading() else { continue }
                if let about = h.about { place.above.append(about) }
                if n == 0 { place.first = h } else { place.later[id] = h }
            }
            if named { out[b.key] = place }
        }
        return out
    }
}
