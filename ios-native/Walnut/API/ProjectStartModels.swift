import Foundation

// MARK: - Start a new task from a project (experiment `project_first_start`)
//
// A project can say where its code comes from: a workspace provider (a git worktree, or a plugin
// workspace provider with a list of packages), the folder on its host the workspace is made from,
// and the provider's input values used by default. `GET /v1/projects` carries it per row as
// `start_source` (server `src/core/workspaces/project-source.ts`), and a start from the project
// (`POST /v1/sessions` with `fromProject: true`) makes a fresh isolated workspace from it. Every
// field decodes tolerantly: an older server sends no `start_source`, and a value of another shape
// reads as unset instead of failing the project list.

/// The id of the experiment that puts the new-task sheet's project and Where first.
let projectFirstStartFlag = "project_first_start"

/// `start_source` of one project row: where a new task of it gets its code.
struct ProjectStartSource: Codable, Equatable {
    /// "auto" (the provider that claims the folder) or a provider id ("git-worktree", a plugin's).
    let provider: String
    /// The provider's display name; nil for "auto" or a provider this server does not know.
    var providerName: String? = nil
    /// The folder the workspace is made from, on `host`.
    let anchor: String
    /// "__local__" or a hosts key.
    let host: String
    var hostLabel: String? = nil
    /// The provider's default input values; an array-of-string field holds the favourites.
    var inputs: [String: JSONValue] = [:]
    /// Per array field: favourites first, then values used before, most used first.
    var suggestions: [String: [String]] = [:]
    /// The provider's input schema when the server knows it.
    var inputSchema: JSONValue? = nil

    /// The server's spelling of "the machine Walnut runs on".
    static let localHost = "__local__"
    static let autoProvider = "auto"
    static let gitProvider = "git-worktree"

    init(provider: String, providerName: String? = nil, anchor: String, host: String,
         hostLabel: String? = nil, inputs: [String: JSONValue] = [:],
         suggestions: [String: [String]] = [:], inputSchema: JSONValue? = nil) {
        self.provider = provider
        self.providerName = providerName
        self.anchor = anchor
        self.host = host
        self.hostLabel = hostLabel
        self.inputs = inputs
        self.suggestions = suggestions
        self.inputSchema = inputSchema
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.decode(String.self, forKey: .provider)
        anchor = try c.decode(String.self, forKey: .anchor)
        let rawHost: String? = try? c.decodeIfPresent(String.self, forKey: .host)
        host = rawHost.flatMap { $0.isEmpty ? nil : $0 } ?? Self.localHost
        providerName = try? c.decodeIfPresent(String.self, forKey: .providerName)
        hostLabel = try? c.decodeIfPresent(String.self, forKey: .hostLabel)
        let rawInputs: JSONValue? = try? c.decodeIfPresent(JSONValue.self, forKey: .inputs)
        inputs = rawInputs?.objectValue ?? [:]
        let rawSuggestions: JSONValue? = try? c.decodeIfPresent(JSONValue.self, forKey: .suggestions)
        suggestions = (rawSuggestions?.objectValue ?? [:]).compactMapValues { Self.strings($0) }
        inputSchema = try? c.decodeIfPresent(JSONValue.self, forKey: .inputSchema)
    }

    private enum CodingKeys: String, CodingKey {
        case provider, anchor, host, inputs, suggestions
        case providerName = "provider_name"
        case hostLabel = "host_label"
        case inputSchema = "input_schema"
    }

    /// The app's host alias for this source's host: "" is the primary box.
    var hostAlias: String { host == Self.localHost || host == "local" ? "" : host }

    /// A git worktree start (the legacy "auto" source is the git checkout it claims).
    var isGit: Bool { provider == Self.gitProvider || provider == Self.autoProvider }

    /// An array of strings, or nil for any other value.
    static func strings(_ value: JSONValue) -> [String]? {
        guard let items = value.arrayValue else { return nil }
        let out = items.compactMap { $0.stringValue?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return out.count == items.count ? out : nil
    }

    /// One array-of-string input (the packages a plugin workspace is made of).
    struct ListField: Equatable, Identifiable {
        let name: String
        let title: String
        /// The values ticked on every start.
        let favourites: [String]
        var id: String { name }
    }

    /// Every array-of-string input, in name order: a field the schema types as an array, one whose
    /// default value is an array of strings, or one the server suggests values for.
    var listFields: [ListField] {
        let schemaFields = inputSchema?.objectValue?["properties"]?.objectValue ?? [:]
        var names = Set<String>()
        for (name, field) in schemaFields where field.objectValue?["type"]?.stringValue == "array" { names.insert(name) }
        for (name, value) in inputs where Self.strings(value) != nil { names.insert(name) }
        for name in suggestions.keys { names.insert(name) }
        return names.sorted().map { name in
            let title = schemaFields[name]?.objectValue?["title"]?.nonEmptyString ?? Self.title(of: name)
            return ListField(name: name, title: title, favourites: inputs[name].flatMap(Self.strings) ?? [])
        }
    }

    /// "packages" → "Packages", "base_branch" → "Base branch".
    static func title(of name: String) -> String {
        let spaced = name.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
        return spaced.prefix(1).uppercased() + spaced.dropFirst()
    }
}

/// The start from a project's code source the sheet sends: the project, the host it runs on and
/// the list values ticked now.
struct ProjectStartPick: Equatable {
    let project: String
    let source: ProjectStartSource
    /// The app's host alias the start runs on ("" = the primary box).
    var host: String
    /// Per list field, the values ticked now.
    var values: [String: [String]]

