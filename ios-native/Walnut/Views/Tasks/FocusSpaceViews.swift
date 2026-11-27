import SwiftUI

// The Tasks board's focus space controls (experiment `focus_workspace`, `FocusSpacesStore`):
// the toolbar's Focus menu and the one-line banner over the board while a focus is on.

/// The toolbar's Focus menu. Out of a focus: one row per saved space, each with how long to stay.
/// In one: its name, Leave focus, and Switch to the other spaces. With no space yet, one line
/// saying where to make one (spaces are made on the web or the Mac).
struct FocusSpaceMenu: View {
    @Environment(\.leadingDrawer) private var drawer
    private var store: FocusSpacesStore { FocusSpacesStore.shared }

    var body: some View {
        let active = store.active
        let spaces = store.spaces
        Menu {
            if let active {
                Section(active.name) {
                    Button(role: .destructive) {
                        leave()
                    } label: {
                        Label("Leave focus", systemImage: "xmark.circle")
                    }
                    .accessibilityIdentifier("tasks.focus.leave")
                }
                let others = spaces.filter { $0.id != active.spaceId }
                if !others.isEmpty {
                    Menu("Switch to") {
                        ForEach(others) { space in
                            lengths(for: space, title: space.name)
                        }
                    }
                }
            } else if spaces.isEmpty {
                Button("Make a space on the web or Mac") {}
                    .disabled(true)
            } else {
                ForEach(spaces) { space in
                    lengths(for: space, title: "Enter \(space.name)")
                }
            }
        } label: {
            // While an enter is on its way the symbol says so: the menu has closed, nothing else moved yet.
            if store.entering {
                ProgressView().frame(width: 28, height: 28)
            } else {
                FocusSpaceGlyph(on: active != nil)
            }
        }
        // "Focus space", never bare "Focus": the board's pin tier chip is called Focus too.
        .accessibilityLabel("Focus space")
        .accessibilityValue(active?.name ?? "Off")
        .accessibilityIdentifier("tasks.focus")
    }

    /// One space's row: a submenu of how long to stay in it.
    private func lengths(for space: FocusSpace, title: String) -> some View {
        Menu(title) {
            Section("For") {
                ForEach(FocusSpaceLength.allCases) { length in
                    Button(length.title) { enter(space, for: length) }
                }
            }
        }
    }

    private func enter(_ space: FocusSpace, for length: FocusSpaceLength) {
        guard drawer?.suppressTaps != true else { return }
        let until = length.until(from: Date())
        Task { await store.enter(spaceId: space.id, until: until) }
    }

    private func leave() {
        guard drawer?.suppressTaps != true else { return }
        Task { await store.leave() }
    }
}

/// The menu's symbol: the outlined scope out of a focus, a filled disc with it while in one.
private struct FocusSpaceGlyph: View {
    let on: Bool

    var body: some View {
        Image(systemName: "scope")
            .font(.body.weight(on ? .semibold : .regular))
            .foregroundStyle(on ? Theme.onTint : Theme.tint)
            .frame(width: 28, height: 28)
            .background(Circle().fill(on ? Theme.accent : Color.clear))
    }
}

/// "Deep work · until 3:40 PM · 12 waiting outside", with Leave: the board's first row while a
/// focus is on. Drawn at `TasksChromeMetrics.focusBanner` height by the caller. Its X hides the
/// banner for this focus (the caller keeps `closeKey`); the focus stays on, Leave ends it.
struct FocusSpaceBanner: View {
    @Environment(TasksStore.self) private var tasks
    @Environment(\.leadingDrawer) private var drawer
    @Environment(\.colorScheme) private var colorScheme
    let focus: ActiveFocusSpace
    let onClose: () -> Void

    /// One focus: a new one (or the same space entered again) shows its banner again.
    static func closeKey(_ focus: ActiveFocusSpace) -> String { "\(focus.spaceId ?? focus.name)|\(focus.since)" }

