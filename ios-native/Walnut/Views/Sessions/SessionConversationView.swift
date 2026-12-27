import SwiftUI

/// Full-screen conversation page for one Claude Code session — the mobile
/// mirror of the console's session view. Renders the transcript tail as chat
/// bubbles, a live streaming row while the agent works, and a composer that
/// sends text INTO the session (POST /sessions/:id/messages).
///
/// Cloned from ChatView's skeleton: bottom-anchored ScrollView + LazyVStack,
/// safeAreaInset composer. The info button opens SessionInfoSheet with the
/// session's Details / Task / About metadata.
struct SessionConversationView: View {
    /// How the page opens: with the composer, or in voice mode waiting for the
    /// answer to the words that launched the session (`VoiceAskPage`). A new
    /// session has nothing older on the page, so its first answer is read.
    enum VoiceModeOnOpen {
        case off
        /// `ackFor`: the words that launched it, when Walnut says the first sentence itself.
        /// `saidAt`: when the person stopped saying them.
        case awaitingAnswer(ackFor: String?, saidAt: Date?)
    }

    let session: WalnutSession
    private let voiceModeOnOpen: VoiceModeOnOpen
    /// Showing this page counts as opening the session (`RecentOpens`). Off where the
    /// host records the opens itself (`TasksTabView`).
    @Environment(\.recordsSessionOpen) private var recordsOpen
    @Environment(\.orgPagePlace) private var orgPagePlace
    /// The host pushed a page over this one (`composerCovered`).
    @Environment(\.composerCovered) private var coveredByHost
    @Environment(\.scenePhase) private var scenePhase

    /// Optional on purpose: WalnutTests host this page without the app
    /// environment; task affordances just hide there (fixture has no taskId).
    @Environment(TasksStore.self) private var tasksStore: TasksStore?

    @State private var store: SessionConversationStore
    @State private var pageOperations: SessionPageOperations
    /// Wave-1 lifecycle control plane (permissions / restart / terminate /
    /// rename / archive) — separate from the conversation store on purpose:
    /// zero writes into the timeline rendering path.
    @State private var lifecycle: SessionLifecycleController
    /// The messages sent to this session that have not reached its CLI (above the composer).
    @State private var queue: SessionQueueModel
    @State private var managingQueueRow: QueueRowRef?
    /// The words put aside with "Save for later", above the composer (experiment `chat_save_for_later`).
    @State private var saved: SavedMessagesModel
    @State private var showInfo = false
    @State private var showControls = false
    /// Full task detail for the linked task — every task capability in place.
    @State private var showTask = false
    /// An Org node's Threads, Tasks or Brief page, pushed over its chat.
    @State private var orgRoute: OrgNodeRoute?
    /// "Show in chat", asked on a thread's card.
    @State private var chatJump = OrgChatJump()
    /// The Chat tab's copy: it opens the node's page for a thread push (`OrgNodePageLink`), and
    /// that page takes later requests itself. Off for a chat opened anywhere else.
    private let followsOrgLinks: Bool
    /// The page he had open over this Org node's chat, put back once with a launch's restore
    /// (`ViewMemory`, `OrgNodePageHost.restore`); nil for a chat opened any other way.
    private let restoredOrgPage: OrgNodeTab?
    /// A page this chat opens with covers the chat until the page is on top: a launch put the
    /// chat on screen for about a second before its kept Threads or Brief page slid over it.
    @State private var coveredUntilPage: Bool
    @State private var fetchedTask: WalnutTask?
    /// The CEO's or a VP's memory and instructions (the row after Task Details).
    @State private var showMemory = false
    /// A leader's Threads (additive, 2026-11-18): the sheet, and a switch that did not save.
    @State private var showThreads = false
    /// The thread a link opened the sheet on, kept while it is open (`threadsOnlyActive` hands it on).
    @State private var sheetLink: OrgThreadFocus?
    @State private var threadsFailed = false
    /// Threads modes (experiment threads_modes, the `+` menu's Threads row): what the Threads only
    /// page's box sent and the page has not flown yet, its open thread, its chat shown in its
    /// place (the ⋮ menu's Show Chat), the thread a push asked for, and a mode on its way.
    @State private var onlySends: [ThreadsOnlySend] = []
    @State private var onlyChatShown = false
    @State private var onlyVisit = OrgListVisit()
    @State private var onlyFocus: OrgThreadFocus?
    @State private var modeSaving = false
    // Wave-2 extras — presented from the session menu.
    @State private var showQueue = false
    @State private var showPlan = false
    @State private var showSideQuestions = false
    @State private var showFiles = false
    /// Which page the files sheet opens on: Browse Files, or Changed (the diff review).
    /// One sheet for both: the modifier chain is at what the type checker solves.
    @State private var filesPage: SessionFilesPage = .browse
    // The composer's `+` menu: the session note and fork.
    @State private var showNote = false
    @State private var showFork = false
    @State private var showLatestUpdate = false
    @State private var showRename = false
    @State private var askStop = false
    @State private var keyboardUp = false
    @State private var renameDraft = ""
    /// Non-nil = terminate hit 409 cron_owner; confirm to force.
    @State private var forceTerminateMessage: String?
    /// Terminate asks first: it stops the process at once and sits last in the menu.
    @State private var confirmTerminate = false
    /// Non-nil pushes the forked session's conversation onto the enclosing stack.
    @State private var forkedSession: WalnutSession?
    @State private var keyboardGeometryFrozen = false
    @State private var programmaticGeometryFrozen = false
    @State private var programmaticFreezeTask: Task<Void, Never>?
    /// Extra scroll-to-bottom pulses (keyboard repins) fed into the timeline
    /// engine alongside the store's own scrollToBottomSignal.
    @State private var repinSignal = 0
    /// Voice mode, while it is on: its bar takes the composer's place.
    @State private var voiceMode: VoiceModeController?
    /// `voiceModeOnOpen` is honoured once: a page shown again keeps the mode the
    /// person left it in.
    @State private var voiceModeOnOpenDone = false
    /// The page's own height, which caps the permission cards' scroll box.
    @State private var pageHeight: CGFloat = 0

    init(session: WalnutSession, voiceModeOnOpen: VoiceModeOnOpen = .off, followsOrgLinks: Bool = false,
         restoredOrgPage: OrgNodeTab? = nil) {
        self.session = session
        self.voiceModeOnOpen = voiceModeOnOpen
        self.followsOrgLinks = followsOrgLinks
        self.restoredOrgPage = restoredOrgPage
        _coveredUntilPage = State(initialValue: restoredOrgPage != nil)
        let store = SessionConversationStore(session: session)
        SessionFirstRead.begin(session.id, api: WalnutAPI())
        _store = State(initialValue: store)
        _pageOperations = State(initialValue: SessionPageOperations(store: store))
        _lifecycle = State(initialValue: SessionLifecycleController(sessionId: session.id))
        _queue = State(initialValue: Self.makeQueue(sessionId: session.id, store: store))
        _saved = State(initialValue: SavedMessagesModel(sessionId: session.id))
    }

