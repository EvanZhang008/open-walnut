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
            let words = i == carry.current ? soFar(CardPairs.segText(seg)) : CardPairs.segText(seg)
            // A thread a later message started over keeps the words it had until the new ones come (CardPairs).
            return Part(thread: seg.thread, words: words.isEmpty ? seg.before ?? "" : words, closed: seg.taken)
        }
    }

    /// One message of the turn read with what the ones before it left open: the server's
    /// `readCardTags(text, { reply: true, carry })`, its `carry` alone. Pure.
    static func read(_ text: String, _ carry: CardPairs.Carry) -> CardPairs.Carry {
        let src = CardOpenInline.alone(text)
        let lines = InternalLines.lines(src)
        let spans = InternalLines.has(src, head) ? CardTagLines.spans(lines) : []
        // A message with no tag still goes on the words a thread opened in an earlier one.
        if spans.isEmpty { return CardPairs.pairs(lines, [], [], carry) }
        let opening = spans.map { $0.closed ? CardPairs.openingOf(CardPairs.tagOf(lines, $0)) : nil }
        // A turn is read by pairs once an opening came; a message with none and none before it adds no words.
        guard opening.contains(where: { $0 != nil }) || !carry.segs.isEmpty else { return carry }
        return CardPairs.pairs(lines, spans, opening, carry)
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
