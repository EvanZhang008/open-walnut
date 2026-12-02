import SwiftUI

/// The new-task sheet's page above its composer (experiment `project_first_start`): the two mode
/// tiles, then in Start task the places used before (`ProjectFirstPlaceList`; a new user: projects
/// to start with), in Quick chat two things to try. The Where block and the Quick chat block sit
/// on the composer itself (`projectFirstComposer`), so nothing here moves the composer. Picks
/// change the draft through its rules (`ProjectFirstDraft`).
///
/// The web lists the places under its composer; on the phone the composer rides the keyboard, so
/// rows under it would hide while typing and push the composer to the middle of the screen. They
/// sit right over the Where block instead, in the same order.
struct ProjectFirstPage: View {
    @Binding var draft: ProjectFirstDraft
    let ctx: ProjectFirstContext
    /// The launch options could not be read: why, with Retry.
    let loadFailed: String?
    /// Why the last start was refused. The page's banner says it, except at the accessibility
    /// sizes, where it is not drawn: there this page says it.
    var createError: String? = nil
    let onRetryLoad: () -> Void
    var onDismissError: () -> Void = {}
    /// Every folder on every host: the Where sheet.
    let onBrowse: () -> Void
    /// The Repo or package picker, from the Where block when the page holds it.
    var onPickProject: () -> Void = {}
    /// A Try chip: the words it puts in the composer.
    let onTry: (String) -> Void
    /// Tasks like the one being typed take the places' slot (`NewTaskMatchesSlot`) while this is
    /// on (Start task, nothing being created, a presenter that opens tasks); a tap opens one.
    var matchesOn = false
    var store: TasksStore? = nil
    var onOpenTask: (WalnutTask) -> Void = { _ in }

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// Recent or Most used, kept (`ViewMemory`'s key) and shared with the Where sheet's folders.
    @AppStorage(ProjectFirst.PlaceOrder.memoryKey, store: AppPrefs.defaults)
    private var placeOrder: ProjectFirst.PlaceOrder = .recent
    /// What the matches card shows ("" = none): a change keeps the card in view.
    @State private var matchesKey = ""

    /// The page's own room around the slot: its padding, the tiles and the gap under them.
    private static let aboveSlot: CGFloat = 12 * 2 + ProjectFirstModeTiles.height + 16
    /// The page's foot, which a short page (the keyboard up) scrolls to while the matches show.
    private static let footID = "newTask.page.foot"

    /// Quick chat's two starters and the words each puts in the composer.
    static let tries: [(chip: ProjectFirstChips.Chip, words: String)] = [
        (.init(id: "find", title: "Find a task", icon: "magnifyingglass"), "Find the task about "),
        (.init(id: "plan", title: "Plan my day", icon: "calendar"), "Plan my day"),
    ]