    /// The queue, wired to the page's store: a withdrawn or edited row changes its bubble too.
    /// Internal for WalnutTests (`QueuedBadgeGuardTests` drives the real wiring).
    static func makeQueue(sessionId: String, store: SessionConversationStore,
                          api: SessionQueueTransport = WalnutAPI()) -> SessionQueueModel {
        let queue = SessionQueueModel(sessionId: sessionId, api: api)
        queue.onWithdrawn = { [weak store] id in store?.queuedMessageWithdrawn(id) }
        queue.onEdited = { [weak store] id, text in store?.queuedMessageEdited(id, text: text) }
        queue.onRowsLeft = { [weak store] in store?.requestTranscriptRefresh() }
        store.onInterruptAccepted = { [weak queue] id in queue?.hideWhileGoingOut(id) }
        store.onAccepted = { [weak queue] id in queue?.watch(id) }
        // The transcript is the session's own word that it took a message: a Queued never
        // waits for the next read of the line once its row is there.
        store.onTranscriptShows = { [weak queue] ids in queue?.noteInTranscript(ids) }
        return queue
    }

    /// WalnutTests seam: host the REAL page around a pre-seeded store (event-
    /// storm and first-paint freeze gates drive the store directly). Product
    /// code always uses init(session:).
    init(session: WalnutSession, store: SessionConversationStore) {
        self.session = session
        self.voiceModeOnOpen = .off
        self.followsOrgLinks = false
        self.restoredOrgPage = nil
        _coveredUntilPage = State(initialValue: false)
        _store = State(initialValue: store)
        _pageOperations = State(initialValue: SessionPageOperations(store: store))
        _lifecycle = State(initialValue: SessionLifecycleController(sessionId: session.id))
        _queue = State(initialValue: Self.makeQueue(sessionId: session.id, store: store))
        _saved = State(initialValue: SavedMessagesModel(sessionId: session.id))
    }

    /// The page's banners, permission cards and timeline, top to bottom (split out of `body`: one
    /// expression this long no longer type-checks in time on newer Xcode).
    private var pageStack: some View {
        VStack(spacing: 0) {
            // An Org node's chat (the CEO, a VP): its Threads, Tasks and Brief one tap away.
            if let node = orgNode {
                OrgNodeBar(node: node, open: { openOrgPage($0) }, tabs: OrgNodeTab.shown(threads: OrgNodeTab.threadsTabShown(node)))
            }
            // Only after 10 s of continuous absence (SessionConnectionNotice):
            // a ~1.3 s bridge redial never reaches the reader.
            if store.connectionNotice == .unreachable {
                let text = "\(store.hostLabel) unreachable. Showing the last synced transcript."
                ClosableNotice(key: text) { close in
                    OfflineBanner(text: text, accessibilityID: "session.offlineBanner", onClose: close)
                }
            }
            if let error = store.errorMessage {
                ErrorBanner(text: error, accessibilityID: "session.errorBanner") { store.errorMessage = nil }
            }
            if let error = lifecycle.errorMessage {
                ErrorBanner(text: error, accessibilityID: "session.lifecycleError") { lifecycle.errorMessage = nil }
            }
            if let confirmation = lifecycle.confirmation {
                ConfirmationBanner(text: confirmation, accessibilityID: "session.lifecycleConfirmation") {
                    lifecycle.confirmation = nil
                }
            }
            PendingPermissionStack(
                requests: lifecycle.pendingPermissions,
                pageHeight: pageHeight,
                isAnswering: { lifecycle.answeringIds.contains($0.requestId) },
                onRespond: { request, reply in
                    Task {
                        await lifecycle.respondPermission(
                            request, allow: reply.allow, optionId: reply.optionId, message: reply.message
                        )
                    }
                },
                // AskUserQuestion: the ALLOW response carries the answers and
                // their pictures in one request; the server puts both in the one
                // tool result, so the model never answers before the pictures come.
                onAnswer: { request, answers, pictures in
                    Task {
                        let payloads = await SelectedImage.buildPayloads(pictures.map(\.jpegData))
                        await lifecycle.respondPermission(request, allow: true, answers: answers, images: payloads)
                    }
                },
                // Refusing the ask is a deny with the reason the model reads.
                onDismissQuestions: { request in
                    Task {
                        await lifecycle.respondPermission(
                            request, allow: false, message: "User dismissed the questions"
                        )
                    }
                }
            )
            conversationBody
                // A short absence is a passing notice at the top (`NoticeCenter`), not a
                // strip in the page: a transient state must not move the rows.
                .onChange(of: store.connectionNotice, initial: true) { _, notice in
                    SessionReconnectingNotice.show(notice == .reconnecting, sessionId: session.id)
                }
        }
        // A session's page is a chat: the chat's greys (`Theme.Chat`, the web's chat-palette.css).
        .walnutPalette(.chat)
    }

    /// An Org node's chat opens its page on top when asked (a push, a link: `OrgNodePageHost`),
    /// and reads the linked task by id when the list does not carry it.
    private func orgNodeHooks<V: View>(_ content: V) -> some View {
        content
            .modifier(OrgNodePageHost(
                route: $orgRoute, node: orgNodeIdentity, sessionId: session.id,
                follows: followsOrgLinks, link: .shared, restore: restoredOrgPage,
                uncover: { coveredUntilPage = false }, chatJump: chatJump))
            .onChange(of: chatJump.asked) { _, m in
                guard let m else { return }
                chatJump.asked = nil
                showInChat(m)
            }
            // The page over the chat is kept per node, so a relaunch or a return puts it back;
            // Back forgets it (`ViewMemory`).
            .onChange(of: orgRoute) { old, route in
                guard let nodeId = route?.nodeId ?? old?.nodeId, let key = orgPagePlace.keyId(nodeId) else { return }
                ViewMemory.write(route?.tab, "org", "page", id: key)
            }
            .task(id: session.taskId) { await fetchLinkedTaskIfMissing() }
            // A chat that turns out not to be an Org node's (or whose task never loads) is shown.
            .task {
                guard coveredUntilPage else { return }
                try? await Task.sleep(for: .seconds(Self.coverLimitSeconds))
                coveredUntilPage = false
            }
    }

