import Foundation

/// What of a reply is markup with no words to say: the phone's copy of the server's
/// `src/core/tts/spoken-markup.ts`, which the server's whole-reply cleaning and the web's
/// stream reader share. `SpokenText` (a whole reply) and `VoiceReadQueue` (a reply as it
/// streams) both read through it, so one reply says the same words on every reader.
///
///   - a tag is taken whole, its quoted attributes included: a full stop or a `>` inside
///     `latest="Fixed. A -> B"` never ends it, so a card line is never read in part;
///   - at the start of a line (the markdown rule for an HTML block), `<style>`, `<script>` and
///     `<svg>` run to their closing tag, and a block element (a widget: `<div>`, `<table>`,
///     `<details>`) runs to its own closing tag, nested ones of the same name counted, or to
///     the next blank line, whichever comes first. The same tag in the middle of a line is
///     only taken out: "use a <pre> block" is a sentence about a tag;
///   - an inline code span is words, never markup: `<div>` in backticks names a tag;
///   - any other tag (`<b>`, `<p>`, a list and its items, a card line) is only taken out:
///     its words stay, since an answer is sometimes written inside one.
///
/// Works on Unicode scalars, as the server works on code units: every rule here is about
/// ASCII marks, so both count the same places. The cases every reader must agree on are
/// `tests/fixtures/spoken-text/cases.json` (`SpokenTextCasesTests`).
enum SpokenMarkup {
    typealias Text = [Unicode.Scalar]

    /// Elements whose content is never words, whatever it holds.
    static let rawElements: Set<String> = ["style", "script", "svg"]
    /// Elements that hold a widget, not a sentence: skipped whole.
    static let blockElements: Set<String> = [
        "div", "table", "section", "article", "aside", "header", "footer", "nav", "main", "details", "figure",
        "form", "iframe", "canvas", "pre",
    ]

    struct Tag: Equatable {
        /// Lower case; `!--` for a comment.
        let name: String
        let closing: Bool
        let selfClosing: Bool
        /// Index just after its `>`.
        let end: Int
    }

    enum Found: Equatable {
        case tag(Tag)
        /// The text ends before the tag does: more may be on its way.
        case partial
        /// No tag ("a < b", "<3").
        case none
    }

    /// A tag longer than this is not one (an unbalanced quote, a stray `<word`).
    static let maxTag = 4000
    /// How far the tag's name is looked for (the server reads its head from 80 characters).
    private static let headWindow = 80

    /// The tag that starts at `t[i]` (a `<`). `lineStart`: only white space (or tags taken
    /// out) stands before it on its line; nil looks back for white space.
    static func tagAt(_ t: Text, _ i: Int, lineStart: Bool? = nil) -> Found {
        let n = t.count
        if starts(t, "<!--", at: i) {
            guard let close = find(t, "-->", from: i + 4) else { return .partial }
            return .tag(Tag(name: "!--", closing: false, selfClosing: true, end: close + 3))
        }
        // "<", "<!" or "<!-" at the very end: not known yet.
        if n - i < 4, "<!--".unicodeScalars.starts(with: t[i...]) { return .partial }
        let limit = min(n, i + headWindow)
        var k = i + 1
        let closing = k < limit && t[k] == "/"
        if closing { k += 1 }
        let noHead: Found = n - i < 2 || (n - i == 2 && t[i + 1] == "/") ? .partial : .none
        guard k < limit, isASCIILetter(t[k]) else { return noHead }
        let nameStart = k
        while k < limit, isASCIILetter(t[k]) || isASCIIDigit(t[k]) || t[k] == "-" { k += 1 }
        if k < limit, !(isSpace(t[k]) || t[k] == "/" || t[k] == ">") { return noHead }
        if !closing, i > 0, isASCIILetter(t[i - 1]) || isASCIIDigit(t[i - 1]), (65...90).contains(t[nameStart].value),
           genericType(t, from: k) {
            return .none
        }
        let name = String(String.UnicodeScalarView(t[nameStart..<k])).lowercased()
        // Only an element written as markup (a widget, a drawing) where its line starts runs
        // over lines, its quotes included, as the server reads it: "if a <b and c" on one line
        // and "d > e" on the next is prose, and so is "wrap it in a <div" above a list. A quote
        // never carries any other tag over a line.
        let overLines = (rawElements.contains(name) || blockElements.contains(name)) && (lineStart ?? startsLine(t, i))
        var quote: Unicode.Scalar?
        let stop = min(n, i + maxTag)
        var j = k
        while j < stop {
            let ch = t[j]
            defer { j += 1 }
            if ch == "\n", !overLines { return .none }
            if let q = quote {
                if ch == q { quote = nil }
                continue
            }
            if ch == "\"" || ch == "'" {
                quote = ch
            } else if ch == ">" {
                return .tag(Tag(name: name, closing: closing, selfClosing: t[j - 1] == "/", end: j + 1))
            } else if ch == "<" {
                return .none
            } else if ch == "\u{3002}" || (ch == "." && j + 1 < n && isSpace(t[j + 1])) {
                // A sentence ends before any `>`: "if x <y then stop. Otherwise" is prose.
                return .none
            }
        }
        return stop < i + maxTag ? .partial : .none
    }

