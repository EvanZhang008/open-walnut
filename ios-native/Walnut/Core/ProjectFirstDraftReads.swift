import Foundation

// What the new-task sheet shows for a `ProjectFirstDraft`, and what Start sends. The words are the
// v6 spec's copy table, phone forms.

extension ProjectFirstDraft {
    /// The Where row's second line.
    enum WhereValue: Equatable {
        /// "✦ Auto · New worktree".
        case auto(kind: String)
        /// "⊘ No Package workspace": Auto cannot run on this host (words in body colour).
        case cannot(main: String)
        /// No project and no folder.
        case noProject
        /// A folder by name; `offHost`: it is on another host than Where's.
        case folder(name: String, offHost: Bool)
    }

    func whereValue(_ ctx: ProjectFirstContext) -> WhereValue {
        if let folder { return .folder(name: folder.name, offHost: folder.host != host) }
        switch ctx.availability(project, on: host) {
        case .noProject: return .noProject
        case .cannot(let main, _): return .cannot(main: main)
        case .ok: return .auto(kind: ProjectFirst.autoKind(ProjectFirst.kind(ctx.row(project))))
        }
    }

    /// The folder Where names is on another host than Where's own.
    var isOffHost: Bool { folder.map { $0.host != host } ?? false }

    // MARK: The line under the group

    enum LineAction: Equatable {
        case runOn(host: String, label: String)
        case pickFolder
        case backToAuto
        case useFresh(title: String)
        case keep
        case backTo(host: String, label: String)

        var title: String {
            switch self {
            case .runOn(_, let label): return "Run on \(label)"
            case .pickFolder: return "Pick a folder"
            case .backToAuto: return "Back to Auto"
            case .useFresh(let title): return title
            case .keep: return "Keep"
            case .backTo(_, let label): return "Back to \(label)"
            }
        }
    }

    struct Line: Equatable {
        enum Kind: Equatable { case offHost, cannot, lastUsed, firstTime, suggestion, moved }
        let kind: Kind
        /// The bold words in front ("Last used:").
        var lead: String? = nil
        let text: String
        /// A bordered button.
        var primary: LineAction? = nil
        /// A plain link (inline after the words for Last used).
        var secondary: LineAction? = nil

        /// The whole line as one sentence (VoiceOver, the UI test).
        var sentence: String { [lead, text].compactMap { $0 }.joined(separator: " ") }
    }

    /// The one line under the group, first match wins: a folder on another host, Auto that cannot
    /// run here, the note a project pick left, a folder that is a project's code, Auto moved to
    /// another host. nil: nothing to say.
    func line(_ ctx: ProjectFirstContext) -> Line? {
        let here = ctx.label(host)
        if let folder, folder.host != host {
            let other = ctx.label(folder.host)
            return Line(kind: .offHost, text: "This folder is on \(other), not on \(here).",
                        primary: .runOn(host: folder.host, label: other), secondary: .pickFolder)
        }
        let available = ctx.availability(project, on: host)
        let own = ProjectFirst.projectHost(ctx.row(project))
        if folder == nil, case .cannot(_, let reason) = available {
            let run: LineAction? = own != host && ctx.availability(project, on: own).isOK ? .runOn(host: own, label: ctx.label(own)) : nil
            return Line(kind: .cannot, text: reason, primary: run, secondary: .pickFolder)
        }
        if folder == nil, available.isOK, case .home = ProjectFirst.kind(ctx.row(project)), ctx.home(on: host) == nil {
            return Line(kind: .cannot, text: Self.homeUnknown(here), secondary: .pickFolder)
        }
        if let note, noteKey == placeKey {
            switch note {
            case .lastUsedFolder(_, let name, _, let ago):
                return Line(kind: .lastUsed, lead: "Last used:", text: "\(name), \(ago).", secondary: .backToAuto)
            case .lastUsedAuto(_, let label, let ago):
                return Line(kind: .lastUsed, lead: "Last used:", text: "Auto on \(label), \(ago).")
            case .firstTime(let name, let label):
                return Line(kind: .firstTime, lead: "First time with \(name):", text: "Auto on \(label), its usual host.")
            }
        }
        if let suggestion = suggestion(ctx) { return suggestion }
        if folder == nil, case .ok(true) = available {
            let text: String
            switch ProjectFirst.kind(ctx.row(project)) {
            case .git(let anchor): text = "Auto on \(here): a new worktree from \(anchor)."
            case .plugin(let makes, _): text = "Auto on \(here): a new \(makes) there."
            case .folder, .home: text = "Auto on \(here): its home folder."
            }
            return Line(kind: .moved, text: text, secondary: .backTo(host: own, label: ctx.label(own)))
        }
        return nil
    }

    /// After a folder picked by hand that is a project's code (the project has a code source):
    /// a fresh workspace instead? Never for a restored or kept folder.
    func suggestion(_ ctx: ProjectFirstContext) -> Line? {
        guard let folder, !restoredFolder, !kept.contains(folder.key),
              let found = ProjectFirst.detectProject(cwd: folder.cwd, host: folder.host, rows: Array(ctx.rows.values)),
              found.hasSource else { return nil }
        let name = AskProjectName.display(found.project)
        if !project.isEmpty, found.project.lowercased() != project.lowercased() {
            return Line(kind: .suggestion, text: "This folder is \(name)’s code. Switch to \(name) with a fresh workspace?",
                        primary: .useFresh(title: "Switch to \(name)"), secondary: .keep)
        }
        return Line(kind: .suggestion, text: "This folder is \(name)’s code. Use a fresh workspace instead?",
                    primary: .useFresh(title: "Use fresh workspace"), secondary: .keep)
    }

