import Foundation

/// How the greyed cards go together: they fade, then what is below glides up.
enum OrgAckStayMotion {
    static let fadeSeconds: Double = 0.23
    static let glideSeconds: Double = 0.35
}

/// A card the user acknowledges in a list stays where it is, greyed, until the list's one timer runs out,
/// then every greyed card of that list leaves together (experiment `threads_ack_stays`; the web's
/// rule for the phone: a card that greys and leaves after three seconds goes while the user reads the
/// next one, so each stays one minute). With Clear all (`threads_ack_clear`) no timer runs: the page stays
/// still and they leave when the user presses that key. The phone's twin of the web's
/// `web/src/components/org/ack-stay.ts` (ACK_STAY_MS).
///
/// The server gets each Acknowledge at once; a greyed card is only the list's own picture of it,
/// drawn from the row as it stood at the press (`drawn`), so it keeps its group, its place and its
/// size, and nothing leaves until the timer ends. One timer per list, `holdSeconds` from the latest
/// press that counted. A greyed card that gets news is drawn as the list holds it again (`settle`):
/// a change to read, the thread gone, or the thread back for the user (a reopen, a refused write). A
/// refused write also takes back the time its press added (`refuse`). A choice on a decision (an
/// option tapped, text typed in the decision's field) stays the same way (`choose`, OrgAckStayChoice.swift):
/// the card drawn as at the choice, greyed whole or only its decision box, until the timer or
/// something newer for the user. Pure: the page holds it.
enum OrgAckStay {
    /// The label of the key that folds every acknowledged card; the short one where there is no room.
    static let hideAll = "Hide all acknowledged", hideAllShort = "Hide all"

    /// A group's greyed cards as its head says them (web ThreadGroupHead.tsx groupStayed): an
    /// Acknowledge is "acknowledged", any other press that greys a card whole (a reply, a
    /// choice) "handled". The phone holds no greyed card its node closed (the web's "closed").
    struct Greyed: Equatable {
        var acked = 0
        var handled = 0
        /// Kept in its place (the user wrote in it) while its thread is in another group now.
        var moved = 0
        var total: Int { acked + handled + moved }
    }

    /// What a head says of them: "2 acknowledged", "1 handled", "2 acknowledged, 1 handled" (web
    /// stayedWords, without its middle dot). Pure.
    static func stayedWords(_ g: Greyed) -> String {
        [g.acked > 0 ? "\(g.acked) acknowledged" : "", g.handled > 0 ? "\(g.handled) handled" : "", g.moved > 0 ? "\(g.moved) moved" : ""]
            .filter { !$0.isEmpty }.joined(separator: ", ")
    }

