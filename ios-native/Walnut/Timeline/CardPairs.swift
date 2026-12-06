import Foundation

/// Which words of a turn belong to which thread when it holds opening lines
/// (`<walnut-card open="th-..."/>`; experiment threads_card_stream). Port of the server's
/// `src/lib/card-pairs.ts`, the half the live card needs: each thread's words and whether its end
/// line took them. The faults the server tells the session, and the text outside every pair, are
/// the server's alone and not ported.
///
/// Span by span (`CardTagLines.spans`), over the turn's messages in order: an opening starts its
/// thread's words, which run to the next opening line or the next end line of any thread, across
/// messages; an end line of a thread whose words are not taken yet takes them. A second opening of
/// a thread in ONE message, or a malformed one, starts words that are no card's (and a second
/// opening's end line is not read). An opening in a LATER message of the turn than its thread's
/// last one starts a new pair for it, and so does a later message's end line, with words above it
/// and no opening, for a thread an earlier message's pair closed: its words are that message's
/// part, which joins the earlier ones by the turn's rule (`CardTurnJoin`, the server's
/// `joinTurnWords`; each part a `Carry.pieces` entry). A pair an earlier message left open keeps
/// its words as holding words (`before`) until new ones come.
enum CardPairs {
    private static let threadID = InternalLines.js(#"^th-[0-9a-f]{6,32}\z"#)
    private static let openAttr = InternalLines.js(#"\sopen="([^"]*)""#)
    private static let hasThread = InternalLines.js(#"\sthread=""#)
    private static let aloneShape = InternalLines.js(#"^<walnut-card\s+open="[^"]*"\s*/>\z"#)
    private static let named = InternalLines.js(#"\sthread="([^"]*)""#)
    private static let spaces = InternalLines.js(#"\s+"#)
    private static let stateAttr = InternalLines.js(#"\sstate="([^"]*)""#)
    private static let mergeAttr = InternalLines.js(#"\smerge=""#)
    /// The states a card line may carry (the server's `CARD_STATES`).
    private static let cardStates: Set<String> = ["working", "waiting", "answered", "done", "needs"]
    /// Card lines one reply may hold (the server's `CARD_MAX`): more is a status list, none read.
    private static let cardMax = 6

    /// A span read as an opening line (the server's `Opening`, its fault's message left out).
    enum Opening: Equatable {
        case thread(String)
        case fault
    }

    /// One thread opened in the turn: its words, a chunk per message, and whether its end line took them.
    struct Seg: Equatable {
        let thread: String
        var chunks: [String]
        var taken: Bool
        /// A pair of it an earlier message left open: its words, holding words shown until new ones come.
        var before: String?
    }

    /// What a turn's earlier messages leave open for the next one (the server's `PairCarry`:
    /// `segs`, `current`, `again`, `broken`).
    struct Carry: Equatable {
        var segs: [Seg] = []
        /// The thread whose words the text goes on now (-1: none).
        var current = -1
        /// Threads opened a second time: the next end line of each is not read.
        var again: [String] = []
        /// The words now are a pair's that is not read (a thread opened again, a malformed opening).
        var broken = false
        /// Each message's card line with words, oldest first: its thread, its part and whether its
        /// state keeps the work open (the server's `turnPiecesOf` over the turn's reads).
        var pieces: [CardTurnJoin.Piece] = []
    }

    /// Whether one whole card tag is an opening line (the server's `openingOf`): nil for an end
    /// line or any other tag. Pure.
    static func openingOf(_ tag: String) -> Opening? {
        let ns = tag as NSString
        let flat = InternalLines.trimmed(spaces.stringByReplacingMatches(in: tag, range: NSRange(location: 0, length: ns.length), withTemplate: " "))
        guard let value = group(openAttr, flat), !InternalLines.test(hasThread, flat) else { return nil }
        guard InternalLines.test(aloneShape, flat), InternalLines.test(threadID, value) else { return .fault }
        return .thread(value)
    }

    /// A thread's words (the server's `segText`): its chunks, each trimmed, a blank line between messages. Pure.
    static func segText(_ seg: Seg) -> String {
        seg.chunks.map(InternalLines.trimmed).filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// The pairs of one message's lines (the server's `cardPairs`, its `carry`). `spans`: every card
    /// tag; `opening`: each span read with `openingOf` (nil for an end line or a tag not closed);
    /// `carry`: what the turn's earlier messages left. Pure.
    static func pairs(_ lines: [String], _ spans: [CardTagLines.Span], _ opening: [Opening?], _ carry: Carry) -> Carry {
        var c = carry
        // The threads this message opened: a second opening of one of them is a fault; of any other, a start over.
        var openedHere = Set<String>()
        // The threads whose words an end line of this message took: a second line for one is no start over.
        var takenHere = Set<String>()
        var chunk: [String]?
        func flush() {
            if let chunk, c.current >= 0 { c.segs[c.current].chunks.append(chunk.joined(separator: "\n")) }
            chunk = nil
        }
        func onText(_ from: Int, _ to: Int) {
            guard to > from, c.current >= 0 else { return }
            chunk = (chunk ?? []) + lines[from..<to].map(InternalLines.bare)
        }
        // This message's end lines read as card lines, each with its part (the server's `parts`).
        var read: [Read] = []
        var pos = 0
        for (n, s) in spans.enumerated() {
            // Where this span's words start: a line that starts its thread over takes them.
            let from = pos
            onText(pos, s.start)
            pos = s.end + 1
            if let o = opening[n] {
                flush()
                c.current = -1
                c.broken = false
                guard case .thread(let thread) = o else { c.broken = true; continue }
                if let prior = c.segs.firstIndex(where: { $0.thread == thread }) {
                    if !openedHere.contains(thread) {
                        // Opened in an earlier message of the turn: a new pair here, its words this message's part.
                        openedHere.insert(thread)
                        // A second opening in its earlier message no longer drops this message's line.
                        c.again.removeAll { $0 == thread }
                        // Its pair left open there: those words are holding words the live card keeps until new ones come.
                        let left = c.segs[prior].taken ? nil : had(c.segs[prior])
                        c.segs[prior] = Seg(thread: thread, chunks: [], taken: false, before: left)
                        c.current = prior
                        continue
                    }
                    c.broken = true
                    if !c.again.contains(thread) { c.again.append(thread) }
                    continue
                }
                openedHere.insert(thread)
                c.segs.append(Seg(thread: thread, chunks: [], taken: false))
                c.current = c.segs.count - 1
                continue
            }
            // An end line: the words open now stop here, and its own thread's words, if not taken, are its part.
            flush()
            let inside = c.current >= 0
            let wasBroken = c.broken
            c.current = -1
            c.broken = false
            // A tag that never closed is not read: it takes no thread's words.
            guard s.closed, let thread = group(named, tagOf(lines, s)) else { continue }
            if let again = c.again.firstIndex(of: thread) { c.again.remove(at: again); continue }
            let line = cardLine(tagOf(lines, s))
            if let seg = c.segs.firstIndex(where: { $0.thread == thread && !$0.taken }) {
                c.segs[seg].taken = true
                takenHere.insert(thread)
                if let line { read.append(Read(line: line, words: segText(c.segs[seg]))) }
                continue
            }
            if let line { read.append(Read(line: line, words: "")) }
            // Its pair closed in an earlier message: this line's part is the words above it here (the turn's rule joins them).
            guard let closed = c.segs.firstIndex(where: { $0.thread == thread && $0.taken }),
                  !inside, !wasBroken, !openedHere.contains(thread), !takenHere.contains(thread) else { continue }
            let words = InternalLines.trimmed(lines[from..<s.start].map(InternalLines.bare).joined(separator: "\n"))
            guard !words.isEmpty else { continue }
            c.segs[closed] = Seg(thread: thread, chunks: [words], taken: true)
            takenHere.insert(thread)
            // Its card line was read above with no words: this line's part is these.
            if let line { read[read.count - 1] = Read(line: line, words: words) }
        }
        onText(pos, lines.count)
        flush()
        c.pieces += pieces(read, ends: spans.indices.filter { opening[$0] == nil }.count)
        return c
    }

    /// The thread id a card line names (`thread="th-..."`), nil for none or another shape. Pure.
    static func thread(of tag: String) -> String? {
        group(named, tag).flatMap { InternalLines.test(threadID, $0) ? $0 : nil }
    }

    /// A closed end line read as a card line (the half of the server's `parseCardLine` the live card
    /// needs): the thread it names, and its state, nil for a merge line, which speaks for none.
    struct Line: Equatable { let thread: String; let state: String? }
    /// One message's card line and its part.
    struct Read { let line: Line; let words: String }

    /// A closed tag as a card line: nil when it names no thread id, or carries no card's state and no merge. Pure.
    static func cardLine(_ tag: String) -> Line? {
        guard let thread = thread(of: tag) else { return nil }
        if InternalLines.test(mergeAttr, tag) { return Line(thread: thread, state: nil) }
        guard let state = group(stateAttr, tag), cardStates.contains(state) else { return nil }
        return Line(thread: thread, state: state)
    }

    /// One message's pieces of the turn (the server's `turnPiecesOf` over the cards `readCardTags`
    /// reads): every card line that speaks for its thread with words, but none of a thread two lines
    /// of the message name ("one line per thread") and none when the message holds more end lines
    /// than a reply may (`CARD_MAX`, 6). Pure.
    static func pieces(_ read: [Read], ends: Int) -> [CardTurnJoin.Piece] {
        guard ends <= cardMax else { return [] }
        let times = Dictionary(read.map { ($0.line.thread, 1) }, uniquingKeysWith: +)
        return read.compactMap { r in
            guard times[r.line.thread] == 1, let state = r.line.state, !r.words.isEmpty else { return nil }
            return CardTurnJoin.Piece(thread: r.line.thread, words: r.words, held: CardTurnJoin.holdingStates.contains(state))
        }
    }

    /// The words a thread had when a later message starts it over: its own, else the ones it kept.
    private static func had(_ seg: Seg) -> String? {
        let words = segText(seg)
        if !words.isEmpty { return words }
        return seg.before.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// A span's whole text, its lines' "\r" ends left out (the server's `tagOf`).
    static func tagOf(_ lines: [String], _ s: CardTagLines.Span) -> String {
        lines[s.start...s.end].map(InternalLines.bare).joined(separator: "\n")
    }

    private static func group(_ re: NSRegularExpression, _ s: String) -> String? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)),
              m.range(at: 1).location != NSNotFound else { return nil }
        return ns.substring(with: m.range(at: 1))
    }
}
