import SwiftUI

// The new-task sheet's parts (experiment `project_first_start`): two square mode tiles, the one
// line over the Where block (`ProjectFirstWhereBlock`), the Quick chat block that takes the
// block's place, and a row of chips (Quick chat's Try, a new user's Start with). Each part has a
// fixed height, so switching mode, project, host or folder never moves the composer.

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

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        HStack(spacing: 12) {
            tile(.task, title: "Start task", line: "A coding session")
            tile(.chat, title: "Quick chat", line: "Ask Walnut, no task")
        }
        // At the accessibility sizes the tiles grow with their words, which wrap, never cut to
        // "Start…" (UI audit, 2026-12-02); the page scrolls there.
        .frame(minHeight: Self.height, maxHeight: dynamicTypeSize.isAccessibilitySize ? nil : Self.height)
        .fixedSize(horizontal: false, vertical: dynamicTypeSize.isAccessibilitySize)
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
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
                    .multilineTextAlignment(.center)
                    // A word too wide for the tile shrinks a little rather than break in two.
                    .minimumScaleFactor(dynamicTypeSize.isAccessibilitySize ? 0.7 : 1)
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 4 : 1)
                    .multilineTextAlignment(.center)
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

/// The line over the Where block: one fixed 46 pt slot, words then at most two actions.
struct ProjectFirstLineView: View {
    let line: ProjectFirstDraft.Line?
    let onAction: (ProjectFirstDraft.LineAction) -> Void

    static let height: CGFloat = 46

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let line {
                content(line)
            }
        }
        // Fixed on the composer, so no line moves it; at the accessibility sizes, on the scrolling
        // page, as tall as its words, which ran under the Where field at 46 pt (review 2026-12-02).
        .frame(maxWidth: .infinity, minHeight: Self.height,
               maxHeight: dynamicTypeSize.isAccessibilitySize ? nil : Self.height, alignment: .topLeading)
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

/// Quick chat, in the Where block's place on the composer: the Walnut icon, what it does, left
/// aligned, no frame.
struct ProjectFirstQuickBlock: View {
    /// Its side margins: the composer's; none on the page, which has its own.
    var inset: CGFloat = Theme.Space.xl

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
        .padding(.horizontal, inset)
        // The Where block's height: the composer stays where it was.
        .frame(minHeight: ProjectFirstWhereBlock.height)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("newTask.quickBlock")
    }
}

/// A row of chips on the sheet's page, its caption first ("Start with", "Try"). Only chips that
/// fit whole are shown: three, else two, else one.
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
