import Foundation

/// One Request on a card of the lighter page: every reply of it by time, and what of it stands in front of him. Which replies are
/// one Request is the server's word (`OrgThreadHeadings.requests`); this only puts them together and says what the views draw. Pure.
///
///   Which sample file goes first?           its title
///   > Acknowledged                          what he is through with, behind one line
///                            the short one    his words that a waiting answer answers
///   Sample A, as is.                        the answers that wait
///   [                              mic ]    its box
extension OrgLightCard {
    struct Request: Equatable, Identifiable {
        /// The server's name for it, else the row its first message is drawn in.
        let id: String
        /// Nil: the card's own title says it, or no one titled it.
        var title: String? = nil
        /// One grey line of what it is about.
        var about: String? = nil
        /// What a screen reader calls its box.
        var name: String
        var rows: [Row]

        /// Something of it stands.
        var live: Bool { rows.contains { !$0.folded } }
        var standing: [Row] { rows.filter { !$0.folded } }
        /// It has the one line for what is handled of it.
        var folds: Bool { live && rows.contains(where: \.folded) }
        func shown(open: Bool) -> [Row] { open || !live ? rows : standing }

        /// Its question has the row where he answers: that row is its box.
        var hasOwnRow: Bool { standing.contains(where: \.own) }

        /// The row whose draft its box writes in; nil: a question's last row is the box. The one he is in (`used`; `own`: in such a last
        /// row) stays it, then one that holds words of his.
        func box(used: (_ box: String, _ own: Bool) -> Bool, holds: (String) -> Bool) -> Row? {
            if let at = rows.first(where: { used($0.box.key, false) }) { return at }
            let free = rows.filter { !$0.own && !used($0.box.key, true) }
            return free.first { holds($0.box.key) } ?? (hasOwnRow || free.count < rows.filter { !$0.own }.count ? nil : free.first)
        }

        /// What its views go by for as long as the card is drawn: `id`, or the one it had before the server named it (`keepsPlaces`). Never
        /// one of its rows, for one from before them can come in.
        var place: String { stood ?? id }
        fileprivate(set) var stood: String? = nil

        /// The one question before any of it folds: he is in a box of it (the keyboard, a recording), or left words in one (`holds`).
        @MainActor
        func inUse(_ card: OrgListVisit.Card, holds: (_ box: String) -> Bool) -> Bool {
            rows.contains { holds($0.box.key) || card.isOpen([OrgLightCard.usedKey($0.box.key, own: true), OrgLightCard.usedKey($0.box.key, own: false)]) }
        }
        /// The place of its parts among the page's (`OrgCardWindow`).
        var headKey: String { "\nreq\n\(place)" }
        var writeKey: String { "\nwrite\n\(place)" }
        var liveKey: String { "\nlive\n\(place)" }
        /// He opened its line (`OrgListVisit.Card.open`).
        var foldKey: String { "\nhandled\n\(place)" }
        /// Handled whole, he opened it from its own line in the card's.
        var lineKey: String { "\nline\n\(place)" }
    }

    /// A Request the server has named since (`was`: the card as it was drawn) stands in the place it had, with the box he may be in.
    mutating func keepsPlaces(of was: OrgLightCard) {
        let now = Set(requests.map(\.id))
        for i in requests.indices {
            if let same = was.requests.first(where: { $0.id == requests[i].id }) { requests[i].stood = same.stood; continue }
            let rows = Set(requests[i].rows.map(\.id))
            guard let one = was.requests.first(where: { q in !now.contains(q.id) && q.rows.contains { rows.contains($0.id) } }),
                  !requests[..<i].contains(where: { $0.place == one.place }) else { continue }
            requests[i].stood = one.place
        }
    }

