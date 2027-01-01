import Foundation

/// The question his press, or his own words, answer: as the card drew it, never the one that may have taken its place since
/// (server pressed-question.ts). It travels from his tap to the server's receipt.
struct OrgThreadAsked: Codable, Equatable {
    var id: String?
    /// The reply that asks one beside the card's own: his answer goes to it (server thread-requests-write.ts boxAsk).
    var to: OrgThreadBoxes.Ref? = nil

    /// What an answer that goes to the thread names: `pick`, the option he pressed; `saw`, the wording his Acknowledge closes. Nil: a
    /// question the server gave no id.
    func press(_ pick: String?, saw: String? = nil) -> OrgThreadPress? { to == nil ? id.map { OrgThreadPress(ask: $0, pick: pick, saw: saw) } : nil }

    /// An answer given on `t` as its card drew it: an option goes with the wording it was pressed under, as the same choices can stand
    /// under other words by the time it arrives. Words alone name the question only. Pure.
    func press(_ pick: String?, on t: OrgThread) -> OrgThreadPress? {
        press(pick, saw: pick == nil ? nil : OrgDecisionAck.question(self, on: t)?.saw)
    }

    /// What a try of a send is told from another by: the field it is typed in (`draft`), and the question it answers or the reply
    /// an option goes to (`to`). The same words for another question are another send, never the first one again. Pure.
    static func attempt(draft: String, question: String?, to box: OrgThreadBoxes.Ref? = nil) -> String {
        [draft, question ?? box.map { "\($0.re) \($0.reply ?? "")" }].compactMap { $0 }.joined(separator: "\n")
    }
}

/// The question by its id, and the option he pressed for it (server box-ref.ts PressRef: `threadAsk`, `threadPick`). `saw`: the
/// wording his Acknowledge closes, or his option was pressed under (`OrgDecisionAck.Question.saw`, sent as `threadSaw`).
struct OrgThreadPress: Codable, Equatable, Sendable {
    let ask: String
    var pick: String? = nil
    var saw: String? = nil
}