    static let experimentID = "threads_ack_stays"
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) }

    /// How long the greyed cards stay after the last Acknowledge in the list (DEBUG: a UI test sets a
    /// shorter one with `-walnut.debugAckStaySeconds`, so it sees the timer run out).
    static let holdSeconds: TimeInterval = {
        #if DEBUG
        let t = UserDefaults.standard.double(forKey: "walnut.debugAckStaySeconds")
        if t > 0 { return t }
        #endif
        return 60
    }()
    /// The group head's pie of the time left moves in this many steps (one each 5 s).
    static let pieSteps = 12

    /// His Acknowledge of a card, or of what may take it from its group (an answer's, "Acknowledge
    /// all"). Holding words read (`ackHeld`) send the card back to its work, never acknowledged.
    static func isAcknowledge(_ edit: OrgThreadEdit?) -> Bool {
        switch edit {
        case .acknowledge?, .ackAnswer?, .ackAnswers?: return true
        default: return false
        }
    }

    /// `now` stands acknowledged since `was` (the row at his press): closed, or held as known by a
    /// mark it did not carry then (a card back for him keeps its old `ackedAt`). Pure.
    static func acked(_ now: OrgThread, since was: OrgThread) -> Bool {
        (now.closed != nil && was.closed == nil) || (now.ackedAt != nil && now.ackedAt != was.ackedAt)
    }

    /// What he reads on a thread, as one value: its newest change for him and how many messages it
    /// holds. His Acknowledge's own marks (`closed`, read marks, `updatedAt`) are left out, and a
    /// read that brings an answer cut or whole reads the same. Pure.
    static func readBase(_ t: OrgThread) -> String {
        "\(changedAt(t))|\(readMessages(t).count)"
    }

    /// The newest change he reads on a thread (the time half of `readBase`). Pure.
    static func changedAt(_ t: OrgThread) -> String {
        var last = t.createdAt
        func see(_ v: String?) { if let v, v > last { last = v } }
        see(t.replyAt)
        see(t.opener?.at)
        // Every reply on the card, under its first post and under his words from a box too: the server serves
        // one of them as the summary, another once he answered a question the card kept, and one that stood
        // here already is no news (2026-12-26).
        for replies in [t.opener?.replies] + t.messages.map(\.replies) {
            for r in replies?.list ?? [] where !r.onlyTells { see(r.at) }
        }
        for m in readMessages(t) {
            see(m.at)
            see(m.answer?.at)
        }
        return last
    }

    /// His own words from a box's field while they wait for an answer are the press that greyed
    /// the card (threads_box_input), never news to him (the web's readBase). Pure.
    private static func readMessages(_ t: OrgThread) -> [OrgThreadMessage] {
        t.messages.filter { !OrgThreadEntries.typedInBox($0) || $0.answer != nil }
    }

    /// Something newer for him on `now` than on `was` (the row at his choice): his own words filed
    /// since, waiting for an answer, left out, so the server filing his choice, marking the answers
    /// before it read or moving the card is no news; an answer or update of the node's after it is
    /// (web ack-stay.ts newerForHim). Pure.
    static func newerForHim(_ now: OrgThread, was: OrgThread) -> Bool {
        let had = Set(was.messages.map(\.id))
        var t = now
        t.messages = now.messages.filter { had.contains($0.id) || $0.answer != nil }
        return changedAt(t) > changedAt(was)
    }

    /// The section a card is drawn in (`OrgThreadModel.Sections`), the one Watching repeats left out:
    /// a card his press takes from it has left his view there. Pure.
    static func place(_ id: String, in s: OrgThreadModel.Sections) -> String? {
        let all: [(String, [OrgThread])] = [("triage", s.triage), ("open", s.open), ("snoozed", s.snoozed), ("working", s.working),
                                            ("waiting", s.waiting), ("known", s.known), ("finished", s.finished),
                                            ("closed", s.closed), ("archived", s.archived)]
        return all.first { $0.1.contains { $0.id == id } }?.0
    }

    /// The ack ids his press reads on a card (a box's or an entry's Acknowledge, "Acknowledge all"). Pure.
    static func ackIDs(_ edit: OrgThreadEdit) -> [String] {
        switch edit {
        case .ackAnswer(let id, _): return [id]
        case .ackAnswers(let seen): return seen.flatMap(\.ids)
        default: return []
        }
    }

    /// One card he pressed on: the row as the list drew it at his press, what he read on it then, and
    /// the section it stood in. `whole`: his press takes the card from there (the list's own
    /// prediction, `OrgThreadModel.optimistic`), so it is greyed at once, drawn as it stood, and
    /// `pending` until its write lands; `out`: the list has shown it gone from there. Else only
    /// `boxes` (the ack ids of the boxes he acknowledged on it, the card staying for him) are greyed,
    /// the card drawn live with what he read since his first press on it undone (`asAtPress`).
    /// `boxes` is kept when the card greys whole, so a refused card press puts back the boxes greyed
    /// before it; `read` are the ack ids the whole press read, greyed as boxes if the server keeps the
    /// card for him after all.
    struct Stay: Equatable {
        var row: OrgThread
        var base: String
        var place: String?
        var pressed: Date
        var out = false
        var whole = true
        var pending = false
        var read: [String] = []
        var boxes: Set<String> = []
        /// The boxes among them his Follow up from the box's own field read, not its Acknowledge
        /// (threads_box_input): they say "Replied".
        var followed: Set<String> = []
        /// Such words read the card's last unread box: the card is the node's turn now and the server
        /// moves it, but it keeps its place (its place fields as at the press, `inPlace`) until the
        /// one timer lets it go with the rest (web ack-stay.ts `kept`).
        var kept = false
        /// His choice on the card's decision greyed it (`choose`): what it says ("Chose <label>",
        /// "Replied"). The card is drawn as it stood at his choice for the whole stay, whatever the
        /// server files meanwhile (web ack-stay.ts stayChose `word`, `said`): greyed whole, or with
        /// another box on it still waiting for him only its decision box (`decisionBox` in `boxes`,
        /// `kept`).
        var word: String? = nil
        /// The press key of the choice that made this stay: a refusal of an older choice never undoes a newer one.
        var choiceKey: String? = nil
        /// His Snooze greyed it (`snooze`; web ack-stay.ts staySnoozed): it stands till he puts it away, takes it
        /// back, or something newer comes for him.
        var snoozed: Snoozed? = nil
        /// His presses on it the server filed (its `ackUndo` record of each), oldest first: what its
        /// Undo takes back (OrgAckStayUndo.swift).
        var taken: [FiledPress] = []
        /// His Undo of one of them is on its way: the list's reads leave the stay as it is until it answers.
        var undoing = false
        /// The Undos he pressed, that one first: they go one after another.
        var undos: [WantsUndo] = []
    }

    /// What a snoozed card says, the time it was snoozed to before ("" for none) and the stay it had (one or
    /// none): its Undo, or a refusal, puts both back.
    struct Snoozed: Equatable {
        let word: String
        let was: String
        let before: [Stay]
        /// When it is his again.
        var until: Date? = nil
    }

    /// The greyed cards and boxes of one list, and the presses that set its timer.
    struct Stays: Equatable {
        /// Set here and by the Undo's own steps (OrgAckStayUndo.swift), never by the page.
        var stays: [String: Stay] = [:]
        /// Each press that counted, by its own key (`"<thread id>\n#<n>"`, one per press): kept after
        /// news takes its card back (it still counted), dropped when that press's write is refused.
        private(set) var presses: [String: Date] = [:]
        /// His presses the server has not answered, by their keys (OrgAckStayUndo.swift). Kept by the lighter page alone.
        var out: [String: Out] = [:]
        private var count = 0

        var isEmpty: Bool { stays.isEmpty }
        /// When the greyed cards and boxes leave: the latest press that counted, plus `holdSeconds`.
        var end: Date? { stays.isEmpty ? nil : presses.values.max().map { $0.addingTimeInterval(OrgAckStay.holdSeconds) } }

        private mutating func counted(_ id: String, at: Date) -> String {
            count += 1
            let key = "\(id)\n#\(count)"
            presses[key] = at
            return key
        }

        /// His Acknowledge of `row` (as the list drew it), reading `read`, that takes the card from
        /// `place`: it greys whole at once, and the one timer starts again. Returns the press's key.
        @discardableResult
        mutating func press(_ row: OrgThread, place: String? = nil, read: [String] = [], at: Date) -> String {
            // Held by his choice: the card's own Acknowledge greys it whole, drawn as at his choice (web stayAcked).
            if var held = stays[row.id], held.word != nil {
                held.whole = true
                stays[row.id] = held
                return counted(row.id, at: at)
            }
            var s = stays[row.id] ?? Stay(row: row, base: OrgAckStay.readBase(row), place: place, pressed: at)
            // His Acknowledge: what it reads says "Acknowledged", whatever words read it before.
            s.followed.subtract(read)
            s.kept = false
            if !s.whole || stays[row.id] == nil {
                s.row = row; s.base = OrgAckStay.readBase(row); s.place = place; s.pressed = at; s.out = false
            }
            s.whole = true
            s.pending = true
            s.read = read
            stays[row.id] = s
            return counted(row.id, at: at)
        }

        /// His Acknowledge of `ids`, boxes of `row` (as the list drew it, in `place`) that leave it
        /// while the card stays for him: they grey in the card, drawn from its row at his first press
        /// on it, and the one timer starts again. Returns the press's key.
        @discardableResult
        mutating func pressBoxes(_ row: OrgThread, ids: [String], place: String? = nil, followed: Bool = false, at: Date) -> String? {
            guard !ids.isEmpty else { return nil }
            var s = stays[row.id] ?? Stay(row: row, base: OrgAckStay.readBase(row), place: place, pressed: at, whole: false)
            s.boxes.formUnion(ids)
            if !s.whole { s.place = place }
            if followed { s.followed.formUnion(ids) } else { s.followed.subtract(ids) }
            stays[row.id] = s
            return counted(row.id, at: at)
        }

        /// His Acknowledge as the list routes it: `card`, the card's own key (also its "Acknowledge all",
        /// which names every entry it reads), else a box's or an entry's own; `takesAway`, the list's
        /// prediction that the press takes the card from where it stands. On a card held by his choice
        /// the card's own key greys it whole, drawn as at his choice, and a box's greys that box alone
        /// (web stayAcked, boxPressAnswered); else a press that takes the card greys it whole, and one
        /// that does not greys the boxes it read. `owes`: a question of his there still waits for its
        /// answer, so what he read greys and the rest of the card stays live, in its place: it is not
        /// done, and he can write on in it. Returns whether it greyed whole and the press's key.
        @discardableResult
        mutating func acknowledge(_ row: OrgThread, ids: [String], card: Bool, takesAway: Bool, owes: Bool = false,
                                  place: String? = nil, at: Date) -> (whole: Bool, key: String?) {
            if heldByChoice(row.id) {
                if card { return (true, press(row, place: place, read: ids, at: at)) }
                if !ids.isEmpty { return (false, pressBoxes(row, ids: ids, place: place, at: at)) }
            }
            if takesAway, !owes || ids.isEmpty { return (true, press(row, place: place, read: ids, at: at)) }
            let key = pressBoxes(row, ids: ids, place: place, at: at)
            if takesAway || owes, var s = stays[row.id], !s.whole { keep(&s, row, place: place); stays[row.id] = s }
            return (false, key)
        }

        /// His Snooze of `row`: the card greys whole where it stands. Returns the press's key.
        mutating func snooze(_ row: OrgThread, word: String, was: String, until: Date? = nil, at: Date) -> String {
            var s = Stay(row: row, base: OrgAckStay.readBase(row), pressed: at, pending: true)
            s.snoozed = Snoozed(word: word, was: was, before: stays[row.id].map { [$0] } ?? [], until: until)
            stays[row.id] = s
            return counted(row.id, at: at)
        }

        /// His Snooze of `id` was taken back, or refused: the card stands as before it.
        mutating func unsnoozed(_ id: String) {
            guard let s = stays[id]?.snoozed else { return }
            stays[id] = s.before.first
            if stays.isEmpty { presses = [:] }
        }

        /// His Follow up from the box `id`'s own field (threads_box_input) read that box: it greys in
        /// the card with "Replied", never the card whole, his words being no Acknowledge of it.
        /// `last`: it was the card's last unread box, so the card keeps its place till the timer
        /// (web stayFollowed). Returns the press's key.
        @discardableResult
        mutating func pressFollowed(_ row: OrgThread, id: String, place: String? = nil, last: Bool, at: Date) -> String? {
            let key = pressBoxes(row, ids: [id], place: place, followed: true, at: at)
            if last, var s = stays[row.id], !s.whole { keep(&s, row, place: place); stays[row.id] = s }
            return key
        }

        /// His choice on the decision of `row` (as the list drew it), saying `word`: the card greys
        /// whole where it stands; with another box on it still waiting for him (`owed`) only its
        /// decision box greys and the card keeps its place. Either way it is drawn as `row` until
        /// the timer, and the timer starts again (web stayChose). Returns the press's key.
        @discardableResult
        mutating func choose(_ row: OrgThread, word: String, owed: Bool, at: Date) -> String {
            let was = stays[row.id]
            var s = Stay(row: row, base: OrgAckStay.readBase(row), place: nil, pressed: at, whole: !owed)
            // The boxes he greyed before it stay greyed as he saw them (`row` draws them so).
            s.boxes = was?.boxes ?? []
            s.followed = was?.followed ?? []
            // His presses filed before it keep their Undo, and an Undo on its way its guard (web stayChose keeps `was`).
            s.taken = was?.taken ?? []
            s.undoing = was?.undoing ?? false
            s.undos = was?.undos ?? []
            if owed { s.boxes.insert(OrgAckStay.decisionBox); s.kept = true }
            s.word = word
            let key = counted(row.id, at: at)
            s.choiceKey = key
            stays[row.id] = s
            return key
        }

        /// His choice on `id` (`choose`, press `key`) was refused: the stay is put back as it was
        /// before it (`was`; none: the card is live again), and the time the choice added is taken
        /// back (web refuseChoice). What happened to its boxes meanwhile is read from the stay as it
        /// is now, never from `was`: the boxes greyed since kept, one an Undo put back live staying
        /// live, the filed presses and an Undo on its way kept as they are now.
        mutating func refuseChoice(_ id: String, was: Stay?, press key: String) {
            presses[key] = nil
            // Only the stay this very choice made is undone (a later choice's stay holds its own key).
            if let s = stays[id], s.word != nil, s.choiceKey == key {
                let now = s.boxes.subtracting([OrgAckStay.decisionBox])
                if var w = was {
                    w.boxes = now
                    w.followed = s.followed
                    w.taken = s.taken
                    w.undoing = s.undoing
                    w.undos = s.undos
                    stays[id] = w.whole || !w.boxes.isEmpty ? w : nil
                } else if now.isEmpty {
                    stays[id] = nil
                } else {
                    var back = Stay(row: s.row, base: s.base, place: nil, pressed: s.pressed, whole: false,
                                    boxes: now, followed: s.followed.intersection(now))
                    back.taken = s.taken
                    back.undoing = s.undoing
                    back.undos = s.undos
                    stays[id] = back
                }
            }
            if stays.isEmpty { presses = [:] }
        }

        /// His choice on the card's decision holds it (`choose`). Pure.
        func heldByChoice(_ id: String) -> Bool { stays[id]?.word != nil }

        /// The word his choice greyed the card with: the card's whole grey (`box` false), or its
        /// decision box's alone (`box` true). Pure.
        func choseWord(_ id: String, box: Bool = false) -> String? {
            guard let s = stays[id], let w = s.word else { return nil }
            if box { return !s.whole && s.boxes.contains(OrgAckStay.decisionBox) ? w : nil }
            return s.whole ? w : nil
        }

        /// The card keeps the place it has now (`row`, as the list draws it: boxes greyed before stay
        /// undone in it) and what he read on it now is the base news is measured from.
        private func keep(_ s: inout Stay, _ row: OrgThread, place: String?) {
            s.kept = true
            s.row = row
            s.base = OrgAckStay.readBase(row)
            s.place = place
        }

        /// His press `key` on `id` landed (the list has read the server since). A whole press shown
        /// gone from where it stood stays greyed; kept for him after all (the server owed him more),
        /// what it read greys as boxes in the card, its press still counting. A box press that took
        /// the card from where it stood after all (the server closed or moved it) greys it whole, as
        /// it stood at his first press on it.
        mutating func landed(_ id: String, press key: String, live: OrgThread?, place: String?) {
            guard var s = stays[id] else { return }
            if s.snoozed != nil { s.pending = false; stays[id] = s; return }
            if !s.whole {
                // Kept in its place by his words: the server moving it is what his words did, no grey.
                guard !s.kept, let live, s.place != nil, OrgAckStay.gone(live, s, place) else { return }
                // Moved after his words from a box (the server owed him nothing more on it): it is
                // the node's turn, never his Acknowledge: kept in its place, never greyed whole.
                if !s.followed.isEmpty { keep(&s, s.row, place: s.place); stays[id] = s; return }
                s.whole = true
                s.out = true
                stays[id] = s
                return
            }
            guard s.pending else { return }
            s.pending = false
            if let live, OrgAckStay.gone(live, s, place) { s.out = true; stays[id] = s; return }
            s.whole = false
            s.boxes.formUnion(s.read)
            if s.boxes.isEmpty { stays[id] = nil; presses[key] = nil } else { stays[id] = s }
            if stays.isEmpty { presses = [:] }
        }

        /// His press `key` on `id` was refused: `boxes` nil, the card's (it ungreys, the boxes greyed
        /// before it stay), else those boxes; the time that press added is taken back, whether or not
        /// news had already drawn the card as the list holds it.
        mutating func refuse(_ id: String, boxes ids: [String]? = nil, press key: String) {
            presses[key] = nil
            if stays[id]?.snoozed != nil { unsnoozed(id); return }
            if var s = stays[id] {
                if let ids { s.boxes.subtract(ids); s.followed.subtract(ids) } else { s.whole = false; s.pending = false }
                if s.whole || !s.boxes.isEmpty { stays[id] = s } else { stays[id] = nil }
            }
            if stays.isEmpty { presses = [:] }
        }

        /// His Snooze of one reply (`until` nil: taken back), on a card held as it stood at an earlier press of his.
        mutating func puts(_ id: String, reply: String, until: String?, now: String) {
            guard var s = stays[id] else { return }
            s.row = OrgThreadItems.snoozing(s.row, id: reply, until: until, now: now)
            if let z = s.snoozed {
                s.snoozed = Snoozed(word: z.word, was: z.was, before: z.before.map { b in
                    var b = b
                    b.row = OrgThreadItems.snoozing(b.row, id: reply, until: until, now: now)
                    return b
                }, until: z.until)
            }
            stays[id] = s
        }

        /// "Mark unread" of the replies `names`, on a card held as it stood at an earlier press of his.
        mutating func unreads(_ id: String, _ names: [String]) {
            if let row = stays[id]?.row { stays[id]?.row = OrgThreadItems.unreading(row, ids: Set(names)) }
        }

        /// The timer ran out: these leave (the list draws them as it holds them).
        mutating func release(_ ids: Set<String>) {
            for id in ids { stays[id] = nil }
            if stays.isEmpty { presses = [:] } else { presses = presses.filter { k, _ in !ids.contains(String(k.split(separator: "\n").first ?? "")) } }
            out = out.filter { !ids.contains($0.value.card) }
        }

        mutating func clear() { self = Stays() }

        /// The card stands greyed whole. Pure.
        func greyed(_ id: String) -> Bool { stays[id]?.whole == true }

        /// The ack ids greyed on a card that is not greyed whole (one grey, never two); on one he snoozed,
        /// those greyed before it: they still say "Acknowledged". Pure.
        func greyedBoxes(_ id: String) -> Set<String> {
            guard let s = stays[id], !s.whole else { return stays[id]?.snoozed?.before.first { !$0.whole }?.boxes ?? [] }
            return s.boxes
        }

        /// The greyed boxes his Follow up from their own field read: they say "Replied". Pure.
        func followedBoxes(_ id: String) -> Set<String> {
            greyedBoxes(id).intersection(stays[id]?.followed ?? [])
        }

        /// The rows the list draws: a card greyed whole as it stood at his press, one with greyed boxes
        /// with what he read since his first press on it undone. Pure.
        func drawn(_ live: [OrgThread]) -> [OrgThread] {
            guard !stays.isEmpty else { return live }
            var out = live.map { t in
                guard let s = stays[t.id] else { return t }
                if s.whole || s.word != nil {
                    // Its Description is no part of what he pressed: the words it has now.
                    var row = s.row
                    row.description = t.description
                    // Nor is his watch of it, and the news on it.
                    row.watched = t.watched
                    row.pinned = t.pinned
                    return row
                }
                if s.boxes.isEmpty { return t }
                let drawn = OrgAckStay.asAtPress(t, s.row, boxes: s.boxes)
                return s.kept ? OrgAckStay.inPlace(drawn, was: s.row) : drawn
            }
            // Held by his choice, its row gone from the list (a lead's list holds no thread of a task
            // below that his words took from him): drawn all the same, its groups ordering it where it stood.
            let have = Set(live.map(\.id))
            out += stays.filter { $0.value.word != nil && !have.contains($0.key) }.sorted { $0.key < $1.key }.map { $0.value.row }
            return out
        }

        /// The ids greyed whole. Pure.
        var greyedIDs: Set<String> { Set(stays.filter { $0.value.whole }.keys) }

        /// The cards whose press or Undo the server has not answered. Pure.
        var unanswered: Set<String> { Set(stays.filter { $0.value.pending || $0.value.undoing }.keys).union(out.values.map(\.card)) }

        /// The cards among them greyed whole by a press of his other than Acknowledge (his choice or
        /// reply: `word`): their group's head says "handled" (web ThreadGroupHead.tsx groupStayed). Pure.
        var handledIDs: Set<String> { Set(stays.filter { $0.value.whole && ($0.value.word != nil || $0.value.snoozed != nil) }.keys) }

        /// The cards that leave their place when the timer runs out: greyed whole, or kept by his
        /// words (web releaseIds). Pure.
        var releasedIDs: Set<String> { Set(stays.filter { $0.value.whole || $0.value.kept }.keys) }

        /// The boxes that leave at the timer, of cards not greyed whole: `"<thread id>\n<ack id>"`. Pure.
        var greyedBoxKeys: Set<String> {
            Set(stays.filter { !$0.value.whole }.flatMap { id, s in s.boxes.map { "\(id)\n\($0)" } })
        }

        /// The list reads `live` (`place`: each card's section there). A card greyed whole that the
        /// list shows gone from where it stood is marked `out`; one with news is drawn as the list
        /// holds it, its press still counting: a change he reads, the thread gone, or the card back
        /// where it stood after the list had shown it out (a reopen; never while its own write is on
        /// its way, whose refusal puts it back first). On a card with greyed boxes only news on a
        /// greyed box's own question takes that box out, and his own reply on the card all of them;
        /// the rest of the card is drawn live.
        mutating func settle(_ live: [OrgThread], place: (String) -> String? = { _ in nil },
                             listed: (OrgThread) -> Bool = { $0.shown == true }, now: Date = Date()) {
            for (id, var s) in stays {
                // His Undo is out: its answer ends the stay for that press (`undone`), never a read meanwhile.
                if s.undoing { continue }
                let found = live.first(where: { $0.id == id })
                // Held by his choice: only something newer for him ends it, never what the server files of
                // it (his words, the answers before them read, its state, its group, its row gone).
                if s.word != nil {
                    if let found, OrgAckStay.newerForHim(found, was: s.row) { stays[id] = nil }
                    continue
                }
                guard let row = found else { stays[id] = nil; continue }
                if let z = s.snoozed {
                    // Its time is over too: it is his again.
                    let over = !s.pending && z.until.map { $0 <= now } == true && !OrgThreadModel.snoozedNow(row, now: now)
                    if over || OrgAckStay.newerForHim(row, was: s.row) { stays[id] = nil }
                    continue
                }
                if s.whole {
                    let gone = OrgAckStay.gone(row, s, place(id))
                    if OrgAckStay.readBase(row) != s.base { stays[id] = nil; continue }
                    if s.out && !gone && !s.pending {
                        // Back for him: the boxes he greyed before it go too (its news is his to read).
                        stays[id] = nil
                        continue
                    }
                    if gone { s.out = true }
                } else {
                    // Kept in its place by his words: his again only once the list holds something new
                    // for him on it; listed before the server filed his words is no news (web settleStays).
                    if s.kept, listed(row), OrgAckStay.readBase(row) != s.base { stays[id] = nil; continue }
                    // His own reply on the card reads every answer on it: every greyed box of it ends
                    // (the card moves to Working, its answers drawn as Earlier history).
                    let had = Set(s.row.messages.map(\.id))
                    if row.messages.contains(where: { !had.contains($0.id) && $0.readsNothing != true && !OrgThreadEntries.typedInBox($0) }) { s.boxes = [] }
                    s.boxes = s.boxes.filter { !OrgAckStay.boxNews($0, was: s.row, now: row) }
                }
                if !s.whole && s.boxes.isEmpty { stays[id] = nil } else { stays[id] = s }
            }
            if stays.isEmpty { presses = [:] }
        }
    }

    /// The card stands gone from where his whole press took it: in another section of the list (a
    /// closed card is in Closed, a known one in Acknowledged), else, with no section known, read as
    /// acknowledged since. Pure.
    static func gone(_ live: OrgThread, _ s: Stay, _ place: String?) -> Bool {
        if let was = s.place { return place != was }
        return acked(live, since: s.row)
    }

    /// `drawn` in the group and place `was` (the row at his press) had: the fields that place a card
    /// as they were then (web inPlace's PLACE_FIELDS, with the phone's own: the server's group,
    /// stands and shown, which its groups read, and the keys its orders read). Pure.
    static func inPlace(_ drawn: OrgThread, was: OrgThread) -> OrgThread {
        var t = OrgThreadItems.aside(drawn, as: was)
        t.state = was.state
        t.snoozed = was.snoozed
        t.group = was.group
        t.stands = was.stands
        t.status5 = was.status5
        t.changedAt = was.changedAt
        // The phone reads the server's `shown` for his view, which moves with his words (server and
        // prediction): it stays, with the count and the time that go with it.
        t.shown = was.shown
        t.counted = was.counted
        t.updatedAt = was.updatedAt
        return t
    }

    /// News on the greyed box `ack` itself since `was` (its answer changed or is gone, its node entry
    /// rewritten). Pure.
    static func boxNews(_ ack: String, was: OrgThread, now: OrgThread) -> Bool {
        if ack == "opener" { return now.opener?.at != was.opener?.at }
        if ack == "description" { return OrgThreadEntries.describedAt(now) != OrgThreadEntries.describedAt(was) }
        if OrgThreadItems.isReply(ack) {
            // One that came after his first press on the card is on `now` alone: no news of its own.
            guard let b = OrgThreadItems.reply(ack, on: now) else { return true }
            return OrgThreadItems.reply(ack, on: was).map { $0.at != b.at || $0.text != b.text } ?? false
        }
        guard let a = was.messages.first(where: { $0.id == ack }), let b = now.messages.first(where: { $0.id == ack }) else { return true }
        // By its time only: a read brings a long answer cut or whole (as `readBase`).
        return a.answer?.at != b.answer?.at
    }

    /// `live` with the reads of his greyed `boxes` made since `was` (his first press on it) undone:
    /// those messages' read marks, and the node entries' when a box he greyed is one of them. Every
    /// other read stands (one he made elsewhere, a holding line seen); anything new is drawn as it
    /// comes. Pure.
    static func asAtPress(_ live: OrgThread, _ was: OrgThread, boxes: Set<String>) -> OrgThread {
        var t = OrgThreadItems.unreading(live, ids: boxes)
        let boxes = boxes.filter { !OrgThreadItems.isReply($0) }
        let then = Dictionary(was.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // One answer covers several of his messages: his press named the last and the server read them all.
        let pressed = boxes.compactMap { then[$0]?.answer }
        for i in t.messages.indices where boxes.contains(t.messages[i].id) || pressed.contains(where: { OrgThreadEntries.sameAnswer($0, t.messages[i].answer) }) {
            if let w = then[t.messages[i].id], w.readAt != t.messages[i].readAt { t.messages[i].readAt = w.readAt }
        }
        if !boxes.isSubset(of: Set(then.keys)) { t.entriesRead = was.entriesRead }
        for id in boxes where OrgThreadItems.lists(id, was) { OrgThreadItems.relisting(&t, id, as: was) }
        return t
    }

    /// The pie's filled share at `now`, stepped: it starts one step down (so it reads as a
    /// countdown at once) and is empty at the end. Pure.
    static func pieShare(now: Date, end: Date) -> Double {
        let left = end.timeIntervalSince(now)
        guard left > 0 else { return 0 }
        let step = holdSeconds / Double(pieSteps)
        let steps = max(0, Int((left / step).rounded(.up)) - 1)
        return Double(min(steps, pieSteps - 1)) / Double(pieSteps)
    }
}
