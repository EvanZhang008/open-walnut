import SwiftUI
import UIKit

/// How a markdown table fits a phone, shared by the chat timeline (which lays it out
/// ahead of time, off the main thread) and `MarkdownView` (letters, sheets).
///
/// Every column is as wide as its widest line when the whole table fits. When it does
/// not, a column narrower than an even share keeps its own width and the wide ones
/// share what is left in proportion to their content, so their cells WRAP; no column
/// shrinks below its longest word, nor below `minColumnWidth` where there is room for
/// that. Only a table whose words do not fit side by side, its columns drawn closer
/// too, is wider than the screen: that one scrolls sideways, the edge with more behind
/// it fades (`tableEdgeFades`) and shows enough of the next column to be read as one.
///
/// 2026-10-27: every cell was laid out on one unwrapped line, so a two-column table of
/// task lists ran off the right edge with half a word showing, and with no line
/// between rows the reader could not tell which tasks belonged to which row.
enum MarkdownTableLayout {
    /// The narrowest a wrapping column gets at the default text size: about seven
    /// CJK characters or one long English word a line.
    static let baseMinColumnWidth: CGFloat = 96

    /// Room added to every measured width. SwiftUI's `Text` and the measuring
    /// attributed string can differ by a fraction of a point, and a column one point
    /// short of its widest line wraps that line.
    static let slack: CGFloat = 2

    /// Column widths for cells whose single-line widths are `natural`, inside
    /// `available` points with `spacing` between columns. `words` is each column's longest
    /// word: while every column can hold its own, the cells wrap and the table fits. Else
    /// the sum (plus spacing) is over `available`, one column or many, and no word is cut in two.
    static func columnWidths(natural: [CGFloat], words: [CGFloat] = [], available: CGFloat,
                             spacing: CGFloat, minColumnWidth: CGFloat) -> [CGFloat] {
        guard !natural.isEmpty else { return [] }
        let room = max(0, available - spacing * CGFloat(natural.count - 1))
        let readable = natural.map { min($0, minColumnWidth) }
        let whole = zip(natural, words).map { min($0, $1) }
        // Readable columns that also hold their words, then just their words.
        let both = zip(whole, readable).map { max($0, $1) }
        let floors = whole.count < natural.count ? readable
            : both.reduce(0, +) > room && whole.reduce(0, +) <= room ? whole : both
        let widths = shared(natural: natural, floors: floors, room: room)
        let floor = floors.reduce(0, +)
        guard widths.reduce(0, +) > room, floor <= room else { return widths }
        // The columns kept at their own width left the others too little: each at its floor,
        // the rest shared by what each still lacks.
        let lacking = zip(natural, floors).map { $0 - $1 }
        let total = max(1, lacking.reduce(0, +))
        return zip(floors, lacking).map { ($0 + (room - floor) * $1 / total).rounded(.down) }
    }

    /// The least room between columns, where that is what keeps the whole table on the page.
    static let tightSpacing: CGFloat = 8

    /// The columns of a table and the room between them: as `columnWidths` has them where they fit, closer
    /// together where that makes them fit. One that must scroll, its page ending `margin` past `available`, cuts
    /// no column to less than a third, else none (2026-12-26: the column he had asked about showed half a letter).
    static func fitted(natural: [CGFloat], words: [CGFloat] = [], available: CGFloat, margin: CGFloat,
                       spacing: CGFloat, minColumnWidth: CGFloat) -> (widths: [CGFloat], spacing: CGFloat) {
        func at(_ spacing: CGFloat) -> [CGFloat] {
            columnWidths(natural: natural, words: words, available: available, spacing: spacing, minColumnWidth: minColumnWidth)
        }
        let widths = at(spacing)
        if contentWidth(widths, spacing: spacing) <= available + 0.5 { return (widths, spacing) }
        let tight = at(tightSpacing)
        if contentWidth(tight, spacing: tightSpacing) <= available + 0.5 { return (tight, tightSpacing) }
        let floors = words.count == natural.count ? zip(widths, words).map { min($0, $1) } : widths
        let ways = [(widths, spacing), (tight, tightSpacing)].compactMap { widths, spacing in
            showingTheNext(widths, floors: floors, edge: available + margin, spacing: spacing).map { (widths: $0, spacing: spacing, asItWas: $0 == widths) }
        }
        // Closer columns before narrower ones: a narrower cell takes more lines, and the whole table grows.
        if let way = ways.first(where: \.asItWas) ?? ways.first { return (way.widths, way.spacing) }
        return (hidingTheNext(widths, edge: available + margin, spacing: spacing), spacing)
    }

