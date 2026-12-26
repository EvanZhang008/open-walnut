import Foundation

/// What a request of his is called on its box: one line over his own words, said once.
///
/// The node writes that line in two places: beside his message (`OrgThreadMessage.asks`), and as the first
/// line of its answer ("You asked: ...", in his language). An answer that opens with it gives it up to the
/// title, so nothing is lost and nothing is said twice; every other answer stands whole. 2026-12-25: two
/// reviewers of the page on real data could not tell a request from the next one, or his words from the answer.
///
/// A box of a Request the server names (`OrgThreadHeadings`) has that title, and the one line about it.
enum OrgThreadRequestTitle {
    struct Drawn: Equatable {
        /// Nil: no one wrote one, and his own words head the box.
        var title: String?
        /// One grey line under the title.
        var about: String? = nil
        /// The answer without the line that became the title.
        var text: String?
    }

    /// `whole`: the answer was written before his eyes on this box, so its words stay as they came.
    static func of(_ box: OrgThreadBoxes.Box, whole: Bool = false, place: OrgThreadHeadings.Place? = nil) -> Drawn {
        if let place { return of(box, whole: whole, in: place) }
        guard !box.messages.isEmpty else { return Drawn(title: nil, text: box.text) }
        if !whole, let text = box.text, let opening = opening(text) { return Drawn(title: opening.line, text: opening.rest) }
        let asks = box.messages.lazy.compactMap { $0.asks?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
        guard let asks, !box.messages.contains(where: { OrgThreadEntries.flat($0.text) == OrgThreadEntries.flat(asks) }),
              // An answer that keeps its own such lines says it already.
              whole || box.text?.components(separatedBy: "\n").contains(where: { head($0) != nil }) != true else { return Drawn(title: nil, text: box.text) }
        return Drawn(title: asks, text: box.text)
    }

    /// The heading over the box's first message. The line an answer opens with goes only where the same words
    /// are drawn over it; else it stays, as the title of a box that has no heading.
    private static func of(_ box: OrgThreadBoxes.Box, whole: Bool, in place: OrgThreadHeadings.Place) -> Drawn {
        let d = Drawn(title: place.first?.title, about: place.first?.about, text: box.text)
        guard !whole, let text = box.text, let opening = opening(text) else { return d }
        if (place.above + box.messages.map(\.text)).contains(where: { same($0, opening.line) }) {
            return Drawn(title: d.title, about: d.about, text: opening.rest)
        }
        return place.isEmpty && !box.messages.isEmpty ? Drawn(title: opening.line, text: opening.rest) : d
    }

    /// His words `m` are the title right over them, to the letter: once is enough.
    static func isTitle(_ m: OrgThreadMessage, _ title: String?) -> Bool {
        title.map { OrgThreadEntries.flat($0) == OrgThreadEntries.flat(m.text) } == true
    }

    /// The same words, whatever the white space, the case and the mark at the end.
    static func same(_ a: String, _ b: String) -> Bool {
        func bare(_ s: String) -> String { OrgThreadEntries.flat(s).lowercased().trimmingCharacters(in: ends) }
        let a = bare(a)
        return !a.isEmpty && a == bare(b)
    }
    private static let ends = CharacterSet(charactersIn: " .?!\u{2026}\u{3002}\u{FF1F}\u{FF01}")

    /// The question an answer opens with, on a line of its own over its words; nil when it opens with none, or
    /// answers several (each keeps its line over its own answer).
    static func opening(_ text: String) -> (line: String, rest: String)? {
        let lines = text.components(separatedBy: "\n")
        guard let at = lines.firstIndex(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }),
              let head = head(lines[at]), let line = question(head) else { return nil }
        let after = Array(lines[(at + 1)...])
        let rest = after.joined(separator: "\n").trimmingCharacters(in: .newlines)
        guard !rest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !after.contains(where: { self.head($0) != nil }) else { return nil }
        return (line, rest)
    }

    /// The heads the wording asks for ("You asked:", "You want:"), in the languages it is written in.
    private static let heads = ["You asked", "You want", "\u{4F60}\u{95EE}", "\u{4F60}\u{8981}"]

    /// The marks before such a head on `line`, and what follows its colon; nil on any other line.
    private static func head(_ line: String) -> (marks: String, after: String)? {
        let marks = line.prefix { "#*_ \t".contains($0) }
        let s = line.dropFirst(marks.count)
        guard let head = heads.first(where: { s.hasPrefix($0) }) else { return nil }
        let rest = s.dropFirst(head.count).trimmingCharacters(in: .whitespaces)
        guard let colon = rest.first, colon == ":" || colon == "\u{FF1A}" else { return nil }
        return (marks.filter { $0 != " " && $0 != "\t" && $0 != "#" }, rest.dropFirst().trimmingCharacters(in: .whitespaces))
    }

    /// The question alone, when the line holds nothing else: a bold that opened before the head ends right
    /// after its colon, or with the line. Only that mark is taken off.
    private static func question(_ h: (marks: String, after: String)) -> String? {
        var s = h.after
        switch h.marks {
        case "": break
        case "**" where s.hasPrefix("**"): s.removeFirst(2)
        case "**" where s.hasSuffix("**") && s.components(separatedBy: "**").count == 2: s.removeLast(2)
        default: return nil
        }
        s = s.trimmingCharacters(in: .whitespaces)
        return s.isEmpty ? nil : s
    }
}
