import Foundation

/// His choice on a decision holds the card as at his press (2026-12-09: a card he chose on greys in
/// place like an acknowledged one, never animates away a second later). The words and the reading
/// the stay's choice needs (`OrgAckStay.Stays.choose`); the phone's twin of the web's
/// `web/src/components/org/stay-words.ts` and `ack-stay.ts` (choiceWord, unreadAnswerLeft).
extension OrgAckStay {
    /// The decision's own box among a card's greyed boxes (web ack-stay.ts DECISION_BOX).
    static let decisionBox = "decision"

    /// The ack id a box of a card greys under: the decision box's own, else its Acknowledge's. Pure.
    static func stayKey(_ b: OrgThreadBoxes.Box) -> String {
        b.kind == .decision ? decisionBox : b.ack?.id ?? "\u{0}"
    }

    /// "Chose", the word his tapped option goes under (web stay-words.ts CHOSE_WORD).
    static let choseWordStem = "Chose"
    /// His words typed in a decision's own field (web REPLIED_WORD).
    static let repliedWord = "Replied"
    /// The longest option label a stay says whole; a longer one is cut (web CHOSE_LABEL_MAX).
    static let choseLabelMax = 40

    /// What a card greyed by his tap on an option says: "Chose <label>", the label cut at
    /// `choseLabelMax` with an ellipsis (web stay-words.ts choseWord). Pure.
    static func choseWord(_ label: String) -> String {
        let t = label.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !t.isEmpty else { return choseWordStem }
        guard t.count > choseLabelMax else { return "\(choseWordStem) \(t)" }
        var cut = String(t.prefix(choseLabelMax - 1))
        while cut.last == " " { cut.removeLast() }
        return "\(choseWordStem) \(cut)\u{2026}"
    }

    /// The card head's state word for his choice: "Chose" alone (the label is where the choices
    /// were), "Replied" as it is (web stay-words.ts stateWordOf). Pure.
    static func stateWord(_ word: String) -> String {
        word == choseWordStem || word.hasPrefix("\(choseWordStem) ") ? choseWordStem : word
    }

    /// Something on the card besides its decision still waits for him: a box drawn with its own
    /// Acknowledge (`boxes`, as the card draws them) that he has not greyed in this stay (`greyed`).
    /// Read from the drawn boxes, never the row's read marks: an answer read through the thread's
    /// known mark has no read time on its message, and an update box has no message at all (web
    /// othersWait). Nil when the card draws no boxes. Pure.
    static func othersWait(_ boxes: OrgThreadBoxes.Boxes?, greyed: Set<String>) -> Bool? {
        boxes.map { b in b.open.contains { x in x.ack.map { !greyed.contains($0.id) } ?? false } }
    }

    /// An answer of the node's he has not read is left on `t`; holding words are none (web
    /// unreadAnswerLeft): what decides his choice's grey on a card that draws no boxes. Pure.
    static func unreadAnswerLeft(_ t: OrgThread) -> Bool {
        guard t.closed == nil else { return false }
        return t.messages.contains { $0.answer != nil && !OrgThreadEntries.heldOpen(t, $0) && $0.readAt == nil }
    }
}
