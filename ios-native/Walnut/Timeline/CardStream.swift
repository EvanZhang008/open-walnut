import Foundation

/// The live card (experiment threads_card_stream): which thread's words a turn that may still
/// stream holds so far. Port of the server's `src/lib/card-stream.ts` (`cardStreamParts`), read by
/// the reader's own pair rule across the turn's messages (`CardPairs`, the server's
/// `readCardTurn`), so the words a card shows while they are written are the words it keeps. Both
/// sides run `tests/fixtures/card-stream/cases.json` (`CardStreamCasesTests` here,
/// `tests/lib/card-stream-cases.test.ts` there).
enum CardStream {
    private static let head = "<\(CardTagLines.name)"

    /// One thread's words of a turn that may still stream: `closed` once its end line came.
    struct Part: Equatable, Decodable {
        let thread: String
        let words: String
        let closed: Bool
    }

    /// The threads' words of a turn so far, its messages oldest first (the server's
    /// `cardStreamParts`). A tag that has started and not closed at the end ends the text there;
    /// the words still being written show no step of a tag. Pure.
    static func parts(_ texts: [String]) -> [Part] {
        guard let last = texts.last, texts.contains(where: { InternalLines.has($0, head) }) else { return [] }
        // An opening written inline goes on a line of its own first, as the reader reads it.
        let before = texts.dropLast().map(CardOpenInline.alone).reduce(CardPairs.Carry()) { read($1, $0) }
        return parts(last: last, after: before)
    }

    /// The same read with the turn's earlier messages already read (`carry`, each message given to
    /// `read` after `CardOpenInline.alone`), so a live read takes only the message still being
    /// written. `parts(texts)` is this over all but the last. Pure.
    static func parts(last: String, after carry: CardPairs.Carry) -> [Part] {
        var msg = CardOpenInline.alone(last)
        let lines = InternalLines.lines(msg)
        if let cut = CardTagLines.spans(lines).first(where: { $0.open }) {
            msg = lines.prefix(cut.start).joined(separator: "\n")
        }
        let carry = read(msg, carry)
        return carry.segs.enumerated().map { i, seg in
            // Its words by the turn's rule (CardTurnJoin): every message's line for it so far, then,
            // while its line has not come, the words being written, below them.
            var pieces = carry.pieces.filter { $0.thread == seg.thread }
            if !seg.taken {
                // What an earlier message left open for it stands above them, as in the stored part (CardPairs `segWords`).
                let words = CardTurnJoin.leftOpen(seg.thread, seg.before, InternalLines.trimmed(i == carry.current ? soFar(CardPairs.segText(seg)) : CardPairs.segText(seg)))
                // Words that so far only say an earlier piece again wait until they differ: whole, they take its place.
                if !pieces.contains(where: { $0.words != words && CardTurnJoin.startsWithWords($0.words, words) }) {
                    pieces.append(.init(thread: seg.thread, words: words))
                }
            }
            return Part(thread: seg.thread, words: CardTurnJoin.join(pieces), closed: seg.taken)
        }
    }

    /// One message of the turn read with what the ones before it left open: the server's
    /// `readCardTags(text, { reply: true, carry })`, its `carry` alone. Pure.
    static func read(_ text: String, _ carry: CardPairs.Carry) -> CardPairs.Carry {
        let src = CardOpenInline.alone(text)
        let lines = InternalLines.lines(src)
        let spans = InternalLines.has(src, head) ? CardPairs.withoutEmptyOpenings(lines, CardTagLines.spans(lines)) : []
        // A message with no tag still goes on the words a thread opened in an earlier one.
        if spans.isEmpty { return CardPairs.pairs(lines, [], [], carry) }
        let opening = spans.map { $0.closed ? CardPairs.openingOf(CardPairs.tagOf(lines, $0)) : nil }
        // A turn is read by pairs once an opening came; a message with none and none before it adds no
        // pair's words, only its lines' parts, each the text above it (the server's `partsOf`).
        guard opening.contains(where: { $0 != nil }) || !carry.segs.isEmpty else { return linesRead(lines, spans, carry) }
        return CardPairs.pairs(lines, spans, opening, carry)
    }

    /// A message read with no pairs: each closed line's part is the text between the tag before it
    /// (or the start) and it, a line with only blank lines above it sharing the part above (none of
    /// it its own words: `bare`). Words the lines of several cards stand under are the one's that can
    /// be told (`CardPairs.shared`), else no card's. Pure.
    private static func linesRead(_ lines: [String], _ spans: [CardTagLines.Span], _ carry: CardPairs.Carry) -> CardPairs.Carry {
        var c = carry
        var read: [(line: CardPairs.Line?, words: String, own: Bool)] = []
        /// Each run of tags below the same words.
        var runs: [[Int]] = []
        var from = 0
        var last = ""
        for s in spans {
            let text = InternalLines.trimmed(lines[from..<s.start].map(InternalLines.bare).joined(separator: "\n"))
            if !text.isEmpty { last = text }
            from = s.end + 1
            if !text.isEmpty { runs.append([]) }
            if !runs.isEmpty { runs[runs.count - 1].append(read.count) }
            read.append((s.closed ? CardPairs.cardLine(CardPairs.tagOf(lines, s)) : nil, last, !text.isEmpty))
        }
        let worded = Set(read.filter(\.own).compactMap { $0.line?.thread })
        for run in runs {
            let named = run.filter { read[$0].line != nil }
            guard let has = CardPairs.shared(named.compactMap { read[$0].line }, worded: worded) else { continue }
            for n in named where read[n].line?.thread != has { read[n] = (read[n].line, "", false) }
            if let to = named.first(where: { read[$0].line?.thread == has }) { read[to].own = true }
        }
        let parts = read.compactMap { r in r.line.map { CardPairs.Read(line: $0, words: r.words, bare: !r.own) } }
        c.pieces += CardPairs.pieces(parts, ends: spans.count)
        c.had = CardPairs.had(c.had, lines, spans)
        return c
    }

    /// The words still being written (the server's `soFar`): no step of a tag, a line that so far
    /// is any start of one ("<", "<walnut-") too. Pure.
    private static func soFar(_ words: String) -> String {
        let shown = CardTagLines.strip(words, streaming: true)
        let ns = shown as NSString
        let cut = ns.range(of: "\n", options: [.literal, .backwards]).location
        let last = InternalLines.trimmed(cut == NSNotFound ? shown : ns.substring(from: cut + 1))
        let kept = !last.isEmpty && CardOpenInline.startsWith(head, last) ? (cut == NSNotFound ? "" : ns.substring(to: cut)) : shown
        return InternalLines.trimmed(kept)
    }
}
