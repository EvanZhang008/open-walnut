import SwiftUI

/// The Tasks tab, shaped like the Chat tab: the page IS a session, and the board lives in
/// the left drawer (the top-left button, or a swipe in from the left edge).
///
/// A task maps one to one to its session, so the two are treated as one thing: a tap on
/// a task anywhere on this tab lands in its conversation, never on
/// a task page first. The task's page is one tap away from the session: its title, or
/// its ⋯ menu.
///
/// The drawer holds the WHOLE board (search, tier chips, grouping, collapse, the calendar
/// and recent entries, the one `+`) and stays alive while shut, so its scroll position
/// and search survive a round trip to a session.
struct TasksTabView: View {
    @Environment(TasksStore.self) private var tasks
    /// Another tab is in front (`MainTabView`): this tab is kept alive off screen.
    @Environment(\.composerCovered) private var tabHidden

    /// How far the drawer is out. A reference model: nothing in this body reads its
    /// fraction, so a drag re-renders the drawer shell, never the page.
    @State private var drawer = LeadingDrawerModel()
    @State private var router = TaskSessionRouter()
    /// The session the page shows; nil until something has been opened.
    @State private var current: WalnutSession?
    /// What the launch put back: an Org node's chat keeps the page over it (`ViewMemory`) at launch only.
    @State private var putBack: Restored?
    /// Pages over the session: the calendar, and a session opened from the calendar.
    @State private var path: [TasksTabRoute] = []
    /// The launch restore has run (it decides once; after that the page is the user's).
    @State private var restored = false
    @State private var draftReturnsToBoard = false
    @State private var draftReturnTask: Task<Void, Never>?
    @State private var draftTabBarHidden = false
    /// Where a moved task's new session opens: on this page, in the old one's place.
    @State private var place = SessionPlace()
    /// New task on an email (`ContentActionButtons`): its words go into the draft.
    @State private var contentLink = ContentActionLink.shared

    var body: some View {
        @Bindable var router = router
        NavigationStack(path: $path) {
            page
                .navigationDestination(for: TasksTabRoute.self) { route in
                    switch route {
                    case .calendar:
                        TasksCalendarPage { task in openFromCalendar(task) }
                            // The calendar's items have no row to spin, so the page does
                            // while a tap asks the server where its session is.
                            .overlay { TasksRouterSpinner(router: router) }
                    case .session(let session):
                        SessionConversationView(session: session)
                    }
                }
        }
        .leadingDrawer(
            drawer,
            // Not over a pushed page: that edge is the page's back swipe.
            canOpen: path.isEmpty,
            identifier: "tasks.drawer",
            keepsDrawerMounted: true
        ) {
            TasksView(
                router: router,
                onShowSession: { show($0) },
                onOpenCalendar: openCalendar
            )
        }
        // The draft lives on the tab, not in the drawer: the board's `+` and a
        // sessionless task from the calendar both open it, and its session lands on
        // the page.
        .onChange(of: router.draftSeed) { _, seed in
            // The sheet went (Cancel, a swipe, a start): a task its matches asked to open no
            // longer may switch the page or open a sheet when its lookup answers.
            guard seed != nil else { router.draftEnded(); return }
            restored = true
            router.supersede()
            draftReturnTask?.cancel()
            draftReturnsToBoard = drawer.isOpen
            draftTabBarHidden = true
            drawer.setOpen(false)
        }
        .panel(item: $router.draftSeed, onDismiss: {
            let returnsToBoard = draftReturnsToBoard
            draftReturnsToBoard = false
            draftReturnTask = Task { @MainActor in
                do { try await Task.sleep(for: .seconds(Self.afterDismissal)) }
                catch { return }
                guard router.draftSeed == nil else { return }
                // SwiftUI drops a tab bar show made in the sheet's dismissal update.
                draftTabBarHidden = false
                if returnsToBoard { drawer.setOpen(true) }
            }
        }) { seed in
            if let taskId = seed.taskId {
                // A task with no session opens its page, as a task tapped anywhere else does
                // (`TaskSessionSheet`); its New Session is on that page.
                TaskSessionSheet(target: TaskOpenTarget(id: taskId, title: seed.taskTitle))
                    .presentationDetents([.large])
            } else {
            NavigationStack {
                NewSessionChatView(
                    taskId: seed.taskId,
                    taskTitle: seed.taskTitle,
                    onSavedAsTodo: {
                        draftReturnsToBoard = true
                        router.draftSeed = nil
                    },
                    onOpenTask: { openFromDraft($0) },
                    onDropOpen: { router.draftEnded() }
                ) { session in
                    draftReturnsToBoard = false
                    show(session)
                    router.draftSeed = nil
                }
            }
            .presentationDetents([.large])
            }
        }
        // MainTabView has brought this tab forward: the email's words join whatever the draft
        // already holds (never replacing what the person typed), and the task-less draft opens.
        .onChange(of: contentLink.draft) { _, request in
            if request != nil { openContentDraft() }
        }
        .onAppear { if contentLink.draft != nil { openContentDraft() } }
        // Back (or any pop) drops a lookup the page it started on no longer wants.
        .onChange(of: path) { router.supersede() }
        .onChange(of: drawer.isOpen) { _, open in
            if open {
                draftReturnTask?.cancel()
                if router.draftSeed == nil { draftTabBarHidden = false }
            }
        }
        .onDisappear {
            draftReturnTask?.cancel()
            draftTabBarHidden = false
        }
        .tabBar(hidden: drawer.isOpen || draftTabBarHidden, on: .tasks, dragged: { drawer.progress > 0 })
        .task { await restore() }
    }

