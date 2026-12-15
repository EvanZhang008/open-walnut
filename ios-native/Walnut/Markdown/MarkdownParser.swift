import Foundation

/// One rendered block of a markdown note. `sourceLine` indices always refer to
/// the ORIGINAL note content (frontmatter included) so task toggles can rewrite
/// the exact line and save without disturbing anything else.
struct MarkdownBlock: Identifiable, Equatable {
    let id: Int
    let kind: Kind
    /// A code block's file links carry this writer's tag (`FilePreviewLink.tagging`); nil leaves them untagged.
    var codeSource: LinkSource? = nil

    enum Kind: Equatable {
        case heading(level: Int, text: AttributedString)
        case paragraph(AttributedString)
        case listItem(indent: Int, marker: ListMarker, text: AttributedString)
        case taskItem(indent: Int, checked: Bool, text: AttributedString, sourceLine: Int)
        case code(language: String?, text: String)
        case quote(lines: [AttributedString])
        case rule
        /// `raw` is the inner text of `![[...]]` or the URL of `![alt](url)`.
        case image(raw: String, alt: String)
        /// Non-image `![[...]]` embed (another note / synced block) — chip.
        case embed(name: String)
        case table(header: [AttributedString], rows: [[AttributedString]])
    }

    enum ListMarker: Equatable {
        case bullet
        case number(Int)
    }
}

/// Small hand-rolled block parser: splits a note into blocks, then uses
/// AttributedString(markdown:) for inline styling within each block.
enum MarkdownParser {
    // Block parsing is expensive: several regex passes plus a per-block
    // AttributedString(markdown:) inline parse. Chat re-evaluates EVERY visible
    // row's body each time the streaming text ticks (~8Hz) — without
    // memoization every tick re-parsed all on-screen history on the main
    // thread, saturating it enough to freeze the UI and trip the 0x8BADF00D
    // watchdog kill on long threads. Cache by exact content so a stable row
    // parses exactly once; NSCache bounds growth (live streaming feeds a fresh
    // string each tick) and purges under memory pressure. parse is a pure
    // function of `content` and the task-mention table's version (task titles),
    // and the key carries both, so caching can never go stale.
    private final class Parsed { let blocks: [MarkdownBlock]; init(_ b: [MarkdownBlock]) { blocks = b } }
    private static let cache: NSCache<NSString, Parsed> = {
        let c = NSCache<NSString, Parsed>()
        // Must cover a full rendered page WITH HEADROOM: SessionConversationStore
        // renders up to hardMaxRenderedRows = 400, and at 256 a 400-row
        // all-assistant page THRASHED the cache — every re-render re-parsed
        // ~150 rows from scratch (measured 760ms/pass in the perf harness).
        // 512 "barely fit" one page: NSCache's eviction order under count
        // pressure is UNDEFINED, so a page plus a few hundred incidental
        // entries (a previous page, notes previews) could evict the visible
        // rows themselves — the round-trip-scroll re-parse freeze. 1024 =
        // page + churn; bytes are bounded by the cost cap below either way.
        c.countLimit = 1024
        // countLimit alone is not enough — cost bounds the bytes. With
        // clipOversized capping every shared entry at ~oversizedRowClipLimit
        // chars, the cap is sized so a FULL 400-row page of worst-case
        // (clip-limit CJK) rows always fits: cost-cap eviction on a coverable
        // page was the "round-trip scroll re-parses everything" freeze
        // mechanism (2026-08-07 repro: 400x64KB rows = 25s round trip).
        // Realistic pages (mostly short rows, the odd 16K reply) use <1M of this budget;
        // memory pressure still purges via NSCache.
        c.totalCostLimit = 8_000_000
        return c
    }()

    /// Cache routing for `parse`. `.skip` exists for the STREAMING tail
    /// (LiveMarkdownBody): every ~120ms tick parses a fresh unique string, and
    /// pushing those one-shot entries through the shared cache evicted the
    /// visible history rows (countLimit) — the next scroll re-parsed the whole
    /// page (the "scrolling a streaming session freezes" mechanism).
    enum CacheMode { case shared, skip }

    /// Defensive clip for oversized rows (Characters). It is ALSO the server's
    /// live-read prose budget (core/sessions/transcript-clip.ts
    /// TRANSCRIPT_LIVE_TEXT_MAX): a session's rich read clips replies here so a
    /// long one arrives whole, so the two must move together. Anything past it is
    /// clipped to keep one row's parse cost AND its cache cost bounded. Above
    /// LiveMarkdownWindow.windowKeep would defeat the point; live segments
    /// opt out instead (clipOversized: false) since the window already bounds
    /// them.
    static let oversizedRowClipLimit = 16_000

    /// Test hook: cache-behavior tests (ScrollPerfTests) need a KNOWN cache
    /// population; entries left by earlier suites otherwise make count-based
    /// eviction (undefined order in NSCache) nondeterministic.
    static func resetCacheForTesting() {
        cache.removeAllObjects()
    }

