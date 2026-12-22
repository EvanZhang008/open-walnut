import Foundation

/// What a `VoiceReadQueue` keeps between the parts of one reply as it grows, so each part
/// costs about its own length, not the whole reply's (a 20,000-character answer arrives in
/// a thousand parts):
///
///   the reply ──┬── up to `scanned`: nothing there can change (`SpokenMarkup.scan`)
///               │     └─ up to `linesFrom`: its spoken lines, cleaned once (`lines`)
///               └── the rest: scanned and cleaned again at every part
///
/// A new copy of the text that does not start with the same bytes starts over. Pure.
struct VoiceReadProgress: Equatable {
    struct Word: Equatable {
        /// Letters and digits, lower case.
        let word: String
        /// Letters and digits of the spoken lines up to its end.
        let end: Int
    }

    /// Two arrays read as one, the first kept from before: nothing is copied.
    struct Joined<Element>: RandomAccessCollection {
        let kept: [Element]
        let new: [Element]
        var startIndex: Int { 0 }
        var endIndex: Int { kept.count + new.count }
        subscript(i: Int) -> Element { i < kept.count ? kept[i] : new[i - kept.count] }
    }

    struct Spoken {
        /// The spoken lines: `lines.kept` were made before (`cachedLetters` letters and digits).
        let lines: Joined<String>
        let words: Joined<Word>
        let source: String
        /// Where in `source` the text the lines were made from begins (after front matter), and
        /// where it ends (`SpokenText.splitAtRule`).
        let headRange: Range<String.Index>
        let rule: Bool
        let rest: Bool
        var head: String { String(source[headRange]) }
        var cachedLines: Int { lines.kept.count }
        var cachedLetters: Int { words.kept.last?.end ?? 0 }
        /// Letters and digits of `lines.kept` up to the end of each, so a reader finds its
        /// place among them by halves instead of counting every line again.
        let keptLineEnds: [Int]
    }

    /// What reading a reply cost, in UTF-8 bytes looked at, so a test can show each part costs
    /// about its own length whatever the machine (`SpokenTextCasesTests`). Never part of the
    /// state: two progresses that differ only in it are equal.
    struct Work: Equatable {
        var characters = 0
        static func == (_: Work, _: Work) -> Bool { true }
    }
    private(set) var work = Work()

    /// The reply up to the last place before which nothing can change.
    private var scanned = ""
    /// The reply up to where `lines` were made from.
    private var linesFrom = ""
    /// The UTF-8 length of the reply's front matter (`SpokenMarkup.frontMatterEnd`): its lines begin after it.
    private var frontEnd = 0
    private var lines: [String] = []
    private var lineEnds: [Int] = []
    private var words: [Word] = []

    // MARK: - What is final

    /// Every complete line, and the line being written up to its last finished sentence:
    /// never inside a link, emphasis, inline code or tag still open, and nothing of a line
    /// that opens with `<` (a tag of Walnut's own) or `|` (a table row) until it is whole.
    /// A tag the text ends inside ends what is final at its `<`, and so does a tag that
    /// began on an earlier line and runs into the line being written (a widget's opening tag
    /// over several lines): the cut is never inside a tag. Front matter still open holds
    /// everything.
    mutating func ready(_ text: String) -> String {
        if SpokenMarkup.frontMatterEnd(text, whole: false) < 0 { return "" }
        if scanned.isEmpty || !Self.starts(text, with: scanned) { scanned = "" }
        let base = text.utf8.index(text.startIndex, offsetBy: scanned.utf8.count)
        let t = Array(text[base...].unicodeScalars)
        work.characters += text.utf8.distance(from: base, to: text.endIndex)
        let scan = SpokenMarkup.scan(t)
        var end = scan.partial ?? t.count
        var lineStart = Self.lineStart(t, end)
        // Tags never overlap: only the last one that begins before the line can run into it.
        while let tag = Self.lastTag(scan.tags, before: lineStart), tag.upperBound >= lineStart {
            end = tag.lowerBound
            lineStart = Self.lineStart(t, end)
        }
        // The line's characters, and its tags as character offsets in it.
        var line: [Character] = []
        var startOf: [Int: Int] = [:]
        var at = lineStart
        for c in String(String.UnicodeScalarView(t[lineStart..<end])) {
            startOf[at] = line.count
            line.append(c)
            at += c.unicodeScalars.count
        }
        startOf[at] = line.count
        var tags: [Int: Int] = [:]
        var k = Self.firstTag(scan.tags, from: lineStart)
        while k < scan.tags.count, scan.tags[k].lowerBound < end {
            if let from = startOf[scan.tags[k].lowerBound], let to = startOf[scan.tags[k].upperBound] { tags[from] = to }
            k += 1
        }
        let before = String(text[..<base])
        if scan.stable > 0 {
            scanned = before + String(String.UnicodeScalarView(t[..<scan.stable]))
        }
        return before + String(String.UnicodeScalarView(t[..<lineStart]))
            + String(line.prefix(VoiceReadQueue.lineCut(line, tags: tags)))
    }

    // MARK: - Its spoken lines

