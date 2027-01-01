import SwiftUI

/// Move a task to another harness or host, in one place: the web's Transfer window for a phone. Model,
/// permissions and folder keep what the task has; the web window changes those too.
struct TaskTransferSheet: View {
    let taskId: String
    let sessionId: String
    /// Where the task runs, as its session says: "" is the Mac.
    let host: String

    @Environment(\.dismiss) private var dismiss
    @State private var options: TransferOptions?
    @State private var pick: TransferPick?
    @State private var loadError: String?
    @State private var macAway = false
    /// Why the server would not move it: an alert, seen wherever the form is scrolled to.
    @State private var refusal: String?
    @State private var sending = false
    /// Cancel was pressed while the move was on its way to the server: it is taken back once that answers.
    @State private var calledOff = false
    @State private var open = true
    private let api = WalnutAPI()

    var body: some View {
        NavigationStack {
            Form {
                if let options, options.defaultMode == nil {
                    // An older server reads no summary default: the footers below would not be true there.
                    Text("Update Walnut on your computer to transfer from the phone.")
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("transfer.oldServer")
                } else if let options, let pick {
                    if macAway {
                        Section {
                            Text("Your Mac is not answering. This phone keeps the move and starts it once your Mac is back and Walnut is open here.")
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("transfer.macAway")
                        }
                    } else {
                        Section("Harness") {
                            ForEach(options.engines) { engine in
                                row(engine.displayName, now: engine.id == options.source?.engine, picked: pick.engine == engine.id,
                                    blocked: options.blocked(engine: engine.id, host: pick.host), id: "transfer.engine.\(engine.id)") { self.pick?.engine = engine.id }
                            }
                        }
                    }
                    Section("Host") {
                        ForEach(options.hosts) { host in
                            row(host.name, now: host.alias == options.source?.host, picked: pick.host == host.alias,
                                blocked: options.blocked(engine: pick.engine, host: host.alias), id: "transfer.host.\(host.alias)") { self.pick?.host = host.alias }
                        }
                    }
                    Section {
                        row("Start from a summary", picked: pick.shownMode(options) == "brief", id: "transfer.mode.brief") { self.pick?.mode = "brief" }
                        row("Carry the conversation", picked: pick.shownMode(options) == "carry", id: "transfer.mode.carry") { self.pick?.mode = "carry" }
                    } header: {
                        Text("Start")
                    } footer: {
                        Text(pick.shownMode(options) == "brief"
                             ? "Its session writes a summary first, which can take a few minutes. When it cannot, Walnut carries the conversation if it fits."
                             : "The new session gets the whole conversation when it fits, or else a summary.")
                    }
                } else if options != nil {
                    Text("This task has no conversation to move.").foregroundStyle(.secondary)
                } else if loadError == nil {
                    HStack { ProgressView(); Text("Loading…").foregroundStyle(.secondary) }
                } else {
                    Text(loadError ?? "").foregroundStyle(.secondary).accessibilityIdentifier("transfer.loadError")
                    Button("Retry") { Task { await load() } }
                }
            }
            .disabled(sending)
            .navigationTitle("Transfer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Cancel") { calledOff = sending; dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    if sending { ProgressView() } else {
                        Button("Transfer") { Task { await transfer() } }
                            .disabled(blocked)
                            .accessibilityIdentifier("transfer.submit")
                    }
                }
            }
            .task { await load() }
            .onDisappear { open = false }
            .alert("Not transferred", isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusal = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(refusal ?? "")
            }
        }
    }

    private var blocked: Bool {
        guard let options, options.defaultMode != nil, let pick else { return true }
        return pick.blocker(options) != nil
    }

    private func row(_ title: String, now: Bool = false, picked: Bool, blocked: String? = nil, id: String, choose: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Button(action: choose) {
                HStack {
                    Text(title).foregroundStyle(blocked == nil ? .primary : .secondary)
                    Spacer()
                    if now { Text("Now").font(.caption).foregroundStyle(.secondary) }
                    if picked { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.tint) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(blocked != nil && !picked)
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityHint(blocked ?? "")
            .accessibilityIdentifier(id)
            // Outside the button: a disabled one fades what it holds, and the reason has to be read.
            if let blocked { Text(blocked).font(.caption).foregroundStyle(.secondary) }
        }
    }

    private func load() async {
        loadError = nil
        do {
            let read = try await api.transferOptions(taskId: taskId)
            _ = DurableStore.save(read, key: TaskTransfers.optionsKey)
            options = read
            if pick == nil { pick = read.source.map(TransferPick.init) }
        } catch let error as APIError where error.isCancelled {
            return
        } catch {
            if TaskTransfers.keeps(after: error), let last = DurableStore.load(TransferOptions.self, key: TaskTransfers.optionsKey) {
                let away = last.away(host: host)
                macAway = true
                options = away
                if pick == nil { pick = away.source.map(TransferPick.init) }
                return
            }
            loadError = SessionControlsSheet.friendlyControlError(error)
        }
    }

    /// The sheet waits for the first answer, which holds most refusals; the move is then followed above the composer.
    private func transfer() async {
        guard let options, let pick, !blocked, !sending else { return }
        sending = true
        defer { sending = false }
        do {
            try await TaskTransfers.shared.start(taskId: taskId, body: pick.body, place: pick.place(options), from: sessionId)
            if calledOff { return await TaskTransfers.shared.cancel(taskId: taskId) }
            AppLog.info("transfer", "task transfer started", ["taskId": taskId, "engine": pick.engine, "host": pick.host])
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } catch {
            AppLog.info("transfer", "task transfer refused", ["taskId": taskId])
            let why = SessionControlsSheet.friendlyControlError(error)
            if open { refusal = why } else if !calledOff { TaskTransfers.shared.refused(taskId: taskId, place: pick.place(options), why: why) }
        }
    }
}
