import SwiftUI
import UIKit

/// The rows of a reply whose parts are drawn as their threads' cards ("On, as cards", `TimelineInput.cards`).
/// A card is no view of its own: its head and foot are two small rows, its words are the chat's ordinary rows
/// laid out at the card's width between them, and the layout draws one ground behind them all.
extension TimelineRowBuilder {
    /// A saved reply's rows with its cards, or nil when no part of it is a thread's this chat knows: it is
    /// then drawn as it always was.
    func cardRows(for message: ChatMessage, namespace: String, width: CGFloat, expandedRowIDs: Set<String>,
                  listHidden: Bool) -> (rows: [TimelineRow], threads: Set<String>)? {
        guard let cards, let pieces = ChatCardPieces.of(message) else { return nil }
        var rows: [TimelineRow] = []
        var drawn: Set<String> = []
        var next = 0
        for (i, piece) in pieces.enumerated() {
            switch piece {
            case .words(let text):
                let built = wordRows(TimelineTurnMarker.strip(text, listHidden: listHidden), width: width, namespace: namespace, from: next)
                next += built.count
                rows += built
            case .card(let thread, let text, let closed):
                let words = TimelineTurnMarker.strip(text, listHidden: listHidden)
                guard let fact = cards.facts[thread] else {
                    let built = wordRows(words, width: width, namespace: namespace, from: next)
                    next += built.count
                    rows += built
                    continue
                }
                guard !words.isEmpty else { continue }
                drawn.formUnion([thread, fact.threadId])
                let id = "\(namespace)#card\(i)"
                let answer = fact.part(words: words, at: message.createdAt)
                let key = TimelineCards.foldKey(fact.threadId, answer?.key)
                if cards.light {
                    rows += lightCard(id, fact: fact, answer: answer, words: words, message: message, closed: closed, note: cards.notes[key], namespace: namespace,
                                      from: &next, width: width, expanded: expandedRowIDs)
                    continue
                }
                let folds = (answer?.acknowledged == true || answer?.over != nil) && cards.folded.contains(key)
                if folds, !expandedRowIDs.contains(id) {
                    rows.append(foldedRow(id: id, fact: fact, word: answer?.over ?? OrgStatusWords.acknowledged, width: width))
                    continue
                }
                let place = TimelineCardPlace(id: id, greyed: (answer?.acknowledged == true && !folds) || answer?.choice?.word != nil)
                rows.append(headRow(place, fact: fact, answer: answer, folds: folds, width: width))
                let inner = TimelineCardLook.width(width)
                var body = wordRows(words, width: inner, namespace: namespace, from: next)
                // It stands while his answer does, though the thread asks it no more: the options under it keep their place.
                if let question = answer?.choice?.question ?? (answer?.decides == true ? answer?.question : nil) {
                    body += wordRows(question, width: inner, namespace: namespace, from: next + body.count)
                }
                next += body.count
                rows += body.map { $0.inCard(place) }
                if let answer, let choice = answer.choice, !choice.options.isEmpty { rows.append(optionsRow(place, fact: fact, answer: answer, choice: choice, message: message, foldKey: key, width: width)) }
                if closed {
                    rows.append(footRow(place, fact: fact, answer: answer, message: message, words: words, note: cards.notes[key]))
                }
            }
        }
        return drawn.isEmpty ? nil : (rows, drawn)
    }

    /// The live reply's rows while its card lines come in, or nil when it has none yet (or none this chat
    /// knows). A part that is finished is laid out once and kept (`livePieces`); only the last one is laid
    /// out again as it grows. No foot: a card gets its box once the words are all there.
    func liveCardRows(_ raw: String, width: CGFloat, scope: String, revision: Int, listHidden: Bool) -> [TimelineRow]? {
        guard let cards, let pieces = ChatCardPieces.read(raw, streaming: true),
              pieces.contains(where: { if case .card(let t, _, _) = $0 { return cards.facts[t] != nil } else { return false } }) else {
            livePieces = [:]
            return nil
        }
        let namespace = TimelineScope.namespace(scope, "live")
        let inner = TimelineCardLook.width(width)
        var rows: [TimelineRow] = []
        var kept: [String: [TimelineRow]] = [:]
        var next = 0
        for (i, piece) in pieces.enumerated() {
            let last = i == pieces.count - 1
            let (text, fact): (String, ChatCardFact?) = switch piece {
            case .words(let t): (t, nil)
            case .card(let thread, let t, _): (t, cards.facts[thread])
            }
            let at = fact == nil ? width : cards.light ? TimelineCardLook.lightWidth(width) : inner
            fillsText = cards.light && fact != nil
            defer { fillsText = false }
            let built: [TimelineRow]
            if last {
                let shown = TimelineTurnMarker.stripLive(text, listHidden: listHidden)
                // The window a long live reply is bounded to (LiveMarkdownWindow), on the part that grows.
                let seg = LiveMarkdownWindow.segments(shown)
                built = wordRows(seg.omittedPrefix ? seg.head + seg.tail : shown, width: at, namespace: namespace, from: next,
                                 cache: .skip, revision: revision)
            } else {
                let key = "\(next)|\(at)|\(text)"
                built = livePieces[key] ?? wordRows(TimelineTurnMarker.strip(text, listHidden: listHidden), width: at, namespace: namespace, from: next)
                kept[key] = built
            }
            next += built.count
            guard let fact else { rows += built; continue }
            let id = "\(namespace)#card\(i)"
            let place = TimelineCardPlace(id: id, greyed: false, light: cards.light ? .init(key: "", done: false, since: nil, waits: false) : nil)
            rows.append(cards.light ? lightHead(place, fact: fact, answer: nil, at: nil, width: width) : headRow(place, fact: fact, answer: nil, folds: false, width: width))
            rows += built.map { $0.inCard(place) }
        }
        livePieces = kept
        return rows
    }

