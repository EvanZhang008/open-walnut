import SwiftUI

/// A thread card with nothing for him (`OrgKeysBelow.lineCard`) as one line, whatever it holds and
/// wherever it stands (2026-12-23, web thread-fold.tsx): its name and its latest words, which give way
/// first, then its status and Show. The one he just acknowledged is this line at once, greyed, a check for
/// its status, with its Undo.
struct OrgThreadLine: View {
    let title: String
    let latest: String?
    let status: OrgKeysBelow.Status?
    /// What it says of itself when the server serves no status, or when a snoozed one comes back.
    let note: String?
    let greyed: Bool
    let onUndo: (() -> Void)?
    let onShow: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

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
            .accessibilityHint("Shows the whole thread")
            .accessibilityIdentifier("org.thread.row")
            HStack(spacing: 8) {
                if greyed {
                    Image(systemName: "checkmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.secondaryOnCard)
                        .accessibilityLabel(OrgKeysBelow.Status.acknowledged.word)
                        .accessibilityIdentifier("org.thread.acked")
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
            .fixedSize()
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, stacks ? 8 : 2)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(OrgKeysBelowLook.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture(perform: onShow)
    }

    private var words: Text {
        let name = Text(title).font(.subheadline.weight(.medium)).foregroundStyle(greyed ? Theme.secondaryOnCard : Color.primary)
        guard let latest, !latest.isEmpty else { return name }
        return Text("\(name)\(Text(" \u{00B7} \(String(MarkdownParser.inline(latest).characters))").font(.footnote).foregroundStyle(Theme.secondaryOnCard))")
    }
}
