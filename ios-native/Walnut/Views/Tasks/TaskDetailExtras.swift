import SwiftUI

/// Wave-1 detail sections for TaskDetailSheet — description/note readback with
/// editing, blocked/children/parent relations, and the sheet's one destructive
/// Delete row. Split out of TaskDetailSheet to keep both files under the size
/// budget.
///
/// Star and pin used to live here too, as a second home for settings the chip
/// row above already owned. They are gone: pin is the Board row of
/// `TaskPropertiesList`, and `starred` is retired server-side (POST
/// /tasks/:id/star is a documented no-op that always answers `starred: false`),
/// so a star control could never latch and had to stop pretending it could.
struct TaskDetailExtras: View {
    @Bindable var controller: TaskDetailController
    /// Open the description or note editor. The sheet presents it from its root: a sheet raised
    /// from inside its scroll content is rebuilt when a text field in it takes focus.
    var onEditField: (TaskFieldEdit) -> Void
    /// Open a related task's conversation, from the sheet's root for the same reason.
    var onOpenTask: (_ id: String, _ title: String?) -> Void
    /// Called after a successful delete — the sheet dismisses.
    var onDeleted: () -> Void

    @Environment(TasksStore.self) private var tasks
    @Environment(\.dynamicTypeSize) private var typeSize

