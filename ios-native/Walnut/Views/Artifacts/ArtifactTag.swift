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
    /// The line is open over several rows: the tag keeps the room it had as the line opened, so a new count breaks no word
    /// anew. One that had none then waits until the line is folded.
    var open = false
    @ViewBuilder let line: Line
    @Environment(\.artifactOpener) private var opener
    @State private var opened: Int?

    var body: some View {
        if let opener, let thread {
            let target = opener.target(thread), count = ArtifactsModel.shared.count(target.place) ?? 0
            let room = open ? opened ?? count : count
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                line.frame(maxWidth: .infinity, alignment: .leading)
                if room > 0 {
                    ArtifactBadge(count: room).hidden()
                        .overlay(alignment: .trailing) { if count > 0 { ArtifactKey(count: count) { opener.open(target) }.fixedSize() } }
                        .fixedSize()
                        .frame(height: 0)
                }
            }
            .onChange(of: open, initial: true) { _, open in opened = open ? count : nil }
        } else {
            line
        }
    }
}

/// The tag as a key that opens the list.
private struct ArtifactKey: View {
    let count: Int
    let open: () -> Void

    var body: some View {
        Button(action: open) { ArtifactBadge(count: count).walnutTouchTarget() }
            .buttonStyle(.plain)
            .accessibilityHint("Opens the list")
            .accessibilityIdentifier("org.thread.artifacts")
    }
}

/// The tag on an open card that draws no Description line: a line of its own, there from the first draw.
struct ArtifactOwnRow: View {
    let thread: OrgThread
    @Environment(\.artifactOpener) private var opener

    var body: some View {
        if let opener, thread.closed == nil {
            let target = opener.target(thread), count = ArtifactsModel.shared.count(target.place) ?? 0
            Group {
                if count > 0 {
                    ArtifactKey(count: count) { opener.open(target) }
                } else {
                    Button("Add an artifact") { opener.open(target) }
                        .buttonStyle(.plain)
                        .font(.footnote)
                        .foregroundStyle(Theme.secondaryOnCard)
                        .walnutTouchTarget()
                        .accessibilityIdentifier("org.thread.artifacts.add")
                }
            }
            .frame(height: height)
        }
    }
    @ScaledMetric(relativeTo: .footnote) private var height: CGFloat = 28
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

/// One request for each task whose threads the page shows: once the page has read them, as it comes back from the background,
/// when the links of its threads change, and for one that failed when the network is back. A view of its own, so a change it
/// reads draws no list again.
private struct ArtifactReads: View {
    let store: OrgThreadsStore
    @Environment(TasksStore.self) private var tasks
    @Environment(ConnectionStore.self) private var connection: ConnectionStore?
    @Environment(\.scenePhase) private var phase
    @State private var plan = ArtifactReadPlan()
    @State private var away = false

    var body: some View {
        let links = links
        Color.clear
            .onAppear { plan = .init(); ask(links) }
            .onChange(of: links) { _, now in ask(now) }
            .onChange(of: connection?.online != false) { _, online in if online { ask(links) } }
            .onChange(of: phase) { _, now in
                if now == .background { away = true }
                if now == .active, away { away = false; plan = .init(); ask(links) }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private func ask(_ links: [String: String]?) {
        for node in plan.asks(links) { Task { if await !ArtifactsModel.shared.ask(node: node) { plan.failed(node) } } }
    }

    /// Nil while the page's own list is not read: there is nothing to go by yet.
    private var links: [String: String]? {
        guard store.lastRead?.failed == false, let threads = store.threads else { return nil }
        return ArtifactReadPlan.links(threads, page: store.taskId) { tasks.taskRows.row($0)?.tags ?? [] }
    }
}

/// When a page of threads asks again. Pure.
struct ArtifactReadPlan {
    /// What the links were at each task's last read that did not fail.
    private var asked: [String: String] = [:]

    /// By task, its open threads with the links they and the tasks on them carry. A task with none open is not in it.
    static func links(_ threads: [OrgThread], page: String, tags: (String) -> [String]) -> [String: String] {
        var out: [String: String] = [:]
        // By id: threads that only change places ask for nothing.
        for t in threads.filter({ $0.closed == nil }).sorted(by: { $0.id < $1.id }) {
            let held = (t.tasks ?? []).map { id in ([id] + tags(id).filter(TaskTagPills.looksLikeLink)).joined(separator: " ") }
            out[t.owner?.taskId ?? page, default: ""] += ([t.id] + (t.artifacts ?? []).map(\.ref) + held).joined(separator: ",") + "\n"
        }
        return out
    }

    /// The tasks to ask for now, taken as asked.
    mutating func asks(_ links: [String: String]?) -> [String] {
        let due = (links ?? [:]).filter { asked[$0.key] != $0.value }
        asked.merge(due) { $1 }
        return due.keys.sorted()
    }

    /// Its read did not answer: it is due again.
    mutating func failed(_ node: String) { asked[node] = nil }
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
