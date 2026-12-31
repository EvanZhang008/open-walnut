import Foundation

/// Holding words the user can read get their own Acknowledge (experiment `threads_holding_ack`), the
/// phone's reader of the switch: the server's `holding-ack-switch.ts` and the web's
/// `web/src/components/org/holding-ack-switch.ts`. Everything a card asks of the user has a
/// control on it (Acknowledge, a choice, or a reply), so no request is left without a way to answer.
///
/// In force only with the card as boxes and the reply as the card, AND once the server has recorded
/// the moment the switch came on for this install (`config.experimental_on`, written by the server
/// alone): with the flags on but no moment the server has not read it yet and would refuse such an
/// Acknowledge (409 `no_answer`), so the phone follows the server's word, never the flag alone.
/// Holding words filed before that moment read as read (`heldBefore`), so no pile of old cards
/// comes back.
enum OrgHoldingAck {
    static let experimentID = "threads_holding_ack"

    /// The moment it is in force from, as the last config read said (set by `ServerClientSettings`
    /// as it adopts a read; a test sets it and puts it back). nil: not in force. Written on the main
    /// actor only; read by the pure rules wherever they run.
    nonisolated(unsafe) static var since: String?

    /// In force now (server holdingAckRead).
    static var inForce: Bool { since != nil }

    /// The rule's own key in `config.experimental_on`: from that moment holding words with real
    /// words are read only by the user's own act on their box (`heldForHisAct`).
    static let readByHimID = "threads_held_read_by_him"
    /// The moment `heldForHisAct` holds from when the server has recorded none (server
    /// HELD_READ_BY_HIM_FROM): marks written before it read as they did.
    static let readByHimFrom = "2026-12-09T00:00:00.000Z"
    /// The moment `heldForHisAct` holds from, as the last config read said (set beside `since`;
    /// a test sets it and puts it back). nil: `readByHimFrom`.
    nonisolated(unsafe) static var readFrom: String?

    /// The moment the rule holds from, given the server's recorded moments: its own key when it is a
    /// time, else nil (the fixed `readByHimFrom`, server heldReadMoment).
    static func readMoment(onAt: [String: String]) -> String? {
        guard let at = onAt[readByHimID], WalnutTask.parseISO(at) != nil else { return nil }
        return at
    }

    /// Holding words that carry real words (not a bare hold), or a hand-off's however short, filed after the switch came on and
    /// from the rule's moment on: read ONLY by the user's own act on their box (Acknowledge, a reply
    /// typed in it, a choice there, closing the card), never by a later message from the user
    /// elsewhere, the node's known mark or a seen mark (server heldForHisAct). Pure but for the switch.
    static func heldForHisAct(_ a: OrgThreadMessage.Answer?) -> Bool {
        guard let a, a.interim == true, inForce, a.handedTo != nil || !OrgThreadEntries.bareHold(a.text), !heldBefore(a),
              let from = WalnutTask.parseISO(readFrom ?? readByHimFrom),
              let at = WalnutTask.parseISO(a.at) else { return false }
        let filed = a.filedAt.flatMap(WalnutTask.parseISO)
        return max(at, filed ?? at) >= from
    }

    /// The moment the switch is in force from, given the server's switches and recorded moments: nil
    /// unless the switch, the boxes and the reply as the card are on and the moment is a time.
    static func moment(_ isOn: (String) -> Bool, onAt: [String: String]) -> String? {
        guard isOn(experimentID), OrgThreadBoxes.inForce(isOn), let at = onAt[experimentID],
              WalnutTask.parseISO(at) != nil else { return nil }
        return at
    }

    /// Holding words filed before the switch came on never needed an Acknowledge: read (server
    /// heldBeforeSwitch). Compared as instants: the later of the words' time and their filing time;
    /// a time that does not parse is old.
    static func heldBefore(_ a: OrgThreadMessage.Answer) -> Bool {
        guard let since = since.flatMap(WalnutTask.parseISO), let at = WalnutTask.parseISO(a.at) else { return true }
        let filed = a.filedAt.flatMap(WalnutTask.parseISO)
        return max(at, filed ?? at) < since
    }

    /// The state an open card takes when the user's press read everything left on it but it still owes
    /// an answer (server ackOwedState, in force): `pending` (Waiting) when every question still owed
    /// waits on a hand-off (its holding words name the task it went to), `working` when an answered
    /// card owes one the node itself is on; nil when the state stays (a working card the node is
    /// on, a pending one). Pure.
    static func owedState(_ t: OrgThread, now: Date) -> String? {
        guard t.closed == nil, t.state == "answered" || t.state == "working" else { return nil }
        let owed = OrgThreadEntries.owed(t, now: now)
        guard !owed.isEmpty else { return nil }
        if owed.allSatisfy({ OrgThreadEntries.isInterim($0) && !($0.answer?.handedTo ?? []).isEmpty }) { return "pending" }
        return t.state == "answered" ? "working" : nil
    }
}
