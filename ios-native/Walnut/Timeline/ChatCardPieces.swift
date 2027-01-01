import Foundation

/// A reply cut into what the chat draws with thread cards in it (experiment `threads_chat_cards`): its
/// words in place, and each thread's part as one card. The phone's side of the web's
/// `src/lib/card-chat-pieces.ts`, over the phone's own card readers (`CardTagLines`, `CardPairs`,
/// `CardOpenInline`), never a second parser.
///
/// Two sources, never a guess by words:
///  - a reply still written here, or just ended, still holds its card lines (`read`);
///  - a saved row says itself which of its words are whose (`ChatMessage.cards`, `cut`).
/// Neither: the reply is drawn as it is without cards. Pure.
enum ChatCardPieces {
    enum Piece: Equatable {
        case words(String)
        /// `closed`: its end line came (false: its words are still being written).
        case card(thread: String, text: String, closed: Bool)
    }

    /// Whether the text holds a card line at all: the cheap look before any of this.
    static func holdsLines(_ text: String) -> Bool { InternalLines.has(text, "<\(CardTagLines.name)") }

    // MARK: - From the card lines

    /// The pieces of a reply as written, or nil when no thread has a part in it. Its opening line starts a
    /// thread's words, which run to the next card line; an end line with no opening takes the words above it, and of the
    /// lines of several cards the one whose they are (`CardPairs.shared`).
    /// `streaming`: a tag that started and has not closed is cut off with what follows it.
    static func read(_ raw: String, streaming: Bool = false) -> [Piece]? {
        guard holdsLines(raw) else { return nil }
        var lines = InternalLines.lines(CardOpenInline.alone(raw))
        var spans = CardPairs.withoutEmptyOpenings(lines, CardTagLines.spans(lines))
        if streaming, let open = spans.first(where: { $0.open }) {
            lines = Array(lines.prefix(open.start))
            spans = CardPairs.withoutEmptyOpenings(lines, CardTagLines.spans(lines))
        }
        guard !spans.isEmpty else { return nil }
        var out: [Piece] = []
        var writing: String?
        var opened: Set<String> = []
        var at = 0
        func words(to end: Int) -> String { blankTrimmed(lines[min(at, end)..<end].map(InternalLines.bare)) }
        func add(_ piece: Piece) {
            switch piece {
            case .words(let text) where text.isEmpty: return
            // A card with no words is one only while they may still come.
            case .card(_, let text, let closed) where closed && !shows(text): return
            default: out.append(piece)
            }
        }
        /// The end lines of `spans` from `n` on that stand right below the same words.
        func run(_ n: Int) -> [CardPairs.Line] {
            var end = n
            while end + 1 < spans.count, lines[(spans[end].end + 1)..<spans[end + 1].start].allSatisfy({ InternalLines.trimmed($0).isEmpty }) { end += 1 }
            return spans[n...end].filter(\.closed).compactMap { CardPairs.cardLine(CardPairs.tagOf(lines, $0)) }
        }
        let worded = Set(spans.indices.filter { n in
            let from = n == 0 ? 0 : spans[n - 1].end + 1
            return !lines[from..<spans[n].start].allSatisfy { InternalLines.trimmed($0).isEmpty }
        }.compactMap { CardPairs.cardLine(CardPairs.tagOf(lines, spans[$0]))?.thread })
        for (n, span) in spans.enumerated() {
            let text = words(to: span.start)
            at = span.end + 1
            let tag = CardPairs.tagOf(lines, span)
            if span.closed, let opening = CardPairs.openingOf(tag) {
                add(writing.map { .card(thread: $0, text: text, closed: true) } ?? .words(text))
                if case .thread(let id) = opening { writing = id; opened.insert(id) } else { writing = nil }
                continue
            }
            if let thread = writing {
                add(.card(thread: thread, text: text, closed: true))
            } else if span.closed, shows(text), let thread = CardPairs.shared(run(n), worded: worded) ?? CardPairs.cardLine(tag)?.thread, !opened.contains(thread) {
                add(.card(thread: thread, text: text, closed: true))
            } else {
                add(.words(text))
            }
            writing = nil
        }
        let rest = words(to: lines.count)
        add(writing.map { .card(thread: $0, text: rest, closed: false) } ?? .words(rest))
        return out.contains { if case .card = $0 { return true } else { return false } } ? oneCardEach(out) : nil
    }

    /// The threads the card lines of a text name, opening or end line.
    static func threads(in raw: String) -> Set<String> {
        guard holdsLines(raw), let pieces = read(raw, streaming: true) else { return [] }
        return Set(pieces.compactMap { if case .card(let thread, _, _) = $0 { return thread } else { return nil } })
    }

