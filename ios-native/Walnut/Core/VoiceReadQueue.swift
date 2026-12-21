import Foundation

/// Voice mode reads an answer while it is still being written: each sentence is
/// handed to the speaker as soon as it is complete, instead of the whole reply at
/// the end of the turn (the user, 2026-12-20: "when it finds the first words, start
/// right away"). This is the cutting, kept pure so the tests drive it with strings.
///
/// It is fed the turn's text so far (`SessionConversationStore.liveText`, which grows)
/// and answers the pieces that are ready to say. What is ready is read the way a
/// finished answer is (`SpokenText.prepare`), from the part of the text whose words
/// can no longer change:
///
///   every complete line ──┐
///                         ├──▶ `splitAtRule` ──▶ `plainLines` ──▶ the spoken lines so far
///   the line being written,
///   up to its last finished sentence
///
/// So code blocks, tables, HTML and Walnut's own tags are dropped as they are from a
/// finished answer (`SpokenMarkup`, the rule the server and the web read by too), nothing
/// after a `---` line is read, and an answer read as it was written says the same words as
/// the finished answer read at once (`SpokenTextCasesTests` runs the shared cases both ways).
/// A tag still being written holds everything from its line: what it turns out to be (a
/// widget, a card line, or a "<" in prose) decides what the words after it are.
///
/// The place is the count of letters and digits of the spoken text handed out, with
/// its last words: a new copy of the text (the finished answer's rows, with other
/// markdown, several rows joined, or only those after the person's newest words) is
/// read on from the same word.
struct VoiceReadQueue: Equatable {
    /// Letters and digits of the spoken text handed out so far.
    private(set) var spokenCount = 0
    /// The last words handed out, to find the place in a new copy.
    private(set) var spokenTail: [String] = []
    /// A `---` line was reached and the rest said to be on screen, or the budget ran out:
    /// nothing more is said.
    private(set) var ended = false
    /// Seconds of speech handed out so far.
    private(set) var spentSeconds: Double = 0
    /// The voice's language for the whole answer, so it is read in one voice.
    private(set) var language: String?
    private var languageSample = ""
    /// What the spoken part was made from last time: nothing new, nothing to cut.
    private var lastSource = ""
    var budget: Double = SpokenText.budgetSeconds

    static let languageLetters = 60
    /// Words kept to find the place; at least `tailWordsAtLeast` of them must match.
    static let tailWords = 4
    static let tailWordsAtLeast = 2

    struct Piece: Equatable {
        let text: String
        let language: String
    }

    /// Start after what `shown` already put on the page (voice mode was turned on while
    /// the turn ran): its finished sentences are not read, and when it already reached
    /// its `---` line, nothing more is.
    init(skipping shown: String = "", language: String? = nil) {
        self.language = language
        let spoken = Self.spoken(shown, final: false)
        let words = Self.words(spoken.lines)
        spokenCount = words.last?.end ?? 0
        spokenTail = words.suffix(Self.tailWords).map(\.word)
        ended = spoken.rule
        lastSource = spoken.source
    }

