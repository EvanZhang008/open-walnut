import Foundation

/// Experiment threads_list_hidden: an agent's own list of thread ids and states never shows in a
/// reply. Port of the server's `src/lib/thread-list-lines.ts` (`isThreadListLine`, `hideListLines`,
/// `listLineSoFar`, `withoutId`), run by `InternalLines.strip(_:streaming:listHidden:)` on the lines
/// a reply shows; both run `tests/fixtures/internal-lines/list-hidden-cases.json`
/// (`ThreadListHiddenCasesTests` here, `tests/lib/thread-list-hidden.test.ts` there). The rule and
/// its reasons are written out there once.
///
/// In short: a list LINE (a thread's id first, or a short title with the id in brackets and a
/// colon; its state; then fields after a `|` or a middle dot) goes wherever it stands outside code,
/// with a heading right over a run of them, and the blank lines around it fold into one. It stays,
/// without its id, when it holds proof no other line keeps, when a lead-in introduces it, or when
/// the reply has no words of its own besides it. While a reply streams in, its last line waits
/// while it may still become a list line, so a raw id never flashes.
///
/// The phone keeps no live hold of its own (the server's reply-language-live.ts holds the stream it
/// sends), and draws no chat cards, so the server's hold and card rules are not ported here.
enum ThreadListLines {
    /// The switch (src/core/experimental.ts). No global holds it: a caller reads it where it reads
    /// its other settings (`ServerClientSettings.listHidden`) and passes it down, to the layout as
    /// `TimelineInput.listHidden`, so a flip lays the chat out again.
    static let experimentID = "threads_list_hidden"

