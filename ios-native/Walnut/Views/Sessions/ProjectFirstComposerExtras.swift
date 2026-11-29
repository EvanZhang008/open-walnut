import SwiftUI

/// Under the new-task sheet's composer (experiment `project_first_start`, v6): the model pill,
/// "Permissions: <mode>" (its prefix says what it is: in Auto mode the composer still says "Auto"
/// once, which the design review accepted, and it cannot be read as Where's Auto), More (Task
/// source, only in a project that syncs), all three left aligned, then the chips: the recent
/// projects (a new user: projects to start with), or in Quick chat two things to try. The
/// owner (`NewSessionChatView`) keeps every value; this only draws them and reports the taps.
struct ProjectFirstComposerExtras: View {
    let chat: Bool
    let pillState: ComposerControlsModel.PillState
    let modelText: String
    let modelMenu: PillMenu
    let modelAccessibility: String
    let modeLabel: String
    let modeMenu: PillMenu
    let onPick: (PillMenu.Choice) -> Void
    /// The outside service the project syncs to; nil = no More.
    let serviceName: String?
    @Binding var syncLocal: Bool
    let busy: Bool
    let recentCaption: String
    let projects: [ProjectFirstChips.Chip]
    let onProject: (String) -> Void
    let onTry: (String) -> Void

    /// Quick chat's two starters and the words each puts in the composer.
    static let tries: [(chip: ProjectFirstChips.Chip, words: String)] = [
        (.init(id: "find", title: "Find a task", icon: "magnifyingglass"), "Find the task about "),
        (.init(id: "plan", title: "Plan my day", icon: "calendar"), "Plan my day"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            strip
            if chat {
                ProjectFirstChips(caption: "Try", chips: Self.tries.map(\.chip)) { chip in
                    if let words = Self.tries.first(where: { $0.chip.id == chip.id })?.words { onTry(words) }
                }
            } else {
                ProjectFirstChips(caption: recentCaption, chips: projects) { onProject($0.id) }
            }
        }
    }

    private var strip: some View {
        HStack(spacing: 8) {
            PillChip(
                text: modelText, glyph: .chevron, state: pillState, wraps: false, rawID: false,
                menu: modelMenu, menuID: "launchModel",
                accessibilityID: "newSessionChat.modelPill",
                accessibilityLabel: modelAccessibility,
                onSelect: { choice, _ in onPick(choice) },
                onPresentedChange: { _, _ in },
                sheetTitle: ComposerModelPill.sheetTitle
            )
            PillChip(
                text: "Permissions: \(modeLabel)", glyph: .chevron, state: pillState, wraps: false, rawID: false,
                menu: modeMenu, menuID: "launchMode",
                accessibilityID: "newSessionChat.modePill",
                accessibilityLabel: "Permission mode: \(modeLabel)",
                onSelect: { choice, _ in onPick(choice) },
                onPresentedChange: { _, _ in }
            )
            .layoutPriority(1)
            if let serviceName {
                more(serviceName)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
    }

    private func more(_ name: String) -> some View {
        Menu {
            Section("Task source") {
                Button { syncLocal = true } label: {
                    if syncLocal { Label("Walnut", systemImage: "checkmark") } else { Text("Walnut") }
                }
                Button { syncLocal = false } label: {
                    if !syncLocal { Label(name, systemImage: "checkmark") } else { Text(name) }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(syncLocal ? "More" : "More · \(name)").font(.caption.weight(.medium)).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(Theme.Glyph.xs.font(.semibold))
            }
            .foregroundStyle(Color(uiColor: ComposerPillInk.enabled))
            // The composer row's key, drawn by the one helper (round, with its 44 pt touch).
            .walnutPickerKey(active: !syncLocal)
        }
        .walnutMenuTouch()
        .disabled(busy)
        .accessibilityIdentifier("newTask.more")
        .accessibilityLabel(syncLocal ? "More. Task source: Walnut" : "More. Task source: \(name)")
    }
}
