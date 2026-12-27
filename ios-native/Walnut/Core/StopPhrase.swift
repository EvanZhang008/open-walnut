import Foundation

/// The phrases that ask the voice to stop, alone over an answer: the voice stopped, and that was all
/// that was asked. The web's own list (`web/src/voice/stop-word.ts`); a guard keeps the two the same
/// (`tests/ios/stop-phrases-parity-guard.test.ts`). Whole phrases only: "stop" inside a sentence is a
/// sentence, and it is sent.
enum StopPhrase {
    /// The web's switch for the same thing (Settings, Experimental: Say "stop" over the voice).
    static let experiment = "voice_stop_word"

    /// Without case, spaces or punctuation.
    static let phrases: Set<String> = [
        "stop", "stopstop", "stopit", "stopplease", "pleasestop", "okstop", "okaystop", "stoptalking", "wait",
        "waitwait", "holdon", "pause", "shutup", "bequiet", "enough", "thatsenough", "stopp",
        "\u{30b9}\u{30c8}\u{30c3}\u{30d7}", "\u{505c}", "\u{505c}\u{505c}", "\u{505c}\u{505c}\u{505c}",
        "\u{505c}\u{4e00}\u{4e0b}", "\u{505c}\u{4e0b}", "\u{505c}\u{4e0b}\u{6765}", "\u{505c}\u{4e0b}\u{4f86}",
        "\u{505c}\u{6b62}", "\u{6682}\u{505c}", "\u{66ab}\u{505c}", "\u{7b49}\u{4e00}\u{4e0b}",
        "\u{7b49}\u{7b49}", "\u{7b49}\u{4e00}\u{7b49}", "\u{7b49}\u{4f1a}", "\u{7b49}\u{4f1a}\u{513f}",
        "\u{7b49}\u{6703}", "\u{7b49}\u{6703}\u{5152}", "\u{522b}\u{8bf4}\u{4e86}", "\u{5225}\u{8aaa}\u{4e86}",
        "\u{4e0d}\u{8981}\u{8bf4}\u{4e86}", "\u{4e0d}\u{8981}\u{8aaa}\u{4e86}", "\u{522b}\u{8bb2}\u{4e86}",
        "\u{5225}\u{8b1b}\u{4e86}", "\u{4e0d}\u{7528}\u{8bf4}\u{4e86}", "\u{4e0d}\u{7528}\u{8aaa}\u{4e86}",
        "\u{591f}\u{4e86}", "\u{5920}\u{4e86}", "\u{95ed}\u{5634}", "\u{9589}\u{5634}", "\u{597d}\u{4e86}",
        "\u{597d}\u{4e86}\u{597d}\u{4e86}", "\u{884c}\u{4e86}", "\u{53ef}\u{4ee5}\u{4e86}",
    ]

    static func matches(_ heard: String) -> Bool {
        let bare = heard.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.filter {
            !$0.properties.isWhitespace && !CharacterSet.punctuationCharacters.contains($0) && !CharacterSet.symbols.contains($0)
        }
        return phrases.contains(String(String.UnicodeScalarView(bare)))
    }
}
