import Foundation

/// The live turn of one session as the phone's stream gives it (experiment threads_card_stream),
/// kept as the web's cache keeps its blocks: one text per message of the turn (a tool call between
/// two stretches of words starts a new one), main lane only. The server already leaves out what he
/// never reads in the chat (a reply held for its language or sent back: src/web/session-event-sse.ts),
/// so nothing here hides more. Pure: `OrgCardStreamLive` feeds it the stream's frames and reads it.
///
/// A turn ends at its result or error, and the next words or tool call are a new turn's even with no
/// `turn-start` between them: the server sends one only when the status flips to running, and it
/// stays running between turns while a background command or a wake-up waits (the web moves its
/// boundary at the result and the error the same way: session-cache.ts `completedLen`).
///
/// Read once per change: the messages before the one still being written are read into the pair
/// carry once (`CardStream.read`), and a long message being written is cut at a blank line where
/// reading it in two parts gives the same words (`split`), so a read costs the newest words only.
struct OrgCardTurnFeed {
    /// A message being written past this many more bytes is cut, when it can be, at a blank line.
    static let foldBytes = 16_384
    /// Messages not read yet (no Threads view on screen) are kept up to this many bytes, oldest dropped.
    static let pendingMax = 2_000_000
    /// How much of the turn's first message tells one turn from another (UTF-16 units).
    static let headMax = 200

    /// The attach snapshot's live turn, digested off the main thread (`SessionConversationStore`).
    struct Seed: Equatable {
        var texts: [String] = []
        /// The texts hold the turn from its start (none dropped for the bound).
        var fromStart = true
        var firstHead = ""
        /// How many messages the turn has (dropped ones too).
        var count = 0
        /// A tool call came after its last words: the next words are a new message.
        var endsOnTool = false
        /// The server's boundary of the live region (its `completedLen`).
        var from = 0

        /// The live turn's main-lane texts, the newest kept within `pendingMax`. Pure.
        static func of(_ texts: [String], endsOnTool: Bool, from: Int) -> Seed {
            var kept: [String] = []
            var bytes = 0
            for t in texts.reversed() {
                if !kept.isEmpty, bytes + t.utf8.count > OrgCardTurnFeed.pendingMax { break }
                kept.append(t)
                bytes += t.utf8.count
            }
            let whole = kept.count == texts.count
            return Seed(texts: kept.reversed(), fromStart: whole, firstHead: whole ? head(texts.first ?? "") : "",
                        count: texts.count, endsOnTool: endsOnTool, from: from)
        }
    }

    /// Bytes a message being written grows by before the next cut is tried (tests read every one).
    var foldAt = OrgCardTurnFeed.foldBytes

    /// Where the turn began, counted up per turn (the web's `completedLen` at its start).
    private(set) var completedLen = 0
    private(set) var isStreaming = false
    /// Counted up at every change, so a read with nothing new is skipped.
    private(set) var rev = 0
    /// The last turn ended: the next words or tool call start a new one.
    private(set) var newTurnNext = false
    /// Words of this turn came while the switch was off: none of it is read (the next turn is).
    private(set) var blind = false
    private(set) var count = 0
    private(set) var firstHead = ""
    private(set) var fromStart = true
    private var serverFrom: Int?
    private var carry = CardPairs.Carry()
    private var pending: [String] = []
    private var pendingBytes = 0
    private var last: String?
    /// The last message still takes the deltas (no tool call came after it).
    private var open = false
    private(set) var folded = false
    private var foldTriedAt = 0

    static func head(_ s: String) -> String { String(s.prefix(headMax)) }

    private mutating func clearTexts() {
        carry = .init()
        pending = []
        pendingBytes = 0
        last = nil
        open = false
        folded = false
        foldTriedAt = 0
    }

    private mutating func nextTurn() {
        completedLen += 1
        clearTexts()
        count = 0
        firstHead = ""
        fromStart = true
        serverFrom = nil
        blind = false
        newTurnNext = false
    }

    private mutating func push(_ text: String) {
        pending.append(text)
        pendingBytes += text.utf8.count
        while pendingBytes > Self.pendingMax, !pending.isEmpty {
            pendingBytes -= pending.removeFirst().utf8.count
            fromStart = false
        }
    }

    mutating func turnStarted() {
        nextTurn()
        isStreaming = true
        rev += 1
    }

    /// A text delta of the main lane. `keep`: the switch is on (off, only where the turn stands is kept).
    mutating func delta(_ d: String, keep: Bool = true) {
        guard !d.isEmpty else { return }
        if newTurnNext { nextTurn() }
        isStreaming = true
        rev += 1
        guard keep, !blind else {
            blind = true
            clearTexts()
            return
        }
        if open, last != nil {
            last?.append(d)
        } else {
            if let l = last { push(l) }
            last = d
            open = true
            count += 1
        }
        if count == 1, !folded, firstHead.utf16.count < Self.headMax, let l = last { firstHead = Self.head(l) }
    }

    mutating func toolStarted() {
        if newTurnNext { nextTurn() }
        open = false
        isStreaming = true
        rev += 1
    }

