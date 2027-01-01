import SwiftUI

/// His words on a card, as a chat has them, the same on the list, in the Card view and on the chat's cards: at the right, over at most
/// `share` of the card, their time under them, small and grey, at the left.
struct OrgLightBubble: View {
    let words: String
    /// The time, and how far a send of them got.
    let line: String
    /// One line of them, cut.
    var short = false
    var reactions: MessageReactions? = nil
    /// A long press selects them: never where a tap opens or closes them.
    var selects = false
    /// What the words and the time are called on the Threads page; nil: whoever draws it names the whole.
    var ids: (words: String, time: String)? = nil

    /// How much of the card's width it may take.
    static let share: CGFloat = 0.86
    static let pad = (top: CGFloat(9), side: CGFloat(15), bottom: CGFloat(8))
    /// The width of the widest, in a card with `room` for words.
    static func widest(_ room: CGFloat) -> CGFloat { floor(room * share) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group { if selects { said.textSelection(.enabled) } else { said } }.accessibilityIdentifier(ids?.words ?? "")
            if !line.isEmpty { Text(line).font(.caption).foregroundStyle(Theme.secondaryOnCard).lineLimit(1).accessibilityIdentifier(ids?.time ?? "") }
        }
        .padding(.top, Self.pad.top)
        .padding(.horizontal, Self.pad.side)
        .padding(.bottom, Self.pad.bottom)
        .background(Theme.Chat.userBubble, in: Theme.Radius.shape(Theme.Radius.chatBubble))
        .wearing(reactions)
    }

    private var said: some View {
        Text(short ? OrgThreadEntries.flat(words) : words)
            .font(.body)
            .foregroundStyle(.primary)
            .multilineTextAlignment(.leading)
            .lineLimit(short ? 1 : nil)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Puts a bubble at the right of its card, no wider than it may be.
struct OrgLightAtRight: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let one = subviews.first else { return .zero }
        guard let room = proposal.width, room.isFinite else { return one.sizeThatFits(.unspecified) }
        return CGSize(width: room, height: one.sizeThatFits(.init(width: OrgLightBubble.widest(room), height: nil)).height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.maxX, y: bounds.minY), anchor: .topTrailing, proposal: .init(width: OrgLightBubble.widest(bounds.width), height: nil))
    }
}