    private typealias L = InternalLines
    private typealias P = ThreadLinePatterns
    private static let trailingSpace = L.js(#"\s+\z"#)
    // `\z`, not `$`: ICU's `$` also matches before a final line break.
    private static let listFields = L.js(#"^\s*[|\x{00B7}]"#)
    private static let listMark = L.js(#"^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?"#)
    private static let unknownFields = L.js(#"(?:\s*[|\x{00B7}]\s*unknown)+\s*\z"#, [.caseInsensitive])
    private static let titleOpen = L.js(#"\s*[(\x{FF08}]\z"#)
    /// While it streams in, after the id: closing marks, then a title in brackets or quotes not closed yet.
    private static let afterIDSoFar = L.js(#"^[`*"\x{300D}\x{FF09})\x{201D}]*\s*["\x{201C}\x{300C}\x{FF08}(][^"\x{201D}\x{300D}\x{FF09})\n]{0,160}\z"#)
    /// While it streams in, after a title-first id: its closing bracket and a colon, as far as they came.
    private static let titleCloseSoFar = L.js(#"^(?:[)\x{FF09}][`*]*\s*[:\x{FF1A}]?\s*[`*]*\s*)?\z"#)
    /// A list item's mark: a title-first line without one may be prose, so only its id waits.
    private static let marked = L.js(#"^\s{0,3}(?:[-*+]|[0-9]+[.)])\s"#)
    /// A lead-in over a list he asked for, colon or not ("Sure, here they are", "Here is where they stand.").
    private static let listLeadIn = L.js(
        #"(?<![A-Za-z])(?:here(?:'s|\x{2019}s| is| are)|here (?:they|it|that|those|these) (?:are|is)|where (?:they|things|each|it|everything) stands?)(?![A-Za-z])"#,
        [.caseInsensitive])
    /// An old question tag on a line of its own: no words of the reply's (JS `\d` is `[0-9]`).
    private static let questionTagLine = L.js(#"^\s*(?:\*\*|__)?\[Q\s?[0-9]{1,5}\](?:\*\*|__)?[ \t]*:?[ \t]*\z"#)
    /// Proof in a list line, relative paths too (`src/lib/x.ts:42`, `./notes/plan.md`).
    private static let listEvidence = L.js(P.evidenceSource
        + #"|(?<![A-Za-z0-9._~/:@-])(?:\.\.?/[A-Za-z0-9._@-]+(?:/[A-Za-z0-9._@-]+)*|[A-Za-z0-9_@-][A-Za-z0-9._@-]*(?:/[A-Za-z0-9._@-]+)*/[A-Za-z0-9_@-]+\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9]))"#)
    private static let wrapperName = L.js(#"^\s{0,3}</?(walnut-[a-z0-9-]+)"#, [.caseInsensitive])
    /// The state words (`ThreadLinePatterns.threadState`), lowercase, for a state still coming in.
    private static let stateWords = ["working", "waiting", "answered", "done", "needs", "pending", "new", "closed",
                                     "\u{5904}\u{7406}\u{4E2D}", "\u{8FDB}\u{884C}\u{4E2D}", "\u{7B49}\u{5F85}\u{4E2D}",
                                     "\u{5DF2}\u{56DE}\u{7B54}", "\u{7B49}\u{4F60}\u{51B3}\u{5B9A}", "\u{7B49}\u{4F60}\u{5B9A}",
                                     "\u{5DF2}\u{5B8C}\u{6210}", "\u{5B8C}\u{6210}", "\u{5DF2}\u{5173}\u{95ED}"]

    /// A line of an agent's own thread list: a thread's id first (or a short title, the id in
    /// brackets and a colon), its state, then fields after a `|` or a middle dot. Never inside inline code.
    static func isThreadListLine(_ line: String) -> Bool {
        guard let after = afterIDOf(line), let state = firstMatch(P.threadState, after) else { return false }
        return L.test(listFields, ns(after).substring(from: NSMaxRange(state.range)))
    }

    /// The words after a list line's id (its title and separators off); nil for no such line.
    private static func afterIDOf(_ line: String) -> String? {
        guard let m = firstMatch(P.threadID, line), !L.test(P.tableOrQuote, line), !L.test(P.threadTagLine, line) else { return nil }
        let before = ns(line).substring(to: m.range.location)
        let rest = ns(line).substring(from: NSMaxRange(m.range))
        // An id inside inline code that runs on past it is code: the format written as an example.
        let tick = ns(rest).range(of: "`").location
        if (before.utf16.filter { $0 == 0x60 }.count) % 2 == 1 && tick != NSNotFound && tick > 0 { return nil }
        if L.test(P.idFirst, before) { return ns(rest).substring(from: L.matchLength(P.threadAfterID, rest)) }
        guard L.test(P.titleFirst, before), let close = firstMatch(P.titleIDClose, rest) else { return nil }
        return ns(rest).substring(from: NSMaxRange(close.range))
    }

    /// A list line as he may read it: its list mark (and a title written before the id), then its
    /// state and fields, without the id or a trailing `| unknown`.
    static func withoutID(_ line: String) -> String {
        guard let m = firstMatch(P.threadID, line) else { return line }
        let before = ns(line).substring(to: m.range.location)
        let rest = ns(line).substring(from: NSMaxRange(m.range))
        if !L.test(P.idFirst, before) {
            let close = firstMatch(P.titleIDClose, rest).map { NSMaxRange($0.range) } ?? 0
            return L.replaceFirst(titleOpen, in: before, with: "") + ": "
                + L.replaceFirst(unknownFields, in: ns(rest).substring(from: close), with: "")
        }
        let mark = ns(line).substring(to: L.matchLength(listMark, line))
        return mark + L.replaceFirst(unknownFields, in: ns(rest).substring(from: L.matchLength(P.threadAfterID, rest)), with: "")
    }

    /// While a reply streams in, a last line that may still become a list line: a list mark alone, an
    /// id as far as it has come, or an id with its state and no field after it yet.
    static func listLineSoFar(_ line: String) -> Bool { waitsFrom(line) >= 0 }

    /// Where a last line that may still become a list line starts to wait: 0 for the whole line, the
    /// id's start for a title-first line with no list mark (a sentence ending `(` is never taken
    /// back), -1 for a line that shows. UTF-16 offsets, as the server's.
    private static func waitsFrom(_ line: String) -> Int {
        if L.test(P.tableOrQuote, line) || L.test(P.threadTagLine, line) { return -1 }
        let titleAt = { (at: Int) -> Int in L.test(marked, line) ? 0 : at }
        guard let m = firstMatch(P.threadID, line) else {
            if let end = firstMatch(P.idSoFarEnd, line), L.test(P.titleFirst, ns(line).substring(to: end.range.location)) {
                return titleAt(end.range.location)
            }
            return !L.trimmed(line).isEmpty && L.test(P.listIDSoFar, line) ? 0 : -1
        }
        let before = ns(line).substring(to: m.range.location)
        let rest = ns(line).substring(from: NSMaxRange(m.range))
        let after: String
        var from = 0
        if L.test(P.idFirst, before) {
            if L.test(afterIDSoFar, rest) { return 0 }
            after = ns(rest).substring(from: L.matchLength(P.threadAfterID, rest))
        } else {
            if !L.test(P.titleFirst, before) { return -1 }
            from = titleAt(m.range.location)
            if L.test(titleCloseSoFar, rest) { return from }
            guard let close = firstMatch(P.titleIDClose, rest) else { return -1 }
            after = ns(rest).substring(from: NSMaxRange(close.range))
        }
        let t = L.replaceFirst(trailingSpace, in: after, with: "").lowercased()
        if t.isEmpty || stateWords.contains(where: { $0.hasPrefix(t) }) { return from }
        guard let state = firstMatch(P.threadState, after) else { return -1 }
        return L.trimmed(ns(after).substring(from: NSMaxRange(state.range))).isEmpty ? from : -1
    }

    /// A lead-in: an old question tag line, or (no thread heading) a colon at its end, a lead-in's words
    /// (`ThreadLinePatterns.leadIn`) or the ways replies say one (`listLeadIn`).
    private static func isLeadIn(_ line: String) -> Bool {
        L.test(questionTagLine, line) || (!L.test(P.threadHeading, line)
            && (L.test(P.endsWithColon, line) || L.test(P.leadIn, line) || L.test(listLeadIn, line)))
    }

    private static func listEvidenceIn(_ line: String) -> [String] {
        listEvidence.matches(in: line, range: NSRange(location: 0, length: ns(line).length))
            .map { L.replaceFirst(P.evidenceTail, in: ns(line).substring(with: $0.range), with: "") }
    }

    /// With the switch on, the list lines of the lines a reply shows (`code`: which are code, by index;
    /// `holdAt`: while it streams in, the index of its last line, which waits while it may still become
    /// a list line, -1 for none; `streaming`: it streams in). The server's `hideListLines`.
    static func hide(_ all: [String], code: [Bool], holdAt: Int, streaming: Bool) -> [String] {
        let b = L.bare
        let blank = { (l: String) -> Bool in L.trimmed(l).isEmpty }
        let from = holdAt >= 0 && holdAt < all.count && !code[holdAt] ? waitsFrom(b(all[holdAt])) : -1
        let head = from < 0 ? all : from == 0 ? Array(all[..<holdAt]) : Array(all[..<holdAt]) + [ns(all[holdAt]).substring(to: from)]
        let list = head.indices.map { !code[$0] && isThreadListLine(b(head[$0])) }
        if !list.contains(true) { return head }
        // Each line's facts, read once (outside code only: a code line is none of them).
        let blankAt = head.map(blank)
        let bares = head.map(b)
        let heading = head.indices.map { !code[$0] && L.test(P.threadHeading, bares[$0]) }
        let ruleOrTag = head.indices.map { !code[$0] && (L.test(P.ruleLine, bares[$0]) || L.test(P.walnutTag, bares[$0])) }
        let leadIn = head.indices.map { !code[$0] && !list[$0] && !blankAt[$0] && isLeadIn(bares[$0]) }
        // The next line that is not blank, for every line (one pass up).
        var nextAt = [Int](repeating: head.count, count: head.count)
        var seen = head.count
        for i in head.indices.reversed() { nextAt[i] = seen; if !blankAt[i] { seen = i } }
        let headingOver = { (i: Int) -> Bool in heading[i] && nextAt[i] < head.count && list[nextAt[i]] }
        // Words of the reply's own: a line that is no list line, heading, rule, tag of Walnut's or lead-in.
        let own = head.indices.contains { i in
            !list[i] && !blankAt[i] && (code[i] || (!heading[i] && !ruleOrTag[i] && !leadIn[i]))
        }
        // A run of list lines a lead-in introduces (the nearest line above it, past blank lines, a heading
        // over it, a rule and tags of Walnut's) is a list he asked for: it stays, without its ids.
        let passOver = { (j: Int) -> Bool in list[j] || blankAt[j] || headingOver(j) || ruleOrTag[j] }
        // One pass down: the nearest line above that no pass-over skips, carried line to line.
        var introduced = [Bool](repeating: false, count: head.count)
        var nearest = -1
        for i in head.indices {
            if list[i] { introduced[i] = nearest >= 0 && leadIn[nearest] }
            if !passOver(i) { nearest = i }
        }
        if !own {
            // While it streams in, a list no lead-in introduces may still get words of the reply's own
            // after it, and then it goes: it waits, with the heading over it.
            if streaming, var wait = head.indices.first(where: { list[$0] && !introduced[$0] }) {
                while wait > 0 && (blankAt[wait - 1] || headingOver(wait - 1)) { wait -= 1 }
                return Array(head[..<wait])
            }
            return head.indices.map { list[$0] ? withoutID(head[$0]) : head[$0] }
        }
        // Proof a list line holds that no other line keeps: that line stays, without its id. An empty
        // proof is in every text, as JS `includes` reads it.
        let elsewhere = head.indices.filter { !list[$0] }.map { head[$0] }.joined(separator: "\n") as NSString
        let keep = head.indices.map { i in
            list[i] && (introduced[i] || listEvidenceIn(bares[i]).contains {
                !$0.isEmpty && elsewhere.range(of: $0, options: .literal).location == NSNotFound
            })
        }
        let gone = { (i: Int) -> Bool in list[i] && !keep[i] }
        // A heading goes when the run of list lines under it goes whole.
        let headingGoes = { (i: Int) -> Bool in
            guard headingOver(i) else { return false }
            var j = nextAt[i]
            while j < head.count && (list[j] || blankAt[j]) {
                if keep[j] { return false }
                j += 1
            }
            return true
        }
        var lines: [String] = []
        var at: [Int] = []
        var gap = false
        for (i, l) in head.enumerated() {
            if gone(i) || headingGoes(i) { gap = true; continue }
            let isBlank = blankAt[i]
            // The blank lines around what went fold into one, and none is left at the start.
            if isBlank && gap && (lines.last.map(blank) ?? true) { continue }
            if !isBlank { gap = false }
            lines.append(keep[i] ? withoutID(l) : l)
            at.append(i)
        }
        return withoutEmptiedWrappers(lines, at, gone)
    }

    /// `lines` (each from line `at[k]` of the reply) without a wrapper tag pair of Walnut's the hide
    /// left with nothing between it, and a blank line after it the fold no longer needs. A pair that
    /// held nothing before the hide stays.
    private static func withoutEmptiedWrappers(_ input: [String], _ from: [Int], _ gone: (Int) -> Bool) -> [String] {
        var lines = input
        var at = from
        let blank = { (l: String) -> Bool in L.trimmed(l).isEmpty }
        let name = { (l: String) -> String? in
            guard let m = firstMatch(wrapperName, l), m.range(at: 1).location != NSNotFound else { return nil }
            return ns(l).substring(with: m.range(at: 1)).lowercased()
        }
        var k = 0
        while k < lines.count {
            defer { k += 1 }
            let line = L.bare(lines[k])
            if !P.isWrapperOpen(line) { continue }
            var m = k + 1
            while m < lines.count && blank(lines[m]) { m += 1 }
            let close = m < lines.count ? L.bare(lines[m]) : ""
            if !L.test(P.closingTag, close) || name(close) != name(line) { continue }
            var emptied = false
            var i = at[k] + 1
            while i < at[m] && !emptied { emptied = gone(i); i += 1 }
            if !emptied { continue }
            let blankAround = (k == 0 || blank(lines[k - 1])) && m + 1 < lines.count && blank(lines[m + 1])
            let n = m - k + 1 + (blankAround ? 1 : 0)
            lines.removeSubrange(k..<(k + n))
            at.removeSubrange(k..<(k + n))
            // An outer pair may be left empty now: it is looked at again.
            k = max(-1, k - 2)
        }
        return lines
    }

    private static func ns(_ s: String) -> NSString { s as NSString }

    private static func firstMatch(_ re: NSRegularExpression, _ s: String) -> NSTextCheckingResult? {
        re.firstMatch(in: s, range: NSRange(location: 0, length: ns(s).length))
    }
}