    /// He pressed Expand all: what comes to stand there later opens too, till he folds one.
    static let allKey = "\nall"
    /// Whether `q`, handled whole, is drawn whole in the card's open line, or is a line of its own there: one he opened is, and one he writes in.
    @MainActor
    func opens(_ q: Request, _ his: OrgListVisit.Card, holds: (_ box: String) -> Bool) -> Bool {
        his.isOpen([Self.allKey, q.lineKey]) || q.inUse(his, holds: holds)
    }
    /// His press on the card's line. The only Request in it opens whole at once; what comes or goes later turns none of them.
    @MainActor
    func turnPast(_ his: OrgListVisit.Card, open: Bool) {
        if open, past.count == 1 { his.set(past.map(\.lineKey), open: true) }
        his.set([Self.pastKey], open: open)
    }
    /// His press on one of its lines (`q`), or on the key that turns them all (nil).
    @MainActor
    func turn(_ q: Request?, _ his: OrgListVisit.Card, open: Bool) {
        guard let q else {
            his.set([Self.allKey], open: open)
            return his.set(past.map(\.lineKey), open: open)
        }
        if !open, his.isOpen([Self.allKey]) {
            his.set(past.map(\.lineKey), open: true)
            his.set([Self.allKey], open: false)
        }
        his.set([q.lineKey], open: open)
    }

    /// The places of the card's own parts, and its line for the Requests that are handled whole.
    static let headKey = "\nhead", footKey = "\nfoot", pastKey = "\npast"

    /// He opened all of a long answer, or of a message of his over an answer that waits (`OrgListVisit.Card.open`).
    static func fullKey(_ box: String) -> String { "\nfull\n\(box)" }
    /// He is in the input box of reply `box`, its Request's or (`own`) the one in the question's last row: the keyboard, words, pictures or
    /// a recording.
    static func usedKey(_ box: String, own: Bool) -> String { "\nused\(own ? "own" : "")\n\(box)" }
    static func wordsKey(_ box: String, _ message: String) -> String { "\nwords\n\(box)\(message)" }

    /// The Request the agent writes in now: that of his message `his` it answers, else the last that stands. Nil: none does.
    func writing(_ his: String?) -> Request? {
        his.flatMap { m in live.last { $0.rows.contains { $0.box.messages.contains { $0.id == m } } } } ?? live.last
    }

    /// `rows`, in the order of time, by their Request. One the server puts in none is a Request of its own, unless it goes on
    /// under one that stands: his words sent on a reply of it (`sent`), or in answer to a message of it, or that wait for nothing.
    static func grouped(_ rows: [Row], sent: [OrgThreadSent], in requests: OrgRequests) -> [Request] {
        var out: [Request] = [], at: [Int?] = []
        func under(_ r: Row) -> Int? {
            guard r.request == nil, r.box.kind == .waiting else { return nil }
            if let on = sent.last(where: { $0.row == r.box.key || $0.filed == r.box.key })?.on?.box, let i = out.lastIndex(where: { $0.rows.contains { $0.box.key == on } }) { return i }
            let to = Set(r.box.messages.flatMap { [$0.re, $0.replyTo?.id] }.compactMap { $0 }).subtracting(["description", OrgThreadBoxes.Ref.wholeThread.re])
            if !to.isEmpty, let i = out.lastIndex(where: { $0.rows.contains { !to.isDisjoint(with: $0.box.messages.map(\.id) + [$0.box.key] + [$0.box.named?.id].compactMap { $0 }) } }) { return i }
            return r.settled ? out.indices.last : nil
        }
        for r in rows {
            if let i = r.request.flatMap({ n in at.firstIndex { $0 == n } }) ?? under(r) { out[i].rows.append(r); continue }
            at.append(r.request)
            out.append(Request(id: r.request.map { requests.list[$0].id ?? requests.list[$0].ids.first ?? "#\($0)" } ?? r.id, title: r.titled.title, about: r.titled.about, name: r.name, rows: [r]))
        }
        for i in out.indices { place(&out[i].rows) }
        return out
    }

    /// Which question has the row for his own answer, and whose words stand over an answer that waits.
    private static func place(_ rows: inout [Row]) {
        // Once he wrote under a question he answered, the box is below his words, as in a chat.
        let last = rows.lastIndex { !$0.box.messages.isEmpty } ?? -1
        for i in rows.indices where !rows[i].folded && rows[i].decision != nil {
            rows[i].own = rows[i].state == .decides || (rows[i].settled && last <= i)
        }
        var told: Set<String> = []
        for i in rows.indices where !rows[i].folded && rows[i].box.messages.isEmpty {
            guard let his = rows[..<i].last(where: { !$0.box.messages.isEmpty }), his.folded, told.insert(his.id).inserted else { continue }
            rows[i].over = his.box.messages
        }
    }
}
