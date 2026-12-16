import Foundation

/// The server's JavaScript string semantics, for the ports of its text rules (InternalLines and the
/// files beside it): `\s` and `trim()` with JavaScript's white space, `split('\n')` and `includes` in
/// UTF-16 units, as the server cuts and compares.
extension InternalLines {
    /// JavaScript's `\s` (and `trim()`'s whitespace): ICU's `\s` adds U+0085 and lacks U+FEFF.
    fileprivate static let jsSpace = #"\t\n\x{000B}\f\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}"#
    fileprivate static let jsSpaceSet: CharacterSet = {
        var set = CharacterSet(charactersIn: "\t\n\u{0B}\u{0C}\r \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")
        set.insert(charactersIn: "\u{2000}"..."\u{200A}")
        return set
    }()

    /// A pattern as the server writes it, compiled with JavaScript's `\s` and `\S`.
    static func js(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        var out = ""
        var inClass = false
        var escaped = false
        for ch in pattern {
            if escaped {
                escaped = false
                if ch == "s" { out += inClass ? jsSpace : "[\(jsSpace)]"; continue }
                if ch == "S" { precondition(!inClass, "\\S inside a class"); out += "[^\(jsSpace)]"; continue }
                out += "\\\(ch)"
                continue
            }
            if ch == "\\" { escaped = true; continue }
            if ch == "[" && !inClass { inClass = true } else if ch == "]" && inClass { inClass = false }
            out.append(ch)
        }
        // swiftlint:disable:next force_try
        return try! NSRegularExpression(pattern: out, options: options)
    }

    /// `split('\n')`: on U+000A alone, never on the "\r\n" grapheme Swift sees as one character.
    static func lines(_ s: String) -> [String] {
        let ns = s as NSString
        var parts: [String] = []
        var from = 0
        for i in 0..<ns.length where ns.character(at: i) == 10 {
            parts.append(ns.substring(with: NSRange(location: from, length: i - from)))
            from = i + 1
        }
        parts.append(ns.substring(from: from))
        return parts
    }

    /// The line without one "\r" at its end.
    static func bare(_ l: String) -> String {
        let ns = l as NSString
        return ns.length > 0 && ns.character(at: ns.length - 1) == 13 ? ns.substring(to: ns.length - 1) : l
    }

    /// `includes`: UTF-16 units, as the server compares; an empty part is in every text, as there
    /// (NSString finds no range for it).
    static func has(_ s: String, _ part: String) -> Bool {
        part.isEmpty || (s as NSString).range(of: part, options: .literal).location != NSNotFound
    }

    /// JS `trim()`: JavaScript's whitespace and line ends at both sides.
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: jsSpaceSet) }
    /// JS `trimStart()`: the text without its leading white space, JS's set of it.
    static func trimmedStart(_ s: String) -> String {
        var scalars = Substring(s).unicodeScalars
        while let first = scalars.first, jsSpaceSet.contains(first) { scalars.removeFirst() }
        return String(scalars)
    }
    /// JS `.replace(/\s+$/, '')`: the text without its trailing white space, JS's set of it.
    static func trimmedEnd(_ s: String) -> String {
        var scalars = s.unicodeScalars
        while let last = scalars.last, jsSpaceSet.contains(last) { scalars.removeLast() }
        return String(scalars)
    }

    static func test(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    /// The length (UTF-16, as the server's string indexes) of the match at the start, 0 for none.
    static func matchLength(_ re: NSRegularExpression, _ s: String) -> Int {
        re.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length))?.range.length ?? 0
    }
}
