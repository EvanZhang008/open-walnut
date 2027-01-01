import Foundation

/// What the user is through with goes into one line, "> Acknowledged", in the new look of the chat's cards: an answer,
/// and once every card of its reply is in there, the user's message the reply answers with the work between them. Several
/// in a row are one line; a message that wears an emoji goes with a neighbour that is in one. A tap shows them all.
///
/// Over the rows as they are laid out, in their order, and never in front of the user: what stands there now goes in only by
/// `TimelineCards.folded`, which the list adds to once none of it is on screen (`Due`). Pure.
enum TimelineCardFold {
    /// One that goes in at `at`, or the first time after that none of `rows` is on screen.
    struct Due: Equatable {
        let key: String
        let at: Date
        let rows: Set<String>
        /// The card it is, whose box may be in use; nil: a message of the user's.
        var card: String?
    }

    /// The one that goes in now: its time is over, nothing that would go with it is on screen (`shown`), and he writes nothing on it. One
    /// at a time, for the rows come closer together as it goes, and then others stand on the screen. Pure.
    static func next(_ due: [Due], now: Date, shown: Set<String>, writes: (String?) -> Bool) -> String? {
        due.first { $0.at <= now && $0.rows.isDisjoint(with: shown) && !writes($0.card) }?.key
    }

    /// The one question before card `card` goes into a line: he is in its box (`open`: the card whose box is open), whichever of its rows
    /// that is, or left words there (`holds`). Pure.
    static func inUse(_ card: String, open: String?, holds: Bool) -> Bool { open == card || holds }

    struct Kept: Equatable {
        /// The rows that stand in a closed line, each with that line's row.
        var hid: [String: String] = [:]
        /// The cards that stand under an open line, by that line's row.
        var shown: [String: Set<String>] = [:]
        var due: [Due] = []
    }

    /// `TimelineCards.folded` of a message of the user's that wears an emoji.
    static func key(ofMessage id: String) -> String { "his|\(id)" }
    /// The line that begins at `row`.
    static func lineID(_ row: String) -> String { "\(row)-acks" }

    private struct Unit {
        enum Kind {
            case card(TimelineCardLit, message: String)
            case his(ChatMessage)
            case step
            /// Anything else; `message`: the reply it is a part of.
            case other(message: String)
        }
        var kind: Kind
        var rows: [TimelineRow]
        var id: String { rows[0].id }
        /// Its lead: the last unit of the reply it goes with. Nil: it is no lead.
        var reply: String?

        var card: TimelineCardLit? { if case .card(let c, _) = kind { return c } else { return nil } }
        var his: ChatMessage? { if case .his(let m) = kind { return m } else { return nil } }
        var isStep: Bool { if case .step = kind { return true } else { return false } }
        /// The reply it is a part of.
        var message: String? {
            switch kind {
            case .card(_, let m), .other(let m): return m
            default: return nil
            }
        }
    }

    static func folded(_ rows: [TimelineRow], cards: TimelineCards, his: [String: ChatMessage], expanded: Set<String>,
                       line: (_ id: String, _ open: Bool) -> TimelineRow) -> (rows: [TimelineRow], kept: Kept) {
        guard rows.contains(where: { $0.card?.light != nil }) else { return (rows, Kept()) }
        var units = lead(once(units(rows, his)))
        let done = marks(units, cards, nil)

        var kept = Kept()
        for (i, u) in units.enumerated() where !done[i] {
            guard let due = when(u, cards) else { continue }
            let then = marks(units, cards, due.key)
            let going = units.indices.filter { then[$0] && !done[$0] }
            guard !going.isEmpty else { continue }
            kept.due.append(Due(key: due.key, at: due.at, rows: Set(going.flatMap { units[$0].rows.map(\.id) }), card: u.card == nil ? nil : u.rows[0].card?.id))
        }

        var out: [TimelineRow] = [], i = 0
        while i < units.count {
            guard done[i] else { out += units[i].rows; i += 1; continue }
            let id = lineID(units[i].id), open = expanded.contains(id)
            out.append(line(id, open))
            while i < units.count, done[i] {
                if open {
                    out += units[i].rows
                    if let card = units[i].rows.first?.card?.id { kept.shown[id, default: []].insert(card) }
                } else { for r in units[i].rows { kept.hid[r.id] = id } }
                units[i].rows = []
                i += 1
            }
        }
        return (out, kept)
    }

    // MARK: - The parts

