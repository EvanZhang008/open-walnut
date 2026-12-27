import Foundation

/// A project's launch defaults on the phone's new-session draft: the engine, model and permission
/// mode a new task of the project starts on when the draft picks none (server
/// `src/core/sessions/project-launch-defaults.ts`, web `utils/launch-source.ts`).
///
///   the draft's own pick  >  the project's default  >  the global default
///
/// The server applies the project's values to a launch that names none, so a pill the user did
/// not touch sends nothing and shows what the server will use; a pick is the task's own and is
/// sent (the permission mode: `DraftPermission`). A project engine that issues its own session ids (Codex, any ACP engine) runs too: the
/// page launches with `WalnutAPI.launchSession` and waits for the task's session (`awaitSession`).
struct DraftLaunchDefaults: Equatable {
    let project: String
    /// nil = the global default engine.
    let engine: String?
    /// A model of `engine`; never without it.
    let model: String?
    let mode: NewSessionSheet.PermissionMode?
    /// The project's engine, given way to Claude Code where the draft launches (`running`).
    var yieldedEngine: String? = nil

    init?(project: String, metadata: WalnutProjectSource.LaunchDefaults?) {
        let engine = metadata?.defaultEngine.flatMap { $0.isEmpty ? nil : $0 }
        let mode = metadata?.defaultMode.flatMap(NewSessionSheet.PermissionMode.init(rawValue:))
        guard engine != nil || mode != nil else { return nil }
        self.project = project
        self.engine = engine
        self.model = engine == nil ? nil : metadata?.defaultModel.flatMap { $0.isEmpty || $0 == "default" ? nil : $0 }
        self.mode = mode
    }

    init(project: String, engine: String?, model: String?, mode: NewSessionSheet.PermissionMode?) {
        self.project = project
        self.engine = engine
        self.model = engine == nil ? nil : model
        self.mode = mode
    }

    /// These defaults as the server applies them to this start (`answer`, nil while not known). The
    /// project's mode is the server's: the list here may be older than it. Its engine runs only on a
    /// computer that has it (agents/default-engine.ts); where it does not, it and its model give way
    /// to Claude Code, and the line says so. A model picked here names Claude Code itself
    /// (`modelTouched`), so that answer says nothing of the project's engine.
    func running(_ answer: EngineLaunchMode?, modelTouched: Bool = false) -> DraftLaunchDefaults {
        guard let answer else { return self }
        let mode = answer.source == "project" ? NewSessionSheet.PermissionMode(rawValue: answer.mode) : nil
        let yields = !modelTouched && otherEngine != nil && answer.engine == "claude"
        var out = DraftLaunchDefaults(project: project, engine: yields ? nil : engine, model: yields ? nil : model, mode: mode)
        out.yieldedEngine = yields ? otherEngine : nil
        return out
    }

    /// The project's engine is another than Claude Code (its own model list, its own modes).
    var otherEngine: String? { engine.flatMap { $0 == "claude" ? nil : $0 } }

    /// The model the draft's pill shows before a pick: the project's.
    var shownModel: String? { model }

    /// The engine's name for the draft's line ("Codex").
    static func engineName(_ id: String) -> String {
        switch id {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "antigravity": return "Antigravity"
        case "opencode": return "OpenCode"
        case "pi": return "Pi"
        case "gemini": return "Gemini"
        case "goose": return "Goose"
        case "dsh": return "DeepSeek Harness"
        case "custom": return "Custom (ACP)"
        default: return id.prefix(1).uppercased() + id.dropFirst()
        }
    }

    /// The draft's one line about them, or nil when every value they set was picked over.
    /// "New tasks in Walnut start in Accept Edits with Sonnet (project defaults)."
    /// "New tasks in Walnut start on Codex with gpt-5.5 (project defaults)."
    func line(modeTouched: Bool, modelTouched: Bool, answer: EngineLaunchMode? = nil) -> String? {
        var parts: [String] = []
        if !modelTouched, let other = otherEngine { parts.append("on \(Self.engineName(other))") }
        // In the pill's words, and left out while the pill claims none.
        let permission = DraftPermission(project: mode, server: answer, engine: modelTouched ? "claude" : engine ?? "claude")
        if !modeTouched, mode != nil, let label = permission.label { parts.append("in \(label)") }
        if !modelTouched, let shown = shownModel { parts.append("with \(NewSessionChatView.modelLabel(shown))") }
        let start = parts.isEmpty ? nil : "New tasks in \(project) start \(parts.joined(separator: " ")) (project defaults)."
        guard let yielded = yieldedEngine, !modelTouched else { return start }
        let note = "\(Self.engineName(yielded)), the default engine of \(project), is not available on this computer now, so a session here starts Claude Code."
        return start.map { "\($0) \(note)" } ?? note
    }

    /// What the create call sends for the engine and model pair. Untouched: nothing when the
    /// project sets an engine (the server applies its pair), else the pill's model as always.
    /// Touched: the pick, with Claude Code named when the project sets an engine, or the server
    /// would read the silence (or "Default") as no pick and apply the project's pair.
    /// The project's engine gave way: Claude Code is named, so the start runs what the draft shows
    /// even when that computer's answer has changed since.
    static func wirePair(picked: String?, touched: Bool, defaults: DraftLaunchDefaults?) -> (model: String?, namesClaude: Bool) {
        if defaults?.yieldedEngine != nil { return (picked, true) }
        let projectPair = defaults?.engine != nil
        guard touched, !keepsProjectPair(picked: picked, defaults: defaults) else { return (projectPair ? nil : picked, false) }
        return (picked, projectPair)
    }

    /// The pick is the project's own model again (or its engine's default when it sets none):
    /// still the project's pair, on the project's engine, not a pick of Claude Code's.
    static func keepsProjectPair(picked: String?, defaults: DraftLaunchDefaults?) -> Bool {
        guard let defaults, defaults.engine != nil else { return false }
        return picked == defaults.shownModel
    }
}

extension DraftLaunchDefaults {
    /// The session of a launch answered without an id (`WalnutAPI.launchSession`: the project's
    /// engine issues its own ids): the task's newest session the list did not hold before the
    /// launch, once the store sees it. nil when it has not appeared within `timeout`, or once
    /// `stop` answers true (the page that waits was left).
    @MainActor
    static func awaitSession(
        taskId: String, excluding known: Set<String>, in tasks: TasksStore,
        timeout: Duration = .seconds(60), every interval: Duration = .milliseconds(1500),
        stop: @MainActor () -> Bool = { false }
    ) async -> WalnutSession? {
        let deadline = ContinuousClock.now + timeout
        while true {
            if stop() { return nil }
            await tasks.loadSessions()
            if let found = newSession(of: taskId, excluding: known, in: tasks.sessions) { return found }
            if Task.isCancelled || stop() || ContinuousClock.now + interval > deadline { return nil }
            try? await Task.sleep(for: interval)
        }
    }

    /// The pure half of `awaitSession`: the newest session of `taskId` not in `known`.
    static func newSession(of taskId: String, excluding known: Set<String>, in sessions: [WalnutSession]) -> WalnutSession? {
        sessions.filter { $0.taskId == taskId && !known.contains($0.id) }.max { $0.startedAt < $1.startedAt }
    }
}
