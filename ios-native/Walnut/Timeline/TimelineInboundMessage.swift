import Foundation

/// A message the session RECEIVED (a peer's note, a reply, Walnut's notice, a
/// trigger), read just far enough to take Walnut's riders off a person's row.
/// What a received row reads as is `PeerMessagePresentation`'s one line.
///
/// The current wire format is one tag per delivered message:
///
///     <walnut-message kind="peer-note" from="Title [8hex]" title="…" …>
///     BODY
///     </walnut-message>
///
/// Attribute values are XML-escaped and a body can never hold an open or close tag
/// (the server escapes them), so "from the open tag to the FIRST
/// `\n</walnut-message>`" is the body. The web console's parser
/// (`lib/history-session-envelope.ts`) also reads four legacy prose shapes; the
/// phone does not need to: WHO sent a row is the server's word (`sentBy`).
enum TimelineInboundMessage {
    struct Envelope: Equatable {
        let attributes: [String: String]
        let body: String
        /// The sender asked for a reply, and the `Reply when done: …` line that says
        /// how (written for the model) followed the tag and was taken off with it.
        var replyRequested = false
    }

    private static let head = "<walnut-message "
    private static let close = "\n</walnut-message>"

    /// The envelopes a stored row holds, top-down, and whatever text follows them.
    /// nil when the row does not open with one.
    static func parse(_ text: String) -> (envelopes: [Envelope], rest: String)? {
        var envelopes: [Envelope] = []
        var pos = text.startIndex
        while text[pos...].hasPrefix(head) {
            guard let one = envelope(in: text, at: pos) else { break }
            envelopes.append(one.envelope)
            pos = one.end
            while pos < text.endIndex, text[pos].isWhitespace { pos = text.index(after: pos) }
        }
        guard !envelopes.isEmpty else { return nil }
        return (envelopes, String(text[pos...]))
    }

    /// The words of the message that started a session, for its opening row, and which of the
    /// row's `of` envelopes they are (`at`): the first that is a message, else the first notice
    /// (one delivery may carry Walnut's notices beside it). nil when it has no words, or this
    /// build cannot read it.
    static func openingWords(_ text: String) -> (words: String, at: Int, of: Int)? {
        var words: String?
        var at = 0, of = 1
        if let envelopes = parse(text)?.envelopes {
            let messages: Set<String> = ["peer-note", "reply", "trigger"]
            guard let one = envelopes.firstIndex(where: { messages.contains($0.attributes["kind"] ?? "") })
                ?? envelopes.firstIndex(where: { $0.attributes["kind"] == "notification" }) else { return nil }
            (words, at, of) = (envelopes[one].body, one, envelopes.count)
        } else if text.hasPrefix(head) {
            // A long hand-over the server cut ("…") lost its close: its words are what is left.
            guard text.hasSuffix("…"), !text.contains(close), let line = text.firstIndex(of: "\n") else { return nil }
            words = String(text[line...])
        } else {
            words = nativeWords(text)
        }
        let trimmed = words?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : (trimmed, at, of)
    }

    /// The words inside one of Claude Code's own tags, up to the last close: it does not escape them.
    private static func nativeWords(_ text: String) -> String? {
        for tag in ["cross-session-message", "agent-message", "teammate-message"] {
            guard let head = text.range(of: "<\(tag)"),
                  let open = text.range(of: ">\n", range: head.upperBound..<text.endIndex) else { continue }
            let shut = text.range(of: "\n</\(tag)>", options: .backwards)
            if let shut, open.upperBound <= shut.lowerBound { return String(text[open.upperBound..<shut.lowerBound]) }
            if shut == nil, text.hasSuffix("…") { return String(text[open.upperBound...]) }
        }
        return nil
    }

    /// One complete tag starting at `pos`: its attributes, its body, where it ends.
    private static func envelope(in text: String, at pos: String.Index) -> (envelope: Envelope, end: String.Index)? {
        guard let headEnd = text[pos...].firstIndex(of: "\n") else { return nil }
        let headLine = text[pos..<headEnd]
        guard headLine.hasSuffix(">"),
              let closeRange = text.range(of: close, range: headEnd..<text.endIndex) else { return nil }
        // An empty body puts the close right at the head's own newline.
        let bodyStart = text.index(after: headEnd)
        let body = bodyStart <= closeRange.lowerBound ? text[bodyStart..<closeRange.lowerBound] : ""[...]
        // A tag inside means this one never closed and the close belongs to a later one.
        guard !body.contains("\n<walnut-message") else { return nil }
        var envelope = Envelope(attributes: attributes(String(headLine)), body: String(body))
        var end = closeRange.upperBound
        // The one trailer line, and ONLY when the sender asked for a reply (as
        // `parseWalnutTag` on the web): without a request, such a line is the
        // sender's own text and stays.
        if envelope.attributes["kind"] == "peer-note", envelope.attributes["request"] != nil,
           text[end...].hasPrefix("\n" + trailer) {
            envelope.replyRequested = true
            end = text[text.index(after: end)...].firstIndex(of: "\n") ?? text.endIndex
        }
        return (envelope, end)
    }

