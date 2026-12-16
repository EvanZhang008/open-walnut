import Foundation

/// The lines of a reply that the screen leaves out, for a developer's "Hidden by Walnut" fold
/// (Settings > Advanced, `ui.show_hidden_lines`). Port of the server's `hiddenLinesOf` and `replySteps`
/// (src/lib/reply-parts.ts), case for case: both run `tests/fixtures/hidden-lines/cases.json`.
/// It only compares the two texts, so any hiding counts (the status report, a turn-end marker, an
/// Org chat's tasks line, a version tag): a line is hidden when no line of `shown` stands for it
/// in the longest run they share, and a line whose start alone was cut gives only that start.
enum HiddenLines {
    /// Past this many cells the middle is compared by set, not by the exact walk (a long rewrite).
    static let diffCellsMax = 200_000

    static func of(raw: String, shown: String) -> String {
        if raw == shown { return "" }
        let out = steps(raw, shown).filter(\.hidden).map(\.line)
        let blank = { (s: String) in InternalLines.trimmed(s).isEmpty }
        var s = 0, e = out.count
        while s < e, blank(out[s]) { s += 1 }
        while e > s, blank(out[e - 1]) { e -= 1 }
        return out[s..<e].joined(separator: "\n")
    }

    /// One line of a reply as the two texts are walked together: a line `shown` keeps, or one it leaves out.
    struct Step: Equatable {
        let hidden: Bool
        let line: String
    }

    /// `raw` and `shown` walked together, line by line, in the reply's order (the server's
    /// `replySteps`): every line of `shown`, and between them the lines of `raw` it leaves out. A line
    /// is hidden when no line of `shown` stands for it in the longest run they share; a line whose
    /// start alone was cut gives that start, and a kept thread list line read as its words gives what
    /// it lost (its id, its state, the fields he never reads).
    static func steps(_ raw: String, _ shown: String) -> [Step] {
        let rawLines = InternalLines.lines(raw)
        let shownLines = shown.isEmpty ? [] : InternalLines.lines(shown)
        let a = rawLines.map(InternalLines.trimmedEnd)
        let b = shownLines.map(InternalLines.trimmedEnd)
        // Each line's UTF-16 units, read once: JS compares strings unit by unit, and the table below
        // compares every pair (a Swift String's utf16 count walks its bytes each time).
        let au = a.map { Array($0.utf16) }
        let bu = b.map { Array($0.utf16) }
        let ah = au.map(\.hashValue)
        let bh = bu.map(\.hashValue)
        let kept = { (j: Int) in Step(hidden: false, line: shownLines[j]) }
        let left = { (line: String) in Step(hidden: true, line: line) }
        var head = 0
        while head < a.count, head < b.count, au[head] == bu[head] { head += 1 }
        var tail = 0
        while tail < a.count - head, tail < b.count - head, au[a.count - 1 - tail] == bu[b.count - 1 - tail] { tail += 1 }
        let midA = Array(a[head..<(a.count - tail)])
        let midB = Array(b[head..<(b.count - tail)])
        var steps = (0..<head).map(kept)
        // What a raw line loses when a shown line stands for it ("" for nothing), nil when it does not:
        // the same line, a kept list line as its words (its open form too), or one the hiding cut only
        // the start of. The list reading comes first. Each raw line's list reading and each shown line's
        // blankness are read once: the table below asks every pair.
        let lists: [(words: [String], lost: [String])?] = midA.map { r in
            guard ThreadListLines.isThreadListLine(r) else { return nil }
            let f = [ThreadListLines.listLineCut(r), ThreadListLines.listLineCut(r, open: true)]
            return (f.map { InternalLines.trimmedEnd($0.words) }, f.map(\.lost))
        }
        let blankB = midB.map { InternalLines.trimmed($0).isEmpty }
        func standsFor(_ i: Int, _ j: Int) -> String? {
            let r = au[head + i], sh = bu[head + j]
            if ah[head + i] == bh[head + j], r == sh { return "" }
            if blankB[j] { return nil }
            if let list = lists[i], let at = list.words.firstIndex(of: midB[j]) { return list.lost[at] }
            // The cheap test first: a line ending in another ends in its last unit.
            guard r.count >= sh.count, r.last == sh.last, r[(r.count - sh.count)...].elementsEqual(sh) else { return nil }
            return InternalLines.trimmed(String(decoding: r[..<(r.count - sh.count)], as: UTF16.self))
        }
        if midB.isEmpty {
            steps += midA.map(left)
        } else if midA.count * midB.count > diffCellsMax {
            // Too long for the exact walk: one walk places every hidden line while the kept lines are
            // raw's own in order; else the kept lines come first, then what no kept line equals.
            var walked: [Step] = []
            var j = 0
            for (i, l) in midA.enumerated() {
                if j < midB.count, let cut = standsFor(i, j) {
                    if !cut.isEmpty { walked.append(left(cut)) }
                    walked.append(kept(head + j))
                    j += 1
                } else {
                    walked.append(left(l))
                }
            }
            if j == midB.count {
                steps += walked
            } else {
                let have = Set(midB)
                steps += (0..<midB.count).map { kept(head + $0) }
                steps += midA.filter { !have.contains($0) }.map(left)
            }
        } else {
            // The longest common run of lines (classic table, from the end), then one walk from the start.
            let n = midA.count, m = midB.count, w = m + 1
            var len = [UInt32](repeating: 0, count: (n + 1) * w)
            for i in stride(from: n - 1, through: 0, by: -1) {
                for j in stride(from: m - 1, through: 0, by: -1) {
                    len[i * w + j] = standsFor(i, j) != nil ? len[(i + 1) * w + j + 1] + 1
                        : max(len[(i + 1) * w + j], len[i * w + j + 1])
                }
            }
            var i = 0, j = 0
            while i < n {
                if j < m, let cut = standsFor(i, j) {
                    if !cut.isEmpty { steps.append(left(cut)) }
                    steps.append(kept(head + j))
                    i += 1; j += 1
                } else if j < m, len[i * w + j + 1] > len[(i + 1) * w + j] {
                    // Where neither stands for the other, the raw line goes first.
                    steps.append(kept(head + j)); j += 1
                } else {
                    steps.append(left(midA[i])); i += 1
                }
            }
            while j < m { steps.append(kept(head + j)); j += 1 }
        }
        steps += ((b.count - tail)..<b.count).map(kept)
        return steps
    }
}
