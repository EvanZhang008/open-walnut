import SwiftUI

/// A task with no session yet: which host it will start on. Nothing starts here; its files go along.
struct TaskStartHostRow: View {
    let detail: TaskDetail
    /// Reads the task again: its record says where it starts and whether its files are still on their way.
    let reload: () async -> Void
    @State private var picking = false
    /// The host its files were last seen going to: when it does not start there after that, the copy failed.
    @State private var going: String?

    private var words: String {
        if let to = detail.startMove?.host { return "Its files are going to \(Self.name(to))" }
        if let going, detail.startHost?.host != going { return "Its files did not get to \(Self.name(going))" }
        if let to = detail.startHost?.host { return "Starts on \(Self.name(to))" }
        return "Choose where it starts"
    }

    var body: some View {
        Button { picking = true } label: {
            HStack {
                Label(words, systemImage: "desktopcomputer")
                Spacer()
                if detail.startMove != nil { ProgressView() } else {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(detail.startMove != nil)
        .accessibilityIdentifier("task.startHost")
        .task(id: detail.startMove) {
            guard let to = detail.startMove?.host else { return }
            going = to
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                await reload()
            }
        }
        .panel(isPresented: $picking) {
            TaskStartHostSheet(taskId: detail.id, reload: reload)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    /// The host's own name, from the choices read last.
    private static func name(_ alias: String) -> String {
        DurableStore.load(TransferOptions.self, key: TaskTransfers.optionsKey)?.hosts.first { $0.alias == alias }?.name
            ?? (alias == "__local__" ? "Mac" : alias)
    }
}

private struct TaskStartHostSheet: View {
    let taskId: String
    let reload: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var hosts: [TransferOptions.Host]?
    @State private var loadError: String?
    @State private var refusal: String?
    /// The host being asked for.
    @State private var asking: String?
    private let api = WalnutAPI()

    var body: some View {
        NavigationStack {
            Form {
                if let hosts {
                    Section {
                        ForEach(hosts) { host in
                            Button { Task { await choose(host) } } label: {
                                HStack {
                                    Text(host.name).foregroundStyle(.primary)
                                    Spacer()
                                    if asking == host.alias { ProgressView() }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("startHost.\(host.alias)")
                        }
                    } footer: {
                        Text("The files it has go along. Choosing a host does not start the task.")
                    }
                } else if let loadError {
                    Text(loadError).foregroundStyle(.secondary)
                    Button("Retry") { Task { await load() } }
                } else {
                    HStack { ProgressView(); Text("Loading…").foregroundStyle(.secondary) }
                }
            }
            .disabled(asking != nil)
            .navigationTitle("Where it starts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Cancel") { dismiss() } } }
            .task { await load() }
            .alert("Not changed", isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusal = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(refusal ?? "")
            }
        }
    }

    private func load() async {
        loadError = nil
        do {
            let read = try await api.transferOptions(taskId: taskId)
            _ = DurableStore.save(read, key: TaskTransfers.optionsKey)
            hosts = read.hosts
        } catch let error as APIError where error.isCancelled {
            return
        } catch {
            loadError = SessionControlsSheet.friendlyControlError(error)
        }
    }

    private func choose(_ host: TransferOptions.Host) async {
        asking = host.alias
        defer { asking = nil }
        do {
            let answer = try await api.moveUnstarted(taskId: taskId, host: host.alias)
            AppLog.info("transfer", "start host chosen", ["taskId": taskId, "host": host.alias, "state": answer.state])
            await reload()
            dismiss()
        } catch {
            if (error as? APIError)?.code == "already_started" { await reload() }
            refusal = SessionControlsSheet.friendlyControlError(error)
        }
    }
}
