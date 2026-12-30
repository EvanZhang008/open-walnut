import Foundation

/// The lines of a tasks tag, which the report's rule reads past.
extension InternalLines {
    private static let tagCloseEnd = js(#"/>\s*\z"#)

    /// The lines of every tasks tag outside code, the one-line tag and one written over several lines
    /// alike (`<walnut-about`, `tasks="..."`, `/>`: MessageAboutTag.start), which every screen takes off:
    /// the rules that look past a tasks line look past all of its lines (the server's `aboutTagLines`).
    /// `lines` without their "\r".
    static func aboutTagLines(_ lines: [String], _ code: [Bool]) -> [Bool] {
        var out = [Bool](repeating: false, count: lines.count)
        for i in lines.indices where !code[i] && test(tagCloseEnd, lines[i]) {
            if test(aboutOnlyLine, lines[i]) { out[i] = true; continue }
            let s = MessageAboutTag.start(lines, i)
            if s < i, !code[s..<i].contains(true) { for k in s...i { out[k] = true } }
        }
        return out
    }
}
