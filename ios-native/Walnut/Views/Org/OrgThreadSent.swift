import Foundation

/// Words he sent to a thread, a message of his on its card from his press on (the web's sent-in-place.ts), till
/// the thread's own copy of them is drawn there and takes the row's place. One the server did not take is no
/// message: its record goes, and the words are in his field again. One the server holds for his Mac is on disk
/// with the other held sends (`HeldSessionSends`), so it stands here after a restart too.
struct OrgThreadSent: Equatable {
    /// The row it is drawn as, an id of the phone's own.
    let row: String
    /// His words as they are drawn; nil once the thread's own copy is on the card.
    var message: OrgThreadMessage?
    /// The send's own id, which the server keeps on the message it files (`OrgThreadMessage.key`).
    var key = ""
    /// The server holds it for his Mac.
    var held = false
    /// When the server took it; nil while it is on its way.
    var takenAt: Date? = nil
    /// The thread's own message it is now.
    var filed: String? = nil
    /// The reply it answers, on a card that says there what he did (`OrgLightCard`); nil: a message of its own.
    var on: On? = nil
    /// It reached the server, which says in a read begun since that the question is still his to decide: it answered it not.
    var asks = false

    /// What he did on one reply: his words, or the choice he took.
    struct On: Codable, Equatable {
        /// The box it stands in, and which reply that box drew then: a box can come to draw another.
        let box: String
        let reply: String
        /// His words as that reply says them. With no option either, he acknowledged its question.
        var said: String? = nil
        var option: OrgThread.Option? = nil
        /// The look at the page he did it in (`OrgLightCard.Visit.id`): the next one goes by what the server says.
        var visit: UUID? = nil
        /// That reply's own id; nil: a question no reply holds.
        var id: String? = nil
        /// The one thing it answers (`OrgLightCard.thing`).
        var thing: String? = nil

        /// `t` still lists it as his to decide.
        func asks(on t: OrgThread) -> Bool {
            guard let id else { return t.state == "needs" && t.status5?.boxes?["decision"] == "decide" && reply == "\(t.ask ?? "")\n\(t.replyAt ?? "")" }
            return t.status5?.messages?[id] == "decide"
        }
    }

    /// How far it got.
    enum Stage: Int {
        case sending, held, taken
        /// What the row says of it; once taken, what any question of his says.
        var word: String? {
            switch self {
            case .sending: return "Sending"
            case .held: return SessionQueuedMessage.statusNote(status: "held", stage: nil)
            case .taken: return nil
            }
        }
    }
    var stage: Stage { held ? .held : takenAt == nil ? .sending : .taken }

    /// One the server holds, as it was drawn at his press.
    init(held message: OrgThreadMessage, key: String, on: On? = nil) { row = message.id; self.message = message; self.key = key; held = true; self.on = on }

    /// `text` as a message of `t`, the newest there. `ref`: what he wrote it on.
    init(_ text: String, on t: OrgThread?, ref: OrgThreadBoxes.Ref?, says: On? = nil, now: Date) {
        // Never before what he answers, whatever the phone's clock says.
        let at = ([OrgThreadModel.stamp(now)] + (t.map { [OrgAckStay.changedAt($0)] + $0.messages.map(\.at) } ?? [])).max()!
        var m = OrgThreadMessage(id: "sending-\(UUID().uuidString)", at: at, text: text, via: "follow-up")
        if let ref {
            m.re = ref.re
            m.inBox = true
            m.replyTo = t.flatMap { Self.target(ref, in: $0) }
        }
        row = m.id
        message = m
        on = says
    }

    /// The agent's message `ref` names, by its id.
    private static func target(_ ref: OrgThreadBoxes.Ref, in t: OrgThread) -> OrgThreadMessage.Target? {
        guard let name = ref.reply else { return nil }
        let kept = ref.re == "opener" ? t.opener?.replies : t.messages.first { $0.id == ref.re }?.replies
        guard let r = kept?.list.first(where: { $0.name == name }), let id = OrgThreadItems.idOf(r, first: t.opener?.id) else { return nil }
        return .init(id: id)
    }

