import Foundation

/// One message's words in a row that holds those of several.
struct SaidPart: Codable, Equatable, Hashable, Sendable {
    var saidFor: String?
    let text: String
}

/// Words a session said aloud beside its running step (`WalnutAPI.voiceAnswerBeside`), drawn from the moment
/// they are read until the transcript has their row (role `aside`), which it writes once the step ends.
struct SaidBeside: Equatable {
    /// The bubble of the message they answer, and the id its transcript row carries.
    let bubbleID: String
    let messageID: String
    /// The message whose words were never said: these answer it too, and stand alone.
    let instead: String?
    let row: ChatMessage

    static let role = "aside"

    init(words: String, bubbleID: String, messageID: String, instead: String? = nil, createdAt: String) {
        self.bubbleID = bubbleID
        self.messageID = messageID
        self.instead = instead
        row = ChatMessage(id: "beside-\(messageID)", role: Self.role, text: words, createdAt: createdAt, kind: nil)
    }

    /// Those the transcript has no row for yet.
    static func notIn(_ history: [ChatMessage], _ said: [SaidBeside]) -> [SaidBeside] {
        let drawn = Set(placed(said, in: history).map(\.id))
        return said.filter { one in
            drawn.contains(one.row.id) || !history.contains { $0.isUser && $0.walnutMessageId == one.messageID }
        }
    }

    /// Each right after the message it answers. One whose message left the page, or whose own row came, is not drawn.
    static func placed(_ said: [SaidBeside], in history: [ChatMessage]) -> [ChatMessage] {
        let all = apart(history)
        // Said once, by a later answer: that one alone is shown.
        let never = Set(all.flatMap { $0.saidInstead ?? [] } + said.compactMap(\.instead))
        let rows = never.isEmpty ? all : all.filter { row in row.role != role || !(row.saidFor.map(never.contains) ?? false) }
        let said = said.filter { !never.contains($0.messageID) }
        guard !said.isEmpty else { return rows }
        var out = rows
        // The rows the transcript has already, from the newest back: each stands for one of these.
        var landed = rows.lastIndex { $0.role == role }
        for one in said.reversed() {
            if rows.contains(where: { $0.saidFor == one.messageID }) { continue }
            guard let at = out.lastIndex(where: { $0.isUser && ($0.id == one.bubbleID || $0.walnutMessageId == one.messageID) }) else { continue }
            if let row = landed, row > at {
                landed = rows[..<row].lastIndex { $0.role == role }
                continue
            }
            out.insert(one.row, at: at + 1)
        }
        return out
    }

    /// The server hands a session his messages and the words said beside its step as one line when they all still
    /// waited to go in: his words stay his bubble, the session's get their own row, as when they went in apart.
    /// So are the words of several, where the line holds no words of his (`saidParts`).
    static func apart(_ rows: [ChatMessage]) -> [ChatMessage] {
        guard rows.contains(where: { holdsBoth($0) || $0.saidParts != nil }) else { return rows }
        return rows.flatMap { row -> [ChatMessage] in
            if let parts = row.saidParts, !parts.isEmpty {
                return parts.enumerated().map { n, part in
                    var one = ChatMessage(id: n == 0 ? row.id : "\(row.id)-\(n)", role: role, text: part.text,
                                          createdAt: row.createdAt, kind: nil)
                    one.saidFor = part.saidFor
                    if n == 0 { (one.saidInstead, one.walnutMessageId, one.opensTurn) = (row.saidInstead, row.walnutMessageId, row.opensTurn) }
                    return one
                }
            }
            guard holdsBoth(row) else { return [row] }
            var own = "", asides: [ChatMessage] = [], from = row.text.startIndex
            while let note = row.text.range(of: noteOpens, options: .regularExpression, range: from..<row.text.endIndex),
                  let end = row.text.range(of: "\n</walnut-message>", range: note.upperBound..<row.text.endIndex) {
                own += row.text[from..<note.lowerBound]
                let words = row.text[note.upperBound..<end.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
                var aside = ChatMessage(id: "\(row.id)-aside" + (asides.isEmpty ? "" : "-\(asides.count)"), role: role,
                                        text: words, createdAt: row.createdAt, kind: nil)
                aside.saidFor = attribute("answers", of: row.text[note])
                aside.saidInstead = attribute("instead", of: row.text[note]).map { [$0] }
                asides.append(aside)
                from = end.upperBound
            }
            guard !asides.isEmpty else { return [row] }
            own = (own + row.text[from...]).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !own.isEmpty else { return asides }
            var his = row
            his.text = own
            return [his] + asides
        }
    }

    /// Walnut's note around the words (src/core/sessions/voice-aside.ts `saidAloudNote`), up to its first line.
    private static let noteOpens = #"(?m)^<walnut-message [^\n]*from="Walnut"[^\n]*outcome="said-aloud"[^\n]*>\n"#

    /// A message's id as the note's opening line has it.
    private static func attribute(_ name: String, of note: Substring) -> String? {
        guard let at = note.range(of: " \(name)=\""), let end = note[at.upperBound...].firstIndex(of: "\"") else { return nil }
        return String(note[at.upperBound..<end])
    }

    private static func holdsBoth(_ row: ChatMessage) -> Bool {
        row.isUser && row.kind == nil && row.text.contains(#" outcome="said-aloud""#)
    }
}
