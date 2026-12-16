import Foundation

/// Which of a reply's hidden lines are card lines, as the "Hidden by Walnut" fold draws them. Port of
/// the server's `src/lib/card-lines-out.ts` under its own names; both run
/// `tests/fixtures/hidden-lines/no-card-lines.json` (`CardLinesOutCasesTests`). The phone's private
/// `CardTagLines.withoutCardLines` is another rule: it is the strip of what the screen shows.
///
/// While a reply streams in, a card line still being written is drawn nowhere until it closes
/// (`withoutHeldCardLine`): the fold shows it whole or not at all, never half a tag.
enum CardLinesOut {
    private static let head = "<\(CardTagLines.name)"
    private static let headLead = InternalLines.js(#"^ {0,3}<"#)

    enum Mark { case card, held }

    /// The text with every card line taken out, held ones too (the server's `hiddenWithoutCardLines`).
    static func hiddenWithoutCardLines(_ text: String, streaming: Bool = false) -> String {
        guard !text.isEmpty, InternalLines.has(text, "<") else { return text }
        let lines = InternalLines.lines(text)
        let marks = marks(lines, streaming: streaming)
        return lines.indices.filter { marks[$0] == nil }.map { lines[$0] }.joined(separator: "\n")
    }

    /// Hidden text still being written, its card line still being written held back (the server's
    /// `withoutHeldCardLine`). Every whole line stays.
    static func withoutHeldCardLine(_ text: String) -> String {
        guard !text.isEmpty, InternalLines.has(text, "<") else { return text }
        let lines = InternalLines.lines(text)
        let marks = marks(lines, streaming: true)
        return lines.indices.filter { marks[$0] != .held }.map { lines[$0] }.joined(separator: "\n")
    }

    /// Whether a hidden item holds card lines only, of any shape (the server's `isCardLinesOnly`).
    static func isCardLinesOnly(_ item: String) -> Bool {
        !InternalLines.trimmed(item).isEmpty && InternalLines.trimmed(hiddenWithoutCardLines(item)).isEmpty
    }

    /// A line of its own that is so far a start of a card line ("<", "<walnut-c", `<walnut-card t`).
    private static func startOfHead(_ line: String) -> Bool {
        InternalLines.test(headLead, InternalLines.bare(line))
            && (CardOpenInline.startsWith(head, InternalLines.trimmed(line)) || CardTagLines.startsAsCardLine(line))
    }

    /// Each line: `.card` a card line, `.held` one still being written (only with `streaming`), else nil
    /// (the server's `cardLineMarks`).
    private static func marks(_ lines: [String], streaming: Bool) -> [Mark?] {
        let outside = MessageAboutTag.outsideFence(lines.map(InternalLines.bare))
        var marks = [Mark?](repeating: nil, count: lines.count)
        for s in CardTagLines.spans(lines) {
            if s.open && streaming {
                for i in s.start..<lines.count { marks[i] = .held }
            } else {
                for i in s.start...s.end { marks[i] = .card }
            }
        }
        for (i, l) in lines.enumerated() where marks[i] == nil && outside[i] && (CardOpenInline.movesOpening(l) || CardTagLines.startsAsCardLine(l)) {
            marks[i] = .card
        }
        let last = lines.count - 1
        if streaming, last >= 0, outside[last], startOfHead(lines[last]) || CardOpenInline.startsAt(lines[last]) > 0 {
            marks[last] = .held
        }
        return marks
    }
}