    /// One card per thread, at its first part's place: a later part's words join it, a blank line between.
    private static func oneCardEach(_ pieces: [Piece]) -> [Piece] {
        var out: [Piece] = []
        var place: [String: Int] = [:]
        for piece in pieces {
            guard case .card(let thread, let text, let closed) = piece else { out.append(piece); continue }
            if let at = place[thread], case .card(_, let first, _) = out[at] {
                out[at] = .card(thread: thread, text: [first, text].filter { !$0.isEmpty }.joined(separator: "\n\n"), closed: closed)
            } else {
                place[thread] = out.count
                out.append(piece)
            }
        }
        return out
    }

    /// Words the screen shows: a tasks line or a turn marker alone is none.
    private static func shows(_ text: String) -> Bool {
        !InternalLines.trimmed(TimelineTurnMarker.strip(text, listHidden: false)).isEmpty
    }

    /// Blank lines off both ends; the first line's own indent stays (an indented code block).
    private static func blankTrimmed(_ lines: [String]) -> String {
        var from = 0, to = lines.count
        while from < to, InternalLines.trimmed(lines[from]).isEmpty { from += 1 }
        while to > from, InternalLines.trimmed(lines[to - 1]).isEmpty { to -= 1 }
        return InternalLines.trimmedEnd(lines[from..<to].joined(separator: "\n"))
    }

    // MARK: - From the offsets of a saved row

    /// Where the cards of a reply as `written` stand in `text`, the words its row keeps (the server's
    /// `replyCardPlaces`): for the row the phone draws itself between a turn's end and the saved one.
    static func places(written: String, text: String) -> [ReplyCardPlace]? {
        guard !text.isEmpty, let pieces = read(written) else { return nil }
        let lines: [(line: String, card: Int?)] = pieces.enumerated().flatMap { i, piece -> [(String, Int?)] in
            let (words, card): (String, Int?) = switch piece { case .words(let t): (t, nil); case .card(_, let t, _): (t, i) }
            return InternalLines.lines(words).map { (InternalLines.trimmedEnd($0), card) }.filter { !$0.0.isEmpty }
        }
        var shown: [(line: String, from: Int, to: Int)] = []
        var at = 0
        for l in InternalLines.lines(text) {
            let line = InternalLines.trimmedEnd(l)
            if !line.isEmpty { shown.append((line, at, at + line.utf16.count)) }
            at += l.utf16.count + 1
        }
        var runs: [Int: [ReplyCardPlace.Run]] = [:]
        var next = 0
        var open: Int?
        for (n, s) in shown.enumerated() {
            let last = n == shown.count - 1
            while next < lines.count, !standsAs(lines[next].line, s.line, first: n == 0, last: last) { next += 1 }
            // A line that is none of the reply's: nothing is said, and it is drawn plain.
            guard next < lines.count else { if last, s.line == cutMark { break }; return nil }
            let card = lines[next].card
            next += 1
            if let card {
                if open == card { runs[card]![runs[card]!.count - 1].to = s.to } else { runs[card, default: []].append(.init(from: s.from, to: s.to)) }
            }
            open = card
        }
        let out = runs.sorted { $0.key < $1.key }.compactMap { card, runs -> ReplyCardPlace? in
            guard case .card(let thread, _, _) = pieces[card], let first = runs.first else { return nil }
            return ReplyCardPlace(thread: thread, from: first.from, to: first.to, also: runs.count > 1 ? Array(runs.dropFirst()) : nil)
        }
        return out.isEmpty ? nil : out
    }

    /// What a clipped text ends with.
    private static let cutMark = "\u{2026}"

    /// Line `raw` of the reply stands as `shown` in the row: the first may have lost its start, the last its end.
    private static func standsAs(_ raw: String, _ shown: String, first: Bool, last: Bool) -> Bool {
        if raw == shown || (first && raw.hasSuffix(shown)) { return true }
        return last && shown.hasSuffix(cutMark) && raw.hasPrefix(String(shown.dropLast()))
    }

