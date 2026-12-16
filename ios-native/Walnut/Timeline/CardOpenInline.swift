import Foundation

/// An opening line written inline (experiment threads_card_stream). Port of the server's
/// `src/lib/card-open-inline.ts`, the half the phone needs (`openingsIn`, `openingsAlone`,
/// `openingStartsAt`); the shared cases (`tests/fixtures/card-stream/cases.json`,
/// `tests/fixtures/internal-lines/inline-opening-cases.json`) hold it on both sides.
///
/// Outside a code fence and inline code, an opening tag written on one line
/// (`<walnut-card open="th-..."/>`, no `thread`) with anything else on its line goes on a line of
/// its own first: the words after it start the next line, the words before it stay on theirs (a
/// list or quote mark alone before it goes with the words after it). A line indented as code
/// keeps its tag. Text is read as the server's JavaScript does: UTF-16 indexes, JS whitespace.
enum CardOpenInline {
    /// A card tag on one line, self-closing, its values quoted.
    private static let oneLineTag = InternalLines.js(#"<walnut-card(?:\s+[a-z_]+="[^"\n]*")+\s*/>"#)
    private static let openAttr = InternalLines.js(#"\sopen="([^"]*)""#)
    private static let hasThread = InternalLines.js(#"\sthread=""#)
    /// What may stand before a card tag that has its line alone: at most three spaces.
    private static let lead = InternalLines.js(#"^ {0,3}\z"#)
    /// A list item's or a quote's mark, alone before the tag: it marks the words after it.
    private static let mark = InternalLines.js(#"^ {0,3}(?:[-*+]|[0-9]{1,9}[.)]|>)\s*\z"#)
    private static let leadingBlanks = InternalLines.js(#"^[ \t]+"#)
    private static let trailingBlanks = InternalLines.js(#"[ \t]+\z"#)
    private static let trailingSpace = InternalLines.js(#"\s+\z"#)
    private static let leadingSpace = InternalLines.js(#"^\s+"#)
    /// The start of an opening tag still being written at the end of a line, mid-line.
    private static let openingSoFar = InternalLines.js(#"^<walnut-card\s+open="[^"\n]*(?:"\s*/?)?\z"#)
    private static let openNameSoFar = InternalLines.js(#"^<walnut-card\s+(?:o(?:p(?:e(?:n=?)?)?)?)?\z"#)
    private static let openHead = #"<walnut-card open=""#

    /// An opening tag's place in one line, in UTF-16 units: from its `<` to past its `>`.
    struct Opening: Equatable {
        let start: Int
        let end: Int
    }

    /// The opening tags of one line outside inline code, in order (the server's `openingsIn`). Pure.
    static func openingsIn(_ line: String) -> [Opening] {
        guard InternalLines.has(line, #"open=""#) else { return [] }
        let ns = line as NSString
        return oneLineTag.matches(in: line, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            let tag = ns.substring(with: m.range)
            guard InternalLines.test(openAttr, tag), !InternalLines.test(hasThread, tag) else { return nil }
            // Inside inline code it is an example of the tag, shown as written.
            if backticks(ns.substring(to: m.range.location)) % 2 == 1 { return nil }
            return Opening(start: m.range.location, end: NSMaxRange(m.range))
        }
    }

    /// The text with every opening tag on a line of its own (the server's `openingsAlone`, its
    /// `text`); the text itself when none moved. Pure.
    static func alone(_ text: String) -> String {
        guard InternalLines.has(text, #"open=""#), InternalLines.has(text, "<walnut-card") else { return text }
        let lines = InternalLines.lines(text)
        let outside = MessageAboutTag.outsideFence(lines.map(InternalLines.bare))
        var moved = false
        var out: [String] = []
        for (i, line) in lines.enumerated() {
            let found = outside[i] ? openingsIn(line) : []
            if !found.isEmpty, let pieces = pieces(line, found) {
                moved = true
                out += pieces
            } else {
                out.append(line)
            }
        }
        return moved ? out.joined(separator: "\n") : text
    }

    /// Whether `alone` moves an opening of this one line (the server's `openingsAlone(line).inline` not empty).
    static func movesOpening(_ line: String) -> Bool {
        let found = openingsIn(line)
        return !found.isEmpty && pieces(line, found) != nil
    }

    /// One line cut around its opening tags, or nil when it stays as it is (a tag alone, or code).
    private static func pieces(_ line: String, _ found: [Opening]) -> [String]? {
        let ns = line as NSString
        var pieces: [String] = []
        var at = 0
        var carried = ""
        for o in found {
            let before = ns.substring(with: NSRange(location: at, length: o.start - at))
            let tag = ns.substring(with: NSRange(location: o.start, length: o.end - o.start))
            // A tag at the start of a line indented as code stays code.
            if at == 0, InternalLines.trimmed(before).isEmpty, !InternalLines.test(lead, before) { return nil }
            // Between two tags, the words start the line: no space carried in from the tag before.
            let words = replaced(trailingSpace, in: carried + (at > 0 ? replaced(leadingSpace, in: before) : before))
            let after = InternalLines.trimmed(InternalLines.bare(ns.substring(from: o.end)))
            guard at > 0 || !InternalLines.test(lead, before) || !after.isEmpty else { return nil }
            carried = ""
            if at == 0, InternalLines.test(mark, before) {
                carried = InternalLines.trimmed(before) + " "
            } else if !InternalLines.trimmed(words).isEmpty {
                pieces.append(words)
            }
            pieces.append(tag)
            at = o.end
        }
        let rest = replaced(leadingBlanks, in: ns.substring(from: at))
        if !InternalLines.trimmed(InternalLines.bare(rest)).isEmpty { pieces.append(carried + rest) }
        return pieces
    }

    /// While a reply streams in: where the last line's opening tag, still being written after other
    /// words on it, starts (its `<`, UTF-16), or -1 (the server's `openingStartsAt`). Pure.
    static func startsAt(_ line: String) -> Int {
        let ns = line as NSString
        let at = ns.range(of: "<", options: [.literal, .backwards]).location
        guard at != NSNotFound, at > 0, !InternalLines.trimmed(ns.substring(to: at)).isEmpty else { return -1 }
        let tail = InternalLines.bare(ns.substring(from: at))
        guard startsWith(openHead, tail) || InternalLines.test(openingSoFar, tail) || InternalLines.test(openNameSoFar, tail) else { return -1 }
        return backticks(ns.substring(to: at)) % 2 == 1 ? -1 : at
    }

    /// The text without its trailing spaces and tabs (`replace(/[ \t]+$/u, '')`).
    static func withoutTrailingBlanks(_ s: String) -> String { replaced(trailingBlanks, in: s) }

    /// JS `startsWith`: `s` begins with `prefix`, compared in UTF-16 units.
    static func startsWith(_ s: String, _ prefix: String) -> Bool { s.utf16.starts(with: prefix.utf16) }

    private static func backticks(_ s: String) -> Int { s.utf16.reduce(0) { $1 == 96 ? $0 + 1 : $0 } }

    /// The text with the first match taken out.
    private static func replaced(_ re: NSRegularExpression, in s: String) -> String {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return s }
        return ns.replacingCharacters(in: m.range, with: "")
    }
}
