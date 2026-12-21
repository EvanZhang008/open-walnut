import Foundation
import NaturalLanguage

/// What voice mode reads aloud from a reply, and in which language.
///
/// A session's reply is written to be READ: markdown, code, tables, file paths,
/// sometimes raw HTML. Read aloud as-is, that is a minute of "asterisk asterisk"
/// and "slash Users slash". The server asks a voice send for a short spoken answer
/// first, with any detail below a line holding only `---` (voice-reply.ts on the
/// server), so the first rule here is to read only what comes before that line.
/// Everything after it stays on screen.
///
/// A reply that ignores the shape still has to sound right: a turn the session
/// started on its own (a worker reporting back) never carried the voice line. So
/// the rest of this file turns any reply into plain sentences and stops at about
/// `budgetSeconds` of speech, saying the rest is on screen.
///
/// Pure and synchronous: the speaker and the tests share it.
enum SpokenText {
    struct Prepared: Equatable {
        /// The sentences to speak.
        let text: String
        /// BCP-47 tag for the voice ("zh-CN", "en-US", ...).
        let language: String
        /// Something was left out (the part after `---`, or the budget ran out).
        let truncated: Bool
        /// The line Walnut added at the end to say the rest is on screen, when it added one:
        /// what the person heard of the answer never counts it.
        var rest: String? = nil
    }

    /// About how long one answer may take to say. Long enough for the two to four
    /// sentences the server asks for; a full report is for the screen.
    static let budgetSeconds: Double = 40

    /// nil when nothing speakable is left (a reply that was only code or a table). The same
    /// words as the server's `prepareSpokenText` (src/core/tts/spoken-text.ts): both run
    /// `tests/fixtures/spoken-text/cases.json`.
    static func prepare(_ raw: String) -> Prepared? {
        let (head, cutAtRule) = spokenPart(raw)
        let plainText = plain(head)
        guard !plainText.isEmpty else { return onScreenOnly(head) }
        let language = language(of: plainText)
        let (capped, cutByBudget) = cap(plainText, budget: budgetSeconds)
        let truncated = cutAtRule || cutByBudget
        guard truncated else { return Prepared(text: capped, language: language, truncated: false) }
        let rest = restLine(for: language)
        return Prepared(text: capped + (isChinese(language) ? "" : " ") + rest, language: language, truncated: true, rest: rest)
    }

    /// A reply with nothing to say but a widget or a page that holds words: those are on
    /// screen, and saying so beats silence. nil when it holds none (only a style block).
    static func onScreenOnly(_ head: String) -> Prepared? {
        let inside = plain(head, widgets: false)
        guard !inside.isEmpty else { return nil }
        let language = language(of: inside)
        let rest = restLine(for: language)
        return Prepared(text: rest, language: language, truncated: true, rest: rest)
    }

    // MARK: - The spoken part

    /// The text before the first line that holds only `---`, when there is any.
    static func spokenPart(_ raw: String) -> (String, Bool) {
        let split = splitAtRule(raw)
        return (split.head, split.rule && split.rest)
    }

