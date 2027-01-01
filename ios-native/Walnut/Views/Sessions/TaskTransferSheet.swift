import SwiftUI

/// Move a task to another harness or host, in one place: the web's Transfer window for a phone. Model,
/// permissions and folder keep what the task has; the web window changes those too.
struct TaskTransferSheet: View {
    let taskId: String
    let sessionId: String
    /// Where the task runs, as its session says: "" is the Mac.
    let host: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var options: TransferOptions?
    @State private var pick: TransferPick?
    @State private var loadError: String?
    @State private var macAway = false
    /// Why the server would not move it: an alert, seen wherever the form is scrolled to.
    @State private var refusal: String?
    @State private var sending = false
    /// The server took the move: the sheet closes as it stands, with no word about a move on its way.
    @State private var started = false
    /// Cancel was pressed while the move was on its way to the server: it is taken back once that answers.
    @State private var calledOff = false
    @State private var open = true
    /// The choices are slow to come, and the sheet says so.
    @State private var slow = false
    /// A move that was on its way ended while the sheet was open: what it showed is read again before it can send.
    @State private var rereading = false
    @State private var ended: TaskTransfers.Run?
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
                    if let moving = moving ?? ended, !sending, !started {
                        Section {
                            Text("This task is already on its way. " + moving.words)
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("transfer.already")
                        }
                    }
                    if macAway {
                        Section {
                            Text("Your Mac is not answering. The move waits on this phone, and starts when your Mac is back and Walnut is open. Only the host can be picked now.")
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
                        Text("Conversation")
                    } footer: {
                        Text(pick.shownMode(options) == "brief"
                             ? "The summary is written first, which can take a few minutes."
                             : "If it is too long for the new session, a summary goes instead.")
                    }
                } else if options != nil {
                    Text("This task has no conversation to move.").foregroundStyle(.secondary)
                } else if loadError == nil {
                    HStack { ProgressView(); Text(slow ? "Your Mac is slow to answer. Still trying…" : "Loading…").foregroundStyle(.secondary) }
                } else {
                    Text(loadError ?? "").foregroundStyle(.secondary).accessibilityIdentifier("transfer.loadError")
                    Button("Retry") { Task { await load() } }
                }
            }
            .disabled(sending || started || moving != nil || rereading)
            // With many hosts how the conversation goes is further down than the button that starts it.
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let options, let pick, !blocked {
                    // The answer to the tap takes some seconds: a spinner in the corner said nothing of it.
                    Text(sending || started ? "Starting the move…" : pick.says(options))
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 16)
                        .padding(.top, 12)
                        .padding(.bottom, 6)
                        .background(.bar)
                        .accessibilityIdentifier("transfer.says")
                }
            }
            .navigationTitle("Transfer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Cancel") { calledOff = sending; dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if sending || started { ProgressView() } else {
                        Button("Transfer") { Task { await transfer() } }
                            .disabled(blocked)
                            .accessibilityIdentifier("transfer.submit")
                    }
                }
            }
            .task { await load() }
            .task {
                try? await Task.sleep(for: .seconds(5))
                slow = true
            }
            .onChange(of: moving) { was, now in
                // At once, not in the task: in between, the old choices could be sent again.
                if now == nil, let was, !sending, !started { rereading = true; ended = was; Task { await readAgain() } }
            }
            .onDisappear {
                open = false
                if !sending, !started, moving == nil { TaskTransfers.shared.picks[taskId] = pick }
            }
            .alert("Not moved", isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusal = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(refusal ?? "")
            }
        }
    }

    /// One move of a task at a time: the server would join a second one to it.
    private var moving: TaskTransfers.Run? {
        TaskTransfers.shared.runs[taskId].flatMap { $0.stage.ended ? nil : $0 }
    }

    private var blocked: Bool {
        if moving != nil || rereading { return true }
        guard let options, options.defaultMode != nil, let pick else { return true }
        return pick.blocker(options) != nil
    }

    private func row(_ title: String, now: Bool = false, picked: Bool, blocked: String? = nil, id: String, choose: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Button(action: choose) {
                HStack {
                    Text(title).foregroundStyle(blocked == nil ? .primary : .secondary)
                    Spacer()
                    if now, !typeSize.isAccessibilitySize { nowMark }
                    if picked { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.tint) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(TransferRowStyle())
            .disabled(blocked != nil && !picked)
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityHint(blocked ?? "")
            .accessibilityIdentifier(id)
            // Beside a name at the largest sizes it leaves no room for one word of it.
            if now, typeSize.isAccessibilitySize { nowMark }
            // Outside the button: a disabled one fades what it holds, and the reason has to be read.
            if let blocked { Text(blocked).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
        // Two lines fill the row to its edges; the rows around it have air.
        .padding(.vertical, blocked == nil ? 0 : 6)
    }

    private var nowMark: some View { Text("Now").font(.caption).foregroundStyle(.secondary) }

    /// The task runs somewhere else now, or stays after all: the rows say which, and nothing old is sent.
    private func readAgain() async {
        defer { rereading = false; ended = nil }
        // Right after a move the new session has no conversation on record for a moment.
        for _ in 0..<10 where open {
            if let read = try? await api.transferOptions(taskId: taskId), let source = read.source {
                read.keep()
                options = read
                pick = keptPick(in: read) ?? TransferPick(source)
                return
            }
            try? await Task.sleep(for: .seconds(2))
        }
        options = nil
        pick = nil
        loadError = Self.unread
    }

    private static let unread = "The choices could not be read. Check that your Mac and this phone are online, then try again."

    private func keptPick(in read: TransferOptions) -> TransferPick? {
        TaskTransfers.shared.picks[taskId].flatMap { $0.holds(in: read) ? $0 : nil }
    }

    private func load() async {
        loadError = nil
        do {
            let read = try await api.transferOptions(taskId: taskId)
            read.keep()
            options = read
            if pick == nil { pick = keptPick(in: read) ?? read.source.map(TransferPick.init) }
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
            loadError = Self.unread
        }
    }

    /// The sheet waits for the first answer, which holds most refusals; the move is then followed above the composer.
    private func transfer() async {
        guard let options, let pick, !blocked, !sending else { return }
        sending = true
        defer { sending = false }
        do {
            try await TaskTransfers.shared.start(taskId: taskId, body: pick.body, place: pick.place(options), from: sessionId)
            // For a next try, when it fails or is called off. One that lands has moved the task, and they hold no more.
            TaskTransfers.shared.picks[taskId] = pick
            started = true
            if calledOff { return await TaskTransfers.shared.cancel(taskId: taskId) }
            AppLog.info("transfer", "task transfer started", ["taskId": taskId, "engine": pick.engine, "host": pick.host])
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } catch {
            AppLog.info("transfer", "task transfer refused", ["taskId": taskId])
            let why = TaskTransfers.why(error)
            if open { refusal = why } else if !calledOff { TaskTransfers.shared.refused(taskId: taskId, place: pick.place(options), why: why) }
        }
    }
}

/// A plain row that keeps its words as they are while it cannot be picked: the system's fades them past reading.
private struct TransferRowStyle: ButtonStyle { // ui-standard-ok: a form's own row, no key drawn
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
    }
}
