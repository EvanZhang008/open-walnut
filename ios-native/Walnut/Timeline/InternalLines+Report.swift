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
        let skipped = { (i: Int) -> Bool in trimmed(bares[i]).isEmpty || (!code[i] && test(ThreadLinePatterns.walnutTag, bares[i])) }
        let carried = { (i: Int) -> Bool in
            var j = i - 1
            while j >= 0 {
                defer { j -= 1 }
                if trimmed(bares[j]).isEmpty || (!code[j] && test(aboutOnlyLine, bares[j])) { continue }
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
        let tags = (start..<lines.count).filter { !code[$0] && test(ThreadLinePatterns.walnutTag, bares[$0]) && test(tagName, bares[$0]) && !isWrapper(bares[$0]) }
        return Array(lines[..<start]) + tags.map { lines[$0] }
    }
}
