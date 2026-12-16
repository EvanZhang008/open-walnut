import Foundation

/// Which of a reply's hidden lines are card lines, as the "Hidden by Walnut" fold draws them. Port of
/// the server's `src/lib/card-lines-out.ts` under its own names; both run
/// `tests/fixtures/hidden-lines/no-card-lines.json` (`CardLinesOutCasesTests`). The phone's private
/// `CardTagLines.withoutCardLines` is another rule: it is the strip of what the screen shows.
///
/// While a reply streams in, its held end (a card line or a tasks line still being written) is drawn
/// nowhere until it closes (`liveHiddenLines`): the fold shows it whole or not at all, never half a tag.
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

    /// The hidden text of a reply still being written less its held end (the server's
    /// `withoutHeldLines`): the lines of `raw` (the reply as written so far) from where its end is held
    /// on: its last line, a card tag that is open or that the last line ends, a tasks line still being
    /// written or one over several lines the last line closes. Those lines come off the hidden text's end
    /// only where they stand there, in their order, so a whole line is never taken.
    static func withoutHeldLines(_ hidden: String, raw: String) -> String {
        guard !hidden.isEmpty else { return hidden }
        let lines = InternalLines.lines(raw)
        let last = lines.count - 1
        var from = last
        for s in CardTagLines.spans(lines) where s.open || s.end == last { from = Swift.min(from, s.start) }
        if InternalLines.has(raw, "<walnut-about") {
            if let about = MessageAboutTag.heldAt(raw, lines: lines) { from = Swift.min(from, lines.count - about.lines) }
            // A tag over several lines the open last line closes, outside code.
            if MessageAboutTag.outsideFence(lines.map(InternalLines.bare))[last] { from = Swift.min(from, MessageAboutTag.start(lines, last)) }
        }
        let held = lines[from...].map(InternalLines.trimmed).filter { !$0.isEmpty }
        let out = InternalLines.lines(hidden)
        var end = out.count
        let blank = { (k: Int) -> Bool in InternalLines.trimmed(out[k]).isEmpty }
        while end > 0 && blank(end - 1) { end -= 1 }
        var k = held.count - 1
        while k >= 0, end > 0, InternalLines.trimmed(out[end - 1]) == held[k] {
            end -= 1
            while end > 0 && blank(end - 1) { end -= 1 }
            k -= 1
        }
        return out[..<end].joined(separator: "\n")
    }

    /// The lines of a reply still being written that the "Hidden by Walnut" fold under it shows, given
    /// what its row shows (the server's `liveHiddenLines`): the lines the strips took out, less its held
    /// end. The tasks line is none of them, whole or still written: it is off the reply before the diff.
    static func liveHiddenLines(raw: String, shown: String) -> String {
        withoutHeldLines(HiddenLines.of(raw: MessageAboutTag.strip(raw, streaming: true), shown: shown), raw: raw)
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
