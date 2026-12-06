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
/// last one starts that thread over, and so does a later message's end line, with words above it
/// and no opening, for a thread an earlier message's pair closed: the new words are the card, and
/// until they come the thread keeps the words it had (`before`).
enum CardPairs {
    private static let threadID = InternalLines.js(#"^th-[0-9a-f]{6,32}\z"#)
    private static let openAttr = InternalLines.js(#"\sopen="([^"]*)""#)
    private static let hasThread = InternalLines.js(#"\sthread=""#)
    private static let aloneShape = InternalLines.js(#"^<walnut-card\s+open="[^"]*"\s*/>\z"#)
    private static let named = InternalLines.js(#"\sthread="([^"]*)""#)
    private static let spaces = InternalLines.js(#"\s+"#)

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
        /// A thread a later message started over: the words it had, shown until new ones come.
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
                        // Opened in an earlier message of the turn: it starts over here (the live card keeps the words it had until new ones come).
                        openedHere.insert(thread)
                        // A second opening in its earlier message no longer drops this message's line.
                        c.again.removeAll { $0 == thread }
                        c.segs[prior] = Seg(thread: thread, chunks: [], taken: false, before: had(c.segs[prior]))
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
            if let seg = c.segs.firstIndex(where: { $0.thread == thread && !$0.taken }) {
                c.segs[seg].taken = true
                takenHere.insert(thread)
                continue
            }
            // Its pair closed in an earlier message: this line starts it over with the words above it here.
            guard let closed = c.segs.firstIndex(where: { $0.thread == thread && $0.taken }),
                  !inside, !wasBroken, !openedHere.contains(thread), !takenHere.contains(thread) else { continue }
            let words = InternalLines.trimmed(lines[from..<s.start].map(InternalLines.bare).joined(separator: "\n"))
            guard !words.isEmpty else { continue }
            c.segs[closed] = Seg(thread: thread, chunks: [words], taken: true, before: had(c.segs[closed]))
            takenHere.insert(thread)
        }
        onText(pos, lines.count)
        flush()
        return c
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
