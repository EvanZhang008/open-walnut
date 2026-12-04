import SwiftUI

/// One session row in the Tasks panel's Sessions tab — status dot, title,
/// host/model chips, relative activity time. Read-only (v1 projection).
struct SessionRowView: View {
    let session: WalnutSession
    var project: String? = nil
    var orgRole: String? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            statusDot
                .padding(.top, 5)

            VStack(alignment: .leading, spacing: 3) {
                // Task name IS the row — give it two lines so long names show as
                // much as possible. No grey preview subtitle (it stole a line
                // from the name and read as clutter).
                HStack(alignment: .top, spacing: 5) {
                    if session.isPinned {
                        Image(systemName: "pin.fill")
                            .font(.caption2)
                            .foregroundStyle(Theme.tint)
                            .padding(.top, 3)
                    }
                    Text(AskProjectName.displayTitle(session.rowTitle, project: session.project ?? project, orgRole: orgRole))
                        .font(.body.weight(.medium))
                        .lineLimit(2)
                    if session.forkDepth > 0 {
                        HStack(spacing: 2) {
                            Image(systemName: "arrow.triangle.branch")
                                .font(Theme.Glyph.xs.font(.semibold))
                            if session.forkDepth > 1 {
                                Text("\(session.forkDepth)")
                                    .font(.caption2.weight(.semibold))
                            }
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        // A tag is round (it can be a glyph with no words, so not a WalnutBadge).
                        .background(Color(.tertiarySystemFill), in: Capsule(style: .continuous))
                    }
                }
                // The tags never shrink (a badge keeps its one line), so at the largest text
                // sizes one row of them was wider than the screen and pushed the whole task
                // page past both edges (2026-12-04, lane B: Watch 0.7 pt off the right edge).
                // When they do not fit side by side, they stack, and a tag still wider than the
                // column (a long host name) shortens rather than widen the page.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) { metaItems(shrinks: false) }
                    VStack(alignment: .leading, spacing: 3) { metaItems(shrinks: true) }
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityIdentifier("task.session.\(session.id)")
    }

    /// The host tag, the model tag and when the session last ran.
    @ViewBuilder
    private func metaItems(shrinks: Bool) -> some View {
        chip(session.isLocal ? "Mac" : session.host,
             icon: session.isLocal ? "laptopcomputer" : "server.rack", shrinks: shrinks)
        if let model = session.model {
            chip(WalnutSession.shortModelName(model), icon: nil, shrinks: shrinks)
        }
        if let when = session.lastActiveValue {
            Text(AppClock.relativeNamed(when))
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .lineLimit(1)
        }
    }

    private var statusDot: some View {
        Circle()
            .fill(statusColor)
            .frame(width: 9, height: 9)
    }

    private var statusColor: Color {
        switch session.statusKind {
        case .running: return Theme.success
        case .idle: return Theme.warning
        case .error: return Theme.danger
        case .stopped, .unknown: return Color(.systemGray3)
        }
    }

    /// The host and model tags: the family badge, neutral.
    private func chip(_ text: String, icon: String?, shrinks: Bool) -> some View {
        WalnutBadge(text: text, systemImage: icon, shrinks: shrinks)
    }

}

/// Session metadata — Details / Task / About, presented from the conversation
/// page's info button. The live transcript now lives on SessionConversationView;
/// this sheet is the "what is this session" reference. `processStatus` is passed
/// in so the sheet reflects the conversation's live status, not the stale
/// projection value the row was rendered with.
struct SessionInfoSheet: View {
    let session: WalnutSession
    let processStatus: String

    var body: some View {
        NavigationStack {
            List {
                Section {
                    SessionRowView(session: session)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }

                Section("Details") {
                    row("Status", processStatus.capitalized)
                    row("Machine", session.isLocal ? "Mac (primary)" : session.host)
                    // The working folder, whole and selectable, right under the machine it
                    // is on: the fact people open this sheet for (2026-11-21).
                    if let cwd = session.cwd, !cwd.isEmpty {
                        folderRow(cwd)
                    }
                    if let model = session.model { row("Model", model) }
                    if let mode = session.mode { row("Mode", mode.capitalized) }
                    row("Messages", "\(session.messageCount)")
                    if let started = WalnutTask.parseISO(session.startedAt) {
                        row("Started", started.formatted(date: .abbreviated, time: .shortened))
                    }
                    if let active = session.lastActiveValue {
                        row("Last active", active.formatted(date: .abbreviated, time: .shortened))
                    }
                }

                // A session IS a task: the linked-task row carries the FULL
                // task capability set in place — inline ○/✓ + pin toggles, tap
                // → TaskDetailSheet (status/priority/due/description/note/
                // star/delete). Falls back to the read-only title when the
                // session predates task linking.
                if let taskId = session.taskId {
                    Section("Task") {
                        SessionTaskRow(
                            taskId: taskId,
                            fallbackTitle: session.taskTitle,
                            project: session.project
                        )
                    }
                } else if let taskTitle = session.taskTitle {
                    Section("Task") {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(AskProjectName.displayTitle(taskTitle, project: session.project))
                            // One grouping layer now: the project, or Inbox.
                            let project = session.project ?? ""
                            Text(project.isEmpty ? "Inbox" : AskProjectName.display(project))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                if let description = session.description, !description.isEmpty {
                    Section("About") {
                        Text(description)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Session")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    /// The folder never truncates: a long worktree path wraps, and a long press selects it
    /// for Copy (text selection owns the long press, so no context menu competes with it).
    private func folderRow(_ path: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Folder").foregroundStyle(.secondary)
            Text(path)
                .font(.footnote.monospaced())
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .accessibilityIdentifier("session-info-folder")
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .multilineTextAlignment(.trailing)
                .lineLimit(3)
                .font(.callout)
        }
    }
}
