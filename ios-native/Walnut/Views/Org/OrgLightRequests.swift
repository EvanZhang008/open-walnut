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

        /// What tells it from the card's others for as long as the card stands: the server can name it later (`id`), and a box in it may
        /// not be made anew for that.
        var place: String { rows.first?.id ?? id }
        /// The place of its parts among the page's (`OrgCardWindow`).
        var headKey: String { "\nreq\n\(place)" }
        var writeKey: String { "\nwrite\n\(place)" }
        var liveKey: String { "\nlive\n\(place)" }
        /// He opened its line (`OrgListVisit.Card.open`).
        var foldKey: String { "\nhandled\n\(place)" }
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
            out.append(Request(id: r.request.map { requests.list[$0].id ?? "#\($0)" } ?? r.id, title: r.titled.title, about: r.titled.about, name: r.name, rows: [r]))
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