    private func openContentDraft() {
        guard let request = contentLink.consumeDraft() else { return }
        // With the draft taken nothing else says the page is spoken for: said here, not when the
        // sheet's seed changes, or the kept session could draw for a frame in between.
        restored = true
        let drafts = ComposerDrafts.shared
        let key = ContentActionLink.newSessionDraftKey
        drafts.setDraft(ContentActionLink.merged(existing: drafts.draft(key), adding: request.text), key: key)
        contentLink.requestDraftFocus()
        if router.draftSeed != BoardModel.BoardDraftSeed.unattached {
            router.draftSeed = BoardModel.BoardDraftSeed.unattached
        }
    }

    // MARK: - The page

    @ViewBuilder
    private var page: some View {
        // Before `restore` has run, the session it is about to put back is the page already.
        // One branch for both, so the page built then is the page kept.
        let back = current == nil ? openingPage : putBack
        if let session = current ?? back?.session {
            SessionConversationView(
                session: session,
                restoredOrgPage: back?.session.id == session.id ? back?.orgPage : nil)
                // A different session is a different page: no state carries across.
                .id(session.id)
                // The calendar or a session pushed over it, or another tab in
                // front, covers its composer.
                .environment(\.composerCovered, tabHidden || !path.isEmpty)
                // `show` records the opens. The page appearing is no open: the launch
                // restore and every return to this tab put it on screen, and recorded it
                // moved the restored session above what was opened after it.
                .environment(\.recordsSessionOpen, false)
                .environment(\.sessionPlace, place)
                .onAppear { place.open = { show($0) } }
                // Its Org pages are kept apart from the Chat tab's (`OrgPagePlace`).
                .environment(\.orgPagePlace, .tasks)
                // The tab bar steps aside while the drawer is out; this keeps the
                // composer where it was through the slide (`ChatView` does the same).
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    LeadingDrawerTabBarBand(model: drawer)
                }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { drawerButton }
                }
        } else if !restored, ViewMemory.readId("tasks", "session") != nil {
            // The history is not read yet: "No session open" would say the place is lost.
            Color.clear
                .navigationTitle("Tasks")
                .navigationBarTitleDisplayMode(.inline)
                .ownBar()
                .toolbar { ToolbarItem(placement: .topBarLeading) { drawerButton } }
        } else {
            TasksNoSessionPage(
                openBoard: { drawer.setOpen(true) },
                newSession: { router.draftSeed = .unattached }
            )
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { drawerButton }
            }
        }
    }

    private var drawerButton: some View {
        Button {
            drawer.setOpen(!drawer.isOpen)
        } label: {
            Image(systemName: "line.3.horizontal")
        }
        .accessibilityIdentifier("tasks.menu")
        .accessibilityLabel("Tasks")
    }

    // MARK: - Routing

    /// How far apart a change to the tab bar's visibility (the drawer opening or shutting)
    /// and a dismissal (the draft sheet, the drawer's search) are kept. Run together, the
    /// dismissal swallowed the tab bar's return; kept apart by half a second or more, the
    /// bar came back on both paths (simulator experiment, 2026-10-11).
    static let afterDismissal: TimeInterval = 0.6

    /// Put a session on the page and get everything else out of the way.
    private func show(_ session: WalnutSession) {
        draftReturnTask?.cancel()
        restored = true
        tasks.recents.recordSession(session)
        router.didShow()
        current = session
        // This tab's own place, never the shared history: a chat opened on the Chat tab is
        // in Recently opened too, and a launch put it on this tab (2026-11-09).
        ViewMemory.writeId(session.id, "tasks", "session")
        path = []
        drawer.setOpen(false)
    }

    private func openCalendar() {
        draftReturnTask?.cancel()
        restored = true
        router.supersede()
        drawer.setOpen(false)
        path = [.calendar]
    }

    /// A calendar item opens over the calendar, so Back returns to the day you were on.
    /// The session already on the page is not pushed a second time (two stores, two
    /// streams for one conversation): Back to it instead.
    private func openFromCalendar(_ task: WalnutTask) {
        router.open(task: task, tasks: tasks) { session in
            if session.id == current?.id {
                path = []
            } else {
                path.append(.session(session))
            }
        }
    }

    /// A task the new-task sheet found (`NewTaskMatchesSlot`), routed as a board tap is: its
    /// session on the page and the sheet gone, or, with no session, its page in the sheet's place.
    /// His words stay in the draft (`ComposerDrafts`) for the next New task. A lookup still out
    /// when the sheet goes or starts acts on nothing (`TaskSessionRouter.draftEnded`).
    private func openFromDraft(_ task: WalnutTask) {
        draftReturnsToBoard = false
        router.open(task: task, tasks: tasks) { session in
            show(session)
            router.draftSeed = nil
        }
    }

    // MARK: - Launch

    /// A session put back, and the Org page over it.
    struct Restored {
        let session: WalnutSession
        let orgPage: OrgNodeTab?
    }

    /// The page for the tab's first frame, once the history is in memory (it is read at launch,
    /// long before most first visits). `restore` is a task, so it runs after that frame: the
    /// first visit drew the "No session open" page, then built the session's page in its place.
    /// On the phone those visits took 327 to 382 ms from the tap to the rows, against 300
    /// (2026-12-31, build 419: 342). A draft on its way to the page is the user's: none then.
    private var openingPage: Restored? {
        guard !restored, tasks.recents.isHydrated, contentLink.draft == nil, router.draftSeed == nil else { return nil }
        return restorable
    }

    private var restorable: Restored? {
        guard let session = Self.restorableSession(
            tasks.recents.entries, liveSessions: tasks.sessions,
            kept: ViewMemory.readId("tasks", "session"), inDemo: DemoMode.isActive
        ) else { return nil }
        let page = session.taskId.flatMap { ViewMemory.readOptional("org", "page", id: OrgPagePlace.tasks.keyId($0) ?? $0, as: OrgNodeTab.self) }
        return Restored(session: session, orgPage: page)
    }

    /// Reopen what the user had open last; with nothing to reopen, the board is the
    /// first thing to see.
    private func restore() async {
        guard !restored else { return }
        // Idempotent: the store hydrates the history too; whichever runs first reads
        // the file, and the other returns at once.
        await tasks.recents.hydrate()
        guard !restored else { return }
        let found = restorable
        putBack = found
        restored = true
        if let found {
            current = found.session
        } else {
            drawer.setOpen(true)
        }
    }

    /// The session to reopen: the one this tab showed last (`kept`), as the session list
    /// carries it now when it does (fresher status and title than the history's snapshot).
    /// Never the newest history entry: the history holds every page's opens, the Chat tab's
    /// included, and each page comes back to its own, so a session opened only on another
    /// page must not appear here. Nothing kept, or a session no list knows any more: the board.
    ///
    /// None in the demo: it starts again from its sample data at every launch, so its
    /// history is the sample one (`DemoFixtures.recentOpens`), which nobody opened. A
    /// first look at the tab there is the board.
    static func restorableSession(
        _ entries: [RecentOpen], liveSessions: [WalnutSession], kept: String?, inDemo: Bool = false
    ) -> WalnutSession? {
        guard !inDemo, let kept else { return nil }
        return liveSessions.first { $0.id == kept }
            ?? entries.lazy.compactMap(\.session).first { $0.id == kept }
    }
}

