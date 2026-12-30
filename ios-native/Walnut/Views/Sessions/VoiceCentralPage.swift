import SwiftUI

/// The Chat page's voice key with the `voice_central` experiment on: voice mode in the session of Main,
/// which knows every task. With no such session (nothing led by Main here, or it can not be found
/// now) it is a new voice ask, as with the experiment off.
struct VoiceCentralPage: View {
    let otherwise: VoiceAskPage

    @Environment(\.dismiss) private var dismiss
    @Environment(TasksStore.self) private var tasks: TasksStore?
    @Environment(\.scenePhase) private var scenePhase
    @State private var found: Found = .looking

    private enum Found {
        case looking
        case main(WalnutSession, VoiceCentral)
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
                    found = session.map { .main($0, central(after: nil)) } ?? .none
                }
        case .main(let session, let central):
            SessionConversationView(session: session, voiceModeOnOpen: .central(central))
                .id(session.id)
                .toolbar { close }
                // A session of Main's the phone just heard of, or one it missed while it was away.
                .onChange(of: tasks?.sessions.filter { $0.taskId == main?.id }.map(\.id) ?? []) { _, _ in central.pageMayBeOld() }
                .onChange(of: scenePhase) { _, phase in if phase == .active { central.pageMayBeOld() } }
                .onChange(of: central.movedTo) { _, moved in
                    guard let moved else { return }
                    Task { await open(moved, from: session, central) }
                }
        case .none:
            otherwise
        }
    }

    private var main: WalnutTask? { VoiceCentral.main(tasks) }

    private func central(after before: VoiceCentral?) -> VoiceCentral {
        let main = main?.id
        return VoiceCentral(current: {
            guard let main else { return nil }
            return await VoiceCentral.currentSession(of: main, within: VoiceCentral.followSeconds)
        }, after: before)
    }

    /// Main talks in another session: this page is that one's now.
    private func open(_ moved: VoiceCentral.Moved, from old: WalnutSession, _ before: VoiceCentral) async {
        let next = await tasks?.resolveSession(id: moved.session, task: main)?.claimed(byTask: old.taskId ?? "", title: old.taskTitle)
        found = .main(next ?? old.renewed(as: moved.session), central(after: before))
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
    static func mainSession(_ tasks: TasksStore?, current: (String) async -> String? = { await currentSession(of: $0) }) async -> WalnutSession? {
        guard let tasks, let main = main(tasks) else { return nil }
        let local = OrgOpenPlan.localSession(
            taskId: main.id, shown: nil, knownIds: tasks.knownSessionIds(for: main.id), sessions: tasks.sessions)
        guard let current = await current(main.id), current != local?.id else { return local?.claimed(byTask: main.id, title: main.title) }
        let named = await tasks.resolveSession(id: current, task: main) ?? local
        return named?.claimed(byTask: main.id, title: main.title)
    }

    static func main(_ tasks: TasksStore?) -> WalnutTask? { tasks?.tasks.first { $0.orgRole == "main" } }

    static func currentSession(of task: String, within seconds: TimeInterval = lookupSeconds) async -> String? {
        let read = Task { try await WalnutAPI().taskDetail(id: task).currentSessionId }
        let deadline = Task {
            try? await Task.sleep(for: .seconds(seconds))
            read.cancel()
        }
        defer { deadline.cancel() }
        return try? await read.value
    }
}

private extension WalnutSession {
    /// The same task's next session, when its own row can not be read yet.
    func renewed(as id: String) -> WalnutSession {
        WalnutSession(
            id: id, title: title, taskId: taskId, taskTitle: taskTitle, project: project, host: host, processStatus: "idle",
            model: model, mode: mode, startedAt: startedAt, lastActiveAt: lastActiveAt, messageCount: 0, cwd: cwd,
            pinned: pinned, focusTier: focusTier, description: description)
    }
}
