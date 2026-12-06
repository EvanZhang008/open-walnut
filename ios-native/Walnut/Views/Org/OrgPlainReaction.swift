import Foundation

/// A message that only reacts to what came before it: an ok, a thanks, a "looks good". Ported from
/// the server's `src/core/org/plain-reaction.ts` (`readsAsPlainReaction`); pinned in
/// `OrgThreadBoxesTests`. Such a message asks the node for no answer, so a boxed card never says
/// "No answer yet" under it.
enum OrgPlainReaction {
    /// The longest message that may still be a plain reaction.
    static let reactionMax = 60

    private static let approval = [
        "thank you very much", "thank you so much", "thanks very much", "thanks so much", "thanks a lot", "thank you",
        "that works", "looks good", "sounds good", "all good", "got it", "works", "thanks", "thank", "thx", "ty",
        "okay", "ok", "kk", "k", "yes", "yep", "yeah", "sure", "fine", "good", "great", "nice", "cool", "perfect",
        "lgtm", "done", "noted",
    ]
    private static let approvalZh = [
        "\u{592a}\u{597d}\u{4e86}", "\u{77e5}\u{9053}\u{4e86}", "\u{660e}\u{767d}\u{4e86}", "\u{6ca1}\u{95ee}\u{9898}", "\u{8f9b}\u{82e6}\u{4e86}",
        "\u{597d}\u{7684}", "\u{597d}\u{561e}", "\u{53ef}\u{4ee5}", "\u{6536}\u{5230}", "\u{8c22}\u{8c22}", "\u{591a}\u{8c22}", "\u{611f}\u{8c22}",
        "\u{660e}\u{767d}", "\u{5b8c}\u{6210}", "\u{641e}\u{5b9a}", "\u{4e0d}\u{9519}", "\u{5f88}\u{597d}", "\u{662f}\u{7684}", "\u{5bf9}\u{7684}",
        "\u{597d}", "\u{884c}", "\u{5bf9}", "\u{55ef}",
    ]
    private static let filler = ["to me", "for me", "that", "it", "this", "all", "now", "then"]
    private static let fillerZh = ["\u{4e86}", "\u{554a}", "\u{5440}", "\u{5427}", "\u{54c8}", "\u{5566}", "\u{54e6}"]
    /// Thumbs up, OK hand, check marks, folded hands, party, heart, hundred, a smile.
    private static let emoji: Set<UInt32> = [0x1F44D, 0x1F44C, 0x2705, 0x2714, 0x1F64F, 0x1F389, 0x2764, 0x1F4AF, 0x1F60A, 0x1F642]

    private static func wholeWords(_ words: [String]) -> NSRegularExpression {
        let alts = words.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")
        // swiftlint:disable:next force_try
        return try! NSRegularExpression(pattern: "(?<![a-z0-9'])(?:\(alts))(?![a-z0-9'])")
    }
    private static func anyOf(_ words: [String]) -> NSRegularExpression {
        // swiftlint:disable:next force_try
        try! NSRegularExpression(pattern: words.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|"))
    }
    private static let approvalRe = wholeWords(approval)
    private static let approvalZhRe = anyOf(approvalZh)
    private static let fillerRe = wholeWords(filler)
    private static let fillerZhRe = anyOf(fillerZh)
    // swiftlint:disable:next force_try
    private static let punct = try! NSRegularExpression(pattern: "[\\s\u{FEFF}.,;:!~\\-()'\"\u{3001}\u{3002}\u{ff0c}\u{ff01}\u{ff1b}\u{ff1a}\u{2026}\u{ff5e}]+")

    private static let space = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))

    private static func replace(_ re: NSRegularExpression, in s: String, with w: String) -> (String, Bool) {
        let range = NSRange(s.startIndex..., in: s)
        let hit = re.firstMatch(in: s, range: range) != nil
        return (re.stringByReplacingMatches(in: s, range: range, withTemplate: w), hit)
    }

    /// `text` only reacts to what came before it (the server's rule). Pure.
    static func reads(_ text: String) -> Bool {
        // JavaScript's trim and \s take the byte order mark as white space too.
        let s = text.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: Self.space).lowercased()
        guard !s.isEmpty, s.utf16.count <= reactionMax, !s.contains("?"), !s.contains("\u{ff1f}") else { return false }
        var approved = false
        var left = s
        for re in [approvalRe, approvalZhRe] {
            let (out, hit) = replace(re, in: left, with: " ")
            left = out
            approved = approved || hit
        }
        // Emoji one code point at a time, as the server's /g replace (a joined sequence keeps its join).
        var kept = String.UnicodeScalarView()
        for u in left.unicodeScalars {
            if emoji.contains(u.value) { approved = true; kept.append(" ") } else { kept.append(u) }
        }
        left = String(kept)
        // An emoji's presentation selector and skin tone carry nothing.
        left = String(String.UnicodeScalarView(left.unicodeScalars.filter { !($0.value == 0xFE0F || (0x1F3FB...0x1F3FF).contains($0.value)) }))
        left = replace(fillerRe, in: left, with: " ").0
        left = replace(fillerZhRe, in: left, with: " ").0
        left = replace(punct, in: left, with: "").0
        return approved && left.isEmpty
    }
}