    /// `widths` with the column that `edge` cuts pushed whole past it, the one before it taking that room: the page
    /// ends where a column does, never on a sliver of the next. Pure.
    static func hidingTheNext(_ widths: [CGFloat], edge: CGFloat, spacing: CGFloat) -> [CGFloat] {
        var out = widths, left: CGFloat = 0
        for c in widths.indices {
            if c > 0, left + widths[c] > edge {
                out[c - 1] += max(0, edge - left)
                break
            }
            left += widths[c] + spacing
        }
        return out
    }

    /// `widths` with a third or more of the column that `edge` cuts in sight, the ones before it narrower where
    /// that takes it, none under its `floors`; nil where they have not that much to give. Pure.
    static func showingTheNext(_ widths: [CGFloat], floors: [CGFloat], edge: CGFloat, spacing: CGFloat) -> [CGFloat]? {
        var left: CGFloat = 0
        for c in widths.indices {
            defer { left += widths[c] + spacing }
            guard left + widths[c] > edge else { continue }
            let short = (widths[c] / 3).rounded(.up) - (edge - left)
            guard short > 0 else { return widths }
            let gives = (0..<c).map { widths[$0] - floors[$0] }, all = gives.reduce(0, +)
            guard all >= short else { return nil }
            // Never rounded: a column at its longest word has no point to spare.
            return widths.indices.map { $0 < c ? widths[$0] - gives[$0] * short / all : widths[$0] }
        }
        return widths
    }

    private static func shared(natural: [CGFloat], floors: [CGFloat], room: CGFloat) -> [CGFloat] {
        let count = natural.count
        var left = room
        if natural.reduce(0, +) <= left { return natural }
        var widths = natural
        var flexible = Array(0..<count)
        // Columns no wider than an even share of what is left keep their width.
        while !flexible.isEmpty {
            let share = left / CGFloat(flexible.count)
            let narrow = flexible.filter { natural[$0] <= share }
            if narrow.isEmpty { break }
            for c in narrow { left -= natural[c] }
            flexible.removeAll { narrow.contains($0) }
        }
        // The wide ones share the rest by their content, each at least the floor.
        while !flexible.isEmpty {
            let total = flexible.reduce(CGFloat(0)) { $0 + natural[$1] }
            guard total > 0 else {
                for c in flexible { widths[c] = 0 }
                break
            }
            let rest = max(0, left)
            let floored = flexible.filter { rest * natural[$0] / total < floors[$0] }
            if floored.isEmpty {
                for c in flexible { widths[c] = (rest * natural[c] / total).rounded(.down) }
                break
            }
            for c in floored {
                widths[c] = floors[c]
                left -= widths[c]
            }
            flexible.removeAll { floored.contains($0) }
        }
        return widths
    }