    init(project: String, source: ProjectStartSource, host: String? = nil, values: [String: [String]]? = nil) {
        self.project = project
        self.source = source
        self.host = host ?? source.hostAlias
        self.values = values ?? Dictionary(uniqueKeysWithValues: source.listFields.map { ($0.name, $0.favourites) })
    }

    /// `host` on the wire: always named, so the start runs where the sheet says even when the
    /// project's default host changed meanwhile; the primary box is the server's "__local__".
    var wireHost: String { host.isEmpty ? ProjectStartSource.localHost : host }

    /// `workspaceInputs` on the wire: the source's inputs with each list field as ticked now, or nil
    /// when there are none (an "auto" source), so the field stays off the wire.
    var wireInputs: [String: JSONValue]? {
        var out = source.inputs
        for (name, picked) in values { out[name] = .array(picked.map(JSONValue.string)) }
        return out.isEmpty ? nil : out
    }
}

/// What the page does with a launch's answer.
enum LaunchAnswerStep: Equatable {
    /// The answer names the session: open its conversation now.
    case openSession(String)
    /// No session yet: wait for the task's session. `preparing`: a fresh workspace is being made
    /// first (a start from a project), so the page says "Preparing workspace…".
    case awaitSession(taskId: String, preparing: Bool)
    /// The host refused to make the start's workspace: no session will come. The task exists and
    /// shows the error with Retry, so the page hands over to it at once.
    case workspaceFailed(taskId: String, message: String)

    static func of(_ answer: SessionLaunched) -> LaunchAnswerStep {
        if let id = answer.sessionId, !id.isEmpty { return .openSession(id) }
        if let error = answer.workspaceError { return .workspaceFailed(taskId: answer.taskId, message: error) }
        return .awaitSession(taskId: answer.taskId, preparing: answer.preparing == true)
    }
}

extension WalnutAPI {
    /// A start from a project's code source (`POST /sessions { fromProject, project, host,
    /// workspaceInputs }`): the server takes the folder and the workspace from the source. `cwd`
    /// carries the source's folder, which the server ignores once `fromProject` is set.
    func launchFromProject(
        _ pick: ProjectStartPick, message: String, mode: String?, model: String?, effort: String?,
        syncToProject: Bool, namesClaude: Bool
    ) async throws -> SessionLaunched {
        var body = Self.createSessionBody(
            cwd: pick.source.anchor, host: nil, message: message, taskId: nil, mode: mode, model: model,
            effort: effort, project: pick.project, syncToProject: syncToProject, namesClaude: namesClaude
        )
        body.startFrom(pick)
        body.sessionIdOptional = true
        return try await send("POST", "/sessions", body: body, timeout: 60)
    }

    /// The sheet's Quick chat: an ask of Walnut with its first message (`POST /sessions
    /// { walnutAgent, message, model?, mode? }`), no task of the user's and no folder.
    func launchQuickChat(message: String, model: String?, mode: String?) async throws -> SessionCreated {
        try await send("POST", "/sessions", body: Self.quickChatBody(message: message, model: model, mode: mode), timeout: 60)
    }

    struct QuickChatBody: Encodable, Equatable {
        let walnutAgent: Bool
        let message: String
        let model: String?
        let mode: String?
    }

    static func quickChatBody(message: String, model: String?, mode: String?) -> QuickChatBody {
        QuickChatBody(walnutAgent: true, message: message,
                      model: (model?.isEmpty ?? true) || model == "default" ? nil : model, mode: mode)
    }
}

extension WalnutAPI.CreateSessionBody {
    /// Make this body a start from `pick`'s project: the host is always named, the primary box as
    /// "__local__", and the ticked list values ride as `workspaceInputs`.
    mutating func startFrom(_ pick: ProjectStartPick) {
        fromProject = true
        project = pick.project
        cwd = pick.source.anchor
        host = pick.wireHost
        workspaceInputs = pick.wireInputs
    }
}
