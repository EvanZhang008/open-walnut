import SwiftUI

/// The parts a thread card draws with its keys at the bottom (`OrgKeysBelow`): the two grounds, a
/// conversation's status, the card's "Acknowledge n replies" and its last row.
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
    /// In place of the status's own: "Replied" or "Chose" for "Acknowledged", "Snoozed until" its time, "Writing\u{2026}".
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

extension OrgConversationStatus {
    /// In the room of the status it takes the place of: a long time gave that one a line of its own above the keys
    /// (`OrgConversationFoot`), and a shorter word beside them drew the card up under his finger.
    func inRoom(of was: OrgConversationStatus?) -> some View {
        ZStack(alignment: .leading) {
            if let was { was.hidden().accessibilityHidden(true) }
            self
        }
    }
}

/// An option of a decision he answered (`answer`, "Chose <label>" or "Replied"; nil: still his to
/// make), where it stood and as tall: the one he took filled (its row's own style) with a check, the others faded.
struct OrgChoiceAnswered: ViewModifier {
    let answer: String?
    let label: String
    let taken: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if let answer {
            content
                .overlay(alignment: .topTrailing) {
                    if taken {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(Color(uiColor: .systemBackground), Color(uiColor: .label))
                            // Off the filled row it overlaps.
                            .background(Color(uiColor: .systemBackground), in: Circle().inset(by: -1.5))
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

/// Follows whether any of these drafts holds words or pictures of his no one has taken yet (a send on its way
/// among them: what they were begun for stays fixed until it is answered), so the card itself is not drawn at each key he types.
struct OrgDraftWatch: View {
    let keys: [String]
    /// On show, and each time it fills or empties.
    let onChange: (_ holds: Bool) -> Void
    @State private var drafts = ComposerDrafts.shared

    var body: some View {
        let holds = keys.contains { !drafts.draft($0).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.images($0).isEmpty }
        Color.clear
            .frame(width: 0, height: 0)
            .onChange(of: holds, initial: true) { _, now in onChange(now) }
            .accessibilityHidden(true)
    }
}

/// A field where a card draws none (a closed one, or one with a field in every box), while it holds words that came back not sent.
struct OrgWordsBack<Field: View>: View {
    let keys: [String]
    @ViewBuilder let field: () -> Field
    @State private var drafts = ComposerDrafts.shared

    var body: some View { if keys.contains(where: { drafts.returnNote($0) != nil }) { field() } }
}

/// His words that were not taken and have no field to go back to now (`KeptBacks`), each by itself: why, what they are, and what he
/// does with them. "Put back" waits till the field is free of what he began there on something else.
struct OrgBackLines: View {
    let node: String
    let thread: String

    var body: some View {
        ForEach(KeptBacks.shared.on(node: node, thread: thread), id: \.id) { w in
            let store = OrgThreadsStore.forNode(node)
            VStack(alignment: .leading, spacing: 6) {
                Text(w.back?.why ?? "").font(.footnote).foregroundStyle(Theme.needsText).fixedSize(horizontal: false, vertical: true)
                Text(Self.said(w)).font(.subheadline).lineLimit(6)
                HStack(spacing: 8) {
                    Button("Put back") { Task { await store.putsBack(w) } }
                        .disabled(!store.takesBack(w))
                        .accessibilityHint("Puts these words in the field again")
                        .accessibilityIdentifier("org.thread.back.put")
                    Button("Remove") { KeptBacks.shared.remove(w.id) }.accessibilityIdentifier("org.thread.back.remove")
                }
                .buttonStyle(.walnut(.secondary, size: .small))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("org.thread.back")
        }
    }

    /// Pure.
    static func said(_ w: KeptWrites.Write) -> String {
        [w.words?.typed.flatMap { $0.isEmpty ? nil : $0 } ?? w.words?.text, w.words?.pictures == true ? "With a picture" : nil]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

/// "Acknowledge n replies" (`OrgKeysBelow.ackAll`), a view of its own.
struct OrgAckAllKey: View {
    let boxes: OrgThreadBoxes.Boxes?
    let served: [String: String]?
    /// The conversation being written now, by its box key.
    let writing: String?
    let closed: Bool
    let greyed: Set<String>
    let busy: Bool
    let fullWidth: Bool
    let onAck: ([OrgThreadAckSeen]) -> Void

    var body: some View {
        switch OrgKeysBelow.ackAll(boxes, closed: closed, greyed: greyed, served: served, writing: writing) {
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
    /// The conversation the card's own field, drawn under them all, takes the words of; nil: none, or it draws no field.
    var cardField: String? = nil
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

extension EnvironmentValues {
    /// The list's scroll keeper (threads_feed_stable). Nil: none.
    @Entry var orgFeedHold: OrgThreadFeedHold? = nil
    /// The card of that list this view is on.
    @Entry var orgCardID: String? = nil
    /// Its row there: the card, or its copy in Watching.
    @Entry var orgFeedRow: String? = nil
}

/// His words head their conversation as its title, never a bubble inside a card.
struct OrgHisWords: View {
    let message: OrgThreadMessage
    /// A title stands over them: they are the words under it.
    var titled = false
    var body: some View {
        Text(message.text.isEmpty ? "A picture" : message.text)
            .font(titled ? .subheadline : .callout.weight(.semibold))
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .accessibilityIdentifier("org.thread.box.bubble")
    }
}