    var body: some View {
        // The tiles stay on top; what is under them sits at the page's foot, right over the block
        // on the composer it belongs with (Quick chat's two chips over "Ask Walnut", the places
        // over Where), so no tall gap opens between them on a short list or a tall phone.
        GeometryReader { page in
            let slot = matchesRoom(page.size.height)
            let matchesTakePage = slot.fills && !matchesKey.isEmpty
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        VStack(alignment: .leading, spacing: 16) {
                            if let createError, dynamicTypeSize.isAccessibilitySize {
                                NewSessionErrorNote(text: createError, onDismiss: onDismissError)
                            }
                            // A page too short for the tiles and one match (the keyboard up): the
                            // matches take it and the tiles step out of sight whole, never half
                            // under the title bar; they come back with the keyboard down.
                            if !matchesTakePage {
                                ProjectFirstModeTiles(mode: draft.mode) { draft.mode = $0 }
                            }
                        }
                        Spacer(minLength: matchesTakePage ? 0 : 16)
                        VStack(alignment: .leading, spacing: 16) {
                            NewTaskMatchesSlot(on: matchesOn, store: store, room: slot.room, fillsRoom: slot.fills,
                                               onOpen: onOpenTask, shownKey: $matchesKey) {
                                if draft.mode == .task {
                                    places
                                } else {
                                    ProjectFirstChips(caption: "Try", chips: Self.tries.map(\.chip)) { chip in
                                        if let words = Self.tries.first(where: { $0.chip.id == chip.id })?.words { onTry(words) }
                                    }
                                }
                            }
                            if let loadFailed {
                                HStack(spacing: 8) {
                                    Label(loadFailed, systemImage: "icloud.slash")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                    Button("Retry", action: onRetryLoad)
                                        .font(.footnote)
                                        .accessibilityIdentifier("newSessionChat.retry")
                                }
                            }
                        }
                        .id(Self.footID)
                        // At the accessibility sizes the composer's block is here, under what it
                        // belongs with, and scrolls with the page: on the composer its stacked
                        // fields left the page no room (UI audit, 2026-12-02). After the foot, so
                        // the matches scrolled into view stay whole above it.
                        if dynamicTypeSize.isAccessibilitySize {
                            Group {
                                if draft.mode == .task {
                                    ProjectFirstWhereBlock(draft: $draft, ctx: ctx, onPickProject: onPickProject,
                                                           onWhere: onBrowse, inset: 0)
                                } else {
                                    ProjectFirstQuickBlock(inset: 0)
                                }
                            }
                            .padding(.top, 16)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: page.size.height, alignment: .top)
                }
                .scrollBounceBehavior(.basedOnSize)
                // The matches fit whole rows in the room under the tiles; a card a little taller
                // than that room (a large text size) stays whole above the composer.
                .onChange(of: matchesKey) { _, key in keepFootInView(key, proxy) }
                .onChange(of: page.size.height) { keepFootInView(matchesKey, proxy) }
            }
        }
    }

    /// The matches card's room: what is left under the tiles, or, when that cannot hold the card's
    /// header and one row, the page less its padding, which the card then fills while the tiles
    /// and the gap under them step aside.
    private func matchesRoom(_ pageHeight: CGFloat) -> (room: CGFloat, fills: Bool) {
        let failedLine: CGFloat = loadFailed == nil ? 0 : 52
        // The accessibility sizes: the tiles grow with their words, so no fixed room is left under
        // them; the matches take the page and the tiles step aside (review 2026-12-02).
        if dynamicTypeSize.isAccessibilitySize { return (pageHeight - 12 * 2 - failedLine, true) }
        let under = pageHeight - Self.aboveSlot - failedLine
        if under >= NewTaskMatchesSlot<EmptyView>.chrome + Theme.Control.height { return (under, false) }
        return (pageHeight - 12 * 2 - failedLine, true)
    }

    private func keepFootInView(_ key: String, _ proxy: ScrollViewProxy) {
        guard !key.isEmpty else { return }
        // After this pass has laid the card out.
        DispatchQueue.main.async { proxy.scrollTo(Self.footID, anchor: .bottom) }
    }

    /// The places used before; someone with none yet gets a few projects to start with.
    @ViewBuilder
    private var places: some View {
        let rows = draft.placeRows(placeOrder, ctx)
        if rows.isEmpty {
            ProjectFirstChips(caption: "Start with", chips: starters) { draft.pickProject($0.id, ctx) }
        } else {
            ProjectFirstPlaceList(rows: rows, order: $placeOrder,
                                  onPick: { draft.pick($0, ctx) }, onBrowse: onBrowse)
        }
    }

    /// Three projects with a code source, by name: a new user's first places.
    private var starters: [ProjectFirstChips.Chip] {
        ctx.rows.values.filter { $0.startSource != nil }.map(\.name).sorted().prefix(3).map { name in
            ProjectFirstChips.Chip(id: name, title: AskProjectName.display(name),
                                   icon: ProjectFirst.icon(ctx.row(name), project: name),
                                   on: name.lowercased() == draft.project.lowercased())
        }
    }
}

/// A refused start's reason with Dismiss, in the page itself: at the accessibility sizes, where the
/// new-session pages draw no banner (today's draft and the new-task sheet both).
struct NewSessionErrorNote: View {
    let text: String
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text(text)
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            NoticeCloseButton("newSessionChat.createError.close", action: onDismiss)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.danger.opacity(0.12), in: Theme.Radius.shape(Theme.Radius.md))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("newSessionChat.createError")
    }
}
