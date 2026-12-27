import SwiftUI

// The new-task sheet of `NewSessionChatView` (experiment `project_first_start`): its mode latch,
// its seed, what Start sends, and its composer with the extras under it. Today's draft (the flag
// off, or a draft about a task) never reaches any of this.
extension NewSessionChatView {
    /// The new-task sheet puts the project and Where first (experiment `project_first_start`,
    /// read from the server, then latched for the page). A draft about a task keeps today's page:
    /// its task is decided.
    var projectFirstOn: Bool {
        isTaskless && pageModeLatch.isOn(live: ServerClientSettings.shared.isOn(projectFirstStartFlag))
    }

    /// Decide the page's mode once (`ProjectFirstModeLatch`): after the settings read, or at the
    /// first launch options when the settings already answered in this run.
    func latchMode() {
        pageModeLatch.latch(isTaskless && ServerClientSettings.shared.isOn(projectFirstStartFlag))
    }

    /// What the sheet's rules read, as the phone knows it now.
    var firstContext: ProjectFirstContext {
        ProjectFirstContext(rows: tasks?.projectSources ?? [:], hosts: options?.hosts ?? [],
                            dirs: options?.dirs ?? [], sessions: tasks?.sessions ?? [], now: AppClock.now())
    }

    /// The page above the composer while the sheet is on.
    var projectFirstPage: some View {
        ProjectFirstPage(
            draft: $firstDraft, ctx: firstContext, loadFailed: loadFailed,
            createError: createError,
            onRetryLoad: { Task { await loadOptions() } },
            onDismissError: { createError = nil },
            onBrowse: { showWhere = true },
            onPickProject: { showProjectPicker = true },
            onTry: { words in
                ComposerDrafts.shared.setDraft(words, key: ContentActionLink.newSessionDraftKey)
                composerFocus += 1
            },
            // Tasks like the one being typed (`NewTaskMatchesSlot`): in Start task only, as on the
            // web, and only where a tap can open one.
            matchesOn: firstDraft.mode == .task && !creating && onOpenTask != nil,
            store: tasks,
            onOpenTask: { task in onOpenTask?(task) }
        )
    }

    /// The launch as the page stands; nil when it cannot start (the sheet's line says why).
    var launchTarget: LaunchTarget? {
        if projectFirstOn { return firstTarget }
        return .folder(cwd: cwd, host: host, project: isTaskless ? project : "")
    }

    var firstTarget: LaunchTarget? {
        if firstDraft.mode == .chat { return .quickChat }
        switch firstDraft.start(firstContext) {
        case .project(let pick): return .project(pick)
        case .folder(let cwd, let host, let project): return .folder(cwd: cwd, host: host, project: project)
        case .blocked: return nil
        }
    }

    /// Open the sheet on the newest project's last place (a new user: no project), and the mode he
    /// used last. Seeded again while he has not touched it and the project list or the launch
    /// options (its folders) had not come yet, so the place is read from both. Only once the page
    /// latched on: the task's project is written nowhere else from the sheet's seed.
    func seedProjectFirst() {
        guard isTaskless, pageModeLatch.seeds else { return }
        if let offered = firstDraftOffered, offered != firstDraft || firstSeedComplete { return }
        var seeded = ProjectFirstDraft()
        seeded.mode = ViewMemory.read("newTask", "mode", initial: ProjectFirstDraft.Mode.task)
        let ctx = firstContext
        if let recent = ProjectFirst.recentProjects(sessions: ctx.sessions, limit: 1).first {
            seeded.pickProject(recent, ctx)
        }
        firstDraft = seeded
        firstDraftOffered = seeded
        firstSeedComplete = !ctx.rows.isEmpty && options != nil
        project = seeded.project
    }

    /// The composer of the new-task sheet: on it the Where block (Quick chat: its block, of the
    /// same height), then the composer, low and fixed, its bottom bar attach, mic, Save as todo and
    /// the arrow alone; under it the model, the permission mode and More. At the accessibility
    /// sizes the block sits at the page's foot instead (`ProjectFirstPage`): its two stacked fields
    /// on the composer filled the screen and covered the places (UI audit, 2026-12-02).
    var projectFirstComposer: some View {
        VStack(spacing: 8) {
            if launchingMessage == nil && !dynamicTypeSize.isAccessibilitySize {
                if firstDraft.mode == .task {
                    ProjectFirstWhereBlock(draft: $firstDraft, ctx: firstContext,
                                           onPickProject: { showProjectPicker = true },
                                           onWhere: { showWhere = true })
                } else {
                    ProjectFirstQuickBlock()
                }
            }
            draftComposer
            if launchingMessage == nil {
                projectFirstExtras
            }
        }
        .padding(.bottom, 4)
        .background(ComposerCard.backdrop, ignoresSafeAreaEdges: [])
        // Here, not on the page: the page gives way to the launching row in the same update.
        .onChange(of: creating) { _, now in if now { onDropOpen?() } }
    }

    /// Under the composer: the model and permission pills, and More in a project that syncs.
    var projectFirstExtras: some View {
        let service = isTaskless && firstDraft.mode == .task ? syncService : nil
        return ProjectFirstComposerExtras(
            pillState: creating ? .waiting : .ready,
            modelText: shownModel == nil && effort == nil ? "Default" : modelLabel,
            modelMenu: Self.modelMenu(selected: shownModel, effort: effort),
            modelAccessibility: "Model: \(shownModel == nil ? "Default" : Self.modelLabel(shownModel))",
            modeLabel: permission.label ?? ComposerModeModel.placeholderLabel,
            modeMenu: Self.modeMenu(permission),
            onPick: { pick($0) },
            serviceName: service.map { tasks?.serviceName($0) ?? $0 },
            syncLocal: $syncLocal,
            busy: creating
        )
    }
}
