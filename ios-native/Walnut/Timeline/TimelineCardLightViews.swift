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
        .accessibilityIdentifier("chat.card.title.\(row.spot)")
    }
}

/// His words at the right, their time under them. What the answer replies to is one line till he taps it.
struct TimelineCardBubble: View {
    let row: TimelineCardSaid
    /// `TimelineCardRow.spot`.
    let spot: String
    let onOpen: () -> Void

    var body: some View {
        OrgLightAtRight {
            if row.cut {
                Button(action: onOpen) { bubble }
                    .buttonStyle(.plain)
                    .accessibilityHint(row.open ? "Shows one line of it" : "Shows all of it")
                    .accessibilityIdentifier("chat.card.asked.\(spot)")
            } else {
                bubble
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("chat.card.\(row.asked ? "asked" : "said").\(spot)")
            }
        }
        .padding(.top, TimelineCardLook.bubbleMargin.top)
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var bubble: some View {
        OrgLightBubble(words: row.said.words, line: row.line, short: row.cut && !row.open, reactions: row.said.reactions.isEmpty ? nil : MessageReactions(row.said.reactions))
            .contentShape(Rectangle())
    }
}

/// The last rows of a card: the list of a question with his own answer in it, or the box alone; the line of the time and the keys.
/// The parts are the Threads page's own, at the heights the layout gave them. `box`: the drawing of the box, or the real field over
/// this row, which keeps its place in here whatever the card turns into.
struct TimelineCardLightFoot<Field: View>: View {
    let foot: TimelineCardFoot
    /// The real field stands in it.
    var open = false
    let act: (TimelineCardAct) -> Void
    @ViewBuilder let box: (MessageBoxEdge) -> Field

    private var light: TimelineCardLight { foot.light ?? TimelineCardLight() }

    var body: some View {
        let options = light.list?.options ?? [], word = light.list?.word
        VStack(alignment: .leading, spacing: TimelineCardLook.keysGap) {
            if !options.isEmpty || light.box {
                OrgLightOptions(choices: options, answered: word != nil, taken: word == nil ? nil : light.list?.picked, ownTaken: word == OrgStatusWords.replied,
                                disabled: OrgThreadFollowUpSends.shared.inFlight.contains(foot.cardKey), idPrefix: "chat.card.option.\(foot.spot)",
                                measured: .init(heights: light.heights, number: OrgOptionLook.number()), owns: light.own || light.box, framed: !options.isEmpty) { o in
                    if let row = foot.options { OrgThreadsPerf.tapped(); act(.choose(row, o)) }
                } own: {
                    box(light.own ? .bare : .outlined)
                }
            }
            if light.keys { TimelineCardKeys(foot: foot, light: light, open: open, act: act) }
        }
    }
}

/// The box as it stands at rest: empty, or with his words he left there unsent.
struct TimelineCardStand: View {
    let foot: TimelineCardFoot
    let edge: MessageBoxEdge
    let act: (TimelineCardAct) -> Void

    var body: some View {
        OrgLightStand(draft: foot.draftKey, words: foot.asks != nil ? foot.resting : "", label: foot.fieldLabel, id: "chat.card.reply.\(foot.spot)", edge: edge, tells: foot.tellsDraft) {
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
    var open = false
    let act: (TimelineCardAct) -> Void

    var body: some View {
        OrgLightAnswerRow(stacks: foot.stacked, line: TimelineCardLook.keyLine(), lines: light.lines) {
            Text(foot.line).lineLimit(2).minimumScaleFactor(0.6).accessibilityIdentifier("chat.card.line.\(foot.spot)")
        } dots: {
            if TimelineCardTap.shared.card == foot.card || UIAccessibility.isVoiceOverRunning { dots }
        } keys: {
            TimelineCardKey(foot: foot, look: .light, act: act)
            // One he writes on stays.
            if light.did {
                OrgLightDone(from: light.since.map(AppClock.onDeviceClock), id: "chat.card.did.\(foot.spot)",
                             onFold: light.folds && !open && !OrgLight.hasWords(foot.draftKey) ? { act(.fold([foot.foldKey])) } : nil)
                    .accessibilityLabel("\(OrgStatusWords.acknowledged): \(foot.name)")
            }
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
        .accessibilityLabel("More for this message: \(foot.name)")
        .accessibilityIdentifier("chat.card.more.\(foot.spot)")
    }
}