extension EnvironmentValues {
    /// Does a session page record itself in Recently opened when it appears
    /// (`SessionConversationView`)? Off for the Tasks tab's root page.
    @Entry var recordsSessionOpen = true
}

/// Pages pushed over the Tasks tab's session.
enum TasksTabRoute: Hashable {
    case calendar
    case session(WalnutSession)
}

/// The calendar, as a page of its own. Full width on purpose: inside the drawer its day
/// and week pagers would fight the drawer's close swipe.
struct TasksCalendarPage: View {
    @Environment(ConnectionStore.self) private var connection
    let openTask: (WalnutTask) -> Void

    var body: some View {
        VStack(spacing: 0) {
            if !connection.online {
                ClosableNotice(key: "offline") { close in
                    OfflineBanner(text: "Offline: tasks are read-only from cache", accessibilityID: "calendar.offlineBanner",
                                  onClose: close)
                        .padding(.horizontal, 12)
                        .padding(.top, 4)
                }
            }
            CalendarTabView(onOpenTask: openTask)
        }
        .navigationTitle("Calendar")
        .navigationBarTitleDisplayMode(.inline)
        .ownBar()
    }
}

/// A spinner while the router asks the server where a tap goes. Its own view, so a
/// lookup re-renders this and not the page under it.
private struct TasksRouterSpinner: View {
    let router: TaskSessionRouter

    var body: some View {
        if router.resolvingRowId != nil {
            ProgressView()
                .controlSize(.large)
                .padding(18)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityIdentifier("tasks.router.spinner")
        }
    }
}

/// The page before anything has been opened: say where the work is.
struct TasksNoSessionPage: View {
    let openBoard: () -> Void
    let newSession: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("No session open", systemImage: "bubble.left.and.text.bubble.right")
        } description: {
            Text("Pick a task from Pins to open its session, or start a new one.")
        } actions: {
            Button("Open Pins", action: openBoard)
                .buttonStyle(.walnut(.primary))
                .tint(Theme.accent)
                .accessibilityIdentifier("tasks.empty.openBoard")
            Button(action: newSession) {
                // Drawn as the words alone (18 pt): a 44 pt touch, reaching at most 4 pt up toward
                // Open Pins above it and the rest down, where nothing is.
                Text("New Session")
                    .walnutTouchTarget(WalnutTouchRoom(top: 4))
            }
            .accessibilityIdentifier("tasks.empty.newSession")
        }
        .navigationTitle("Tasks")
        .navigationBarTitleDisplayMode(.inline)
        .ownBar()
    }
}
