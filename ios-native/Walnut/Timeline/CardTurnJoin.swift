import Foundation

/// One turn, one thread, its words from several messages: the live card's half of the server's
/// turn rule (`src/lib/card-turn.ts` `joinTurnWords`, experiment threads_card_stream), so the words
/// a card shows while a later message is written are the words the server keeps at the turn's end.
///  - a later message's words for a thread are added below the earlier ones, in the order written,
///    whatever the state of either line;
///  - a piece that says an earlier one again takes its place, the others kept in order: each of the
///    earlier one's sentences and lines is, whole, one of its own (`rewrites`);
///  - a line with no words changes no words. The card's cap (`max`) is the server's only.
/// Both sides run the server's join cases, `tests/fixtures/internal-lines/turn-join-cases.json`
/// (`CardTurnJoinTests` here), and the live card's, `tests/fixtures/card-stream/cases.json`
/// (`CardStreamCasesTests`). Units compare as the server's strings do, unit by unit in UTF-16.
enum CardTurnJoin {
    /// One message's words for a thread.
    struct Piece: Equatable {
        let thread: String
        let words: String
    }

    private static let unitBreak = InternalLines.js(#"(?<=[.!?;])\s+|(?<=[\x{3002}\x{FF01}\x{FF1F}\x{FF1B}])"#)
    private static let spaces = InternalLines.js(#"\s+"#)
    private static let leadMarks = InternalLines.js(#"^(?:>\s*|[*+\-\x{2022}]\s+|\d+[.)]\s+)+"#)
    private static let endMarks = InternalLines.js(#"[\s.,!?;:\x{3002}\x{FF01}\x{FF1F}\x{FF1B}\x{FF0C}\x{3001}\x{FF1A}]+\z"#)

    /// The sentences and lines of `text`: each line, cut after a sentence's end (. ! ? ; and their
    /// CJK forms) (the server's `unitsOf`). Pure.
    static func unitsOf(_ text: String) -> [String] {
        text.components(separatedBy: "\n").flatMap { line -> [String] in
            let ns = line as NSString
            var out: [String] = []
            var from = 0
            for m in unitBreak.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
                // A zero-width break at the line's very start splits off nothing (as JS split).
                if m.range.length == 0 && m.range.location == 0 { continue }
                out.append(ns.substring(with: NSRange(location: from, length: m.range.location - from)))
                from = m.range.location + m.range.length
            }
            out.append(ns.substring(from: from))
            return out
        }.map(InternalLines.trimmed).filter { !$0.isEmpty }
    }

    /// A unit as two are compared (the server's `unitKey`): white space collapsed, case folded,
    /// leading list or quote marks and trailing punctuation dropped. Pure.
    static func unitKey(_ unit: String) -> String {
        var s = lowered(InternalLines.trimmed(replaced(spaces, in: unit, with: " ")))
        s = replaced(leadMarks, in: s, with: "")
        return replaced(endMarks, in: s, with: "")
    }

    /// `text` says, from its start, all of `start`, white space aside (the server's `startsWithWords`). Pure.
    static func startsWithWords(_ text: String, _ start: String) -> Bool { Array(flat(text).utf16).starts(with: Array(flat(start).utf16)) }

    private static func flat(_ s: String) -> String { InternalLines.trimmed(replaced(spaces, in: s, with: " ")) }

    /// The server's `RETRY_MIN`.
    private static let retryMin = 8

    /// `text` goes on from `start` inside the start's last word (the server's `goesOnInWord`). Pure.
    private static func goesOnInWord(_ text: String, _ start: String) -> Bool {
        let t = Array(flat(text).utf16), s = Array(flat(start).utf16)
        guard let last = s.last, t.count > s.count else { return false }
        let at = String(utf16CodeUnits: [last, t[s.count]], count: 2)
        return at.range(of: "^[\\p{L}\\p{N}]{2}$", options: .regularExpression) != nil
            && at.range(of: "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]", options: .regularExpression) == nil
    }

    /// What an earlier message left open for a thread, then the words a later one gives it (the server's `joinLeftOpen`):
    /// a message cut off and written again says the same from its start, so the longer of the two is the words. Pure.
    static func leftOpen(_ thread: String, _ left: String?, _ words: String) -> String {
        guard let left, !left.isEmpty else { return words }
        if startsWithWords(words, left), flat(left).utf16.count >= retryMin || !goesOnInWord(words, left) { return words }
        return startsWithWords(left, words) ? left : join([Piece(thread: thread, words: left), Piece(thread: thread, words: words)])
    }

    /// `later` repeats `earlier`: every unit of it is, whole, a unit of `later` (the server's `rewrites`). Pure.
    static func rewrites(_ earlier: String, _ later: String) -> Bool {
        // In UTF-16 units, as the server compares: Swift's String == takes canonically equivalent forms as equal.
        let keys = unitsOf(earlier).map(unitKey).filter { !$0.isEmpty }.map { Array($0.utf16) }
        let said = Set(unitsOf(later).map { Array(unitKey($0).utf16) })
        return !keys.isEmpty && keys.allSatisfy(said.contains)
    }

    /// The words of one thread's pieces in a turn, oldest first, by the rule above (the server's
    /// `joinTurnWords` with no cap). Pure.
    static func join(_ pieces: [Piece]) -> String {
        var kept: [Piece] = []
        for p in pieces {
            let words = InternalLines.trimmed(p.words)
            guard !words.isEmpty else { continue }
            let piece = Piece(thread: p.thread, words: words)
            // The earlier pieces it rewrites: it takes the first one's place, the others it covers go, the rest stay in order.
            let covered = kept.indices.filter { rewrites(kept[$0].words, words) }
            if let first = covered.first {
                kept[first] = piece
                for i in covered.dropFirst().reversed() { kept.remove(at: i) }
                continue
            }
            kept.append(piece)
        }
        return kept.map(\.words).joined(separator: "\n\n")
    }

    /// Lower case as JavaScript's `toLowerCase`: a capital sigma ending a word is a final sigma there,
    /// which Swift's `lowercased()` does not know. Pure.
    private static func lowered(_ s: String) -> String {
        guard s.unicodeScalars.contains("\u{03A3}") else { return s.lowercased() }
        let scalars = Array(s.unicodeScalars)
        var out = String.UnicodeScalarView()
        for (i, u) in scalars.enumerated() {
            guard u == "\u{03A3}" else { out.append(u); continue }
            let after = scalars[(i + 1)...].first { !CharacterSet.nonBaseCharacters.contains($0) }
            let final = i > 0 && CharacterSet.letters.contains(scalars[i - 1]) && !(after.map(CharacterSet.letters.contains) ?? false)
            out.append(final ? "\u{03C2}" : "\u{03C3}")
        }
        return String(out).lowercased()
    }

    private static func replaced(_ re: NSRegularExpression, in s: String, with t: String) -> String {
        re.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: t)
    }
}