    /// The pieces of `text` ready to be said. `final`: the turn is over and the rest
    /// is said whatever its last sentence looks like.
    mutating func next(_ text: String, final: Bool) -> [Piece] {
        guard !ended else { return [] }
        // Most flushes add nothing ready: no cutting or cleaning of the whole text then.
        if !final, Self.ready(text) == lastSource { return [] }
        let spoken = Self.spoken(text, final: final)
        lastSource = spoken.source
        let words = Self.words(spoken.lines)
        place(in: words)
        var out: [Piece] = []
        var seen = 0
        for line in spoken.lines {
            let count = line.reduce(0) { $0 + (Self.isWord($1) ? 1 : 0) }
            defer { seen += count }
            guard seen + count > spokenCount else { continue }
            let rest = String(Self.after(spokenCount - seen, lettersOf: line).drop(while: Self.leadingMarks.contains))
            guard !rest.isEmpty else { continue }
            let (kept, cut) = fit(rest)
            if !kept.isEmpty {
                spentSeconds += SpokenText.estimatedSeconds(kept)
                out.append(Piece(text: kept, language: voice(for: kept)))
            }
            if cut {
                ended = true
                out.append(restOnScreen)
                return out
            }
        }
        spokenCount = words.last?.end ?? 0
        spokenTail = words.suffix(Self.tailWords).map(\.word)
        // Nothing of the finished answer can be said, but a widget or a page holds words:
        // they are on screen, and saying so beats silence (the server's rule).
        if final, words.isEmpty, let only = SpokenText.onScreenOnly(spoken.head) {
            ended = true
            out.append(Piece(text: only.text, language: only.language))
            return out
        }
        // The `---` line ends the spoken part; "The rest is on screen." once something follows it.
        if spoken.rule, spoken.rest || final {
            ended = true
            if spoken.rest { out.append(restOnScreen) }
        }
        return out
    }

    // MARK: - What is ready

    /// The spoken lines of `text` as far as they are final, the source they were made
    /// from, and whether a `---` line ended them and anything follows it.
    static func spoken(_ text: String, final: Bool) -> (lines: [String], head: String, source: String, rule: Bool, rest: Bool) {
        let source = final ? text : ready(text)
        let split = SpokenText.splitAtRule(source)
        return (SpokenText.plainLines(split.head), split.head, source, split.rule, split.rest)
    }

    /// Every complete line, and the line being written up to its last finished sentence:
    /// never inside a link, emphasis, inline code or tag still open, and nothing of a line
    /// that opens with `<` (a tag of Walnut's own) or `|` (a table row) until it is whole.
    /// A tag the text ends inside (`SpokenMarkup.openTag`) ends what is final at its `<`.
    static func ready(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        let end = SpokenMarkup.openTag(in: scalars) ?? scalars.count
        var lineStart = end
        while lineStart > 0, scalars[lineStart - 1] != "\n" { lineStart -= 1 }
        let line = Array(String(String.UnicodeScalarView(scalars[lineStart..<end])))
        return String(String.UnicodeScalarView(scalars[..<lineStart])) + String(line.prefix(lineCut(line)))
    }

    /// How much of an unfinished line is final.
    private static func lineCut(_ line: [Character]) -> Int {
        guard let first = line.first(where: { $0 != " " && $0 != "\t" }), first != "<", first != "|" else { return 0 }
        var inline = Inline()
        var last = 0
        var j = 0
        while j < line.count {
            if line[j] == "<", !inline.inCode {
                // A tag is taken whole (`SpokenMarkup.tagAt`): no cut inside it, its quotes
                // included; one still being written holds the rest of the line.
                let rest = Array(String(line[j...]).unicodeScalars)
                switch SpokenMarkup.tagAt(rest, 0) {
                case .partial:
                    return last
                case .tag(let tag):
                    j += String(String.UnicodeScalarView(rest[..<tag.end])).count
                    inline.passed(">")
                    continue
                case .none:
                    break
                }
            }
            inline.feed(line[j], at: j, after: j + 1 < line.count ? line[j + 1] : nil)
            if inline.mayCut(at: j), endsSentence(line, at: j) { last = j + 1 }
            j += 1
        }
        return last
    }

    /// The inline marks open so far on a line: no cut inside one. An emphasis mark left
    /// open for `openLimit` characters is taken as a plain character ("*.swift"), so one
    /// stray star does not hold back a whole paragraph; a link or code always holds (cut
    /// inside one, its markup would be read). Tags are skipped whole before they get here.
    private struct Inline {
        private var brackets = 0
        private var parens = 0
        private(set) var inCode = false
        private var stars = 0
        private var unders = 0
        private var openSince: Int?
        private var previous: Character?
        static let openLimit = 80

