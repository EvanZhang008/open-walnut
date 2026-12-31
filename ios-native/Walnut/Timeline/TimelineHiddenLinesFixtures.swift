import Foundation

/// Replies whose status lines Walnut hid (`ChatMessage.hidden`), for the timeline harness
/// (`--timeline-harness-hidden-lines`, which also turns `ui.show_hidden_lines` on): each one's
/// "Hidden by Walnut" row under the words, closed until tapped.
enum TimelineHiddenLinesFixtures {
    static func messages() -> [ChatMessage] {
        var answer = ChatMessage(
            id: "hl-1", role: "assistant",
            // The status line still in the text, as a transcript a replica built carries it: the
            // screen takes it out, and the fold shows it after the server's own `hidden` lines.
            text: "Yes. It is printed and the shelves carry it; every row now ends with its own label.\n\nFOR_USER_STATE: answered",
            createdAt: "2026-11-25T01:00:01Z", kind: nil)
        answer.hidden = "th-000000000302: answered \u{00B7} the labels are up, every shelf has one\nth-000000000303: working \u{00B7} the returns box is next"
        return [
            ChatMessage(id: "hl-0", role: "user", text: "Is the new shelf label list ready yet?",
                        createdAt: "2026-11-25T01:00:00Z", kind: nil),
            answer,
            ChatMessage(id: "hl-2", role: "user", text: "Great, thanks.", createdAt: "2026-11-25T01:00:02Z", kind: nil),
            ChatMessage(id: "hl-3", role: "assistant", text: "You are welcome.", createdAt: "2026-11-25T01:00:03Z", kind: nil),
        ]
    }
}
