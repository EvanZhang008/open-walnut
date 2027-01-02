import Foundation

/// THE words of a thread's status on the phone, one table every view reads, so the same status never
/// has two names (the server's are STATUS5_WORDS in src/core/org/thread-status5.ts):
///
///   a message, and a question with its answer     Needs you, Acknowledged, Replied (or Chose <option>), Snoozed
///   a thread, and the heads of the list's groups  Needs you, WIP, Snoozed, Done
///
/// The server still says whether the user reads or decides (`OrgKeysBelow.Status`): that chooses the keys,
/// never the word. Inside a card only a Request the server says is worked on reads WIP (`OrgThreadBoxes.Box.wip`).
enum OrgStatusWords {
    static let needsYou = "Needs you"
    static let wip = "WIP"
    static let snoozed = "Snoozed"
    static let done = "Done"
    static let acknowledged = "Acknowledged"
    /// The user's typed reply answered it.
    static let replied = "Replied"
    /// The user took one of its options: "Chose <the option>".
    static let chose = "Chose"
    /// Before the reason a question is over, on one the user answered and on one the agent took back (web request-decided.ts).
    static let reason = "Reason"
    static let noLongerAsked = "No longer asked"
    /// What a question says that waits no more with no answer of his, where another came after it (web decision-ended.ts endedWord).
    static let askedAnew = "Asked again in new words"
    static let askedAgain = "Asked again"
    static let replaced = "Replaced by a newer question"
    /// What he never read on a deleted card that was brought back (`Status5.putBack`).
    static let putBack = "Put back"

    /// "Snoozed until today, 3:00 PM"; "Snoozed" alone with no time, or once it has passed. Pure.
    static func snoozedUntil(_ until: String?, now: Date) -> String {
        guard let until, WalnutTask.parseISO(until).map({ $0 > now }) ?? true else { return snoozed }
        return "\(snoozed) until \(OrgThreadModel.backAt(until, now: now))"
    }

    /// How a message of the node ended, where that was no plain Acknowledge.
    enum Did: Equatable {
        case replied
        /// The option the user took; nil when the user's message is not on the card.
        case chose(String?)
        /// Nothing: it was taken back or replaced, and this is what it says.
        case over(String)

        /// Its word; `short`: on a line that also holds the message's first words. Pure.
        func word(short: Bool = false) -> String {
            switch self {
            case .replied: return OrgStatusWords.replied
            case .over(let why): return why
            case .chose(let option): return OrgAckStay.choseWord(option ?? "", max: short ? 16 : OrgAckStay.choseLabelMax)
            }
        }
    }

    /// Over a fold of messages he is through with: what each says of itself, a question asked no more never as acknowledged. Pure.
    /// `light`: on the lighter card, where one word holds them all but what was only put back.
    static func fold(_ boxes: [OrgThreadBoxes.Box], light: Bool = false) -> String {
        var words: [String] = []
        for word in boxes.filter({ $0.kind != .waiting }).map({ light && $0.asksNoMore != putBack ? acknowledged : $0.asksNoMore ?? acknowledged }) where !words.contains(word) { words.append(word) }
        return words.isEmpty ? acknowledged : words.joined(separator: ", ")
    }
}
