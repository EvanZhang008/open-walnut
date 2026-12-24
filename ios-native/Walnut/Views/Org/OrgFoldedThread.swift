import SwiftUI

/// A thread card with nothing for him (`OrgKeysBelow.lineCard`) as one line, whatever it holds and
/// wherever it stands (2026-12-23, web thread-fold.tsx): its name and its latest words, which give way
/// first, then its status and Show. One he acknowledged and folded himself is greyed, a check for its
/// status, with its Undo.
struct OrgFoldedThread: View {
    let title: String
    let latest: String?
    let status: OrgKeysBelow.Status?
    /// What it says of itself when the server serves no status, or when a snoozed one comes back.
    let note: String?
    let greyed: Bool
    /// What his press on it was, for the greyed line.
    var greyedWord = OrgStatusWords.acknowledged
    /// Lit for a moment: his message landed in it, or he was brought to it.
    let lit: Bool
    let focus: AccessibilityFocusState<Bool>.Binding
    let onUndo: (() -> Void)?
    let onShow: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        let stacks = OrgThreadCardLayout.actionsStack(typeSize)
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            Button(action: onShow) {
                words
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityFocused(focus)
            .accessibilityHint("Shows the whole thread")
            .accessibilityIdentifier("org.thread.row")
            HStack(spacing: 8) {
                if greyed {
                    OrgAckStayPill(word: greyedWord, compact: width != .regular || stacks)
                } else if let status, note == nil {
                    OrgConversationStatus(status: status).accessibilityIdentifier("org.thread.status")
                } else if let note {
                    Text(note).font(.footnote).foregroundStyle(Theme.secondaryOnCard).accessibilityIdentifier("org.thread.status")
                }
                if let onUndo { OrgAckUndoKey(action: onUndo) }
                Button(action: onShow) { Text("Show").lineLimit(1) }
                    .buttonStyle(.walnut(.tool, size: .small))
                    .accessibilityHidden(true)
            }
            .fixedSize(horizontal: !stacks, vertical: true)
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, stacks ? 8 : 2)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(OrgKeysBelowLook.card, in: Theme.Radius.shape(Theme.Radius.md))
        .overlay { if lit { Theme.Radius.shape(Theme.Radius.md).strokeBorder(Theme.tint, lineWidth: 2.5).allowsHitTesting(false) } }
        .contentShape(Rectangle())
        .onTapGesture(perform: onShow)
    }

    private var words: Text {
        let name = Text(title).font(.subheadline.weight(.medium)).foregroundStyle(greyed ? Theme.secondaryOnCard : Color.primary)
        guard let latest, !latest.isEmpty else { return name }
        return Text("\(name)\(Text(" \u{00B7} \(String(MarkdownParser.inline(latest).characters))").font(.footnote).foregroundStyle(Theme.secondaryOnCard))")
    }
}
