import SwiftUI

/// The list someone asked for: where it lives, and what the sheet calls it.
struct ArtifactListTarget: Equatable, Identifiable {
    let place: WalnutAPI.ArtifactPlace
    /// The thread's or the task's own title.
    let title: String
    /// A task's link tags as the phone has them, for before the answer.
    var links: [LinkTagView] = []

    var id: String { "\(place)" }
}

/// Opens a card's list on the page the card is on (a sheet raised from inside a list is rebuilt when its field takes the
/// keyboard). A plain object, so handing it down draws no card again.
@MainActor
final class ArtifactOpener {
    /// The task whose page of threads this is.
    let node: String
    var open: (ArtifactListTarget) -> Void = { _ in }
    init(node: String) { self.node = node }

    /// The list of `t`, on the task that keeps it.
    func target(_ t: OrgThread) -> ArtifactListTarget {
        .init(place: .thread(node: t.owner?.taskId ?? node, id: t.id), title: t.title)
    }
}

extension EnvironmentValues {
    /// Nil where threads are not drawn as a page, and with `artifacts_shown` off: no tag, no menu row.
    @Entry var artifactOpener: ArtifactOpener? = nil
}

/// "6 artifacts", the quiet tag. At the largest text sizes its icon and the number.
struct ArtifactBadge: View {
    let count: Int
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        WalnutBadge(text: typeSize.isAccessibilitySize ? "\(count)" : ArtifactRow.words(count), systemImage: TaskTagPills.icon(ArtifactRow.Group.link.rawValue))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(ArtifactRow.words(count))
    }
}

/// A line of a card's head with the thread's tag at its end. The line keeps its height whatever the tag does, so an answer that
/// lands while the card is read moves nothing. With no artifacts there is no tag: the card's menu adds the first.
struct ArtifactBeside<Line: View>: View {
    let thread: OrgThread?
    /// The line is open over several rows: a tag that comes now would break its words anew, so it waits.
    var waits = false
    @ViewBuilder let line: Line
    @Environment(\.artifactOpener) private var opener
    @State private var late = false

    var body: some View {
        if let opener, let thread {
            let target = opener.target(thread), count = ArtifactsModel.shared.count(target.place) ?? 0
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                line.frame(maxWidth: .infinity, alignment: .leading)
                if count > 0, !late {
                    Button { opener.open(target) } label: { ArtifactBadge(count: count).walnutTouchTarget() }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens the list")
                        .accessibilityIdentifier("org.thread.artifacts")
                        .fixedSize()
                        .frame(height: 0)
                }
            }
            .onChange(of: count > 0) { _, has in late = has && waits }
            .onChange(of: waits) { _, waits in if !waits { late = false } }
        } else {
            line
        }
    }
}

/// The row of a card's three dots: it adds the first one, and opens the list where the card draws no tag.
struct ArtifactMenuRow: View {
    let thread: OrgThread
    let opener: ArtifactOpener

    var body: some View {
        let target = opener.target(thread)
        Button(Self.words(ArtifactsModel.shared.count(target.place), closed: thread.closed != nil), systemImage: "link") { opener.open(target) }
            .accessibilityIdentifier("org.thread.artifacts.open")
    }

    /// A closed thread is not in the page's read, so what it holds is not known till its list is opened.
    static func words(_ count: Int?, closed: Bool) -> String {
        guard let count, count > 0 else { return count == nil && closed ? "Artifacts" : "Add an artifact" }
        return ArtifactRow.words(count)
    }
}

/// The three dots of a card that has none of its own (the card as it was before the lighter one).
struct ArtifactCardMenu: View {
    let thread: OrgThread
    @Environment(\.artifactOpener) private var opener

    var body: some View {
        if let opener {
            Menu { ArtifactMenuRow(thread: thread, opener: opener) } label: { OrgLightDots() }
                .walnutMenuTouch()
                .accessibilityLabel("More for this thread")
                .accessibilityIdentifier("org.thread.more")
                // 4 pt right of the eye.
                .walnutTouchRoom(WalnutTouchRoom(leading: 2))
        }
    }
}

// MARK: - The page of threads

