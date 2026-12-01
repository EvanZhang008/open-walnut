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
    /// A Try chip: the words it puts in the composer.
    let onTry: (String) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// Recent or Most used, kept (`ViewMemory`'s key) and shared with the Where sheet's folders.
    @AppStorage(ProjectFirst.PlaceOrder.memoryKey, store: AppPrefs.defaults)
    private var placeOrder: ProjectFirst.PlaceOrder = .recent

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
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 16) {
                        if let createError, dynamicTypeSize.isAccessibilitySize {
                            NewSessionErrorNote(text: createError, onDismiss: onDismissError)
                        }
                        ProjectFirstModeTiles(mode: draft.mode) { draft.mode = $0 }
                    }
                    Spacer(minLength: 16)
                    VStack(alignment: .leading, spacing: 16) {
                        if draft.mode == .task {
                            places
                        } else {
                            ProjectFirstChips(caption: "Try", chips: Self.tries.map(\.chip)) { chip in
                                if let words = Self.tries.first(where: { $0.chip.id == chip.id })?.words { onTry(words) }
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
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(minHeight: page.size.height, alignment: .top)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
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
