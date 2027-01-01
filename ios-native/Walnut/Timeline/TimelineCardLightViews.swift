import SwiftUI
import UIKit

// The rows of a card in the new look (`TimelineRowBuilder.lightCard`), each at the height it was given there.

/// The red dot left of the first line of an answer that waits, drawn by the layout.
final class TimelineCardDot: UICollectionReusableView {
    static let kind = "threadCard.dot"

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = Theme.dangerColor
        layer.cornerRadius = TimelineCardLook.dot / 2
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}

/// The Request's title over the thread's: a tap opens the thread.
struct TimelineCardName: View {
    let row: TimelineCardRow
    let request: String?
    let waits: Bool
    let act: (TimelineCardAct) -> Void

    var body: some View {
        Button { act(.open(threadId: row.threadId, title: row.title)) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(request ?? row.title).font(.body.weight(.semibold)).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                if request != nil {
                    Text(row.title).font(.footnote).foregroundStyle(Theme.secondaryOnCard).fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityLabel([waits ? "Not read" : "", request ?? "", row.title].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityHint("Opens the thread")
        .accessibilityIdentifier("chat.card.title.\(row.threadId)")
    }
}

/// His words at the right, their time under them. What the answer replies to is one line till he taps it.
struct TimelineCardBubble: View {
    let row: TimelineCardSaid
    let thread: String
    let onOpen: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Spacer(minLength: row.gap)
            if row.cut {
                Button(action: onOpen) { bubble }
                    .buttonStyle(.plain)
                    .accessibilityHint(row.open ? "Shows one line of it" : "Shows all of it")
                    .accessibilityIdentifier("chat.card.asked.\(thread)")
            } else {
                bubble
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("chat.card.\(row.asked ? "asked" : "said").\(thread)")
            }
        }
        .padding(.top, TimelineCardLook.bubbleMargin.top)
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var bubble: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(row.cut && !row.open ? OrgThreadEntries.flat(row.said.words) : row.said.words)
                .font(.body)
                .foregroundStyle(.primary)
                .multilineTextAlignment(.leading)
                .lineLimit(row.cut && !row.open ? 1 : nil)
            Text(row.line).font(.caption).foregroundStyle(Theme.secondaryOnCard).lineLimit(1)
        }
        .padding(.top, TimelineCardLook.bubblePad.top)
        .padding(.horizontal, TimelineCardLook.bubblePad.side)
        .padding(.bottom, TimelineCardLook.bubblePad.bottom)
        .background(Theme.Chat.userBubble, in: Theme.Radius.shape(Theme.Radius.chatBubble))
        .contentShape(Rectangle())
        .wearing(row.said.reactions.isEmpty ? nil : MessageReactions(row.said.reactions))
    }
}

/// The last rows of a card: the list of a question with his own answer in it, or the box alone; the line of the time and the keys.
/// The parts are the Threads page's own, at the heights the layout gave them. `box`: the drawing of the box, or the real field over
/// this row, which keeps its place in here whatever the card turns into.
struct TimelineCardLightFoot<Field: View>: View {
    let foot: TimelineCardFoot
    let act: (TimelineCardAct) -> Void
    @ViewBuilder let box: (MessageBoxEdge) -> Field

    private var light: TimelineCardLight { foot.light ?? TimelineCardLight() }

    var body: some View {
        let options = light.list?.options ?? [], word = light.list?.word
        VStack(alignment: .leading, spacing: TimelineCardLook.keysGap) {
            if !options.isEmpty || light.box {
                OrgLightOptions(choices: options, answered: word != nil, taken: word == nil ? nil : light.list?.picked, ownTaken: word == OrgStatusWords.replied,
                                disabled: OrgThreadFollowUpSends.shared.inFlight.contains(foot.cardKey), idPrefix: "chat.card.option.\(foot.threadId)",
                                measured: .init(heights: light.heights, number: OrgOptionLook.number()), owns: light.own || light.box, framed: !options.isEmpty) { o in
                    if let row = foot.options { OrgThreadsPerf.tapped(); act(.choose(row, o)) }
                } own: {
                    box(light.own ? .bare : .outlined)
                }
            }
            if light.keys { TimelineCardKeys(foot: foot, light: light, act: act) }
        }
    }
}

/// The box as it stands at rest: empty, or with his words he left there unsent.
struct TimelineCardStand: View {
    let foot: TimelineCardFoot
    let edge: MessageBoxEdge
    let act: (TimelineCardAct) -> Void

    var body: some View {
        OrgLightStand(draft: foot.draftKey, words: foot.asks != nil ? foot.resting : "", label: foot.fieldLabel, id: "chat.card.reply.\(foot.threadId)", edge: edge, tells: foot.tellsDraft) {
            act(.write(foot, speaks: false))
        } speak: {
            act(.write(foot, speaks: true))
        }
        .frame(height: TimelineCardLook.boxHeight())
    }
}

/// When the answer was written, or how his press went; its three dots, once he tapped it; its keys.
struct TimelineCardKeys: View {
    let foot: TimelineCardFoot
    let light: TimelineCardLight
    let act: (TimelineCardAct) -> Void

    var body: some View {
        OrgLightAnswerRow(stacks: foot.stacked, line: TimelineCardLook.keyLine()) {
            Text(foot.line).lineLimit(2).minimumScaleFactor(0.6).accessibilityIdentifier("chat.card.line.\(foot.threadId)")
        } dots: {
            if TimelineCardTap.shared.card == foot.card || UIAccessibility.isVoiceOverRunning { dots }
        } keys: {
            TimelineCardKey(foot: foot, look: .light, act: act)
            if light.did { OrgLightDone(from: light.since.map(AppClock.onDeviceClock), id: "chat.card.did.\(foot.threadId)") { act(.fold([foot.foldKey])) } }
        }
    }

    private var dots: some View {
        Menu {
            if light.snoozes != nil, foot.key != .undo {
                Section("Snooze this reply") {
                    ForEach(OrgLight.snoozes(now: AppClock.now()), id: \.label) { s in Button(s.label) { act(.snooze(foot, s.until)) } }
                }
            }
            Button("Open thread", systemImage: "arrow.up.right") { act(.open(threadId: foot.threadId, title: foot.title)) }
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = light.copies }
        } label: { OrgLightDots() }
        .walnutMenuTouch()
        .accessibilityLabel("More for this message")
        .accessibilityIdentifier("chat.card.more.\(foot.threadId)")
    }
}
