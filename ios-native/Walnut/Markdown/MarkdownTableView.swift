import SwiftUI
import UIKit

/// The table `MarkdownView` draws (letters, thread cards, sheets): the same columns and
/// rules as the chat's (`MarkdownTableLayout`), laid out in ONE pass from the width its
/// parent offers. No state, no geometry callback: its size is a pure function of that
/// width and its cells, so it is right on its first layout and no parent can make it
/// lay itself out again and again.
///
/// 2026-12-16: the table kept its column widths in `@State`, measured them on the main
/// thread in an `onGeometryChange` action, and drew its first pass with every cell on
/// one unwrapped line. Its size changed after it appeared, and on a session page with
/// thread cards (a held, lazily drawn feed) that change set off another layout, which
/// made new table views, which measured again: the main thread was stuck 26 s in table
/// layout and the watchdog killed the app. 2026-11-04 was the same class (a table in a
/// height-measured fold). Guard: tests/ios/markdown-table-one-pass-guard.test.ts.
struct MarkdownTableView: View {
    let header: [AttributedString]
    let rows: [[AttributedString]]
    let omitted: Int

    static let padding: CGFloat = 12
    static let columnSpacing: CGFloat = 16
    static let rowSpacing: CGFloat = 6

    /// The narrowest a wrapping column gets, at the text size this view is drawn at.
    @ScaledMetric(relativeTo: .subheadline) private var minColumnWidth = MarkdownTableLayout.baseMinColumnWidth

    private var columns: Int { max(1, header.count, rows.map(\.count).max() ?? 0) }

    var body: some View {
        // The table as it is while each column can hold its longest word; only a table
        // that cannot scrolls sideways, its edge fading while more is behind it.
        ViewThatFits(in: .horizontal) {
            grid(fits: true).frame(maxWidth: .infinity, alignment: .leading)
            // A scroll offers its content no width, and says its own only once it is placed: the same table, never
            // drawn, takes the height for the width offered here, and the one in the scroll is laid out for that very
            // width (2026-12-28: measured for one width and drawn for another, it left a third of a screen empty).
            grid(fits: false).frame(minWidth: 0, maxWidth: .infinity, alignment: .leading).hidden().overlay {
                GeometryReader { page in
                    ScrollView(.horizontal) {
                        grid(fits: false, page: page.size.width).tableEdgeFades(Color(.secondarySystemBackground))
                    }
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    .modifier(SaysSideways())
                    .scrollIndicatorsFlash(onAppear: true)
                    .clipShape(Theme.Radius.shape(Theme.Radius.sm))
                }
            }
        }
        .background(Color(.secondarySystemBackground).opacity(0.6),
                    in: Theme.Radius.shape(Theme.Radius.sm))
    }

    /// `page`: how wide the page it scrolls in is; nil for one that is offered its width.
    private func grid(fits: Bool, page: CGFloat? = nil) -> some View {
        MarkdownTableGrid(
            columns: columns, columnSpacing: Self.columnSpacing, rowSpacing: Self.rowSpacing,
            minColumnWidth: minColumnWidth, margin: Self.padding, fits: fits,
            page: page.map { max(0, $0 - 2 * Self.padding) }
        ) {
            // Never drawn: what the layout measures each column's longest word with.
            ForEach(Array(MarkdownTableLayout.longestWords(header: header, rows: rows, columns: columns)
                .enumerated()), id: \.offset) { c, words in
                Text(words)
                    .font(.subheadline.weight(.semibold))
                    .hidden()
                    .layoutValue(key: MarkdownTablePart.self, value: .words(column: c))
            }
            cells(header, row: 0, font: .subheadline.weight(.semibold))
            rule
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                if index > 0 { rule }
                cells(row, row: index + 1, font: .subheadline)
            }
            if omitted > 0 {
                rule
                Text("\u{2026} \(omitted) more row\(omitted == 1 ? "" : "s")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .layoutValue(key: MarkdownTablePart.self, value: .caption)
            }
        }
        .padding(Self.padding)
    }

    private var rule: some View {
        Rectangle()
            .fill(Color(.separator))
            .layoutValue(key: MarkdownTablePart.self, value: .rule)
    }

    @ViewBuilder
    private func cells(_ row: [AttributedString], row r: Int, font: Font) -> some View {
        ForEach(0..<columns, id: \.self) { c in
            Text(c < row.count ? row[c] : AttributedString(""))
                .font(font)
                .layoutValue(key: MarkdownTablePart.self, value: .cell(row: r, column: c))
        }
    }
}

/// What one child of `MarkdownTableGrid` is.
enum MarkdownTablePart: LayoutValueKey {
    enum Slot: Equatable {
        case cell(row: Int, column: Int)
        /// The line under the header and between rows: as wide as the table.
        case rule
        /// "… N more rows": as wide as the table.
        case caption
        /// A column's longest words, one a line: measured, never drawn.
        case words(column: Int)
        /// Not one of the table's parts: not drawn.
        case other
    }

    static let defaultValue: Slot = .other
}

/// Rows of cells, with rules and a caption between and under them, in the order given.
/// Column widths come from `MarkdownTableLayout.fitted` for the width proposed. No width
/// proposed: with `fits` (asked for its ideal size) the least the page must have for it,
/// each column at its longest word; without, for the page it scrolls in (`page`).
struct MarkdownTableGrid: Layout {
    let columns: Int
    let columnSpacing: CGFloat
    let rowSpacing: CGFloat
    /// Scaled with the text size, so a new size is a new layout and its cells are measured again.
    let minColumnWidth: CGFloat
    /// The table's own room at each side of it.
    let margin: CGFloat
    /// It is drawn only where it fits: its ideal width says whether it does.
    let fits: Bool
    /// How wide the page it scrolls in is, its margins off; nil where the width is offered.
    let page: CGFloat?

