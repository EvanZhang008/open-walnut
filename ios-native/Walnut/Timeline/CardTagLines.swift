import Foundation

/// A reply's thread card lines, left out of what the screen shows. Port of the server's
/// `src/lib/card-tag.ts` (`stripCardTags`), the half a screen needs; `InternalLines.strip`
/// runs it, so the shared cases (`tests/fixtures/internal-lines/cases.json`) hold it on
/// both sides.
///
/// A session that keeps Threads ends its reply with one line of its own per thread,
/// `<walnut-card thread="th-..." state="answered"/>`, and Walnut writes the thread's card
/// from it. The server's history parse takes the lines off every saved row; a reply still
/// streaming has not been through it, so the timeline drops them itself, and holds back a
/// last line that is so far the start of one, so the tag never flashes up.
///
/// A line is one only as a line of its own outside a code fence; a quote of it in a
/// sentence or a code block stays text. The server reads only the ones among the reply's
/// last lines; the screen leaves every one out.
///
/// A tag may run over several lines (a summary holding a draft, attributes on lines of their
/// own; 2026-12-01: the phone showed such a tag as text while a reply streamed). `spans` is the
/// server's `cardSpans`, the one rule that says which lines a tag holds: from a start line outside
/// a code fence to the first line where its quotes are even and the line ends with ">", within
/// `spanMax` lines. A start that never closes is its start line alone; while a reply streams, one
/// that may still close hides everything from its start line on.
///
/// An opening line written inline (`<walnut-card open="th-..."/>` then words on its line) goes on
/// a line of its own first (`CardOpenInline.alone`), as on the server, so it is hidden too; one
/// still being written after words on the last line shows none of its steps.
enum CardTagLines {
    static let name = "walnut-card"
    private static let head = "<\(name)"
    /// From here on a start is this tag's alone: the other tags' holds take a shorter one.
    private static let ownStart = "<walnut-c"

