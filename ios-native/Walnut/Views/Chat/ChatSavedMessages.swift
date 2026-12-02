import SwiftUI

/// The Chat tab's saved messages (Save for later). The list belongs to the conversation's lane
/// session (`GET /chat/engine` names it), so this finds that session and keeps one
/// `SavedMessagesModel` for its id. A conversation with no lane session (the in-process engine, or
/// one nothing was sent to yet) has none: no capsule and no strip. The lookup is read-only; it
/// never starts a session.
@Observable
@MainActor
final class ChatSavedLane {
    private(set) var model: SavedMessagesModel?
    @ObservationIgnored private var lookups = 0

    /// Find the lane session of this conversation. A lookup that fails keeps the list it had.
    func resolve(agentID: String, conversationID: String?) async {
        lookups += 1
        let mine = lookups
        guard SavedMessagesFlag.isOn, let conversationID, !conversationID.isEmpty else {
            adopt(sessionId: nil)
            return
        }
        guard let info = try? await WalnutAPI().chatEngine(agentID: agentID, conversationID: conversationID),
              mine == lookups, !Task.isCancelled else { return }
        adopt(sessionId: info.switchableSessionId)
    }

    private func adopt(sessionId: String?) {
        if sessionId == model?.sessionId { return }
        model?.stop()
        model = sessionId.map { SavedMessagesModel(sessionId: $0) }
    }
}

/// What hosts the saved strip above the Chat tab's composer: finds the conversation's lane session. It draws no
/// card of its own; the strip it holds has the X.
struct ChatSavedHost: View {
    let lane: ChatSavedLane
    let agentID: String
    let conversationID: String?
    /// Bumps when the chat's stream reconnects: the lane session may have changed meanwhile.
    let streamConnects: Int
    /// The chat's own send, exactly as if the words were typed.
    let sendWords: (String, SavedClaim) async -> Bool

    @State private var keyboardUp = false

    private struct LookupKey: Equatable {
        let agentID: String
        let conversationID: String?
        let streamConnects: Int
        let flag: Bool
    }

    var body: some View {
        VStack(spacing: 0) {
            if let model = lane.model {
                SavedMessagesStrip(model: model, sendWords: sendWords, keyboardUp: keyboardUp)
                    .savedMessagesLifecycle(model)
            }
        }
        .walnutPalette(.chat)
        .task(id: LookupKey(agentID: agentID, conversationID: conversationID,
                            streamConnects: streamConnects, flag: SavedMessagesFlag.isOn)) {
            await lane.resolve(agentID: agentID, conversationID: conversationID)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in keyboardUp = false }
    }
}
