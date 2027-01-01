import SwiftUI

/// The one row under an answer, on a card of the lighter page and on a card in the chat: its time, its three dots once he tapped
/// it, and its keys at the right; on two lines where the letters leave no room. It keeps its height whatever stands in it.
struct OrgLightAnswerRow<Time: View, Dots: View, Keys: View>: View {
    let stacks: Bool
    /// How tall each line is, where the chat's layout measured it.
    var line: CGFloat? = nil
    /// He taps its time: the dots come or go.
    var onTime: (() -> Void)? = nil
    @ViewBuilder let time: Time
    @ViewBuilder let dots: Dots
    @ViewBuilder let keys: Keys

    var body: some View {
        let gap: CGFloat = line == nil ? 4 : 0
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: gap)) : AnyLayout(HStackLayout(spacing: 6))
        layout {
            HStack(spacing: 6) {
                time.font(.footnote).foregroundStyle(OrgLightLook.quiet)
                dots
            }
            .frame(minHeight: line == nil ? 28 : nil)
            .frame(height: line)
            .contentShape(Rectangle())
            .onTapGesture { onTime?() }
            if !stacks { Spacer(minLength: 0) }
            HStack(spacing: 6) { keys }.fixedSize().frame(height: line)
        }
        .modifier(OrgLightKeyRoom(line: line))
    }
}

/// "Acknowledged", with what is left of its minute: a press folds it now.
struct OrgLightDone: View {
    /// When he was through with it, by this phone's clock; nil: its minute is over.
    let from: Date?
    let id: String
    let onFold: (() -> Void)?

    var body: some View {
        Button { onFold?() } label: {
            HStack(spacing: 5) {
                Text(OrgStatusWords.acknowledged).font(.subheadline).lineLimit(1)
                if let from { OrgLightRing(from: from) }
            }
            .foregroundStyle(OrgLightLook.quiet)
            .modifier(OrgLightKeyRoom())
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .disabled(onFold == nil)
        .accessibilityHint("Folds it now")
        .accessibilityIdentifier(id)
    }
}

/// A box as it stands at rest: his words he left in it unsent, else `words`.
struct OrgLightStand: View {
    /// What his words are kept as till they are sent.
    let draft: String
    var words = ""
    let label: String
    let id: String
    var edge = MessageBoxEdge.outlined
    /// False: another box of the same draft says them.
    var tells = true
    let write: () -> Void
    let speak: () -> Void

    var body: some View {
        let holds = tells && OrgLight.hasWords(draft), typed = holds ? OrgThreadEntries.flat(ComposerDrafts.shared.draft(draft)) : ""
        let his = typed.isEmpty ? "A picture" : typed
        OrgBoxFieldStand(words: holds ? his : words, label: holds ? "\(label). Not sent yet: \(his)" : label, id: id, edge: edge, typed: holds, write: write, speak: speak)
    }
}
