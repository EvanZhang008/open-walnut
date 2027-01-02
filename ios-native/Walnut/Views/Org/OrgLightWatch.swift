import SwiftUI

/// The threads he watches on the lighter Threads page (the web's bar: ThreadWatchBar.tsx, experiment threads_watch_bar): an eye beside
/// each card's title, and one eye in the page's bar, with the red dot while any of them has something new. It opens their list; a
/// row opens that thread's whole card, and its dot goes. Nothing here acknowledges anything for him.
struct OrgLightEye: View {
    let title: String
    let on: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            Image(systemName: on ? "eye.fill" : "eye").font(.callout).foregroundStyle(on ? AnyShapeStyle(Theme.tint) : AnyShapeStyle(OrgLightLook.quiet)).frame(width: 28, height: 20).walnutTouchTarget()
        }
        // Its seat is one size: larger letters drew it over the three dots beside it.
        .dynamicTypeSize(...OrgLightLook.barText)
        .buttonStyle(.plain)
        .accessibilityLabel(on ? "Stop watching \(title)" : "Watch \(title)")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("org.thread.watch")
    }
}

/// The task list's unread dot (`TaskBoardRow`), its seat kept while it is out.
private struct OrgLightNewsDot: View {
    let on: Bool
    var body: some View { Circle().fill(on ? Theme.danger : .clear).frame(width: 8, height: 8).accessibilityHidden(true) }
}

/// The bar's eye.
struct OrgLightWatchKey: View {
    let look: OrgLightPage.Look
    let watched: [OrgThread]
    let side: CGFloat

    var body: some View {
        let news = watched.contains(where: OrgThreadModel.watchNews)
        Button { look.watchOpen.toggle() } label: {
            Image(systemName: "eye.fill").font(.callout.weight(.semibold)).foregroundStyle(Theme.tint)
                .frame(width: side, height: side)
                .background(OrgLightLook.floating, in: Circle())
                .shadow(color: .black.opacity(0.06), radius: 6, y: 2)
                .overlay(alignment: .topTrailing) { OrgLightNewsDot(on: news).padding(6) }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(news ? "\(watched.count) watched, new" : "\(watched.count) watched")
        .accessibilityHint(look.watchOpen ? "Closes the list" : "Lists the threads you watch")
        .accessibilityIdentifier("org.threads.watched")
    }
}

/// What he watches, in his order.
struct OrgLightWatched: View {
    let watched: [OrgThread]
    let height: CGFloat
    let onOpen: (OrgThread) -> Void
    let onMove: (_ from: Int, _ to: Int) -> Void
    @State private var whole: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Watching").font(.subheadline.weight(.semibold)).padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 3).accessibilityAddTraits(.isHeader)
                ForEach(Array(watched.enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5).padding(.horizontal, 14) }
                    row(t).contextMenu {
                        if i > 0 { Button("Move up") { onMove(i, i - 1) } }
                        if i < watched.count - 1 { Button("Move down") { onMove(i, i + 1) } }
                    }
                }
            }
            .padding(.bottom, 6)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { whole = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, max(whole, 44)))
        .background(OrgLightLook.floating)
        .clipShape(Theme.Radius.shape(Theme.Radius.notice))
        .shadow(color: .black.opacity(0.19), radius: 17, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.threads.watched.list")
    }

    private func row(_ t: OrgThread) -> some View {
        let news = OrgThreadModel.watchNews(t)
        return Button { onOpen(t) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                OrgLightNewsDot(on: news)
                VStack(alignment: .leading, spacing: 1) {
                    Text(t.title).font(news ? .headline : .body).lineLimit(2)
                    if let line = OrgThreadEntries.latestLine(t) { Text(MarkdownParser.inline(line)).font(.footnote).foregroundStyle(OrgLightLook.quiet).lineLimit(1) }
                }
                .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .handlingFilePathLinks()
        .accessibilityValue(news ? "New" : "")
        .accessibilityIdentifier("org.threads.watched.row")
    }
}

/// Keeps the store's watched threads of tasks below up to date, while this page is up: read again after each read of its list.
struct OrgLightWatchReads: ViewModifier {
    let store: OrgThreadsStore
    func body(content: Content) -> some View {
        content.task(id: store.lastRead?.startedAt) {
            guard store.lastRead?.failed == false else { return }
            await store.loadWatchedBelow()
        }
    }
}

extension OrgThreadsView {
    /// Every thread he watches, in his order: those of this list, and those of tasks below that nothing lists here now.
    func lightWatched() -> [OrgThread] {
        let all = store.threads ?? [], here = Set(all.map(\.id))
        return OrgThreadModel.watching(all + store.watchedBelow.filter { !here.contains($0.id) }).filter(OrgThreadModel.hisWatch)
    }

    /// A row of that list, tapped: the whole card, in its place on this page (its group opens for the visit) or on its own task's.
    func openWatched(_ t: OrgThread) {
        lightPage.look.watchOpen = false
        let news = OrgThreadModel.watchNews(t)
        if store.threads?.contains(where: { $0.id == t.id }) == true {
            // A card he folded back to its row opens too.
            stay.card(t.id).opened = true
            ownFocus = OrgThreadFocus(threadId: t.id, at: Date(), fromPage: true)
            if news { Task { await store.edit(t.id, .watchSeen) } }
        } else if let owner = t.owner?.taskId {
            if news { Task { await store.editWatchedBelow(t.id, of: owner, .watchSeen) } }
            ThreadDeepLink.openThread(taskId: owner, threadId: t.id, title: t.title)
        }
    }

    /// A row moved up or down: its new place, as a time between its new neighbours.
    func moveWatched(_ list: [OrgThread], from: Int, to: Int) {
        guard let at = OrgThreadModel.watchPlace(list, from: from, to: to, now: Date()) else { return }
        let t = list[from]
        if store.threads?.contains(where: { $0.id == t.id }) == true { Task { await store.edit(t.id, .watchAt(at)) } }
        else if let owner = t.owner?.taskId { Task { await store.editWatchedBelow(t.id, of: owner, .watchAt(at)) } }
    }
}