    /// The spoken lines of `source`, a text whose words can no longer change (`ready`, or
    /// the finished reply: `final`, when front matter with nothing to say below it is read).
    mutating func spoken(_ source: String, final: Bool = false) -> Spoken {
        if linesFrom.isEmpty || !Self.starts(source, with: linesFrom) {
            self = VoiceReadProgress(scanned: scanned, work: work)
            frontEnd = SpokenMarkup.frontMatterEnd(source, whole: true)
        }
        var from = source.utf8.index(source.startIndex, offsetBy: max(linesFrom.utf8.count, frontEnd))
        // A rule above `linesFrom` was no cut when it was cleaned and never becomes one (what
        // is above it stays the same): only a `---` after it can be.
        if source[from...].contains("---") || (final && frontEnd > 0) {
            let split = SpokenText.splitAtRule(source, final: final)
            if split.rule || (final && frontEnd > 0) {
                self = VoiceReadProgress(scanned: scanned, work: work)
                work.characters += source.utf8.count
                let lines = SpokenText.plainLines(split.head)
                return Spoken(lines: Joined(kept: [], new: lines), words: Joined(kept: [], new: Self.words(lines)),
                              source: split.head, headRange: split.head.startIndex..<split.head.endIndex,
                              rule: split.rule, rest: split.rest, keptLineEnds: [])
            }
        }
        // Clean once more of it: up to the place nothing can change, when the cleaning can be
        // split there (no fenced block or link open across it).
        if scanned.utf8.count > source.utf8.distance(from: source.startIndex, to: from), Self.starts(source, with: scanned) {
            let to = source.utf8.index(source.startIndex, offsetBy: scanned.utf8.count)
            let part = source[from..<to]
            if Self.splitsCleanly(part) {
                let more = SpokenText.plainLines(String(part))
                work.characters += part.utf8.count
                words += Self.words(more, after: words.last?.end ?? 0)
                var end = lineEnds.last ?? 0
                for line in more {
                    end += line.reduce(0) { $0 + (VoiceReadQueue.isWord($1) ? 1 : 0) }
                    lineEnds.append(end)
                }
                lines += more
                linesFrom = scanned
                from = to
            }
        }
        let tail = SpokenText.plainLines(String(source[from...]))
        work.characters += source.utf8.distance(from: from, to: source.endIndex)
        let head = source.utf8.index(source.startIndex, offsetBy: frontEnd)
        return Spoken(lines: Joined(kept: lines, new: tail), words: Joined(kept: words, new: Self.words(tail, after: words.last?.end ?? 0)),
                      source: source, headRange: head..<source.endIndex, rule: false, rest: false, keptLineEnds: lineEnds)
    }

    private init(scanned: String, work: Work) {
        self.scanned = scanned
        self.work = work
    }
    init() {}

    /// The words of `lines` (runs of letters and digits, lower case), each with the count of
    /// letters and digits up to its end, counted on from `after`.
    static func words(_ lines: [String], after start: Int = 0) -> [Word] {
        var out: [Word] = []
        var count = start
        var current = ""
        func flush() {
            if !current.isEmpty { out.append(Word(word: current, end: count)) }
            current = ""
        }
        for line in lines {
            for c in line {
                if VoiceReadQueue.isWord(c) {
                    current.append(contentsOf: c.lowercased())
                    count += 1
                } else {
                    flush()
                }
            }
            flush()
        }
        return out
    }

    /// `part` (whole lines) is cleaned the same alone as inside the reply: every fenced block
    /// it opens closes in it (found as `SpokenText.plainLines` finds them), and no link or
    /// picture runs out of it.
    private static func splitsCleanly(_ part: Substring) -> Bool {
        let s = String(part)
        if s.contains("```") || s.contains("~~~") {
            for m in SpokenText.fenced.matches(in: s, range: NSRange(location: 0, length: (s as NSString).length)) {
                let close = m.range(at: 1).location != NSNotFound ? m.range(at: 1) : m.range(at: 2)
                if close.location == NSNotFound || close.length == 0 { return false }
            }
        }
        let open = s.range(of: "[", options: .backwards)
        let close = s.range(of: "]", options: .backwards)
        if let open, close.map({ $0.lowerBound < open.lowerBound }) ?? true { return false }
        if let link = s.range(of: "](", options: .backwards), s.range(of: ")", range: link.upperBound..<s.endIndex) == nil { return false }
        return true
    }


    /// `text` starts with the same bytes as `prefix`.
    private static func starts(_ text: String, with prefix: String) -> Bool {
        var text = text
        var prefix = prefix
        return text.withUTF8 { a in
            prefix.withUTF8 { b in
                b.count == 0 || (a.count >= b.count && memcmp(a.baseAddress!, b.baseAddress!, b.count) == 0)
            }
        }
    }

    private static func lineStart(_ t: [Unicode.Scalar], _ end: Int) -> Int {
        var k = end
        while k > 0, t[k - 1] != "\n" { k -= 1 }
        return k
    }

    private static func lastTag(_ tags: [Range<Int>], before index: Int) -> Range<Int>? {
        let k = firstTag(tags, from: index)
        return k > 0 ? tags[k - 1] : nil
    }

    /// The first of `tags` (in order) that begins at `index` or after it.
    private static func firstTag(_ tags: [Range<Int>], from index: Int) -> Int {
        var low = 0, high = tags.count
        while low < high {
            let mid = (low + high) / 2
            if tags[mid].lowerBound < index { low = mid + 1 } else { high = mid }
        }
        return low
    }
}
