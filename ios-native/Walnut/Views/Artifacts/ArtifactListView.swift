import SwiftUI

/// Everything a thread or a task holds, by kind, each with how far it got and who made it, and one field that adds a link or a
/// file. One panel for a card's tag, its three dots and the task page. A review opens its page here; a ticket or a document
/// opens at once. What is typed stays in the field through any close, until the server took it (`ComposerDrafts`).
struct ArtifactListView: View {
    let target: ArtifactListTarget
    private let model: ArtifactsModel

    @State private var held: ArtifactsHeld
    @State private var pages: [String] = []
    @State private var openedTask: TaskOpenTarget?
    /// A change is on its way: one at a time.
    @State private var busy = false
    /// Why the last change was refused.
    @State private var refused: String?
    @Environment(\.dismiss) private var dismiss

    init(target: ArtifactListTarget, model: ArtifactsModel = .shared) {
        self.target = target
        self.model = model
        // The server's rows, or before them what the phone has of the task's links.
        let kept = model.answer(target.place)?.rows
        _held = State(initialValue: ArtifactsHeld(kept ?? ArtifactRow.rows(of: target.links), known: kept != nil))
    }

    static func draftKey(_ place: WalnutAPI.ArtifactPlace) -> String {
        switch place {
        case .thread(let node, let id): "artifact-add:\(node)/\(id)"
        case .task(let id): "artifact-add:\(id)"
        }
    }
    private var draftKey: String { Self.draftKey(target.place) }
    private var typed: String { ComposerDrafts.shared.draft(draftKey) }
    private var words: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack(path: $pages) {
            list
                .navigationTitle("Artifacts")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }.accessibilityIdentifier("artifacts.done")
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) { addBar }
                .navigationDestination(for: String.self) { id in
                    if let row = held.row(id) {
                        ArtifactReviewPage(row: row, known: held.isConfirmed(id), threads: threads, onTask: openTask, onThread: openThread)
                    }
                }
        }
        .task { await read() }
        .onChange(of: model.answer(target.place)) { _, now in if let now { held.reads(now.rows) } }
        .panel(item: $openedTask) { TaskSessionSheet(target: $0).presentationDetents([.large]).presentationDragIndicator(.visible) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("artifacts.list")
    }

    private func read() async {
        if await model.ask(target.place), let now = model.answer(target.place) { held.settles(now.rows) }
    }

    private var list: some View {
        let rows = held.rows
        return List {
            if rows.isEmpty { none }
            ForEach(ArtifactGroups.of(rows), id: \.title) { group in
                Section(group.title) {
                    ForEach(group.rows) { row in
                        ArtifactListRow(row: row, address: row.address(among: rows), known: held.isConfirmed(row.target), busy: busy,
                                        onPage: row.group == .review ? { pages.append(row.target) } : nil, onOff: { change(.remove(row.target)) })
                            .modifier(ArtifactFileOpening(row: row, holder: holder))
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder
    private var none: some View {
        if held.known {
            WalnutEmptyState(title: "Nothing attached yet", size: .row, titleIdentifier: "artifacts.none")
        } else if model.failed(target.place) {
            WalnutEmptyState(title: "Couldn't load the artifacts", size: .row, actionTitle: "Retry") { Task { await read() } }
        } else {
            ProgressView().frame(maxWidth: .infinity)
        }
    }

    private var addBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let refused {
                Text(refused).font(.footnote).foregroundStyle(Theme.dangerText).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("artifacts.refused")
            }
            HStack(spacing: 8) {
                TextField("Add a link or a file path", text: Binding(get: { typed }, set: { ComposerDrafts.shared.setDraft($0, key: draftKey); refused = nil }))
                    .textFieldStyle(.walnut)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .onSubmit(add)
                    .accessibilityIdentifier("artifacts.add.field")
                Button("Add", action: add)
                    .buttonStyle(.walnut(.secondary))
                    .disabled(busy || words.isEmpty)
                    .accessibilityIdentifier("artifacts.add")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }

    private func add() {
        let words = words
        guard !words.isEmpty else { return }
        change(.add(words))
    }

    private func change(_ what: WalnutAPI.ArtifactChange) {
        guard !busy else { return }
        busy = true
        refused = nil
        Task {
            defer { busy = false }
            if let why = await model.change(target.place, what) {
                refused = why
                AccessibilityNotification.Announcement(why).post()
                return
            }
            // Words typed while it was on its way are the next one.
            if case .add(let sent) = what, words == sent { ComposerDrafts.shared.clear(draftKey) }
            if let now = model.answer(target.place) { held.changed(what, after: now.rows) }
        }
    }

    private func openTask(_ by: ArtifactRow.By) { openedTask = TaskOpenTarget(id: by.id, title: by.title) }

    /// The list of a thread's own card goes back to that card.
    private func openThread(_ t: ArtifactThread) {
        if case .thread(_, t.id) = target.place { return dismiss() }
        ThreadDeepLink.openThread(taskId: t.node, threadId: t.id, title: t.title)
    }

    /// The threads the work is in: the card's own, or the ones the server names for a task.
    private var threads: [ArtifactThread] {
        switch target.place {
        case .thread(let node, let id): [ArtifactThread(id: id, title: target.title, node: node)]
        case .task: model.answer(target.place)?.threads ?? []
        }
    }
    /// The task whose machine a path is looked up on first, where the row names none.
    private var holder: String {
        switch target.place {
        case .thread(let node, _): node
        case .task(let id): id
        }
    }
}

/// A key that opens a link as any other of the app: a URL in the browser, a path in the file viewer. It reads `openURL` itself,
/// so a path reaches the `ArtifactFileOpening` around the key and not the page's own.
struct ArtifactOpenKey<Words: View>: View {
    let target: String
    /// What a press does instead (a review has a page).
    var instead: (() -> Void)? = nil
    @ViewBuilder let words: Words
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let instead { return instead() }
            if let url = Self.url(target) { openURL(url) }
        } label: { words.contentShape(Rectangle()) }
            .buttonStyle(.plain)
    }

    static func url(_ target: String) -> URL? {
        target.lowercased().hasPrefix("http") ? URL(string: target) : FilePreviewLink.url(for: FilePathRef(path: target))
    }
}

/// A path's row opens it from the machine that has it, the one of the task that holds it first.
struct ArtifactFileOpening: ViewModifier {
    let row: ArtifactRow
    let holder: String
    func body(content: Content) -> some View {
        if row.isWeb { content } else { content.handlingFilePathLinks(source: LinkSource(unknownSource: true, taskID: row.task ?? row.by?.id ?? holder)) }
    }
}

private struct ArtifactListRow: View {
    let row: ArtifactRow
    let address: String?
    /// The server confirmed it since the list opened.
    let known: Bool
    let busy: Bool
    /// A review's page; nil opens the target itself.
    let onPage: (() -> Void)?
    let onOff: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            ArtifactOpenKey(target: row.target, instead: onPage) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: TaskTagPills.icon(row.group.rawValue)).font(.caption.weight(.bold)).foregroundStyle(Theme.secondaryOnCard).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        if typeSize.isAccessibilitySize {
                            name
                            status
                        } else {
                            HStack(alignment: .firstTextBaseline, spacing: 8) { name; status.fixedSize() }
                        }
                        if let address { Text(address).font(.footnote).foregroundStyle(Theme.secondaryOnCard) }
                        // Its line stands while the maker is not known yet: the answer moves no row.
                        Text(row.madeLine(known: known) ?? " ").font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                            .accessibilityIdentifier("artifact.by")
                    }
                }
                .multilineTextAlignment(.leading)
            }
            .accessibilityIdentifier("artifact.row")
            .contextMenu {
                Button(row.isWeb ? "Copy Link" : "Copy Path", systemImage: "doc.on.doc") { UIPasteboard.general.string = row.target }
            }
            if row.off {
                Button(action: onOff) { Image(systemName: "xmark") }
                    .buttonStyle(.walnut(.tool, size: .small))
                    .disabled(busy || !known)
                    // Its room is there before the key, so the words beside it do not wrap anew.
                    .opacity(known ? 1 : 0)
                    .accessibilityHidden(!known)
                    .accessibilityLabel("Take \(row.name) off")
                    .accessibilityIdentifier("artifact.off")
            }
        }
    }

    private var name: some View {
        (Text(row.name).foregroundStyle(.primary) + Text(row.title.map { " \($0)" } ?? "").foregroundStyle(Theme.secondaryOnCard))
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
    @ViewBuilder
    private var status: some View { if let s = row.status { ArtifactStatus(status: s) } }
}

/// How far it got, a dot and the server's words.
struct ArtifactStatus: View {
    let status: ArtifactRow.Status

    var body: some View { WalnutStatusLabel(text: status.text, color: dot, textColor: ink) }

    private var dot: Color {
        switch status.tone {
        case .waiting: Theme.reviewText
        case .blocked: Theme.dangerText
        case .running: Theme.workingText
        case .done, .closed, .unknown: Theme.secondaryOnCard
        }
    }
    /// Only what waits on someone is coloured in its words, as on the web.
    private var ink: Color? {
        switch status.tone {
        case .waiting: Theme.reviewText
        case .blocked: Theme.dangerText
        default: nil
        }
    }
}