        mutating func feed(_ c: Character, at j: Int, after: Character?) {
            defer {
                previous = c
                if emphasisClosed { openSince = nil } else if openSince == nil { openSince = j }
            }
            if c == "`" {
                inCode.toggle()
                return
            }
            guard !inCode else { return }
            let spaced = (previous.map { $0 == " " } ?? true) && (after.map { $0 == " " } ?? true)
            switch c {
            case "[": brackets += 1
            case "]": brackets = max(0, brackets - 1)
            case "(": parens += 1
            case ")": parens = max(0, parens - 1)
            case "*":
                // `**` is removed whatever it wraps, and a `*` with space on both sides
                // is a list mark or a product; any other `*` opens or closes emphasis.
                if previous != "*", after != "*", !spaced { stars += 1 }
            case "_":
                // Only at a word's edge: "snake_case" is one word.
                let edge = !(previous?.isLetter ?? false) || !(after?.isLetter ?? false)
                if previous != "_", after != "_", !spaced, edge { unders += 1 }
            default: break
            }
        }

        /// A tag was skipped: what comes next follows its `>`.
        mutating func passed(_ c: Character) { previous = c }

        private var emphasisClosed: Bool { stars % 2 == 0 && unders % 2 == 0 }

        func mayCut(at j: Int) -> Bool {
            guard !inCode, brackets == 0, parens == 0 else { return false }
            return emphasisClosed || (openSince.map { j - $0 >= Self.openLimit } ?? false)
        }
    }

