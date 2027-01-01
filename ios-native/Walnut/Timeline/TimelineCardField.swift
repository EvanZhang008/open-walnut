import SwiftUI
import UIKit

/// The input box he types in on a thread's card in the chat ("On, as cards"). One at a time, and never in a
/// cell: a reply that streams in reloads the list, and a cell it takes away would take the keyboard with it.
/// It stands in the list over its card's foot, scrolls with it, and gives that row its height, so only what is
/// below the box moves as it grows. What it sends, and where, is its `target`'s for as long as it is open
/// (`TimelineCardAim`).
@MainActor
final class TimelineCardField {
    /// What the page's box tells the timeline.
    struct Hooks {
        /// Its height, whenever it changes.
        let height: (CGFloat) -> Void
        /// He left it with nothing in it.
        let empty: () -> Void
        /// A send from it is over, taken or not.
        let sent: () -> Void
        /// Its mic opened it: it records at once, and the keyboard comes with the words.
        var speaks = false
    }
    /// The page's box: what it was opened on, and that card's foot as it is drawn now.
    typealias Make = (_ target: TimelineCardFoot, _ drawn: TimelineCardFoot, Hooks) -> AnyView

    let id: UUID
    /// The foot he touched.
    let target: TimelineCardFoot
    /// The one it stands over now.
    private(set) var drawn: TimelineCardFoot
    private(set) var rowID: String
    var height: CGFloat
    let host: UIHostingController<AnyView>
    /// It has the keyboard.
    private(set) var typing = false
    private var watches: [NSObjectProtocol] = []

    init(id: UUID = UUID(), target: TimelineCardFoot, rowID: String, height: CGFloat, view: AnyView, typed: @escaping () -> Void) {
        self.id = id
        self.target = target
        drawn = target
        self.rowID = rowID
        self.height = height
        host = UIHostingController(rootView: view)
        host.view.backgroundColor = .clear
        // The list makes the room over the keyboard; the box itself never shifts for it.
        host.safeAreaRegions = []
        func on(_ name: Notification.Name, _ typing: Bool) {
            watches.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let field = note.object as? UIView
                MainActor.assumeIsolated {
                    guard let self, let field, field.isDescendant(of: self.host.view) else { return }
                    self.typing = typing
                    if typing { typed() }
                }
            })
        }
        on(UITextView.textDidBeginEditingNotification, true)
        on(UITextView.textDidEndEditingNotification, false)
    }

    /// Its card is drawn anew: the box stands there, for the same as before.
    func stands(over drawn: TimelineCardFoot, rowID: String, view: () -> AnyView) {
        self.rowID = rowID
        host.view.backgroundColor = .clear
        guard drawn != self.drawn else { return }
        self.drawn = drawn
        host.rootView = view()
    }

    func leaves() {
        watches.forEach(NotificationCenter.default.removeObserver)
        watches = []
        host.willMove(toParent: nil)
        host.view.removeFromSuperview()
        host.removeFromParent()
    }
}

