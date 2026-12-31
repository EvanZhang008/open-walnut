import UIKit

/// Vertical stack layout of KNOWN row heights — no self-sizing, ever.
/// Heights come from the actor's pre-measurement, so prepare() is pure
/// prefix-sum arithmetic: O(rows) additions per invalidation (~µs at 400
/// rows), and layoutAttributesForElements is a binary search + slice.
final class TimelineLayout: UICollectionViewLayout {
    /// Row heights, set by the controller before invalidation.
    var rowHeights: [CGFloat] = []
    var rowSpacing: CGFloat = 10
    /// Which rows are steps of a turn (`TimelineRowContent.isStepRow`): two steps in a
    /// row sit `stepSpacing` apart, the web's density (rows about 26pt apart), every
    /// other pair `rowSpacing`. Empty (or shorter than the rows): `rowSpacing` throughout.
    var rowIsStep: [Bool] = []
    var stepSpacing: CGFloat = TimelineMetrics.stepRowGap
    /// The thread card each row stands in ("On, as cards"): its rows are inset and stand on one ground.
    /// Empty when the timeline draws none, and then nothing here differs from before.
    var rowCards: [TimelineCardPlace?] = []
    /// The rows of them with the red dot, in the new look.
    var dots: Set<Int> = []
    var topInset: CGFloat = 12
    var bottomInset: CGFloat = 12

    private var yOffsets: [CGFloat] = []
    private var contentHeight: CGFloat = 0
    private var width: CGFloat = 0
    /// The rows of each card, first to last.
    private var grounds: [(first: Int, last: Int, greyed: Bool)] = []

