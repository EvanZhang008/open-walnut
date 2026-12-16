import Foundation

/// Experiment threads_list_hidden: an agent's own list of thread ids and states never shows in a
/// reply. Port of the server's `src/lib/thread-list-lines.ts` (`isThreadListLine`, `hideListLines`,
/// `listLineSoFar`, `listLineWords`), run by `InternalLines.strip(_:streaming:listHidden:)` on the
/// lines a reply shows; both run `tests/fixtures/internal-lines/list-hidden-cases.json`
/// (`ThreadListHiddenCasesTests` here, `tests/lib/thread-list-hidden.test.ts` there). The rule and
/// its reasons are written out there once.
///
/// In short: a list LINE (a thread's id first, or a short title with the id in brackets and a
/// colon; its state; then fields after a `|` or a middle dot) goes wherever it stands outside code,
/// with a heading right over a run of them and a made-up wrapper tag around them, and the blank
/// lines around it fold into one. It stays when it holds proof no other line keeps, when a lead-in
/// introduces it, or when the reply has no words of its own besides it, and then it reads as words
/// (`listLineWords`: its mark, title and sentence, never the id, a state word, a separator or a
/// `known`); a line with no words beyond its id and state goes even then. While a reply streams in,
/// its last line waits while it may still become a list line, so a raw id never flashes.
///
/// The phone keeps no live hold of its own (the server's reply-language-live.ts holds the stream it
/// sends), and draws no chat cards, so the server's hold, card piece (`pool`, `keptAsWords`) and Stop
/// rules are not ported here.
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
    private static let titleOpen = L.js(#"\s*[(\x{FF08}]\z"#)
    /// The separators between a list line's fields: a `|`, or a middle dot with a space on a side.
    private static let fieldSeparator = L.js(#"\s*\|\s*|\s+\x{00B7}\s*|\s*\x{00B7}\s+"#)
    /// The one right after the state, cut first.
    private static let firstSeparator = L.js(#"^\s*[|\x{00B7}]\s*"#)
    /// A title written in quotes or brackets right after an id-first line's id.
    private static let titleAfterID = L.js(#""([^"\n]{0,160})"|\x{201C}([^\x{201D}\n]{0,160})\x{201D}|\x{300C}([^\x{300D}\n]{0,160})\x{300D}|\x{FF08}([^\x{FF09}\n]{0,160})\x{FF09}|\(([^)\n]{0,160})\)"#)
    /// A field that is a title (`title Seed order`).
    private static let titleField = L.js(#"^title\s+(\S[^\n]*)\z"#, [.caseInsensitive])
    /// A field he never reads: whether the thread was known before (`known`, `unknown`, `new?`).
    private static let knownField = L.js(#"^(?:(?:un)?known|new)\??\z"#, [.caseInsensitive])
    /// A last field still coming in that may become a title field.
    private static let titleFieldSoFar = L.js(#"^t(?:i(?:t(?:l(?:e(?:\s[^\n]*)?)?)?)?)?\z"#)
    /// While it streams in, after the id: closing marks, then a title in brackets or quotes not closed yet.
    private static let afterIDSoFar = L.js(#"^[`*"\x{300D}\x{FF09})\x{201D}]*\s*["\x{201C}\x{300C}\x{FF08}(][^"\x{201D}\x{300D}\x{FF09})\n]{0,160}\z"#)
    /// While it streams in, after a title-first id: its closing bracket and a colon, as far as they came.
    private static let titleCloseSoFar = L.js(#"^(?:[)\x{FF09}][`*]*\s*[:\x{FF1A}]?\s*[`*]*\s*)?\z"#)
    /// A lead-in over a list he asked for, colon or not ("Sure, here they are", "Here is where they stand.").
    private static let listLeadIn = L.js(
        #"(?<![A-Za-z])(?:here(?:'s|\x{2019}s| is| are)|here (?:they|it|that|those|these) (?:are|is)|where (?:they|things|each|it|everything) stands?)(?![A-Za-z])"#,
        [.caseInsensitive])
    /// An old question tag on a line of its own: no words of the reply's (JS `\d` is `[0-9]`).
    private static let questionTagLine = L.js(#"^\s*(?:\*\*|__)?\[Q\s?[0-9]{1,5}\](?:\*\*|__)?[ \t]*:?[ \t]*\z"#)
    /// Proof in a list line, relative paths too (`src/lib/x.ts:42`, `./notes/plan.md`).
    private static let listEvidence = L.js(P.evidenceSource
        + #"|(?<![A-Za-z0-9._~/:@-])(?:\.\.?/[A-Za-z0-9._@-]+(?:/[A-Za-z0-9._@-]+)*|[A-Za-z0-9_@-][A-Za-z0-9._@-]*(?:/[A-Za-z0-9._@-]+)*/[A-Za-z0-9_@-]+\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9]))"#)
    /// The state words (`ThreadLinePatterns.threadState`), lowercase: for a state still coming in,
    /// and a field that is only one (the server's `STATE_WORDS`).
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

    /// A kept list line as he reads it (the server's `listLineWords`): its list mark, its title if it
    /// has one, and its sentence. Never the id, a state word, a `|` or middle dot between fields, or a
    /// `known`/`unknown`/`new`. "" for a line with no words beyond its id and state: it goes. `open`:
    /// the line still streams in, so its last field waits while it may still grow into one of those.
    /// Only for a line `isThreadListLine` says is one.
    static func listLineWords(_ line: String, open: Bool = false) -> String { listLineCut(line, open: open).words }

    /// A kept list line read once (the server's `listLineCut`): its words, and what it loses for them
    /// (`lost`: its id, its state and every field he never reads, as one thread list line,
    /// `th-...: waiting | known`), so the hidden lines show the line once as words and once as what
    /// Walnut took. A field still streaming in that waits is neither.
    static func listLineCut(_ line: String, open: Bool = false) -> (words: String, lost: String) {
        guard let m = firstMatch(P.threadID, line) else { return (line, "") }
        let id = ns(line).substring(with: m.range)
        let before = ns(line).substring(to: m.range.location)
        let rest = ns(line).substring(from: NSMaxRange(m.range))
        let mark = ns(line).substring(to: L.matchLength(listMark, line))
        var title = ""
        let after: String
        if L.test(P.idFirst, before) {
            let sep = ns(rest).substring(to: L.matchLength(P.threadAfterID, rest))
            if let t = firstMatch(titleAfterID, sep) {
                let group = (1..<t.numberOfRanges).map { t.range(at: $0) }.first { $0.location != NSNotFound }
                title = group.map { L.trimmed(ns(sep).substring(with: $0)) } ?? ""
            }
            after = ns(rest).substring(from: ns(sep).length)
        } else {
            title = L.trimmed(L.replaceFirst(titleOpen, in: ns(before).substring(from: ns(mark).length), with: ""))
            after = ns(rest).substring(from: firstMatch(P.titleIDClose, rest).map { NSMaxRange($0.range) } ?? 0)
        }
        let state = firstMatch(P.threadState, after)
        let tail = state.map { ns(after).substring(from: NSMaxRange($0.range)) } ?? after
        var fields = split(L.replaceFirst(firstSeparator, in: tail, with: ""), on: fieldSeparator).map(L.trimmed)
        if open, let last = fields.last, mayStillHide(last) { fields.removeLast() }
        var said: [String] = []
        var dropped: [String] = state.map { [ns(after).substring(with: $0.range)] } ?? []
        for field in fields where !field.isEmpty {
            if L.test(knownField, field) || stateWords.contains(field.lowercased()) { dropped.append(field); continue }
            if let named = firstMatch(titleField, field), title.isEmpty {
                title = L.trimmed(ns(field).substring(with: named.range(at: 1)))
            } else {
                said.append(field)
            }
        }
        let lost = L.trimmedEnd("\(id): \(dropped.joined(separator: " | "))")
        let words = said.joined(separator: "; ")
        if words.isEmpty { return (title.isEmpty ? "" : mark + title, lost) }
        return (mark + (title.isEmpty ? words : "\(title): \(words)"), lost)
    }

    /// A last field still streaming in that may yet grow into one he never reads as written: nothing
    /// yet, a state word or `known`/`unknown` as far as it has come, or a title field.
    private static func mayStillHide(_ field: String) -> Bool {
        let f = field.lowercased()
        return f.isEmpty || L.test(titleFieldSoFar, f) || (["known?", "unknown?", "new?"] + stateWords).contains { $0.hasPrefix(f) }
    }

    /// While a reply streams in, a last line that may still become a list line: a list mark alone, an
    /// id as far as it has come, or an id with its state and no field after it yet.
    static func listLineSoFar(_ line: String) -> Bool { waitsFrom(line) >= 0 }

    /// Where a last line that may still become a list line starts to wait: 0 for the whole line, the
    /// bracket that may open its id for a title-first line, -1 for a line that shows. UTF-16 offsets,
    /// as the server's. The title before the bracket shows only under a lead-in (`hide`).
    private static func waitsFrom(_ line: String) -> Int {
        if L.test(P.tableOrQuote, line) || L.test(P.threadTagLine, line) { return -1 }
        guard let m = firstMatch(P.threadID, line) else {
            // A title and its bracket, then the id as far as it has come (none yet included).
            if L.test(P.titleFirst, line) { return ns(line).length - 1 }
            if let end = firstMatch(P.idSoFarEnd, line), L.test(P.titleFirst, ns(line).substring(to: end.range.location)) {
                return end.range.location - 1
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
            from = m.range.location - 1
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

    /// Which of a reply's lines are list lines, a heading over them and a made-up wrapper around them,
    /// and whether a lead-in introduces line `i` (the server's `shapeOf`): the nearest line above it,
    /// past blank lines, list lines, a heading over them, a rule, tags of Walnut's and a made-up
    /// wrapper, is a lead-in. `asList`: a line read as a list line (a last line still coming in).
    private struct Shape {
        let list: [Bool]
        let blank: [Bool]
        let headingOver: [Bool]
        let wrapper: [Bool]
        /// The next line that is not blank, for every line (`count` for none).
        let next: [Int]
        let introduced: [Bool]

        /// Which lines are list lines (`asList` read as one): the cheap first step, so a reply with
        /// none skips the rest.
        static func listOf(_ bares: [String], code: [Bool], asList: Int = -1) -> [Bool] {
            bares.indices.map { $0 == asList || (!($0 < code.count && code[$0]) && ThreadListLines.isThreadListLine(bares[$0])) }
        }

        init(_ head: [String], code: [Bool], list: [Bool]) {
            let bares = head.map(L.bare)
            let n = head.count
            let isCode = { (i: Int) -> Bool in i < code.count && code[i] }
            let blank = head.map { L.trimmed($0).isEmpty }
            var next = [Int](repeating: n, count: n)
            var seen = n
            for i in (0..<n).reversed() { next[i] = seen; if !blank[i] { seen = i } }
            let headingOver = (0..<n).map { !isCode($0) && L.test(P.threadHeading, bares[$0]) && next[$0] < n && list[next[$0]] }
            let wrapper = ThreadListLines.madeUpWrappers(bares, isCode, list, blank)
            let passOver = (0..<n).map { j in
                list[j] || wrapper[j] || blank[j] || headingOver[j]
                    || (!isCode(j) && (L.test(P.ruleLine, bares[j]) || L.test(P.walnutTag, bares[j])))
            }
            // One pass down: the nearest line above each that no pass-over skips. Only a list line's is
            // ever read, and each such line is tested once.
            var introduced = [Bool](repeating: false, count: n)
            var nearest = -1
            var nearestLeadIn: Bool?
            for i in 0..<n {
                if list[i], nearest >= 0 {
                    if nearestLeadIn == nil { nearestLeadIn = !isCode(nearest) && ThreadListLines.isLeadIn(bares[nearest]) }
                    introduced[i] = nearestLeadIn == true
                }
                if !passOver[i] { nearest = i; nearestLeadIn = nil }
            }
            self.list = list
            self.blank = blank
            self.headingOver = headingOver
            self.wrapper = wrapper
            self.next = next
            self.introduced = introduced
        }
    }

    /// With the switch on, the list lines of the lines a reply shows (`code`: which are code, by index;
    /// `holdAt`: while it streams in, the index of its last line, which waits while it may still become
    /// a list line, -1 for none; `streaming`: it streams in). The server's `hideListLines`: the lines
    /// that show, and how many list lines it took out (`removed`).
    static func hide(_ all: [String], code: [Bool], holdAt: Int, streaming: Bool) -> (lines: [String], removed: Int) {
        let b = L.bare
        let isCode = { (i: Int) -> Bool in i < code.count && code[i] }
        let hold = holdAt >= 0 && holdAt < all.count && !isCode(holdAt) ? b(all[holdAt]) : nil
        var from = hold.map(waitsFrom) ?? -1
        // A title-first line (its title so far, or up to the bracket of its id) shows while it comes in
        // only under a lead-in: a list line no lead-in introduces goes or waits whole.
        if let hold, from != 0, L.test(P.titleItemSoFar, from > 0 ? ns(hold).substring(to: from) : hold) {
            let upTo = Array(all[...holdAt])
            let asList = Shape.listOf(upTo.map(b), code: code, asList: holdAt)
            if !Shape(upTo, code: code, list: asList).introduced[holdAt] { from = 0 }
        }
        let head = from < 0 ? all : from == 0 ? Array(all[..<holdAt]) : Array(all[..<holdAt]) + [ns(all[holdAt]).substring(to: from)]
        let bares = head.map(b)
        let list = Shape.listOf(bares, code: code)
        if !list.contains(true) { return (streaming ? withoutWrapperSoFar(head, isCode) : head, 0) }
        let shape = Shape(head, code: code, list: list)
        // Words of the reply's own: a line that is no list line, heading, rule, tag of Walnut's, made-up
        // wrapper around the list or lead-in.
        let own = head.indices.contains { i in
            if list[i] || shape.wrapper[i] || shape.blank[i] { return false }
            if isCode(i) { return true }
            let line = bares[i]
            return !L.test(P.threadHeading, line) && !L.test(P.ruleLine, line) && !L.test(P.walnutTag, line) && !isLeadIn(line)
        }
        let introduced = head.indices.map { list[$0] && shape.introduced[$0] }
        if !own && streaming, var wait = head.indices.first(where: { list[$0] && !introduced[$0] }) {
            // While it streams in, a list no lead-in introduces may still get words of the reply's own
            // after it, and then it goes: it waits, with the heading over it, and nothing of it shows.
            while wait > 0 && (shape.blank[wait - 1] || shape.headingOver[wait - 1] || shape.wrapper[wait - 1]) { wait -= 1 }
            return (Array(head[..<wait]), 0)
        }
        // The reply's only words, or proof a list line holds that no other line keeps: that line stays,
        // as words. An empty proof is in every text, as JS `includes` reads it.
        let elsewhere = head.indices.filter { !list[$0] }.map { head[$0] }.joined(separator: "\n") as NSString
        let keep = head.indices.map { i in
            list[i] && (!own || introduced[i] || listEvidenceIn(bares[i]).contains {
                !$0.isEmpty && elsewhere.range(of: $0, options: .literal).location == NSNotFound
            })
        }
        // A kept line as he reads it; while it streams in, its last line's last field waits.
        let open = streaming && from < 0 && holdAt == all.count - 1
        let words = head.indices.map { keep[$0] ? listLineWords(bares[$0], open: open && $0 == holdAt) : "" }
        let gone = { (i: Int) -> Bool in list[i] && words[i].isEmpty }
        // A heading goes when the run of list lines under it goes whole.
        let headingGoes = { (i: Int) -> Bool in
            guard shape.headingOver[i] else { return false }
            var j = shape.next[i]
            while j < head.count && (list[j] || shape.blank[j]) {
                if !words[j].isEmpty { return false }
                j += 1
            }
            return true
        }
        var lines: [String] = []
        var at: [Int] = []
        var gap = false
        var removed = 0
        for (i, l) in head.enumerated() {
            if gone(i) || headingGoes(i) || shape.wrapper[i] {
                if gone(i) && !keep[i] { removed += 1 }
                gap = true
                continue
            }
            let isBlank = shape.blank[i]
            // The blank lines around what went fold into one, and none is left at the start.
            if isBlank && gap && (lines.last.map { L.trimmed($0).isEmpty } ?? true) { continue }
            if !isBlank { gap = false }
            lines.append(keep[i] ? words[i] : l)
            at.append(i)
        }
        let shown = withoutEmptiedWrappers(lines, at, gone)
        return (streaming ? withoutWrapperSoFar(shown.lines, { isCode(shown.at[$0]) }) : shown.lines, removed)
    }

    /// While it streams in, `lines` without a made-up wrapper (or a tag as far as it has come) at their
    /// end: it may open a list that goes with it. It shows once a line of the reply's own follows.
    private static func withoutWrapperSoFar(_ lines: [String], _ isCode: (Int) -> Bool) -> [String] {
        let blank = { (k: Int) -> Bool in L.trimmed(lines[k]).isEmpty }
        var end = lines.count
        while end > 0 && blank(end - 1) { end -= 1 }
        var cut = end
        func waits(_ k: Int) -> Bool {
            let line = L.bare(lines[k])
            return !isCode(k) && ((L.test(P.madeUpWrapper, line) && !L.test(P.closingTag, line)) || L.test(P.tagStartSoFar, line))
        }
        while cut > 0 && (blank(cut - 1) || waits(cut - 1)) { cut -= 1 }
        while cut < end && blank(cut) { cut += 1 }
        return cut < end ? Array(lines[..<cut]) : lines
    }

    /// Which lines are such a wrapper around list lines: an opening one with a list line below it, a
    /// closing one with a list line above it, past blank lines, headings and other such tags. A
    /// closing tag goes or stays with its opening one.
    private static func madeUpWrappers(_ lines: [String], _ isCode: (Int) -> Bool, _ list: [Bool], _ blank: [Bool]) -> [Bool] {
        let tag = lines.indices.map { !isCode($0) && L.test(P.madeUpWrapper, lines[$0]) }
        func reaches(_ i: Int, _ step: Int) -> Bool {
            var j = i + step
            while j >= 0 && j < lines.count {
                if list[j] { return true }
                if isCode(j) || !(tag[j] || blank[j] || L.test(P.threadHeading, lines[j])) { return false }
                j += step
            }
            return false
        }
        var goes = lines.indices.map { tag[$0] && reaches($0, L.test(P.closingTag, lines[$0]) ? -1 : 1) }
        for (i, at) in P.wrapperPairs(lines, { tag[$0] }).enumerated() where at >= 0 { goes[i] = goes[at] }
        return goes
    }

    /// `lines` (each from line `at[k]` of the reply) without a wrapper tag pair of Walnut's the hide
    /// left with nothing between it, and a blank line after it the fold no longer needs. A pair that
    /// held nothing before the hide stays. `at` comes back with the lines.
    private static func withoutEmptiedWrappers(_ input: [String], _ from: [Int], _ gone: (Int) -> Bool) -> (lines: [String], at: [Int]) {
        var lines = input
        var at = from
        let blank = { (l: String) -> Bool in L.trimmed(l).isEmpty }
        var k = 0
        while k < lines.count {
            defer { k += 1 }
            let line = L.bare(lines[k])
            if !P.isWrapperOpen(line) { continue }
            var m = k + 1
            while m < lines.count && blank(lines[m]) { m += 1 }
            let close = m < lines.count ? L.bare(lines[m]) : ""
            if !L.test(P.closingTag, close) || P.wrapperName(close) != P.wrapperName(line) { continue }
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
        return (lines, at)
    }

    /// JavaScript's `split` on a pattern that never matches empty.
    private static func split(_ s: String, on re: NSRegularExpression) -> [String] {
        var parts: [String] = []
        var from = 0
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns(s).length)) {
            parts.append(ns(s).substring(with: NSRange(location: from, length: m.range.location - from)))
            from = NSMaxRange(m.range)
        }
        parts.append(ns(s).substring(from: from))
        return parts
    }

    private static func ns(_ s: String) -> NSString { s as NSString }

    private static func firstMatch(_ re: NSRegularExpression, _ s: String) -> NSTextCheckingResult? {
        re.firstMatch(in: s, range: NSRange(location: 0, length: ns(s).length))
    }
}