    private static func units(_ rows: [TimelineRow], _ his: [String: ChatMessage]) -> [Unit] {
        var out: [Unit] = []
        for row in rows {
            let message = TimelineRow.messageID(fromRowID: row.id)
            if let lit = row.card?.light {
                if out.last?.rows[0].card?.id == row.card?.id { out[out.count - 1].rows.append(row) } else { out.append(Unit(kind: .card(lit, message: message), rows: [row])) }
            } else if let m = his[message] {
                if out.last?.his?.id == m.id { out[out.count - 1].rows.append(row) } else { out.append(Unit(kind: .his(m), rows: [row])) }
            } else {
                out.append(Unit(kind: row.content.isStepRow ? .step : .other(message: message), rows: [row]))
            }
        }
        return out
    }

    /// His words on a card's answer stand there, never in the chat's flow too, once the session has them.
    private static func once(_ units: [Unit]) -> [Unit] {
        let written = units.filter { $0.card != nil }.flatMap { u in u.rows.compactMap(said).filter { !$0.said.asked } }
        guard !written.isEmpty else { return units }
        return units.filter { u in
            guard let m = u.his, m.failed != true, m.pending != true,
                  !u.rows.contains(where: { if case .queuedNotice = $0.content { return true } else { return false } }) else { return true }
            return !written.contains { $0.said.said.isSame(as: m, on: $0.thread) }
        }
    }

    private static func said(_ row: TimelineRow) -> (said: TimelineCardSaid, thread: String)? {
        guard case .threadCard(let c) = row.content, case .said(let s) = c.part else { return nil }
        return (s, c.threadId)
    }

    /// Finds what leads to each reply with cards: his nearest message above it, those right above that one a card of the reply answers too,
    /// and the work between them. What stands there is not said again on the cards.
    private static func lead(_ all: [Unit]) -> [Unit] {
        var units = all, i = 0
        while i < units.count {
            guard case .card(_, let reply) = units[i].kind else { i += 1; continue }
            // The reply may begin with words of no thread.
            var first = i, last = i
            while first > 0, units[first - 1].message == reply { first -= 1 }
            while last + 1 < units.count, units[last + 1].message == reply { last += 1 }
            let asks = units[first...last].flatMap { u in u.rows.compactMap(said).filter { $0.said.asked } }
            var at = first, top: Int?
            while at > 0 {
                let u = units[at - 1]
                if let m = u.his {
                    guard top == nil || asks.contains(where: { $0.said.said.isSame(as: m, on: $0.thread) }) else { break }
                    top = at - 1
                } else if !u.isStep { break }
                at -= 1
            }
            let from = top ?? at
            for k in from..<first { units[k].reply = reply }
            let above = units[from..<first].compactMap(\.his)
            if !above.isEmpty {
                for k in first...last where units[k].card != nil {
                    units[k].rows.removeAll { r in said(r).map { s in s.said.asked && above.contains { s.said.said.isSame(as: $0, on: s.thread) } } ?? false }
                }
            }
            i = last + 1
        }
        return units
    }

    // MARK: - Which go in

    /// Which units stand in a line, and with `also` were it in `TimelineCards.folded` too.
    private static func marks(_ units: [Unit], _ cards: TimelineCards, _ also: String?) -> [Bool] {
        var whole: [String: Bool] = [:]
        for u in units {
            guard let message = u.message else { continue }
            // Words of the reply on no card still answer him: his message stays over them.
            whole[message] = (whole[message] ?? true) && (u.card.map { $0.done || $0.key == also } ?? false)
        }
        var done = units.map { u -> Bool in
            if let c = u.card { return c.done || c.key == also }
            return u.reply.map { whole[$0] == true } ?? false
        }
        // Twice: a run of them between two lines.
        for _ in 0..<2 {
            for i in units.indices where !done[i] && liked(units[i], cards, also) {
                if (i > 0 && done[i - 1]) || (i + 1 < units.count && done[i + 1]) { done[i] = true }
            }
        }
        return done
    }

    /// His message with an emoji that leads to no card: nothing more comes for it. One that came on this visit waits its minute.
    private static func liked(_ u: Unit, _ cards: TimelineCards, _ also: String?) -> Bool {
        guard u.reply == nil, let m = u.his, let at = wore(m) else { return false }
        let key = key(ofMessage: m.id)
        return at < cards.opened || cards.folded.contains(key) || also == key
    }

    /// When his message got its emoji. Nil: it has none.
    private static func wore(_ m: ChatMessage) -> Date? {
        guard let one = m.reactions?.list.last else { return nil }
        return WalnutTask.parseISO(one.at) ?? WalnutTask.parseISO(m.createdAt) ?? .distantPast
    }

    private static func when(_ u: Unit, _ cards: TimelineCards) -> (key: String, at: Date)? {
        if let c = u.card { return c.since.map { (c.key, $0.addingTimeInterval(OrgAckStay.holdSeconds)) } }
        guard u.reply == nil, let m = u.his, let at = wore(m), at >= cards.opened else { return nil }
        return (key(ofMessage: m.id), at.addingTimeInterval(OrgAckStay.holdSeconds))
    }
}
