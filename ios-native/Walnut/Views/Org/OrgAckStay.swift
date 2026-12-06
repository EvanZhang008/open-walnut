import Foundation

/// A card he acknowledges in a list stays where it is, greyed, until the list's one timer runs out,
/// then every greyed card of that list leaves together (experiment `threads_ack_stays`; the web's
/// rule for the phone, 2026-12-06: he picked "show it for three minutes, then it goes", over a card
/// that greys and leaves after three seconds while he reads the next one). The phone's twin of the
/// web's `web/src/components/org/ack-stay.ts`.
///
/// The server gets each Acknowledge at once; a greyed card is only the list's own picture of it,
/// drawn from the row as it stood at his press (`drawn`), so it keeps its group, its place and its
/// size, and nothing leaves until the timer ends. One timer per list, `holdSeconds` from the latest
/// press that counted. A greyed card that gets news is drawn as the list holds it again (`settle`):
/// a change he reads, the thread gone, or the thread back for him (a reopen, a refused write). A
/// refused write also takes back the time its press added (`refuse`). Pure: the page holds it.
enum OrgAckStay {
    static let experimentID = "threads_ack_stays"
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) }

    /// How long the greyed cards stay after the last Acknowledge in the list (DEBUG: a UI test sets a
    /// shorter one with `-walnut.debugAckStaySeconds`, so it sees the timer run out).
    static let holdSeconds: TimeInterval = {
        #if DEBUG
        let t = UserDefaults.standard.double(forKey: "walnut.debugAckStaySeconds")
        if t > 0 { return t }
        #endif
        return 180
    }()
    /// The group head's pie of the time left moves in this many steps (one each 15 s).
    static let pieSteps = 12
    /// How long a press waits for the list to show its write (the card acknowledged) before it is
    /// taken as one that took no card (an answer's Acknowledge with others still open).
    static let pressSeconds: TimeInterval = 10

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
        var last = t.createdAt
        func see(_ v: String?) { if let v, v > last { last = v } }
        see(t.replyAt)
        see(t.opener?.at)
        for m in t.messages { see(m.at); see(m.answer?.at) }
        return "\(last)|\(t.messages.count)"
    }

    /// One greyed card: the row as it stood at his press, what he read on it then, when he pressed,
    /// and whether the list has shown his write (`shown`: the card read acknowledged).
    struct Stay: Equatable {
        let row: OrgThread
        let base: String
        let pressed: Date
        var shown = false
    }

    /// The greyed cards of one list, and the presses that set its timer.
    struct Stays: Equatable {
        private(set) var stays: [String: Stay] = [:]
        /// Each press that counted, by thread id: kept after news takes its card back (it still
        /// counted), dropped when its write is refused or it took no card.
        private(set) var presses: [String: Date] = [:]

        var isEmpty: Bool { stays.isEmpty }
        /// When the greyed cards leave: the latest press that counted, plus `holdSeconds`.
        var end: Date? { stays.isEmpty ? nil : presses.values.max().map { $0.addingTimeInterval(OrgAckStay.holdSeconds) } }

        /// His Acknowledge of `row` as the list drew it: it greys once the list reads his write,
        /// and the one timer starts again.
        mutating func press(_ row: OrgThread, at: Date) {
            if stays[row.id] == nil { stays[row.id] = Stay(row: row, base: OrgAckStay.readBase(row), pressed: at) }
            presses[row.id] = at
        }

        /// His write was refused: the card is drawn as the list holds it, and the time its press
        /// added is taken back.
        mutating func refuse(_ id: String) {
            // Another write refused (a snooze) on a card that is not greyed: its press still counts.
            guard stays[id] != nil else { return }
            stays[id] = nil
            presses[id] = nil
            if stays.isEmpty { presses = [:] }
        }

        /// The timer ran out: these leave (the list draws them as it holds them, filed away).
        mutating func release(_ ids: Set<String>) {
            for id in ids { stays[id] = nil; presses[id] = nil }
            if stays.isEmpty { presses = [:] }
        }

        mutating func clear() { self = Stays() }

        /// Greyed now, `live` being the row as the list holds it: his write shown, or shown in this
        /// very read (the draw in which the card would have left keeps it). Pure.
        func greyed(_ id: String, live: OrgThread?) -> Bool {
            guard let s = stays[id] else { return false }
            return s.shown || (live.map { OrgAckStay.acked($0, since: s.row) } ?? false)
        }

        /// The rows the list draws: each greyed card as it stood at his press. Pure.
        func drawn(_ live: [OrgThread]) -> [OrgThread] {
            guard !stays.isEmpty else { return live }
            return live.map { t in greyed(t.id, live: t) ? (stays[t.id]?.row ?? t) : t }
        }

        /// The ids greyed in a list that reads `live`. Pure.
        func greyedIDs(_ live: [OrgThread]) -> Set<String> {
            guard !stays.isEmpty else { return [] }
            return Set(live.filter { greyed($0.id, live: $0) }.map(\.id))
        }

        /// The list reads `live` at `now`: a press the list shows becomes a greyed card; a press that
        /// took no card (still open but changed, gone, or the wait over) is forgotten with its time;
        /// a greyed card with news is drawn as the list holds it, its press still counting.
        mutating func settle(_ live: [OrgThread], now: Date) {
            for (id, s) in stays {
                let row = live.first { $0.id == id }
                if !s.shown {
                    if let row, OrgAckStay.acked(row, since: s.row) { stays[id]?.shown = true; continue }
                    if row == nil || row != s.row || now.timeIntervalSince(s.pressed) > OrgAckStay.pressSeconds {
                        stays[id] = nil; presses[id] = nil
                    }
                    continue
                }
                guard let row, OrgAckStay.acked(row, since: s.row), OrgAckStay.readBase(row) == s.base else { stays[id] = nil; continue }
            }
            if stays.isEmpty { presses = [:] }
        }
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