    /// One whole line: the name, then `detail`, neither cut (ViewThatFits picks one that fits).
    private func bannerLine(_ detail: String) -> some View {
        HStack(spacing: 0) {
            Text(focus.name).fontWeight(.semibold)
            Text(" · " + detail)
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
    }

    /// The name cut at its tail, then `detail` whole. The name asks for only a few points as its
    /// ideal width, so ViewThatFits takes this line whenever `detail` itself fits (a cut name's
    /// ideal width is otherwise the whole name, and the line would never count as fitting).
    private func cutNameLine(_ detail: String) -> some View {
        HStack(spacing: 0) {
            Text(focus.name)
                .fontWeight(.semibold)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(minWidth: 24, idealWidth: 24, maxWidth: .infinity, alignment: .leading)
                .layoutPriority(-1)
            Text(" · " + detail)
                .lineLimit(1)
                .fixedSize()
        }
    }

    /// The banner's words, in one place so they are tested alone.
    static func line(name: String, until: Date?, outside: Int) -> String {
        ([name] + [detail(until: until, outside: outside)]).joined(separator: " · ")
    }

    /// The part after the name ("until 3:40 PM · 12 waiting outside").
    static func detail(until: Date?, outside: Int) -> String {
        var parts: [String] = []
        if let until { parts.append("until \(until.formatted(date: .omitted, time: .shortened))") }
        parts.append(outside == 0 ? "nothing waiting outside" : "\(outside) waiting outside")
        return parts.joined(separator: " · ")
    }

    /// The same, short, for a narrow row or large text ("12 outside · until 3:40 PM").
    static func shortDetail(until: Date?, outside: Int) -> String {
        var parts = [outside == 0 ? "none outside" : "\(outside) outside"]
        if let until { parts.append("until \(until.formatted(date: .omitted, time: .shortened))") }
        return parts.joined(separator: " · ")
    }

    /// The shortest: only the count, which the banner never drops.
    static func countOnly(outside: Int) -> String {
        outside == 0 ? "none outside" : "\(outside) outside"
    }

    var body: some View {
        let text = Self.line(name: focus.name, until: focus.untilDate, outside: tasks.focusSpaceOutsideCount)
        HStack(spacing: 8) {
            Image(systemName: "scope")
                .foregroundStyle(Theme.tint)
                .accessibilityHidden(true)
            // The longest line that fits: the whole detail, then a short one, then the name cut to
            // keep the count and the until time, then the name cut to keep the count, which always
            // shows. 2026-11-23 QA: in the board's drawer the short line did not fit beside Leave,
            // so the banner fell to the count alone and the until time was gone.
            let outside = tasks.focusSpaceOutsideCount
            ViewThatFits(in: .horizontal) {
                bannerLine(Self.detail(until: focus.untilDate, outside: outside))
                bannerLine(Self.shortDetail(until: focus.untilDate, outside: outside))
                if focus.untilDate != nil {
                    cutNameLine(Self.shortDetail(until: focus.untilDate, outside: outside))
                }
                cutNameLine(Self.countOnly(outside: outside))
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(text)
            .accessibilityIdentifier("tasks.focus.banner.text")
            Spacer(minLength: 4)
            // A styled button: inside a List row only the button takes the tap, not the whole
            // row. The family's quiet tool, small: it draws 28pt and keeps a 44pt touch.
            Button("Leave") {
                guard drawer?.suppressTaps != true else { return }
                Task { await FocusSpacesStore.shared.leave() }
            }
            .buttonStyle(.walnut(.tool, size: .small))
            .accessibilityIdentifier("tasks.focus.banner.leave")
            NoticeCloseButton("tasks.focus.banner.close", label: "Hide: the focus stays on") {
                guard drawer?.suppressTaps != true else { return }
                onClose()
            }
        }
        .font(.footnote)
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // Tinted glass reads on a light board at 12 %; a dark one needs more to be seen.
        .background(Theme.tint.opacity(colorScheme == .dark ? 0.24 : 0.12))
        .modifier(BannerTypeCap(text: text))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tasks.focus.banner")
    }
}