    /// The message of `t` that is a choice he pressed and nothing more: the question says what he chose, so it stands nowhere else. Nil: it
    /// has words or a picture of his with it, or is no choice. Pure.
    func onlyPick(on t: OrgThread) -> String? {
        guard let label = on?.option?.label.trimmingCharacters(in: .whitespacesAndNewlines),
              let m = t.messages.first(where: { $0.id == filed }) ?? message, m.text == label, m.images?.isEmpty != false else { return nil }
        return m.id
    }

    /// The message of `t` filed under this send, by the send's id alone: he may say the same twice, or two at once.
    func filedAs(_ t: OrgThread) -> String? {
        key.isEmpty ? nil : t.messages.first { $0.key == key }?.id
    }

    /// It is still looked for after a read begun at `asked` that did not have it: on its way, held, or taken
    /// since. One taken before was filed by then, under no name of ours (an older server) or on another card: the
    /// card's "Follow up sent" line says it. Pure.
    func waits(read asked: Date) -> Bool { held || takenAt.map { $0 > asked } ?? true }

    /// After a read begun at `asked`: `live`, the thread as it brought it, and `drawn`, as the card had it by
    /// then. Nil: it stands no more. Pure.
    func read(asked: Date, live: OrgThread?, drawn: OrgThread?) -> OrgThreadSent? {
        var s = self
        if s.filed == nil, let live { s.filed = s.filedAs(live) }
        // His message can be there and the question be his still: only what the server says of the question tells.
        if let on, let live, !waits(read: asked) { s.asks = on.asks(on: live) }
        // On the card as the thread's own: only which row that is drawn in is still needed.
        if let id = s.filed, drawn?.messages.contains(where: { $0.id == id }) == true { s.message = nil }
        if s.filed != nil || s.waits(read: asked) { return s }
        // The reply that says what he did says it on, whatever the server calls his message: never a press that springs back.
        guard s.on != nil else { return nil }
        s.message = nil
        return s
    }

    /// What became of one the server held (`HeldSessionSends.settled`): there, the next read has it; not, its
    /// words are in the field again. Pure.
    static func settled(_ all: [OrgThreadSent], key: String, delivered: Bool, now: Date) -> [OrgThreadSent] {
        all.compactMap { s in
            guard s.held, s.key == key, s.filed == nil else { return s }
            guard delivered else { return nil }
            var s = s
            s.held = false
            s.takenAt = now
            return s
        }
    }

    /// `row` goes under the send id `key`. The same send tried again (Walnut ended before it knew the first had
    /// been taken) is the row that stands for it already. The row it is, and the rows then. Pure.
    static func named(_ all: [OrgThreadSent], row: String?, key: String) -> (row: String?, all: [OrgThreadSent]) {
        guard let row else { return (nil, all) }
        var all = all
        if let old = all.firstIndex(where: { $0.key == key && $0.row != row }) {
            all[old].held = false
            if let on = all.first(where: { $0.row == row })?.on { all[old].on = on }
            let kept = all[old].row
            all.removeAll { $0.row == row }
            return (kept, all)
        }
        if let i = all.firstIndex(where: { $0.row == row }) { all[i].key = key }
        return (row, all)
    }

    /// Those of `all` that stand on the card as it is drawn (`drawn`): its own message (`filed`), or a row of
    /// its own (`filed` nil); one that a reply of the card says (`on`) stands with it. `live`: the thread as last read. One filed once and gone from there since (moved
    /// to another card) stands no more. Pure.
    static func standing(_ all: [OrgThreadSent], on drawn: OrgThread, live: OrgThread?) -> [OrgThreadSent] {
        all.compactMap { s in
            var s = s
            let was = s.filed
            s.filed = s.filedAs(drawn)
            if s.filed != nil { return s }
            if s.on != nil { return s }
            return s.message != nil && (was == nil || live?.messages.contains { $0.id == was } == true) ? s : nil
        }
    }

    /// `t` with the filed ones drawn as the rows they took over, so nothing on the card is built anew. Pure.
    static func drawn(_ t: OrgThread, _ sent: [OrgThreadSent]) -> OrgThread {
        var t = t
        for s in sent {
            if let id = s.filed, let i = t.messages.firstIndex(where: { $0.id == id }) { t.messages[i].drawnAs = s.row }
        }
        return t
    }
}
