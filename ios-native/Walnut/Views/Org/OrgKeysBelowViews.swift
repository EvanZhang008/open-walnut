import SwiftUI

/// The parts a thread card draws with its keys at the bottom (`OrgKeysBelow`): the two grounds, a
/// conversation's status, the marks that say he read an answer to its end, the card's
/// "Acknowledge n replies" and its last row.
enum OrgKeysBelowLook {
    /// The card: one grey ground under its white conversations (a step off the page's own grey).
    static let card = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemGroupedBackground : .systemGray5 })
    /// One conversation on it.
    static let box = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .tertiarySystemGroupedBackground : .secondarySystemGroupedBackground })
}

/// What a conversation (or the card) says of itself: red and bold when he must decide, dark and bold
/// when he must read, grey for the rest, with a check once acknowledged.
struct OrgConversationStatus: View {
    let status: OrgKeysBelow.Status
    /// "Followed up" in place of "Acknowledged" on one his own reply read.
    var word: String? = nil
    /// Its time, where the conversation has no line of his words to carry it.
    var time: String? = nil

    var body: some View {
        HStack(spacing: 4) {
            if status == .acknowledged {
                Image(systemName: "checkmark").font(.caption2.weight(.semibold)).accessibilityHidden(true)
            }
            Text(word ?? status.word)
                .font(.footnote.weight(status.asksHim ? .semibold : .regular))
            if let time, !time.isEmpty {
                Text("\u{00B7} \(time)").font(.caption).foregroundStyle(Theme.secondaryOnCard)
            }
        }
        .foregroundStyle(status == .decide ? Theme.dangerText : status == .read ? Color.primary : Theme.secondaryOnCard)
        .accessibilityElement(children: .combine)
    }
}

/// An option of a decision he answered (`answer`, "Chose <label>" or "Replied"; nil: still his to
/// make), where it stood and as tall: the one he took ringed with a check, the others faded.
struct OrgChoiceAnswered: ViewModifier {
    let answer: String?
    let label: String
    let taken: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if let answer {
            content
                .overlay {
                    if taken { WalnutButtonStyle.optionShape.strokeBorder(Theme.secondaryOnCard, lineWidth: 1.5) }
                }
                .overlay(alignment: .topTrailing) {
                    if taken {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(Color(uiColor: .systemBackground), Theme.secondaryOnCard)
                            .offset(x: 4, y: -6)
                    }
                }
                .opacity(taken ? 1 : 0.5)
                .allowsHitTesting(false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(taken ? answer : "Not chosen: \(label)")
                .accessibilityIdentifier(taken ? "org.thread.acked" : "org.thread.option.left")
        } else {
            content
        }
    }
}

/// A line of an answer (its first, or its end) for `OrgReadToEnd`: noted once it is on screen.
struct OrgReadMark: View {
    let thread: String
    let ack: OrgThreadAckSeen
    let edge: OrgReadToEnd.Edge

    var body: some View {
        Color.clear
            .frame(height: 1)
            .onScrollVisibilityChange(threshold: 0.5) { if $0 { OrgReadToEnd.shared.saw(thread, ack, edge) } }
            .accessibilityHidden(true)
            // An answer written again is another one, judged from where it stands now.
            .id(OrgReadToEnd.key(thread, ack))
    }
}

/// Follows whether a draft holds words or pictures, so the card itself is not drawn at each key he types.
struct OrgDraftWatch: View {
    let key: String
    /// On show, and each time it fills or empties.
    let onChange: (_ holds: Bool) -> Void
    @State private var drafts = ComposerDrafts.shared

    var body: some View {
        let holds = !drafts.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.images(key).isEmpty
        Color.clear
            .frame(width: 0, height: 0)
            .onChange(of: holds, initial: true) { _, now in onChange(now) }
            .accessibilityHidden(true)
    }
}

/// "Acknowledge n replies" (`OrgKeysBelow.ackAll`), a view of its own: an answer read to its end
/// redraws this key, never the card.
struct OrgAckAllKey: View {
    let threadId: String
    let boxes: OrgThreadBoxes.Boxes?
    let closed: Bool
    let greyed: Set<String>
    let busy: Bool
    let fullWidth: Bool
    let onAck: ([OrgThreadAckSeen]) -> Void

