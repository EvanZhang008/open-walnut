import SwiftUI

/// His Undo on a card or box greyed by his Acknowledge (2026-12-08: what he acknowledged can be put
/// back; the web's slice 1, `web/src/components/org/ack-stay.ts` pressFiled, undoOf, undoStay,
/// pressGone and `useAckStay.tsx` filedPress). The server records each Acknowledge of his alone while
/// threads_ack_stays is on and reads back each record's time and boxes (`OrgThread.ackUndo`); the
/// phone keeps the record of each press it made with the greyed stay of that card, and the stay's
/// Undo key sends `unack` naming it. A press the server never filed (an older server, a press whose
/// own write merged the card away) has no record: no Undo key. No Undo after the stay ends.
extension OrgAckStay {
    /// One press of his the server filed: its record's time and boxes, and the press's own key among
    /// the list's presses (its time on the list's timer).
    struct FiledPress: Equatable {
        let at: String
        let boxes: [String]
        let key: String
    }

    /// A press on card `card` that is on its way: the boxes it reads (`whole`: the card itself), and his Undo of it (`undo`),
    /// which waits for the record it names.
    struct Out: Equatable {
        let card: String
        let boxes: [String]
        let whole: Bool
        var undo = false
        /// The box he pressed Undo on.
        var box: String? = nil
    }

    /// An Undo he pressed: the press it takes back, and the box he pressed it on (nil: the card's).
    struct WantsUndo: Equatable {
        let press: FiledPress
        let box: String?
    }

    /// The key beside the word of a card or box his Acknowledge greyed (web stay-words.ts UNDO_WORD).
    static let undoWord = "Undo"
    /// The second tap of a quick double tap lands on the Undo that came under his finger: for this long it takes nothing back.
    static let undoDeaf: TimeInterval = 0.5
    static func undoTakes(cameAt: Date, now: Date = Date()) -> Bool { now.timeIntervalSince(cameAt) >= undoDeaf }
    /// What the card says when that press can no longer be taken back (`409 undo_gone`; web
    /// thread-write-failure.tsx TOO_LATE_WORDS).
    static let tooLateWords = "Too late to undo."

    /// From this text size up, "Acknowledged" beside a box's Undo key is its check alone (the word
    /// still read by a screen reader): the two whole would not fit the line's room. Pure.
    static func compactPill(_ size: DynamicTypeSize) -> Bool { size >= .xxxLarge }

    /// The record of the press that sent `boxes` (none: the card's own Acknowledge), in what its write
    /// answered: the last record, when it names exactly those boxes (web filedPress). Pure.
    static func filedPress(_ records: [OrgThreadAckPress], boxes: [String]) -> OrgThreadAckPress? {
        guard let r = records.last, r.boxes.count == boxes.count, Set(r.boxes) == Set(boxes) else { return nil }
        return r
    }
}

extension OrgAckStay.Stays {
    /// The server filed his press `key` on `id` as `record`: its Undo can name it now.
    mutating func pressFiled(_ id: String, _ record: OrgThreadAckPress, key: String) {
        guard var s = stays[id], !s.taken.contains(where: { $0.at == record.at }) else { return }
        s.taken.append(.init(at: record.at, boxes: record.boxes, key: key))
        stays[id] = s
    }

    /// The press the Undo on the card (`box` nil) or on its box `box` takes back: the last filed press
    /// that greyed it. None for a card held by his choice, the decision box, a box his words from its
    /// own field greyed, a press still out or one the server never filed (web undoOf). Pure.
    func undoOf(_ id: String, box: String? = nil) -> OrgAckStay.FiledPress? {
        guard let s = stays[id], !s.pending, !s.taken.isEmpty else { return nil }
        guard let box else { return s.whole && s.word == nil ? s.taken.last : nil }
        if s.whole || !s.boxes.contains(box) || box == OrgAckStay.decisionBox || s.followed.contains(box) { return nil }
        return s.taken.last { $0.boxes.contains(box) }
    }

    /// The greyed boxes of `id` that draw an Undo key. Pure.
    func undoBoxes(_ id: String) -> Set<String> {
        guard let s = stays[id], !s.whole else { return [] }
        return s.boxes.filter { undoOf(id, box: $0) != nil }
    }