    override init() {
        super.init()
        register(TimelineCardGround.self, forDecorationViewOfKind: TimelineCardGround.kind)
        register(TimelineCardGround.self, forDecorationViewOfKind: TimelineCardGround.greyedKind)
        register(TimelineCardGround.self, forDecorationViewOfKind: TimelineCardGround.lightKind)
        register(TimelineCardDot.self, forDecorationViewOfKind: TimelineCardDot.kind)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private func card(_ i: Int) -> TimelineCardPlace? { rowCards.indices.contains(i) ? rowCards[i] : nil }

    override func prepare() {
        super.prepare()
        width = collectionView?.bounds.width ?? 0
        yOffsets.removeAll(keepingCapacity: true)
        yOffsets.reserveCapacity(rowHeights.count)
        grounds.removeAll(keepingCapacity: true)
        for i in rowCards.indices {
            guard let card = rowCards[i] else { continue }
            if let at = grounds.last, at.last == i - 1, rowCards[i - 1]?.id == card.id { grounds[grounds.count - 1].last = i } else { grounds.append((i, i, card.greyed)) }
        }
        var y = topInset + pad(0)
        for (i, h) in rowHeights.enumerated() {
            yOffsets.append(y)
            y += h
            if i + 1 < rowHeights.count { y += gap(after: i) }
        }
        contentHeight = y + bottomInset + pad(rowHeights.count - 1)
    }

    /// The room of the card row `i` stands in above its first row and below its last; none for a row in no card.
    private func pad(_ i: Int) -> CGFloat { card(i).map { $0.light == nil ? TimelineCardLook.pad : TimelineCardLook.lightPad } ?? 0 }

    /// The space between row `i` and the next.
    func gap(after i: Int) -> CGFloat {
        let steps = i + 1 < rowIsStep.count && rowIsStep[i] && rowIsStep[i + 1]
        let plain = steps ? stepSpacing : rowSpacing
        guard !rowCards.isEmpty else { return plain }
        let above = card(i), below = card(i + 1)
        if let above, above.id == below?.id { return TimelineCardLook.gap }
        return plain + pad(i) + pad(i + 1)
    }

    /// A row's place across: the page's width, or its card's.
    private func column(_ i: Int) -> (x: CGFloat, width: CGFloat) {
        guard let card = card(i) else { return (0, width) }
        return card.light == nil ? (TimelineCardLook.inset, TimelineCardLook.width(width))
            : (TimelineCardLook.lightInset + TimelineCardLook.lightLead, TimelineCardLook.lightWidth(width))
    }

    /// Where row `i` is drawn (nil out of range), in content coordinates.
    func rowFrame(_ i: Int) -> CGRect? {
        guard i >= 0, i < yOffsets.count, i < rowHeights.count else { return nil }
        let across = column(i)
        return CGRect(x: across.x, y: yOffsets[i], width: across.width, height: rowHeights[i])
    }

    private func groundAttributes(_ g: (first: Int, last: Int, greyed: Bool)) -> UICollectionViewLayoutAttributes? {
        guard g.last < yOffsets.count else { return nil }
        let attrs = UICollectionViewLayoutAttributes(forDecorationViewOfKind: groundKind(g), with: IndexPath(item: g.first, section: 0))
        let top = yOffsets[g.first] - pad(g.first), light = card(g.first)?.light != nil
        attrs.frame = CGRect(x: light ? TimelineCardLook.lightInset : TimelineCardLook.inset, y: top,
                             width: light ? TimelineCardLook.lightWidth(width) + TimelineCardLook.lightLead : TimelineCardLook.width(width),
                             height: yOffsets[g.last] + rowHeights[g.last] + pad(g.last) - top)
        attrs.zIndex = -1
        return attrs
    }

    override func layoutAttributesForDecorationView(ofKind kind: String, at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        if kind == TimelineCardDot.kind { return dotAttributes(indexPath.item) }
        return grounds.first { $0.first == indexPath.item && kind == groundKind($0) }.flatMap(groundAttributes)
    }

    private func groundKind(_ g: (first: Int, last: Int, greyed: Bool)) -> String {
        card(g.first)?.light != nil ? TimelineCardGround.lightKind : g.greyed ? TimelineCardGround.greyedKind : TimelineCardGround.kind
    }

    /// Left of the first line of row `i`.
    private func dotAttributes(_ i: Int) -> UICollectionViewLayoutAttributes? {
        guard dots.contains(i), i < yOffsets.count, card(i)?.light != nil else { return nil }
        let attrs = UICollectionViewLayoutAttributes(forDecorationViewOfKind: TimelineCardDot.kind, with: IndexPath(item: i, section: 0))
        let size = TimelineCardLook.dot, line = UIFont.preferredFont(forTextStyle: .body, compatibleWith: collectionView?.traitCollection).lineHeight
        attrs.frame = CGRect(x: column(i).x + TimelineMetrics.hMargin - TimelineCardLook.dotOut,
                             y: yOffsets[i] + TimelineMetrics.textVPad + (line - size) / 2, width: size, height: size)
        return attrs
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: width, height: contentHeight)
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        let i = indexPath.item
        guard i >= 0, i < rowHeights.count else { return nil }
        let attrs = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        let across = column(i)
        attrs.frame = CGRect(x: across.x, y: yOffsets[i], width: across.width, height: rowHeights[i])
        if let card = card(i), card.greyed { attrs.alpha = card.light == nil ? TimelineCardLook.greyedAlpha : TimelineCardLook.lightGreyed }
        return attrs
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        guard !yOffsets.isEmpty else { return nil }
        // Binary search for the first row whose maxY >= rect.minY.
        var lo = 0
        var hi = yOffsets.count - 1
        while lo < hi {
            let mid = (lo + hi) / 2
            if yOffsets[mid] + rowHeights[mid] < rect.minY { lo = mid + 1 } else { hi = mid }
        }
        var out: [UICollectionViewLayoutAttributes] = []
        var i = lo
        while i < yOffsets.count, yOffsets[i] <= rect.maxY {
            if let attrs = layoutAttributesForItem(at: IndexPath(item: i, section: 0)) {
                out.append(attrs)
            }
            if let dot = dotAttributes(i) { out.append(dot) }
            i += 1
        }
        for g in grounds { if let attrs = groundAttributes(g), attrs.frame.intersects(rect) { out.append(attrs) } }
        return out
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        newBounds.width != width
    }

    // MARK: - Anchor queries (viewport restoration for unpinned readers)

    /// Index of the first row whose bottom edge reaches `y` (binary search on
    /// the prefix sums). nil when the layout is empty.
    func rowIndex(at y: CGFloat) -> Int? {
        guard !yOffsets.isEmpty else { return nil }
        var lo = 0
        var hi = yOffsets.count - 1
        while lo < hi {
            let mid = (lo + hi) / 2
            if yOffsets[mid] + rowHeights[mid] < y { lo = mid + 1 } else { hi = mid }
        }
        return lo
    }

    /// Top y of row `i` in content coordinates (nil out of range). Reads the
    /// CURRENT prepared offsets — call after invalidate+layout.
    func rowMinY(_ i: Int) -> CGFloat? {
        guard i >= 0, i < yOffsets.count else { return nil }
        return yOffsets[i]
    }
}
