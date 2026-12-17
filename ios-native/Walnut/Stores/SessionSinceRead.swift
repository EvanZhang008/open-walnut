import Foundation

/// The seam between the rows a session page holds and the answer to a `since` read.
///
/// The page asks a fresh read to reach back to its newest saved row (`since`), so the
/// answer overlaps what is on screen and the two are stitched by time. Two things break
/// that when the computer that leads is away and a replica answers from the tail of the
/// session's file:
///  - its window can stop short of `since`: every row of the answer is then later than
///    everything held, and the page took that for a hole and replaced itself with the
///    answer's few rows (2026-12-14 and 12-16: a page of 146 rows became 11 when the app
///    came back to the foreground);
///  - the two builders stamp one reply differently. The leader stamps every row of a
///    reply with the reply's first line; the replica stamps each row with its own line,
///    and writes no row for the reasoning. A reply that begins with reasoning then has
///    its tool and text rows later in the replica's answer than the `since` the page
///    sends, so an answer that did reach `since` also starts after everything held, with
///    the reply's rows in it again.
///
/// The server says whether an answer reached `since` (`SessionTranscript.sinceReached`).
/// One that did leaves no hole: the held rows stay above it (`heldAbove`). One that did
/// not, or cannot say, is joined with the page above it before it is applied
/// (`startPastThePage`, `joined`). At every seam a reply is drawn once
/// (`notBroughtAgain`).
@MainActor
enum SessionSinceRead {
    // MARK: - An answer that reached `since`

    /// The held rows that stand above an answer that reached `since`: every row older
    /// than `since`, and the rows stamped `since` or later that the answer does not
    /// begin with again.
    static func heldAbove(_ held: [ChatMessage], since: String, incoming: [ChatMessage]) -> [ChatMessage] {
        let at = held.indices.filter { held[$0].createdAt >= since }
        guard !at.isEmpty else { return held }
        let again = broughtAgain(at.map { held[$0] }, by: incoming)
        guard !again.isEmpty else { return held }
        let gone = Set(again.map { at[$0] })
        return held.indices.filter { !gone.contains($0) }.map { held[$0] }
    }

    // MARK: - An answer that did not

    /// The time of the answer's first row when the answer starts after every row held
    /// and rows exist above it; nil when it overlaps the page, is the whole session, or
    /// either is empty.
    static func startPastThePage(_ answer: SessionTranscript, held: [ChatMessage]) -> String? {
        guard answer.truncated, !held.isEmpty, let first = answer.messages.first?.timestamp,
              !held.contains(where: { $0.createdAt >= first }) else { return nil }
        return first
    }

    /// The answer with the page above it in front, as one answer. The page above keeps
    /// only rows older than the answer's first. When the answer is a replica's own
    /// (`rich: false`) and the page above is not, the two were stamped differently: the
    /// last reply of the page above can be the one the answer begins inside, with its
    /// later rows in both, and those are taken once.
    ///
    /// `headLeaderStamped`: the joined rows begin with a reply the page above holds
    /// whole, stamped as the leader stamps. Not when the page above is only the reply the
    /// answer begins inside: that reply then goes on in the answer under later stamps.
    static func joined(above: SessionTranscript, answer: SessionTranscript)
        -> (transcript: SessionTranscript, headLeaderStamped: Bool) {
        guard let first = answer.messages.first?.timestamp else { return (answer, false) }
        var older = above.messages.filter { $0.timestamp < first }
        guard let last = older.last?.timestamp else { return (answer, false) }
        let from = (older.lastIndex(where: { $0.timestamp != last }) ?? -1) + 1
        if above.rich != false, answer.rich == false {
            let again = broughtAgain(older[from...].map { SessionConversationStore.row(from: $0) },
                                     by: answer.messages.map { SessionConversationStore.row(from: $0) })
            older = Array(older[..<from]) + older[from...].enumerated().filter { !again.contains($0.offset) }.map(\.element)
        }
        let joined = SessionTranscript(sessionId: answer.sessionId, exportedAt: answer.exportedAt,
                                       truncated: above.truncated, messages: older + answer.messages,
                                       pageable: answer.pageable, rich: answer.rich)
        return (joined, above.rich != false && from > 0)
    }

    // MARK: - One reply, once