/// Hands a page of threads its opener, and asks for what they hold.
struct OrgThreadArtifacts: ViewModifier {
    let store: OrgThreadsStore
    let cover: Binding<OrgNodePageCover?>
    @State private var opener: ArtifactOpener

    init(store: OrgThreadsStore, cover: Binding<OrgNodePageCover?>) {
        self.store = store
        self.cover = cover
        _opener = State(initialValue: ArtifactOpener(node: store.taskId))
    }

    func body(content: Content) -> some View {
        let on = ArtifactsModel.shared.isOn
        content
            .environment(\.artifactOpener, on ? opener : nil)
            .background { if on { ArtifactReads(store: store) } }
            .onAppear { opener.open = { cover.wrappedValue = .artifacts($0) } }
    }
}

/// One request for each task whose threads the page shows, as it comes up (also from the background) and when the links of its
/// threads change. A view of its own, so a change it reads draws no list again.
private struct ArtifactReads: View {
    let store: OrgThreadsStore
    @Environment(TasksStore.self) private var tasks
    @Environment(\.scenePhase) private var phase
    /// What the links were at each task's last ask; empty: asked before the page had read its threads.
    @State private var asked: [String: String] = [:]
    @State private var away = false

    var body: some View {
        let links = links
        Color.clear
            .onAppear { ask(links, all: true) }
            .onChange(of: links) { _, now in ask(now, all: false) }
            .onChange(of: phase) { _, now in
                if now == .background { away = true }
                if now == .active, away { away = false; ask(links, all: true) }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private func ask(_ links: [String: String], all: Bool) {
        for node in ArtifactReadPlan.asks(links, asked: asked, page: store.taskId, all: all) { Task { await ArtifactsModel.shared.ask(node: node) } }
        for node in Set(links.keys).union([store.taskId]) { asked[node] = links[node] ?? asked[node] ?? "" }
    }

    /// The open threads of each task with the tasks on them and the links those carry.
    private var links: [String: String] {
        guard store.lastRead != nil, let threads = store.threads else { return [:] }
        return ArtifactReadPlan.links(threads, page: store.taskId) { tasks.taskRows.row($0)?.tags ?? [] }
    }
}

/// When a page of threads asks again. Pure.
enum ArtifactReadPlan {
    static func links(_ threads: [OrgThread], page: String, tags: (String) -> [String]) -> [String: String] {
        var out: [String: String] = [:]
        for t in threads where t.closed == nil {
            let held = (t.tasks ?? []).map { id in ([id] + tags(id).filter(TaskTagPills.looksLikeLink)).joined(separator: " ") }
            out[t.owner?.taskId ?? page, default: ""] += "\(t.id) \(held.joined(separator: ","))\n"
        }
        return out
    }

    /// The tasks to ask for now. What a page asked for before it knew its threads answers for them too.
    static func asks(_ links: [String: String], asked: [String: String], page: String, all: Bool) -> [String] {
        if all { return Set(links.keys).union([page]).sorted() }
        return links.keys.sorted().filter { node in
            guard let was = asked[node] else { return true }
            return !was.isEmpty && was != links[node]
        }
    }
}

// MARK: - The task page

/// The tag on the task page: a row of its list, there from the first draw, so the count that lands moves nothing. What the
/// phone has of the task's links counts till the server answered.
struct TaskArtifactsRow: View {
    let task: WalnutTask
    let links: [LinkTagView]
    let open: (ArtifactListTarget) -> Void

    var body: some View {
        let target = ArtifactListTarget(place: .task(task.id), title: task.title, links: links)
        let served = ArtifactsModel.shared.count(target.place), count = served ?? ArtifactRow.rows(of: links).count
        Button { open(target) } label: {
            HStack(spacing: 8) {
                Text("Artifacts").font(.body).foregroundStyle(.primary)
                Spacer(minLength: 12)
                if count > 0 { ArtifactBadge(count: count) } else if served != nil { Text("Add").foregroundStyle(Theme.tint) }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("task.prop.artifacts")
        // As the page comes up, and when its links change.
        .task(id: links.map(\.target)) { await ArtifactsModel.shared.ask(target.place) }
    }
}