    /// A raw element (`<style>`) whose opening tag ended at `from`: the index just after its
    /// closing tag, any case, or nil when the text does not hold it.
    static func rawEnd(_ t: Text, name: String, from: Int) -> Int? {
        let n = t.count
        var k = max(0, from)
        while k + 1 < n {
            if t[k] == "<", t[k + 1] == "/", named(t, at: k + 2, name) {
                var m = k + 2 + name.unicodeScalars.count
                while m < n, isSpace(t[m]) { m += 1 }
                if m < n, t[m] == ">" { return m + 1 }
            }
            k += 1
        }
        return nil
    }

    /// A block element whose opening tag ended at `from`: the index just after its own closing
    /// tag (nested ones of the same name counted) or the blank line that ends it, whichever
    /// comes first; nil when the text does not hold it.
    static func blockEnd(_ t: Text, name: String, from: Int) -> Int? {
        let n = t.count
        let length = name.unicodeScalars.count
        var depth = 1
        var k = max(0, from)
        while k < n {
            let c = t[k]
            if c == "\n" {
                var m = k + 1
                while m < n, t[m] == " " || t[m] == "\t" { m += 1 }
                if m < n, t[m] == "\n" { return m + 1 }
            } else if c == "<" {
                var m = k + 1
                if m < n, t[m] == "/" { m += 1 }
                if named(t, at: m, name), m + length < n, isSpace(t[m + length]) || t[m + length] == "/" || t[m + length] == ">" {
                    switch tagAt(t, k) {
                    case .partial:
                        return nil
                    case .none:
                        k = m + length
                        continue
                    case .tag(let tag):
                        if tag.closing { depth -= 1 } else if !tag.selfClosing { depth += 1 }
                        if depth <= 0 { return tag.end }
                        k = tag.end
                        continue
                    }
                }
            }
            k += 1
        }
        return nil
    }

    enum Opens { case raw, block }

    /// What `tag` opens: an element skipped whole, or nothing (the tag alone is taken out).
    /// `lineStart`: only white space stands before it on its line.
    static func opens(_ tag: Tag, lineStart: Bool) -> Opens? {
        guard lineStart, !tag.closing, !tag.selfClosing else { return nil }
        if rawElements.contains(tag.name) { return .raw }
        return blockElements.contains(tag.name) ? .block : nil
    }

    /// The index just after the inline code span that opens at `t[i]` (a backtick) and closes
    /// on the same line; nil when it does not.
    static func codeSpanEnd(_ t: Text, _ i: Int) -> Int? {
        var k = i + 1
        while k < t.count {
            if t[k] == "\n" { return nil }
            if t[k] == "`" { return k + 1 }
            k += 1
        }
        return nil
    }

    /// `text` with its markup taken out: each tag a space, each element skipped whole a line
    /// break. An element that never ends runs to the end. `widgets: false` keeps what block
    /// elements hold (their tags still go): what a reply made of nothing but a widget has inside.
    static func withoutMarkup(_ text: String, widgets: Bool = true) -> String {
        String(walk(Array(text.unicodeScalars), widgets: widgets, fences: false).text)
    }

    /// Where, in a text still being written, the first tag begins that the text ends inside
    /// (a widget's opening tag over several lines, a comment): nothing from there can be said
    /// yet, since what it is decides what the words after it are. Code is skipped as the
    /// cleaning skips it (fenced blocks, then inline spans).
    static func openTag(in t: Text) -> Int? {
        scan(t).partial
    }

    /// What a text still being written holds, for a reader that cuts it as it grows:
    ///   - `partial`: `openTag`;
    ///   - `tags`: every tag the cleaning takes out or opens an element with, in order: the
    ///     text is never cut inside one;
    ///   - `stable`: the last line start before which nothing can change whatever is written
    ///     next (no tag, element, fence or code span is open there, and none before it waits
    ///     on what comes): a reader may start there again when the text grows.
    static func scan(_ t: Text) -> (partial: Int?, tags: [Range<Int>], stable: Int) {
        let walked = walk(t, widgets: true, fences: true, scanning: true)
        return (walked.partial, walked.tags, walked.stable)
    }

