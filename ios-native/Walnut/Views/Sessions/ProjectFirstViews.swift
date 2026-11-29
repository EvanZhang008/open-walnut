import SwiftUI

// The new-task sheet's parts (experiment `project_first_start`, v6): two square mode tiles, the
// Project / Where group, the one line under it, the Quick chat block that takes the group's place,
// and the row of chips under the composer. Each part has a fixed height, so switching mode,
// project, host or folder never moves the composer (the spec's "no jump").

/// The Walnut app icon, the Quick chat mode's mark.
struct WalnutIconMark: View {
    var size: CGFloat
    var muted = false

    var body: some View {
        Image("WalnutIcon")
            .resizable()
            .interpolation(.high)
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
            .grayscale(muted ? 1 : 0)
            .opacity(muted ? 0.55 : 1)
            .accessibilityHidden(true)
    }
}

/// Start task / Quick chat: two tiles that read as two tabs; a tap switches the mode in place.
struct ProjectFirstModeTiles: View {
    let mode: ProjectFirstDraft.Mode
    let onPick: (ProjectFirstDraft.Mode) -> Void

    static let height: CGFloat = 122

    var body: some View {
        HStack(spacing: 12) {
            tile(.task, title: "Start task", line: "A coding session")
            tile(.chat, title: "Quick chat", line: "Ask Walnut, no task")
        }
        .frame(height: Self.height)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("newTask.tiles")
    }