    // `\z`, not `$`: ICU's `$` also matches before a final line break.
    private static let cardLine = InternalLines.js(#"^ {0,3}<walnut-card(?![A-Za-z0-9_-])[^\n\r]*>\s*\z"#)
    private static let cardStart = InternalLines.js(#"^<walnut-card(?![A-Za-z0-9_-])"#)
    /// How a card line may start: at most three spaces before its first character.
    private static let cardLead = InternalLines.js(#"^ {0,3}\S"#)
    private static let trailingSpace = InternalLines.js(#"\s+\z"#)
    /// A line that starts a tag running over lines: the name, then an attribute's start or nothing
    /// more (a sentence that begins with the name stays text).
    private static let cardOpen = InternalLines.js(#"^ {0,3}<walnut-card(?:\s+[a-z_]+="|\s*\z)"#)
    /// The line that ends a tag, once the quotes so far are even.
    private static let cardClose = InternalLines.js(#">\s*\z"#)
    /// A quoted value, or one still open at the end of the line: a ">" inside it ends no tag.
    private static let quotedValue = InternalLines.js(#""[^"]*(?:"|\z)"#)
    /// The most lines one tag may hold (the server's `CARD_SPAN_MAX`).
    static let spanMax = 60

    /// One card tag in a reply's lines (the server's `CardSpan`): from its start line to its end
    /// line. `closed` false: no end within `spanMax` lines, before another tag starts or a code
    /// fence; then the start line alone is the tag (`end` is `start`). `open`: no end yet, and the
    /// text ended within `spanMax` lines of the start, so more of a reply that streams may close it.
    struct Span: Equatable {
        let start: Int
        let end: Int
        let closed: Bool
        let open: Bool
        /// Where the tag itself starts, for an end line whose own opening stands right above it (`CardPairs.withoutEmptyOpenings`).
        var line: Int? = nil
    }

    /// A line that starts as a card tag (the server's card-tag.ts `startsAsCardLine`): at most three
    /// spaces in, then the tag's name.
    static func startsAsCardLine(_ line: String) -> Bool {
        let l = InternalLines.bare(line)
        return InternalLines.test(cardLead, l) && InternalLines.test(cardStart, InternalLines.trimmedStart(l))
    }

    /// The text as the screen shows it: never a card line. `streaming`: a last line that is
    /// so far the start of one stays out too.
    static func strip(_ text: String, streaming: Bool = false) -> String {
        var text = CardOpenInline.alone(text)
        // A tag that started and may still close as more comes: nothing from its start line on shows yet.
        if streaming, InternalLines.has(text, head) {
            let lines = InternalLines.lines(text)
            if let open = spans(lines).first(where: { $0.open }) {
                text = lines.prefix(open.start).joined(separator: "\n")
            }
        }
        let out = withoutCardLines(text)
        guard streaming else { return out }
        // In UTF-16, as the server cuts: a Swift "\r\n" is one Character.
        let ns = out as NSString
        let cut = ns.range(of: "\n", options: [.literal, .backwards]).location
        let last = cut == NSNotFound ? out : ns.substring(from: cut + 1)
        // An opening still being written after words on its line: the words show, never a step of the tag.
        let mid = CardOpenInline.startsAt(last)
        if mid > 0, lastLineOutsideFence(out) {
            let before = cut == NSNotFound ? "" : ns.substring(to: cut + 1)
            return CardOpenInline.withoutTrailingBlanks(before + (last as NSString).substring(to: mid))
        }
        // A line indented further than a card line may be (four spaces, a tab) is code: it shows as it comes.
        guard InternalLines.test(cardLead, last) else { return out }
        let tail = InternalLines.trimmed(last)
        guard (tail.utf16.count >= ownStart.utf16.count && head.hasPrefix(tail)) || InternalLines.test(cardStart, tail) else { return out }
        // Inside a code block the line is code: it shows as it comes.
        guard lastLineOutsideFence(out) else { return out }
        return cut == NSNotFound ? "" : ns.substring(to: cut)
    }

    /// Whether the text's last line stands outside a code fence.
    private static func lastLineOutsideFence(_ text: String) -> Bool {
        MessageAboutTag.outsideFence(InternalLines.lines(text).map(InternalLines.bare)).last == true
    }

    /// The card tags of these lines, in order (the server's `cardSpans`): a tag starts at a line of
    /// its own outside a code fence and ends at the first line from there on where its quotes are
    /// even and the line ends with ">". Pure.
    static func spans(_ lines: [String]) -> [Span] {
        let outside = MessageAboutTag.outsideFence(lines.map(InternalLines.bare))
        var found: [Span] = []
        var i = 0
        while i < lines.count {
            guard outside[i], startsTag(lines[i]) else { i += 1; continue }
            var quotes = 0
            var end = -1
            var j = i
            while j < lines.count, j < i + spanMax {
                if j > i, !outside[j] || startsTag(lines[j]) { break }
                quotes += quotesIn(lines[j])
                if quotes % 2 == 0, InternalLines.test(cardClose, lines[j]) { end = j; break }
                j += 1
            }
            if end >= 0 {
                found.append(Span(start: i, end: end, closed: true, open: false))
                i = end + 1
            } else {
                found.append(Span(start: i, end: i, closed: false, open: j == lines.count && j < i + spanMax))
                i += 1
            }
        }
        return found
    }

    /// Whether a line may start a card tag: a whole one, or one that opens and does not close on
    /// this line (a ">" outside its values closed it, so words after it make a sentence, which
    /// stays text).
    private static func startsTag(_ line: String) -> Bool {
        if InternalLines.test(cardLine, line) { return true }
        guard InternalLines.test(cardOpen, InternalLines.bare(line)) else { return false }
        let range = NSRange(location: 0, length: (line as NSString).length)
        let unquoted = quotedValue.stringByReplacingMatches(in: line, range: range, withTemplate: "")
        return !InternalLines.has(unquoted, ">")
    }

    /// The double quotes on a line, in UTF-16 units as the server counts them.
    private static func quotesIn(_ line: String) -> Int {
        line.utf16.reduce(0) { $1 == 34 ? $0 + 1 : $0 }
    }

    /// The text without its card tags, every line of each, wherever they stand (one further up
    /// would flash up while the reply streams), or as it is when it holds none. One blank line
    /// stays where a tag left the middle of the text.
    private static func withoutCardLines(_ text: String) -> String {
        // The server's readCardTags moves inline openings first too.
        let src = CardOpenInline.alone(text)
        guard InternalLines.has(src, head) else { return src }
        let lines = InternalLines.lines(src)
        let tags = spans(lines)
        guard !tags.isEmpty else { return src }
        var card = [Bool](repeating: false, count: lines.count)
        for tag in tags {
            for i in tag.start...tag.end { card[i] = true }
        }
        var kept: [String] = []
        var after = false
        for (i, line) in lines.enumerated() {
            if card[i] { after = true; continue }
            if after, InternalLines.trimmed(line).isEmpty, InternalLines.trimmed(kept.last ?? "").isEmpty { continue }
            after = false
            kept.append(line)
        }
        let text = kept.joined(separator: "\n")
        let ns = text as NSString
        guard let m = trailingSpace.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return text }
        return ns.substring(to: m.range.location)
    }
}
