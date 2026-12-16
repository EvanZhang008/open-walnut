import Foundation

/// The report rule's second read: report fields the thread list rule left at the end of what shows.
extension InternalLines {
    /// Lines with the report's fields at their end taken off (each field line, the lines that carry its
    /// value on, blank lines and Walnut's tag lines between them), Walnut's own tags after them kept (the
    /// server's `withoutTrailingFields`). For the lines the thread list rule leaves.
    static func withoutTrailingFields(_ lines: [String]) -> [String] {
        let bares = lines.map(bare)
        let code = codeLines(lines)
        let isField = { (i: Int) -> Bool in !code[i] && test(field, bares[i]) }
        let aboutAt = aboutTagLines(bares, code)
        let skipped = { (i: Int) -> Bool in trimmed(bares[i]).isEmpty || aboutAt[i] || (!code[i] && test(ThreadLinePatterns.walnutTag, bares[i])) }
        let carried = { (i: Int) -> Bool in
            var j = i - 1
            while j >= 0 {
                defer { j -= 1 }
                if trimmed(bares[j]).isEmpty || aboutAt[j] { continue }
                if isField(j) { return true }
                if (code[j] && !test(indentedCode, bares[j])) || !test(continuation, bares[j]) { return false }
            }
            return false
        }
        var start = -1
        var i = lines.count - 1
        while i >= 0 {
            defer { i -= 1 }
            if skipped(i) { continue }
            if isField(i) { start = i; continue }
            if (!code[i] || test(indentedCode, bares[i])) && test(continuation, bares[i]) && carried(i) { continue }
            break
        }
        guard start >= 0 else { return lines }
        let tags = (start..<lines.count).filter {
            aboutAt[$0] || (!code[$0] && test(ThreadLinePatterns.walnutTag, bares[$0]) && test(tagName, bares[$0]) && !isWrapper(bares[$0]))
        }
        return Array(lines[..<start]) + tags.map { lines[$0] }
    }

    private static let tagCloseEnd = js(#"/>\s*\z"#)

    /// The lines of every tasks tag outside code, the one-line tag and one written over several lines
    /// alike (`<walnut-about`, `tasks="..."`, `/>`: MessageAboutTag.start), which every screen takes off:
    /// the rules that look past a tasks line look past all of its lines (the server's `aboutTagLines`).
    /// `lines` without their "\r".
    static func aboutTagLines(_ lines: [String], _ code: [Bool]) -> [Bool] {
        var out = [Bool](repeating: false, count: lines.count)
        for i in lines.indices where !code[i] && test(tagCloseEnd, lines[i]) {
            if test(aboutOnlyLine, lines[i]) { out[i] = true; continue }
            let s = MessageAboutTag.start(lines, i)
            if s < i, !code[s..<i].contains(true) { for k in s...i { out[k] = true } }
        }
        return out
    }
}