    /// `clipOversized`: defends against oversized legacy rows (see
    /// oversizedRowClipLimit). Live window segments pass false — the window
    /// bounds them already, and clipping the live head would visibly drop
    /// mid-reply content. Clipping BEFORE keying means all >16K variants of
    /// the same prefix share one cache entry (render is a pure function of
    /// the clipped text, so collisions are correct by construction).
    static func parse(_ content: String, cache mode: CacheMode = .shared,
                      clipOversized: Bool = true) -> [MarkdownBlock] {
        var content = content
        // O(1) byte pre-check (bytes >= Characters), then an O(clipLimit)
        // forward index walk — never an O(n) full count on a giant row.
        // nil / endIndex from the walk = under the limit in Characters.
        if clipOversized, content.utf8.count > oversizedRowClipLimit,
           let cut = content.index(content.startIndex, offsetBy: oversizedRowClipLimit,
                                   limitedBy: content.endIndex),
           cut < content.endIndex {
            content = String(content[..<cut]) + "…"
        }
        guard mode == .shared else { return parseUncached(content) }
        // The task-mention table's version rides the key: a mention renders the task's
        // CURRENT title, so a render made before a rename or before the list loaded must
        // never be served after it. Read BEFORE the parse, so a parse that saw a newer
        // table can only ever be filed under an older (dead) key, never the reverse.
        // The thread id links' facts too (`ThreadLinkFacts`): whether an id links is part of the render.
        let key = "\(TaskMentionResolver.shared.version)\u{1}\(ThreadLinkFacts.shared.version)\u{1}\(content)" as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let blocks = parseUncached(content)
        cache.setObject(Parsed(blocks), forKey: key, cost: key.length)
        return blocks
    }

    private static func parseUncached(_ content: String) -> [MarkdownBlock] {
        OrgThreadsPerf.count(.parse)
        let lines = content.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var nextID = 0
        func add(_ kind: MarkdownBlock.Kind) {
            blocks.append(MarkdownBlock(id: nextID, kind: kind))
            nextID += 1
        }

        var index = 0

        // YAML frontmatter: hidden in rendered mode.
        if lines.first?.trimmingCharacters(in: .whitespaces) == "---" {
            var end = 1
            while end < lines.count, lines[end].trimmingCharacters(in: .whitespaces) != "---" {
                end += 1
            }
            if end < lines.count { index = end + 1 }
        }

        var paragraph: [String] = []
        func flushParagraph() {
            let text = paragraph.joined(separator: " ").trimmingCharacters(in: .whitespaces)
            paragraph = []
            guard !text.isEmpty else { return }
            for piece in splitImages(text) {
                switch piece {
                case .text(let t):
                    // HTML comments render as noise — drop pure-comment runs.
                    let stripped = t.replacingOccurrences(
                        of: #"<!--.*?-->"#, with: "", options: .regularExpression
                    ).trimmingCharacters(in: .whitespaces)
                    if !stripped.isEmpty { add(.paragraph(inline(stripped))) }
                case .image(let raw, let alt): add(.image(raw: raw, alt: alt))
                case .embed(let name): add(.embed(name: name))
                }
            }
        }

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                flushParagraph()
                index += 1
                continue
            }

