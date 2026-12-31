import SwiftUI

/// The options of a decision that waits for him, one per row, full width: on a thread's card on the Threads page
/// and on its card in the chat. All alike but for the word on the recommended one: only the one he took is filled
/// (a filled one read as chosen before he chose).
struct OrgOptionButtons: View {
    /// In the order they are drawn (`OrgThreadReads.choices`).
    let choices: [OrgThread.Option]
    /// What his choice says, once he chose: the rows stay, the one he took marked. Nil: they wait for him.
    var answered: String? = nil
    /// The id of the one he pressed.
    var picked: String? = nil
    var disabled = false
    /// He chose, and can choose another.
    var changes = false
    var idPrefix = "org.thread.option"
    let onPick: (OrgThread.Option) -> Void

    /// The row between two options.
    static let gap = Theme.Space.s

    var body: some View {
        let taken = Self.taken(choices, answered: answered, picked: picked)
        VStack(alignment: .leading, spacing: Self.gap) {
            ForEach(choices) { o in
                Button { onPick(o) } label: {
                    WalnutOptionLabel(label: o.label, detail: o.detail, recommended: o.recommended == true)
                }
                .buttonStyle(.walnut(.option(recommended: o.id == taken)))
                .disabled(answered == nil && disabled)
                .accessibilityIdentifier("\(idPrefix).\(o.id)")
                .modifier(OrgChoiceAnswered(answer: answered, label: o.label, taken: o.id == taken, changes: changes))
            }
        }
    }

    /// The option his choice `answered` ("Chose <label>") names: two may read alike, then the one he pressed. Pure.
    static func taken(_ choices: [OrgThread.Option], answered: String?, picked: String?) -> String? {
        guard let answered else { return nil }
        let named = choices.filter { OrgAckStay.choseWord($0.label) == answered }.map(\.id)
        return named.first { $0 == picked } ?? named.first
    }
}