    /// A leader's Threads over its chat (additive, 2026-11-18): the sheet, the switch's failure, and a
    /// thread push for it. Its own helper, as `orgNodeHooks`: in `body`'s chain the compiler could
    /// not type-check it in time.
    private func threadsHooks<V: View>(_ content: V) -> some View {
        content
            // A task with Threads on reads them as its chat opens, so the sheet opens on them.
            .task(id: threadsKept ? session.taskId : nil) {
                guard threadsKept, let taskId = session.taskId else { return }
                OrgThreadsPerf.step("warm")
                await OrgThreadsStore.forNode(taskId).warm()
            }
            // A sheet he closed hands no thread on to a later Threads only page.
            .panel(isPresented: $showThreads, onDismiss: { sheetLink = nil }) {
                if let taskId = session.taskId {
                    TaskThreadsSheet(taskId: taskId, name: (linkedTask ?? fetchedTask)?.title ?? session.taskTitle ?? "Task",
                                     sessionId: session.id, turnOff: { await turnThreads(on: false, alertOnFailure: false) })
                        .presentationDetents([.large])
                        .presentationDragIndicator(.visible)
                        .modifier(OrgCardStreamHost(live: store.cardStream, threads: OrgThreadsStore.forNode(taskId)))
                        .environment(\.orgChatJump, chatJump)
                }
            }
            .alert("Threads did not save", isPresented: $threadsFailed) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Try again in a moment.")
            }
            // A thread push for this leader (ChatView opened its chat and posted the request): its
            // Threads come up over the chat, as a VP's page does over a VP's.
            .onChange(of: OrgNodePageLink.shared.pending, initial: true) { _, _ in takeThreadsLink() }
            // A cold launch: the push came before the task's row, or the phone's copy of it is older
            // than his turning Threads on elsewhere; it is taken once the row says they are on.
            .onChange(of: threadsKept) { _, _ in takeThreadsLink() }
            // Threads only that comes in after a link opened the sheet (the server's flags or the
            // task's mode read after the push was taken, on a cold launch): the page is the threads
            // now, so the sheet over it would draw every card twice (CI run 49105992644,
            // ThreadCardStreamUITests). It closes, and the thread it opened on is the page's focus.
            .onChange(of: threadsOnlyActive) { _, only in
                guard only, showThreads else { return }
                showThreads = false
                onlyChatShown = false
                if let link = sheetLink { onlyFocus = link }
                sheetLink = nil
            }
    }

    var body: some View {
        threadsHooks(orgNodeHooks(pageStack))
        #if DEBUG
        // The frame probe on the chat too (a UI test of typing and scrolling here reads it).
        .background(alignment: .topLeading) { if OrgThreadsPerf.on { OrgThreadsPerf.Probe().frame(width: 1, height: 1) } }
        #endif
        // Same keyboard-safety rule as ChatView: any sibling that overflows the
        // keyboard-shrunk proposal pushes the inset composer down by half that
        // overflow, straight under the predictive bar. See
        // `KeyboardSafeComposerContent`. The pin is also why the permission cards
        // need their own capped scroll box (`PendingPermissionStack`).
        .keyboardSafeComposerContent()
        // Measured after the pin: the height the page offers, not the stack's own.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pageHeight = $0 }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let voiceMode {
                // The queue stays in view while the voice bar holds the composer's seat.
                VStack(spacing: 0) {
                    queueStrip
                    VoiceModeBar(
                        voice: voiceMode, activity: store.activity, working: store.streaming,
                        needsAnswer: !lifecycle.pendingPermissions.isEmpty,
                        onExit: { stopVoiceMode() }
                    )
                }
                .walnutPalette(.chat)
                // The voice bar holds the composer's seat: the preview seat clears it
                // by its own height, not by the height of the composer it replaced.
                .previewDockFloor(key: "voice:\(session.id)", surface: .session(session.id))
            } else {
                composer
                    // Covered by the host's page, or by this page's own fork.
                    .environment(\.composerCovered, coveredByHost || forkedSession != nil)
            }
        }
        // Voice mode hears each turn end and each new row. A cheap key, not the
        // rows: comparing a whole transcript on every body pass would cost the
        // page's busiest moments, and nothing here is needed while it is off.
        .onChange(of: voiceTurnKey) { _, key in
            guard key != nil else { return }
            voiceMode?.observe(rows: store.messages, streaming: store.streaming,
                               turnRowsPending: store.turnRowsPending,
                               liveText: store.liveText, liveTextTruncated: store.liveTextTruncated,
                               turnEnds: store.turnEnds)
        }
        .onChange(of: lifecycle.pendingPermissions.map(\.requestId)) { _, ids in
            guard let voiceMode, !ids.isEmpty else { return }
            Task { await voiceMode.announceWaitingOnYou(requestIDs: ids) }
        }
        // Over the chat and its composer, until the page it opens with is on top.
        .overlay {
            if coveredUntilPage {
                Color(.systemBackground)
                    .ignoresSafeArea()
                    .accessibilityElement()
                    .accessibilityLabel("Opening")
                    .accessibilityIdentifier("session.coveredUntilPage")
            }
        }
        // A page pushed over this chat (an Org page, a fork) owns the left edge: its Back.
        .preference(key: SessionPageOverKey.self, value: orgRoute != nil || forkedSession != nil)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            // The title opens the TASK's page: a task tap lands here, in its session, so
            // the task's details are one tap away from the session rather than a page
            // in front of it (the user: the details are there for a second tap). The ⋯ menu's
            // Task Details is the same sheet.
            ToolbarItem(placement: .principal) {
                if session.taskId != nil, tasksStore != nil {
                    // An Org node's title opens its page (Threads first); its task details stay in ⋯.
                    Button { if orgNode != nil { openOrgPage(OrgNodeTab.threadsTabShown(orgNode) ? .threads : .tasks) } else { showTask = true } } label: {
                        navTitle(opensTask: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("session.title")
                    .accessibilityHint(orgNode != nil ? "Shows its threads, tasks and brief" : "Shows the task's details")
                } else {
                    navTitle(opensTask: false)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                sessionMenu
            }
        }
        .panel(isPresented: $showInfo) {
            SessionInfoSheet(session: session, processStatus: store.processStatus)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showControls) {
            SessionControlsSheet(session: session)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showNote) {
            SessionNoteSheet(sessionId: session.id)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showLatestUpdate) {
            let update = lifecycle.detail?.session.latestUpdate
            SessionLatestUpdateSheet(overall: update?.overall, latest: update?.latest, updatedAt: lifecycle.detail?.session.latestUpdateAt)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showFork) {
            SessionForkSheet(session: session) { forked in
                forkedSession = forked
            }
            .presentationDetents([.medium])
            .presentationDragIndicator(.visible)
        }
        // Every task capability in place — a session IS a task. The sheet's
        // own controller fetches the full record, so a placeholder row (task
        // filtered out of the list projection) still opens fully functional.
        .panel(isPresented: $showTask) {
            if let taskId = session.taskId, tasksStore != nil {
                TaskDetailSheet(task: linkedTask ?? SessionTaskRow.placeholder(id: taskId, title: session.taskTitle))
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
                    // Opaque: at the medium detent the glass let the tab bar and the stop button show through.
                    .presentationBackground(Color(uiColor: .systemGroupedBackground))
            }
        }
        .panel(isPresented: $showMemory) {
            if let taskId = session.taskId {
                AgentMemorySheet(taskId: taskId, isMain: linkedTask?.orgRole == "main")
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        // The tray grows back only once the keyboard is gone: the timeline holds its bottom through the
        // keyboard's own move and re-pins when the inset changes after it.
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in keyboardUp = false }
        .alert("Stop the agent?", isPresented: $askStop) {
            Button("Keep going", role: .cancel) {}
            Button("Stop", role: .destructive) { Task { await store.stopTurn() } }
        } message: {
            Text(SessionQueueModel.stopQuestion(waiting: waitingToGoIn, othersWaiting: queue.othersWaiting))
        }
        // The composer's keyboard would cover a half-height sheet: whichever opens, it goes first.
        .onChange(of: anySheetShown) { _, shown in
            if shown { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
        // Wave-2 extras: queue / plan / side questions / files.
        .panel(isPresented: $showQueue) {
            SessionQueueSheet(queue: queue, turnRunning: store.streaming,
                              onUndo: { gone in Task { await undoWithdraw(gone) } })
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(item: $managingQueueRow) { ref in
            SessionQueuedMessageSheet(queue: queue, rowID: ref.id, turnRunning: store.streaming)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showPlan) {
            SessionPlanSheet(sessionId: session.id)
        }
        .panel(isPresented: $showSideQuestions) {
            SideQuestionsSheet(sessionId: session.id)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .panel(isPresented: $showFiles) {
            switch filesPage {
            case .browse:
                SessionFilesSheet(session: session)
            case .changes:
                SessionChangesSheet(session: session, sender: ReviewSender(
                    send: { text in await store.sendKeepingCopy(text) },
                    state: { id in store.heldSendState(id) }))
            }
        }
        // A successful fork pushes the new session's conversation on top of
        // this one (the enclosing stack already knows WalnutSession pages).
        .navigationDestination(item: $forkedSession) { forked in
            SessionConversationView(session: forked)
        }
        // Rename, Terminate's confirmation and the cron_owner force ladder, in their own
        // modifier: one more modifier on this chain is past what the type checker solves.
        .modifier(SessionLifecycleDialogs(
            lifecycle: lifecycle, showRename: $showRename, renameDraft: $renameDraft,
            confirmTerminate: $confirmTerminate, forceTerminateMessage: $forceTerminateMessage
        ))
        // Freeze reports name THIS session (8-char prefix of the uuid) so a
        // field freeze can be tied back to a specific giant transcript.
        .freezeScreen("session:\(session.id.prefix(8))")
        // Time tracking: attention spent here is `session` time on THIS session's
        // task. `session.id` is the CLAUDE session id (the projection fills it
        // from claudeSessionId), which is what the server resolves; `taskId`
        // rides along when known so the lookup can be skipped entirely.
        .attentionContext(.session(id: session.id, taskId: session.taskId))
        // This page owns the COMPOSER SURFACE while it is on top of its tab, so the
        // file-preview seat clears THIS composer and not the retained Chat tab's one
        // behind it. Same claim-stack shape as `.attentionContext` above, and for the
        // same reason: a tab's own composer cannot tell "my tab is in front" from "my
        // view is mounted", so visibility is published rather than inferred. See
        // `ComposerSurfaceID`.
        .composerSurface(.session(session.id))
        // The Tasks drawer's "Recently opened". Here rather than at each push site, so
        // every route that opens a conversation is remembered. `onAppear`, not the
        // `.task` below: a task re-arms whenever its subtree is re-evaluated, and each
        // arm would be another write.
        .onAppear {
            // An open starts on a page whose store has not opened: one coming back from a page
            // above it is not opening. Not "has no rows": a held copy is on screen from the first
            // frame (`SessionPageCopy.held`).
            if !store.openBegan { SessionOpenClock.shared.pageAppeared(session.id) }
            pageOperations.setActive(scenePhase != .background)
            pageOperations.appear()
            if recordsOpen { tasksStore?.recents.recordSession(session) }
        }
        .onChange(of: scenePhase) { _, phase in
            // Like WalnutApp, transient system interruptions never suspend work.
            pageOperations.setActive(phase != .background)
            // Back in front: where each message stands is read at once, never left as it was
            // when the app went away (a bubble kept "Queued" after the session took it).
            if phase == .active { Task { await queue.refresh() } }
        }
        .task {
            guard !Task.isCancelled else { return }
            // Route image fetches (/api/v1/media) to this session's exec host.
            MediaContext.currentSessionID = session.id
            // Opening the conversation reads the task (the board's unread dot clears),
            // whichever surface pushed this page.
            if let taskId = session.taskId { tasksStore?.markRead(taskId: taskId) }
            // The detail poll carries the record's status: the header's word when the
            // stream gives none (a companion stream attaches without one).
            lifecycle.statusSink = store
            lifecycle.start()
            queue.start { [store] in store.streaming }
            if case .awaitingAnswer(let ackFor, let saidAt) = voiceModeOnOpen, !voiceModeOnOpenDone {
                voiceModeOnOpenDone = true
                startVoiceMode(awaitingAnswer: true, ackFor: ackFor, saidAt: saidAt)
            }
            await pageOperations.refresh()
        }
        .onDisappear {
            SessionOpenClock.shared.pageLeft(session.id)
            pageOperations.disappear()
            SessionReconnectingNotice.show(false, sessionId: session.id)
            // And leaving it does too: output that landed while the page was on screen
            // was seen, so it must not greet the user as unread on the board.
            if let taskId = session.taskId { tasksStore?.markRead(taskId: taskId) }
            if MediaContext.currentSessionID == session.id { MediaContext.currentSessionID = nil }
            // Clear the flag too: cancelling the reset task alone would leave
            // a retained (nav-stacked) view permanently geometry-frozen.
            programmaticFreezeTask?.cancel()
            programmaticGeometryFrozen = false
            lifecycle.stop()
            queue.stop()
            stopVoiceMode()
        }
        // The queue is read again at the moments it changes: a turn starts or ends (the
        // queue drains at its end), and the server accepts a message (it may be waiting).
        .onChange(of: store.streaming) { _, _ in Task { await queue.refresh() } }
        .onChange(of: store.acceptedSends) { _, _ in Task { await queue.refresh() } }
    }

    /// Take a withdrawn message back. One that was waiting goes in line again and the ones that stood
    /// behind it follow it, so the order is what it was. One a Stop had set aside returns to the
    /// message box: nothing had asked for it to go.
    private func undoWithdraw(_ gone: WithdrawnQueuedMessage) async {
        let plan = gone.restorePlan(rows: queue.rows)
        if let words = plan.draftText {
            let key = "session:\(session.id)"
            let now = ComposerDrafts.shared.draft(key)
            ComposerDrafts.shared.setDraft(now.isEmpty ? words : now + "\n" + words, key: key)
        }
        queue.beginRestore(gone: gone)
        for step in plan.steps {
            if let id = step.pullRowID {
                guard let current = queue.rows.first(where: { $0.id == id }) else { continue }
                guard await queue.pullForRequeue(current) else { continue }
            }
            if !(await store.sendFromComposer(step.text)) { break }
        }
        await queue.endRestore(plan: plan)
    }

    /// Messages waiting in line that a Stop would set aside, other tasks' included.
    private var waitingToGoIn: Int { queue.waitingToGoIn }

    /// Stop is one tap, unless messages are waiting: those would be set aside, so it asks.
    private func requestStop() async {
        if waitingToGoIn > 0 { askStop = true } else { await store.stopTurn() }
    }

    private var anySheetShown: Bool {
        showInfo || showControls || showTask || showMemory || showThreads || showQueue || managingQueueRow != nil
            || showPlan || showSideQuestions || showFiles || showNote || showFork || showLatestUpdate || showRename
    }

    private var queueStrip: some View {
        SessionQueueStrip(
            queue: queue, turnRunning: store.streaming,
            onOpen: { managingQueueRow = $0 }, onShowAll: { showQueue = true },
            onUndo: { gone in Task { await undoWithdraw(gone) } },
            keyboardUp: keyboardUp
        )
    }

    /// What sits above the composer: the queued messages, then the saved ones nearest the box.
    private var accessoryStack: some View {
        VStack(spacing: 0) {
            queueStrip
            SavedMessagesStrip(
                model: saved, sendWords: { text, claim in await store.sendSaved(text, claim: claim) },
                keyboardUp: keyboardUp
            )
        }
        .savedMessagesLifecycle(saved)
    }

    /// The composer's "Save for later" capsule: only while the experiment is on.
    private var saveForLaterAction: ((String) async -> Bool)? {
        guard SavedMessagesFlag.isOn else { return nil }
        let model = saved
        return { text in await model.save(text) }
    }

    private var composer: some View {
        ComposerBar(
            // Threads only: the box files each message under its subject.
            placeholder: threadsOnlyActive && !onlyChatShown ? "Filed by subject" : "Message this session",
            // A turn runs: the primary button is Stop while the field is empty and Send once
            // there are words (a send mid-turn joins the turn or waits behind it, and shows in
            // the queue above); "Interrupt & send" stops the turn first.
            busy: store.streaming,
            onStop: { await requestStop() },
            stopping: store.stopRequestedAt != nil,
            onInterruptSend: { text, images, files in
                let sent = threadsOnlyActive && !onlyChatShown && files.isEmpty ? noteOnlySend(text) : nil
                let ok = await store.sendFromComposer(text, images: images, files: files, interrupt: true)
                if !ok, let sent { onlySends.removeAll { $0.id == sent } }
                return ok
            },
            topAccessory: AnyView(accessoryStack),
            onSaveForLater: saveForLaterAction,
            disabled: !store.canSend,
            disabledNotice: store.composerNotice,
            busyAcceptsSend: true,
            draftKey: "session:\(session.id)",
            // The SCREEN this composer is on, for the file-preview dock's
            // clearance. Paired with the `.composerSurface(...)` claim below: the
            // claim says "this page is on top of its tab", this says "the composer
            // registered here is mine". The dock crosses the two so a composer on a
            // retained tab behind this page cannot move the seat (2026-08-30 P1).
            surface: .session(session.id),
            voiceModeAction: { startVoiceMode(awaitingAnswer: false) },
            // The model pill switches THIS session's model/effort live.
            modelSource: .session(id: session.id),
            fallbackModel: session.model,
            plusActions: plusActions,
            modelRevalidateToken: store.streamConnects,
            // A live session's exec host is a fact, not a choice (the CLI is
            // already running there), so it shows as provenance in the `+`.
            // Picking a host happens at CREATION (NewSessionChatView).
            hostProvenance: .session(hostAlias: session.host, cwd: session.cwd),
            // Videos and files ride this session's uploads (SessionFileUploader).
            onSendFiles: { text, images, files in await store.sendFromComposer(text, images: images, files: files) },
            // `@` names a task or a session; `/` lists the commands of this session's folder.
            suggestScope: .init(selfTaskId: session.taskId, commands: true, commandsCwd: session.cwd, commandsHost: session.host),
            onSend: { text, images in
                if threadsOnlyActive && !onlyChatShown { return await sendFromOnly(text, images: images) }
                return await store.sendFromComposer(text, images: images)
            }
        )
    }

    // MARK: - Threads modes (experiment threads_modes)

    /// The task this page's Threads mode is read from: the live row, else the one read by id.
    private var modeTask: WalnutTask? { linkedTask ?? fetchedTask }

    /// The `+` menu has the Threads row: under the experiment, for any task but a router.
    private var threadsChoiceOffered: Bool {
        session.taskId != nil && tasksStore != nil
            && ServerClientSettings.shared.isOn(ThreadsMode.experimentID) && ThreadsMode.offered(modeTask)
    }

    private var threadsMode: ThreadsMode {
        let settings = ServerClientSettings.shared
        return ThreadsMode.of(modeTask, everyTask: settings.isOn(ThreadsMode.everyTaskID), modes: settings.isOn(ThreadsMode.experimentID),
                              on: settings.threadsOn)
    }

    /// The page is the task's threads (`ThreadsOnlyView`).
    private var threadsOnlyActive: Bool { threadsChoiceOffered && threadsMode == .only }

    /// The transcript, or under Threads only the task's threads (its chat one ⋮ tap away).
    @ViewBuilder
    private var conversationBody: some View {
        if threadsOnlyActive, let taskId = session.taskId {
            if onlyChatShown {
                VStack(spacing: 0) {
                    HStack {
                        Button { onlyChatShown = false } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "chevron.left").font(.body.weight(.semibold))
                                Text("Threads")
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Theme.Chat.accent)
                        .accessibilityIdentifier("threadsOnly.chatBack")
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    messageList
                }
            } else {
                ThreadsOnlyView(
                    store: OrgThreadsStore.forNode(taskId), name: modeTask?.title ?? session.taskTitle ?? "Task",
                    sessionId: session.id, sends: $onlySends, visit: onlyVisit, focus: onlyFocus,
                    // Taken once: a page rebuilt (Show Chat and back, a mode switch) does not replay it.
                    onFocusTaken: { onlyFocus = nil })
                .modifier(OrgCardStreamHost(live: store.cardStream, threads: OrgThreadsStore.forNode(taskId)))
                .environment(\.orgChatJump, chatJump)
            }
        } else {
            messageList
        }
    }

    /// "Show in chat" on a thread's reply: the chat comes up, whatever of its Threads lies over it, and goes to his message.
    private func showInChat(_ m: OrgThreadMessage) {
        showThreads = false
        orgRoute = nil
        if threadsOnlyActive { onlyChatShown = true }
        Task {
            if await !store.showInChat(m) { store.errorMessage = "That message is not in this chat." }
        }
    }

    /// The `+` menu's Threads row: Off, On or Threads only, the one picked named on the row.
    private var threadsModeAction: ComposerPlusAction {
        let mode = threadsMode
        return ComposerPlusAction(
            id: "session.threadsMode", title: "Threads", systemImage: "bubble.left.and.text.bubble.right",
            choice: .init(
                value: mode.valueLabel,
                options: ThreadsMode.allCases.map { .init(id: $0.rawValue, title: $0.title, hint: $0.hint, picked: $0 == mode) },
                pick: { id in
                    guard let picked = ThreadsMode(rawValue: id) else { return }
                    Task { await pickThreadsMode(picked) }
                }))
    }

    /// Save a Threads mode. On opens an ordinary task's Threads (a leader's are on its Org page).
    private func pickThreadsMode(_ mode: ThreadsMode) async {
        guard let taskId = session.taskId, !modeSaving else { return }
        modeSaving = true
        defer { modeSaving = false }
        do {
            let updated = try await WalnutAPI().setTaskThreadsMode(id: taskId, mode: mode)
            tasksStore?.adoptRow(updated)
            if fetchedTask?.id == taskId { fetchedTask = updated }
            onlyChatShown = false
            onlySends = []
            AppLog.info("threads", "threads mode set", ["taskId": taskId, "mode": mode.rawValue])
            if mode == .on, orgNode == nil { showThreads = true }
        } catch {
            AppLog.info("threads", "threads mode did not save", ["taskId": taskId, "mode": mode.rawValue])
            threadsFailed = true
        }
    }

    /// A message from the Threads only page's box: it goes to the session, which files it by
    /// subject, and its bubble flies to where it went. It never answers a card, even a short "ok"
    /// while one waits on him (2026-11-20, the user; the web's 3299813f8a): a card is answered only
    /// by its own box and option buttons.
    private func sendFromOnly(_ text: String, images: [SelectedImage]) async -> Bool {
        let sent = noteOnlySend(text)
        let ok = await store.sendFromComposer(text, images: images)
        if !ok, let sent { onlySends.removeAll { $0.id == sent } }
        return ok
    }

    /// The bubble of a message the box sends under Threads only.
    @discardableResult
    private func noteOnlySend(_ text: String) -> UUID? {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, session.taskId != nil else { return nil }
        let had = Set((OrgThreadsStore.forNode(session.taskId ?? "").threads ?? []).map(\.id))
        let send = ThreadsOnlySend(text: words, at: Date(), known: had)
        onlySends.append(send)
        return send.id
    }

    private struct VoiceTurnKey: Equatable {
        let rows: Int
        let lastID: String?
        let lastLength: Int
        let streaming: Bool
        /// The turn-end read landing is a turn end too: a turn with nothing to read
        /// may change no row, and voice mode still has to hear it.
        let turnRowsPending: Bool
        /// The answer being written grows: voice mode reads each finished sentence.
        /// Its length in bytes, which a native string knows without counting.
        let liveBytes: Int
        /// Turn ends counted: a turn's end, told from the page pausing.
        let turnEnds: Int
    }

    private var voiceTurnKey: VoiceTurnKey? {
        guard voiceMode != nil else { return nil }
        let last = store.historyMessages.last
        return VoiceTurnKey(
            rows: store.historyMessages.count, lastID: last?.id,
            lastLength: last?.text.utf8.count ?? 0, streaming: store.streaming,
            turnRowsPending: store.turnRowsPending, liveBytes: store.liveText.utf8.count,
            turnEnds: store.turnEnds
        )
    }

    /// Voice mode on: what is on the page now is never read, only what comes next.
    private func startVoiceMode(awaitingAnswer: Bool, ackFor: String? = nil, saidAt: Date? = nil) {
        let voice = VoiceModeController.sessionPage(store, sessionID: session.id, awaitingAnswer: awaitingAnswer, ackForLaunch: ackFor, saidAt: saidAt)
        voice.closesInto = "session:\(session.id)"
        voiceMode = voice
        // Hands-free listens at once (or once the answer on its way was read).
        voice.begin()
        AppLog.info("voice-mode", "voice mode on", ["sessionId": session.id, "handsFree": voice.handsFree ? "true" : "false"])
    }

    private func stopVoiceMode() {
        guard let voiceMode else { return }
        voiceMode.shutDown()
        self.voiceMode = nil
        AppLog.info("voice-mode", "voice mode off", ["sessionId": session.id])
    }

    /// The composer's `+` rows for this session, in the web's order: the latest
    /// update (only while the session has a recap), the side thread, the note,
    /// then fork. They used to hide in the session menu and the Controls sheet
    /// (user, 2026-10-04: "in the plus, keep it simple").
    private var plusActions: [ComposerPlusAction] {
        let latest: [ComposerPlusAction] = !lifecycle.hasLatestUpdate ? [] : [
            ComposerPlusAction(
                id: "session.latestUpdate", title: "Latest update", systemImage: "text.alignleft"
            ) { showLatestUpdate = true },
        ]
        return latest + [
            ComposerPlusAction(
                id: "session.sideQuestions", title: "Side question", systemImage: "questionmark.bubble"
            ) { showSideQuestions = true },
            ComposerPlusAction(
                id: "session.note", title: "Note", systemImage: "note.text"
            ) { showNote = true },
            ComposerPlusAction(
                id: "session.forkMenu", title: "Fork", systemImage: "arrow.triangle.branch"
            ) { showFork = true },
        ] + (threadsChoiceOffered ? [threadsModeAction] : [])
    }

    /// THE toolbar entry: one ellipsis menu, grouped like the web session menu
    /// (2026-10-27, the user's pick, "group by object"). First level: the linked
    /// task, the controls, the queue, the plan and the files; then two groups that
    /// open as submenus, "Session" (Restart, Retry, Rename, Archive) and "Copy &
    /// Open" (the facts and what copies the session elsewhere); Terminate last.
    /// The web menu's Debug group has no phone item. Side questions, the note and
    /// fork are in the composer's `+`. Retry only shows for error/stopped sessions
    /// (the server 400s otherwise).
    /// The folder the copy rows use: the page's session's, else the record's (an ask
    /// opened from Chat or voice arrives without one; a list row may carry "").
    private var copyCwd: String? {
        let own = session.cwd?.trimmingCharacters(in: .whitespaces) ?? ""
        return own.isEmpty ? lifecycle.recordCwd : own
    }

    private var sessionMenu: some View {
        Menu {
            if session.taskId != nil {
                Button {
                    showTask = true
                } label: {
                    Label("Task Details", systemImage: "checklist")
                }
                .accessibilityIdentifier("session.taskDetails")
                if let role = linkedTask?.orgRole, role == "main" || role == "lead" {
                    Button {
                        showMemory = true
                    } label: {
                        // One line at the default text size: the longer name wrapped and pushed Terminate off the menu.
                        Label("Core Instructions", systemImage: "brain")
                    }
                    .accessibilityIdentifier("session.memoryInstructions")
                }
                if threadsOnlyActive {
                    // Threads only: the chat is the session's raw record, shown in the threads' place.
                    Button {
                        onlyChatShown.toggle()
                    } label: {
                        Label(onlyChatShown ? "Show Threads" : "Show Chat",
                              systemImage: onlyChatShown ? "bubble.left.and.text.bubble.right" : "text.bubble")
                    }
                    .accessibilityIdentifier("session.onlyChat")
                    Button {
                        Task { await pickThreadsMode(.off) }
                    } label: {
                        Label("Turn Off Threads", systemImage: "bubble.left.and.bubble.right")
                    }
                    .accessibilityIdentifier("session.threadsOff")
                } else if threadsTask != nil {
                    Button {
                        if threadsKept { showThreads = true } else { Task { await turnThreads(on: true) } }
                    } label: {
                        Label(threadsKept ? "Threads" : "Turn On Threads", systemImage: "bubble.left.and.text.bubble.right")
                    }
                    .accessibilityIdentifier("session.threads")
                    if threadsKept {
                        Button {
                            Task { await turnThreads(on: false) }
                        } label: {
                            Label("Turn Off Threads", systemImage: "bubble.left.and.bubble.right")
                        }
                        .accessibilityIdentifier("session.threadsOff")
                    }
                }
            }
            Button {
                showControls = true
            } label: {
                Label("Session Controls", systemImage: "slider.horizontal.3")
            }
            .accessibilityIdentifier("session.controls")
            Divider()
            // Wave-2 extras: read/withdraw the send queue, view the plan, browse
            // the working directory.
            Button {
                showQueue = true
            } label: {
                Label("Queued Messages", systemImage: "tray.full")
            }
            .accessibilityIdentifier("session.queue")
            Button {
                showPlan = true
            } label: {
                Label("View Plan", systemImage: "list.bullet.clipboard")
            }
            .accessibilityIdentifier("session.plan")
            Button {
                filesPage = .changes
                showFiles = true
            } label: {
                Label("Changed Files", systemImage: "plus.forwardslash.minus")
            }
            .accessibilityIdentifier("session.changes")
            Button {
                filesPage = .browse
                showFiles = true
            } label: {
                Label("Browse Files", systemImage: "folder")
            }
            .accessibilityIdentifier("session.files")
            Divider()
            Menu {
                Button {
                    pageOperations.start { await lifecycle.restart() }
                } label: {
                    Label("Restart", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("session.restart")
                if SessionStatus(store.processStatus) == .error || SessionStatus(store.processStatus) == .stopped {
                    Button {
                        pageOperations.start { await lifecycle.retry() }
                    } label: {
                        Label("Retry", systemImage: "arrow.uturn.forward")
                    }
                    .accessibilityIdentifier("session.retry")
                }
                Button {
                    if renameDraft.isEmpty { renameDraft = session.title ?? session.rowTitle }
                    showRename = true
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
                .accessibilityIdentifier("session.rename")
                Button {
                    Task { await lifecycle.setArchived(true) }
                } label: {
                    Label("Archive", systemImage: "archivebox")
                }
                .accessibilityIdentifier("session.archive")
            } label: {
                Label("Session", systemImage: "rectangle.stack")
            }
            .accessibilityIdentifier("session.lifecycleMenu")
            Menu {
                Button {
                    showInfo = true
                } label: {
                    Label("Session Info", systemImage: "info.circle")
                }
                .accessibilityIdentifier("session.info")
                ForEach(SessionCopyItem.items(sessionId: session.id, cwd: copyCwd)) { item in
                    Button {
                        UIPasteboard.general.string = item.value
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    } label: {
                        Label(item.title, systemImage: item.systemImage)
                    }
                    .accessibilityIdentifier(item.id)
                }
            } label: {
                Label("Copy & Open", systemImage: "doc.on.doc")
            }
            .accessibilityIdentifier("session.copyOpenMenu")
            Divider()
            Button(role: .destructive) {
                confirmTerminate = true
            } label: {
                Label("Terminate", systemImage: "stop.circle")
            }
            .accessibilityIdentifier("session.terminate")
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .disabled(lifecycle.acting)
        .accessibilityIdentifier("session.menu")
    }

    /// The linked task's LIVE row from the store (events feed keeps it fresh);
    /// nil when the session has no task, the store is absent (tests), or the
    /// row fell out of the list projection (TaskDetailSheet still opens off a
    /// placeholder — its controller fetches the full record by id).
    private var linkedTask: WalnutTask? {
        guard let taskId = session.taskId else { return nil }
        return tasksStore?.taskRows.row(taskId)
    }

    /// The linked task when its menu offers Threads (additive, 2026-11-18; server
    /// `src/core/org/keeps-threads.ts`): a leader (a task with an open subtask) or one that keeps them.
    /// Never the CEO or a VP: their Threads are on their Org page. None while Threads are off as a
    /// whole (the server refuses every Threads write then, `threads_off`).
    private var threadsTask: WalnutTask? {
        guard ServerClientSettings.shared.threadsOn, let task = linkedTask ?? fetchedTask, task.orgRole == nil else { return nil }
        if ThreadsMode.keeps(task, everyTask: settingsOn(ThreadsMode.everyTaskID), modes: settingsOn(ThreadsMode.experimentID), on: true) { return task }
        let leads = tasksStore?.tasks.contains { $0.parentTaskId == task.id && $0.status != "done" && $0.phase != "COMPLETE" } ?? false
        return leads ? task : nil
    }

    /// The linked task keeps Threads (server keepsThreads): turned on, or every task's under the
    /// experiment task_threads unless turned off.
    private var threadsKept: Bool {
        guard let task = threadsTask else { return false }
        return ThreadsMode.keeps(task, everyTask: settingsOn(ThreadsMode.everyTaskID), modes: settingsOn(ThreadsMode.experimentID),
                                 on: ServerClientSettings.shared.threadsOn)
    }

    private func settingsOn(_ id: String) -> Bool { ServerClientSettings.shared.isOn(id) }

    /// Turn the task's Threads on (then open them) or off. True when the server took it. From the
    /// sheet, which says a failure itself, no alert (one under a sheet never shows).
    @discardableResult
    private func turnThreads(on: Bool, alertOnFailure: Bool = true) async -> Bool {
        guard let taskId = session.taskId else { return false }
        do {
            let updated = try await WalnutAPI().setTaskThreads(id: taskId, on: on)
            tasksStore?.adoptRow(updated)
            if fetchedTask?.id == taskId { fetchedTask = updated }
            AppLog.info("threads", on ? "task threads turned on" : "task threads turned off", ["taskId": taskId])
            if on { showThreads = true }
            return true
        } catch {
            AppLog.info("threads", "task threads switch failed", ["taskId": taskId, "on": on ? "yes" : "no"])
            if alertOnFailure { threadsFailed = true }
            return false
        }
    }

    /// A thread push for this task while its Threads are on (an Org node's page host takes its
    /// own): take the request and show them. Only the Chat tab's copy of the chat follows links,
    /// as `OrgNodePageHost` does.
    private func takeThreadsLink() {
        // Threads off as a whole: a thread push or link from before is dropped, so it never opens
        // the sheet once they are turned on again.
        if !ServerClientSettings.shared.threadsOn, followsOrgLinks, let taskId = session.taskId {
            _ = OrgNodePageLink.shared.take(nodeId: taskId, sessionId: session.id)
            return
        }
        guard followsOrgLinks, let taskId = session.taskId, threadsKept,
              let request = OrgNodePageLink.shared.take(nodeId: taskId, sessionId: session.id) else { return }
        // Threads only: the page is its threads already; the thread asked for opens on it.
        if threadsOnlyActive {
            onlyChatShown = false
            if let id = request.threadId { onlyFocus = OrgThreadFocus(threadId: id, at: request.at) }
            return
        }
        sheetLink = request.threadId.map { OrgThreadFocus(threadId: $0, at: request.at) }
        showThreads = true
    }

    /// The linked task when it is an Org node (the CEO or a VP), else nil. The live row first; a
    /// task the list projection leaves out (the CEO's ask) is read once by id.
    private var orgNode: WalnutTask? {
        guard let task = linkedTask ?? fetchedTask, task.orgRole == "main" || task.orgRole == "lead" else { return nil }
        return task
    }

    /// The linked task read by id when the list does not carry it (whether it is an Org node),
    /// read again while the page is up until it answers. One read that failed (a loaded phone, a
    /// server restarting) left Main's chat without its Threads, Tasks and Brief bar for as long as
    /// it stayed open (2026-11-15, CI: Main's chat opened and its bar never came).
    private func fetchLinkedTaskIfMissing() async {
        guard let taskId = session.taskId, tasksStore != nil else { return }
        var failures = 0
        while fetchedTask == nil, linkedTask == nil, !Task.isCancelled {
            do {
                fetchedTask = WalnutTask(detail: try await WalnutAPI().taskDetail(id: taskId))
                return
            } catch {
                failures += 1
                guard let wait = Self.linkedTaskRetryDelay(after: error, failures: failures) else { return }
                try? await Task.sleep(for: .seconds(wait))
            }
        }
    }

    /// How long until the linked task is read again after `failures` failed reads, nil when
    /// reading again cannot help (the page went away, the server said the task is not there or
    /// not this phone's to read, or answered with something that is not a task) or after
    /// `linkedTaskReadLimit` reads (about half a minute of trying).
    nonisolated static func linkedTaskRetryDelay(after error: Error, failures: Int) -> TimeInterval? {
        if error is CancellationError || failures >= linkedTaskReadLimit { return nil }
        if let api = error as? APIError {
            switch api {
            case .cancelled, .notConfigured, .unauthorized, .badResponse: return nil
            case .server(let status, _, _, _, _) where (400..<500).contains(status) && status != 408 && status != 429: return nil
            default: break
            }
        }
        return min(pow(2, Double(max(failures, 1) - 1)), 15)
    }

    nonisolated static let linkedTaskReadLimit = 6

    /// The longest the chat stays covered waiting for its page (a slow task read included).
    static let coverLimitSeconds = 4.0

    private var orgNodeIdentity: OrgNodeIdentity? {
        orgNode.map {
            OrgNodeIdentity(id: $0.id, name: TaskMentions.shownTitle($0.title, orgRole: $0.orgRole), isMain: $0.orgRole == "main")
        }
    }

    /// The bar's buttons: the node's page on that view.
    private func openOrgPage(_ tab: OrgNodeTab) {
        guard let node = orgNodeIdentity else { return }
        orgRoute = OrgNodeRoute(nodeId: node.id, name: node.name, isMain: node.isMain, sessionId: session.id, tab: tab,
                                threadsTab: OrgNodeTab.threadsTabShown(orgNode))
    }

    /// The two-line principal title. A chevron says it opens something when it does.
    private func navTitle(opensTask: Bool) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                // An Org node wears its avatar before its name, as on its page (none: as before).
                OrgAvatar(taskId: orgNode?.id, side: 18, gap: 5)
                HStack(spacing: 3) {
                    // An Org node goes by the name the drawer and its page use (CEO, "X VP").
                    Text(orgNode.map { TaskMentions.shownTitle($0.title, orgRole: $0.orgRole) }
                         ?? AskProjectName.displayTitle(session.rowTitle, project: session.project ?? linkedTask?.project ?? fetchedTask?.project))
                        .font(.headline)
                        .lineLimit(1)
                    if opensTask {
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                }
            }
            Text(navSubtitle)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: 240)
        .contentShape(Rectangle())
    }

    /// Nav-bar subtitle: live status + where it runs + the model when known
    /// ("Running · clouddev · Opus 4.8") — the model half doubles as the
    /// visible current-model indicator for the controls sheet.
    private var navSubtitle: String {
        let status: String
        switch SessionStatus(store.processStatus) {
        case .running: status = "Running"
        case .idle: status = "Idle"
        case .error: status = "Error"
        case .stopped: status = "Ended"
        case .unknown: status = ""
        }
        let host = session.isLocal ? "Mac" : session.host
        var parts = status.isEmpty ? [host] : [status, host]
        if let model = session.model, !model.isEmpty {
            parts.append(WalnutSession.shortModelName(model))
        }
        return parts.joined(separator: " · ")
    }

    /// UIKit timeline engine (Timeline/): all parsing/measurement happens on
    /// a background actor; the main thread only attaches pre-laid-out rows.
    /// This replaced the ScrollView+LazyVStack body — the structural fix for
    /// the 0x8BADF00D full-tree-diff watchdog kills (builds 34-36). The
    /// KeyboardRepinMachine stays: it is behavior, not rendering; its repin
    /// feeds the timeline's scroll signal instead of a ScrollPosition.
    private var messageList: some View {
        SessionTimelineBody(
            store: store,
            previewHost: session.host,
            previewCwd: session.cwd,
            previewSessionID: session.id,
            // Main's and a lead's replies show the tasks they are about (MessageAboutTag).
            showMessageAbout: linkedTask?.orgRole == "main" || linkedTask?.orgRole == "lead",
            repinSignal: repinSignal,
            keyboardGeometryFrozen: { keyboardGeometryFrozen || programmaticGeometryFrozen },
            onRefresh: { await pageOperations.refresh() },
            queue: queue
        )
        .modifier(KeyboardBottomRepin(
            keyboardGeometryFrozen: $keyboardGeometryFrozen,
            isPinned: { store.bottomPinned },
            programmaticFrozen: { programmaticGeometryFrozen },
            repin: { scrollToBottom() }
        ))
        // The way down after a send that stayed where he reads (`SendKeepsPlace`); draws only then.
        .overlay(alignment: .bottom) {
            JumpToNewestButton(
                readsEarlier: { store.readsEarlier },
                hasFailedSend: { store.hasFailedSend },
                jump: { store.jumpToNewest() }
            )
        }
    }

    /// Freeze geometry briefly so this programmatic move cannot masquerade as
    /// a user drag and clear the sticky bottom intent. (The timeline engine
    /// also holds its own internal 250ms freeze around the scroll.)
    private func scrollToBottom() {
        programmaticGeometryFrozen = true
        repinSignal += 1
        programmaticFreezeTask?.cancel()
        programmaticFreezeTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            programmaticGeometryFrozen = false
        }
    }
}

/// A page owns its asynchronous reopen work until it leaves. Cancellation alone
/// is not enough: a request can finish after cancellation and after the SAME page
/// returns, so every completion must also belong to its current appearance.
@MainActor
final class SessionPageOperations {
    private let store: SessionConversationStore
    private var visible = false
    private var active = true
    private var openedThisAppearance = false
    private var generation: UInt64 = 0
    private var operationTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?
    private var readGeneration: UInt64 = 0

    init(store: SessionConversationStore) { self.store = store }

    func appear() {
        guard !visible else { return }
        invalidate()
        visible = true
    }

    func disappear() {
        visible = false
        openedThisAppearance = false
        invalidate()
        store.close()
    }

    func setActive(_ active: Bool) {
        guard self.active != active else { return }
        self.active = active
        invalidate()
        guard visible else { return }
        if active {
            if openedThisAppearance {
                // LifecycleHub may already have resumed it; resume() is idempotent.
                store.resume()
            } else {
                // Complete the initial window if backgrounding interrupted its open.
                start { true }
            }
        } else {
            store.suspend()
        }
    }

    private func invalidate() {
        generation &+= 1
        operationTask?.cancel()
        operationTask = nil
        cancelRead()
    }

    private func cancelRead() {
        readGeneration &+= 1
        refreshTask?.cancel()
        refreshTask = nil
    }

    @discardableResult
    func start(_ operation: @escaping @MainActor () async -> Bool) -> Task<Void, Never>? {
        guard visible, active, !Task.isCancelled else { return nil }
        // Keep the first user action; a repeated tap must not cancel its POST.
        guard operationTask == nil else { return operationTask }
        let startedGeneration = generation
        let task = Task { @MainActor [weak self] in
            guard let self, self.visible, self.active, self.generation == startedGeneration,
                  !Task.isCancelled else { return }
            defer {
                if self.generation == startedGeneration { self.operationTask = nil }
            }
            guard await operation(), self.visible, self.active, self.generation == startedGeneration,
                  !Task.isCancelled else { return }
            // A successful control operation supersedes only old READ work.
            // Keep its POST alive while all opens share this one read owner.
            self.cancelRead()
            await self.refresh()
        }
        operationTask = task
        return task
    }

    func refresh() async {
        guard visible, active, !Task.isCancelled else { return }
        // Refresh owns only read work; cancelling it must not cancel a restart POST.
        let task: Task<Void, Never>
        if let refreshTask {
            task = refreshTask
        } else {
            let startedGeneration = generation
            let startedRead = readGeneration
            task = Task { @MainActor [weak self] in
                guard let self, self.visible, self.active, self.generation == startedGeneration,
                      self.readGeneration == startedRead, !Task.isCancelled else { return }
                defer {
                    if self.generation == startedGeneration, self.readGeneration == startedRead {
                        self.refreshTask = nil
                    }
                }
                guard await self.store.open() else { return }
                guard self.visible, self.active, self.generation == startedGeneration,
                      self.readGeneration == startedRead, !Task.isCancelled else { return }
                self.openedThisAppearance = true
            }
            refreshTask = task
        }
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }
}

/// "Reconnecting…": the session page's link to its host has been gone for a few seconds (see
/// SessionConnectionNotice), as a passing notice that stays until the link is back or the page
/// goes. Small on purpose: most of these clear on their own, and the composer keeps working
/// throughout.
@MainActor
enum SessionReconnectingNotice {
    static func id(_ sessionId: String) -> String { "session.reconnecting.\(sessionId)" }

    static func show(_ shown: Bool, sessionId: String) {
        let center = NoticeCenter.shared
        guard shown else { center.dismiss(id(sessionId)); return }
        guard center.item(id(sessionId)) == nil else { return }
        center.post(NoticeItem(
            id: id(sessionId), title: "Session", status: "Reconnecting\u{2026}", tone: .live,
            avatar: .symbol("antenna.radiowaves.left.and.right"), life: .untilDismissed,
            accessibilityId: "session.reconnectingChip", announces: false))
    }
}

/// A session page has a page of its own pushed over it (`ChatView` leaves the left edge to it).
struct SessionPageOverKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
