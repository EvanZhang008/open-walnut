import Foundation

/// Two answers a session made beside one running step, for the timeline harness
/// (`--timeline-harness-said-beside`): he talked on before the first was read, so the second answers both and
/// is the only one shown. With `-as-before` the rows come as a server before 2026-12-29 sent them, without
/// saying so, and the words stand there twice.
enum TimelineSaidBesideFixtures {
    static func messages(asBefore: Bool) -> [ChatMessage] {
        func row(_ id: String, _ role: String, _ text: String) -> ChatMessage {
            ChatMessage(id: id, role: role, text: text, createdAt: "2026-12-29T13:00:00Z", kind: nil)
        }
        var first = row("sb-3", SaidBeside.role, "The build is still running, about two minutes more.")
        var both = row("sb-5", SaidBeside.role, "The build is still running, about two minutes more. After it I run the tests.")
        if !asBefore {
            first.saidFor = "qm-1"
            both.saidFor = "qm-2"
            both.saidInstead = ["qm-1"]
        }
        return SaidBeside.placed([], in: [
            row("sb-0", "user", "Build it and run the tests."),
            row("sb-1", "assistant", "I am building it now."),
            row("sb-2", "user", "How long will it take?"),
            first,
            row("sb-4", "user", "And what comes after that?"),
            both,
            row("sb-6", "assistant", "The build is done, and all tests passed."),
        ])
    }

    /// `--timeline-harness-said-beside-in-one-row`: two such answers, both read, which the transcript has as one
    /// row. With `-as-before` it does not say whose words are whose, and one of them stands there twice.
    static func inOneRow(asBefore: Bool) -> [ChatMessage] {
        func row(_ id: String, _ role: String, _ text: String, _ message: String? = nil) -> ChatMessage {
            var row = ChatMessage(id: id, role: role, text: text, createdAt: "2026-12-30T13:00:00Z", kind: nil)
            row.walnutMessageId = message
            return row
        }
        let words = ["About two minutes more for the build.", "After it I run the tests."]
        var both = row("sb-4", SaidBeside.role, words.joined(separator: "\n\n"))
        if !asBefore { both.saidParts = words.enumerated().map { SaidPart(saidFor: "qm-\($0 + 1)", text: $1) } }
        let read = words.enumerated().map {
            SaidBeside(words: $1, bubbleID: "sb-\($0 + 2)", messageID: "qm-\($0 + 1)", createdAt: "2026-12-30T13:00:00Z")
        }
        return SaidBeside.placed(read, in: [
            row("sb-0", "user", "Build it and run the tests."),
            row("sb-1", "assistant", "I am building it now."),
            row("sb-2", "user", "How long will it take?", "qm-1"),
            row("sb-3", "user", "And what comes after that?", "qm-2"),
            both,
            row("sb-5", "assistant", "The build is done, and all tests passed."),
        ])
    }
}
