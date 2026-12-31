import UIKit

/// The new look of a thread's card in the chat (experiment `threads_light_card`): what its rows hold and how tall
/// each part is. The rows themselves: `TimelineRowBuilder.lightCard`. Drawn: TimelineCardLightViews.swift.
extension TimelineCards {
    static let lightExperiment = "threads_light_card"
}

extension ChatCardFact {
    /// One message of his that stands on a card.
    struct Said: Hashable, Sendable {
        let id: String
        /// The send it was filed under (`OrgThreadMessage.key`); "": not known.
        var key = ""
        let words: String
        let at: String
        var reactions: [MessageReaction] = []
        /// How far a send of it got, while it is not there yet.
        var stage: String?

        /// It is the chat's own message `m`: by its send, else by its very words on this thread or at the very same time. Pure.
        func isSame(as m: ChatMessage, on thread: String) -> Bool {
            if !key.isEmpty, [m.walnutMessageId, m.clientMessageId, m.messageId].contains(key) { return true }
            guard m.thread?.id == thread || ChatCardFact.milliseconds(m.createdAt).map({ $0 == ChatCardFact.milliseconds(at) }) == true else { return false }
            return OrgThreadEntries.flat(m.text) == OrgThreadEntries.flat(words)
        }
    }
}

extension ChatCardFact.Answer {
    /// He is through with it, or it asks him no more.
    var handled: Bool { acknowledged || over != nil || choice?.word != nil }
    /// It has a key: he has to read or to decide it.
    var waits: Bool { !handled && snoozed == nil && (ackAt != nil || decides || asksToo) }
    /// It may go into the one line of what he is through with.
    var folds: Bool { snoozed == nil && (handled || (tells && !wip)) }
}

/// Of a card in the new look, on each of its rows.
struct TimelineCardLit: Hashable {
    /// `TimelineCards.foldKey`.
    let key: String
    /// It goes into the one line.
    let done: Bool
    /// When he was through with it on this visit; nil: he is not, or his press is not saved yet.
    let since: Date?
    /// The red dot.
    let waits: Bool
}

/// His words as a bubble on a card.
struct TimelineCardSaid: Hashable {
    let said: ChatCardFact.Said
    let line: String
    /// The answer replies to it (false: he wrote it on the answer).
    let asked: Bool
    /// It takes more than one line: one line is drawn till he taps it.
    let cut: Bool
    let open: Bool
    /// The least room left of the bubble.
    let gap: CGFloat
}

/// What a card's last rows hold in the new look, any part of it: the list of a question, the line of the time and the
/// keys, the box.
struct TimelineCardLight: Hashable {
    var list: ChatCardFact.Choice?
    /// The height of each option.
    var heights: [CGFloat] = []
    /// The list ends with his own answer: that row is the card's box.
    var own = false
    var keys = false
    /// The box under the card, with no list around it.
    var box = false
    /// It says that he is through with it, with the rest of its minute from `since`.
    var did = false
    var since: Date?
    /// The message a Snooze puts aside; nil: it cannot be.
    var snoozes: String?
    /// What Copy takes.
    var copies = ""
}

extension TimelineCardFoot {
    /// Its list, as `ChatCardsModel.choose` takes it.
    var options: TimelineCardOptions? {
        light?.list.map { TimelineCardOptions(threadId: threadId, foldKey: foldKey, cardKey: cardKey, rowAt: rowAt, choice: $0) }
    }
}

extension TimelineRow {
    /// What the card's keys and its sight go by: its foot, or the row that holds its keys where it has no box.
    var cardEnd: TimelineCardFoot? {
        guard case .threadCard(let row) = content else { return nil }
        switch row.part {
        case .foot(let foot), .end(let foot): return foot
        default: return nil
        }
    }
}

extension TimelineCardLook {
    static let lightInset: CGFloat = 12
    /// More room at the left than at the right: the red dot stands there.
    static let lightLead: CGFloat = 4
    static let lightPad: CGFloat = 14
    static let lightCorner = Theme.Radius.card
    static let lightGreyed: CGFloat = 0.62
    static let dot: CGFloat = 7
    /// From the dot's left edge to the words.
    static let dotOut: CGFloat = 13
    static let bubblePad = (top: CGFloat(9), side: CGFloat(15), bottom: CGFloat(8))
    static let bubbleMargin = (top: CGFloat(4), bottom: CGFloat(4) + MessageReactionLook.hangs)
    static let optionPad = (vertical: CGFloat(11), side: CGFloat(13))
    static let numberGap: CGFloat = 10
    static let keysGap: CGFloat = 4

    static func lightWidth(_ page: CGFloat) -> CGFloat { max(80, page - lightInset * 2 - lightLead) }

    static var optionName: UIFont { .systemFont(ofSize: TimelineTextStyler.bodyFont.pointSize, weight: .semibold) }

    /// The words of an option as one run: its name, then what it comes with.
    static func optionWords(_ o: OrgThread.Option) -> (name: String, detail: String) {
        let shown = WalnutOptionLabel.shown(o.label)
        let detail = [o.detail ?? "", o.recommended == true || shown.marked ? WalnutOptionLabel.recommendedWord : ""].filter { !$0.isEmpty }
        return (shown.label, detail.joined(separator: " \u{00B7} "))
    }

    /// The column of the numbers grows with the text.
    static func numberWidth() -> CGFloat { max(14, ceil(TimelineTextStyler.bodyFont.pointSize * 0.9)) }

    static func keyLine() -> CGFloat { max(keyHeight, ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.subheadlineFont)) + 8) }
    static func keysHeight(stacked: Bool) -> CGFloat { stacked ? keyLine() * 2 : keyLine() }

    static func lightHeight(_ light: TimelineCardLight, stacked: Bool) -> CGFloat {
        let list = light.heights.reduce(0, +) + (light.own || light.box ? boxHeight() : 0)
        let keys = light.keys ? keysHeight(stacked: stacked) : 0
        return list + keys + (list > 0 && keys > 0 ? keysGap : 0)
    }
}
