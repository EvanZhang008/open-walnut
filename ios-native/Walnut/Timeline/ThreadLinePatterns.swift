import Foundation

/// The patterns of a thread's line in a reply, shared by the strip of Walnut's lines
/// (`InternalLines`) and the thread list hide (`ThreadListLines`, experiment threads_list_hidden):
/// one copy both read. Port of the server's `src/lib/thread-line-patterns.ts`, written as
/// `InternalLines.js` reads them (JavaScript's `\s`, `[0-9]` for digits, word ends written out,
/// `\z` for the server's `$`: ICU's `$` also matches before a final line break).
enum ThreadLinePatterns {
    /// A line of Walnut's own tags (the turn-end marker, the tasks line): others read them, so kept.
    static let walnutTag = InternalLines.js(#"^\s{0,3}</?walnut-"#)
    /// A thread's id as Walnut writes it.
    static let threadID = InternalLines.js(#"th-[0-9a-f]{6,32}"#)
    /// Its state, in the words sessions wrote it (English, and Chinese).
    static let threadState = InternalLines.js(
        #"^(?:working|waiting|answered|done|needs|pending|new|closed|\x{5904}\x{7406}\x{4E2D}|\x{8FDB}\x{884C}\x{4E2D}|\x{7B49}\x{5F85}\x{4E2D}|\x{5DF2}\x{56DE}\x{7B54}|\x{7B49}\x{4F60}\x{51B3}\x{5B9A}|\x{7B49}\x{4F60}\x{5B9A}|\x{5DF2}\x{5B8C}\x{6210}|\x{5B8C}\x{6210}|\x{5DF2}\x{5173}\x{95ED})(?![a-z])"#,
        [.caseInsensitive])
    /// A table row or a quote: never a thread's line, whatever it holds.
    static let tableOrQuote = InternalLines.js(#"^\s{0,3}[|>]"#)
    /// Before the id, a thread's line holds at most a list mark, bold, "Thread " and an opening mark.
    static let idFirst = InternalLines.js(#"^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?(?:\*\*)?(?:thread\s+|\x{7EBF}\x{7A0B}\s*)?[`"]?\z"#, [.caseInsensitive])
    /// Or a short title right before the id in brackets, with no sentence mark or comma in it.
    static let titleFirst = InternalLines.js(#"^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?(?:\*\*)?(?:[^\n\x{3002}\x{FF01}\x{FF1F}\x{FF1B}\x{FF0C}!?;,.]|\.(?!\s)){1,60}[(\x{FF08}]\z"#)
    /// After a title-first id: its closing bracket, then a colon.
    static let titleIDClose = InternalLines.js(#"^[)\x{FF09}][`*]*\s*[:\x{FF1A}]\s*[`*]*\s*"#)
    /// Between the id and its state: closing marks, its title in brackets or quotes, separators.
    static let threadAfterID = InternalLines.js(
        #"^[`*"\x{300D}\x{FF09})\x{201D}]*\s*(?:(?:"[^"\n]{0,160}"|\x{201C}[^\x{201D}\n]{0,160}\x{201D}|\x{300C}[^\x{300D}\n]{0,160}\x{300D}|\x{FF08}[^\x{FF09}\n]{0,160}\x{FF09}|\([^)\n]{0,160}\))\s*)?[`*]*\s*[:\x{FF1A}|\x{00B7}\x{2014}\x{2013},\x{FF0C}-]*\s*[`*]*\s*"#)
    /// A line of a tag of Walnut's that names a thread (`<walnut-status thread="th-..." state="working">`).
    static let threadTagLine = InternalLines.js(#"^\s{0,3}<walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*th-[0-9a-f]{6,32}"#, [.caseInsensitive])
    /// A line that is only an opening or closing tag of Walnut's (a wrapper), never a self-closing one.
    static let walnutWrapper = InternalLines.js(#"^\s{0,3}</?walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*[^/>]?>\s*\z"#, [.caseInsensitive])
    static let selfClosing = InternalLines.js(#"/>\s*\z"#)
    /// A line that is only an opening or closing tag a session made up, its name with a hyphen as a
    /// custom element's (`<thread-status>`, `</open-threads>`), never one of Walnut's own: around a
    /// thread block it is a wrapper too (`InternalLines`), and around a kept list it goes with the list
    /// (`ThreadListLines`).
    static let madeUpWrapper = InternalLines.js(#"^\s{0,3}</?(?!walnut-)[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?:\s[^<>]*)?>\s*\z"#, [.caseInsensitive])
    static let closingTag = InternalLines.js(#"^\s*</"#)
    /// While a reply streams in, a line that is any tag's start as far as it has come (no `>` yet:
    /// `<`, `</thread-sta`, `<garden-status class="x"`): it may still become a made-up wrapper.
    static let tagStartSoFar = InternalLines.js(#"^\s{0,3}</?(?:[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n]*)?)?\r?\z"#)
    /// While a reply streams in, a list item that may still become a title-first list line (a list
    /// mark, then up to 61 characters with no sentence mark).
    static let titleItemSoFar = InternalLines.js(#"^\s{0,3}(?:[-*+]|[0-9]+[.)])\s+(?:\*\*)?(?:[^\n\x{3002}\x{FF01}\x{FF1F}\x{FF1B}\x{FF0C}!?;,.]|\.(?!\s)){0,61}\z"#)
    private static let tagNameAt = InternalLines.js(#"^\s*</?([A-Za-z][A-Za-z0-9-]*)"#)
    /// The heading sessions put over those lines ("Thread status:", "Open threads:", "Threads:", and the
    /// Chinese ones: "each thread's status", "threads that changed this turn").
    static let threadHeading = InternalLines.js(
        #"^\s{0,3}(?:#{1,4}\s+)?(?:\*\*)?\s*(?:open\s+|\x{5404}\s*|\x{672C}\x{8F6E}[^\s:\x{FF1A}*]{0,6}?)?(?:threads?|\x{7EBF}\x{7A0B})\s*(?:\x{7684}\s*)?(?:\x{72B6}\x{6001}|status(?:es)?|updates?)?\s*(?:\*\*)?\s*[:\x{FF1A}]?\s*(?:\*\*)?\s*\z"#,
        [.caseInsensitive])
    static let ruleLine = InternalLines.js(#"^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*\z"#)
    /// A lead-in: the sentence right before a list says it follows or names the threads.
    static let endsWithColon = InternalLines.js(#"[:\x{FF1A}][*_]*\s*\z"#)
    static let leadIn = InternalLines.js(
        #"\x{5982}\x{4E0B}|\x{4EE5}\x{4E0B}|\x{4E0B}\x{9762}|\x{4E0B}\x{5217}|as follows|(?<![A-Za-z])below(?![A-Za-z])|the following|\x{7EBF}\x{7A0B}|(?<![A-Za-z])threads?(?![A-Za-z])"#,
        [.caseInsensitive])
    /// Proof a block holds: a URL (to the first CJK character or full-width mark), an absolute path, a
    /// letter's id, a task ref tag, or the target of a relative link or image.
    static let evidence = InternalLines.js(evidenceSource)
    static let evidenceSource = #"https?://[^\s<>"'`()\[\]\x{3000}-\x{303F}\x{4E00}-\x{9FFF}\x{FF00}-\x{FFEF}]+|(?<![A-Za-z0-9._~/-])~?/[A-Za-z0-9._@-]+(?:/[A-Za-z0-9._@-]+)+|(?<![A-Za-z0-9_-])lt-[0-9a-z]{6,}|<task-ref[^>]*>|(?<=\]\()(?![A-Za-z][A-Za-z0-9+.-]*:)[^)\s]+(?=\))"#
    static let evidenceTail = InternalLines.js(#"[.,;:!?\x{3002}\x{FF0C}\x{FF1B}\x{FF1A}\x{FF01}\x{FF1F}]+\z"#)
    /// While a reply streams in, the start of a thread's line: a list mark, bold, then its id as far as it has come.
    static let threadIDSoFar = InternalLines.js(#"^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])(?:\s+|\z))?\*{0,2}(?:t(?:h(?:-[0-9a-f]{0,31})?)?)?\z"#)
    /// The thread list hide's (switch on) start of a list line while it streams in: a list mark (or a number with its mark not come
    /// yet), bold, `Thread ` or a part of it, a backtick or a quote, then the id as far as it came
    /// (`threadIDSoFar` stays today's rule's own).
    static let listIDSoFar = InternalLines.js(
        #"^\s{0,3}(?:[0-9]+|(?:(?:[-*+]|[0-9]+[.)])(?:\s+|\z))?(?:\*\*?)?(?:t(?:h(?:r(?:e(?:a(?:d)?)?)?)?)?|\x{7EBF}|(?:thread\s+|\x{7EBF}\x{7A0B}\s*)?[`"]?(?:t(?:h(?:-[0-9a-f]{0,31})?)?)?))\z"#,
        [.caseInsensitive])
    /// While a reply streams in, an id as far as it has come at the line's end ("title (th-3").
    static let idSoFarEnd = InternalLines.js(#"t(?:h(?:-[0-9a-f]{0,31})?)?\z"#)

    /// A tag line's name, lower case, to pair it with its other end (the server's `wrapperName`).
    static func wrapperName(_ line: String) -> String? {
        guard let m = tagNameAt.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)),
              m.range(at: 1).location != NSNotFound else { return nil }
        return (line as NSString).substring(with: m.range(at: 1)).lowercased()
    }

    /// For each closing tag line `isTag` takes, the index of the opening one of its name it closes
    /// (the nearest still open), else -1; -1 for every other line (the server's `wrapperPairs`).
    static func wrapperPairs(_ lines: [String], _ isTag: (Int) -> Bool) -> [Int] {
        // Each open tag with its name, read once.
        var open: [(at: Int, name: String?)] = []
        return lines.indices.map { i in
            guard isTag(i) else { return -1 }
            let name = wrapperName(lines[i])
            if !InternalLines.test(closingTag, lines[i]) { open.append((i, name)); return -1 }
            guard let k = open.lastIndex(where: { $0.name == name }) else { return -1 }
            return open.remove(at: k).at
        }
    }

    /// An opening wrapper tag of Walnut's, never its closing one or a self-closing tag.
    static func isWrapperOpen(_ line: String) -> Bool {
        InternalLines.test(walnutWrapper, line) && !InternalLines.test(selfClosing, line) && !InternalLines.test(closingTag, line)
    }
}
