import SwiftUI

/// The Chat page's voice key with the `voice_central` experiment on: voice mode in the session of Main,
/// "the CEO", which knows every task. With no such session (nothing led by Main here, or it can not be found
/// now) it is a new voice ask, as with the experiment off.
struct VoiceCentralPage: View {
    let otherwise: VoiceAskPage

    @Environment(\.dismiss) private var dismiss
    @Environment(TasksStore.self) private var tasks: TasksStore?
    @State private var found: Found = .looking

    private enum Found {
        case looking
        case main(WalnutSession)
        case none
    }

    var body: some View {
        switch found {
        case .looking:
            ProgressView("Opening the CEO")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier("voiceCentral.looking")
                .toolbar { close }
                .task {
                    let session = await VoiceCentral.mainSession(tasks)
                    guard !Task.isCancelled else { return }
                    AppLog.info("voice-mode", "the Chat voice key", ["opens": session?.id ?? "a voice ask"])
                    found = session.map { .main($0) } ?? .none
                }
        case .main(let session):
            SessionConversationView(session: session, voiceModeOnOpen: .central)
                .toolbar { close }
        case .none:
            otherwise
        }
    }

    private var close: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Close") { dismiss() }
                .accessibilityIdentifier("voiceAsk.close")
        }
    }
}

extension VoiceCentral {
    /// How long the record of Main is waited for before the session the phone knows is opened.
    static let lookupSeconds: TimeInterval = 4

    /// The session Main talks in now: its record says which, else the phone's own rows. It is only looked up:
    /// making Main is the person's to do.
    /// `current`: which session a task's record names.
    static func mainSession(_ tasks: TasksStore?, current: (String) async -> String? = currentSession) async -> WalnutSession? {
        guard let tasks, let main = tasks.tasks.first(where: { $0.orgRole == "main" }) else { return nil }
        let local = OrgOpenPlan.localSession(
            taskId: main.id, shown: nil, knownIds: tasks.knownSessionIds(for: main.id), sessions: tasks.sessions)
        guard let current = await current(main.id), current != local?.id else { return local?.claimed(byTask: main.id, title: main.title) }
        let named = await tasks.resolveSession(id: current, task: main) ?? local
        return named?.claimed(byTask: main.id, title: main.title)
    }

    static func currentSession(of task: String) async -> String? {
        let read = Task { try await WalnutAPI().taskDetail(id: task).currentSessionId }
        let deadline = Task {
            try? await Task.sleep(for: .seconds(lookupSeconds))
            read.cancel()
        }
        defer { deadline.cancel() }
        return try? await read.value
    }
}
