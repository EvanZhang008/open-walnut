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

/// The one line of what he is through with.
struct TimelineCardAcks: View {
    let open: Bool
    let onToggle: () -> Void

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 7) {
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                Text(OrgStatusWords.acknowledged).font(.footnote)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.secondaryOnCard)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, TimelineMetrics.hMargin)
        .accessibilityLabel(OrgStatusWords.acknowledged)
        .accessibilityValue(open ? "Open" : "Closed")
        .accessibilityHint(open ? "Folds them" : "Shows them")
        .accessibilityIdentifier("chat.acks")
    }
}

/// The last rows of a card: the list of a question with his own answer in it, or the box alone; the line of the time and the keys.
/// `box`: the drawing of the box, or the real field over this row, which keeps its place in here whatever the card turns into.
struct TimelineCardLightFoot<Field: View>: View {
    let foot: TimelineCardFoot
    let act: (TimelineCardAct) -> Void
    @ViewBuilder let box: (MessageBoxEdge) -> Field

    private var light: TimelineCardLight { foot.light ?? TimelineCardLight() }
    private var options: [OrgThread.Option] { light.list?.options ?? [] }
    /// His own words answered it.
    private var ownTaken: Bool { light.list?.word == OrgStatusWords.replied }

    var body: some View {
        VStack(alignment: .leading, spacing: TimelineCardLook.keysGap) {
            if !options.isEmpty || light.box {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(options.enumerated()), id: \.element.id) { i, o in option(i, o) }
                    if light.own || light.box { ownRow }
                }
                .background { if !options.isEmpty { Theme.Radius.shape(Theme.Radius.notice).strokeBorder(Theme.Chat.outline, lineWidth: 1) } }
            }
            if light.keys { TimelineCardKeys(foot: foot, light: light, act: act) }
        }
    }

    private var taken: String? {
        guard let list = light.list, list.word != nil else { return nil }
        return list.picked
    }

    private func option(_ i: Int, _ o: OrgThread.Option) -> some View {
        let words = TimelineCardLook.optionWords(o), answered = light.list?.word != nil, picked = o.id == taken
        let ink: Color = answered && !picked ? Theme.secondaryOnCard : .primary
        return Button { if let row = foot.options { OrgThreadsPerf.tapped(); act(.choose(row, o)) } } label: {
            HStack(alignment: .firstTextBaseline, spacing: TimelineCardLook.numberGap) {
                number(i + 1, picked: picked)
                (Text(words.name).font(.body.weight(.semibold)).foregroundStyle(ink)
                    + Text(words.detail.isEmpty ? "" : "  \(words.detail)").font(.body).foregroundStyle(Theme.secondaryOnCard))
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, TimelineCardLook.optionPad.side)
            .frame(height: light.heights.indices.contains(i) ? light.heights[i] : nil)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(answered || OrgThreadFollowUpSends.shared.inFlight.contains(foot.cardKey))
        .overlay(alignment: .top) { if i > 0 { hairline } }
        .accessibilityLabel([words.name, words.detail].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("chat.card.option.\(foot.threadId).\(o.id)")
    }

    private var ownRow: some View {
        HStack(alignment: .top, spacing: 0) {
            if light.own { number(options.count + 1, picked: ownTaken).padding(.leading, TimelineCardLook.optionPad.side).padding(.top, LetterReplyField.verticalInset) }
            box(light.own ? .bare : .outlined)
        }
        .overlay(alignment: .top) { if light.own { hairline } }
    }

    private func number(_ n: Int, picked: Bool) -> some View {
        Group {
            if picked { Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(.primary) } else { Text("\(n)").font(.body).foregroundStyle(Theme.secondaryOnCard) }
        }
        .frame(width: TimelineCardLook.numberWidth(), alignment: .leading)
        .accessibilityHidden(true)
    }

    private var hairline: some View { Rectangle().fill(Theme.Chat.outline).frame(height: 0.5) }
}

/// The box as it stands at rest: empty, or with his words he left there unsent.
struct TimelineCardStand: View {
    let foot: TimelineCardFoot
    let edge: MessageBoxEdge
    let act: (TimelineCardAct) -> Void

    var body: some View {
        let left = foot.tellsDraft ? OrgThreadEntries.flat(ComposerDrafts.shared.draft(foot.draftKey)) : ""
        let rest = foot.asks != nil ? foot.resting : ""
        OrgBoxFieldStand(words: left.isEmpty ? rest : left, label: left.isEmpty ? foot.fieldLabel : "\(foot.fieldLabel). Not sent yet: \(left)",
                         id: "chat.card.reply.\(foot.threadId)", edge: edge, typed: !left.isEmpty) {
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
        Group {
            if foot.stacked {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 4) { time; dots; Spacer(minLength: 0) }.frame(height: TimelineCardLook.keyLine())
                    HStack(spacing: 4) { keys }.frame(height: TimelineCardLook.keyLine())
                }
            } else {
                HStack(spacing: 4) {
                    time
                    dots
                    Spacer(minLength: 0)
                    keys
                }
                .frame(height: TimelineCardLook.keyLine())
            }
        }
        .minimumScaleFactor(0.6)
    }

    private var time: some View {
        Text(foot.line)
            .font(.caption)
            .foregroundStyle(Theme.secondaryOnCard)
            .lineLimit(2)
            .accessibilityIdentifier("chat.card.line.\(foot.threadId)")
    }

    @ViewBuilder
    private var dots: some View {
        if TimelineCardTap.shared.card == foot.card || UIAccessibility.isVoiceOverRunning {
            Menu {
                if light.snoozes != nil, foot.key != .undo {
                    Section("Snooze") {
                        ForEach(OrgThreadModel.snoozeChoices(now: AppClock.now()), id: \.label) { s in Button(s.label) { act(.snooze(foot, s.until)) } }
                    }
                }
                Button("Open thread", systemImage: "arrow.up.right") { act(.open(threadId: foot.threadId, title: foot.title)) }
                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = light.copies }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.secondaryOnCard)
                    .frame(width: voiceControlTarget, height: voiceControlTarget)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More for this answer")
            .accessibilityIdentifier("chat.card.more.\(foot.threadId)")
        }
    }

    @ViewBuilder
    private var keys: some View {
        if foot.key == .undo {
            OrgAckUndoPress { act(.undo(foot)) } key: { press in
                Button(action: press) { Text(OrgAckStay.undoWord).font(.subheadline).lineLimit(1).padding(.horizontal, Theme.Space.sm).walnutTouchTarget() }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(OrgAckStay.undoWord): \(foot.title)")
                    .accessibilityIdentifier("chat.card.undo.\(foot.threadId)")
            }
        } else {
            TimelineCardKey(foot: foot, act: act)
        }
        if light.did {
            Button { act(.fold([foot.foldKey])) } label: {
                HStack(spacing: 6) {
                    Text(OrgStatusWords.acknowledged).font(.subheadline).lineLimit(1)
                    TimelineCardRing(since: light.since)
                }
                .foregroundStyle(Theme.secondaryOnCard)
                .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityHint("Folds it now")
            .accessibilityIdentifier("chat.card.did.\(foot.threadId)")
        }
    }
}

/// The rest of the minute an answer he is through with stays where it is: empty, and gone, at its end.
struct TimelineCardRing: View {
    let since: Date?
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 12

    var body: some View {
        if let since, since.addingTimeInterval(OrgAckStay.holdSeconds) > AppClock.now() {
            let hold = OrgAckStay.holdSeconds
            TimelineView(.explicit(stride(from: 0, through: hold, by: hold / 60).map { AppClock.onDeviceClock(since).addingTimeInterval($0) })) { at in
                let left = max(0, 1 - at.date.timeIntervalSince(AppClock.onDeviceClock(since)) / hold)
                Circle()
                    .trim(from: 0, to: left)
                    .stroke(Theme.secondaryOnCard, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .background { Circle().stroke(Theme.Chat.outline, lineWidth: 1.5) }
                    .opacity(left > 0 ? 1 : 0)
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        }
    }
}
