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
}
