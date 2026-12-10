import SwiftUI

/// A thread card's Conversation opens at its newest message (2026-12-01, the user: "the
/// conversation shoudl be like whne open it directly go ot bottom which is latest"; the web's
/// web/src/utils/open-at-newest.ts). The conversation unfolds inline in the Threads list, so the
/// list scrolls down just until its last message is in view, never up, so nothing above the card
/// he opened moves under him. It keeps it there while the opened conversation still grows for a
/// moment (a picture loading), and stops the moment he scrolls himself.
@MainActor
final class OrgThreadConversationEnds {
    /// Where each open conversation's end sits in the list's viewport (its bottom edge).
    private var bottoms: [String: CGFloat] = [:]

    func set(_ threadId: String, bottom: CGFloat?) { bottoms[threadId] = bottom }
    func bottom(_ threadId: String) -> CGFloat? { bottoms[threadId] }

    /// How long a conversation just opened keeps its newest message in view while it still grows.
    static let settleSeconds = 3.0

    /// The id of a conversation's end, for the list to scroll to.
    static func endId(_ threadId: String) -> String { "org.thread.end.\(threadId)" }

    /// How far the list must go down for the end to be in view (nil: it is, or above): never up.
    static func scrollNeeded(bottom: CGFloat?, viewport: CGFloat) -> CGFloat? {
        guard let bottom, viewport > 0 else { return nil }
        let need = bottom - viewport
        return need > 1 ? need : nil
    }
}

/// Brings a card's just-opened Conversation to its newest message (`OrgThreadsView.keepAtNewest`).
/// One object the list keeps and points at its newest scroll reader on each draw: the environment
/// holds the same object across redraws. A closure there was a new value on every redraw, and every
/// card reading it drew again each time (2026-12-09, measured on a heavy page while he scrolled).
@MainActor
final class OrgThreadConversationOpener {
    private var open: (String) -> Void = { _ in }
    /// Where the next open goes (the list's current scroll reader).
    func use(_ open: @escaping (String) -> Void) { self.open = open }
    func opened(_ threadId: String) { open(threadId) }
}

private struct ConversationOpenedKey: EnvironmentKey {
    static let defaultValue: OrgThreadConversationOpener? = nil
}

private struct ConversationEndsKey: EnvironmentKey {
    static let defaultValue: OrgThreadConversationEnds? = nil
}

extension EnvironmentValues {
    /// A card's Conversation just opened: the list brings its newest message into view.
    var orgThreadConversationOpened: OrgThreadConversationOpener? {
        get { self[ConversationOpenedKey.self] }
        set { self[ConversationOpenedKey.self] = newValue }
    }

    /// Where the open conversations end, written by each conversation's end mark.
    var orgThreadConversationEnds: OrgThreadConversationEnds? {
        get { self[ConversationEndsKey.self] }
        set { self[ConversationEndsKey.self] = newValue }
    }
}

/// The end of a thread's conversation: a mark the list scrolls to, reporting where it sits.
struct OrgThreadConversationEnd: View {
    let threadId: String
    let space: String
    @Environment(\.orgThreadConversationEnds) private var ends

    var body: some View {
        Color.clear
            .frame(height: 1)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(space)).maxY } action: { ends?.set(threadId, bottom: $0) }
            .onDisappear { ends?.set(threadId, bottom: nil) }
            .id(OrgThreadConversationEnds.endId(threadId))
            .accessibilityHidden(true)
    }
}
