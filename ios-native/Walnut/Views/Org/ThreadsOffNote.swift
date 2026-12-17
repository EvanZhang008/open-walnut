import SwiftUI

/// Threads as a whole and how many tasks have threads on disk (`GET /api/v1/threads-kept`, server
/// org-threads-v1.ts). An older server has no such route: it reads as none kept.
struct ThreadsKeptReply: Decodable, Equatable {
    var on: Bool?
    var kept: Int?
}

extension WalnutAPI {
    /// Short: the note it feeds is a courtesy, and the server answers it under its own deadline.
    func threadsKept() async throws -> ThreadsKeptReply {
        try await send("GET", "/threads-kept", body: nil as [String: String]?, timeout: 5)
    }
}

/// In place of the Threads a node showed, in a Walnut that kept some before Threads became a switch
/// (the experiment `threads`, off unless chosen; 2026-12-16): one row that says they are off and
/// that his are kept, until he hides it (the web's ThreadsOffNote). A Walnut that never had a thread,
/// or an older server, shows nothing. The phone has no switch of its own for it: the row says where
/// the switch is.
struct ThreadsOffNote: View {
    /// How many tasks keep threads on disk (`WalnutAPI.threadsKept`).
    let kept: Int
    /// Hidden, as the web keeps it (usePageView 'org', 'threads.offNoteHidden'): a kept view choice.
    @AppStorage(ViewMemory.key("org", "threadsOffNoteHidden"), store: AppPrefs.defaults) private var hidden = false

    static let title = "Threads are off"
    static let hint = "Your threads are kept. Turn them on in Walnut's Settings on your computer."

    /// What the page reads once while Threads are off: none on a failed read or an older server.
    static func readKept() async -> Int { (try? await WalnutAPI().threadsKept().kept) ?? 0 }

    var body: some View {
        if !hidden, kept > 0 {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Image(systemName: "bubble.left.and.text.bubble.right")
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.title).font(.subheadline.weight(.semibold))
                    Text(Self.hint).font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                Button("Hide") { hidden = true }
                    .font(.footnote)
                    .accessibilityIdentifier("org.threadsOff.hide")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("org.threadsOff.note")
            Divider()
        }
    }
}
