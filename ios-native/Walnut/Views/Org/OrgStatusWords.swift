import Foundation

/// THE words of a thread's status on the phone, one table every view reads (the user's final words,
/// 2026-12-24; the server's are STATUS5_WORDS in src/core/org/thread-status5.ts):
///
///   a message, and his question with its answer   Needs you, Acknowledged, Replied (or Chose <option>), Snoozed
///   a thread, and the heads of his list's groups  Needs you, WIP, Snoozed, Done
///
/// The server still says whether he reads or decides (`OrgKeysBelow.Status`): that chooses the keys,
/// never the word. Nothing inside a card says WIP: a message still at work says nothing (`belowStatus`).
enum OrgStatusWords {
    static let needsYou = "Needs you"
    static let wip = "WIP"
    static let snoozed = "Snoozed"
    static let done = "Done"
    static let acknowledged = "Acknowledged"
    /// His own words answered it.
    static let replied = "Replied"
    /// He took one of its options: "Chose <the option>".
    static let chose = "Chose"
    /// Before the reason a question is over, on one he answered and on one the agent took back (web request-decided.ts).
    static let reason = "Reason"
    static let noLongerAsked = "No longer asked"

    /// "Snoozed until today, 3:00 PM"; "Snoozed" alone with no time, or once it has passed. Pure.
    static func snoozedUntil(_ until: String?, now: Date) -> String {
        guard let until, WalnutTask.parseISO(until).map({ $0 > now }) ?? true else { return snoozed }
        return "\(snoozed) until \(OrgThreadModel.backAt(until, now: now))"
    }

    /// What he did on a message of the node, where it was more than an Acknowledge.
    enum Did: Equatable {
        case replied
        /// The option he took; nil when his message is not on the card.
        case chose(String?)

        /// Its word; `short`: on a line that also holds the message's first words. Pure.
        func word(short: Bool = false) -> String {
            switch self {
            case .replied: return OrgStatusWords.replied
            case .chose(let option): return OrgAckStay.choseWord(option ?? "", max: short ? 16 : OrgAckStay.choseLabelMax)
            }
        }
    }
}
