import SwiftUI

/// Where this task's transfer stands, right above the composer: it works, waits, or is there.
/// One that failed is the page's alert (`TaskTransferPage`).
struct TaskTransferStrip: View {
    let session: WalnutSession
    let openSession: (WalnutSession) -> Void

    @Environment(TasksStore.self) private var tasksStore: TasksStore?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.sessionUnder) private var sessionUnder
    @Environment(\.dynamicTypeSize) private var typeSize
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
            } keys: {
                if case .landed(let id) = run.stage {
                    // The page opens the new chat itself within a moment: no button to reach for before it does.
                    if run.offersOpen {
                        open(id, "Open", "transfer.open") { TaskTransfers.shared.opens(taskId: taskId, sessionId: id) }
                        NoticeCloseButton("transfer.strip.close") { TaskTransfers.shared.clear(taskId: taskId) }
                    }
                } else if run.canCancel {
                    Button {
                        cancelling = true
                        Task {
                            await TaskTransfers.shared.cancel(taskId: taskId)
                            cancelling = false
                        }
                    } label: { Text("Cancel").font(.subheadline) }
                    .disabled(cancelling)
                    .walnutTouchTarget()
                    .accessibilityIdentifier("transfer.cancel")
                }
            }
        } else if let next = TaskTransfers.shared.next(of: session.id) {
            // An earlier chat looks the same: it says where the task goes on.
            card {
                words("This task goes on in its new session", "transfer.wentOn")
            } keys: {
                open(next, "Open", "transfer.open") {}
                NoticeCloseButton("transfer.wentOn.close") { TaskTransfers.shared.closeLine(of: session.id) }
            }
        } else if let move = TaskTransfers.shared.arrival(of: session.id) {
            card {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.tint)
                words(move.place.map { "Moved to \($0)" } ?? "A new session", "transfer.arrived")
            } keys: {
                open(move.from, "Earlier Chat", "transfer.earlier") {}
                NoticeCloseButton("transfer.arrived.close") { TaskTransfers.shared.seen(session.id) }
            }
        }
    }

    private func words(_ text: String, _ id: String) -> some View {
        Text(text)
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(id)
    }

    private func open(_ id: String, _ title: String, _ identifier: String, first: @escaping () -> Void) -> some View {
        Button {
            // The page under this one is that chat.
            if sessionUnder == id { return dismiss() }
            Task {
                guard let next = await tasksStore?.resolveSession(id: id, task: session.taskId.flatMap { tasksStore?.taskRows.row($0) }) else { return }
                first()
                openSession(next)
            }
        } label: { Text(title).font(.subheadline) }
        .walnutTouchTarget()
        .accessibilityIdentifier(identifier)
    }

    /// The words, then the keys: beside them, or under them at the largest text, which leaves them no room.
    private func card<W: View, K: View>(@ViewBuilder _ said: () -> W, @ViewBuilder keys: () -> K) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 10, content: said)
            HStack(spacing: 10, content: keys).fixedSize(horizontal: true, vertical: false)
        }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            // Two lines of words and a row of keys at most: the chat above it keeps its room.
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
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
    /// `busy` as it is now, for the step after a wait (the property is this render's).
    @State private var busyNow = false

    /// A quick move can land while its own sheet still closes: it is looked at again once the sheet is gone.
    /// So is a page that was busy: the chat goes on once he is done there.
    private struct LandingKey: Equatable {
        let stage: TaskTransfers.Stage?
        let sheetUp: Bool
        let busy: Bool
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
                        // Whole: at half height how the conversation goes is under the fold.
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                }
            }
            .onAppear { onScreen = true }
            .onDisappear {
                onScreen = false
                TaskTransfers.shared.seen(session.id)
            }
            .onChange(of: busy, initial: true) { _, now in busyNow = now }
            .task(id: LandingKey(stage: stage, sheetUp: showTransfer, busy: busy)) { await landed() }
            .alert("The transfer did not finish", isPresented: Binding(get: { failure != nil }, set: { if !$0 { clear() } })) {
                Button("Try Again") {
                    clear()
                    showTransfer = true
                }
                Button("OK", role: .cancel) { clear() }
            } message: {
                Text(failure ?? "")
            }
    }

    private func clear() {
        if let taskId = session.taskId { TaskTransfers.shared.clear(taskId: taskId) }
    }

    /// When it lands. A page that is busy then stays until it is not, and its strip offers Open meanwhile.
    private func landed() async {
        guard let taskId = session.taskId, case .landed(let id) = stage else { return }
        if id == session.id { TaskTransfers.shared.opens(taskId: taskId, sessionId: id); return }
        // Its own sheet is closing: this runs again once it is gone.
        if showTransfer { return }
        guard onScreen, !busy,
              let next = await tasksStore?.resolveSession(id: id, task: tasksStore?.taskRows.row(taskId)),
              onScreen, !busyNow, stage == .landed(sessionId: id) else {
            if stage == .landed(sessionId: id) { TaskTransfers.shared.offerOpen(taskId: taskId) }
            return
        }
        TaskTransfers.shared.opens(taskId: taskId, sessionId: id)
        openSession(next)
    }
}

/// The Tasks tab's own page: a task's new session takes the old one's place there, so the board's key stays.
@MainActor
final class SessionPlace {
    var open: (WalnutSession) -> Void = { _ in }
}

extension EnvironmentValues {
    /// Set on a page another session can take the place of. Elsewhere the new session is a page on top.
    @Entry var sessionPlace: SessionPlace?
    /// The session whose page this one lies over.
    @Entry var sessionUnder: String?
}
