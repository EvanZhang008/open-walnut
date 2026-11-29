import SwiftUI

/// Pick (or create) the project a task is filed under.
///
/// Replaces the detail sheet's inline text field, which required knowing the
/// project's exact spelling and offered no list at all. Creating is kept because
/// the old field could do it: an unknown name auto-creates the registry row
/// server-side, so the search text doubles as the new-project name.
struct TaskProjectPicker: View {
    /// "" = Inbox.
    let current: String
    /// What is being filed, e.g. "task:<id>" or "new-session": the mic's surface key, so a take
    /// saved in one picker comes back only into the picker for the same thing.
    let voiceKey: String
    /// The new-task sheet (experiment `project_first_start`): the registry's projects are listed
    /// too, one spelling per name. Off, the list is the projects that hold tasks or folders.
    var listsRegistry = false
    let onPick: (String) -> Void

    @Environment(TasksStore.self) private var tasks
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    /// Create waits for words still being spoken or transcribed into the name (`DictationSendGate`).
    @State private var sendGate = DictationSendGate()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                    VoiceDictationField(
                        text: $query, surface: "project-picker:\(voiceKey)", box: "project-search"
                    ) {
                        TextField("Search or new project name", text: $query)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("task.project.search")
                    }
                }
                // The family's field box: grey fill, the control corner, a 44pt line.
                .walnutFieldBox()
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.bar)
                ScrollViewReader { scroll in
                    List {
                        Section {
                            row(name: "", label: NewTaskSeed.inboxHeader, icon: "tray")
                        }
                        Section {
                            ForEach(matches, id: \.self) { name in
                                row(name: name, label: AskProjectName.display(name), icon: "folder")
                            }
                            if let newName {
                                Button {
                                    sendGate.send { _ in
                                        // Read again after a wait: the spoken words are in the name now.
                                        if let name = self.newName { pick(name) }
                                    }
                                } label: {
                                    DictationSendLabel(gate: sendGate, title: "Create \"\(newName)\"", systemImage: "plus.circle")
                                        .font(.body)
                                        .foregroundStyle(Theme.tint)
                                }
                                .accessibilityIdentifier("task.project.create")
                            }
                        } header: {
                            Text(matches.isEmpty && newName == nil ? "No projects yet" : "Projects")
                        }
                    }
                    .onAppear {
                        guard !current.isEmpty else { return }
                        scroll.scrollTo(current, anchor: .center)
                    }
                }
            }
            .dictationSendGate(sendGate)
            // A new project's name being typed is kept nowhere else: a push waits for it.
            .holdsNavigation(!query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || sendGate.isWaiting)
            .navigationTitle("Project")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { sendGate.cancelWait(); dismiss() }
                }
            }
        }
        .accessibilityIdentifier("task.project.picker")
    }

    private func row(name: String, label: String, icon: String) -> some View {
        Button {
            pick(name)
        } label: {
            HStack {
                Image(systemName: icon)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(label)
                    .font(.body)
                    .foregroundStyle(name == current ? Theme.tint : .primary)
                    .lineLimit(1)
                Spacer()
                if name == current {
                    Image(systemName: "checkmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.tint)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func pick(_ name: String) {
        onPick(name)
        dismiss()
    }

    /// Every project the phone knows about. Tasks name the ones in the loaded
    /// projection; folders name the rest, including projects whose tasks are all
    /// out of the current window (an empty project is still a place to file to).
    /// The task's own project is always included so the checkmark has a row.
    private var projectNames: [String] {
        Self.projectNames(
            current: current, held: tasks.tasks.map(\.project) + tasks.taskFolders.map(\.project),
            registry: listsRegistry ? tasks.projectSources.values.map(\.name) : nil
        )
    }

    /// The list's names, sorted. `registry` (the new-task sheet only): the registry's projects
    /// too (`GET /projects`), so one with no task yet (a project just set up with a code source)
    /// is a place to file to, and one spelling per name. nil: exactly the projects `held` names.
    static func projectNames(current: String, held: [String], registry: [String]?) -> [String] {
        var seen = Set<String>()
        if let registry {
            var lowered = Set<String>()
            for name in [current] + held + registry.filter({ !AskProjectName.isAsk($0) }) where !name.isEmpty {
                if lowered.insert(name.lowercased()).inserted { seen.insert(name) }
            }
        } else {
            for name in held where !name.isEmpty { seen.insert(name) }
            if !current.isEmpty { seen.insert(current) }
        }
        return seen.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    private var matches: [String] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return projectNames }
        return projectNames.filter {
            $0.localizedCaseInsensitiveContains(trimmed)
                || AskProjectName.display($0).localizedCaseInsensitiveContains(trimmed)
        }
    }

    /// The search text as a NEW project name, when it is not already one.
    private var newName: String? {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty,
              !projectNames.contains(where: {
                  $0.localizedCaseInsensitiveCompare(trimmed) == .orderedSame
                      || AskProjectName.display($0).localizedCaseInsensitiveCompare(trimmed) == .orderedSame
              }),
              trimmed.localizedCaseInsensitiveCompare(NewTaskSeed.inboxHeader) != .orderedSame
        else { return nil }
        return trimmed
    }
}
