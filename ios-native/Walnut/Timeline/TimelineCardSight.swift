import SwiftUI
import UIKit

/// The answer whose three dots show, by its card: the one tapped last. No row is laid out for it.
@Observable
@MainActor
final class TimelineCardTap {
    static let shared = TimelineCardTap()
    private(set) var card: String?
    func tap(_ card: String) { self.card = self.card == card ? nil : card }
}

/// What the list does with the cards of the new look (`TimelineCards.light`) that hangs on what is on screen: which answer he has
/// had, which of those he is through with may go into their one line, and which answer he tapped.
extension TimelineCollectionController {
    private var lights: Bool { rows.contains { $0.card?.light != nil } }

    /// The row `i` ends an answer: its last words, or the list of what it asks.
    func endsAnswer(_ i: Int) -> Bool {
        guard rows.indices.contains(i), let card = rows[i].card else { return false }
        func lists(_ n: Int) -> Bool { rows.indices.contains(n) && rows[n].card?.id == card.id && rows[n].cardEnd?.light?.list != nil }
        if case .threadCard = rows[i].content { return lists(i) }
        guard rows.indices.contains(i + 1), rows[i + 1].card?.id == card.id, rows[i + 1].cardEnd != nil else { return false }
        return !lists(i + 1)
    }

    /// The last line in `cell` stands in what he sees.
    func seesEnd(_ cell: UICollectionViewCell) -> Bool {
        guard OrgHadOnScreen.sees(cell), let cv = collectionView else { return false }
        let line = min(OrgHadOnScreen.line, cell.frame.height), free = cv.bounds.inset(by: cv.adjustedContentInset)
        return cell.frame.maxY - line >= free.minY - 0.5 && cell.frame.maxY <= free.maxY + 0.5
    }

    /// Those whose minute is over go into their one line, once nothing in sight would go with them: asked as rows land, as a scroll
    /// ends, and as the next minute is over, never while it moves. One he writes on stays.
    func foldDue(now: Date = AppClock.now()) {
        foldTimer?.cancel()
        foldTimer = nil
        guard !folds.due.isEmpty else { return }
        if nextFold(now) != nil {
            // After this pass: rows land while the page is drawn. The rows that come of it ask for the next one.
            Task { [weak self] in if let self, let key = nextFold(now) { onAction(.card(.fold([key]))) } }
        }
        guard let next = folds.due.map(\.at).filter({ $0 > now }).min() else { return }
        foldTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0.1, next.timeIntervalSince(now))))
            if !Task.isCancelled { self?.foldDue() }
        }
    }

    private func nextFold(_ now: Date) -> String? {
        guard !userScrollActive, view.window != nil else { return nil }
        let shown = Set(collectionView.indexPathsForVisibleItems.compactMap { rows.indices.contains($0.item) ? rows[$0.item].id : nil })
        return TimelineCardFold.next(folds.due, now: now, shown: shown, writes: writes)
    }

    private func writes(on card: String?) -> Bool {
        guard let card else { return false }
        let foot = rows.last { $0.card?.id == card && $0.cardFoot != nil }?.cardFoot
        return TimelineCardFold.inUse(card, open: openField?.drawn.card, holds: foot.map { ComposerDrafts.shared.holds($0.draftKey) } ?? false)
    }

    /// His press that folds: "Acknowledged" on a card, or the line over some that are shown. Not where he is in one of them.
    func mayFold(_ action: TimelineRowAction) -> Bool {
        switch action {
        case .card(.fold(let keys)): !rows.contains { r in r.card?.light.map { keys.contains($0.key) } == true && writes(on: r.card?.id) }
        case .toggleExpanded(let line): folds.shown[line]?.contains { writes(on: $0) } != true
        default: true
        }
    }

    /// A tap on the words of an answer shows its three dots, and another takes them away.
    func tapAnswer(at point: CGPoint) {
        guard let i = collectionView.indexPathForItem(at: point)?.item, rows.indices.contains(i), let card = rows[i].card, card.light != nil else { return }
        if case .threadCard = rows[i].content { return }
        TimelineCardTap.shared.tap(card.id)
    }

    /// The red dot stands left of the first line of an answer that waits.
    var dotRows: [Int] {
        guard lights else { return [] }
        return rows.indices.filter { i in
            guard let card = rows[i].card, card.light?.waits == true else { return false }
            if case .threadCard = rows[i].content { return false }
            guard i > 0, rows[i - 1].card?.id == card.id else { return true }
            if case .threadCard = rows[i - 1].content { return true }
            return false
        }
    }
}