    /// The pieces of a saved row's `text` by the server's `cards`. Nil (drawn plain) when they do not fit it.
    static func cut(_ text: String, _ cards: [ReplyCardPlace]?) -> [Piece]? {
        guard let cards, !cards.isEmpty else { return nil }
        let ns = text as NSString
        let runs = cards.enumerated().flatMap { c, card in
            ([ReplyCardPlace.Run(from: card.from, to: card.to)] + (card.also ?? [])).map { (card: c, run: $0) }
        }.sorted { $0.run.from < $1.run.from }
        var at = 0
        for r in runs {
            guard r.run.from >= at, r.run.to > r.run.from, r.run.to <= ns.length else { return nil }
            at = r.run.to
        }
        func words(_ from: Int, _ to: Int) -> String {
            blankTrimmed(InternalLines.lines(ns.substring(with: NSRange(location: from, length: to - from))))
        }
        var out: [Piece] = []
        at = 0
        for r in runs {
            let before = words(at, r.run.from)
            if !before.isEmpty { out.append(.words(before)) }
            out.append(.card(thread: cards[r.card].thread, text: words(r.run.from, r.run.to), closed: true))
            at = r.run.to
        }
        let rest = words(at, ns.length)
        if !rest.isEmpty { out.append(.words(rest)) }
        return oneCardEach(out)
    }

    /// The pieces of a message that is no longer live: by its own `cards`, else by the card lines it still holds.
    static func of(_ message: ChatMessage) -> [Piece]? {
        guard mayHold(message) else { return nil }
        return message.cards == nil ? read(message.text) : cut(message.text, message.cards)
    }

    /// The server holds the row: its time is the server's, not this phone's.
    static func isSaved(_ message: ChatMessage) -> Bool {
        !message.id.hasPrefix("provisional-") && !message.id.hasPrefix(sentRun)
    }
    private static let sentRun = "sent-run-"

    /// The cheap look, for every row of every build: the row says its cards, or it is the part of a running
    /// turn that a message sent meanwhile closed (`SessionSentRuns`), the one row kept as written.
    static func mayHold(_ message: ChatMessage) -> Bool {
        message.kind == nil && !message.isUser && (message.cards != nil || message.id.hasPrefix(sentRun))
    }
}

/// The threads whose parts replies hold, asked on every build and every update of the page: a saved row says
/// them itself, and a text is read for its card lines once for each it holds.
struct ChatCardNames {
    private var kept: [String: (text: String, threads: [String])] = [:]
    private var live = (text: "", line: 0, threads: Set<String>())
    /// How often a text was read whole.
    private(set) var reads = 0

    /// Those of a message that is no longer live, in no order that matters.
    mutating func of(_ m: ChatMessage) -> [String] {
        guard ChatCardPieces.mayHold(m) else { return [] }
        if let cards = m.cards { return cards.map(\.thread) }
        if let had = kept[m.id], had.text == m.text { return had.threads }
        reads += 1
        let found = ChatCardPieces.threads(in: m.text).sorted()
        kept[m.id] = (m.text, found)
        return found
    }

    /// Those of the reply being written. It only grows, so they change by a card line alone: it is read again
    /// when the line that was last, or one since, has the start of one.
    mutating func of(live text: String) -> Set<String> {
        guard !text.isEmpty else { live = ("", 0, []); return [] }
        let was = live.text.utf8, now = text.utf8
        if was.count == now.count, live.text == text { return live.threads }
        let grew = now.count > was.count && !live.text.isEmpty && Self.meets(was, now)
        let from = grew ? now.index(now.startIndex, offsetBy: live.line) : now.startIndex
        let tail = now[from...], tag = Self.lastTag(tail)
        if !grew || tag != nil {
            reads += 1
            live.threads = ChatCardPieces.threads(in: text)
        }
        // On from the last line, or from a card line that has not closed yet.
        let open = tag.flatMap { tail[$0...].contains(UInt8(ascii: ">")) ? nil : $0 }
        live.text = text
        live.line = now.distance(from: now.startIndex, to: open ?? tail.lastIndex(of: UInt8(ascii: "\n")) ?? from)
        return live.threads
    }

    private static let tag = Array("<\(CardTagLines.name)".utf8)
    /// Where the last card line in the end of a text starts, one that came in part only among them.
    private static func lastTag(_ tail: Substring.UTF8View) -> String.Index? {
        var end = tail.endIndex
        while let at = tail[..<end].lastIndex(of: UInt8(ascii: "<")) {
            let there = tail[at...].prefix(tag.count)
            if there.elementsEqual(tag.prefix(there.count)) { return at }
            end = at
        }
        return nil
    }

    /// The text goes on where it stood (a long one may lose its head as it grows).
    private static func meets(_ was: String.UTF8View, _ now: String.UTF8View) -> Bool {
        let n = min(32, was.count), end = now.index(now.startIndex, offsetBy: was.count)
        return was.suffix(n).elementsEqual(now[now.index(end, offsetBy: -n)..<end])
    }
}
