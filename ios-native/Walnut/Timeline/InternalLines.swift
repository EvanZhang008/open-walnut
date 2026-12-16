import Foundation

/// Lines of Walnut's own formats that a reply never shows. Port of the server's
/// `src/lib/internal-lines.ts` (`stripInternalLines`), case for case: both run the
/// cases in `tests/fixtures/internal-lines/cases.json` (`InternalLinesTests` here,
/// `tests/lib/internal-lines.test.ts` there), so the two never drift apart. The rules
/// and their incidents are written out there once.
///
/// The status report a side question asks (FOR_USER_STATE, ...), an old version tag in
/// front of a line ("[v16908844] ") and the status question's thread lines
/// ("th-...: answered · ...") at the END of a reply go; the server's history parse
/// leaves them out of every saved row, and a reply still streaming has not been through
/// it, so the timeline drops them itself (`TimelineTurnMarker.stripLive`). Precision
/// first: a thread block goes only when it is strictly the reply's end and nothing of
/// it is the answer, proof or an ask of his.
///
/// It reads text as the server's JavaScript does: lines split on "\n" alone, `\s` and
/// `trim()` take JavaScript's whitespace (`js`, `trimmed`), digits are `[0-9]`, word
/// ends are written out, and lengths count UTF-16 units.
enum InternalLines {
    private typealias P = ThreadLinePatterns
    // `\z`, not `$`: ICU's `$` also matches before a final line break.
    /// A line of the report: a FOR_USER_ field name (any, "FOR_USER_THREAD t1:" too),
    /// optionally bold, then a colon (a full-width one too), or the bare name alone.
    static let field = js(#"^\s{0,3}(?:\*\*)?FOR_USER_[A-Z][A-Z0-9_]*(?:\*\*)?(?:(?:\s+[^\s:\x{FF1A}]{1,40})?\s*(?:\*\*)?[:\x{FF1A}]|\s*\z)"#)
    /// The version tag a versioned block put before each of its lines until 2026-11-19: one or several,
    /// then a space or the line's end (a card line taken off first can leave a tag alone; the server's `VERSION_TAG`).
    private static let versionTag = js(#"^(\s{0,3})(?:\[v[0-9a-f]{8}\]\s*)*\[v[0-9a-f]{8}\](?:\s+|\z)"#)
    static let continuation = js(#"^(?:\s+\S|\s{0,3}(?:[-*+]|[0-9]+[.)])\s)"#)
    /// While a reply streams in, a last line that is so far only the start of a field name.
    private static let fieldStart = js(#"^\s{0,3}(?:\*\*)?F(?:O(?:R(?:_(?:U(?:S(?:E(?:R(?:_[A-Z0-9_]*)?)?)?)?)?)?)?)?\z"#)
    private static let briefField = js(#"FOR_USER_BRIEF(?![A-Za-z0-9_])"#)

    static let tagName = js(#"<(walnut-[a-z0-9-]+)"#, [.caseInsensitive])
    /// While a reply streams in, a last line that is so far a tag of Walnut's still coming in (no ">" yet).
    private static let tagSoFar = js(#"^\s{0,3}</?(?:w(?:a(?:l(?:n(?:u(?:t(?:-[^>\n]*)?)?)?)?)?)?)?\z"#, [.caseInsensitive])
    /// While a reply streams in, a text that may end with that heading (its lines still to come).
    private static let streamingHeadingEnd = js(#"(?:threads?|status(?:es)?|updates?|\x{7EBF}\x{7A0B}|\x{72B6}\x{6001})[^A-Za-z0-9_]*\z"#, [.caseInsensitive])
    /// A list item naming a thread, an optional title in brackets, then a colon, whatever its state
    /// words say: a thread's line only in a block that is plainly one (a heading, a tag of Walnut's
    /// around it, or a line with a known state word in it).
    private static let threadItem = js(
        #"^\s{0,3}(?:[-*+]|[0-9]+[.)])\s+(?:\*\*)?`?th-[0-9a-f]{6,32}`?(?:\*\*)?\s*(?:(?:\x{FF08}[^\x{FF09}\n]{0,160}\x{FF09}|\([^)\n]{0,160}\)|\x{300C}[^\x{300D}\n]{0,160}\x{300D}|\x{3010}[^\x{3011}\n]{0,160}\x{3011}|\[[^\]\n]{0,160}\])\s*)?(?:\*\*)?\s*[:\x{FF1A}]"#)
    private static let listItem = js(#"^\s*(?:[-*+]|[0-9]+[.)])\s"#)
    private static let leadingSpace = js(#"^\s*"#)
    /// Where a sentence ends inside a line: U+3002, U+FF01, U+FF1F anywhere; ".", "!" or "?" only before a space or the
    /// line's end (never the dots of "1.0.267.0" or "x.test.ts:242", nor a "?" in a URL), closing marks
    /// after it included.
    private static let sentenceEnd = js(#"(?:[\x{3002}\x{FF01}\x{FF1F}]+|[.!?]+(?=[)"'\x{201D}\x{300D}\x{FF09}*_`]*(?:\s|\z)))[)"'\x{201D}\x{300D}\x{FF09}*_`]*"#)
    /// A line that waits on him: its state is needs or new, or its words ask him (a decision, a review,
    /// a question, news to answer), once the words saying he is not needed are taken out.
    private static let askingState = js(#"^(?:needs|new)\z"#, [.caseInsensitive])
    private static let tagState = js(#"(?<![A-Za-z0-9_-])state=["']?([A-Za-z]+)"#)
    private static let asks = js(#"\x{7B49}\x{4F60}(?:\x{51B3}\x{5B9A}|\x{5B9A}|\x{5BA1}|\x{9009}|\x{70B9}\x{5934}|\x{56DE}|\x{6279}|\x{786E}\x{8BA4}|\x{770B})|\x{8981}\x{4F60}(?:\x{70B9}\x{5934}|\x{51B3}\x{5B9A}|\x{5B9A}|\x{786E}\x{8BA4}|\x{5BA1}|\x{9009}|\x{6279}\x{51C6}|\x{56DE})|\x{9700}\x{8981}\x{4F60}(?:\x{56DE}|\x{51B3}\x{5B9A}|\x{786E}\x{8BA4}|\x{5BA1}|\x{9009}|\x{6279}\x{51C6}|\x{70B9}\x{5934}|\x{770B}|\x{5904}\x{7406})|\x{8BF7}\x{56DE}\x{6211}|\x{8BF7}\x{4F60}(?:\x{5B9A}|\x{9009}|\x{786E}\x{8BA4}|\x{51B3}\x{5B9A}|\x{56DE})|\x{4F60}\x{6765}\x{5B9A}|\x{7531}\x{4F60}(?:\x{5B9A}|\x{51B3}\x{5B9A})|(?<![A-Za-z])(?:your call|up to you|wait(?:s|ing)? (?:on|for) your?|needs? (?:you|your (?:decision|review|approval|answer|ok|yes|input))|for your (?:review|approval|decision|answer|ok|yes))(?![A-Za-z])|[?\x{FF1F}]"#, [.caseInsensitive])
    private static let notAsking = js(#"\x{4E0D}\x{9700}\x{8981}\x{4F60}|\x{4E0D}\x{7528}\x{4F60}|\x{65E0}\x{9700}\x{4F60}|\x{4E0D}\x{7B49}\x{4F60}|no need for you|nothing (?:for|from) you|not waiting (?:on|for) you"#, [.caseInsensitive])
    private static let headingLead = js(#"^\s{0,3}(?:#{1,4}\s*)?\**\s*"#)
    private static let headingTrail = js(#"\s*[:\x{FF1A}]?\**\s*\z"#)
    private static let spaces = js(#"\s+"#)
    private static let ruleSoFar = js(#"^\s{0,3}-{2,}\s*\z"#)
    private static let fence = js(#"^\s{0,3}(`{3,}|~{3,})([^\n\r\x{2028}\x{2029}]*)\z"#)
    static let indentedCode = js(#"^(?: {4}|\t)"#)
    private static let trailingSpace = js(#"\s+\z"#)
    private static let streamingTail = js(#"[Ft<]\S*\z"#)

    /// The headings sessions wrote over thread lines, lowercase, for a heading still coming in ("Thre").
    private static let headings = ["thread status", "thread statuses", "thread updates", "threads", "open threads",
                                   "\u{5404} thread \u{7684}\u{72B6}\u{6001}", "\u{5404} thread \u{72B6}\u{6001}",
                                   "\u{5404}\u{7EBF}\u{7A0B}\u{72B6}\u{6001}", "\u{7EBF}\u{7A0B}\u{72B6}\u{6001}",
                                   "\u{672C}\u{8F6E}\u{53D8}\u{4E86}\u{7684}\u{7EBF}\u{7A0B}"]
    /// The tags whose starts another hold takes while a reply streams in (`TimelineTurnMarker`,
    /// `MessageAboutTag`): a start of one of them is left to that hold.
    private static let heldElsewhere = [TimelineTurnMarker.tag, TimelineTurnMarker.legacyTag]
    private static let aboutStart = "<\(MessageAboutTag.name)"
    /// A tasks line on a line of its own (MessageAboutTag): every screen takes it off.
    static let aboutOnlyLine = js(#"^\s{0,3}<walnut-about\s+tasks="[^"]*"\s*/>\s*\z"#)

    /// True when the line is a thread's line of the status question (outside code: the caller
    /// tracks fences): a thread's id, then its state word, with at most a title and separators
    /// between them, or a short title, the id in brackets, a colon and the state; or a line of a
    /// Walnut tag that names a thread. Never a table row, a quote, or prose that names a thread.
    static func isThreadStatusLine(_ line: String) -> Bool { threadStateOf(line) != nil }

    /// A thread's line's state word (a tag's state attribute, "" for a tag without one); nil for no thread line.
    private static func threadStateOf(_ line: String) -> String? {
        let ns = line as NSString
        guard let m = P.threadID.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)),
              !test(P.tableOrQuote, line) else { return nil }
        if test(P.threadTagLine, line) { return firstGroup(tagState, line) ?? "" }
        let before = ns.substring(to: m.range.location)
        let rest = ns.substring(from: NSMaxRange(m.range))
        let after: String
        if test(P.idFirst, before) {
            after = (rest as NSString).substring(from: matchLength(P.threadAfterID, rest))
        } else {
            guard test(P.titleFirst, before), let close = P.titleIDClose.firstMatch(in: rest, range: NSRange(location: 0, length: (rest as NSString).length))
            else { return nil }
            after = (rest as NSString).substring(from: NSMaxRange(close.range))
        }
        guard let state = P.threadState.firstMatch(in: after, range: NSRange(location: 0, length: (after as NSString).length)) else { return nil }
        return (after as NSString).substring(with: state.range)
    }

    /// A line that waits on him (`asks`): its words, without the proof in them (a "?" of a URL).
    private static func asksHim(_ line: String) -> Bool {
        if let state = threadStateOf(line), test(askingState, state) { return true }
        var words = line
        for re in [P.evidence, notAsking] {
            words = re.stringByReplacingMatches(in: words, range: NSRange(location: 0, length: (words as NSString).length), withTemplate: " ")
        }
        return test(asks, words)
    }

    /// How many sentences the words before a thread block hold: two lines or more count as two; in
    /// one line, its sentence ends, and one more for words after the last end (a lead-in ending in a
    /// colon, "Here is where they stand:", is one sentence).
    static func sentenceCount(_ lines: [String]) -> Int {
        if lines.count != 1 { return lines.isEmpty ? 0 : 2 }
        let line = trimmed(lines[0])
        let ns = line as NSString
        let ends = sentenceEnd.matches(in: line, range: NSRange(location: 0, length: ns.length))
        let after = ends.last.map { NSMaxRange($0.range) } ?? 0
        return ends.count + (trimmed(ns.substring(from: after)).isEmpty ? 0 : 1)
    }

    /// The text without Walnut's internal lines. `streaming`: a last line that is only the start of a
    /// field name, a thread's line, its heading or a tag of Walnut's around them is held back, so it
    /// never flashes up. A reply's thread card lines (`CardTagLines`) go before and after the
    /// report, as on the server: either may stand last. `listHidden` (experiment threads_list_hidden,
    /// `ThreadListLines`): an agent's own thread list goes too; off, the rule above byte for byte.
    /// `keptBlockWrappers` (the server's StripOptions of the same name): `.drop`, when a thread block
    /// stays (the keep rules below), the wrapper tag lines around it (a `<walnut-...>` open or close
    /// tag on a line of its own, one a session made up) go all the same; the text every screen draws
    /// a reply from (`TimelineTurnMarker`, the server's stripTurnMarker) drops them. Kept, the tag
    /// started a raw HTML block on the web and the block's lines read as one paragraph. The shared
    /// cases keep the default, `.keep`.
    static func strip(_ text: String, streaming: Bool = false, listHidden: Bool, keptBlockWrappers: KeptBlockWrappers = .keep) -> String {
        CardTagLines.strip(stripReport(CardTagLines.strip(text, streaming: streaming), streaming: streaming, listHidden: listHidden, wrappers: keptBlockWrappers), streaming: streaming)
    }

    /// What becomes of the wrapper tag lines around a thread block that stays (`strip`).
    enum KeptBlockWrappers { case keep, drop }

    private static func stripReport(_ text: String, streaming: Bool, listHidden: Bool, wrappers: KeptBlockWrappers) -> String {
        // With the list hidden, while it streams in, a last line that is a tag as far as it has come
        // (`<`, `</thread-sta`) is read as not there yet: it never shows, and the lines above it read as
        // they will once it is whole. A tag typed inside code is code: it shows as it comes.
        if listHidden && streaming {
            let ns = text as NSString
            let cut = ns.range(of: "\n", options: [.literal, .backwards]).location
            let tail = cut == NSNotFound ? text : ns.substring(from: cut + 1)
            if test(P.tagStartSoFar, tail), !(codeLines(lines(text)).last ?? false) {
                return cut == NSNotFound ? "" : stripReport(ns.substring(to: cut + 1), streaming: streaming, listHidden: listHidden, wrappers: wrappers)
            }
        }
        // With the list hidden, a last line that may still become a list line ("1", "- Thread", "- Rain barrel") waits too.
        let tail = bare(lastLine(text))
        guard has(text, "FOR_USER_") || has(text, "[v") || has(text, "th-") || (wrappers == .drop && has(text, "</"))
            || (streaming && (tailMayHold(text) || (listHidden && (ThreadListLines.listLineSoFar(tail) || test(P.titleItemSoFar, tail)))))
        else { return text }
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
        // The lines of a tag of Walnut's that names a thread, to its closing tag (one that spans lines).
        var inThreadTag = [Bool](repeating: false, count: out.count)
        var closing: String?
        for i in out.indices {
            let line = bares[i]
            if closing == nil, !code[i], test(P.threadTagLine, line) {
                let name = firstGroup(tagName, line) ?? ""
                if !has(line, "</\(name)>") && !test(P.selfClosing, line) { closing = "</\(name)>" }
                inThreadTag[i] = true
            } else if let close = closing {
                inThreadTag[i] = true
                if has(line, close) { closing = nil }
            }
        }
        let strict = out.indices.map { !code[$0] && (inThreadTag[$0] || isThreadStatusLine(bares[$0])) }
        let item = out.indices.map { !code[$0] && test(threadItem, bares[$0]) }
        // While it streams in, the last line as far as it has come (its id, not yet its state).
        var end = last
        while end > first && blank(end) { end -= 1 }
        let soFar = streaming && end >= 0 && end >= first && !code[end] && threadLineSoFar(bares[end])
        let indent = { (i: Int) -> Int in matchLength(leadingSpace, bares[i]) }
        // With `wrappers` .drop, the pairs of wrapper tag lines that go whatever the report is: found
        // first, so the report's scan reads past them as it reads past Walnut's own tags. So does a pair
        // of tags a session made up around thread lines (`<thread-status>`). An opening line with no
        // closing one stays.
        var pairGone = Set<Int>()
        if wrappers == .drop {
            let inBlock = { (i: Int) -> Bool in !code[i] && (strict[i] || item[i] || ThreadListLines.isThreadListLine(bares[i])) }
            let tagAt = { (i: Int) -> Bool in
                let l = bares[i]
                return i >= first && i <= last && !code[i] && !inThreadTag[i] && (isWrapper(l) || isMadeUpWrapper(l))
            }
            for (i, at) in P.wrapperPairs(bares, tagAt).enumerated() where at >= 0 {
                if isWrapper(bares[i]) || (at + 1..<i).contains(where: inBlock) { pairGone.insert(at); pairGone.insert(i) }
            }
        }
        // The line above, past blank lines, a tasks line (every screen takes it off) and a wrapper pair
        // that goes: the rules below read the lines as they will stand, so a second read reads them the same.
        let aboutAt = aboutTagLines(bares, code)
        let gone = { (j: Int) -> Bool in blank(j) || aboutAt[j] || pairGone.contains(j) }
        let above = { (i: Int) -> Int in
            var j = i - 1
            while j >= 0 && gone(j) { j -= 1 }
            return j
        }
        // For a field's value, also past a wrapper line of Walnut's in drop mode.
        let aboveValue = { (i: Int) -> Int in
            var j = i - 1
            while j >= 0 && (gone(j) || (!code[j] && wrappers == .drop && isWrapper(bares[j]))) { j -= 1 }
            return j
        }
        // A list item or an indented line carries a field's value on when nothing but such lines stand
        // between it and the field: a thread's line ends that (what follows one is not a field's value).
        let carriesField = { (i: Int) -> Bool in
            var j = aboveValue(i)
            while j >= 0 {
                let l = bares[j]
                if isField(j) { return true }
                if strict[j] || item[j] || (code[j] && !test(indentedCode, l)) || !test(continuation, l) { return false }
                j = aboveValue(j)
            }
            return false
        }
        // From the Brief's field on, everything is the Brief, whatever came after it: read as the report's
        // end before anything looks for a block above it.
        let briefAt = out.indices.first(where: { $0 > first && isField($0) && test(briefField, bares[$0]) }) ?? -1
        // A line carries a thread's list item on only when it is indented deeper than the item.
        let carriesThread = { (i: Int, isBlock: (Int) -> Bool) -> Bool in
            let own = indent(i)
            if own == 0 { return false }
            var j = above(i)
            while j >= 0 {
                if indent(j) < own { return isBlock(j) && test(listItem, bares[j]) }
                j = above(j)
            }
            return false
        }
        let wrappedFrom = { (start: Int) -> Bool in
            (max(start, 0)..<out.count).contains { i in
                let l = bares[i]
                // While it streams in, a tag still coming in may be such a tag.
                return !code[i] && (inThreadTag[i] || isWrapper(l) || (streaming && i == end && tagComing(l)))
            }
        }
        /// The report's start: the earliest line from which, to the end, nothing but the report follows.
        /// `isBlock`: which lines count as thread lines (nil: the report's fields alone). With thread
        /// lines, their heading, a rule above them and a wrapper tag go too.
        func reportStart(_ isBlock: ((Int) -> Bool)?) -> (start: Int, threads: Bool, heading: Bool) {
            let withThreads = isBlock != nil
            let inBlock = isBlock ?? { _ in false }
            var start = -1
            var threads = false
            var heading = false
            var i = last
            while i >= first && i >= 0 {
                defer { i -= 1 }
                let line = bares[i]
                if briefAt > first && i >= briefAt { start = i; continue }
                if trimmed(line).isEmpty || pairGone.contains(i) || aboutAt[i] { continue }
                if inBlock(i) { start = i; threads = true; continue }
                // A heading over thread lines below it is part of the block (the one at its top is added below).
                if threads && !code[i] && test(P.threadHeading, line) { heading = true; continue }
                if test(P.walnutTag, line) { continue }
                // A rule between parts of the report (a field above it, a thread block below) is the report's too.
                if start >= 0 && !code[i] && test(P.ruleLine, line) { continue }
                if isField(i) { start = i; continue }
                // While it streams in, a thread's line as far as it has come.
                if withThreads && soFar && i == end { continue }
                // While it streams in, the next field's name as far as it has come ("F", "FOR"): part of the report.
                // So is a tag line of Walnut's as far as it has come ("<walnut-ab", "</"): it stays out until whole.
                if streaming, i == last, !code[i], test(fieldStart, line) || test(tagSoFar, line) { continue }
                // A value carried on, indented four spaces deep too (that is not code inside the report).
                if (!code[i] || test(indentedCode, line)) && test(continuation, line)
                    && (carriesField(i) || (withThreads && carriesThread(i, inBlock))) { continue }
                // The session's own words: the report, if any, started after them.
                break
            }
            if !withThreads { return (start, threads, heading) }
            // While it streams in: a last line that may still become a thread's line, a heading over
            // thread lines that have not come yet, or a tag of Walnut's that may wrap them, stays out
            // until they show what they are. So does the first item under a thread heading while its
            // title comes in before its id ("- title (").
            let tail = end >= 0 && end >= first ? bares[end] : ""
            let up = end >= 0 ? above(end) : -1
            let underHeading = up >= 0 && up >= first && !code[up] && test(P.threadHeading, bares[up])
                && test(listItem, tail) && !test(P.threadID, tail) && tail.utf16.count <= 90
            if streaming, start < 0, end >= 0, end >= first, !code[end],
               soFar || test(P.threadHeading, tail) || headingSoFar(tail) || tagComing(tail) || P.isWrapperOpen(tail) || underHeading {
                start = end
                threads = true
            }
            if !threads { return (start, threads, heading) }
            var top = false
            var k = above(start)
            while k >= 0 && k >= first {
                let line = bares[k]
                if code[k] { break }
                if isWrapper(line) { start = k; k = above(k); continue }
                if !top && test(P.threadHeading, line) { start = k; top = true; heading = true; k = above(k); continue }
                if test(P.ruleLine, line) { start = k }
                break
            }
            return (start, threads, heading)
        }
        // Items whose state is said in free words count only in a block that is plainly one.
        var block = reportStart { strict[$0] || item[$0] }
        if block.threads && !block.heading && !wrappedFrom(block.start)
            && !(block.start..<out.count).contains(where: { strict[$0] }) {
            block = reportStart { strict[$0] }
        }
        var start = block.start
        var threads = block.threads
        // The wrapper tag lines of a block that stays, when they go too (`wrappers` .drop).
        var wrapperGone = Set<Int>()
        if threads {
            // With the list hidden, a made-up wrapper over the block is no words either.
            let words = (0..<start).filter { j in
                let l = bares[j]
                return !trimmed(l).isEmpty && !aboutAt[j] && !test(P.walnutTag, l) && !(listHidden && test(P.madeUpWrapper, l))
            }.map { bares[$0] }
            let lead = words.last ?? ""
            let keptTags = (start..<out.count).map { bares[$0] }.enumerated()
                .filter { aboutAt[start + $0.offset] || (test(P.walnutTag, $0.element) && !inThreadTag[start + $0.offset] && !isWrapper($0.element)) }
                .map { $0.element }
            let shown = (Array(out[..<start]) + keptTags).joined(separator: "\n")
            // The list is the answer itself: the whole reply, after one sentence outside a made-up tag, or after a lead-in.
            let isTheAnswer = words.isEmpty || (!wrappedFrom(start)
                && (test(P.endsWithColon, lead) || test(P.leadIn, lead) || sentenceCount(words) <= 1))
            // The tail of a longer list: the list stays whole.
            let up = above(start)
            let tailOfList = up >= 0 && !code[up] && test(listItem, bares[start]) && test(continuation, bares[up])
            // Proof in it the reply keeps nowhere else, or a line that waits on him.
            // Only the lines that stay if the block stays: the report's fields after it (and the Brief) go
            // either way, so what they hold decides nothing (a second pass, without them, decides the same).
            let goesAnyway = reportStart(nil).start
            let blockLines = (start..<(goesAnyway > start ? goesAnyway : out.count)).map { bares[$0] }
            let keeps = evidenceIn(blockLines).contains { !has(shown, $0) } || blockLines.contains(where: asksHim)
            // They stay then, and only the report's field lines after them go.
            // With `wrappers` .drop, the wrapper tag lines around them go too.
            if isTheAnswer || tailOfList || keeps {
                if wrappers == .drop {
                    for i in start..<out.count where !code[i] && !inThreadTag[i] && isWrapper(bares[i]) { wrapperGone.insert(i) }
                }
                let fieldsOnly = reportStart(nil)
                start = fieldsOnly.start
                threads = fieldsOnly.threads
            }
        }
        // With `wrappers` .drop, a wrapper pair anywhere goes too (pairGone, found above).
        wrapperGone.formUnion(pairGone)
        if briefAt > first, start < 0 || briefAt < start { start = briefAt }
        // Walnut's own self-closing tags after the report stay (the turn marker); a wrapper or a
        // thread's tag goes with the thread lines it holds. While it streams in, a tag still coming in
        // after them waits until it shows whether it is one. A bare `<walnut-` (no name yet) is no tag
        // anyone reads: it goes with the report.
        let keepTag = { (i: Int) -> Bool in
            let l = bares[i]
            // A tag line in code stays only as code: with the report gone, its fence may be gone too.
            return aboutAt[i] || (!code[i] && test(P.walnutTag, l) && test(tagName, l)
                && (!threads || (!inThreadTag[i] && !isWrapper(l) && !(streaming && i == end && tagComing(l)))))
        }
        // What shows before the report: a kept block's wrapper tag lines out first (`wrappers` .drop), so
        // the list rule below reads the lines he would read (their indexes in `out`: shownAt; nil when none went).
        let before = start < 0 ? out.count : start
        let shownAt: [Int]? = wrapperGone.isEmpty ? nil : (0..<before).filter { !wrapperGone.contains($0) }
        let shownLines = shownAt.map { $0.map { out[$0] } } ?? Array(out[..<before])
        // threads_list_hidden: the list lines of what shows go; while it streams in, its last line waits
        // while it may still become a list line (the end is in what shows).
        let holdAt = streaming && end >= 0 && end >= first && end < before ? (shownAt.map { $0.firstIndex(of: end) ?? -1 } ?? end) : -1
        let list = !listHidden ? nil : ThreadListLines.hide(shownLines, code: shownAt.map { $0.map { code[$0] } } ?? code,
            holdAt: holdAt, streaming: streaming)
        // The list rule takes thread lines off what shows after the report was found: report fields it
        // leaves at the end go too, in this read.
        let head = list.map { $0.removed > 0 ? withoutTrailingFields($0.lines) : $0.lines } ?? shownLines
        var kept = start < 0 ? head : head + (start..<out.count).filter { !wrapperGone.contains($0) && keepTag($0) }.map { out[$0] }
        if streaming, kept.count > 1, let tail = kept.last, test(fieldStart, bare(tail)), trimmed(tail).utf16.count >= 4 {
            kept.removeLast()
        }
        let joined = kept.joined(separator: "\n")
        return joined == text ? text : replaceFirst(trailingSpace, in: joined, with: "")
    }

    /// How much of a streaming reply's end the tail check reads (the server's `STREAMING_TAIL_WINDOW`).
    static let streamingTailWindow = 4096
    private static let wordCharacter = js(#"[A-Za-z0-9_]"#)

    /// While a reply streams in, whether its last line that is not blank may still be held back (the
    /// server's `streamingTailMayHold`). It runs on every delta, so it reads only the reply's end; the
    /// whole text only when the window may not hold what a test needs: a last line longer than the
    /// window, or a window with no ASCII word character.
    private static func tailMayHold(_ whole: String) -> Bool {
        let ns = whole as NSString
        let end = ns.length > streamingTailWindow ? ns.substring(from: ns.length - streamingTailWindow) : whole
        let short = (end as NSString).length < ns.length
        let text = short && (!has(replaceFirst(trailingSpace, in: end, with: ""), "\n") || !test(wordCharacter, end)) ? whole : end
        let said = replaceFirst(trailingSpace, in: text, with: "")
        let tail = lines(said).last ?? ""
        return test(streamingTail, text) || test(streamingHeadingEnd, text) || threadLineSoFar(tail)
            || headingSoFar(tail) || (test(listItem, tail) && has(said, "\n"))
    }

    /// While a reply streams in, a last line that may still become a thread's line (its id is in, its state not yet).
    private static func threadLineSoFar(_ line: String) -> Bool {
        if test(P.tableOrQuote, line) { return false }
        let ns = line as NSString
        let all = NSRange(location: 0, length: ns.length)
        if let m = P.threadID.firstMatch(in: line, range: all) ?? P.idSoFarEnd.firstMatch(in: line, range: all),
           ns.length - m.range.location < 200 {
            let before = ns.substring(to: m.range.location)
            if test(P.idFirst, before) || test(P.titleFirst, before) { return true }
        }
        return !trimmed(line).isEmpty && test(P.threadIDSoFar, line)
    }

    /// While a reply streams in, a last line that is so far the start of one of the headings, or of a rule above them.
    private static func headingSoFar(_ line: String) -> Bool {
        let lead = replaceFirst(headingLead, in: line, with: "")
        let core = replaceFirst(headingTrail, in: lead, with: "")
        let ns = core as NSString
        let t = spaces.stringByReplacingMatches(in: core, range: NSRange(location: 0, length: ns.length), withTemplate: " ").lowercased()
        return (!t.isEmpty && headings.contains { $0.hasPrefix(t) }) || test(ruleSoFar, line)
    }

    /// While a reply streams in, a last line that is a tag of Walnut's still coming in that no other hold takes.
    private static func tagComing(_ line: String) -> Bool {
        let t = trimmed(line)
        return test(tagSoFar, line) && !heldElsewhere.contains { $0.hasPrefix(t) }
            && !(t.utf16.count >= 2 && (aboutStart.hasPrefix(t) || t.hasPrefix(aboutStart)))
    }

    /// A wrapper tag line of Walnut's (opening or closing, never self-closing).
    static func isWrapper(_ line: String) -> Bool { test(P.walnutWrapper, line) && !test(P.selfClosing, line) }
    /// A wrapper tag line a session made up (`<thread-status>`), never self-closing.
    private static func isMadeUpWrapper(_ line: String) -> Bool { test(P.madeUpWrapper, line) && !test(P.selfClosing, line) }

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

    /// The URLs and paths in some lines, without the sentence mark a line may end them with.
    private static func evidenceIn(_ lines: [String]) -> [String] {
        lines.flatMap { line -> [String] in
            let ns = line as NSString
            return P.evidence.matches(in: line, range: NSRange(location: 0, length: ns.length))
                .map { replaceFirst(P.evidenceTail, in: ns.substring(with: $0.range), with: "") }
        }
    }

    /// The fence's mark and what follows it.
    private static func fenceParts(_ line: String) -> (String, String)? {
        let ns = line as NSString
        guard let m = fence.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (ns.substring(with: m.range(at: 1)), ns.substring(with: m.range(at: 2)))
    }

    /// The text after its last "\n" (`slice(lastIndexOf('\n') + 1)`), without splitting the rest.
    private static func lastLine(_ s: String) -> String {
        let ns = s as NSString
        let at = ns.range(of: "\n", options: [.literal, .backwards]).location
        return at == NSNotFound ? s : ns.substring(from: at + 1)
    }

    /// The first capture group of the first match.
    private static func firstGroup(_ re: NSRegularExpression, _ s: String) -> String? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)),
              m.range(at: 1).location != NSNotFound else { return nil }
        return ns.substring(with: m.range(at: 1))
    }

    static func replaceFirst(_ re: NSRegularExpression, in s: String, with template: String) -> String {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return s }
        return ns.replacingCharacters(in: m.range, with: re.replacementString(for: m, in: s, offset: 0, template: template))
    }
}