    /// `raw` up to its first `---` line outside fenced code (`isRule`) with something to say
    /// above it: the head, whether a rule ended it, and whether anything follows the rule. A
    /// reply that OPENS with a rule (a divider), or whose part above one holds nothing that can
    /// be said (only a table, a picture, a page, a card line), has its words below: that rule
    /// is no cut, and the reply is never left silent. Front matter at the very top
    /// (`SpokenMarkup.frontMatterEnd`) is neither words nor the cut: the head starts after it.
    ///
    /// Front matter with nothing that can be said below it (an answer written as `key: value`
    /// between two dividers, or a table under a title) is all there is to say: the reply is read
    /// as if it opened with a divider. That is told only of a `final` reply; one still being
    /// written leaves its front matter out, as the server's stream reader does until it ends.
    static func splitAtRule(_ raw: String, final: Bool = true) -> (head: String, rule: Bool, rest: Bool) {
        guard raw.contains("---") else { return (raw, false, false) }
        let top = SpokenMarkup.frontMatterEnd(raw, whole: true)
        let below = top > 0 ? String(raw[raw.utf8.index(raw.startIndex, offsetBy: top)...]) : raw
        let text = top > 0 && final && plain(below).isEmpty ? raw : below
        let lines = Self.lines(of: text)
        // A `---` inside fenced code is code (a YAML document), not the rule: the rule is looked
        // for with the code blanked, line for line.
        let shown = Self.lines(of: blankingFences(text))
        for i in lines.indices where isRule(shown[i]) {
            let head = lines[..<i].joined(separator: "\n")
            guard !plain(head).isEmpty else { continue }
            let tail = lines[(i + 1)...].joined(separator: "\n")
            return (head, true, !tail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        return (text, false, false)
    }

    /// `text` cut at each line feed, a carriage return before one kept with its line (a Swift
    /// character holds both, so a split by characters would not cut there).
    static func lines(of text: String) -> [String] {
        text.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false).map { String(String.UnicodeScalarView($0)) }
    }

    /// Fenced code, closed or running to the end, found left to right (backticks or tildes,
    /// whichever comes first): what `plain` leaves out.
    static let fenced = try! NSRegularExpression(pattern: #"```[\s\S]*?(```|\z)|~~~[\s\S]*?(~~~|\z)"#)

    /// `text` with every character of its fenced code but line breaks made a backtick.
    private static func blankingFences(_ text: String) -> String {
        let ns = text as NSString
        let out = NSMutableString(string: text)
        for match in fenced.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            for k in match.range.location..<NSMaxRange(match.range) where ns.character(at: k) != 10 {
                out.replaceCharacters(in: NSRange(location: k, length: 1), with: "`")
            }
        }
        return out as String
    }

    // MARK: - Markdown and HTML to sentences

    /// Plain sentences, one per source line, each ending in punctuation so the
    /// voice pauses between list items instead of running them together.
    /// `widgets: false` keeps the words a widget holds (`onScreenOnly`).
    static func plain(_ text: String, widgets: Bool = true) -> String {
        plainLines(text, widgets: widgets).joined(separator: " ")
    }

    /// `plain`, one entry per spoken line (a list read item by item, `VoiceReadQueue`).
    static func plainLines(_ text: String, widgets: Bool = true) -> [String] {
        var s = text
        // Blocks that have no spoken form at all.
        let whole = NSRange(location: 0, length: (s as NSString).length)
        s = fenced.stringByReplacingMatches(in: s, range: whole, withTemplate: "\n")
        // Tags, drawings, styles and widgets: the rule the server and the web read by too.
        s = SpokenMarkup.withoutMarkup(s, widgets: widgets)
        // `&amp;` last, as the server does: "&amp;lt;" is the text "&lt;".
        s = s.replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&amp;", with: "&")
        // A word someone wrote between angle brackets is said as the word: "git push origin
        // <branch>" is heard as "git push origin branch", a tag named in backticks as its name.
        // What is glued to a name before it stays as written (a type: "Option<String>").
        s = placeholders(s)
        // Links keep their words; images and bare URLs go.
        s = replace(s, #"!\[[^\]]*\]\([^)]*\)"#, "")
        s = replace(s, #"\[([^\]]+)\]\([^)]*\)"#, "$1")
        s = replace(s, #"https?://\S+"#, "")
        // Inline code keeps its text; the backticks are not words.
        s = replace(s, #"`([^`\n]+)`"#, "$1")
        s = s.replacingOccurrences(of: "`", with: "")

        var out: [String] = []
        for rawLine in Self.lines(of: s) {
            var line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            // Table rows and their separators have no spoken form.
            if line.hasPrefix("|") { continue }
            if line.range(of: #"^[-=*_\s]{3,}$"#, options: .regularExpression) != nil { continue }
            line = replace(line, #"^#{1,6}\s+"#, "")
            line = replace(line, #"^>\s?"#, "")
            line = replace(line, #"^([-*+]|\d+[.)])\s+"#, "")
            line = replace(line, #"^\[[ xX]\]\s+"#, "")
            line = line.replacingOccurrences(of: "**", with: "")
                .replacingOccurrences(of: "__", with: "")
                .replacingOccurrences(of: "~~", with: "")
            line = replace(line, #"(?<![\w*])\*(\S[^*\n]*?)\*(?![\w*])"#, "$1")
            line = replace(line, #"(?<![\w_])_(\S[^_\n]*?)_(?![\w_])"#, "$1")
            line = shortenPaths(line)
            line = replace(line, #"\s{2,}"#, " ").trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            out.append(endSentence(line))
        }
        return out
    }

    /// A line that holds only `---`: the end of the spoken part (`spokenPart`).
    static func isRule(_ line: String) -> Bool {
        line.trimmingCharacters(in: .whitespacesAndNewlines) == "---"
    }

    /// One name between angle brackets, not glued to a name before it; the group after it is
    /// what stands right after it when that would glue onto the name (the server's `PLACEHOLDER`).
    private static let placeholder = try! NSRegularExpression(pattern: #"(?<![A-Za-z0-9_])<([A-Za-z][A-Za-z0-9_-]*)>(?=([\p{L}\p{N}<])?)"#)

    /// Each placeholder as its name, and a space after it when a letter, a digit or the `<` of
    /// the next one follows ("<Ctrl><C>" is "Ctrl C").
    private static func placeholders(_ s: String) -> String {
        guard s.contains("<") else { return s }
        let ns = s as NSString
        var out = ""
        var at = 0
        for m in placeholder.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: at, length: m.range.location - at))
            out += ns.substring(with: m.range(at: 1))
            if m.range(at: 2).location != NSNotFound { out += " " }
            at = NSMaxRange(m.range)
        }
        return out + ns.substring(from: at)
    }

    /// `/Users/me/repo/src/Foo.swift` and `src/Foo.swift` are read as `Foo.swift`.
    /// Only path-shaped tokens: one that starts at a root (`/`, `~`, `./`) or whose
    /// last part has an extension. "and/or" stays as it is.
    static func shortenPaths(_ line: String) -> String {
        let pattern = #"(?<![\w/])((?:~|\.{1,2})?/?(?:[\w.@+-]+/)+[\w.@+-]+)"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return line }
        let ns = line as NSString
        var result = line
        for match in regex.matches(in: line, range: NSRange(location: 0, length: ns.length)).reversed() {
            let token = ns.substring(with: match.range)
            let rooted = token.hasPrefix("/") || token.hasPrefix("~") || token.hasPrefix("./") || token.hasPrefix("../")
            guard let last = token.split(separator: "/").last.map(String.init) else { continue }
            guard rooted || last.contains(".") else { continue }
            let r = Range(match.range, in: result)!
            result.replaceSubrange(r, with: last)
        }
        return result
    }

    /// Full-width (CJK) punctuation, escaped: the ideographic full stop, then the
    /// full-width exclamation, question, semicolon, colon and comma.
    private static let fullStop = "\u{3002}"
    private static let cjkSentenceEnds: Set<Character> = ["\u{3002}", "\u{FF01}", "\u{FF1F}", "\u{FF1B}"]
    private static let sentenceEnds: Set<Character> = cjkSentenceEnds
        .union([".", "!", "?", ";", "\u{FF1A}", ":", "\u{FF0C}", ","])

    private static func endSentence(_ line: String) -> String {
        guard let last = line.last, !sentenceEnds.contains(last) else { return line }
        return line + (containsCJK(line) ? fullStop : ".")
    }

    // MARK: - Language

    /// The voice's language. Chinese wins whenever the reply is substantially
    /// Chinese, even with English words mixed in (a Chinese voice reads "PR" and
    /// "Swift" fine; an English voice cannot read Chinese at all).
    static func language(of text: String) -> String {
        var cjk = 0, kana = 0, letters = 0
        for scalar in text.unicodeScalars {
            switch scalar.value {
            case 0x3040...0x30FF: kana += 1
            case 0x4E00...0x9FFF, 0x3400...0x4DBF: cjk += 1
            default:
                if CharacterSet.letters.contains(scalar) { letters += 1 }
            }
        }
        if kana > 0, kana * 5 >= cjk { return "ja-JP" }
        let total = cjk + letters
        if cjk >= 2, total > 0, Double(cjk) / Double(total) >= 0.15 { return "zh-CN" }
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        switch recognizer.dominantLanguage {
        case .some(.english), .none: return "en-US"
        case .some(let lang): return lang.rawValue
        }
    }

    /// Said after a cut (at the `---` rule, by the budget, or for a reply that is only a
    /// widget), in the answer's own language, as the server says it.
    static let restOnScreen = "The rest is on screen."
    /// The same in Chinese: "the details are on screen."
    static let restOnScreenChinese = "\u{8BE6}\u{60C5}\u{5728}\u{5C4F}\u{5E55}\u{4E0A}\u{3002}"

    static func restLine(for language: String) -> String {
        isChinese(language) ? restOnScreenChinese : restOnScreen
    }

    static func isChinese(_ language: String) -> Bool { language.lowercased().hasPrefix("zh") }

    // MARK: - Length

    /// Seconds a voice takes, roughly: about 4 Chinese characters or 2.5 English
    /// words a second at the default rate.
    static func estimatedSeconds(_ text: String) -> Double {
        var cjk = 0
        var latinWords = 0
        var inWord = false
        for scalar in text.unicodeScalars {
            if (0x4E00...0x9FFF).contains(scalar.value) || (0x3040...0x30FF).contains(scalar.value) {
                cjk += 1
                inWord = false
            } else if CharacterSet.alphanumerics.contains(scalar) {
                if !inWord { latinWords += 1 }
                inWord = true
            } else {
                inWord = false
            }
        }
        return Double(cjk) * 0.25 + Double(latinWords) * 0.4
    }

    /// Whole sentences while they fit; a first sentence that alone is too long is
    /// cut at a word or character boundary.
    static func cap(_ text: String, budget: Double) -> (String, Bool) {
        guard estimatedSeconds(text) > budget else { return (text, false) }
        var kept = ""
        for sentence in sentences(text) {
            let candidate = kept + sentence
            if estimatedSeconds(candidate) > budget { break }
            kept = candidate
        }
        if kept.trimmingCharacters(in: .whitespaces).isEmpty {
            var cut = ""
            for ch in text {
                if estimatedSeconds(cut + String(ch)) > budget { break }
                cut.append(ch)
            }
            kept = cut
        }
        return (kept.trimmingCharacters(in: .whitespaces), true)
    }

    /// Split after each sentence end, keeping the terminator with its sentence.
    static func sentences(_ text: String) -> [String] {
        var out: [String] = []
        var current = ""
        let ends = cjkSentenceEnds.union([".", "!", "?", ";"])
        for ch in text {
            current.append(ch)
            if ends.contains(ch) {
                out.append(current)
                current = ""
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    // MARK: - Helpers

    private static func containsCJK(_ s: String) -> Bool {
        s.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }
    }

    private static func replace(_ s: String, _ pattern: String, _ template: String) -> String {
        s.replacingOccurrences(of: pattern, with: template, options: .regularExpression)
    }
}
