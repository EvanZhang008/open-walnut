import Foundation

// The new-session draft's model and mode menus (`NewSessionChatView.launchPills` and the new-task
// sheet's extras): static, so the tests read them without a page.
extension NewSessionChatView {
    /// Aliases the launch route accepts (`resolveModelSwitchValue`). A draft has
    /// no session, so there is no live per-host catalog to read: these are the
    /// stable ids, and the live catalog takes over in the session's own pill.
    static let launchModels: [(String, String)] = [
        ("opus", "Opus"),
        ("sonnet", "Sonnet"),
        ("haiku", "Haiku"),
    ]

    /// The model pill's words: the picked alias, a project's model by its id, or "Default
    /// model" for none.
    static func modelLabel(_ model: String?) -> String {
        guard let model else { return "Default model" }
        return launchModels.first { $0.0 == model }?.1 ?? model
    }

    /// The draft's menus never go stale (they are rebuilt from two @State values,
    /// and a pick lands synchronously), so one fixed token serves every one.
    private static let draftMenuToken = ComposerControlsModel.MenuToken(generation: 0, version: 0)

    /// Default, then the stable aliases; the current pick checked. Default is the
    /// empty id (`pick` maps it back to nil, which sends no model). A second section is the
    /// effort (the sheet's Effort column, as on a live session's pill): Default (empty, no
    /// --effort), then every level Claude Code takes.
    static func modelMenu(selected: String?, effort: String? = nil) -> PillMenu {
        let items = [PillMenu.Item(
            title: "Default", choice: .model(""), checked: selected == nil,
            accessibilityID: "newSessionChat.model.default"
        )] + launchModels.map { id, label in
            PillMenu.Item(
                title: label, choice: .model(id), checked: selected == id,
                accessibilityID: "newSessionChat.model.\(id)"
            )
        } + (selected.map { id in launchModels.contains { $0.0 == id } ? [] : [PillMenu.Item(
            // A project's model the stable aliases do not name stays listed and checked.
            title: id, choice: .model(id), checked: true,
            accessibilityID: "newSessionChat.model.\(id)"
        )] } ?? [])
        let current = items.first(where: \.checked)?.title
        let efforts = [PillMenu.Item(
            title: "Default", choice: .effort(""), checked: effort == nil,
            accessibilityID: "newSessionChat.effort.default"
        )] + ComposerControlsModel.defaultEffortLevels.map { level in
            PillMenu.Item(
                title: ComposerControlsModel.effortLabel(level), choice: .effort(level), checked: effort == level,
                accessibilityID: "newSessionChat.effort.\(level)"
            )
        }
        let effortHeading = ComposerControlsModel.heading("Effort", current: effort.map(ComposerControlsModel.effortLabel))
        return PillMenu(sections: [
            .init(title: ComposerControlsModel.heading("Model", current: current), items: items),
            .init(title: effortHeading, items: efforts),
        ], token: draftMenuToken)
    }

    /// The engine's permission modes, the current one checked, headed like the live
    /// composer's mode menu ("Mode: Bypass").
    static func modeMenu(_ permission: DraftPermission) -> PillMenu {
        let items = DraftPermission.choices(permission.engine).map { m in
            PillMenu.Item(
                title: DraftPermission.label(m, engine: permission.engine), choice: .mode(m.rawValue),
                // Codex's read-only is no choice of this menu: nothing is checked then.
                checked: DraftPermission.label(m, engine: permission.engine) == permission.label,
                accessibilityID: "newSessionChat.mode.\(m.rawValue)"
            )
        }
        return PillMenu(sections: [.init(title: ComposerControlsModel.heading("Mode", current: permission.label), items: items)],
                        token: draftMenuToken)
    }
}