    /// Each column's few longest words, one a line, for the caller to measure at the size it
    /// draws them (semibold, the header's weight, so never too narrow). Scripts that break
    /// anywhere count in pieces of four characters.
    static func longestWords(header: [AttributedString], rows: [[AttributedString]],
                             columns: Int) -> [AttributedString] {
        (0..<columns).map { c in
            var longest: [(weight: Int, cell: AttributedString, range: Range<Int>)] = []
            for row in [header] + rows where c < row.count {
                for (weight, range) in words(String(row[c].characters)) {
                    if longest.count == 3, weight <= longest[2].weight { continue }
                    longest.append((weight, row[c], range))
                    longest.sort { $0.weight > $1.weight }
                    if longest.count > 3 { longest.removeLast() }
                }
            }
            var out = AttributedString("")
            for word in longest {
                let scalars = word.cell.unicodeScalars
                let start = scalars.index(scalars.startIndex, offsetBy: word.range.lowerBound)
                let end = scalars.index(start, offsetBy: word.range.count)
                if !out.characters.isEmpty { out += AttributedString("\n") }
                out += AttributedString(word.cell[start..<end])
            }
            return out
        }
    }

    /// Where a line may break: each word's place, in scalars, and about how wide it is
    /// (a CJK character counts twice).
    static func words(_ text: String) -> [(weight: Int, range: Range<Int>)] {
        var out: [(weight: Int, range: Range<Int>)] = []
        var start = 0, length = 0, wideRun = false
        func close() {
            if length > 0 { out.append((wideRun ? length * 2 : length, start..<(start + length))) }
            length = 0
        }
        for (i, scalar) in text.unicodeScalars.enumerated() {
            if scalar.properties.isWhitespace { close(); continue }
            let wide = breaksAnywhere(scalar)
            if length > 0, wide != wideRun || (wide && length == 4) { close() }
            if length == 0 { start = i; wideRun = wide }
            length += 1
        }
        close()
        return out
    }

    private static func breaksAnywhere(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x2E80...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0xFF00...0xFFEF, 0x20000...0x3FFFF: true
        default: false
        }
    }

    /// Total width of columns `widths` laid out with `spacing` between them.
    static func contentWidth(_ widths: [CGFloat], spacing: CGFloat) -> CGFloat {
        widths.reduce(0, +) + spacing * CGFloat(max(0, widths.count - 1))
    }

    /// A cell as the UIKit string that measures like SwiftUI draws it: `Text` with
    /// the parser's runs (code at the SAME size, unlike the chat text cells' 0.88
    /// code; `**bold**` at `.bold`, which is what SwiftUI draws, not the semibold a
    /// bold trait gives a text-style font), wrapping with the standard strategy.
    /// `weight` is the cell's own: semibold for a header.
    static func measurable(_ cell: AttributedString, font: UIFont,
                           weight: UIFont.Weight = .regular) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakStrategy = .standard
        let out = NSMutableAttributedString()
        for run in cell.runs {
            let intent = run.inlinePresentationIntent ?? []
            let runWeight: UIFont.Weight = intent.contains(.stronglyEmphasized) ? .bold : weight
            var runFont = intent.contains(.code)
                ? UIFont.monospacedSystemFont(ofSize: font.pointSize, weight: runWeight)
                : UIFont.systemFont(ofSize: font.pointSize, weight: runWeight)
            if intent.contains(.emphasized) { runFont = runFont.withTraits(.traitItalic) }
            out.append(NSAttributedString(
                string: String(cell[run.range].characters),
                attributes: [.font: runFont, .paragraphStyle: paragraph]
            ))
        }
        return out
    }

    /// Width of the widest line (a `<br>` starts a new one), plus `slack`.
    /// NSString drawing measurement is safe off the main thread.
    static func naturalWidth(_ text: NSAttributedString) -> CGFloat {
        guard text.length > 0 else { return 0 }
        let rect = text.boundingRect(
            with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin], context: nil
        )
        return ceil(rect.width) + slack
    }

    /// One table measured once: every cell's string and single-line width (header
    /// row first), and each column's natural width.
    struct Measured {
        let strings: [[NSAttributedString]]
        let widths: [[CGFloat]]
        let natural: [CGFloat]
    }

    /// Width of the widest run between spaces or breaks (a path, a URL, a long
    /// word), plus `slack`. Wider than its column, it must break mid-word, and
    /// TextKit and SwiftUI do that differently (measured 2026-10-28: a code path
    /// at an accessibility size took one line more in SwiftUI).
    static func longestWordWidth(_ text: NSAttributedString) -> CGFloat {
        let ns = text.string as NSString
        var widest: CGFloat = 0
        var start = 0
        for i in 0...ns.length {
            let atEnd = i == ns.length
            if atEnd || CharacterSet.whitespacesAndNewlines.contains(UnicodeScalar(ns.character(at: i)) ?? " ") {
                if i > start {
                    widest = max(widest, naturalWidth(text.attributedSubstring(
                        from: NSRange(location: start, length: i - start))))
                }
                start = i + 1
            }
        }
        return widest
    }

    /// Measures a header and body rows of `columns` columns at `font` (the header
    /// at semibold, as the views draw it).
    static func measure(header: [AttributedString], rows: [[AttributedString]],
                        columns: Int, font: UIFont) -> Measured {
        var strings: [[NSAttributedString]] = []
        var widths: [[CGFloat]] = []
        var natural = [CGFloat](repeating: 0, count: columns)
        for (r, row) in ([header] + rows).enumerated() {
            let texts = row.prefix(columns).map {
                measurable($0, font: font, weight: r == 0 ? .semibold : .regular)
            }
            let lineWidths = texts.map(naturalWidth)
            for (c, w) in lineWidths.enumerated() { natural[c] = max(natural[c], w) }
            strings.append(texts)
            widths.append(lineWidths)
        }
        return Measured(strings: strings, widths: widths, natural: natural)
    }

    /// The rule under a header and between rows, in points.
    static let ruleThickness: CGFloat = 1
}