    // MARK: The Where sheet's Auto row

    struct AutoRow: Equatable {
        enum State: Equatable {
            case pickable(checked: Bool)
            case off
            case noProject
        }

        struct WayOut: Equatable {
            let host: String
            let title: String
            let subtitle: String
        }

        let title: String
        let subtitle: String
        let state: State
        /// The folder just picked is this project's code: Auto is what Walnut would pick.
        var recommended = false
        /// Cannot run here: Auto on the project's own host, one tap.
        var wayOut: WayOut? = nil
        /// A plugin source's list field, its values ticked under the row.
        var field: ProjectStartSource.ListField? = nil
        var options: [String] = []
        var ticked: [String] = []

        /// The list field whose values are ticked under the row, while Auto can be picked.
        var tickField: ProjectStartSource.ListField? {
            if case .pickable = state { return field }
            return nil
        }
    }

    func autoRow(_ ctx: ProjectFirstContext) -> AutoRow {
        let row = ctx.row(project)
        let kind = ProjectFirst.kind(row)
        let title = "Auto · \(ProjectFirst.autoKind(kind))"
        switch ctx.availability(project, on: host) {
        case .noProject:
            return AutoRow(title: "Auto", subtitle: "Pick a project first: Auto follows the project", state: .noProject)
        case .cannot(_, let reason):
            let own = ProjectFirst.projectHost(row)
            let way = own != host && ctx.availability(project, on: own).isOK
                ? AutoRow.WayOut(host: own, title: "Auto on \(ctx.label(own))", subtitle: "Runs this on \(ctx.label(own)) instead")
                : nil
            if case .plugin = kind {
                return AutoRow(title: title, subtitle: "\(ctx.label(host)) cannot make one.", state: .off, wayOut: way)
            }
            return AutoRow(title: title, subtitle: reason, state: .off, wayOut: way)
        case .ok(let moved):
            var out = AutoRow(title: title, subtitle: "", state: .pickable(checked: folder == nil),
                              recommended: suggestion(ctx) != nil)
            switch kind {
            case .git(let anchor):
                out = out.with(subtitle: moved ? "From \(anchor)" : "A fresh copy of the default branch")
            case .plugin:
                guard let source = row?.startSource, let field = source.listFields.first else {
                    return out.with(subtitle: "A fresh workspace, removed when merged")
                }
                let ticked = (values ?? ProjectStartPick(project: project, source: source).values)[field.name] ?? []
                var options = field.favourites
                for value in (source.suggestions[field.name] ?? []) + ticked where !options.contains(value) { options.append(value) }
                out = out.with(subtitle: "\(Self.count(ticked.count, field.title)) · A fresh workspace, removed when merged")
                out.field = field
                out.options = Array(options.prefix(12))
                out.ticked = ticked
            case .folder:
                out = out.with(subtitle: "Works in place, nothing is copied")
            case .home:
                out = out.with(subtitle: "Until you set a folder for it")
            }
            return out
        }
    }

    /// "2 packages", "1 package".
    static func count(_ n: Int, _ title: String) -> String {
        let noun = title.lowercased()
        let one = noun.hasSuffix("s") ? String(noun.dropLast()) : noun
        return "\(n) \(n == 1 ? one : noun)"
    }

    // MARK: What Start sends

    enum Start: Equatable {
        /// A fresh workspace from the project's code source (`fromProject`).
        case project(ProjectStartPick)
        /// A plain start in a folder, filed in `project` ("" = the Inbox).
        case folder(cwd: String, host: String, project: String)
        /// It cannot start as it is; the words say why (the line under the group says it too).
        case blocked(String)
    }

    func start(_ ctx: ProjectFirstContext) -> Start {
        if let folder {
            if folder.host != host { return .blocked("This folder is on \(ctx.label(folder.host)), not on \(ctx.label(host)).") }
            return .folder(cwd: folder.cwd, host: folder.host, project: project)
        }
        switch ctx.availability(project, on: host) {
        case .noProject: return .blocked("Pick a project or a folder first.")
        case .cannot(_, let reason): return .blocked(reason)
        case .ok: break
        }
        let row = ctx.row(project)
        switch ProjectFirst.kind(row) {
        case .git, .plugin:
            guard let source = row?.startSource else { return .blocked("Pick a folder.") }
            return .project(ProjectStartPick(project: row?.name ?? project, source: source, host: host, values: values))
        case .folder(let home):
            return .folder(cwd: home.cwd, host: home.host, project: project)
        case .home:
            // Every host has a home folder, but a phone start must name it (the server takes only an
            // absolute path): known from the folders and sessions of that host, else he picks one.
            guard let home = ctx.home(on: host) else { return .blocked(Self.homeUnknown(ctx.label(host))) }
            return .folder(cwd: home, host: host, project: project)
        }
    }

    /// Auto in the home folder of a host whose home the phone has not seen yet.
    static func homeUnknown(_ hostLabel: String) -> String {
        "Walnut has not seen \(hostLabel)'s home folder yet. Pick a folder there."
    }
}

private extension ProjectFirstDraft.AutoRow {
    func with(subtitle: String) -> Self {
        Self(title: title, subtitle: subtitle, state: state, recommended: recommended, wayOut: wayOut,
             field: field, options: options, ticked: ticked)
    }
}
