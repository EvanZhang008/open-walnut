import Foundation

/// Whether a closed end tag is a card line the server reads, the half of the server's
/// `parseCardLine` (`src/lib/card-tag.ts`) the live card needs (threads_card_stream): which thread
/// it names and its state, for the turn's pieces (`CardPairs.pieces`). Read as the live card reads
/// a turn (`readCardTurn(msgs, { reply: true })`): `latest` is an attribute, `under` is not. A line
/// the server refuses is no card, so it adds no words and counts for no thread.
enum CardLineCheck {
    private static let head = "<\(CardTagLines.name)"
    /// `/\s+([a-z_]+)="([^"]*)"/uy`: one attribute, read where the last one ended.
    private static let attribute = InternalLines.js(#"\s+([a-z_]+)="([^"]*)""#)
    private static let threadID = InternalLines.js(#"^th-[0-9a-f]{6,32}\z"#)
    private static let spaces = InternalLines.js(#"\s+"#)
    /// The server's `ATTRIBUTES` as the live card's read knows them (`under` is switched off there).
    private static let known: Set<String> = ["thread", "state", "title", "summary", "merge", "seen", "ask", "options",
                                             "kind", "why", "since", "decision", "words", "apart", "latest"]
    private static let aliases = ["since_you_wrote": "since", "user_kind": "kind", "user_kind_why": "why", "user_words": "words"]
    private static let needsOnly = ["ask", "options", "kind", "why", "since", "decision"]
    private static let states: Set<String> = ["working", "waiting", "answered", "done", "needs"]
    private static let decisions: Set<String> = ["same", "new"]

    /// The tag as a card line, nil when the server refuses it. Pure.
    static func read(_ raw: String) -> CardPairs.Line? {
        let line = InternalLines.trimmed(raw) as NSString
        let headLength = (head as NSString).length
        guard line.hasPrefix(head), line.hasSuffix("/>"), line.length >= headLength + 2 else { return nil }
        let body = line.substring(with: NSRange(location: headLength, length: line.length - headLength - 2))
        let ns = body as NSString
        var got: [String: String] = [:]
        var at = 0
        while at <= ns.length,
              let m = attribute.firstMatch(in: body, options: .anchored, range: NSRange(location: at, length: ns.length - at)) {
            let written = ns.substring(with: m.range(at: 1))
            let name = aliases[written] ?? written
            guard known.contains(name), got[name] == nil else { return nil }
            // Only the values read below matter here, and a summary's kept line breaks are not among them.
            got[name] = oneLine(ns.substring(with: m.range(at: 2)))
            at = m.range.location + m.range.length
        }
        guard InternalLines.trimmed(ns.substring(from: at)).isEmpty else { return nil }
        let thread = got["thread"] ?? ""
        guard InternalLines.test(threadID, thread) else { return nil }
        if let merge = got["merge"] {
            guard InternalLines.test(threadID, merge), merge != thread else { return nil }
            let extra = (got["words"] == nil ? 0 : 1) + (got["state"] == "answered" ? 1 : 0)
            return got.count > 2 + extra ? nil : CardPairs.Line(thread: thread, state: nil)
        }
        let state = got["state"] ?? ""
        guard states.contains(state) else { return nil }
        if let seen = got["seen"], seen != "yes" { return nil }
        let needs = state == "needs"
        if got["words"] != nil, state != "done" { return nil }
        if !needs, needsOnly.contains(where: { got[$0] != nil }) { return nil }
        if needs, (got["ask"] ?? "").isEmpty { return nil }
        if let decision = got["decision"], !decisions.contains(decision) { return nil }
        return CardPairs.Line(thread: thread, state: state)
    }

    /// A value as written, on one line (the server's `oneLine`): its entities read back (`&amp;`
    /// last), white space collapsed, trimmed. Pure.
    private static func oneLine(_ v: String) -> String {
        let decoded = v.replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&apos;", with: "'")
            .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
        let ns = decoded as NSString
        return InternalLines.trimmed(spaces.stringByReplacingMatches(in: decoded, range: NSRange(location: 0, length: ns.length), withTemplate: " "))
    }
}
