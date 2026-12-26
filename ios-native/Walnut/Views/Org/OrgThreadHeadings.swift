import Foundation

/// Where each box of a card stands among his Requests (`OrgThread.requests`), for the heading over it: the
/// title and the grey line stand once, in the first box drawn of a Request, and again only where the box
/// before is of another one. Which messages are one Request is the server's word alone.
enum OrgThreadHeadings {
    struct Place: Equatable {
        let request: OrgThreadRequest
        /// The heading is drawn in this box. False: it stands in a box right above.
        let heads: Bool
    }

    /// The place of each box of `drawn` (what is on the card now, in order: never one inside a folded line),
    /// by its key; none for a box of no Request, which is drawn as it was. Pure.
    static func places(_ drawn: [OrgThreadBoxes.Box], in requests: [OrgThreadRequest]) -> [String: Place] {
        guard !requests.isEmpty else { return [:] }
        var at: [String: Int] = [:]
        for (i, r) in requests.enumerated() { for id in r.ids where at[id] == nil { at[id] = i } }
        var out: [String: Place] = [:]
        var before: Int?
        for b in drawn {
            // One of the agent's with none of his words over it is of the message it is stored under.
            let i = b.messages.lazy.compactMap { at[$0.id] }.first ?? (b.messages.isEmpty ? b.named.flatMap { at[$0.re] } : nil)
            if let i { out[b.key] = Place(request: requests[i], heads: i != before) }
            before = i
        }
        return out
    }
}
