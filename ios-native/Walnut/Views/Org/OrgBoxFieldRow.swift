import SwiftUI

/// The last row of a Request while it stands open: an input box that is there at once, with Acknowledge at its
/// right, so nothing has to be pressed before there is somewhere to type (the web's thread-box-reply.tsx).
///
/// A list holds many of them. What stands there is a drawing of the box; the real field takes its very place,
/// at the same height, once he touches it. In use it takes the whole width, and Acknowledge waits as small
/// words on the status line over it, so nothing above or below the row moves.
struct OrgBoxFieldRow<Status: View, Stand: View, Field: View, Ack: View, SmallAck: View>: View {
    let writing: Bool
    @ViewBuilder let status: Status
    @ViewBuilder let stand: Stand
    @ViewBuilder let field: Field
    @ViewBuilder let ack: Ack
    @ViewBuilder let smallAck: SmallAck
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the largest sizes the key has a line of its own, and keeps it.
        let stacks = OrgThreadCardLayout.actionsStack(typeSize)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                status
                Spacer(minLength: 0)
                if writing, !stacks { smallAck }
            }
            .frame(minHeight: 20)
            if writing {
                field
            } else if stacks {
                stand
            } else {
                HStack(spacing: 8) { stand; ack.fixedSize() }
            }
            if stacks { ack }
        }
    }
}

/// What a press on a box at rest asks of the field that takes its place, each by a new value: the keyboard, or its mic.
struct OrgFieldAsk: Equatable {
    var focus = 0
    var mic = 0
}

/// The input box as it stands at rest: `ReplyBox`'s own ground, corner, height and placeholder, and its mic at the
/// right end. One press on the mic opens the box and records.
struct OrgBoxFieldStand: View {
    var words = "Reply\u{2026}"
    /// What VoiceOver calls the box, and its identifier; the mic's is this with ".mic".
    let label: String
    let id: String
    let write: () -> Void
    let speak: () -> Void
    @ScaledMetric(relativeTo: .body) private var glyph: CGFloat = 16

    var body: some View {
        Button(action: write) {
            Text(words)
                .font(.body)
                .lineLimit(1)
                .foregroundStyle(.secondary)
                .padding(.leading, 12)
                .padding(.trailing, voiceControlTarget)
                .padding(.vertical, LetterReplyField.verticalInset)
                .frame(maxWidth: .infinity, minHeight: MessageBox.lineHeight, alignment: .leading)
                .background { MessageBox.shape.fill(MessageBox.ground) }
                .contentShape(MessageBox.shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
        .overlay(alignment: .trailing) {
            Button(action: speak) {
                Image(systemName: "mic.fill")
                    .font(.system(size: min(glyph, 24), weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: voiceControlTarget)
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Voice input: \(label)")
            .accessibilityIdentifier("\(id).mic")
        }
    }
}

extension OrgThreadHeadings {
    /// The boxes of `drawn` (what stands open on the card now, in order) that hold an input box: the last of each
    /// Request, one that is in none being a Request of its own. None for `cardField`, the one the card's own field
    /// under them takes the words of: two boxes one under the other would ask for the same thing. Pure.
    static func fields(_ drawn: [OrgThreadBoxes.Box], in requests: [OrgThreadRequest], cardField: String?) -> Set<String> {
        var at: [String: Int] = [:]
        for (i, r) in requests.enumerated() { for id in r.ids where at[id] == nil { at[id] = i } }
        let of = drawn.map { b in b.messages.lazy.compactMap { at[$0.id] }.last ?? at[b.named?.re ?? ""] }
        var out: Set<String> = []
        for (i, b) in drawn.enumerated() where of[i] == nil || i + 1 == drawn.count || of[i + 1] != of[i] { out.insert(b.key) }
        if let cardField, drawn.last?.key == cardField { out.remove(cardField) }
        return out
    }
}