    /// One builder, a window that begins inside a run of rows sharing a timestamp: the
    /// rows of that run the window does not hold, each of its rows at that timestamp
    /// standing for one of them, wherever it stands.
    static func cutOff(_ run: [ChatMessage], by window: [ChatMessage]) -> [ChatMessage] {
        let listHidden = ServerClientSettings.shared.listHidden
        var free = window.map { Words($0, listHidden: listHidden) }
        return run.filter { row in
            let words = Words(row, listHidden: listHidden)
            guard let j = free.firstIndex(where: { words.same($0) }) else { return true }
            free.remove(at: j)
            return false
        }
    }

    /// The held rows older than another builder's `window` that holds none of them at its
    /// first time: the window begins inside the newest reply among them (the leader
    /// stamped that reply's rows with its first line, the window's builder stamps each
    /// later), so the rows of that reply the window begins with are not kept twice.
    static func aboveAWindowBegunInsideAReply(_ older: [ChatMessage], window: [ChatMessage]) -> [ChatMessage] {
        guard let last = older.last?.createdAt else { return older }
        let from = (older.lastIndex(where: { $0.createdAt != last }) ?? -1) + 1
        let kept = notBroughtAgain(Array(older[from...]), by: window)
        return kept.count == older.count - from ? older : Array(older[..<from]) + kept
    }

    /// `run` (the rows of the reply at a seam, as the leader stamped them) without the
    /// ones another builder's `answer` begins with again.
    static func notBroughtAgain(_ run: [ChatMessage], by answer: [ChatMessage]) -> [ChatMessage] {
        let again = broughtAgain(run, by: answer)
        return again.isEmpty ? run : run.enumerated().filter { !again.contains($0.offset) }.map(\.element)
    }

    /// The places in `run` of the rows `answer` begins with again. The answer's rows are
    /// walked from its first: each takes one row of the run that reads the same, in any
    /// order (the two builders can order a reply's text and tool call differently), and
    /// the walk ends at the first row that takes none. So only the rows the answer
    /// STARTS with count: the same call later in the turn is another call. A message is
    /// never taken: it carries one time in both builders, and a second "ok" is a second
    /// message.
    private static func broughtAgain(_ run: [ChatMessage], by answer: [ChatMessage]) -> Set<Int> {
        let listHidden = ServerClientSettings.shared.listHidden
        var left: [(Int, Words)] = run.enumerated().compactMap { i, row in
            row.isUser && row.kind == nil ? nil : (i, Words(row, listHidden: listHidden))
        }
        var again: Set<Int> = []
        for row in answer {
            guard !left.isEmpty, !(row.isUser && row.kind == nil) else { break }
            let words = Words(row, listHidden: listHidden)
            guard let j = left.firstIndex(where: { $0.1.same(words) }) else { break }
            again.insert(left[j].0)
            left.remove(at: j)
        }
        return again
    }

    /// What a row reads as, worked out once: its role and kind; for a tool call or a
    /// line of reasoning its name and detail; for text the words as drawn
    /// (`SessionOwedRows.words`: a replica's copy keeps the lines Walnut hides; `listHidden`: the
    /// experiment threads_list_hidden as the phone reads it now, both rows compared under it).
    private struct Words {
        let role: String
        let kind: ChatMessage.Kind?
        let detail: String?
        let raw: String
        let drawn: String

        init(_ row: ChatMessage, listHidden: Bool) {
            role = row.role
            kind = row.kind
            detail = row.detail
            raw = row.text
            drawn = row.kind == nil && !row.isUser ? SessionOwedRows.words(row.text, listHidden: listHidden).text : row.text
        }

        /// Whether two rows are one row of the session. Text is the same when its drawn
        /// words are, or when one is the other's clipped copy (a slim read ends a reply
        /// longer than `slimTextMax` in "…").
        func same(_ other: Words) -> Bool {
            guard role == other.role, kind == other.kind else { return false }
            if kind != nil { return raw == other.raw && detail == other.detail }
            if drawn.isEmpty || other.drawn.isEmpty { return raw == other.raw }
            return drawn == other.drawn || Self.clipped(drawn, of: other.drawn) || Self.clipped(other.drawn, of: drawn)
        }

        /// `short` is `whole` cut at the slim limit and ended in "…". Compared in Unicode
        /// scalars: the server cuts on a code-point boundary, which can fall inside a
        /// grapheme cluster.
        private static func clipped(_ short: String, of whole: String) -> Bool {
            guard whole.utf16.count > SessionConversationStore.slimTextMax else { return false }
            let head = short.unicodeScalars
            guard head.count > 1, head.last == "\u{2026}" else { return false }
            return whole.unicodeScalars.starts(with: head.dropLast())
        }
    }
}
