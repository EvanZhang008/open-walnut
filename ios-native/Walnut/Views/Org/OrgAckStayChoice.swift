import Foundation

/// A choice on a decision holds the card as it was at the press: the card greys in place like an
/// acknowledged one and never animates away, so it does not move after the tap. The words and the reading
/// the stay's choice needs (`OrgAckStay.Stays.choose`); the phone's twin of the web's
/// `web/src/components/org/stay-words.ts` and `ack-stay.ts` (choiceWord, unreadAnswerLeft).
extension OrgAckStay {
    /// The decision's own box among a card's greyed boxes (web ack-stay.ts DECISION_BOX).
    static let decisionBox = "decision"

    /// The ack id a box of a card greys under: the decision box's own, else its Acknowledge's. Pure.
    static func stayKey(_ b: OrgThreadBoxes.Box) -> String {
        b.kind == .decision ? decisionBox : b.ack?.id ?? "\u{0}"
    }

    /// The longest option label a stay says whole; a longer one is cut (web CHOSE_LABEL_MAX).
    static let choseLabelMax = 40

    /// What a card greyed by a tap on an option says: "Chose <label>", the label cut at
    /// `max` with an ellipsis (web stay-words.ts choseWord). Pure.
    static func choseWord(_ label: String, max: Int = choseLabelMax) -> String {
        let t = label.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !t.isEmpty else { return OrgStatusWords.chose }
        guard t.count > max else { return "\(OrgStatusWords.chose) \(t)" }
        var cut = String(t.prefix(max - 1))
        while cut.last == " " { cut.removeLast() }
        return "\(OrgStatusWords.chose) \(cut)\u{2026}"
    }

    /// The card head's state word for a choice: "Chose" alone (the label is where the choices
    /// were), "Replied" as it is (web stay-words.ts stateWordOf). Pure.
    static func stateWord(_ word: String) -> String {
        word == OrgStatusWords.chose || word.hasPrefix("\(OrgStatusWords.chose) ") ? OrgStatusWords.chose : word
    }

    /// Something on the card besides its decision still waits for the user: a box drawn with its own
    /// Acknowledge (`boxes`, as the card draws them) that is not greyed in this stay (`greyed`).
    /// Read from the drawn boxes, never the row's read marks: an answer read through the thread's
    /// known mark has no read time on its message, and an update box has no message at all (web
    /// othersWait). Nil when the card draws no boxes. Pure.
    static func othersWait(_ boxes: OrgThreadBoxes.Boxes?, greyed: Set<String>) -> Bool? {
        boxes.map { b in b.open.contains { x in x.ack.map { !greyed.contains($0.id) } ?? false } }
    }

    /// An unread answer of the node's is left on `t`; holding words are none (web
    /// unreadAnswerLeft): what decides a choice's grey on a card that draws no boxes. Pure.
    static func unreadAnswerLeft(_ t: OrgThread) -> Bool {
        guard t.closed == nil else { return false }
        return t.messages.contains { $0.answer != nil && !OrgThreadEntries.heldOpen(t, $0) && $0.readAt == nil }
    }
}
