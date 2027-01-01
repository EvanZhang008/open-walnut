import Foundation

/// What his choice, or words of his, reads on a card of the lighter page: with what he pressed on, every answer of that Request he
/// has had on his screen (`OrgThreadItems.reach`). They read so from his press on, in the same frame, not only once the server
/// answered; what it did not take waits for him again. Pure.
struct OrgLightBesides: Equatable {
    private struct Press: Equatable {
        let id: UUID
        /// The replies, by their names.
        let names: Set<String>
        let at: String
        /// When the thread was last written, as he pressed.
        let was: String
        var taken = false
    }
    private var all: [String: [Press]] = [:]

    /// `names`: what a press on card `t` reads now. Nil: nothing.
    mutating func press(_ t: OrgThread, _ names: Set<String>, now: Date = Date()) -> UUID? {
        guard !names.isEmpty else { return nil }
        let one = Press(id: UUID(), names: names, at: OrgThreadModel.stamp(now), was: t.updatedAt)
        all[t.id] = (all[t.id] ?? []).filter { !$0.taken || $0.was == t.updatedAt } + [one]
        return one.id
    }

    /// How the press went. One the server took stands till the thread is read with it; one kept for later (`queued`) stands too.
    mutating func went(_ id: UUID?, on thread: String, _ outcome: OrgThreadsStore.FollowUpOutcome) {
        guard let id, let i = all[thread]?.firstIndex(where: { $0.id == id }) else { return }
        switch outcome {
        case .taken: all[thread]?[i].taken = true
        case .queued: break
        case .notSent, .elsewhere: all[thread]?.remove(at: i)
        }
    }
    /// He took it back.
    mutating func back(_ id: UUID?, on thread: String) { went(id, on: thread, .elsewhere) }

    /// `t` as its card is drawn. `live`: the thread as the list has it now.
    func drawn(_ t: OrgThread, live: @autoclosure () -> OrgThread?) -> OrgThread {
        guard let its = all[t.id], !its.isEmpty else { return t }
        let now = live()?.updatedAt
        return its.reduce(t) { t, one in
            if one.taken, let now, now != one.was { return t }
            return OrgThreadItems.reading(t, ids: one.names, now: one.at, how: "reply")
        }
    }

    /// What words to the reply `ref` names read: that one, and what they reach of its Request. `drew`: how far the card went.
    @MainActor
    static func names(_ ref: OrgThreadBoxes.Ref, _ text: String, on t: OrgThread, drew: String?) -> Set<String> {
        guard let seen = ref.seen(upTo: drew, on: t) else { return [] }
        return Set(OrgThreadItems.reach(text, pick: nil, on: t, drew: drew).map { OrgThreadItems.ofRequest(t, of: seen.ids, $0) } ?? seen.ids)
    }
}