/// The line under a table's header and between its rows. A Grid child that is not a
/// `GridRow` spans every column; it must not size them.
struct MarkdownTableRule: View {
    var body: some View {
        Rectangle()
            .fill(Color(.separator))
            .frame(height: MarkdownTableLayout.ruleThickness)
            .gridCellUnsizedAxes(.horizontal)
    }
}

extension View {
    /// For the CONTENT of a sideways scroll: its edge fades into `ground` while more is
    /// behind it. Drawn from the scroll's own position, so nothing is stored or laid out again.
    @ViewBuilder func tableEdgeFades(_ ground: Color, on: Bool = true) -> some View {
        if on {
            overlay {
                // By the screen's left and right, whichever way the words run: a scroll counts that way too.
                HStack(spacing: 0) {
                    TableEdgeFade(ground: ground, right: false)
                    Spacer(minLength: 0)
                    TableEdgeFade(ground: ground, right: true)
                }
                .environment(\.layoutDirection, .leftToRight)
            }
        } else {
            self
        }
    }
}

struct TableEdgeFade: View {
    let ground: Color
    let right: Bool

    var body: some View {
        LinearGradient(colors: [ground, ground.opacity(0)],
                       startPoint: right ? .trailing : .leading, endPoint: right ? .leading : .trailing)
            .frame(width: 32)
            .visualEffect { [right] content, proxy in
                let at = Self.place(right: right, width: proxy.size.width, seen: proxy.bounds(of: .scrollView(axis: .horizontal)))
                return content.opacity(at.opacity).offset(x: at.x)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    /// Where the fade of `width` at one edge of the content is drawn, for what is `seen` of the content in the
    /// fade's own space: moved to that edge of what he sees, and gone when nothing is hidden there. Pure.
    nonisolated static func place(right: Bool, width: CGFloat, seen: CGRect?) -> (x: CGFloat, opacity: CGFloat) {
        guard let seen else { return (0, 0) }
        let hidden = max(0, right ? width - seen.maxX : seen.minX)
        return (right ? -hidden : hidden, min(1, hidden / 12))
    }
}
