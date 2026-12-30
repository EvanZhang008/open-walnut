import Foundation

/// What a request of his is called on its box: one line over his own words, said once.
///
/// The node writes that line beside his message (`OrgThreadMessage.asks`). An answer always stands whole:
/// no line of it is read for a title, so none is taken out of it.
///
/// A box of a Request the server names (`OrgThreadHeadings`) has that title, and the one line about it.
enum OrgThreadRequestTitle {
    struct Drawn: Equatable {
        /// Nil: no one wrote one, and his own words head the box.
        var title: String?
        /// One grey line under the title.
        var about: String? = nil
        /// The answer, whole.
        var text: String?
    }

    static func of(_ box: OrgThreadBoxes.Box, place: OrgThreadHeadings.Place? = nil) -> Drawn {
        if let place { return Drawn(title: place.first?.title, about: place.first?.about, text: box.text) }
        let asks = box.messages.lazy.compactMap { $0.asks?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
        let said = asks.map { a in box.messages.contains { OrgThreadEntries.flat($0.text) == OrgThreadEntries.flat(a) } } == true
        return Drawn(title: said ? nil : asks, text: box.text)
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
}