    /// A turn-end check sent the turn's last reply back to be written again (the stream's
    /// `reply-sent-back` frame; `words`: that reply as the stream sent it). Its words leave the message
    /// being written, as they leave the chat, and the rewrite goes on in that message (the web's card
    /// reads the turn without the reply: card-stream.ts). When they are not the end of that message, or
    /// part of it was read already (`folded`), nothing of the turn is read from here on: a card of the
    /// reply he must not read never shows, and the stored card comes at the turn's end.
    mutating func tookBack(_ words: String) {
        let gone = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !gone.isEmpty, !blind, !newTurnNext, let l = last else { return }
        rev += 1
        var kept = Substring(l)
        while let c = kept.last, c.isWhitespace || c.isNewline { kept.removeLast() }
        guard !folded, kept.hasSuffix(gone) else {
            blind = true
            clearTexts()
            return
        }
        kept.removeLast(gone.count)
        while let c = kept.last, c.isWhitespace || c.isNewline { kept.removeLast() }
        // Words that stay end their paragraph: the rewrite is a block of its own, as in the chat.
        last = kept.isEmpty ? "" : String(kept) + "\n\n"
        open = true
        foldTriedAt = 0
        if count == 1 { firstHead = Self.head(String(kept)) }
    }

    /// The turn's result or error.
    mutating func ended() {
        open = false
        isStreaming = false
        newTurnNext = true
        rev += 1
    }

    /// The attach snapshot. The same turn only when both stream, both hold it from its start, the
    /// server's boundary is the one it gave before, and the snapshot goes on from what is held (its
    /// first words are the turn's first words, it has at least as many messages); anything else is a
    /// new turn, so no stored card of an older turn is taken for the one running now.
    mutating func seeded(_ seed: Seed, streaming: Bool, keep: Bool = true) {
        let same = isStreaming && streaming && !newTurnNext && !blind && fromStart && seed.fromStart && count > 0
            && seed.count >= count && !firstHead.isEmpty && seed.firstHead.utf16.starts(with: firstHead.utf16)
            && (serverFrom.map { $0 == seed.from } ?? true)
        if same { clearTexts() } else { nextTurn() }
        serverFrom = seed.from
        if keep {
            for t in seed.texts.dropLast() { push(t) }
            last = seed.texts.last
            count = seed.count
            firstHead = seed.firstHead
            fromStart = seed.fromStart && fromStart
            open = !seed.endsOnTool && last != nil
        } else {
            blind = !seed.texts.isEmpty
        }
        isStreaming = streaming
        newTurnNext = !streaming
        rev += 1
    }

    /// The turn's cards now (`ended`: nothing is still being written). Reads what came since the
    /// last read only.
    mutating func cards(ended: Bool) -> OrgCardStream.LiveCards {
        guard !blind, var l = last else { return .none }
        for p in pending { carry = CardStream.read(CardOpenInline.alone(p), carry) }
        pending = []
        pendingBytes = 0
        if l.utf8.count - foldTriedAt >= foldAt {
            // Read as two only where that gives the very same words: the head holds no end line and ends
            // inside an open pair, so every end line is read in the tail with the message's others (one
            // line per thread, the line count, the words above a line), and the tail goes on with the
            // threads the head opened (`goesOn`: a second opening of one is the fault it is in one message).
            if let cut = Self.split(l),
               case var read = CardStream.read(CardOpenInline.alone(cut.head), carry), read.current >= 0 {
                read.goesOn = true
                carry = read
                l = cut.tail
                last = l
                folded = true
                foldTriedAt = 0
            } else {
                foldTriedAt = l.utf8.count
            }
        }
        return OrgCardStream.cardsOf(CardStream.parts(last: l, after: carry), ended: ended)
    }

    /// Where a message may be read as two with the very same words: the last blank line that stands
    /// outside a code fence and outside every card tag, between a line that ends in words and one
    /// that starts with words (each part's words are trimmed, and a blank line is what joins two
    /// messages' words, so nothing else changes), and above every end line, so the message's end
    /// lines are read together. Nil when the message has no such line. Pure.
    static func split(_ text: String) -> (head: String, tail: String)? {
        let lines = InternalLines.lines(text)
        guard lines.count >= 3 else { return nil }
        let bare = lines.map(InternalLines.bare)
        let outside = MessageAboutTag.outsideFence(bare)
        let spans = InternalLines.has(text, "<\(CardTagLines.name)") ? CardTagLines.spans(lines) : []
        // Nothing a trim would take at the edge the cut makes (the server's whitespace, as trimmed reads it).
        func endsInWords(_ l: String) -> Bool { !l.isEmpty && InternalLines.trimmed("x" + l).utf16.count == l.utf16.count + 1 }
        func startsWithWords(_ l: String) -> Bool { !l.isEmpty && InternalLines.trimmed(l + "x").utf16.count == l.utf16.count + 1 }
        // The first end line (any tag that is no opening line): the cut stands above it.
        let firstEnd = spans.first { !$0.closed || CardPairs.openingOf(CardPairs.tagOf(lines, $0)) == nil }?.start ?? lines.count
        var i = min(lines.count - 2, firstEnd - 2)
        while i >= 1 {
            if bare[i].isEmpty, outside[i], endsInWords(bare[i - 1]), startsWithWords(bare[i + 1]),
               !spans.contains(where: { $0.start < i && ($0.open || $0.end >= i) }) {
                return (lines[..<i].joined(separator: "\n"), lines[(i + 1)...].joined(separator: "\n"))
            }
            i -= 1
        }
        return nil
    }
}
