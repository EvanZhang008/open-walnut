import SwiftUI

/// The real input box, over the foot of a card he touched: the Threads page's shape and its very field. All it
/// sends is for what he touched (`target`); its line and its key are its card's as it is `drawn` now.
struct ChatCardField: View {
    let model: ChatCardsModel
    let target: TimelineCardFoot
    let drawn: TimelineCardFoot
    let hooks: TimelineCardField.Hooks
    /// Kept from his touch, however often the card is drawn again.
    @State private var aim: ChatCardsModel.Aim
    @State private var focus = 0
    /// His words went: the box lets go of the keyboard.
    @State private var went = false
    @State private var mic = 0

    init(model: ChatCardsModel, target: TimelineCardFoot, drawn: TimelineCardFoot, hooks: TimelineCardField.Hooks) {
        self.model = model
        self.target = target
        self.drawn = drawn
        self.hooks = hooks
        _aim = State(initialValue: model.aim(target))
    }

    /// The field, on the ground its card gives a box.
    private func field(_ edge: MessageBoxEdge) -> some View {
        ReplyBox(
            placeholder: target.light != nil && target.asks == nil ? "" : target.resting, draftKey: target.draftKey, idPrefix: "chat.card.box.\(target.spot)",
            scope: .init(selfTaskId: model.taskId, commands: true),
            fieldLabel: target.fieldLabel, voiceBox: "thread-box-follow-up",
            draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
            busy: OrgThreadFollowUpSends.shared.inFlight.contains(target.cardKey),
            failureNote: "Not sent. Your words and pictures are still here.",
            // The box is as big as its row: a list floating over it would take no touch there.
            requiresWords: false, listOpensBelow: true, letsGo: went, slim: true, edge: edge, failureWords: model.refusals[target.draftKey], focusRequest: focus, micRequest: mic,
            onEmpty: hooks.empty, answers: model.answerFields,
            drew: { model.threads.threads?.first { $0.id == target.threadId }?.drawn_to }
        ) { text, images in
            let sent = await model.send(aim, drawn: drawn, text, images)
            went = sent
            // What went has left the draft before the rest of it may move to another.
            if sent { ComposerDrafts.shared.taken(target.draftKey) }
            hooks.sent()
            return sent
        }
    }

    var body: some View {
        Group {
            if drawn.light != nil {
                TimelineCardLightFoot(foot: drawn, act: { if case .fold = $0 { return }; model.act($0) }) { field($0) }
            } else {
                OrgBoxFieldRow(writing: true) {
                    TimelineCardFootWords(foot: drawn, writing: true)
                } stand: {
                    EmptyView()
                } field: {
                    field(.filled)
                } ack: {
                    TimelineCardKey(foot: drawn, act: model.act)
                } smallAck: {
                    TimelineCardKey(foot: drawn, look: .small, act: model.act)
                }
            }
        }
        .padding(.horizontal, TimelineMetrics.hMargin)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { hooks.height($0) }
        .frame(maxHeight: .infinity, alignment: .top)
        .walnutPalette(.chat)
        .task {
            // A moment later: the tap that opened it also puts any keyboard away.
            let speaks = hooks.speaks
            try? await Task.sleep(for: .milliseconds(60))
            if speaks { mic += 1 } else { focus += 1 }
        }
        // What his words were begun for, kept beside them as on the Threads page: a question that comes while he types is
        // not answered by them, here or there.
        .onChange(of: ComposerDrafts.shared.holds(target.draftKey), initial: true) { _, holds in
            let begun = OrgThreadFollowUpDraft.lock(card: target.draftKey) ?? aim.begins
            OrgThreadFollowUpDraft.setLock(holds ? begun : nil, card: target.draftKey)
        }
        .onAppear { model.opened(target) }
        .onChange(of: model.went[target.draftKey]) { _, _ in
            went = true
            hooks.sent()
        }
        .onChange(of: went) { _, gone in
            guard gone else { return }
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(600))
                went = false
            }
        }
    }
}