    /// The editors' Save waits for words still being spoken or transcribed into
    /// them (`DictationSendGate`). One sheet shows at a time, so one gate.
    @State private var confirmDelete = false
    /// Workers whose release is out: their key waits, so a second tap sends nothing.
    @State private var releasing: Set<String> = []
    @State private var releaseError: String?
    /// A Leader, Worker or Blocked-by row the user tapped: it opens as every task tap does.

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let error = controller.errorMessage {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(Theme.danger)
            }
            if let detail = controller.detail {
                relationsBlock(detail)
                descriptionBlock(detail)
                noteBlock(detail)
            } else if controller.loading {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Loading details…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            deleteRow
        }
        // Delete ladder: plain confirm first; 409 active-sessions → force.
        // Optimistic: the row vanishes + the sheet closes the moment the user
        // confirms; a failure reverts the row and surfaces on the list's
        // toast (a modal after dismissal would be homeless). A 409 marks the
        // id in deleteNeedsForceIds, so the NEXT delete confirm on this task
        // offers Stop Sessions & Delete directly.
        //
        // An ALERT, not a confirmationDialog, and BOTH rungs of the ladder are
        // alerts for the same reason. Presented from inside a sheet, iOS
        // anchored the confirmationDialog as a popover, and because the only
        // button in it was Delete, that button landed exactly where an action
        // sheet puts Cancel — a reflexive cancel tap deleted the task
        // (2026-09-07 UI gate). An alert is never anchored to the tap, and the
        // explicit `.cancel` button below is what guarantees a safe way out
        // exists no matter which rung is showing.
        .alert("Delete this task?", isPresented: $confirmDelete) {
            Button("Cancel", role: .cancel) { confirmDelete = false }
            if tasks.deleteNeedsForceIds.contains(controller.taskId) {
                Button("Stop Sessions & Delete", role: .destructive) {
                    deleteOptimistically(force: true)
                }
            } else {
                Button("Delete", role: .destructive) {
                    deleteOptimistically(force: false)
                }
            }
        } message: {
            Text("This can't be undone.")
        }
        .alert("Task has active sessions", isPresented: Binding(
            get: { controller.deleteNeedsForce != nil },
            set: { if !$0 { controller.deleteNeedsForce = nil } }
        )) {
            Button("Cancel", role: .cancel) { controller.deleteNeedsForce = nil }
            Button("Stop Sessions & Delete", role: .destructive) {
                controller.deleteNeedsForce = nil
                deleteOptimistically(force: true)
            }
        } message: {
            Text(controller.deleteNeedsForce?.first ?? "")
        }
    }

    // MARK: - Delete (the sheet's one destructive control, at the very bottom)

    private var deleteRow: some View {
        Button {
            confirmDelete = true
        } label: {
            Label("Delete Task", systemImage: "trash")
        }
        // A key like every other: the family's round destructive kind.
        .buttonStyle(.walnut(.destructive, fullWidth: true))
        .disabled(controller.acting)
        .accessibilityIdentifier("task.delete")
    }

    /// Live list row (the optimistic writes land here first).
    private var taskRow: WalnutTask? {
        tasks.tasks.first(where: { $0.id == controller.taskId })
    }

    /// Optimistic delete: dismiss + remove NOW; revert + toast on failure.
    /// Rows outside the list projection fall back to the awaited controller
    /// path (there is no local row to remove optimistically).
    private func deleteOptimistically(force: Bool) {
        guard taskRow != nil else {
            Task { if await controller.delete(force: force) { onDeleted() } }
            return
        }
        let taskId = controller.taskId
        onDeleted() // close the sheet immediately — the row is already gone
        Task {
            if let failure = await tasks.deleteTask(id: taskId, force: force) {
                // Row restored by the store; explain on the toast surface.
                tasks.transientError = failure
            }
        }
    }

    // MARK: - Relations (blocked / parent / children)

    private func relationsBlock(_ detail: TaskDetail) -> some View {
        // A related task opens its conversation (its task page only when it has none).
        relationsList(detail)
    }

    @ViewBuilder
    private func relationsList(_ detail: TaskDetail) -> some View {
        if detail.isBlocked == true, let deps = detail.resolvedDependencies, !deps.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Label("Blocked by", systemImage: "hand.raised.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.warning)
                ForEach(deps) { dep in
                    relativeRow(dep)
                }
            }
        }
        // The team, by the words the console uses: this task's Leader, and its Workers. Each row
        // ends with the unlink key; a link released from this phone leaves at once.
        let me = controller.taskId
        if let parent = detail.parent, !tasks.wasReleased(me, from: parent.id) {
            VStack(alignment: .leading, spacing: 6) {
                sectionHeader("Leader")
                relativeRow(parent, unlink: (worker: me, leader: parent.id, label: "Leave \(title(of: parent))"))
            }
        }
        let workers = (detail.children ?? []).filter { !tasks.wasReleased($0.id, from: me) }
        if !workers.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                sectionHeader("Workers")
                ForEach(workers) { child in
                    relativeRow(child, unlink: (worker: child.id, leader: me, label: "Release \(title(of: child)) from this team"))
                }
            }
        }
        if let releaseError {
            Text(releaseError)
                .font(.caption)
                .foregroundStyle(Theme.danger)
                .accessibilityIdentifier("task.relative.unlink.error")
        }
    }

    private func title(of relative: TaskDetail.Relative) -> String {
        let full = tasks.tasks.first(where: { $0.id == relative.id })
        return AskProjectName.displayTitle(full?.title ?? relative.title, project: full?.project, orgRole: full?.orgRole)
    }

    /// Release one worker from its leader; the page reads its relations again once it is done.
    private func release(worker: String, leader: String) {
        guard releasing.insert(worker).inserted else { return }
        releaseError = nil
        Task {
            releaseError = await tasks.releaseFromLeader(id: worker, leaderId: leader)
            releasing.remove(worker)
            guard releaseError == nil else { return }
            // Its relations read again: once they did, the server's answer says it, not this phone.
            controller.errorMessage = nil
            await controller.load()
            if controller.errorMessage == nil { tasks.forgetRelease(worker) }
        }
    }

    private func relativeRow(_ relative: TaskDetail.Relative, unlink: (worker: String, leader: String, label: String)? = nil) -> some View {
        // The one status the user reads (TeamStatusModel), as the Team section shows it, from
        // the live store; the detail snapshot's phase only for a task this phone has not loaded.
        let full = tasks.tasks.first(where: { $0.id == relative.id })
        let done = full.map { TeamStatusModel.state(of: $0) == .done }
            ?? (relative.phase == "COMPLETE" || relative.status == "done")
        let icon = Image(systemName: done ? "checkmark.circle.fill" : "circle")
            .font(.caption)
            .foregroundStyle(done ? Theme.success : .secondary)
        let shownTitle = AskProjectName.displayTitle(full?.title ?? relative.title, project: full?.project, orgRole: full?.orgRole)
        let title = Text(shownTitle).font(.subheadline)
        @ViewBuilder var state: some View {
            if let full {
                UserStatePill(state: TeamStatusModel.state(of: full), stuck: TeamStatusModel.isStuck(full))
            } else if let phase = relative.phase {
                Text(Self.phaseLabel(phase))
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
        }
        let chevron = Image(systemName: "chevron.right")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.tertiary)
        let open = Button {
            onOpenTask(relative.id, shownTitle)
        } label: { Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) { icon; state }
                    title.lineLimit(3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(spacing: 8) {
                    icon
                    title.lineLimit(1)
                    Spacer()
                    state
                    chevron
                }
            }
        }
        .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("task.relative.\(relative.id)")
        // The unlink key beside the row's own button, so a tap on it never opens the task.
        return HStack(alignment: .center, spacing: 0) {
            open
            if let unlink {
                TeamUnlinkButton(id: "task.relative.unlink.\(unlink.worker)", label: unlink.label, disabled: releasing.contains(unlink.worker)) {
                    release(worker: unlink.worker, leader: unlink.leader)
                }
                .padding(.trailing, -10)
            }
        }
    }

    // MARK: - Description / note readback + editing

    @ViewBuilder
    private func descriptionBlock(_ detail: TaskDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                sectionHeader("Description")
                Spacer()
                Button {
                    onEditField(TaskFieldEdit(field: .description, text: detail.description ?? ""))
                } label: {
                    Text(detail.description?.isEmpty == false ? "Edit" : "Add")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.tint)
                }
                .accessibilityIdentifier("task.editDescription")
            }
            if let description = detail.description, !description.isEmpty {
                Text(description)
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
            } else {
                Text("No description")
                    .font(.subheadline)
                    .foregroundStyle(.tertiary)
            }
        }
    }

    @ViewBuilder
    private func noteBlock(_ detail: TaskDetail) -> some View {
        if let note = detail.note, !note.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    sectionHeader("Note")
                    Spacer()
                    Button {
                        onEditField(TaskFieldEdit(field: .note, text: note))
                    } label: {
                        Text("Edit")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.tint)
                    }
                    .accessibilityIdentifier("task.editNote")
                }
                // The living document can be LONG (work logs) — plain text,
                // clipped with expand-on-tap, so the sheet never pays a full
                // markdown parse + layout for a 50KB note on open.
                CollapsibleText(text: note, collapsedLines: 12)
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
    }

    /// A phase in the user's status words (PhaseWords); an unknown one title-cased.
    static func phaseLabel(_ phase: String) -> String {
        PhaseWords.label(phase) ?? phase.split(separator: "_")
            .map { $0.prefix(1).uppercased() + $0.dropFirst().lowercased() }
            .joined(separator: " ")
    }
}

/// Plain-text block clipped to N lines with an expand toggle. Cheap by
/// construction: SwiftUI lays out only the clipped window while collapsed.
struct CollapsibleText: View {
    let text: String
    let collapsedLines: Int

    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .lineLimit(expanded ? nil : collapsedLines)
                .textSelection(.enabled)
            // Heuristic: only offer the toggle when clipping is plausible.
            if text.count > collapsedLines * 40 {
                Button(expanded ? "Show less" : "Show more") {
                    withAnimation(.snappy(duration: 0.2)) { expanded.toggle() }
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.tint)
            }
        }
    }
}
