import Foundation

/// Whether a closed end tag is a card line the server reads, the half of the server's
/// `parseCardLine` (`src/lib/card-tag.ts`) the live card needs (threads_card_stream): which thread
/// it names and its state, for the turn's pieces (`CardPairs.pieces`). Read as the live card reads
/// a turn (`readCardTurn(msgs, CARD_STREAM_READ)`, `src/lib/card-stream.ts`): the state in the words he sees or the
/// older ones (`olderState`, the server's `src/lib/card-line-words.ts`), and every attribute a switch
/// may allow (`latest`, `under`, and the line's word on its reply: state="update", `continues`,
/// `replaces`, `same`; stage 3d, 2026-12-10). A line the server refuses is no card, so it adds no words and
/// counts for no thread.
enum CardLineCheck {
    private static let head = "<\(CardTagLines.name)"
    /// `/\s+([a-z_]+)="([^"]*)"/uy`: one attribute, read where the last one ended.
    private static let attribute = InternalLines.js(#"\s+([a-z_]+)="([^"]*)""#)
    private static let threadID = InternalLines.js(#"^th-[0-9a-f]{6,32}\z"#)
    private static let spaces = InternalLines.js(#"\s+"#)
    /// The server's `ATTRIBUTES`, every switched one read as the live card reads them.
    private static let known: Set<String> = ["thread", "state", "needs", "until", "title", "summary", "merge", "seen", "ask", "options",
                                             "kind", "why", "since", "decision", "covers", "supersedes", "words", "apart", "under",
                                             "latest", "continues", "replaces", "same", "follows", "asks", "request", "about", "react", "owed"]
    private static let aliases = ["since_you_wrote": "since", "user_kind": "kind", "user_kind_why": "why", "user_words": "words"]
    private static let needsOnly = ["ask", "options", "kind", "why", "since", "decision", "covers", "supersedes"]
    /// The server's `CARD_STATES` and its `SAID_STATE` ("update", read as working).
    private static let states: Set<String> = ["working", "waiting", "answered", "done", "needs", "update"]
    private static let decisions: Set<String> = ["same", "new"]
    /// A task's decision by its id (the server's `DECISION_ID`).
    private static let decisionID = InternalLines.js(#"^[aA][sS][kK]-[a-zA-Z0-9]{4,12}\z"#)
    /// The decision his `words` answer, a task's or a card's own (the server's `WAITING_ID`).
    private static let waitingID = InternalLines.js(#"^(?:[aA][sS][kK]|[aA][kK])-[a-zA-Z0-9]{4,12}\z"#)
    /// A wait's end: "4h", a date, an ISO time (the server's `UNTIL`).
    private static let untilForm = InternalLines.js(#"^(?:[0-9]+(?:\.[0-9]+)?\s*[mhdMHD]|[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}\S*)?)\z"#)
    /// A request's number as a line names it, "#57" (the server's `REQUEST_NO`).
    private static let requestNo = InternalLines.js(#"^#([1-9][0-9]{0,8})\z"#)
    /// A reply's name as a line names it, "A2" (the server's `REPLY_NAME`).
    private static let replyName = InternalLines.js(#"^[A-Z]{1,4}[0-9]{1,4}\z"#)
    private static let listGaps = InternalLines.js(#"[\s,]+"#)
    /// At most this many requests one line says it continues (the server's `CONTINUES_MAX`).
    private static let continuesMax = 6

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
        guard InternalLines.trimmed(ns.substring(from: at)).isEmpty,
              let older = olderState(got["state"] ?? "", needs: got["needs"], asks: got["ask"] != nil || got["options"] != nil, ends: got["words"] != nil)
        else { return nil }
        // When a wait ends, on a line that waits and in a form the store reads; it changes nothing the live card draws.
        if let until = got["until"], older == "needs" || !["snoozed", "waiting"].contains(got["state"] ?? "") || !InternalLines.test(untilForm, until) { return nil }
        if !older.isEmpty { got["state"] = older }
        got["needs"] = nil
        got["until"] = nil
        let thread = got["thread"] ?? ""
        guard InternalLines.test(threadID, thread) else { return nil }
        if let merge = got["merge"] {
            guard InternalLines.test(threadID, merge), merge != thread else { return nil }
            let answered = got["state"] == "answered"
            let extra = (got["words"] == nil ? 0 : 1) + (answered ? 1 : 0)
            return got.count > 2 + extra ? nil : CardPairs.Line(thread: thread, state: nil, merge: true, saidAnswered: answered)
        }
        let said = got["state"] ?? ""
        guard states.contains(said) else { return nil }
        // state="update" is working to every rule below and to every reader (the server's SAID_STATE);
        // only the replaces check reads the word as written.
        let state = said == "update" ? "working" : said
        if let seen = got["seen"], seen != "yes" { return nil }
        if let covers = got["covers"], covers != "yes" { return nil }
        let needs = state == "needs"
        // Beside his words a decision's id says which one they answer, whatever the state.
        let names = !(got["words"] ?? "").isEmpty && InternalLines.test(waitingID, got["decision"] ?? "")
        if !needs, needsOnly.contains(where: { got[$0] != nil && !(names && $0 == "decision") }) { return nil }
        // With no question of its own its one line of what is newest is the question.
        if needs, ["ask", "latest", "title"].allSatisfy({ (got[$0] ?? "").isEmpty }) { return nil }
        if let decision = got["decision"], !names, !decisions.contains(decision), !InternalLines.test(decisionID, decision) { return nil }
        if let under = got["under"] {
            guard InternalLines.test(threadID, under), under != thread, got["apart"] == nil else { return nil }
        }
        guard placesRead(said: said, continues: got["continues"], replaces: got["replaces"]) else { return nil }
        func says(_ name: String) -> Bool { !InternalLines.trimmed(got[name] ?? "").isEmpty }
        // The question is the first of these that says something (`ask` alone on a line that is no decision).
        let asked = (needs ? ["ask", "latest", "title"] : ["ask"]).lazy.compactMap { got[$0] }.first { !$0.isEmpty }
        return CardPairs.Line(thread: thread, state: state, saysNone: says("owed") || says("react") || (state == "done" && says("words")),
                              asks: !InternalLines.trimmed(asked ?? "").isEmpty)
    }

    /// The older word a line's two facts are read as, where the thread stands (wip, snoozed, done) and whether it
    /// needs him (you, nothing); an older word as it is; nil when the server refuses them. `asks`: it carries a
    /// question or choices. `ends`: his own words that it is over. The server's `olderState`, rule for rule. Pure.
    static func olderState(_ state: String, needs: String?, asks: Bool, ends: Bool) -> String? {
        if let needs, needs != "you", needs != "nothing" { return nil }
        if asks, needs == "nothing" { return nil }
        let word = ["wip", "snoozed", "done"].contains(state)
        // A decision stands on him whatever the work does, so its state may be left out.
        if asks, needs != nil || word { return "needs" }
        if state == "done" { return needs == "nothing" || (ends && needs == nil) ? "done" : "answered" }
        if word { return needs == "you" ? "update" : state == "wip" ? "working" : "waiting" }
        return needs != nil && state.isEmpty ? nil : state
    }

    /// A line's `continues` and `replaces` in the server's form (`saidPlaces`): their form only; whether
    /// each number is a request of the thread is the store's check. `said`: the state as written. Pure.
    private static func placesRead(said: String, continues: String?, replaces: String?) -> Bool {
        if let continues, !requestsRead(continues) { return false }
        if let replaces {
            let named = pieces(replaces, splitBy: spaces)
            guard (1...2).contains(named.count), InternalLines.test(requestNo, named[0]),
                  named.count == 1 || InternalLines.test(replyName, named[1]) else { return false }
            // A correction is of a result or news: never on holding words or a decision.
            guard !["working", "waiting", "needs"].contains(said) else { return false }
        }
        return true
    }

    /// His request numbers as a line names them, "#56 #57", at most `continuesMax` (the server's `requestNumbers`). Pure.
    private static func requestsRead(_ v: String) -> Bool {
        let nos = pieces(v, splitBy: listGaps)
        guard !nos.isEmpty, nos.allSatisfy({ InternalLines.test(requestNo, $0) }) else { return false }
        return Set(nos.map { Int($0.dropFirst()) ?? 0 }).count <= continuesMax
    }

    /// `v` split on `gaps`, empty pieces dropped (JavaScript's `split(re).filter(Boolean)`). Pure.
    private static func pieces(_ v: String, splitBy gaps: NSRegularExpression) -> [String] {
        let ns = v as NSString
        var out: [String] = []
        var from = 0
        for m in gaps.matches(in: v, range: NSRange(location: 0, length: ns.length)) {
            out.append(ns.substring(with: NSRange(location: from, length: m.range.location - from)))
            from = m.range.location + m.range.length
        }
        out.append(ns.substring(from: from))
        return out.filter { !$0.isEmpty }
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