    private func tile(_ m: ProjectFirstDraft.Mode, title: String, line: String) -> some View {
        let on = mode == m
        let shape = Theme.Radius.shape(Theme.Radius.lg)
        return Button { onPick(m) } label: {
            VStack(spacing: 6) {
                icon(m, on: on)
                Text(title)
                    .font(.headline)
                    .foregroundStyle(on ? Color.primary : Color.secondary)
                    .lineLimit(1)
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(on ? Theme.tintSoft : Color.clear, in: shape)
            .background(Color(.systemBackground), in: shape)
            // The same 2 pt border either way, so picking a tile never shifts it.
            .overlay(shape.strokeBorder(on ? Theme.tint : Color(.separator), lineWidth: 2))
            .overlay(shape.inset(by: -4).strokeBorder(on ? Theme.tintSoft : Color.clear, lineWidth: 4))
            .overlay(alignment: .topTrailing) {
                if on {
                    Image(systemName: "checkmark")
                        .font(Theme.Glyph.xs.font(.bold))
                        .foregroundStyle(Theme.onTint)
                        .frame(width: 17, height: 17)
                        .background(Theme.accent, in: Circle())
                        .padding(10)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title): \(line)")
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityIdentifier(m == .task ? "newTask.tile.task" : "newTask.tile.chat")
    }

    @ViewBuilder
    private func icon(_ m: ProjectFirstDraft.Mode, on: Bool) -> some View {
        if m == .chat {
            WalnutIconMark(size: 40, muted: !on)
        } else {
            Image(systemName: "apple.terminal")
                .font(Theme.Glyph.lg.font(.medium))
                .foregroundStyle(on ? Color.primary : Color.secondary)
                .frame(width: 40, height: 40)
                .background(Color(.tertiarySystemFill), in: Theme.Radius.shape(Theme.Radius.sm))
                .opacity(on ? 1 : 0.55)
                .accessibilityHidden(true)
        }
    }
}

/// The inset group: Project (44 pt) and Where (64 pt, the host small on top, then Auto, the
/// folder or why Auto cannot run here).
struct ProjectFirstGroup: View {
    let project: String
    let projectIcon: String
    let detected: Bool
    let hostLabel: String
    let value: ProjectFirstDraft.WhereValue
    let onProject: () -> Void
    let onWhere: () -> Void

    static let height: CGFloat = 44 + 64 + 1

    var body: some View {
        let shape = Theme.Radius.shape(Theme.Radius.md)
        VStack(spacing: 0) {
            Button(action: onProject) { projectRow }
                .buttonStyle(.plain)
                .accessibilityIdentifier("newTask.project")
                .accessibilityLabel("Project: \(projectName)\(detected ? ", detected from the folder" : "")")
            Divider().padding(.leading, 16)
            Button(action: onWhere) { whereRow }
                .buttonStyle(.plain)
                .accessibilityIdentifier("newTask.where")
                .accessibilityLabel("Where: \(hostLabel), \(valueWords)")
        }
        .frame(height: Self.height)
        .background(Color(.systemBackground), in: shape)
        .overlay(shape.strokeBorder(Color(.separator), lineWidth: 1))
    }

    private var projectName: String { project.isEmpty ? "No project" : AskProjectName.display(project) }

    private var projectRow: some View {
        HStack(spacing: 10) {
            Text("Project").font(.subheadline).foregroundStyle(.secondary).frame(width: 64, alignment: .leading)
            Image(systemName: projectIcon)
                .font(Theme.Glyph.sm.font(.semibold))
                .foregroundStyle(Theme.tint)
                .frame(width: 26, height: 26)
                .background(Theme.tintSoft, in: Theme.Radius.shape(Theme.Radius.sm))
                .accessibilityHidden(true)
            Text(projectName)
                .font(.body.weight(project.isEmpty ? .regular : .semibold))
                .foregroundStyle(project.isEmpty ? Color.secondary : Color.primary)
                .lineLimit(1)
                .truncationMode(.middle)
            if detected {
                Text("detected")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Color(.tertiarySystemFill), in: Capsule())
            }
            Spacer(minLength: 4)
            chevron
        }
        .padding(.horizontal, 16)
        .frame(height: 44)
        .contentShape(Rectangle())
    }

    private var whereRow: some View {
        HStack(spacing: 10) {
            Text("Where").font(.subheadline).foregroundStyle(.secondary).frame(width: 64, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Circle().fill(Theme.success).frame(width: 7, height: 7).accessibilityHidden(true)
                    Text(hostLabel).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    Image(systemName: "chevron.right").font(Theme.Glyph.xs.font(.semibold)).foregroundStyle(.tertiary)
                }
                valueLine
            }
            Spacer(minLength: 4)
            chevron
        }
        .padding(.horizontal, 16)
        .frame(height: 64)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var valueLine: some View {
        switch value {
        case .auto(let kind):
            HStack(spacing: 4) {
                Image(systemName: "sparkles").font(Theme.Glyph.sm.font(.semibold)).foregroundStyle(.secondary)
                (Text("Auto").bold() + Text(" · \(kind)"))
                    .font(.body)
                    .lineLimit(1)
            }
        case .cannot(let main):
            HStack(spacing: 5) {
                Image(systemName: "nosign").font(Theme.Glyph.sm.font(.semibold)).foregroundStyle(Theme.warning)
                // Body colour: these words are meant to be read (design review, phone).
                Text(main).font(.body.weight(.semibold)).foregroundStyle(.primary).lineLimit(1)
            }
        case .noProject:
            Text("Pick a project or a folder").font(.body).foregroundStyle(.secondary).lineLimit(1)
        case .folder(let name, let offHost):
            HStack(spacing: 5) {
                Image(systemName: offHost ? "folder.badge.questionmark" : "folder")
                    .font(Theme.Glyph.sm.font(.semibold))
                    .foregroundStyle(offHost ? Theme.warning : Color.primary)
                // Middle ellipsis: the folder's end tells two checkouts apart.
                Text(name).font(.body.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                if offHost {
                    Text("not here").font(.caption2.weight(.semibold)).foregroundStyle(Theme.stuckText)
                }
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

    private var chevron: some View {
        Image(systemName: "chevron.right")
            .font(Theme.Glyph.sm.font(.semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }
}

/// The line under the group: one fixed 46 pt slot, words then at most two actions.
struct ProjectFirstLineView: View {
    let line: ProjectFirstDraft.Line?
    let onAction: (ProjectFirstDraft.LineAction) -> Void

    static let height: CGFloat = 46

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let line {
                content(line)
            }
        }
        .frame(maxWidth: .infinity, minHeight: Self.height, maxHeight: Self.height, alignment: .topLeading)
        .padding(.horizontal, 20)
    }

    @ViewBuilder
    private func content(_ line: ProjectFirstDraft.Line) -> some View {
        let inline = line.kind == .lastUsed || line.kind == .firstTime || line.kind == .moved
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: icon(line.kind))
                .font(Theme.Glyph.sm.font(.semibold))
                .foregroundStyle(tone(line.kind))
                .accessibilityHidden(true)
            words(line)
                .font(.footnote)
                .lineLimit(inline ? 2 : 1)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("newTask.line")
                .accessibilityLabel(line.sentence)
            if inline, let link = line.secondary {
                Button(link.title) { onAction(link) }
                    .font(.footnote)
                    .foregroundStyle(Theme.tint)
                    .accessibilityIdentifier("newTask.line.secondary")
            }
        }
        if !inline, line.primary != nil || line.secondary != nil {
            HStack(spacing: 12) {
                if let primary = line.primary {
                    Button(primary.title) { onAction(primary) }
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 10).padding(.vertical, 3)
                        .overlay(Capsule().strokeBorder(Color(.separator), lineWidth: 1))
                        .accessibilityIdentifier("newTask.line.primary")
                }
                if let secondary = line.secondary {
                    Button(secondary.title) { onAction(secondary) }
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .underline()
                        .accessibilityIdentifier("newTask.line.secondary")
                }
            }
            .padding(.leading, 18)
        }
    }

    private func words(_ line: ProjectFirstDraft.Line) -> Text {
        guard let lead = line.lead else { return Text(line.text).foregroundStyle(.primary) }
        return Text(lead).bold().foregroundStyle(.primary) + Text(" \(line.text)").foregroundStyle(.secondary)
    }

    private func icon(_ kind: ProjectFirstDraft.Line.Kind) -> String {
        switch kind {
        case .offHost, .cannot: return "server.rack"
        case .lastUsed, .firstTime: return "clock"
        case .suggestion: return "sparkles"
        case .moved: return "arrow.triangle.swap"
        }
    }

    private func tone(_ kind: ProjectFirstDraft.Line.Kind) -> Color {
        switch kind {
        case .offHost, .cannot: return Theme.warning
        case .lastUsed, .firstTime, .suggestion: return Theme.tint
        case .moved: return .secondary
        }
    }
}

/// Quick chat, in the group's place: the Walnut icon, what it does, left aligned, no frame.
struct ProjectFirstQuickBlock: View {
    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            WalnutIconMark(size: 32)
            VStack(alignment: .leading, spacing: 4) {
                Text("Ask Walnut.").font(.title3.weight(.semibold))
                Text("Answers from your tasks and notes. Nothing runs in a folder.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        // The group and its line together: the composer stays where it was.
        .frame(height: ProjectFirstGroup.height + ProjectFirstLineView.height + 8)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("newTask.quickBlock")
    }
}

/// A row of chips under the composer, its caption first ("Recent", "Start with", "Try"). Only
/// chips that fit whole are shown: three, else two, else one.
struct ProjectFirstChips: View {
    struct Chip: Identifiable, Equatable {
        let id: String
        let title: String
        let icon: String
        var on = false
    }

    let caption: String
    let chips: [Chip]
    let onTap: (Chip) -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(Array(chips.prefix(3)))
            row(Array(chips.prefix(2)))
            row(Array(chips.prefix(1)))
            row([])
        }
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("newTask.chips")
    }

    private func row(_ shown: [Chip]) -> some View {
        HStack(spacing: 8) {
            Text(caption).font(.footnote).foregroundStyle(.secondary).fixedSize()
            ForEach(shown) { chip in
                Button { onTap(chip) } label: {
                    HStack(spacing: 5) {
                        Image(systemName: chip.icon).font(Theme.Glyph.sm.font(.semibold)).accessibilityHidden(true)
                        Text(chip.title).font(.subheadline).lineLimit(1).fixedSize()
                    }
                    .foregroundStyle(chip.on ? Theme.tint : Color.primary)
                    .padding(.horizontal, 12).frame(height: 32)
                    .background(chip.on ? Theme.tintSoft : Color(.secondarySystemBackground), in: Capsule())
                    .overlay(Capsule().strokeBorder(chip.on ? Theme.tint.opacity(0.5) : Color(.separator), lineWidth: 1))
                    .walnutTouchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel(chip.title)
                .accessibilityAddTraits(chip.on ? [.isSelected] : [])
                .accessibilityIdentifier("newTask.chip")
            }
            Spacer(minLength: 0)
        }
    }
}

extension ProjectFirst {
    /// The project's icon in the group and its chip: a worktree source, a plugin source, its own
    /// folder, or the Inbox.
    static func icon(_ row: WalnutProjectSource?, project: String) -> String {
        guard !project.isEmpty else { return "tray" }
        switch kind(row) {
        case .git: return "arrow.triangle.branch"
        case .plugin: return "shippingbox"
        case .folder, .home: return "folder"
        }
    }
}
