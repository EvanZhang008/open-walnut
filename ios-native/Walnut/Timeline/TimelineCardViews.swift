import SwiftUI
import UIKit

/// The one ground behind a card's rows, drawn by the layout: what he acknowledged stands on the handled grey.
final class TimelineCardGround: UICollectionReusableView {
    static let kind = "threadCard"
    static let greyedKind = "threadCard.greyed"
    static let lightKind = "threadCard.light"

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        layer.cornerRadius = TimelineCardLook.corner
        layer.cornerCurve = .continuous
        backgroundColor = UIColor(OrgKeysBelowLook.card)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: TimelineCardGround, _) in view.paintEdge() }
    }

    /// The new look's: a thin line on the page's own ground.
    private var outlined = false {
        didSet {
            layer.cornerRadius = outlined ? TimelineCardLook.lightCorner : TimelineCardLook.corner
            layer.borderWidth = outlined ? 1 : 0
            paintEdge()
        }
    }
    private func paintEdge() { layer.borderColor = outlined ? Theme.Chat.outlineColor.resolvedColor(with: traitCollection).cgColor : nil }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func apply(_ attributes: UICollectionViewLayoutAttributes) {
        super.apply(attributes)
        outlined = attributes.representedElementKind == Self.lightKind
        backgroundColor = outlined ? .systemBackground : attributes.representedElementKind == Self.greyedKind ? OrgLightLook.handled : UIColor(OrgKeysBelowLook.card)
    }
}

/// A card's head, its foot, or the one line it folds to.
struct TimelineCardRowView: View {
    let row: TimelineCardRow
    var onFold: () -> Void = {}
    var act: (TimelineCardAct) -> Void = { _ in }