    /// Chinese ends need no space after them; the others end a sentence before a space.
    private static let fullWidthEnds: Set<Character> = ["\u{3002}", "\u{FF01}", "\u{FF1F}", "\u{FF1B}"]
    private static let asciiEnds: Set<Character> = ["!", "?", ";"]
    private static let abbreviations: Set<String> = ["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "st", "no", "approx"]

    private static func endsSentence(_ line: [Character], at i: Int) -> Bool {
        let ch = line[i]
        // Only once something follows: a mark may be doubled ("?!"), "." may be "3.5".
        guard i + 1 < line.count else { return false }
        let after = line[i + 1]
        if fullWidthEnds.contains(ch) { return !fullWidthEnds.contains(after) }
        guard after == " ", asciiEnds.contains(ch) || ch == "." else { return false }
        if ch == ";" {
            // "&lt;" is a character, not a sentence end.
            var k = i
            while k > 0, line[k - 1].isLetter { k -= 1 }
            return !(k > 0 && line[k - 1] == "&" && k < i)
        }
        if ch != "." { return true }
        var j = i
        while j > 0, line[j - 1] != " " { j -= 1 }
        let word = String(line[j..<i])
        // A list's "1." where its line starts, and abbreviations, end no sentence.
        if !word.isEmpty, word.allSatisfy(\.isNumber), line[..<j].allSatisfy({ $0 == " " }) { return false }
        return !abbreviations.contains(word.lowercased())
    }

    // MARK: - The place

    static func isWord(_ c: Character) -> Bool { c.isLetter || c.isNumber }

    static func letters(_ lines: [String]) -> [Character] {
        lines.flatMap { $0.filter(isWord) }
    }

    /// The letters and digits of `text` as it is read aloud: the same for any markdown
    /// around the same words.
    static func spokenLetters(_ text: String) -> [Character] {
        letters(SpokenText.plainLines(SpokenText.splitAtRule(text).head))
    }

    /// The words of the spoken lines (runs of letters and digits, lowercased), each with
    /// the count of letters and digits up to its end.
    static func words(_ lines: [String]) -> [(word: String, end: Int)] {
        var out: [(word: String, end: Int)] = []
        var count = 0
        var current = ""
        func flush() {
            if !current.isEmpty { out.append((current, count)) }
            current = ""
        }
        for line in lines {
            for c in line {
                if isWord(c) {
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

    /// Where the place is in `words`, which may be a new copy: after the same last words,
    /// whole words only (a match never spans a word's edge), the most of them that still
    /// match, nearest the old count (a sentence said twice is placed by where it was).
    private mutating func place(in words: [(word: String, end: Int)]) {
        guard spokenCount > 0, !spokenTail.isEmpty else { return }
        let list = words.map(\.word)
        // The same text, grown: the place holds.
        if let at = words.firstIndex(where: { $0.end == spokenCount }), at + 1 >= spokenTail.count,
           Array(list[(at + 1 - spokenTail.count)...at]) == spokenTail { return }
        var length = spokenTail.count
        while length >= min(Self.tailWordsAtLeast, spokenTail.count) {
            let tail = Array(spokenTail.suffix(length))
            let ends = Self.ends(of: tail, in: list).map { words[$0 - 1].end }
            if let end = ends.min(by: { abs($0 - spokenCount) < abs($1 - spokenCount) }) {
                spokenCount = end
                return
            }
            length -= 1
        }
        // Worded otherwise and as long: on by the count, at a word's end. Shorter: another
        // text altogether (a live region that started over), read from its start.
        if let total = words.last?.end, total >= spokenCount {
            spokenCount = words.first(where: { $0.end >= spokenCount })?.end ?? total
        } else {
            spokenCount = 0
        }
    }

    /// Every index just after a run of `list` equal to `tail`.
    static func ends<T: Equatable>(of tail: [T], in list: [T]) -> [Int] {
        guard !tail.isEmpty, list.count >= tail.count else { return [] }
        var out: [Int] = []
        for start in 0...(list.count - tail.count) where list[start] == tail[0] {
            if list[start..<(start + tail.count)].elementsEqual(tail) { out.append(start + tail.count) }
        }
        return out
    }

    /// `line` after its first `count` letters and digits.
    private static func after(_ count: Int, lettersOf line: String) -> Substring {
        guard count > 0 else { return line[...] }
        var seen = 0
        var index = line.startIndex
        while index < line.endIndex {
            if isWord(line[index]) {
                seen += 1
                if seen == count { return line[line.index(after: index)...] }
            }
            index = line.index(after: index)
        }
        return ""
    }

    // MARK: - Pieces

    private static let leadingMarks: Set<Character> = [
        ".", ",", ";", ":", "!", "?", " ", "\u{3002}", "\u{FF0C}", "\u{FF1B}", "\u{FF1A}", "\u{FF01}", "\u{FF1F}",
    ]

    /// What of `line` fits the budget left. The first piece may be cut inside a sentence
    /// (`SpokenText.cap`); a later one keeps only its whole sentences.
    private func fit(_ line: String) -> (String, Bool) {
        let left = max(0, budget - spentSeconds)
        guard SpokenText.estimatedSeconds(line) > left else { return (line, false) }
        if spentSeconds == 0 { return SpokenText.cap(line, budget: left) }
        var kept = ""
        for sentence in SpokenText.sentences(line) {
            if SpokenText.estimatedSeconds(kept + sentence) > left { break }
            kept += sentence
        }
        return (kept.trimmingCharacters(in: .whitespaces), true)
    }

    private var restOnScreen: Piece {
        let language = language ?? "en-US"
        return Piece(text: SpokenText.restLine(for: language), language: language)
    }

    /// One voice for the answer. A few words are not enough to tell a language ("Status:
    /// green." reads as Indonesian), so English until `languageLetters` letters are in;
    /// Chinese or Japanese decides at once, and Chinese takes over any other voice (it
    /// reads English words; no other voice reads Chinese).
    private mutating func voice(for text: String) -> String {
        let own = SpokenText.language(of: text)
        if own == "zh-CN" {
            language = own
        } else if own == "ja-JP", language != "zh-CN" {
            language = own
        } else if language == nil {
            languageSample += (languageSample.isEmpty ? "" : " ") + text
            if languageSample.filter(\.isLetter).count >= Self.languageLetters {
                language = SpokenText.language(of: languageSample)
                languageSample = ""
            }
        }
        return language ?? "en-US"
    }
}
