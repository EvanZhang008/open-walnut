import SwiftUI
import UIKit

/// How an emoji on his message looks, the same in the chat's list (UIKit) and everywhere else (SwiftUI): a
/// small chip that hangs at the leading end of his bubble's lower edge, or stands under words with no bubble.
enum MessageReactionLook {
    static let hPad: CGFloat = 7
    static let vPad: CGFloat = 3
    static let gap: CGFloat = 4
    static let line: CGFloat = 0.5
    /// How far it reaches up over the bubble's edge (inside the bubble's own padding, so no word is covered).
    static let overlap: CGFloat = 6
    /// How far in from the bubble's leading edge it starts.
    static let lead: CGFloat = 10
    static let fill = Theme.Chat.panelColor
    static let border = Theme.Chat.outlineColor

    static func height(_ font: UIFont) -> CGFloat { ceil(font.lineHeight) + vPad * 2 }
    /// What it adds under a bubble.
    static func room(_ font: UIFont) -> CGFloat { height(font) - overlap }
    static func width(_ emoji: String, _ font: UIFont) -> CGFloat {
        ceil((emoji as NSString).size(withAttributes: [.font: font]).width) + hPad * 2
    }
}

// MARK: - SwiftUI

/// The chips by themselves, for words that stand in no bubble. Nothing where there is none.
struct MessageReactionChips: View {
    let reactions: MessageReactions?

    var body: some View {
        if let list = reactions?.list, !list.isEmpty {
            HStack(spacing: MessageReactionLook.gap) {
                ForEach(Array(list.enumerated()), id: \.offset) { _, one in
                    Text(one.emoji)
                        .font(.caption)
                        .lineLimit(1)
                        .padding(.horizontal, MessageReactionLook.hPad)
                        .padding(.vertical, MessageReactionLook.vPad)
                        .background(Color(uiColor: MessageReactionLook.fill), in: Capsule())
                        .overlay { Capsule().strokeBorder(Color(uiColor: MessageReactionLook.border), lineWidth: MessageReactionLook.line) }
                }
            }
            .fixedSize()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(MessageReactions.spoken(list))
            .accessibilityAddTraits(.isStaticText)
            .accessibilityIdentifier("message.reactions")
        }
    }
}

extension View {
    /// His bubble with the chips hanging at its lower edge.
    @ViewBuilder
    func wearing(_ reactions: MessageReactions?) -> some View {
        if reactions?.list.isEmpty == false {
            VStack(alignment: .leading, spacing: -MessageReactionLook.overlap) {
                self
                MessageReactionChips(reactions: reactions).padding(.leading, MessageReactionLook.lead)
            }
        } else {
            self
        }
    }
}

// MARK: - The chat's list

extension TimelineRowBuilder {
    /// Puts the reactions on the last bubble of his message, with their room in its row's height. A message
    /// of pictures or files alone has no bubble: they get a row under it.
    func wear(_ reactions: MessageReactions?, on rows: inout [TimelineRow], nextID: () -> String) {
        guard let list = reactions?.list, !list.isEmpty else { return }
        let font = TimelineTextStyler.captionFont
        for i in rows.indices.reversed() {
            guard case .userBubble(let text, let size, let failed, let pending, let added, _) = rows[i].content else { continue }
            rows[i] = TimelineRow(id: rows[i].id, revision: rows[i].revision,
                                  content: .userBubble(text: text, textSize: size, failed: failed, pending: pending,
                                                       added: added, reactions: list),
                                  height: rows[i].height + MessageReactionLook.room(font), card: rows[i].card)
            return
        }
        switch rows.last?.content {
        case .image, .localImages, .fileAttachment:
            rows.append(TimelineRow(
                id: nextID(), revision: 0,
                content: .userBubble(text: NSAttributedString(), textSize: .zero, failed: false, pending: false, reactions: list),
                height: MessageReactionLook.height(font) + TimelineMetrics.textVPad * 2
            ))
        default: break
        }
    }
}

/// The same chips in the chat's list, laid out by hand at the size the row's height was built with.
final class MessageReactionChipsView: UIView {
    private var chips: [UILabel] = []
    private(set) var fitting: CGSize = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        // The bubble under it keeps its long press.
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        accessibilityIdentifier = "message.reactions"
        isHidden = true
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: MessageReactionChipsView, _) in view.paintBorders() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ reactions: [MessageReaction]) {
        isHidden = reactions.isEmpty
        chips.forEach { $0.removeFromSuperview() }
        chips = []
        fitting = .zero
        guard !reactions.isEmpty else { return }
        accessibilityLabel = MessageReactions.spoken(reactions)
        let font = TimelineTextStyler.captionFont, height = MessageReactionLook.height(font)
        var x: CGFloat = 0
        for one in reactions {
            let chip = UILabel()
            chip.text = one.emoji
            chip.font = font
            chip.textAlignment = .center
            chip.backgroundColor = MessageReactionLook.fill
            chip.layer.borderWidth = MessageReactionLook.line
            chip.layer.cornerRadius = height / 2
            chip.clipsToBounds = true
            chip.frame = CGRect(x: x, y: 0, width: MessageReactionLook.width(one.emoji, font), height: height)
            addSubview(chip)
            chips.append(chip)
            x = chip.frame.maxX + MessageReactionLook.gap
        }
        fitting = CGSize(width: x - MessageReactionLook.gap, height: height)
        paintBorders()
    }

    private func paintBorders() {
        for chip in chips { chip.layer.borderColor = MessageReactionLook.border.resolvedColor(with: traitCollection).cgColor }
    }
}