            // Code fence
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                flushParagraph()
                let fence = String(trimmed.prefix(3))
                let language = trimmed.dropFirst(3).trimmingCharacters(in: .whitespaces)
                var body: [String] = []
                index += 1
                while index < lines.count,
                      !lines[index].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    body.append(lines[index])
                    index += 1
                }
                index += 1 // skip closing fence (or run off the end)
                add(.code(language: language.isEmpty ? nil : language, text: body.joined(separator: "\n")))
                continue
            }

            // Heading
            if let (level, text) = headingParts(trimmed) {
                flushParagraph()
                add(.heading(level: level, text: inline(text)))
                index += 1
                continue
            }

            // Horizontal rule (frontmatter already consumed above)
            if isRule(trimmed) {
                flushParagraph()
                add(.rule)
                index += 1
                continue
            }

            // Block quote — accumulate consecutive `>` lines
            if trimmed.hasPrefix(">") {
                flushParagraph()
                var quoteLines: [AttributedString] = []
                while index < lines.count {
                    let t = lines[index].trimmingCharacters(in: .whitespaces)
                    guard t.hasPrefix(">") else { break }
                    quoteLines.append(inline(String(t.dropFirst()).trimmingCharacters(in: .whitespaces)))
                    index += 1
                }
                add(.quote(lines: quoteLines))
                continue
            }

            // Table: header row + `|---|` separator on the next line
            if trimmed.contains("|"), index + 1 < lines.count,
               isTableSeparator(lines[index + 1]) {
                flushParagraph()
                let header = tableCells(lines[index])
                var rows: [[AttributedString]] = []
                index += 2
                while index < lines.count,
                      lines[index].trimmingCharacters(in: .whitespaces).contains("|"),
                      !lines[index].trimmingCharacters(in: .whitespaces).isEmpty {
                    rows.append(tableCells(lines[index]))
                    index += 1
                }
                add(.table(header: header, rows: rows))
                continue
            }

            // Task / bullet / ordered list items
            if let item = listItemParts(line) {
                flushParagraph()
                var text = item.text
                var images: [(String, String)] = []
                for piece in splitImages(text) {
                    if case .image(let raw, let alt) = piece { images.append((raw, alt)) }
                }
                if !images.isEmpty || text.contains("![[") {
                    text = removeImages(from: text)
                }
                if let checked = item.checked {
                    add(.taskItem(indent: item.indent, checked: checked, text: inline(text), sourceLine: index))
                } else {
                    add(.listItem(indent: item.indent, marker: item.marker, text: inline(text)))
                }
                for (raw, alt) in images { add(.image(raw: raw, alt: alt)) }
                index += 1
                continue
            }

            paragraph.append(trimmed)
            index += 1
        }
        flushParagraph()
        return blocks
    }

    /// Flip a `- [ ]`/`- [x]` on `sourceLine` of the original content.
    /// Returns nil when the line no longer looks like a task (stale render).
    static func togglingTask(in content: String, sourceLine: Int, to checked: Bool) -> String? {
        var lines = content.components(separatedBy: "\n")
        guard sourceLine < lines.count else { return nil }
        let line = lines[sourceLine]
        guard let range = line.range(of: #"\[( |x|X)\]"#, options: .regularExpression) else { return nil }
        lines[sourceLine] = line.replacingCharacters(in: range, with: checked ? "[x]" : "[ ]")
        return lines.joined(separator: "\n")
    }

    /// First lines of body text (frontmatter + markdown syntax stripped) for
    /// Apple Notes-style list previews.
    static func preview(of content: String, limit: Int = 90) -> String {
        for block in parse(content).prefix(6) {
            let text: String
            switch block.kind {
            case .paragraph(let t), .heading(_, let t): text = String(t.characters)
            case .listItem(_, _, let t), .taskItem(_, _, let t, _): text = String(t.characters)
            case .quote(let lines): text = lines.map { String($0.characters) }.joined(separator: " ")
            case .code(_, let t): text = t
            default: continue
            }
            let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleaned.isEmpty { return String(cleaned.prefix(limit)) }
        }
        return ""
    }

    // MARK: - Inline styling

    /// Inline markdown → AttributedString; wikilinks display their alias.
    /// `<task-ref id="…" label="…"/>` / `<session-ref …/>` are the server's
    /// entity-pill markup (self-knowledge contract). The web console renders
    /// them as clickable pills; without this rewrite they reach the phone as
    /// raw XML in every canonical assistant row. Render the label (id as the
    /// fallback) — linking can come later, honest text now. `<project-ref/>` and
    /// `<source-ref/>` (a row picked from the composer's "@" sources: a Slack
    /// person, a mail, a note) share the shape and render the same way.
    private static let entityRefRegex = try? NSRegularExpression(
        pattern: #"<(task|session|project|source)-ref\s+([^>]*?)/?>"#
    )
    private static let refAttrRegex = try? NSRegularExpression(
        pattern: #"(id|label)="([^"]*)""#
    )

    static func replaceEntityRefs(_ text: String, bold: Bool = true) -> String {
        guard text.contains("-ref"), let regex = entityRefRegex else { return text }
        let ns = text as NSString
        var out = text
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).reversed() {
            let attrs = ns.substring(with: match.range(at: 2))
            var id = "", label = ""
            if let attrRegex = refAttrRegex {
                let attrsNS = attrs as NSString
                for attrMatch in attrRegex.matches(in: attrs, range: NSRange(location: 0, length: attrsNS.length)) {
                    let key = attrsNS.substring(with: attrMatch.range(at: 1))
                    let value = attrsNS.substring(with: attrMatch.range(at: 2))
                    if key == "id" { id = value } else { label = value }
                }
            }
            let display = label.isEmpty ? id : label
            guard !display.isEmpty, let range = Range(match.range, in: out) else { continue }
            out.replaceSubrange(range, with: bold ? "**\(display)**" : display)
        }
        return out
    }

    static func inline(_ text: String) -> AttributedString {
        // Task mentions read as the task's current title and open it (TaskMentions);
        // `replaceEntityRefs` stays the plain-label normalization the stores compare by.
        var source = TaskMentions.rewriteRefs(text)
        // [[Note|alias]] → alias, [[path/To/Note]] → Note (display text only)
        source = source.replacingOccurrences(
            of: #"\[\[([^\]|]+)\|([^\]]+)\]\]"#, with: "$2", options: .regularExpression
        )
        while let range = source.range(of: #"\[\[([^\]]+)\]\]"#, options: .regularExpression) {
            let inner = String(source[range].dropFirst(2).dropLast(2))
            let title = inner.components(separatedBy: "/").last ?? inner
            source.replaceSubrange(range, with: title)
        }
        // Before the `<u>` pass, whose ranges must be taken on the text that is parsed.
        let breaks = markLineBreakTags(&source)
        // AttributedString(markdown:) doesn't know `<u>` — mark the ranges
        // ourselves, then strip the tags before handing off to the parser.
        var underlineRanges: [Range<String.Index>] = []
        while let openRange = source.range(of: "<u>"),
              let closeRange = source.range(of: "</u>", range: openRange.upperBound..<source.endIndex) {
            let innerText = String(source[openRange.upperBound..<closeRange.lowerBound])
            source.replaceSubrange(openRange.lowerBound..<closeRange.upperBound, with: innerText)
            if let newRange = source.range(of: innerText, range: openRange.lowerBound..<source.endIndex) {
                underlineRanges.append(newRange)
            }
        }
        var attributed: AttributedString
        if let parsed = try? AttributedString(
            markdown: source,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            attributed = parsed
        } else {
            attributed = AttributedString(source)
        }
        for stringRange in underlineRanges {
            if let lower = AttributedString.Index(stringRange.lowerBound, within: attributed),
               let upper = AttributedString.Index(stringRange.upperBound, within: attributed) {
                attributed[lower..<upper].underlineStyle = .single
            }
        }
        // After the underline pass: that one maps String indices taken BEFORE this
        // edit changes the length.
        if let breaks { resolveLineBreakMarks(&attributed, spellings: breaks) }
        // Before the URL and path passes: a title that carries a URL or a path is
        // already a link when they run, so they leave it alone.
        TaskMentions.apply(&attributed)
        linkifyBareURLs(&attributed)
        linkifyPreviewableFilePaths(&attributed)
        // Last: an id inside a link one of the passes above made stays that link's.
        linkifyLetterIDs(&attributed)
        linkifyThreadIDs(&attributed)
        return attributed
    }

    private final class LiteralCode { let text: AttributedString; init(_ t: AttributedString) { text = t } }
    private static let literalCodeCache: NSCache<NSString, LiteralCode> = {
        let c = NSCache<NSString, LiteralCode>()
        c.totalCostLimit = 4 * 1024 * 1024
        return c
    }()

    /// Code shown as written (a fenced block): the same reference passes as `inline`, in the
    /// same order, but on the raw characters, never parsed as markdown and never one changed,
    /// so the drawn text is the code and its measured size still holds.
    static func literalCode(_ text: String, resolver: TaskMentionResolver = .shared) -> AttributedString {
        let shared = resolver === TaskMentionResolver.shared
        let key = "\(resolver.version)\u{1}\(ThreadLinkFacts.shared.version)\u{1}\(text)" as NSString
        if shared, let hit = literalCodeCache.object(forKey: key) { return hit.text }
        var attributed = AttributedString(text)
        TaskMentions.apply(&attributed, resolver: resolver, inPlace: true)
        linkifyBareURLs(&attributed)
        linkifyPreviewableFilePaths(&attributed)
        linkifyLetterIDs(&attributed)
        linkifyThreadIDs(&attributed)
        if shared { literalCodeCache.setObject(LiteralCode(attributed), forKey: key, cost: key.length) }
        return attributed
    }

    /// A letter id an agent writes (`lt-m9x2k1-a4f7`, "see lt-… in your inbox")
    /// becomes a `walnut-letter://` link that opens that letter (`LetterMentionLink`,
    /// shown in `LetterReaderSheet`). The text stays the id as written. Inside an
    /// inline code span the id is linked in place and keeps its code style, as the
    /// web's `linkLetterIds` does. Never inside a run that is already a link (a
    /// markdown link's text, a URL, a path, a task mention).
    static func linkifyLetterIDs(_ attributed: inout AttributedString) {
        linkifyIDs(&attributed, regex: LetterMentionLink.tokenRegex, prefix: "lt-", url: LetterMentionLink.url(for:))
    }

    /// A thread id an agent writes (`th-3fa9c01b7e22`) becomes a `walnut-thread://` link that opens
    /// that thread (`ThreadMentionLink`, opened by `ThreadLinkOpener`), while the server's switch
    /// thread_id_links is on (`ThreadLinkFacts`). Linked as a letter id is: in place, inline code
    /// too, never inside a run that is already a link. An id a lookup found no thread for stays
    /// text for a while, as the web's id-links.ts draws it.
    /// A thread link the text wrote itself (the web's `[words](thread:th-...)`) is read the same
    /// way: with the switch off, or for an id no thread has, it is its words alone.
    static func linkifyThreadIDs(_ attributed: inout AttributedString, facts: ThreadLinkFacts = .shared) {
        let on = facts.linksOn
        let now = Date()
        for run in attributed.runs {
            guard let url = run.link, let id = ThreadMentionLink.threadID(from: url),
                  !on || facts.isMissing(id, now: now) else { continue }
            attributed[run.range].link = nil
        }
        guard on else { return }
        linkifyIDs(&attributed, regex: ThreadMentionLink.tokenRegex, prefix: "th-") { id in
            facts.isMissing(id, now: now) ? nil : ThreadMentionLink.url(for: id)
        }
    }

    /// Every match of `regex` (an id that starts with `prefix`) linked to `url(id)`, where that is
    /// not nil and the run is not a link already.
    private static func linkifyIDs(_ attributed: inout AttributedString, regex: NSRegularExpression?, prefix: String,
                                   url makeURL: (String) -> URL?) {
        guard let regex else { return }
        let plain = String(attributed.characters)
        // O(1)-ish pre-check: every such id starts with this.
        guard plain.contains(prefix) else { return }
        let ns = plain as NSString
        var hits: [(offset: Int, length: Int, url: URL)] = []
        for match in regex.matches(in: plain, range: NSRange(location: 0, length: ns.length)) {
            guard let url = makeURL(ns.substring(with: match.range)),
                  let range = Range(match.range, in: plain) else { continue }
            hits.append((plain.distance(from: plain.startIndex, to: range.lowerBound),
                         plain.distance(from: range.lowerBound, to: range.upperBound), url))
        }
        // By character offset, recomputed per edit: an index taken before a
        // mutation is not promised to survive it.
        for hit in hits {
            let chars = attributed.characters
            let lower = chars.index(chars.startIndex, offsetBy: hit.offset)
            let upper = chars.index(lower, offsetBy: hit.length)
            let slice = attributed[lower..<upper]
            if slice.runs.contains(where: { $0.link != nil }) { continue }
            attributed[lower..<upper].link = hit.url
            attributed[lower..<upper].foregroundColor = .accentColor
            attributed[lower..<upper].underlineStyle = .single
        }
    }

    // MARK: - Line break tags

    /// `<br>`, `<br/>`, `<br class="…">`, `</br>`: what an HTML parser reads as a
    /// break. The name must END at `br` and attribute values are quote-aware, the
    /// same rules RichHTMLSegments' tag scanner applies, so the two agree on what
    /// is a `br`. A backslash-escaped `\<br>` is the model asking for the text.
    private static let lineBreakTagRegex = try? NSRegularExpression(
        pattern: #"(?<!\\)</?br(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>"#,
        options: [.caseInsensitive]
    )

    /// Stands in for a `<br>` while AttributedString(markdown:) parses: a
    /// private-use character, which no reply contains and the parser keeps as is.
    private static let breakMark: Character = "\u{E000}"

    static let lineSeparator = "\u{2028}"

    /// A `<br>` the model wrote becomes a line break. AttributedString(markdown:)
    /// keeps inline HTML as literal text, and models put `<br>` in table cells all
    /// the time, because a markdown cell cannot hold a newline. The web console
    /// renders it; `RichHTMLSegments.nativeTags` keeps such text on this native
    /// path, so this is what draws it.
    ///
    /// Two halves around the parse, because each side knows one thing. Only the
    /// SOURCE says which `<br>` is a real tag: after the parse, `&lt;br&gt;` and
    /// `\<br>` have become the same five characters. Only the PARSE says which one
    /// sits in a code span, where it is a sample to show as written. So the tags
    /// become `breakMark` first (their spellings kept in order), and
    /// `resolveLineBreakMarks` turns each mark back into its tag inside code, or into
    /// a break everywhere else. Returns nil when there is nothing to do.
    static func markLineBreakTags(_ source: inout String) -> [String]? {
        guard source.utf8.contains(UInt8(ascii: "<")), let regex = lineBreakTagRegex,
              !source.contains(breakMark) else { return nil }
        let ns = source as NSString
        let matches = regex.matches(in: source, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return nil }
        var out = ""
        var spellings: [String] = []
        var cursor = 0
        for match in matches {
            out += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            out.append(breakMark)
            spellings.append(ns.substring(with: match.range))
            cursor = match.range.location + match.range.length
        }
        out += ns.substring(from: cursor)
        source = out
        return spellings
    }

    /// The second half of `markLineBreakTags`. A break is U+2028 LINE SEPARATOR,
    /// not "\n": a break inside the paragraph, as in a browser, so it takes no
    /// paragraph spacing. Also as in a browser, the spaces around it are dropped (a
    /// line never starts with one), and a break that ends the text draws nothing.
    static func resolveLineBreakMarks(_ attributed: inout AttributedString, spellings: [String]) {
        let chars = attributed.characters
        var offsets: [Int] = []
        var n = 0
        for ch in chars {
            if ch == breakMark { offsets.append(n) }
            n += 1
        }
        // The k-th mark is the k-th tag only if the parser kept every mark; if it
        // dropped one (a tag inside a link destination), fall back to `<br>`.
        let paired = offsets.count == spellings.count
        // Back to front, and by offset: an index taken before a mutation is not
        // promised to survive it.
        for (k, offset) in offsets.enumerated().reversed() {
            let start = attributed.characters.startIndex
            var lower = attributed.characters.index(start, offsetBy: offset)
            var upper = attributed.characters.index(after: lower)
            let mark = attributed[lower..<upper]
            let attributes = mark.runs.first?.attributes ?? AttributeContainer()
            if mark.runs.contains(where: { $0.inlinePresentationIntent?.contains(.code) == true }) {
                attributed.replaceSubrange(lower..<upper, with: AttributedString(
                    paired ? spellings[k] : "<br>", attributes: attributes))
                continue
            }
            while lower > start {
                let before = attributed.characters.index(before: lower)
                guard Self.isSpace(attributed.characters[before]) else { break }
                lower = before
            }
            while upper < attributed.characters.endIndex, Self.isSpace(attributed.characters[upper]) {
                upper = attributed.characters.index(after: upper)
            }
            let trailing = k == offsets.count - 1 && upper == attributed.characters.endIndex
            attributed.replaceSubrange(lower..<upper, with: trailing
                ? AttributedString() : AttributedString(lineSeparator, attributes: attributes))
        }
    }

    private static func isSpace(_ ch: Character) -> Bool { ch == " " || ch == "\t" }

    /// Lines a table cell draws: cells never wrap, so only explicit breaks count.
    static func explicitLineCount(_ text: AttributedString) -> Int {
        text.characters.reduce(1) { count, ch in
            ch == "\u{2028}" || ch == "\n" ? count + 1 : count
        }
    }

    /// AttributedString(markdown:) only links `[text](url)` — a bare
    /// "https://example.com" in agent output stayed dead text, so websites
    /// couldn't be opened from chat. Mark plain http(s) runs as tappable links.
    /// Internal (not private): the chat `Text(inline:)` fast path applies it
    /// too — short plain messages never reach the block parser.
    private static let bareURLRegex = try? NSRegularExpression(
        pattern: #"https?://[^\s<>()\[\]{}"']+"#
    )

    static func linkifyBareURLs(_ attributed: inout AttributedString) {
        guard let regex = bareURLRegex else { return }
        let plain = String(attributed.characters)
        let ns = plain as NSString
        for match in regex.matches(in: plain, range: NSRange(location: 0, length: ns.length)) {
            guard let range = Range(match.range, in: plain),
                  let lower = AttributedString.Index(range.lowerBound, within: attributed),
                  let upper = AttributedString.Index(range.upperBound, within: attributed) else { continue }
            // Skip runs the markdown parser already linked ([text](url)).
            if attributed[lower..<upper].runs.contains(where: { $0.link != nil }) { continue }
            // Trim trailing punctuation that reads as prose, not URL.
            var urlText = ns.substring(with: match.range)
            while let last = urlText.last, ".,;:!?".contains(last) { urlText.removeLast() }
            guard let url = URL(string: urlText),
                  let trimmedUpper = AttributedString.Index(
                    plain.index(range.lowerBound, offsetBy: urlText.count), within: attributed
                  ) else { continue }
            attributed[lower..<trimmedUpper].link = url
            attributed[lower..<trimmedUpper].foregroundColor = .accentColor
            attributed[lower..<trimmedUpper].underlineStyle = .single
        }
    }

    /// Bare absolute file paths become tappable walnut-file:// links (the
    /// timeline opens `.html` in the in-app WKWebView, anything else in the text
    /// viewer) — the counterpart of splitBarePathImages: agents write "report
    /// saved to /tmp/x/report.html" and "see /Users/me/repo/src/foo.ts:42"
    /// constantly, and the web console makes both clickable, so must the phone.
    ///
    /// Shape set mirrors the web console's ABS_FILE_RE: a leading `/` or `~/`,
    /// at least one directory segment, a final `.ext`, spaces allowed inside
    /// segments after the first, and an optional trailing position (`:42`,
    /// `:42:7`, `#L10`, `#L10-L20`, `(42,7)`) which is part of the LINK but not
    /// of the path.
    ///
    /// Two things in the pattern are load-bearing, both about not swallowing the
    /// prose after a path:
    ///  - the segment repetition is LAZY (`+?`). Greedy, `/tmp/demo/notes.md and
    ///    open /other/file.txt` matched as ONE link: segments may contain
    ///    spaces, so the engine happily ran across the sentence to reach the
    ///    LAST `.ext` it could find. Lazy stops at the first reachable one.
    ///  - the first segment is space-free, so a match can never start by eating
    ///    the word before a path.
    private static let barePathLinkRegex = try? NSRegularExpression(
        pattern: #"(~?/[\w.\-]+(?:/[\w.\- ]*[\w.\-])+?\.[A-Za-z0-9]{1,12})(?::\d{1,7}(?::\d{1,7})?|#L\d{1,7}(?:-L?\d{1,7})?|\(\d{1,7},\s?\d{1,7}\))?"#,
        options: [.caseInsensitive]
    )

    /// Absolute DIRECTORY paths (extensionless) — "the work is under
    /// /Users/me/repo/src" opens the folder in the file browser. Started from the
    /// web console's `absDirRe`:
    ///  - no spaces (a spaced extensionless run is prose, not a path)
    ///  - the leaf must be dot-free, so files stay with the pass above
    ///  - the match must END at whitespace/punctuation, so "/a/b/c.ts" can never
    ///    be half-claimed as the directory "/a/b/c"
    ///
    /// The SEGMENT FLOOR differs by root, and that asymmetry is the point.
    ///
    /// A `/`-rooted token needs ≥3 segments because at two it is
    /// indistinguishable from prose that merely looks rooted: an HTTP route
    /// ("GET /api/v1"), a mount point, a regex. The floor is a stand-in for the
    /// question "is this really a filesystem path".
    ///
    /// A `~/` prefix answers that question outright — no URL, route, flag or
    /// pattern starts with it — so the stand-in is not needed and the floor drops
    /// to the same ≥1 directory segment the FILE rule uses. Without this, one
    /// table of four sibling home paths lit up exactly one of them
    /// (`~/Library/Containers/com.docker.docker`, claimed by the file rule for
    /// its dotted leaf) while `~/Library/Caches` and `~/Library/Developer` stayed
    /// plain, which reads as a rendering bug rather than a rule. Tilde files and
    /// tilde directories now share one floor.
    ///
    /// The TERMINATOR class carries CJK punctuation, and that is load-bearing, not
    /// decoration. Measured on the live table after the relaxation, 2 of the 4 rows
    /// lit, not the 3 intended: `~/Library/Developer` was followed by a FULLWIDTH
    /// `（` (U+FF08) and the class only had `。，、`, so the lookahead failed and the
    /// whole row stayed plain. Chat here is routinely bilingual, so a path abutting
    /// CJK punctuation is an ordinary sentence and the class now includes the
    /// brackets and sentence marks as well. Adding a terminator cannot make a
    /// non-path match; it only lets a real path end where a sentence ends.
    ///
    /// `/opt/homebrew` in that same table is still deliberately plain: it is a
    /// two-segment `/`-rooted token, i.e. exactly the shape an API route has, and
    /// widening that would claim prose. So the three HOME rows agree with each
    /// other and the `/`-rooted one does not; four of four is not available
    /// without linkifying routes.
    private static let bareDirLinkRegex = try? NSRegularExpression(
        pattern: #"((?:~/(?:[\w@.+\-]+/)+[\w@+\-]+|/(?:[\w@.+\-]+/){2,}[\w@+\-]+))/?(?=[\s,;)"'`\]。，、（）：；！？【】《》「」]|$)"#
    )

    static func linkifyPreviewableFilePaths(_ attributed: inout AttributedString) {
        guard let regex = barePathLinkRegex else { return }
        let plain = String(attributed.characters)
        // O(1)-ish pre-check: no slash, no absolute path.
        guard plain.contains("/") else { return }
        let ns = plain as NSString
        // Hand-rolled scan (not `matches(in:)`) because a REJECTED candidate must
        // be able to resume from an interior offset rather than skip the rest of
        // the line: a URL tail resumes one char in, and a candidate that spans
        // `" /"` resumes after that space. See the two guards below.
        var cursor = 0
        while cursor < ns.length,
              let match = regex.firstMatch(
                in: plain, range: NSRange(location: cursor, length: ns.length - cursor)) {
            let start = match.range.location
            let pathRange = match.range(at: 1)
            // Reject a match that is really the tail of a URL/longer token
            // (same boundary rule as splitBarePathImages) — "https://x.com/a/b.html"
            // stays one web URL.
            if start > 0 {
                let prev = ns.character(at: start - 1)
                let urlish = Unicode.Scalar(prev).map {
                    CharacterSet.alphanumerics.contains($0)
                        || $0 == "/" || $0 == "." || $0 == "-" || $0 == "%"
                } ?? true
                // Resume past the whole WHITESPACE-DELIMITED TOKEN, not one
                // character on. One char at a time is correct but quadratic: a
                // long URL is a run of slash-separated segments, each of which
                // produces (and fails) its own candidate, so a line of URLs cost
                // O(chars x scan) — this row builder runs on every visible row of
                // every rebuild. A path inside a token is inside that token; the
                // next candidate worth trying starts after it.
                if urlish { cursor = tokenEnd(in: ns, from: start); continue }
            }
            let pathText = ns.substring(with: pathRange)
            // A candidate containing " /" bridged two references ("/a/b and
            // /c.txt", where the first has no extension to stop at). Resume just
            // after that space so the SECOND one still gets its chance.
            if let bridge = pathText.range(of: " /") {
                cursor = pathRange.location + pathText.distance(from: pathText.startIndex,
                                                                to: bridge.lowerBound) + 1
                continue
            }
            cursor = match.range.location + match.range.length
            // Image paths belong to the image pipeline (splitBarePathImages
            // renders them inline, AttachmentImageView zooms them) — linking one
            // would replace a picture with a blue path.
            if isImagePath(pathText) { continue }
            guard let ref = FilePathRef.parse(ns.substring(with: match.range)),
                  let url = FilePreviewLink.url(for: ref),
                  let range = Range(match.range, in: plain),
                  let lower = AttributedString.Index(range.lowerBound, within: attributed),
                  let upper = AttributedString.Index(range.upperBound, within: attributed) else { continue }
            // Skip runs already linked ([text](url) or a bare URL above).
            if attributed[lower..<upper].runs.contains(where: { $0.link != nil }) { continue }
            attributed[lower..<upper].link = url
            attributed[lower..<upper].foregroundColor = .accentColor
            attributed[lower..<upper].underlineStyle = .single
        }
        // Second pass, AFTER the file pass: a directory candidate that overlaps a
        // file link is skipped by the already-linked check, so "/a/b/c.ts" can
        // never end up double-claimed.
        linkifyDirectoryPaths(&attributed, plain: plain, ns: ns)
    }

    /// Index just past the whitespace-delimited token containing `index`
    /// (always > `index`, so a scan loop using it always makes progress).
    private static func tokenEnd(in ns: NSString, from index: Int) -> Int {
        var i = index
        while i < ns.length {
            let c = ns.character(at: i)
            if c == 32 || c == 9 || c == 10 || c == 13 { break }
            i += 1
        }
        return max(i, index + 1)
    }

    private static func linkifyDirectoryPaths(_ attributed: inout AttributedString,
                                              plain: String, ns: NSString) {
        guard let regex = bareDirLinkRegex else { return }
        for match in regex.matches(in: plain, range: NSRange(location: 0, length: ns.length)) {
            let pathRange = match.range(at: 1)
            // Same URL-tail boundary rule as the file pass.
            if pathRange.location > 0 {
                let prev = ns.character(at: pathRange.location - 1)
                let urlish = Unicode.Scalar(prev).map {
                    CharacterSet.alphanumerics.contains($0)
                        || $0 == "/" || $0 == "." || $0 == "-" || $0 == "%"
                } ?? true
                if urlish { continue }
            }
            let dirPath = ns.substring(with: pathRange)
            // The leaf must be dot-free (a dotted leaf is a file, and the pass
            // above owns those). `[\w@+\-]+` already excludes dots; this also
            // rejects a match whose leaf came from a dotted DIRECTORY chain.
            guard !((dirPath as NSString).lastPathComponent.contains(".")) else { continue }
            guard let url = FilePreviewLink.url(for: FilePathRef(path: dirPath)),
                  let range = Range(pathRange, in: plain),
                  let lower = AttributedString.Index(range.lowerBound, within: attributed),
                  let upper = AttributedString.Index(range.upperBound, within: attributed) else { continue }
            if attributed[lower..<upper].runs.contains(where: { $0.link != nil }) { continue }
            attributed[lower..<upper].link = url
            attributed[lower..<upper].foregroundColor = .accentColor
            attributed[lower..<upper].underlineStyle = .single
        }
    }

    // MARK: - Line classification helpers

    private static func headingParts(_ trimmed: String) -> (Int, String)? {
        guard trimmed.hasPrefix("#") else { return nil }
        let hashes = trimmed.prefix(while: { $0 == "#" })
        let level = hashes.count
        guard level <= 6 else { return nil }
        let rest = trimmed.dropFirst(level)
        guard rest.first == " " || rest.isEmpty else { return nil }
        return (level, rest.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ trimmed: String) -> Bool {
        guard trimmed.count >= 3 else { return false }
        let set = Set(trimmed)
        return set == ["-"] || set == ["*"] || set == ["_"]
    }

    private static func isTableSeparator(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.contains("-"), t.contains("|") || t.hasPrefix(":") else { return false }
        return t.allSatisfy { "|-: ".contains($0) }
    }

    private static func tableCells(_ line: String) -> [AttributedString] {
        var t = line.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("|") { t.removeFirst() }
        if t.hasSuffix("|") { t.removeLast() }
        return t.components(separatedBy: "|").map { inline($0.trimmingCharacters(in: .whitespaces)) }
    }

    private struct ListItem {
        let indent: Int
        let marker: MarkdownBlock.ListMarker
        let checked: Bool? // non-nil = task item
        let text: String
    }

    private static func listItemParts(_ line: String) -> ListItem? {
        let indentChars = line.prefix(while: { $0 == " " || $0 == "\t" })
        let indent = indentChars.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } / 2
        let rest = String(line.dropFirst(indentChars.count))

        // Bullet (and task) items: -, *, +
        if let first = rest.first, "-*+".contains(first), rest.dropFirst().first == " " {
            var text = String(rest.dropFirst(2))
            // Task checkbox?
            if text.hasPrefix("[ ] ") || text == "[ ]" {
                text = String(text.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                return ListItem(indent: indent, marker: .bullet, checked: false, text: text)
            }
            if text.lowercased().hasPrefix("[x] ") || text.lowercased() == "[x]" {
                text = String(text.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                return ListItem(indent: indent, marker: .bullet, checked: true, text: text)
            }
            return ListItem(indent: indent, marker: .bullet, checked: nil, text: text)
        }

        // Ordered items: 1. or 1)
        if let match = rest.range(of: #"^\d{1,3}[.)] "#, options: .regularExpression) {
            let numberText = rest[rest.startIndex..<match.upperBound].dropLast(2)
            let number = Int(numberText) ?? 1
            let text = String(rest[match.upperBound...])
            return ListItem(indent: indent, marker: .number(number), checked: nil, text: text)
        }
        return nil
    }

    // MARK: - Image extraction

    enum TextOrImage {
        case text(String)
        case image(raw: String, alt: String)
        /// `![[...]]` whose target is NOT an image (note / synced block embed).
        case embed(name: String)
    }

    /// heic/heif included: what an iPhone camera writes. Without them a photo
    /// imported straight off a phone rendered as literal `![[IMG.heic]]` text
    /// instead of an image.
    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"]

    static func isImagePath(_ raw: String) -> Bool {
        imageExtensions.contains((raw as NSString).pathExtension.lowercased())
    }

    /// Split a text run around `![[embed]]` and `![alt](url)` images, plus
    /// bare absolute image paths ("/tmp/x/shot.png" — agents write these
    /// constantly; the web console inlines them, so must we).
    static func splitImages(_ text: String) -> [TextOrImage] {
        let pattern = #"!\[\[([^\]]+)\]\]|!\[([^\]]*)\]\(([^)]+)\)"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [.text(text)] }
        let ns = text as NSString
        var pieces: [TextOrImage] = []
        func appendText(_ t: String) {
            guard !t.trimmingCharacters(in: .whitespaces).isEmpty else { return }
            pieces.append(contentsOf: splitBarePathImages(t))
        }
        var cursor = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            if match.range.location > cursor {
                appendText(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor)))
            }
            if match.range(at: 1).location != NSNotFound {
                // ![[inner]] — inner may carry an Obsidian size suffix like "|300"
                let inner = ns.substring(with: match.range(at: 1))
                let raw = inner.components(separatedBy: "|").first ?? inner
                if isImagePath(raw) {
                    pieces.append(.image(raw: raw, alt: ""))
                } else {
                    pieces.append(.embed(name: (raw as NSString).lastPathComponent))
                }
            } else {
                let alt = ns.substring(with: match.range(at: 2))
                let url = ns.substring(with: match.range(at: 3))
                pieces.append(.image(raw: url, alt: alt))
            }
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            appendText(ns.substring(from: cursor))
        }
        return pieces.isEmpty ? [.text(text)] : pieces
    }

    /// Bare absolute Unix path ending in an image extension (2+ segments,
    /// optionally wrapped in backticks) — mirrors the web console's
    /// IMAGE_PATH_RE so "/tmp/demo/shot.png" inlines instead of reading as text.
    private static let barePathRegex = try? NSRegularExpression(
        pattern: #"`?(/[\w.\-]+(?:/[\w.\- ]*[\w.\-])+\.(?:png|jpe?g|gif|webp))`?"#,
        options: [.caseInsensitive]
    )

    private static func splitBarePathImages(_ text: String) -> [TextOrImage] {
        guard let regex = barePathRegex else { return [.text(text)] }
        let ns = text as NSString
        var pieces: [TextOrImage] = []
        var cursor = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            // Boundary guard: the ONLY thing this must reject is a path that is
            // really the tail of a URL/longer token ("https://example.com/x.png"
            // — the "//" supplies the leading "/"), where the preceding char is
            // URL-ish (letter, digit, ':', '/', '.', '-', '%'). The old
            // allowlist (whitespace/backtick/paren only) also rejected CJK
            // punctuation — "截图:`/tmp/shot.png`" and "、`/tmp/x.png`" are how
            // agents actually write, and those images silently rendered as text
            // on the phone while the web console (no boundary check on its
            // absolute-path regex) inlined them fine.
            // (No ':' in the set: a URL's path can never match at its leading
            // "//" — the regex needs a word char after "/" — so any URL-tail
            // match is already guarded by the '/' or alphanumeric before it,
            // while "截图:`/tmp/x.png`" has ':' before the backtick and must pass.)
            if match.range.location > 0 {
                let prev = ns.character(at: match.range.location - 1)
                let urlish = Unicode.Scalar(prev).map {
                    CharacterSet.alphanumerics.contains($0)
                        || $0 == "/" || $0 == "." || $0 == "-" || $0 == "%"
                } ?? true
                if urlish { continue }
            }
            if match.range.location > cursor {
                let before = ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
                if !before.trimmingCharacters(in: .whitespaces).isEmpty { pieces.append(.text(before)) }
            }
            let raw = ns.substring(with: match.range(at: 1))
            pieces.append(.image(raw: raw, alt: (raw as NSString).lastPathComponent))
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            let after = ns.substring(from: cursor)
            if !after.trimmingCharacters(in: .whitespaces).isEmpty { pieces.append(.text(after)) }
        }
        return pieces.isEmpty ? [.text(text)] : pieces
    }

    private static func removeImages(from text: String) -> String {
        text
            .replacingOccurrences(of: #"!\[\[[^\]]+\]\]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"!\[[^\]]*\]\([^)]+\)"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }
}