    var body: some View {
        switch OrgKeysBelow.ackAll(boxes, closed: closed, greyed: greyed, isRead: { OrgReadToEnd.shared.isRead(threadId, $0) }) {
        case .reads(let seen)?:
            Button { OrgThreadsPerf.tapped(); onAck(seen) } label: { label(OrgKeysBelow.ackAllLabel(seen.count)) }
                .buttonStyle(.walnut(.ink, size: .small, fullWidth: fullWidth))
                .disabled(busy)
                .accessibilityIdentifier("org.thread.ackAll")
        case .done?:
            Button {} label: { label("All acknowledged") }
                .buttonStyle(.walnut(.ink, size: .small, fullWidth: fullWidth))
                .disabled(true)
                .accessibilityIdentifier("org.thread.ackAll.off")
        case nil: EmptyView()
        }
    }

    private func label(_ text: String) -> some View {
        Text(text)
            .lineLimit(OrgThreadCardLayout.actionLabelLines)
            .minimumScaleFactor(OrgThreadCardLayout.actionLabelMinScale)
            .fixedSize(horizontal: !fullWidth, vertical: false)
            .frame(maxWidth: fullWidth ? .infinity : nil)
    }
}

/// What the card hands each conversation when its keys are at the bottom.
struct OrgBoxBelow {
    let closed: Bool
    /// The draft of a Reply typed under the conversation.
    let draftKey: (OrgThreadBoxes.Box) -> String
    /// That draft filled or emptied: what its words were begun for is fixed, or let go.
    let holds: (OrgThreadBoxes.Box, Bool) -> Void
    /// The card's own field takes the Reply to this conversation: it has the focus now.
    let cardTakes: (OrgThreadBoxes.Box) -> Bool
    /// The field drawn under it: the conversation, whether its words read it no more, a focus request, how the send goes.
    let field: (OrgThreadBoxes.Box, _ readsNothing: Bool, _ focus: Int, _ send: @escaping (OrgThreadBoxSend) -> Void) -> AnyView
    /// Something takes his words (the node has a chat).
    let canReply: Bool
}

/// The last row of a conversation: its status at the left, its keys at the right; on two lines when
/// one is too narrow.
struct OrgConversationFoot<Status: View, Keys: View>: View {
    @ViewBuilder let status: Status
    @ViewBuilder let keys: Keys
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if OrgThreadCardLayout.actionsStack(typeSize) {
            VStack(alignment: .leading, spacing: 8) { status; keys }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    status.fixedSize()
                    Spacer(minLength: 4)
                    HStack(spacing: 8) { keys }.fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    status
                    HStack(spacing: 8) { Spacer(minLength: 0); keys }
                }
            }
            .frame(minHeight: 32)
        }
    }
}

/// A conversation with nothing for him as one line (`OrgKeysBelow.quiet`): its first words, then its
/// status and what is left to press. A tap anywhere else on it opens it whole.
struct OrgFoldedConversation<Status: View>: View {
    let words: String
    let onOpen: () -> Void
    @ViewBuilder let status: Status
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let stacks = OrgThreadCardLayout.actionsStack(typeSize)
        let layout = stacks ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            Button(action: onOpen) {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).accessibilityHidden(true)
                    Text(words).font(.footnote).lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
                }
                .foregroundStyle(Theme.secondaryOnCard)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the whole message")
            .accessibilityIdentifier("org.thread.box.line")
            layout { status }.fixedSize(horizontal: !stacks, vertical: true)
        }
        .frame(minHeight: 40)
        .contentShape(Rectangle())
        .onTapGesture(perform: onOpen)
    }
}

/// Where a conversation is laid out, for the list to keep what is under it in place as it folds.
struct OrgFoldFrame: ViewModifier {
    let hold: OrgThreadFeedHold?
    let key: String
    @State private var by = UUID()

    func body(content: Content) -> some View {
        if let hold {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(OrgThreadFeedHold.space)) } action: { hold.laidOut(key, by: by, frame: $0, part: true) }
                .onDisappear { hold.gone(key, by: by) }
        } else {
            content
        }
    }
}

extension EnvironmentValues {
    /// The list's scroll keeper, for a conversation that folds (threads_feed_stable). Nil: none.
    @Entry var orgFeedHold: OrgThreadFeedHold? = nil
}

/// His words head their conversation as its title, never a bubble inside a card.
struct OrgHisWords: View {
    let message: OrgThreadMessage
    var body: some View {
        Text(message.text.isEmpty ? "A picture" : message.text)
            .font(.callout.weight(.semibold))
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .accessibilityIdentifier("org.thread.box.bubble")
    }
}