    private static func walk(_ t: Text, widgets: Bool, fences: Bool, scanning: Bool = false)
        -> (text: String.UnicodeScalarView, partial: Int?, tags: [Range<Int>], stable: Int) {
        var out = String.UnicodeScalarView()
        var partial: Int?
        var tags: [Range<Int>] = []
        var stable = 0
        let n = t.count
        var i = 0
        var lineStart = true
        while i < n {
            let c = t[i]
            if fences, c == "`" || c == "~", let mark = ["```", "~~~"].first(where: { starts(t, $0, at: i) }) {
                i = find(t, mark, from: i + 3).map { $0 + 3 } ?? n
                if !scanning { out.append("\n") }
                lineStart = true
                continue
            }
            if c == "`", let close = codeSpanEnd(t, i) {
                if !scanning { out.append(contentsOf: t[i..<close]) }
                i = close
                lineStart = false
                continue
            }
            if c == "<" {
                switch tagAt(t, i, lineStart: lineStart) {
                case .tag(let tag):
                    if scanning { tags.append(i..<tag.end) }
                    let kind = opens(tag, lineStart: lineStart)
                    if kind == nil || (kind == .block && !widgets) {
                        if !scanning { out.append(" ") }
                        i = tag.end
                        continue
                    }
                    let end = kind == .raw ? rawEnd(t, name: tag.name, from: tag.end) : blockEnd(t, name: tag.name, from: tag.end)
                    if !scanning { out.append("\n") }
                    i = end ?? n
                    lineStart = true
                    continue
                case .partial:
                    if partial == nil { partial = i }
                case .none:
                    break
                }
            }
            if c == "\n" {
                lineStart = true
                if partial == nil { stable = i + 1 }
            } else if c != " ", c != "\t" {
                lineStart = false
            }
            if !scanning { out.append(c) }
            i += 1
        }
        return (out, partial, tags, stable)
    }

    // MARK: - Helpers

    /// After a capitalized name glued to a word ("Option<String", "Map<K"), the rest up to
    /// the closing `>` holds only what a generic type does: names, digits, spaces, commas,
    /// dots, `?`, `[]` and nested `<...>`. Then it is a type, not markup; anything else
    /// (`=`, a quote, a slash) is a tag. Not known yet (the text ends first): a tag.
    private static func genericType(_ t: Text, from k: Int) -> Bool {
        var depth = 1
        var m = k
        let stop = min(t.count, k + maxTag)
        while m < stop {
            let c = t[m]
            if c == ">" {
                depth -= 1
                if depth == 0 { return true }
            } else if c == "<" {
                depth += 1
            } else if !(isASCIILetter(c) || isASCIIDigit(c) || " ,.?[]_".unicodeScalars.contains(c)) {
                return false
            }
            m += 1
        }
        return false
    }

    /// Only spaces and tabs stand before `t[i]` on its line.
    private static func startsLine(_ t: Text, _ i: Int) -> Bool {
        var k = i - 1
        while k >= 0, t[k] == " " || t[k] == "\t" { k -= 1 }
        return k < 0 || t[k] == "\n"
    }

    private static func starts(_ t: Text, _ s: String, at i: Int) -> Bool {
        guard i >= 0 else { return false }
        var k = i
        for ch in s.unicodeScalars {
            guard k < t.count, t[k] == ch else { return false }
            k += 1
        }
        return true
    }

    private static func find(_ t: Text, _ s: String, from: Int) -> Int? {
        var k = max(0, from)
        while k < t.count {
            if starts(t, s, at: k) { return k }
            k += 1
        }
        return nil
    }

    /// `t` at `i` spells the lower case ASCII `name`, in any case.
    private static func named(_ t: Text, at i: Int, _ name: String) -> Bool {
        guard i >= 0 else { return false }
        var k = i
        for ch in name.unicodeScalars {
            guard k < t.count else { return false }
            let v = t[k].value
            if ((65...90).contains(v) ? v + 32 : v) != ch.value { return false }
            k += 1
        }
        return true
    }

    private static func isASCIILetter(_ c: Unicode.Scalar) -> Bool {
        (65...90).contains(c.value) || (97...122).contains(c.value)
    }

    private static func isASCIIDigit(_ c: Unicode.Scalar) -> Bool { (48...57).contains(c.value) }

    /// JavaScript's `\s`: Unicode white space and the byte order mark.
    static func isSpace(_ c: Unicode.Scalar) -> Bool {
        c.properties.isWhitespace || c.value == 0xFEFF
    }
}
