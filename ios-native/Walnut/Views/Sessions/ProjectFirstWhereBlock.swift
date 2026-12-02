import SwiftUI

/// Right on the new-task sheet's composer (experiment `project_first_start`), the web's
/// DraftWhereRow as the phone draws it at 390 pt:
///
///   ◷ Last used: Auto on Mac, 2 minutes ago.                     the one line (46 pt slot)
///   [WHERE              ] [REPO OR PACKAGE   ]
///   [● Mac › ✦ Auto     ] [⑂ Pebble        ⌄]                    56 pt, side by side
///
/// Where comes first, then the repo or package (Evan, 2026-11-23: "the folder should be before");
/// both sit on the composer (2026-11-24: "put these 2 down"). Narrow, as the web's narrow row: the
/// host and Auto or the folder's name only; the field's accessibility label says all of it, and
/// the line above and the Where sheet say what Auto makes. At the accessibility sizes the two
/// fields stack. Every part has a fixed height, so no pick moves the composer, and Quick chat's
/// block (`ProjectFirstQuickBlock`) takes exactly this height.
struct ProjectFirstWhereBlock: View {
    @Binding var draft: ProjectFirstDraft
    let ctx: ProjectFirstContext
    let onPickProject: () -> Void
    let onWhere: () -> Void
    /// Its side margins: the composer's; none on the page, which has its own.
    var inset: CGFloat = Theme.Space.lg

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    static let fieldHeight: CGFloat = 56
    /// The line and the fields together.
    static let height: CGFloat = ProjectFirstLineView.height + Theme.Space.xs + fieldHeight

    var body: some View {
        VStack(spacing: Theme.Space.xs) {
            ProjectFirstLineView(line: draft.line(ctx), onAction: act)
            if dynamicTypeSize.isAccessibilitySize {
                VStack(spacing: Theme.Space.sm) {
                    whereField
                    projectField
                }
            } else {
                HStack(spacing: Theme.Space.sm) {
                    whereField
                    projectField
                }
                .frame(height: Self.fieldHeight)
            }
        }
        .padding(.horizontal, inset)
    }

    // MARK: Where

    private var value: ProjectFirstDraft.WhereValue { draft.whereValue(ctx) }
    private var hostLabel: String { ctx.label(draft.host) }

    private var whereField: some View {
        Button(action: onWhere) {
            field(caption: Text("Where")) {
                HStack(spacing: Theme.Space.xs) {
                    Circle().fill(Theme.success).frame(width: 7, height: 7).accessibilityHidden(true)
                    Text(hostLabel).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    Image(systemName: "chevron.right").font(Theme.Glyph.xs.font(.semibold)).foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                    valueView.layoutPriority(1)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("newTask.where")
        .accessibilityLabel("Where: \(hostLabel), \(valueWords)")
    }

    @ViewBuilder
    private var valueView: some View {
        switch value {
        case .auto:
            HStack(spacing: Theme.Space.xxs) {
                Image(systemName: "sparkles").font(Theme.Glyph.sm.font(.semibold)).foregroundStyle(.secondary)
                Text("Auto").font(.subheadline.weight(.semibold)).lineLimit(1)
            }
        case .cannot(let main):
            HStack(spacing: Theme.Space.xxs) {
                Image(systemName: "nosign").font(Theme.Glyph.sm.font(.semibold)).foregroundStyle(Theme.warning)
                // Body colour: these words are meant to be read (design review, phone).
                Text(main).font(.subheadline.weight(.semibold)).foregroundStyle(.primary).lineLimit(1)
            }
        case .noProject:
            Text("Pick a folder").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
        case .folder(let name, let offHost):
            HStack(spacing: Theme.Space.xxs) {
                Image(systemName: offHost ? "folder.badge.questionmark" : "folder")
                    .font(Theme.Glyph.sm.font(.semibold))
                    .foregroundStyle(offHost ? Theme.warning : Color.primary)
                // Middle ellipsis: the folder's end tells two checkouts apart.
                Text(name).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle)
            }
        }
    }

    private var valueWords: String {
        switch value {
        case .auto(let kind): return "Auto · \(kind)"
        case .cannot(let main): return main
        case .noProject: return "Pick a project or a folder"
        case .folder(let name, let offHost): return offHost ? "\(name), not on \(hostLabel)" : name
        }
    }

    // MARK: Repo or package

    private var projectName: String { draft.project.isEmpty ? "None" : AskProjectName.display(draft.project) }

    private var projectField: some View {
        // Named for the code a start works on (the web's field); the task is still filed under it.
        let caption = draft.projectDetected ? Text("Repo or package ") + Text("detected").foregroundStyle(Theme.tint) : Text("Repo or package")
        return Button(action: onPickProject) {
            field(caption: caption) {
                HStack(spacing: Theme.Space.xs) {
                    Image(systemName: ProjectFirst.icon(ctx.row(draft.project), project: draft.project))
                        .font(Theme.Glyph.sm.font(.semibold))
                        .foregroundStyle(draft.project.isEmpty ? Color.secondary : Theme.tint)
                        .accessibilityHidden(true)
                    Text(projectName)
                        .font(.subheadline.weight(draft.project.isEmpty ? .regular : .semibold))
                        .foregroundStyle(draft.project.isEmpty ? Color.secondary : Color.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(Theme.Glyph.xs.font(.semibold)).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("newTask.project")
        .accessibilityLabel(draft.project.isEmpty ? "Repo or package: none, the task goes to the Inbox"
                            : "Repo or package: \(projectName)\(draft.projectDetected ? ", detected from the folder" : "")")
    }

    // MARK: One field

    /// A field: its small caption, then its value, in a rounded box (a long block, never a pill).
    private func field<Value: View>(caption: Text, @ViewBuilder value: () -> Value) -> some View {
        let shape = Theme.Radius.shape(Theme.Radius.md)
        return VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            caption
                .font(Theme.TextSize.xs.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
                .lineLimit(1)
            value()
        }
        .padding(.horizontal, Theme.Space.md)
        .padding(.vertical, Theme.Space.sm)
        .frame(maxWidth: .infinity, minHeight: Self.fieldHeight, alignment: .leading)
        .background(Color(.systemBackground), in: shape)
        .overlay(shape.strokeBorder(Color(.separator), lineWidth: 1))
        .contentShape(shape)
    }

    // MARK: The line's actions

    private func act(_ action: ProjectFirstDraft.LineAction) {
        switch action {
        case .runOn(let host, _):
            // A folder elsewhere: run where it is. Auto that cannot run here: Auto on its host.
            if draft.isOffHost { draft.switchHost(host, ctx) } else { draft.pickAuto(on: host, ctx) }
        case .pickFolder:
            onWhere()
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
