import SwiftUI

/// The engine and permission mode a start runs in when it names no mode, as the server works them out
/// for that start (`GET /api/v1/sessions/launch-mode`, from the picks the start itself makes).
struct EngineLaunchMode: Decodable, Equatable {
    var engine = "claude"
    let mode: String
    /// Codex's own preset; two of them share the mode "default".
    var preset: String?
    var source: String?
    /// The engine's settings on that host could not be read: the mode is a guess, never shown.
    var degraded: Bool?
}

/// The permission of a new session's draft: what its pill says is what the start runs in, and what
/// the person picked is what the start is sent.
///
///   the draft's own pick  >  the project's default  >  what the server starts that engine in
///
/// The last one used to be a guess ("Bypass"), and a pick of Bypass was not sent, so a draft that
/// said Bypass started in Auto or in a mode that asks (2026-12-27).
struct DraftPermission: Equatable {
    typealias Mode = NewSessionSheet.PermissionMode

    var picked: Mode?
    var project: Mode?
    /// nil = being read, or could not be: nothing is claimed.
    var server: EngineLaunchMode?
    /// The engine this start runs on.
    var engine = "claude"

    /// The server's answer when it is one to show: read whole, about this engine, and a mode someone
    /// set. One the engine decides by itself (a policy file, an unknown version) is not known here.
    private var known: EngineLaunchMode? {
        server.flatMap { $0.degraded != true && $0.source != "engine" && $0.engine == engine ? $0 : nil }
    }

    /// The project's mode. Until the server answers, whether its other engine runs there is not known,
    /// and the same mode means another thing on Claude Code.
    private var projects: Mode? { server != nil || engine == "claude" ? project : nil }

    /// The mode it starts in, nil when not known.
    var mode: Mode? {
        guard let mode = picked ?? projects ?? known.flatMap({ Mode(rawValue: $0.mode) }) else { return nil }
        return Self.on(engine, mode)
    }

    /// What the create call sends as `mode`: the pick, whatever it is; else nothing, and the server
    /// applies the project's mode or the engine's own.
    var wire: String? { picked?.rawValue }

    /// The mode in this engine's own words, as its running session's pill says it.
    var label: String? {
        guard let mode else { return nil }
        if picked == nil, projects == nil, known?.preset == "read-only" { return Self.readOnly }
        return Self.label(mode, engine: engine)
    }

    /// The modes a start on this engine tells apart.
    static func choices(_ engine: String) -> [Mode] {
        switch engine {
        case "claude": return Mode.allCases
        case "codex": return [.plan, .default, .bypass]
        default: return [.default, .bypass]
        }
    }

    static func label(_ mode: Mode, engine: String) -> String {
        switch (engine, mode) {
        case ("codex", .default): return "Approve for me"
        case ("codex", .bypass): return "Full access"
        default: return mode.label
        }
    }

    /// Codex's read-only preset, which only the person's own Codex settings name.
    static let readOnly = "Ask for approval"

    /// What `mode` comes to on an engine without it: one that asks (server `codexPresetForSessionMode`).
    private static func on(_ engine: String, _ mode: Mode) -> Mode {
        choices(engine).contains(mode) ? mode : .default
    }
}

/// The start a draft would make, for the read of its permission: what the create call sends of it.
struct LaunchModeQuery: Hashable {
    /// "" = the primary computer.
    var host = ""
    var cwd = ""
    var project = ""
    var taskId: String?
    /// The create call's engine and model (`DraftLaunchDefaults.wirePair`): Auto's check does not
    /// run on every model.
    var model: String?
    var namesClaude = false
    var quickChat = false
    /// From the project's code source: the server names the folder.
    var fromProject = false

    var path: String {
        var items: [URLQueryItem] = []
        func add(_ name: String, _ value: String?) {
            if let value, !value.isEmpty { items.append(URLQueryItem(name: name, value: value)) }
        }
        // A project's start names the primary computer too: left out, it is the project's own.
        add("host", host.isEmpty && fromProject ? "__local__" : host)
        if cwd.hasPrefix("/") || cwd.hasPrefix("~") { add("cwd", cwd) }
        add("project", project)
        add("taskId", taskId)
        add("model", model)
        if namesClaude { add("engine", "claude") }
        if quickChat { add("walnutAgent", "true") }
        if fromProject { add("fromProject", "true") }
        return "/api/v1/sessions/launch-mode" + (items.isEmpty ? "" : "?" + WalnutAPI.queryString(items))
    }

    /// The same start on another model: the last answer stands until its own comes.
    func samePlace(as other: LaunchModeQuery) -> Bool {
        var mine = self
        (mine.model, mine.namesClaude) = (other.model, other.namesClaude)
        return mine == other
    }

    /// The last answers, shown while the next one is read; a read that fails clears its own.
    /// By server too: another one's settings are not this one's.
    @MainActor private static var seen: [String: EngineLaunchMode] = [:]
    @MainActor private var key: String { (AppConfig.serverURL?.absoluteString ?? "") + path }
    @MainActor var seen: EngineLaunchMode? { Self.seen[key] }

    /// The answer for this start, nil when the server did not give one.
    @MainActor func read(_ api: WalnutAPI) async -> EngineLaunchMode? {
        let key = key
        do {
            let answer: EngineLaunchMode = try await api.sendAbsolute(
                "GET", path, body: nil as [String: String]?, timeout: 10, retrySafe: true)
            Self.seen[key] = answer
        } catch {
            if !Task.isCancelled {
                // The settings may have changed since: an old answer is not what this start runs in.
                Self.seen[key] = nil
                AppLog.warn("session", "the start's permission mode could not be read", [
                    "host": host, "error": String(describing: error),
                ])
            }
        }
        return Self.seen[key]
    }
}

extension View {
    /// Keep `answer` what the server says the start `query` runs in; nil while it is not known.
    func readsLaunchMode(_ query: LaunchModeQuery, into answer: Binding<EngineLaunchMode?>) -> some View {
        modifier(LaunchModeReader(query: query, answer: answer))
    }
}

private struct LaunchModeReader: ViewModifier {
    let query: LaunchModeQuery
    @Binding var answer: EngineLaunchMode?
    @State private var shown: LaunchModeQuery?

    func body(content: Content) -> some View {
        content.task(id: query) {
            let first = shown == nil
            // Another place's answer is never shown.
            if let seen = query.seen { answer = seen } else if shown.map(query.samePlace) != true { answer = nil }
            shown = query
            // A path being typed is one read, not one a letter.
            if !first { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            let read = await query.read(WalnutAPI())
            if !Task.isCancelled { answer = read }
        }
    }
}