extension TimelineCollectionController: UIGestureRecognizerDelegate {
    /// A tap in the box he types in puts no keyboard away.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let field = openField?.host.view, let view = touch.view else { return true }
        return !view.isDescendant(of: field)
    }

    /// He types on a card: the list stays there, whatever comes at its end.
    var typesOnCard: Bool { openField?.typing == true }

    /// What the layout reads off the rows: an open box says how tall its own row is.
    func layOutRows() {
        layout.rowHeights = rows.map(\.height)
        layout.rowIsStep = rows.map(\.content.isStepRow)
        layout.rowCards = rows.contains { $0.card != nil } ? rows.map(\.card) : []
        layout.dots = Set(dotRows)
        if let field = openField, let i = rows.firstIndex(where: { $0.id == field.rowID }) {
            layout.rowHeights[i] = max(rows[i].height, field.height)
        }
    }

    /// Only the box `id` closes by them: one he left a moment ago may say so after another opened.
    private func hooks(_ id: UUID, speaks: Bool) -> TimelineCardField.Hooks {
        .init(height: { [weak self] in if self?.openField?.id == id { self?.cardFieldGrew($0) } },
              empty: { [weak self] in if self?.openField?.id == id { self?.closeCardField() } },
              sent: { [weak self] in self?.carryLeftWords() }, speaks: speaks)
    }

    /// Words of a card that ask him to read or decide are watched till he has had them; its head and its keys are no words of it.
    func watchCard(_ cell: UICollectionViewCell, at path: IndexPath) {
        guard rows.indices.contains(path.item), rows[path.item].card != nil else { return OrgHadOnScreen.shared.leaves(ObjectIdentifier(cell)) }
        // In the new look it is had with its last line (`endsAnswer`); before, with any line of it.
        let light = rows[path.item].card?.light != nil
        if light ? !endsAnswer(path.item) : rows[path.item].isCardPart { return OrgHadOnScreen.shared.leaves(ObjectIdentifier(cell)) }
        OrgHadOnScreen.shared.watch(cell, sees: { [weak self, weak cell] in
            guard let cell else { return false }
            return light ? self?.seesEnd(cell) == true : OrgHadOnScreen.sees(cell)
        }) { [weak self, weak cell] in
            guard let self, let cell, let at = collectionView.indexPath(for: cell), rows.indices.contains(at.item), let card = rows[at.item].card else { return true }
            guard let foot = rows.lazy.compactMap(\.cardEnd).first(where: { $0.card == card.id }) else { return false }
            onAction(.card(.saw(foot)))
            return true
        }
    }

    private var feet: [(id: String, foot: TimelineCardFoot)] { rows.compactMap { row in row.cardFoot.map { (row.id, $0) } } }

    /// He touched a card's box: the real field takes its place, at its height, with the keyboard.
    func writeInCard(_ foot: TimelineCardFoot, speaks: Bool) {
        guard let cardField, foot.takesWords, let row = rows.last(where: { $0.cardFoot == foot }) else { return }
        closeCardField()
        let id = UUID()
        let field = TimelineCardField(id: id, target: foot, rowID: row.id, height: row.height, view: cardField(foot, foot, hooks(id, speaks: speaks))) { [weak self] in
            // He is at this card now, no longer at the end: nothing takes the list there.
            guard let self, self.isPinned() else { return }
            self.setPinned(false)
        }
        if isPinned() { setPinned(false) }
        openField = field
        addChild(field.host)
        collectionView.addSubview(field.host.view)
        field.host.didMove(toParent: self)
        placeCardField()
    }

    /// Puts the open box over its card's foot as the rows stand now (`TimelineCardAim.place`). No row is its card any
    /// more: it stays where it is, on a ground of its own, for he may be in the middle of a word.
    func placeCardField() {
        guard let field = openField else { return }
        // Cards are off: his words stay in their draft.
        guard let cardField else { return closeCardField() }
        let feet = self.feet
        guard let i = TimelineCardAim.place(of: field.target, rowID: field.rowID, in: feet),
              let at = rows.firstIndex(where: { $0.id == feet[i].id }) else {
            field.host.view.backgroundColor = .systemBackground
            field.host.view.frame.origin.y = max(0, min(field.host.view.frame.minY, layout.collectionViewContentSize.height - field.height))
            showCells(but: nil)
            return collectionView.bringSubviewToFront(field.host.view)
        }
        let was = field.rowID, foot = feet[i].foot
        field.stands(over: foot, rowID: feet[i].id) { cardField(field.target, foot, hooks(field.id, speaks: false)) }
        if was != field.rowID {
            layOutRows()
            layout.invalidateLayout()
            collectionView.layoutIfNeeded()
        }
        guard let frame = layout.rowFrame(at) else { return }
        if field.host.view.frame != frame { field.host.view.frame = frame }
        collectionView.bringSubviewToFront(field.host.view)
        showCells(but: field.rowID)
    }

    /// The row under the open box waits there unseen; every other one shows.
    private func showCells(but hidden: String?) {
        for path in collectionView.indexPathsForVisibleItems where rows.indices.contains(path.item) {
            collectionView.cellForItem(at: path)?.contentView.isHidden = rows[path.item].id == hidden
        }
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
        field.leaves()
        showCells(but: nil)
        leftFields.removeAll { $0.target.draftKey == field.target.draftKey }
        leftFields.append((field.target, field.rowID))
        carryLeftWords()
        relayAroundField()
        // Back at the end: the next words of the reply are followed again.
        if !isPinned(), distanceFromBottom() < Self.repinThreshold { setPinned(true) }
    }

    /// Words left in a box go under the draft its card has now, or its line would not say them: at once, or when the
    /// send that is on its way is over and its rows are here (`TimelineCardAim.card`, `.carries`). Its card gone, they stay
    /// where they are kept, and are there when it comes back.
    func carryLeftWords() {
        guard !leftFields.isEmpty else { return }
        let feet = self.feet, inFlight = OrgThreadFollowUpSends.shared.inFlight
        let writing = openField.map { Set([$0.target.draftKey, $0.drawn.draftKey]) } ?? []
        leftFields.removeAll { target, rowID in
            guard ComposerDrafts.shared.holds(target.draftKey) else {
                guard !inFlight.contains(target.cardKey) else { return false }
                // Nothing is left there, so nothing says any more what words there were begun for.
                if !writing.contains(target.draftKey) { OrgThreadFollowUpDraft.setLock(nil, card: target.draftKey) }
                return true
            }
            guard let i = TimelineCardAim.card(of: target, rowID: rowID, in: feet),
                  TimelineCardAim.carries(from: target, to: feet[i].foot, inFlight: inFlight, writing: writing) else { return false }
            // With what they were begun for, so they answer no question that came since.
            let begun = OrgThreadFollowUpDraft.lock(card: target.draftKey) ?? target.answer ?? "card", into = feet[i].foot.draftKey
            OrgThreadFollowUpDraft.rehome([target.draftKey], into: into)
            OrgThreadFollowUpDraft.setLock(nil, card: target.draftKey)
            if OrgThreadFollowUpDraft.lock(card: into) == nil { OrgThreadFollowUpDraft.setLock(begun, card: into) }
            return true
        }
    }

    /// What the list holds still for is the box itself, whose row can come to begin with the choices of a question, or lose them.
    static let cardBox = "the open box"

    /// The open box while its row is on screen, and its top.
    func cardFieldInSight() -> (id: String, minY: CGFloat)? {
        guard let field = openField, let i = rows.firstIndex(where: { $0.id == field.rowID }), let frame = layout.rowFrame(i),
              frame.intersects(collectionView.bounds), let top = rowTop(Self.cardBox) else { return nil }
        return (Self.cardBox, top)
    }

    /// Where row `id` begins as the rows are laid out now; the open box (`cardBox`), not its row. Nil: it is not there.
    func rowTop(_ id: String) -> CGFloat? {
        guard let at = id == Self.cardBox ? openField?.rowID : id, let i = rows.firstIndex(where: { $0.id == at }), let top = layout.rowMinY(i) else { return nil }
        return id == Self.cardBox ? top + (rows[i].cardFoot?.boxTop ?? 0) : top
    }
}

extension TimelineCardFoot {
    /// How far down its row the box stands: under the choices of the list it ends.
    var boxTop: CGFloat { light.map { $0.own ? $0.heights.reduce(0, +) : 0 } ?? 0 }
}

extension TimelineRow {
    /// A row the card draws itself, none of the reply's words.
    var isCardPart: Bool { if case .threadCard = content { return true } else { return false } }
    /// The foot this row is, when it is one.
    var cardFoot: TimelineCardFoot? {
        guard case .threadCard(let row) = content, case .foot(let foot) = row.part else { return nil }
        return foot
    }
}