    var body: some View {
        switch row.part {
        case .head(let folds): head(folds: folds)
        case .line: line
        case .name(let request, let waits): TimelineCardName(row: row, request: request, waits: waits, act: act)
        case .said(let said): TimelineCardBubble(row: said, thread: row.threadId, onOpen: onFold)
        case .end(let foot): TimelineCardFootView(foot: foot, act: act)
        case .acks(let open):
            OrgLightHandled(open: open, id: "chat.acks", action: onFold)
                .padding(.horizontal, TimelineMetrics.hMargin)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        case .foot(let foot): TimelineCardFootView(foot: foot, act: act)
        case .options(let row):
            OrgOptionButtons(choices: row.choice.options, answered: row.choice.word, picked: row.choice.picked,
                             disabled: OrgThreadFollowUpSends.shared.inFlight.contains(row.cardKey), idPrefix: "chat.card.option.\(row.threadId)") {
                act(.choose(row, $0))
            }
            .padding(.horizontal, TimelineMetrics.hMargin)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func head(folds: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Button { act(.open(threadId: row.threadId, title: row.title)) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.word)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(row.asks ? Theme.needsText : Theme.secondaryOnCard)
                        .lineLimit(1)
                    Text(row.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(row.word), \(row.title)")
            .accessibilityHint("Opens the thread")
            .accessibilityIdentifier("chat.card.title.\(row.threadId)")
            if folds {
                Button(action: onFold) {
                    Image(systemName: "chevron.up")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.secondaryOnCard)
                        .frame(width: TimelineCardLook.foldKey, alignment: .trailing)
                        .frame(maxHeight: .infinity, alignment: .top)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Fold")
                .accessibilityIdentifier("chat.card.fold.\(row.threadId)")
            }
        }
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var line: some View {
        Button(action: onFold) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                Text(TimelineRowBuilder.foldedText(row))
                    .font(.subheadline)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.secondaryOnCard)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityLabel(TimelineRowBuilder.foldedText(row))
        .accessibilityHint("Shows the reply")
        .accessibilityIdentifier("chat.card.folded.\(row.threadId)")
    }
}

/// The last row of a card at rest (`OrgBoxFieldRow`, the Threads page's own shape): the input box stands there at
/// once, its key at its right. The real field takes the box's very place over this row once he touches it.
struct TimelineCardFootView: View {
    let foot: TimelineCardFoot
    let act: (TimelineCardAct) -> Void

    var body: some View {
        Group {
            if foot.light != nil {
                TimelineCardLightFoot(foot: foot, act: act) { TimelineCardStand(foot: foot, edge: $0, act: act) }
            } else if foot.takesWords {
                OrgBoxFieldRow(writing: false) {
                    TimelineCardFootWords(foot: foot)
                } stand: {
                    OrgBoxFieldStand(words: foot.resting, label: foot.fieldLabel, id: "chat.card.reply.\(foot.threadId)") {
                        act(.write(foot, speaks: false))
                    } speak: {
                        act(.write(foot, speaks: true))
                    }
                } field: {
                    EmptyView()
                } ack: {
                    TimelineCardKey(foot: foot, act: act)
                } smallAck: {
                    EmptyView()
                }
            } else {
                VStack(alignment: .leading, spacing: TimelineCardLook.rowGap) {
                    TimelineCardFootWords(foot: foot).frame(minHeight: TimelineCardLook.line)
                    TimelineCardKey(foot: foot, act: act)
                }
            }
        }
        .padding(.horizontal, TimelineMetrics.hMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The small line over the box: when the words were written or how his press went; words he left unsent say so.
struct TimelineCardFootWords: View {
    let foot: TimelineCardFoot
    /// The field is on screen: his words stand in it.
    var writing = false

    var body: some View {
        let words = writing || !foot.tellsDraft ? "" : ComposerDrafts.shared.draft(foot.draftKey).trimmingCharacters(in: .whitespacesAndNewlines)
        Text(words.isEmpty ? foot.line : "Not sent yet: \(words)")
            .font(.footnote)
            .foregroundStyle(Theme.secondaryOnCard)
            .lineLimit(1)
            .accessibilityIdentifier("chat.card.line.\(foot.threadId)")
    }
}

/// The key beside the box: Acknowledge (of a reply, or of the question it asks), its Undo, or the way to the thread.
struct TimelineCardKey: View {
    let foot: TimelineCardFoot
    /// `small`: on the line over the field while he writes, small words, the same press. `light`: as on the lighter Threads page.
    enum Look { case row, small, light }
    var look = Look.row
    let act: (TimelineCardAct) -> Void

    var body: some View {
        switch foot.key {
        case .none: EmptyView()
        case .acknowledge(let at):
            key("Acknowledge", "chat.card.ack") { OrgThreadsPerf.tapped(); act(.acknowledge(foot, at: at)) }
        case .acknowledgeDecision:
            key("Acknowledge", "chat.card.decision.ack") { OrgThreadsPerf.tapped(); act(.ackDecision(foot)) }
                .accessibilityHint(OrgDecisionAckKey.hint)
        case .openThread:
            key("Open thread", "chat.card.open") { act(.open(threadId: foot.threadId, title: foot.title)) }
        case .undo:
            OrgAckUndoPress { act(.undo(foot)) } key: { key(OrgAckStay.undoWord, "chat.card.undo", press: $0) }
        }
    }

    @ViewBuilder
    private func key(_ words: String, _ id: String, press: @escaping () -> Void) -> some View {
        switch look {
        case .small:
            Button(action: press) {
                Text(words).font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryOnCard).walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(words): \(foot.title)")
            .accessibilityIdentifier("\(id).\(foot.threadId)")
        case .light:
            Button(words, action: press)
                .buttonStyle(.orgLight(words == OrgAckStay.undoWord ? .tinted : .key))
                .accessibilityLabel("\(words): \(foot.title)")
                .accessibilityIdentifier("\(id).\(foot.threadId)")
        case .row:
            Button(action: press) { Text(words).lineLimit(1) }
                .buttonStyle(.walnut(.secondary, size: .small))
                .frame(minHeight: TimelineCardLook.keyHeight)
                .accessibilityLabel("\(words): \(foot.title)")
                .accessibilityIdentifier("\(id).\(foot.threadId)")
        }
    }
}