    /// The chat's own rows for some of a reply's words, numbered on from the ones before them.
    func wordRows(_ text: String, width: CGFloat, namespace: String, from index: Int,
                          cache: MarkdownParser.CacheMode = .shared, revision: Int = 0) -> [TimelineRow] {
        guard !text.isEmpty else { return [] }
        return assistantRows(ChatMessage(id: namespace, role: "assistant", text: text, createdAt: "", kind: nil),
                             width: width, idPrefix: namespace, cache: cache, clipOversized: cache != .skip,
                             revision: revision, firstIndex: index)
    }

    /// What a card says of itself.
    private static func word(_ fact: ChatCardFact, _ answer: ChatCardFact.Answer?) -> (word: String, asks: Bool) {
        let asks = answer.map { $0.choice?.word == nil && ($0.ackAt != nil || $0.decides) } ?? false
        return (answer?.choice?.word ?? answer?.over ?? (answer?.acknowledged == true ? OrgStatusWords.acknowledged : asks ? OrgStatusWords.needsYou : fact.word), asks)
    }

    private func headRow(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer?, folds: Bool, width: CGFloat) -> TimelineRow {
        let (word, asks) = Self.word(fact, answer)
        let row = TimelineCardRow(part: .head(folds: folds), threadId: fact.threadId, title: fact.title, word: word, asks: asks)
        let font = TimelineCardLook.titleFont()
        let room = TimelineCardLook.width(width) - TimelineMetrics.hMargin * 2 - (folds ? TimelineCardLook.foldKey : 0)
        let height = ceil(TimelineMetrics.hostedLineHeight(TimelineTextStyler.captionFont)) + 2
            + ceil(TimelineMetrics.hostedTextHeight(lines: max(1, wrappedLineCount(fact.title, font: font, width: room)), font: font)) + 1
        return TimelineRow(id: place.id, revision: folds ? 1 : 0, content: .threadCard(row), height: height, card: place)
    }

    private func foldedRow(id: String, fact: ChatCardFact, word: String, width: CGFloat) -> TimelineRow {
        let row = TimelineCardRow(part: .line, threadId: fact.threadId, title: fact.title, word: word)
        let font = TimelineTextStyler.subheadlineFont
        let room = TimelineCardLook.width(width) - TimelineMetrics.hMargin * 2 - font.lineHeight * 1.5
        let lines = max(1, wrappedLineCount(Self.foldedText(row), font: TimelineCardLook.titleFont(), width: room))
        return TimelineRow(id: id, revision: 2, content: .threadCard(row),
                           height: max(TimelineCardLook.line, ceil(TimelineMetrics.hostedTextHeight(lines: lines, font: font)) + 1),
                           card: TimelineCardPlace(id: id, greyed: false))
    }

    static func foldedText(_ row: TimelineCardRow) -> String { "\(row.word) \u{00B7} \(row.title)" }

    private func footRow(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer?, message: ChatMessage, words: String,
                         note: String?) -> TimelineRow {
        let foot = foot(place, fact: fact, answer: answer, message: message, words: words, note: note)
        return TimelineRow(id: "\(place.id)foot", revision: 0,
                           content: .threadCard(TimelineCardRow(part: .foot(foot), threadId: fact.threadId, title: fact.title, word: "")),
                           height: TimelineCardLook.footHeight(foot), card: place)
    }

