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
///   - what only looks like a tag takes no words with it (`tagAt`): a `<` in prose, a word
///     between angle brackets (`<branch>`), a type right after a name (`Option<String>`);
///   - front matter at the very top (`frontMatterEnd`) is not the answer.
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

    /// The other elements of HTML (the server's `TEXT_ELEMENTS`). A name that is none of them
    /// (nor a raw or block element, nor one of Walnut's own, `walnut-...`) is a word someone
    /// wrote between angle brackets: `<branch>`, `<your-token>`, `<Enter>`, `<T>`. `object` is
    /// left out: it is written with attributes, which make any name markup, and `Array<object>`
    /// is a type.
    static let textElements: Set<String> = [
        "a", "abbr", "address", "area", "audio", "b", "base", "bdi", "bdo", "big", "blockquote", "body", "br", "button",
        "caption", "center", "cite", "code", "col", "colgroup", "data", "datalist", "dd", "del", "dfn", "dialog", "dl", "dt",
        "em", "embed", "fieldset", "figcaption", "font", "h1", "h2", "h3", "h4", "h5", "h6", "head", "hgroup", "hr", "html",
        "i", "img", "input", "ins", "kbd", "label", "legend", "li", "link", "map", "mark", "math", "menu", "meta", "meter",
        "noscript", "ol", "optgroup", "option", "output", "p", "param", "picture", "progress", "q", "rp", "rt", "ruby", "s",
        "samp", "search", "select", "slot", "small", "source", "span", "strike", "strong", "sub", "summary", "sup", "tbody",
        "td", "template", "textarea", "tfoot", "th", "thead", "time", "title", "tr", "track", "tt", "u", "ul", "var", "video",
        "wbr",
        // The parts of a drawing and of a formula nobody writes as a placeholder; `text`, `path`,
        // `line`, `use` and `ms` are left out because people do ("wait <ms> milliseconds").
        "defs", "g", "tspan",
        "mfrac", "mi", "mn", "mo", "mover", "mroot", "mrow", "msqrt", "msub", "msubsup", "msup", "mtext", "munder",
    ]
    /// Walnut's own elements (`<walnut-card>`, `<walnut-choice>`): markup wherever they stand.
    private static let ownElement = "walnut-"

    /// The tag that starts at `t[i]` (a `<`): no tag for "a < b", "<3", "Option<String>" and a
    /// word between angle brackets (`<branch>`). `lineStart`: only white space stands before it
    /// on its line, as the caller counts lines; nil looks back for white space. `afterTag`: the
    /// character before it is the `>` of a tag the caller took out.
    ///
    /// What only looks like a tag takes no words with it: a `<` in prose never reaches a `>` on
    /// a later line (only a widget's tag that begins its line, or whose next line is an
    /// indented attribute, runs over lines, and none over a blank line); a name that is no
    /// element is markup only when written like markup (an attribute, or closing itself); and
    /// right after a word an element needs a name of two letters or more in one case
    /// ("H<sub>2</sub>O"), any other name a hyphen and an attribute.
    static func tagAt(_ t: Text, _ i: Int, lineStart: Bool? = nil, afterTag: Bool = false) -> Found {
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
        let written = String(String.UnicodeScalarView(t[nameStart..<k]))
        let name = written.lowercased()
        let widget = rawElements.contains(name) || blockElements.contains(name)
        var mustShow = false
        if !closing {
            // Its name may still be growing ("<s" of "<sup>" or of "<string>").
            if k >= n { return .partial }
            let element = widget || textElements.contains(name) || name.hasPrefix(ownElement)
            if i > 0, isASCIIWord(t[i - 1]) {
                // Right after a word a type or a comparison is more likely than markup.
                if element {
                    if name.count < 2 || (written != name && written != written.uppercased()) { return .none }
                } else if !name.contains("-") {
                    return .none
                } else {
                    mustShow = true
                }
            } else {
                mustShow = !element
            }
        }
        var attribute = false
        let atLineStart = lineStart ?? startsLine(t, i)
        var overLines = widget && atLineStart
        var quote: Unicode.Scalar?
        let stop = min(n, i + maxTag)
        var j = k
        while j < stop {
            let ch = t[j]
            defer { j += 1 }
            if ch == "\n" {
                // A line break ends what is no widget's tag, inside a quote too; no tag runs
                // over a blank line.
                guard widget else { return .none }
                if !overLines {
                    switch attributeBelow(t, from: j + 1) {
                    case .some(true): overLines = true
                    case .some(false): return .none
                    case .none: return .partial
                    }
                }
                var m = j + 1
                while m < stop, t[m] == " " || t[m] == "\t" || t[m] == "\r" { m += 1 }
                if m < n, t[m] == "\n" { return .none }
                continue
            }
            if let q = quote {
                if ch == q { quote = nil }
                continue
            }
            if ch == "\"" || ch == "'" {
                quote = ch
            } else if ch == ">" {
                let selfClosing = t[j - 1] == "/"
                if mustShow, !attribute, !selfClosing {
                    // A name and nothing else is a word ("git push origin <branch>"), except where
                    // only markup is written: right after another tag ("<g><text>Label</text></g>"),
                    // or alone on its line ("<thinking>" above the lines it wraps). The end of the
                    // text is no line end: a placeholder that ends a reply is still read.
                    if j != k { return .none }
                    if !afterTag {
                        if !atLineStart { return .none }
                        var m = j + 1
                        while m < n, t[m] == " " || t[m] == "\t" || t[m] == "\r" { m += 1 }
                        if m >= n { return .partial }
                        if t[m] != "\n" { return .none }
                    }
                }
                return .tag(Tag(name: name, closing: closing, selfClosing: selfClosing, end: j + 1))
            } else if ch == "<" {
                return .none
            } else if ch == "=" {
                // An attribute is written `name=value` with no space around the `=`.
                let after = j + 1 < n ? t[j + 1] : " "
                if isASCIIWord(t[j - 1]) || t[j - 1] == "-", after == "\"" || after == "'" || after == "{" || isASCIIWord(after) {
                    attribute = true
                }
            } else if ch == "\u{3002}" || (ch == "." && j + 1 < n && isSpace(t[j + 1])) {
                // A sentence ends before any `>`: "if x <y then stop. Otherwise" is prose.
                return .none
            }
        }
        return stop < i + maxTag ? .partial : .none
    }

    /// Whether the line that starts at `t[from]` is an indented attribute (`  class="a"`): a
    /// line that goes on a widget's tag opened on the line above. nil when the text ends before
    /// that can be told.
    private static func attributeBelow(_ t: Text, from: Int) -> Bool? {
        var eol = from
        while eol < t.count, t[eol] != "\n" { eol += 1 }
        let end = min(eol, from + 200)
        let line = String(String.UnicodeScalarView(t[min(from, end)..<end]))
        if line.range(of: #"^[ \t]+[A-Za-z_:][-A-Za-z0-9_:.]*[ \t]*="#, options: .regularExpression) != nil { return true }
        let open = eol >= t.count && end == t.count
        return open && line.range(of: #"^([ \t]*|[ \t]+[A-Za-z_:][-A-Za-z0-9_:.]*[ \t]*)$"#, options: .regularExpression) != nil ? nil : false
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

    /// Front matter ends within this many characters (UTF-16, as the server counts), or it is
    /// not one (a reply that opens with a divider).
    static let maxFrontMatter = 4000

    /// Front matter at the very top of a reply (a first line `---`, then a line `key: value`
    /// with a lower case key, then only lines YAML is written in, up to the next line `---`):
    /// the UTF-8 offset just after it, or 0 when the reply does not open with one. The first
    /// line of another shape (a sentence) settles that it is none, at once: a reply that opens
    /// with a divider is never held back. With `whole` false the text may still grow: -1 when
    /// that cannot be told yet. The server's `frontMatterEnd`.
    static func frontMatterEnd(_ text: String, whole: Bool) -> Int {
        let undecided = whole ? 0 : -1
        guard let first = text.firstIndex(of: "\n") else {
            return text.range(of: #"^(-{0,2}|---[ \t\r]*)$"#, options: .regularExpression) != nil ? undecided : 0
        }
        guard trimEnd(text[..<first]) == "---" else { return 0 }
        var at = first
        var keyLine = true
        while true {
            let start = text.index(after: at)
            let next = text[start...].firstIndex(of: "\n")
            let end = next ?? text.endIndex
            if text.utf16.distance(from: text.startIndex, to: end) > maxFrontMatter { return 0 }
            let line = text[start..<end]
            // A last line that has not ended closes it only when nothing more is coming.
            if !keyLine, next != nil || whole, line.trimmingCharacters(in: .whitespacesAndNewlines) == "---" {
                return text.utf8.distance(from: text.startIndex, to: next.map { text.index(after: $0) } ?? end)
            }
            guard let next else {
                // A line that has not ended may still become one ("ti" of "title: Plan"), or stop
                // being one ("title:" of "title:x"): only a whole line settles it.
                let mayBe = keyLine
                    ? matches(line, frontKey) || matches(line, #"^([a-z_][a-z0-9_-]*)?$"#)
                    : matches(line, frontLine) || matches(line, #"^(-{1,3}\s*|[a-z_][a-z0-9_-]*)$"#)
                return mayBe ? undecided : 0
            }
            guard matches(line, keyLine ? frontKey : frontLine) else { return 0 }
            at = next
            keyLine = false
        }
    }

    /// A line `key: value` with a lower case key, the way front matter begins.
    private static let frontKey = #"^[a-z_][a-z0-9_-]*:(\s|$)"#
    /// Any line front matter holds: a key line, an indented line, a `- ` list item, or a blank one.
    private static let frontLine = #"^(\s*$|[ \t]|-(\s|$)|[a-z_][a-z0-9_-]*:(\s|$))"#

    private static func matches(_ line: Substring, _ pattern: String) -> Bool {
        line.range(of: pattern, options: .regularExpression) != nil
    }

    private static func trimEnd(_ s: Substring) -> Substring {
        var e = s.endIndex
        while e > s.startIndex, s[s.index(before: e)].isWhitespace { e = s.index(before: e) }
        return s[..<e]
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
        // Just after the last tag that was only taken out.
        var tagEnd = -1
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
                switch tagAt(t, i, lineStart: lineStart, afterTag: i == tagEnd) {
                case .tag(let tag):
                    if scanning { tags.append(i..<tag.end) }
                    let kind = opens(tag, lineStart: lineStart)
                    if kind == nil || (kind == .block && !widgets) {
                        if !scanning { out.append(" ") }
                        i = tag.end
                        tagEnd = tag.end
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

    /// JavaScript's `\w`: an ASCII letter, digit or underscore.
    private static func isASCIIWord(_ c: Unicode.Scalar) -> Bool { isASCIILetter(c) || isASCIIDigit(c) || c == "_" }

    /// JavaScript's `\s`: Unicode white space and the byte order mark.
    static func isSpace(_ c: Unicode.Scalar) -> Bool {
        c.properties.isWhitespace || c.value == 0xFEFF
    }
}