    struct Cache {
        /// Each column's widest single line, measured once per set of cells.
        var natural: [CGFloat]
        /// Each column's longest word.
        var words: [CGFloat]
        /// Each width this table answered, with the frames behind it, so it is placed with
        /// the very frames it was measured with and its cells are not measured again.
        var answered: [Answer] = []
    }

    struct Answer {
        /// The room it was asked for; nil: its ideal.
        let available: CGFloat?
        let width: CGFloat
        let frames: [CGRect]
        let height: CGFloat
    }

    func makeCache(subviews: Subviews) -> Cache {
        measured(subviews)
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) {
        cache = measured(subviews)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let answer = layout(proposal, subviews, cache)
        if !cache.answered.contains(where: { $0.available == answer.available && abs($0.width - answer.width) < 0.5 }) {
            // A few: the widths one layout asks about (its ideal, then the page's).
            cache.answered = Array((cache.answered + [answer]).suffix(4))
        }
        return CGSize(width: answer.width, height: answer.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews,
                       cache: inout Cache) {
        // The frames of the size it answered (the proposal it was measured for, which is
        // the one it is placed with), never widths found again for the bounds: a narrower
        // width could round to other line breaks than the ones measured.
        // Two rooms can give one width with other columns: the room asked for says which.
        let same = cache.answered.filter { abs($0.width - bounds.width) < 0.5 }
        let answer = same.first { $0.available == room(proposal) } ?? (page == nil ? same.first : nil)
            ?? layout(proposal, subviews, cache)
        for (index, frame) in answer.frames.enumerated() where index < subviews.count {
            subviews[index].place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: frame.width, height: frame.height))
        }
    }

    /// SwiftUI's own single-line width of every cell (a `<br>` starts a line), so a
    /// column at its natural width never wraps what it was measured for.
    private func measured(_ subviews: Subviews) -> Cache {
        var natural = [CGFloat](repeating: 0, count: columns)
        var words = [CGFloat](repeating: 0, count: columns)
        for subview in subviews {
            switch subview[MarkdownTablePart.self] {
            case .cell(_, let c) where c < columns:
                natural[c] = max(natural[c], ceil(subview.sizeThatFits(.unspecified).width))
            case .words(let c) where c < columns:
                words[c] = ceil(subview.sizeThatFits(.unspecified).width)
            default: break
            }
        }
        return Cache(natural: natural, words: words)
    }

    private func room(_ proposal: ProposedViewSize) -> CGFloat? { page ?? proposal.width }

    private func layout(_ proposal: ProposedViewSize, _ subviews: Subviews, _ cache: Cache) -> Answer {
        let available = room(proposal)
        let (widths, spacing) = available == nil && fits
            ? (zip(cache.natural, cache.words).map { min($0, $1) }, MarkdownTableLayout.tightSpacing)
            : MarkdownTableLayout.fitted(
                natural: cache.natural, words: cache.words, available: available ?? 0, margin: margin,
                spacing: columnSpacing, minColumnWidth: minColumnWidth)
        let width = MarkdownTableLayout.contentWidth(widths, spacing: spacing)
        let laid = frames(widths, width: width, spacing: spacing, subviews)
        return Answer(available: available, width: width, frames: laid.frames, height: laid.height)
    }

    /// Every child's frame, in the order given, and the height of them all.
    private func frames(_ widths: [CGFloat], width: CGFloat, spacing: CGFloat,
                        _ subviews: Subviews) -> (frames: [CGRect], height: CGFloat) {
        var lefts: [CGFloat] = []
        var x: CGFloat = 0
        for w in widths { lefts.append(x); x += w + spacing }
        // A row's height is its tallest cell at its column's width.
        var rowHeight: [Int: CGFloat] = [:]
        for subview in subviews {
            guard case .cell(let r, let c) = subview[MarkdownTablePart.self], c < widths.count else { continue }
            let h = subview.sizeThatFits(ProposedViewSize(width: widths[c], height: nil)).height
            rowHeight[r] = max(rowHeight[r] ?? 0, ceil(h))
        }
        var frames = [CGRect](repeating: .zero, count: subviews.count)
        var y: CGFloat = 0
        var openRow: Int?
        var placed = false
        func next(_ height: CGFloat) -> CGFloat {
            if placed { y += rowSpacing }
            placed = true
            defer { y += height }
            return y
        }
        for (index, subview) in subviews.enumerated() {
            switch subview[MarkdownTablePart.self] {
            case .cell(let r, let c):
                if openRow != r {
                    if let open = openRow { y += rowHeight[open] ?? 0 }
                    if placed { y += rowSpacing }
                    placed = true
                    openRow = r
                }
                guard c < widths.count else { continue }
                frames[index] = CGRect(x: lefts[c], y: y, width: widths[c], height: rowHeight[r] ?? 0)
            case .rule:
                closeRow(&openRow, &y, rowHeight)
                frames[index] = CGRect(x: 0, y: next(MarkdownTableLayout.ruleThickness), width: width,
                                       height: MarkdownTableLayout.ruleThickness)
            case .caption:
                closeRow(&openRow, &y, rowHeight)
                let h = ceil(subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height)
                frames[index] = CGRect(x: 0, y: next(h), width: width, height: h)
            case .words, .other:
                continue
            }
        }
        closeRow(&openRow, &y, rowHeight)
        return (frames, y)
    }

    private func closeRow(_ openRow: inout Int?, _ y: inout CGFloat, _ rowHeight: [Int: CGFloat]) {
        if let open = openRow { y += rowHeight[open] ?? 0 }
        openRow = nil
    }
}
