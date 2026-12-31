import Foundation

/// Lines of Walnut's own formats that a reply never shows. Port of the server's
/// `src/lib/internal-lines.ts` (`stripInternalLines`), case for case: both run the
/// cases in `tests/fixtures/internal-lines/cases.json` (`InternalLinesTests` here,
/// `tests/lib/internal-lines.test.ts` there), so the two never drift apart. The rules
/// and their reasons are written out there once.
///
/// The status report a side question asks (FOR_USER_STATE, ...) at the END of a reply, an old
/// version tag in front of a line ("[v16908844] "), an opening or closing tag line of
/// Walnut's and the mark of an answer go; the server's history parse leaves them out of every saved row, and a reply still
/// streaming has not been through it, so the timeline drops them itself
/// (`TimelineTurnMarker.stripLive`). Every other line is the agent's words and shows, a line naming a
/// thread and its state too.
///
/// It reads text as the server's JavaScript does: lines split on "\n" alone, `\s` and
/// `trim()` take JavaScript's whitespace (`js`, `trimmed`), digits are `[0-9]`, word
/// ends are written out, and lengths count UTF-16 units.
enum InternalLines {
    // `\z`, not `$`: ICU's `$` also matches before a final line break.
    /// A line of the report: a FOR_USER_ field name (any, "FOR_USER_THREAD t1:" too),
    /// optionally bold, then a colon (a full-width one too), or the bare name alone.
    private static let field = js(#"^\s{0,3}(?:\*\*)?FOR_USER_[A-Z][A-Z0-9_]*(?:\*\*)?(?:(?:\s+[^\s:\x{FF1A}]{1,40})?\s*(?:\*\*)?[:\x{FF1A}]|\s*\z)"#)
    /// The version tag a versioned block put before each of its lines until 2026-11-19: one or several,
    /// then a space or the line's end (a card line taken off first can leave a tag alone; the server's `VERSION_TAG`).
    private static let versionTag = js(#"^(\s{0,3})(?:\[v[0-9a-f]{8}\]\s*)*\[v[0-9a-f]{8}\](?:\s+|\z)"#)
    private static let continuation = js(#"^(?:\s+\S|\s{0,3}(?:[-*+]|[0-9]+[.)])\s)"#)
    /// While a reply streams in, a last line that is so far only the start of a field name.
    private static let fieldStart = js(#"^\s{0,3}(?:\*\*)?F(?:O(?:R(?:_(?:U(?:S(?:E(?:R(?:_[A-Z0-9_]*)?)?)?)?)?)?)?)?\z"#)
    private static let briefField = js(#"FOR_USER_BRIEF(?![A-Za-z0-9_])"#)

    /// A line of Walnut's own tags (the turn-end marker, the tasks line): others read them, so kept.
    private static let walnutTag = js(#"^\s{0,3}</?walnut-"#)
    private static let tagName = js(#"<(walnut-[a-z0-9-]+)"#)
    private static let ruleLine = js(#"^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*\z"#)
    /// A line that is only an opening or closing tag of Walnut's.
    private static let walnutWrapper = js(#"^\s{0,3}</?walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*>\s*\z"#)
    private static let selfClosing = js(#"/>\s*\z"#)
    /// While a reply streams in, a last line that is so far a tag of Walnut's still coming in (no ">" yet).
    private static let tagSoFar = js(#"^\s{0,3}</?(?:w(?:a(?:l(?:n(?:u(?:t(?:-[^>\n]*)?)?)?)?)?)?)?\z"#)
    private static let fence = js(#"^\s{0,3}(`{3,}|~{3,})([^\n\r\x{2028}\x{2029}]*)\z"#)
    private static let indentedCode = js(#"^(?: {4}|\t)"#)

    /// The tags whose starts another hold takes while a reply streams in (`TimelineTurnMarker`,
    /// `MessageAboutTag`): a start of one of them is left to that hold.
    private static let heldElsewhere = [TimelineTurnMarker.tag, TimelineTurnMarker.legacyTag]
    private static let aboutStart = "<\(MessageAboutTag.name)"
    /// A tasks line on a line of its own (MessageAboutTag): every screen takes it off.
    static let aboutOnlyLine = js(#"^\s{0,3}<walnut-about\s+tasks="[^"]*"\s*/>\s*\z"#)

    /// The text without Walnut's internal lines. `streaming`: a last line that is only the start of a
    /// field name or of a tag of Walnut's is held back, so it never flashes up. A reply's thread card
    /// lines (`CardTagLines`) go before and after the report, as on the server: either may stand last.
    /// `listHidden`: the switch of a retired experiment (threads_list_hidden), which hid an agent's own
    /// thread list; it changes nothing now.
    static func strip(_ text: String, streaming: Bool = false, listHidden: Bool) -> String {
        CardTagLines.strip(stripReport(CardTagLines.strip(text, streaming: streaming), streaming: streaming), streaming: streaming)
    }

    // The mark of an answer said before more work (the server's src/lib/answer-tag.ts), in every form agents write it.
    private static let answerOpens = js(#"^\s{0,3}<walnut-answer(?![A-Za-z0-9_-])[^>\n]*>"#)
    private static let answerAtStart = js(#"^(\s{0,3})(?:</?walnut-answer(?![A-Za-z0-9_-])[^>\n]*>\s*)+"#)
    /// A closing tag anywhere on a line, but for one in backticks: that is someone writing about it.
    private static let answerCloses = js(#"(?<!`)</walnut-answer\s*>"#)

    /// The line without any tag of the mark.
    static func cutAnswerTags(_ line: String) -> String {
        let rest = replaceFirst(answerAtStart, in: line, with: "$1")
        return answerCloses.stringByReplacingMatches(in: rest, range: NSRange(location: 0, length: (rest as NSString).length), withTemplate: "")
    }

    /// The text without the mark of an answer; the words it stands with stay.
    private static func cutAnswerMarks(_ text: String, streaming: Bool) -> String {
        guard has(text, "<walnut-answer") else { return text }
        let all = lines(text)
        let code = codeLines(all)
        guard all.indices.contains(where: { !code[$0] && test(answerOpens, all[$0]) }) else { return text }
        let kept = all.indices.compactMap { i -> String? in
            if code[i] { return all[i] }
            let cut = cutAnswerTags(streaming && i == all.count - 1 ? cutClosingSoFar(all[i]) : all[i])
            return cut != all[i] && trimmed(cut).isEmpty ? nil : cut
        }
        return trimmedEnd(kept.joined(separator: "\n"))
    }

    /// The line, still coming in, without a closing tag that is not whole yet.
    private static func cutClosingSoFar(_ line: String) -> String {
        guard let at = line.lastIndex(of: "<"), "</walnut-answer>".hasPrefix(String(line[at...])) else { return line }
        return String(line[..<at])
    }

    private static func stripReport(_ written: String, streaming: Bool) -> String {
        let text = cutAnswerMarks(written, streaming: streaming)
        guard has(text, "FOR_USER_") || has(text, "[v") || has(text, "walnut-") || (streaming && tailMayHold(text)) else { return text }
        let all = lines(text)
        let code = codeLines(all)
        let out = all.indices.map { code[$0] ? all[$0] : replaceFirst(versionTag, in: all[$0], with: "$1") }
        // Each line without its "\r", read once (every rule below reads them many times).
        let bares = out.map(bare)
        let isField = { (i: Int) -> Bool in !code[i] && test(field, bares[i]) }
        let blank = { (i: Int) -> Bool in trimmed(bares[i]).isEmpty }
        // Nothing but blank lines once the version tags are cut (a reply that was only tags): nothing shows.
        guard let first = out.indices.first(where: { !blank($0) }) else { return "" }
        // A text that opens with the report: the answer to Walnut's own question, left whole.
        if isField(first) { return out.joined(separator: "\n") }
        let last = out.count - 1
        let aboutAt = aboutTagLines(bares, code)
        // A tag line around some words goes wherever it stands; the words it holds stay.
        let wrapperAt = out.indices.map { !code[$0] && isWrapper(bares[$0]) }
        // The report is read as the lines will stand: past blank lines, a tasks line (every screen takes it
        // off) and a wrapper, so a second read, without them, reads it the same.
        let gone = { (i: Int) -> Bool in blank(i) || aboutAt[i] || wrapperAt[i] }
        // A list item or an indented line carries a field's value on when nothing but such lines stand between them.
        let carriesField = { (i: Int) -> Bool in
            var j = i - 1
            while j >= first {
                defer { j -= 1 }
                if gone(j) { continue }
                if isField(j) { return true }
                if (code[j] && !test(indentedCode, bares[j])) || !test(continuation, bares[j]) { return false }
            }
            return false
        }
        // The report's start: the earliest line from which, to the end, nothing but the report follows.
        // From the Brief's field on, everything is the Brief, whatever came after it.
        let briefAt = out.indices.first(where: { $0 > first && isField($0) && test(briefField, bares[$0]) }) ?? -1
        var start = briefAt
        var i = briefAt < 0 ? last : briefAt - 1
        while i >= first {
            defer { i -= 1 }
            let line = bares[i]
            if gone(i) || test(walnutTag, line) { continue }
            if isField(i) { start = i; continue }
            // A rule between two parts of the report is the report's too.
            if start >= 0 && !code[i] && test(ruleLine, line) { continue }
            // While it streams in, the next field's name as far as it has come ("F", "FOR"): part of the report.
            // So is a tag line of Walnut's as far as it has come ("<walnut-ab", "</"): it stays out until whole.
            if streaming, i == last, !code[i], test(fieldStart, line) || test(tagSoFar, line) { continue }
            // A value carried on, indented four spaces deep too (that is not code inside the report).
            if (!code[i] || test(indentedCode, line)) && test(continuation, line) && carriesField(i) { continue }
            // The session's own words: the report, if any, started after them.
            break
        }
        // While it streams in, the last line when it is a tag still coming in.
        var end = last
        while end > first && blank(end) { end -= 1 }
        let held = streaming && !code[end] && tagComing(bares[end]) ? end : -1
        // Walnut's own self-closing tags after the report stay (the turn marker). A bare `<walnut-` (no name
        // yet) is no tag anyone reads. A tag line in code stays only as code: with the report gone, its
        // fence may be gone too.
        let keepTag = { (i: Int) -> Bool in
            aboutAt[i] || (!code[i] && test(walnutTag, bares[i]) && test(tagName, bares[i]))
        }
        var kept = out.indices.filter { !wrapperAt[$0] && $0 != held && (start < 0 || $0 < start || keepTag($0)) }.map { out[$0] }
        if streaming, kept.count > 1, let tail = kept.last, test(fieldStart, bare(tail)), trimmed(tail).utf16.count >= 4 {
            kept.removeLast()
        }
        let joined = kept.joined(separator: "\n")
        return joined == text ? text : trimmedEnd(joined)
    }

    /// While a reply streams in, whether its last line that is not blank may be held back: the start of a
    /// field name or of a tag. It runs on every delta, so it reads that line alone.
    private static func tailMayHold(_ text: String) -> Bool {
        let ns = text as NSString
        var end = ns.length
        while end > 0, trimmed(ns.substring(with: NSRange(location: end - 1, length: 1))).isEmpty { end -= 1 }
        let cut = ns.range(of: "\n", options: [.literal, .backwards], range: NSRange(location: 0, length: end)).location
        let from = cut == NSNotFound ? 0 : cut + 1
        let tail = ns.substring(with: NSRange(location: from, length: end - from))
        return test(fieldStart, tail) || test(tagSoFar, tail)
    }

    /// While a reply streams in, a last line that is a tag of Walnut's still coming in that no other hold takes.
    private static func tagComing(_ line: String) -> Bool {
        let t = trimmed(line)
        return test(tagSoFar, line) && !heldElsewhere.contains { $0.hasPrefix(t) }
            && !(t.utf16.count >= 2 && (aboutStart.hasPrefix(t) || t.hasPrefix(aboutStart)))
    }

    /// An opening or closing tag line of Walnut's around some words, never a self-closing one. The server
    /// keeps the tags a web client reads back (`CLIENT_READ_TAGS`); the phone reads none of them.
    private static func isWrapper(_ line: String) -> Bool { test(walnutWrapper, line) && !test(selfClosing, line) }

    /// Which lines are code, by index (the server's `codeLinesOf`): a fence line, a line inside a fence
    /// (it closes on a fence of its mark, at least as long, with no info string), or an indented line.
    static func codeLines(_ all: [String]) -> [Bool] {
        var open: String?
        return all.map { raw in
            let line = bare(raw)
            if case let (mark, rest)? = fenceParts(line) {
                if open == nil { open = mark } else if let current = open, mark.first == current.first,
                    mark.utf16.count >= current.utf16.count, trimmed(rest).isEmpty { open = nil }
                return true
            }
            return open != nil || test(indentedCode, line)
        }
    }

    /// The fence's mark and what follows it.
    private static func fenceParts(_ line: String) -> (String, String)? {
        let ns = line as NSString
        guard let m = fence.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (ns.substring(with: m.range(at: 1)), ns.substring(with: m.range(at: 2)))
    }

    static func replaceFirst(_ re: NSRegularExpression, in s: String, with template: String) -> String {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return s }
        return ns.replacingCharacters(in: m.range, with: re.replacementString(for: m, in: s, offset: 0, template: template))
    }
}
