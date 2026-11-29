import SwiftUI

/// The new-task sheet above its composer (experiment `project_first_start`, v6): the two mode
/// tiles, then Project / Where with its one line (Start task), or the Quick chat block in their
/// place. Every part has a fixed height, so nothing here moves the composer below. Picks change
/// the draft through its rules (`ProjectFirstDraft`); the page owns only the Where sheet.
struct ProjectFirstPage: View {
    @Binding var draft: ProjectFirstDraft
    let ctx: ProjectFirstContext
    let options: SessionLaunchOptions?
    /// The launch options could not be read: why, with Retry.
    let loadFailed: String?
    /// Why the last start was refused. The page's banner says it, except at the accessibility
    /// sizes, where it is not drawn: there this page says it.
    var createError: String? = nil
    let onRetryLoad: () -> Void
    let onPickProject: () -> Void
    var onDismissError: () -> Void = {}

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var showWhere = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let createError, dynamicTypeSize.isAccessibilitySize {
                    NewSessionErrorNote(text: createError, onDismiss: onDismissError)
                }
                ProjectFirstModeTiles(mode: draft.mode) { draft.mode = $0 }
                if draft.mode == .task {
                    VStack(spacing: 8) {
                        ProjectFirstGroup(
                            project: draft.project,
                            projectIcon: ProjectFirst.icon(ctx.row(draft.project), project: draft.project),
                            detected: draft.projectDetected,
                            hostLabel: ctx.label(draft.host),
                            value: draft.whereValue(ctx),
                            onProject: onPickProject,
                            onWhere: { showWhere = true }
                        )
                        ProjectFirstLineView(line: draft.line(ctx), onAction: act)
                    }
                } else {
                    ProjectFirstQuickBlock()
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
            .padding(.horizontal, 16)
            .padding(.top, 12)
        }
        .scrollBounceBehavior(.basedOnSize)
        .sheet(isPresented: $showWhere) {
            WhereSheet(draft: $draft, ctx: ctx, options: options)
                .presentationDetents([.height(WhereSheet.height), .large])
                .presentationDragIndicator(.visible)
        }
    }

    private func act(_ action: ProjectFirstDraft.LineAction) {
        switch action {
        case .runOn(let host, _):
            // A folder elsewhere: run where it is. Auto that cannot run here: Auto on its host.
            if draft.isOffHost { draft.switchHost(host, ctx) } else { draft.pickAuto(on: host, ctx) }
        case .pickFolder:
            showWhere = true
        case .backToAuto:
            draft.backToAuto(ctx)
        case .useFresh:
            draft.useFreshWorkspace(ctx)
        case .keep:
            draft.keepFolder()
        case .backTo(let host, _):
            draft.pickAuto(on: host, ctx)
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
