import SwiftUI
import UIKit

/// The input box he types in on a thread's card in the chat ("On, as cards"). One at a time, and never in a
/// cell: a reply that streams in reloads the list, and a cell it takes away would take the keyboard with it.
/// It stands in the list over its card's foot, scrolls with it, and gives that row its height, so only what is
/// below the box moves as it grows.
@MainActor
final class TimelineCardField {
    /// What the page's box tells the timeline.
    struct Hooks {
        /// Its height, whenever it changes.
        let height: (CGFloat) -> Void
        /// He left it with nothing in it.
        let empty: () -> Void
    }

    private(set) var foot: TimelineCardFoot
    private(set) var rowID: String
    var height: CGFloat
    let host: UIHostingController<AnyView>

    init(foot: TimelineCardFoot, rowID: String, height: CGFloat, view: AnyView) {
        self.foot = foot
        self.rowID = rowID
        self.height = height
        host = UIHostingController(rootView: view)
        host.view.backgroundColor = .clear
        // The list makes the room over the keyboard; the box itself never shifts for it.
        host.safeAreaRegions = []
    }

    /// Its card is drawn anew (a reply that was saved has rows of its own): the box goes on there with his words.
    func moves(to foot: TimelineCardFoot, rowID: String, view: () -> AnyView) {
        self.rowID = rowID
        guard foot != self.foot else { return }
        if foot.draftKey != self.foot.draftKey { OrgThreadFollowUpDraft.carry(card: self.foot.draftKey, into: foot.draftKey) }
        self.foot = foot
        host.rootView = view()
    }
}

extension TimelineCollectionController: UIGestureRecognizerDelegate {
    /// A tap in the box he types in puts no keyboard away.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let field = openField?.host.view, let view = touch.view else { return true }
        return !view.isDescendant(of: field)
    }

    /// What the layout reads off the rows: an open box says how tall its own row is.
    func layOutRows() {
        layout.rowHeights = rows.map(\.height)
        layout.rowIsStep = rows.map(\.content.isStepRow)
        layout.rowCards = rows.contains { $0.card != nil } ? rows.map(\.card) : []
        if let field = openField, let i = rows.firstIndex(where: { $0.id == field.rowID }) {
            layout.rowHeights[i] = max(rows[i].height, field.height)
        }
    }

    private var hooks: TimelineCardField.Hooks {
        .init(height: { [weak self] in self?.cardFieldGrew($0) }, empty: { [weak self] in self?.closeCardField() })
    }

    /// He touched a card's box: the real field takes its place, at its height, with the keyboard.
    func writeInCard(_ foot: TimelineCardFoot) {
        guard let cardField, foot.takesWords, let row = rows.last(where: { $0.cardFoot == foot }) else { return }
        closeCardField()
        // He is at this card now, no longer at the end: the keyboard must not take the list there.
        if isPinned() { setPinned(false) }
        let field = TimelineCardField(foot: foot, rowID: row.id, height: row.height, view: cardField(foot, hooks))
        openField = field
        addChild(field.host)
        collectionView.addSubview(field.host.view)
        field.host.didMove(toParent: self)
        placeCardField()
    }

    /// Puts the open box over its card's foot as the rows stand now. Its card gone, or asking a decision now: it
    /// closes, and his words stay in their draft.
    func placeCardField() {
        guard let field = openField else { return }
        let at = rows.firstIndex { $0.id == field.rowID }
            ?? rows.lastIndex { $0.cardFoot?.threadId == field.foot.threadId }
        guard let at, let foot = rows[at].cardFoot, foot.takesWords, let cardField else { return closeCardField() }
        let was = field.rowID
        field.moves(to: foot, rowID: rows[at].id) { cardField(foot, hooks) }
        if was != field.rowID {
            layOutRows()
            layout.invalidateLayout()
            collectionView.layoutIfNeeded()
        }
        guard let frame = layout.rowFrame(at) else { return }
        if field.host.view.frame != frame { field.host.view.frame = frame }
        collectionView.bringSubviewToFront(field.host.view)
        collectionView.cellForItem(at: IndexPath(item: at, section: 0))?.contentView.isHidden = true
    }

    private func cardFieldGrew(_ height: CGFloat) {
        guard let field = openField, abs(height - field.height) > 0.5 else { return }
        let grew = height > field.height
        field.height = height
        relayAroundField()
        if grew { keepCardFieldInSight() }
    }

    /// The box grew past what he sees (its `@` list, a picture): the list goes up by that much, never so far that
    /// the box's own top leaves.
    private func keepCardFieldInSight() {
        guard let cv = collectionView, !cv.isTracking, let frame = openField?.host.view.frame else { return }
        let end = cv.bounds.maxY - cv.adjustedContentInset.bottom - TimelineCardLook.pad
        let room = frame.minY - (cv.bounds.minY + cv.adjustedContentInset.top)
        let by = min(frame.maxY - end, room)
        guard by > 0.5, cv.bounds.contains(CGPoint(x: frame.midX, y: frame.minY)) else { return }
        cv.setContentOffset(CGPoint(x: cv.contentOffset.x, y: cv.contentOffset.y + by), animated: false)
    }

    private func relayAroundField() {
        layOutRows()
        layout.invalidateLayout()
        collectionView.layoutIfNeeded()
        placeCardField()
        noteEndGap(distanceFromBottom())
    }

    func closeCardField() {
        guard let field = openField else { return }
        openField = nil
        field.host.willMove(toParent: nil)
        field.host.view.removeFromSuperview()
        field.host.removeFromParent()
        if let i = rows.firstIndex(where: { $0.id == field.rowID }) {
            collectionView.cellForItem(at: IndexPath(item: i, section: 0))?.contentView.isHidden = false
        }
        relayAroundField()
        // Back at the end: the next words of the reply are followed again.
        if !isPinned(), distanceFromBottom() < Self.repinThreshold { setPinned(true) }
    }

    /// The row of the open box while it is on screen, and its top.
    func cardFieldInSight() -> (id: String, minY: CGFloat)? {
        guard let field = openField, let i = rows.firstIndex(where: { $0.id == field.rowID }), let frame = layout.rowFrame(i),
              frame.intersects(collectionView.bounds) else { return nil }
        return (field.rowID, frame.minY)
    }
}

extension TimelineRow {
    /// The foot this row is, when it is one.
    var cardFoot: TimelineCardFoot? {
        guard case .threadCard(let row) = content, case .foot(let foot) = row.part else { return nil }
        return foot
    }
}