    /// What the last row of a card says and does.
    func foot(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer?, message: ChatMessage, words: String,
              note: String?) -> TimelineCardFoot {
        let keys = cards ?? TimelineCards()
        // Till he answered it: from then his words are a reply like any other, never a second answer.
        let asks = answer?.decides == true && answer?.choice?.word == nil ? answer?.choice : nil
        let takesWords = asks != nil || (fact.takesWords && (answer?.decides != true || answer?.choice != nil))
        let undoable = keys.undoable.contains(TimelineCards.foldKey(fact.threadId, answer?.key))
        let key: TimelineCardFoot.Key = asks != nil ? (keys.acksDecisions ? .acknowledgeDecision : .none)
            : answer?.decides == true && undoable ? .undo : !takesWords ? .openThread
            // His answer to its question handled these words too.
            : (answer?.choice?.word == nil ? answer?.ackAt : nil).map { .acknowledge(at: $0) } ?? (undoable ? .undo : .none)
        // Said once on a card, at its head where that says it.
        let works = answer?.wip == true && Self.word(fact, answer).word != OrgStatusWords.wip
        return TimelineCardFoot(
            card: place.id, threadId: fact.threadId, title: fact.title, answer: answer?.key,
            line: note ?? ([Self.clock(message.createdAt)] + (works ? [OrgStatusWords.wip] : [])).filter { !$0.isEmpty }.joined(separator: " \u{00B7} "), draftKey: keys.draftKey(fact.threadId, answer?.key),
            cardKey: keys.draftKey(fact.threadId, nil), said: TimelineCardFoot.said(words),
            rowAt: ChatCardPieces.isSaved(message) ? message.createdAt : nil, asks: asks, key: key, takesWords: takesWords,
            stacked: OrgThreadCardLayout.actionsStack(Self.typeSize(TimelineTextStyler.adoptedCategory)),
            keepsKeyRoom: keys.acksDecisions && answer?.choice != nil)
    }

    /// A decision's options (`OrgOptionButtons`), each as tall as its words make it.
    private func optionsRow(_ place: TimelineCardPlace, fact: ChatCardFact, answer: ChatCardFact.Answer, choice: ChatCardFact.Choice, message: ChatMessage,
                            foldKey: String, width: CGFloat) -> TimelineRow {
        let label = UIFont.systemFont(ofSize: TimelineTextStyler.subheadlineFont.pointSize, weight: .medium), small = TimelineTextStyler.captionFont
        let room = TimelineCardLook.width(width) - TimelineMetrics.hMargin * 2 - Theme.Space.md * 2
        let heights = choice.options.map { o -> CGFloat in
            let shown = WalnutOptionLabel.shown(o.label)
            let mark = o.recommended == true || shown.marked
                ? ceil((WalnutOptionLabel.recommendedWord as NSString).size(withAttributes: [.font: small]).width) + Theme.Space.sm * 2 : 0
            func tall(_ words: String, _ font: UIFont) -> CGFloat {
                // Cut at two lines, as the row is drawn.
                ceil(TimelineMetrics.hostedTextHeight(lines: min(2, max(1, wrappedLineCount(words, font: font, width: max(40, room - mark)))), font: font)) + 1
            }
            let detail = o.detail.map { $0.isEmpty ? 0 : Theme.Space.xxs + tall($0, small) } ?? 0
            return max(Theme.Control.height, tall(shown.label, label) + detail + Theme.Space.s * 2)
        }
        let row = TimelineCardOptions(threadId: fact.threadId, foldKey: foldKey, cardKey: (cards ?? TimelineCards()).draftKey(fact.threadId, nil),
                                      rowAt: ChatCardPieces.isSaved(message) ? message.createdAt : nil, choice: choice)
        return TimelineRow(id: "\(place.id)options", revision: 0,
                           content: .threadCard(TimelineCardRow(part: .options(row), threadId: fact.threadId, title: fact.title, word: "")),
                           height: heights.reduce(0, +) + OrgOptionButtons.gap * CGFloat(max(0, heights.count - 1)) + 2,
                           // Greyed one by one, but for the one he took.
                           card: TimelineCardPlace(id: place.id, greyed: false))
    }

    /// When a card's words were written: the time today, with its day before.
    static func clock(_ at: String) -> String {
        guard let date = WalnutTask.parseISO(at) else { return "" }
        let time = date.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDateInToday(date) ? time : "\(date.formatted(.dateTime.month(.abbreviated).day())), \(time)"
    }

    /// The SwiftUI name of a text size, for the one rule that says when a card's keys stack.
    private static func typeSize(_ category: UIContentSizeCategory) -> DynamicTypeSize { DynamicTypeSize(category) ?? .large }
}