    /// His press `key` on `id` is on its way: its Undo stands with its word from the press on, not only once it can be sent.
    mutating func sends(_ id: String, boxes: [String], whole: Bool, key: String) { out[key] = .init(card: id, boxes: boxes, whole: whole) }

    /// The press on its way that greyed the card (`box` nil) or its box `box`. Pure.
    private func onItsWay(_ id: String, box: String?) -> String? {
        guard let s = stays[id] else { return nil }
        guard let box else { return s.whole && s.word == nil ? out.first { $0.value.card == id && $0.value.whole }?.key : nil }
        return !s.whole && s.boxes.contains(box) && !s.followed.contains(box) ? out.first { $0.value.card == id && $0.value.boxes.contains(box) }?.key : nil
    }

    /// The greyed boxes of `id` whose press is on its way, and the card itself. Pure.
    func boxesOut(_ id: String) -> Set<String> { Set(out.values.filter { $0.card == id }.flatMap(\.boxes)).filter { onItsWay(id, box: $0) != nil } }
    func cardOut(_ id: String) -> Bool { onItsWay(id, box: nil) != nil }

    /// His Undo on a press the server has not answered: it goes once it has (`answered`). False: there is none.
    mutating func undoesLater(_ id: String, box: String?) -> Bool {
        guard let key = onItsWay(id, box: box) else { return false }
        out[key]?.undo = true
        out[key]?.box = box
        return true
    }

    /// The server answered the press `key`, or refused it. His Undo of it that waited, if he pressed one.
    mutating func answered(_ key: String) -> OrgAckStay.Out? { out.removeValue(forKey: key).flatMap { $0.undo ? $0 : nil } }

    /// His Undo on `id` is out: one at a time, and the list's reads leave the stay as it is meanwhile.
    func isUndoing(_ id: String) -> Bool { stays[id]?.undoing == true }

    mutating func beginUndo(_ id: String) { stays[id]?.undoing = true }

    /// He pressed Undo on `id`. True: it goes now. False: another is on its way, and it goes after that one (`nextUndo`).
    mutating func undoes(_ id: String, _ undo: OrgAckStay.WantsUndo) -> Bool {
        guard let s = stays[id], !s.undos.contains(where: { $0.press.at == undo.press.at }) else { return false }
        stays[id]?.undos.append(undo)
        guard !s.undoing else { return false }
        beginUndo(id)
        return true
    }

    /// The one that was on its way is answered: the next he pressed meanwhile, on its way now. One whose press went with it is done.
    mutating func nextUndo(_ id: String) -> OrgAckStay.WantsUndo? {
        guard let s = stays[id], !s.undos.isEmpty else { return nil }
        let left = s.undos.dropFirst().filter { u in s.taken.contains { $0.at == u.press.at } }
        stays[id]?.undos = left
        guard let next = left.first else { return nil }
        beginUndo(id)
        return next
    }

    /// His Undo did not go (no answer, a refusal other than `undo_gone`): the grey stays as it was.
    mutating func undoFailed(_ id: String) { stays[id]?.undoing = false }

    /// His Undo of `press` on `id` went: what that press greyed is live again, the card's whole grey
    /// if it greyed the card, then the boxes it named, and the time it added is taken back; boxes
    /// greyed by his earlier presses stay greyed (web undoStay).
    mutating func undone(_ id: String, _ press: OrgAckStay.FiledPress) {
        guard var s = stays[id] else { return }
        s.undoing = false
        s.taken.removeAll { $0.at == press.at }
        stays[id] = s
        if s.whole { refuse(id, press: press.key) }
        if !press.boxes.isEmpty, stays[id] != nil { refuse(id, boxes: press.boxes, press: press.key) }
    }

    /// The server holds no record of `press` on `id` any more (`undo_gone`): what it greyed stays
    /// greyed, with no Undo key for it (web pressGone).
    mutating func pressGone(_ id: String, _ press: OrgAckStay.FiledPress) {
        stays[id]?.taken.removeAll { $0.at == press.at }
        stays[id]?.undoing = false
    }
}
