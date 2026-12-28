import Foundation

/// Words a session said aloud beside its running step (`WalnutAPI.voiceAnswerBeside`), drawn from the moment
/// they are read until the transcript has their row (role `aside`), which it writes once the step ends.
struct SaidBeside: Equatable {
    /// The bubble of the message they answer, and the id its transcript row carries.
    let bubbleID: String
    let messageID: String
    let row: ChatMessage

    static let role = "aside"

    init(words: String, bubbleID: String, messageID: String, createdAt: String) {
        self.bubbleID = bubbleID
        self.messageID = messageID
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
        let rows = apart(history)
        guard !said.isEmpty else { return rows }
        var out = rows
        // The rows the transcript has already, from the newest back: each stands for one of these.
        var landed = rows.lastIndex { $0.role == role }
        for one in said.reversed() {
            guard let at = out.lastIndex(where: { $0.isUser && ($0.id == one.bubbleID || $0.walnutMessageId == one.messageID) }) else { continue }
            if let row = landed, row > at {
                landed = rows[..<row].lastIndex { $0.role == role }
                continue
            }
            out.insert(one.row, at: at + 1)
        }
        return out
    }

    /// The server hands a session the message and the words said beside its step as one line when both still
    /// waited to go in: his words stay his bubble, the session's get their own row, as when they went in apart.
    static func apart(_ rows: [ChatMessage]) -> [ChatMessage] {
        guard rows.contains(where: holdsBoth) else { return rows }
        return rows.flatMap { row -> [ChatMessage] in
            guard holdsBoth(row), let note = row.text.range(of: noteOpens, options: .regularExpression),
                  let end = row.text.range(of: "\n</walnut-message>", range: note.upperBound..<row.text.endIndex) else { return [row] }
            let words = row.text[note.upperBound..<end.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            let own = (row.text[..<note.lowerBound] + row.text[end.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            let aside = ChatMessage(id: "\(row.id)-aside", role: role, text: words, createdAt: row.createdAt, kind: nil)
            guard !own.isEmpty else { return [aside] }
            var his = row
            his.text = own
            return [his, aside]
        }
    }

    /// Walnut's note around the words (src/core/sessions/voice-aside.ts `saidAloudNote`), up to its first line.
    private static let noteOpens = #"(?m)^<walnut-message [^\n]*from="Walnut"[^\n]*outcome="said-aloud"[^\n]*>\n"#

    private static func holdsBoth(_ row: ChatMessage) -> Bool {
        row.isUser && row.kind == nil && row.text.contains(#" outcome="said-aloud""#)
    }
}
