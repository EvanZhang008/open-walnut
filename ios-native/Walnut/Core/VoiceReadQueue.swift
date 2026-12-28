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
    /// What the last piece said after its last letter or digit (" 👍🏽.", ")."): a piece that
    /// goes on in the same line does not say it again.
    private var spokenTrail = ""
    /// What was worked out of the reply so far, kept for its next part.
    private var progress = VoiceReadProgress()
    /// UTF-8 bytes of spoken lines this queue counted again to find its place (letters, for
    /// the words it searched when the text was a new copy).
    private var counted = VoiceReadProgress.Work()
    /// Where `init(after:)` starts, until the text ready to be said reaches it.
    private var startsAfter: Int?
    var budget: Double = SpokenText.budgetSeconds

    /// Characters looked at so far, cleaning and counting: about the reply's length times a
    /// small number however it was cut into parts (`SpokenTextCasesTests`).
    var workCharacters: Int { progress.work.characters + counted.characters }

    static let languageLetters = 60
    /// Words kept to find the place; at least `tailWordsAtLeast` of them must match.
    static let tailWords = 4
    static let tailWordsAtLeast = 2

    struct Piece: Equatable {
        let text: String
        let language: String
        /// Walnut's line that the rest is on screen, not the answer's words.
        var isRest = false
    }

    /// Start after what `shown` already put on the page (voice mode was turned on while
    /// the turn ran): its finished sentences are not read, and when it already reached
    /// its `---` line, nothing more is.
    init(skipping shown: String = "", language: String? = nil) {
        self.language = language
        let source = progress.ready(shown)
        let spoken = progress.spoken(source)
        let words = spoken.words
        spokenCount = words.last?.end ?? 0
        spokenTail = words.suffix(Self.tailWords).map(\.word)
        ended = spoken.rule
        lastSource = source
    }

    /// Start after the first `count` letters and digits of `text`.
    init(after count: Int, in text: String, language: String?) {
        self.language = language
        var whole = VoiceReadProgress()
        spokenCount = count
        startsAfter = count
        spokenTail = whole.spoken(text).words.prefix { $0.end <= count }.suffix(Self.tailWords).map(\.word)
    }

    /// The pieces of `text` ready to be said. `final`: the turn is over and the rest
    /// is said whatever its last sentence looks like.
    mutating func next(_ text: String, final: Bool) -> [Piece] {
        guard !ended else { return [] }
        let source = final ? text : progress.ready(text)
        // Most flushes add nothing ready: no cleaning of the text then.
        if !final, source == lastSource { return [] }
        let spoken = progress.spoken(source, final: final)
        lastSource = source
        let words = spoken.words
        if let from = startsAfter {
            // The last sentence before it counts as ready only once something follows.
            if !final, (words.last?.end ?? 0) < from { return [] }
            startsAfter = nil
        }
        place(in: words)
        var out: [Piece] = []
        // Lines said already are not looked at again: the first one looked at is the first
        // kept line that ends at the place or after it (found by halves), else the first new one.
        let start = Self.firstLine(spoken.keptLineEnds, endingAtLeast: spokenCount)
        var seen = start > 0 ? spoken.keptLineEnds[start - 1] : 0
        // The line the place is at the end of: what it says after its last letter may not have
        // been said yet (the "}." after "red;" of ".a { color: red; }."). Always at `start` or
        // after it, as every line before it ends before the place.
        var placeLine: String?
        for line in spoken.lines[start...] {
            counted.characters += line.utf8.count
            let count = line.reduce(0) { $0 + (Self.isWord($1) ? 1 : 0) }
            defer { seen += count }
            if count > 0, seen + count == spokenCount { placeLine = line }
            guard seen + count > spokenCount else { continue }
            if let done = placeLine {
                placeLine = nil
                if say(Self.afterLastLetter(of: done), continuing: true, ending: true, into: &out) { return finish(out, spoken) }
            }
            if say(Self.after(spokenCount - seen, lettersOf: line), continuing: spokenCount > seen, ending: false, into: &out) {
                return finish(out, spoken)
            }
        }
        if let done = placeLine, say(Self.afterLastLetter(of: done), continuing: true, ending: true, into: &out) {
            return finish(out, spoken)
        }
        spokenCount = words.last?.end ?? 0
        spokenTail = words.suffix(Self.tailWords).map(\.word)
        // Nothing of the finished answer can be said, but a widget or a page holds words:
        // they are on screen, and saying so beats silence (the server's rule).
        if final, words.isEmpty, let only = SpokenText.onScreenOnly(spoken.head) {
            ended = true
            out.append(Piece(text: only.text, language: only.language, isRest: true))
            return out
        }
        // The `---` line ends the spoken part; "The rest is on screen." once something follows it.
        if spoken.rule, spoken.rest || final {
            ended = true
            if spoken.rest { out.append(restPiece(spoken.lines)) }
        }
        return out
    }

    /// Say `text`, what of a line is not said yet: `continuing` the line the last piece was
    /// of (what that piece said after its last word is not said again), `ending` it (all its
    /// letters were said: only its last marks are left). True when the budget ran out.
    private mutating func say(_ text: Substring, continuing: Bool, ending: Bool, into out: inout [Piece]) -> Bool {
        var rest = text
        if continuing {
            // After what the last piece said there, only white space is left to skip; when that
            // is not found (a new copy of the text), the marks a sentence ends with.
            let dropped = Self.dropping(spokenTrail, from: text)
            rest = dropped.count < text.count ? dropped : text.drop(while: Self.leadingMarks.contains)
        }
        let said = String(rest).trimmingCharacters(in: .whitespaces)
        guard !said.isEmpty else { return false }
        let (kept, cut) = fit(said)
        if !kept.isEmpty {
            spentSeconds += SpokenText.estimatedSeconds(kept)
            out.append(Piece(text: kept, language: voice(for: kept)))
            spokenTrail = ending ? String(text).trimmingCharacters(in: .whitespaces) : Self.trail(of: kept)
        }
        return cut
    }

    /// The budget ran out: nothing more is said but the line that the rest is on screen.
    private mutating func finish(_ out: [Piece], _ spoken: VoiceReadProgress.Spoken) -> [Piece] {
        ended = true
        return out + [restPiece(spoken.lines)]
    }

    // MARK: - What is ready

    /// The spoken lines of `text` as far as they are final, and whether a `---` line ended
    /// them and anything follows it.
    static func spoken(_ text: String, final: Bool) -> (lines: [String], head: String, rule: Bool, rest: Bool) {
        var progress = VoiceReadProgress()
        let spoken = final ? progress.spoken(text, final: true) : progress.spoken(progress.ready(text))
        return (Array(spoken.lines), spoken.head, spoken.rule, spoken.rest)
    }

    /// What of `text` is final (`VoiceReadProgress.ready`).
    static func ready(_ text: String) -> String {
        var progress = VoiceReadProgress()
        return progress.ready(text)
    }

    /// How much of an unfinished line is final.
    /// `tags`: where each tag of the line begins and ends (character offsets).
    static func lineCut(_ line: [Character], tags: [Int: Int]) -> Int {
        guard let first = line.first(where: { $0 != " " && $0 != "\t" }), first != "<", first != "|" else { return 0 }
        var inline = Inline()
        var last = 0
        var j = 0
        while j < line.count {
            // A tag is taken whole: no cut inside it, its quotes included.
            if !inline.inCode, let to = tags[j], to > j {
                j = to
                inline.passed(">")
                continue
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
            // "&lt;" and "&amp;gt;" are characters, not a sentence end.
            var k = i
            while k > 0, line[k - 1] != " " { k -= 1 }
            return !line[k..<i].contains("&")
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

    /// Where the place is in `words`, which may be a new copy: after the same last words,
    /// whole words only (a match never spans a word's edge), the most of them that still
    /// match, nearest the old count (a sentence said twice is placed by where it was).
    private mutating func place(in words: VoiceReadProgress.Joined<VoiceReadProgress.Word>) {
        guard spokenCount > 0, !spokenTail.isEmpty else { return }
        // The same text, grown: the place holds. (Word ends only grow: found by halves.)
        let at = Self.firstWord(words, endingAtLeast: spokenCount)
        if at < words.count, words[at].end == spokenCount, at + 1 >= spokenTail.count,
           words[(at + 1 - spokenTail.count)...at].map(\.word) == spokenTail { return }
        let list = words.map(\.word)
        counted.characters += words.last?.end ?? 0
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
            let at = Self.firstWord(words, endingAtLeast: spokenCount)
            spokenCount = at < words.count ? words[at].end : total
        } else {
            spokenCount = 0
        }
    }

    /// The first of `ends` (each line's letters up to its end, growing) at least `count`.
    private static func firstLine(_ ends: [Int], endingAtLeast count: Int) -> Int {
        var low = 0, high = ends.count
        while low < high {
            let mid = (low + high) / 2
            if ends[mid] < count { low = mid + 1 } else { high = mid }
        }
        return low
    }

    /// The first of `words` whose end is at least `count`.
    private static func firstWord(_ words: VoiceReadProgress.Joined<VoiceReadProgress.Word>, endingAtLeast count: Int) -> Int {
        var low = 0, high = words.count
        while low < high {
            let mid = (low + high) / 2
            if words[mid].end < count { low = mid + 1 } else { high = mid }
        }
        return low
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
    private static func afterLastLetter(of line: String) -> Substring {
        guard let last = line.lastIndex(where: isWord) else { return line[...] }
        return line[line.index(after: last)...]
    }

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

    /// The line that the rest is on screen, in the language the whole answer read at once
    /// says it in (`SpokenText.prepare`), from the spoken lines.
    private func restPiece<Lines: Collection>(_ lines: Lines) -> Piece where Lines.Element == String {
        let detected = SpokenText.language(of: lines.joined(separator: " "))
        let chinese = SpokenText.isChinese(detected)
        return Piece(text: SpokenText.restLine(for: detected), language: language ?? (chinese ? "zh-CN" : "en-US"), isRest: true)
    }

    /// What `piece` says after its last letter or digit, white space trimmed.
    private static func trail(of piece: String) -> String {
        guard let last = piece.lastIndex(where: isWord) else { return "" }
        return piece[piece.index(after: last)...].trimmingCharacters(in: .whitespaces)
    }

    /// `text` without `trail` where it starts (after white space): said already.
    private static func dropping(_ trail: String, from text: Substring) -> Substring {
        guard !trail.isEmpty else { return text }
        let rest = text.drop(while: { $0 == " " || $0 == "\t" })
        return rest.hasPrefix(trail) ? rest.dropFirst(trail.count) : text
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
