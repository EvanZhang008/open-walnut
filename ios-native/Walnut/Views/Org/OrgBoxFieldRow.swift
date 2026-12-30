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

/// The input box as it stands at rest: `ReplyBox`'s own ground, corner, height and placeholder.
struct OrgBoxFieldStand: View {
    var words = "Reply\u{2026}"

    var body: some View {
        Text(words)
            .font(.body)
            .lineLimit(1)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, LetterReplyField.verticalInset)
            .frame(maxWidth: .infinity, minHeight: MessageBox.lineHeight, alignment: .leading)
            .background { MessageBox.shape.fill(MessageBox.ground) }
            .contentShape(MessageBox.shape)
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