    private static let trailer = "Reply when done: "

    /// `name="value"`, first occurrence wins, values unescaped.
    static func attributes(_ head: String) -> [String: String] {
        var out: [String: String] = [:]
        let ns = head as NSString
        for match in attributePattern?.matches(in: head, range: NSRange(location: 0, length: ns.length)) ?? [] {
            let name = ns.substring(with: match.range(at: 1))
            if out[name] == nil { out[name] = unescape(ns.substring(with: match.range(at: 2))) }
        }
        return out
    }

    private static let attributePattern = try? NSRegularExpression(pattern: #"([a-z][a-z0-9-]*)="([^"]*)""#)

    private static func unescape(_ s: String) -> String {
        s.replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    // MARK: - Riders

    /// The notes Walnut puts IN FRONT OF a message in the same stored row (its
    /// task moved, a restart, the org changed, a status change of a task it
    /// follows, its wait, a handed-over project, the routing rules, an App's
    /// state), so that a person's words arrive behind them. Port of
    /// `splitLeadingRiders` (`lib/history-walnut-riders.ts`): a CLOSED list, each
    /// rider a complete tag followed by exactly one blank line, and a non-blank
    /// body after them, or no split at all.
    static func splitRiders(_ text: String) -> (riders: [String], body: String)? {
        guard text.hasPrefix(head) else { return nil }
        let run = readRiders(text, from: text.startIndex)
        let body = String(text[run.end...])
        guard !run.riders.isEmpty, !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return (run.riders, body)
    }

    /// Walnut's notes that came AFTER the person's words in one stored line: the
    /// queue hands the CLI the rows waiting for it as one line, in the order they
    /// came, so a person's message followed by status notices before the session
    /// took it reads `words\n\n<notice>\n\n<notice>`. Unsplit, the notices would
    /// stand open under the person's words. Port of
    /// `splitTrailingRiders`: the same closed list, the run must reach the end of the
    /// text, and words must stay in front; else nil.
    static func splitTrailingRiders(_ text: String) -> (body: String, riders: [String])? {
        let sep = "\n\n" + head
        var from = text.startIndex
        while let hit = text.range(of: sep, range: from..<text.endIndex) {
            let body = String(text[..<hit.lowerBound])
            let words = body.trimmingCharacters(in: .whitespacesAndNewlines)
            // Only after words: notes behind another envelope (a delivery's own) stay its row.
            if words.isEmpty || parse(words) != nil { return nil }
            let run = readRiders(text, from: text.index(hit.lowerBound, offsetBy: 2))
            if !run.riders.isEmpty, run.end == text.endIndex { return (body, run.riders) }
            from = text.index(after: hit.lowerBound)
        }
        return nil
    }

    /// The riders that start at `pos`, one after another, each a complete tag on the
    /// closed list followed by a blank line or the end of the text; `end` is where the
    /// run stops (after its last rider's blank line, or the text's end).
    private static func readRiders(_ text: String, from start: String.Index) -> (riders: [String], end: String.Index) {
        var riders: [String] = []
        var pos = start
        while text[pos...].hasPrefix(head) {
            guard let one = envelope(in: text, at: pos), isRider(one.envelope.attributes) else { break }
            let atEnd = text[one.end...].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            guard atEnd || text[one.end...].hasPrefix("\n\n") else { break }
            riders.append(String(text[pos..<one.end]))
            if atEnd { return (riders, text.endIndex) }
            pos = text.index(one.end, offsetBy: 2)
        }
        return (riders, pos)
    }

    /// The web's `RIDER_NOTICE_OUTCOMES`, kept equal by tests/web/walnut-riders-producers.test.ts.
    static let riderOutcomes: Set<String> = [
        "moved", "folder-moved", "restarted", "org-update", "status", "waiting", "handed-over", "timeout", "task-routing-policy", "answer-withdrawn",
        // The status push carries the notices of followed tasks too (status-riding.ts on the server).
        "completed", "error", "stopped", "blocked",
        // Notes that asked for no reply, held for the next message (sessions/quiet-notes.ts), and the
        // notice to their sender that one was dropped unread, or still waits past its max hold
        // (sessions/held-notices-sweep.ts TELL_OUTCOME).
        "quiet-notes", "note-dropped", "note-held",
        // A topic's lines that did not wake the member (topics/topic-text.ts on the server).
        "topic-news",
        // The task's pod was lost and is back at an earlier state (pods/sessions-back.ts on the server).
        "pod-back",
    ]

    private static func isRider(_ attributes: [String: String]) -> Bool {
        if attributes["kind"] == "app-state" { return true }
        return attributes["kind"] == "notification" && attributes["from"] == "Walnut"
            && riderOutcomes.contains(attributes["outcome"] ?? "")
    }
}
