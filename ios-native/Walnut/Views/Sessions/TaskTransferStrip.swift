import SwiftUI

/// Where this task's transfer stands, right above the composer: it works, waits, or is there.
/// One that failed is the page's alert (`TaskTransferPage`).
struct TaskTransferStrip: View {
    let session: WalnutSession
    let openSession: (WalnutSession) -> Void

    @Environment(TasksStore.self) private var tasksStore: TasksStore?
    @State private var cancelling = false

    private var run: TaskTransfers.Run? { session.taskId.flatMap { TaskTransfers.shared.runs[$0] } }

    var body: some View {
        if let taskId = session.taskId, let run, run.refusal == nil, run.stage != .landed(sessionId: session.id) {
            card {
                if run.stage.ended {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.tint)
                } else {
                    ProgressView().controlSize(.small)
                }
                words(run.words, "transfer.progress")
                if case .landed(let id) = run.stage {
                    open(id) { TaskTransfers.shared.opens(taskId: taskId, sessionId: id) }
                    NoticeCloseButton("transfer.strip.close") { TaskTransfers.shared.clear(taskId: taskId) }
                } else if run.canCancel {
                    Button("Cancel") {
                        cancelling = true
                        Task {
                            await TaskTransfers.shared.cancel(taskId: taskId)
                            cancelling = false
                        }
                    }
                    .disabled(cancelling)
                    .walnutTouchTarget()
                    .accessibilityIdentifier("transfer.cancel")
                }
            }
        } else if let next = TaskTransfers.shared.wentOn[session.id] {
            // Back from the new chat, this one looks the same: it says where the task goes on.
            card {
                words("This task goes on in its new session", "transfer.wentOn")
                open(next) {}
                NoticeCloseButton("transfer.wentOn.close") { TaskTransfers.shared.forgetNext(of: session.id) }
            }
        }
    }

    private func words(_ text: String, _ id: String) -> some View {
        Text(text)
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(id)
    }

    private func open(_ id: String, first: @escaping () -> Void) -> some View {
        Button("Open") {
            Task {
                guard let next = await tasksStore?.resolveSession(id: id, task: session.taskId.flatMap { tasksStore?.taskRows.row($0) }) else { return }
                first()
                openSession(next)
            }
        }
        .walnutTouchTarget()
        .accessibilityIdentifier("transfer.open")
    }

    private func card<V: View>(@ViewBuilder _ content: () -> V) -> some View {
        HStack(spacing: 10, content: content)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .background(MessageBox.shape.fill(ComposerCard.fill))
            .overlay(MessageBox.shape.strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5))
            .padding(.horizontal, ComposerCard.sideInset)
            .padding(.top, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("transfer.strip")
    }
}

/// The chat page's side of a transfer: its sheet, the new session opened once it is there, and why one failed.
struct TaskTransferPage: ViewModifier {
    let session: WalnutSession
    @Binding var showTransfer: Bool
    /// The person types, talks, reads further up or has a sheet open: the page stays, and the strip offers Open.
    let busy: Bool
    let sheetUp: Bool
    let openSession: (WalnutSession) -> Void

    @Environment(TasksStore.self) private var tasksStore: TasksStore?
    @State private var onScreen = false
    /// The whole sheet at once: at half height how the conversation goes is under the fold.
    @State private var height = PresentationDetent.large
    /// `busy` as it is now, for the step after a wait (the property is this render's).
    @State private var busyNow = false

    /// A quick move can land while its own sheet still closes: it is looked at again once the sheet is gone.
    private struct LandingKey: Equatable {
        let stage: TaskTransfers.Stage?
        let sheetUp: Bool
    }

    private var run: TaskTransfers.Run? { session.taskId.flatMap { TaskTransfers.shared.runs[$0] } }
    private var stage: TaskTransfers.Stage? { run?.stage }

    private var failure: String? {
        onScreen && !sheetUp ? run?.refusal : nil
    }

    func body(content: Content) -> some View {
        content
            .panel(isPresented: $showTransfer) {
                if let taskId = session.taskId {
                    TaskTransferSheet(taskId: taskId, sessionId: session.id, host: session.host)
                        .presentationDetents([.medium, .large], selection: $height)
                        .presentationDragIndicator(.visible)
                }
            }
            .onAppear { onScreen = true }
            .onDisappear { onScreen = false }
            .onChange(of: busy, initial: true) { _, now in busyNow = now }
            .task(id: LandingKey(stage: stage, sheetUp: showTransfer)) { await landed() }
            .alert("The transfer did not finish", isPresented: Binding(get: { failure != nil }, set: { if !$0 { clear() } })) {
                Button("OK", role: .cancel) { clear() }
            } message: {
                Text(failure ?? "")
            }
    }

    private func clear() {
        if let taskId = session.taskId { TaskTransfers.shared.clear(taskId: taskId) }
    }

    /// When it lands. A page that is busy then stays, and its strip offers Open.
    private func landed() async {
        guard let taskId = session.taskId, case .landed(let id) = stage else { return }
        if id == session.id { TaskTransfers.shared.opens(taskId: taskId, sessionId: id); return }
        guard onScreen, !busy,
              let next = await tasksStore?.resolveSession(id: id, task: tasksStore?.taskRows.row(taskId)),
              onScreen, !busyNow, stage == .landed(sessionId: id) else { return }
        TaskTransfers.shared.opens(taskId: taskId, sessionId: id)
        openSession(next)
    }
}
