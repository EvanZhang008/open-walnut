import Foundation

/// What the new-task sheet knows to apply the rules (`ProjectFirst`): the project registry, the
/// hosts and folders the launch options list, the sessions the phone has, and how a time reads.
struct ProjectFirstContext {
    var rows: [String: WalnutProjectSource] = [:]
    var hosts: [SessionLaunchOptions.Host] = []
    var dirs: [SessionLaunchOptions.Dir] = []
    var sessions: [WalnutSession] = []
    var now: Date = Date()
    /// "yesterday", "12 minutes ago".
    var ago: (Date) -> String = { AppClock.relativeNamed($0) }

    func row(_ project: String) -> WalnutProjectSource? {
        project.isEmpty ? nil : rows[project.lowercased()]
    }

    /// A host's short name: the listed label, else the project source's own, else "This Mac" for
    /// the primary box and the alias for any other.
    func label(_ alias: String) -> String {
        let a = PathRanking.hostAlias(alias)
        if let listed = hosts.first(where: { $0.alias == a }), !listed.label.isEmpty { return listed.label }
        if let own = rows.values.compactMap(\.startSource).first(where: { $0.hostAlias == a })?.hostLabel, !own.isEmpty { return own }
        return a.isEmpty ? "This Mac" : a
    }

    func availability(_ project: String, on host: String) -> ProjectFirst.Availability {
        ProjectFirst.availability(project: project, row: row(project), on: host, dirs: dirs, label: label)
    }

    /// The home folder of `host` as the phone knows it (the folders listed, then the sessions').
    func home(on host: String) -> String? {
        ProjectFirst.homeFolder(on: host, dirs: dirs, sessions: sessions)
    }
}

/// Which page a new-task draft shows, decided once per page (experiment `project_first_start`):
/// the flag is read live (`ServerClientSettings`), and a flip while a draft is open must never
/// carry the sheet's project into today's draft, or open an unseeded sheet. Until it latches the
/// page follows the flag as read now, and nothing is seeded; once latched it never changes.
struct ProjectFirstModeLatch: Equatable {
    private(set) var latched: Bool?

    /// The page draws the new-task sheet.
    func isOn(live: Bool) -> Bool { latched ?? live }

    /// The sheet may seed and write the task's project: only once it latched on.
    var seeds: Bool { latched == true }

    /// The first call decides; every later one keeps it.
    mutating func latch(_ live: Bool) {
        if latched == nil { latched = live }
    }
}

/// The new-task sheet's choice (experiment `project_first_start`): the mode, the project, and
/// Where (a host plus Auto or a folder), with the per-project memory and the "Last used" note.
/// Plain data: every pick is a mutating call the tests drive, and everything the sheet shows is
/// read from it (`whereValue`, `line`, `autoRow`, `start`).
struct ProjectFirstDraft: Equatable {
    enum Mode: String, Equatable { case task, chat }

    var mode: Mode = .task
    /// "" = no project (the Inbox).
    var project = ""
    /// The folder named the project (the field's "detected" tag).
    var projectDetected = false
    /// The host Where runs on ("" = the primary box).
    var host = ""
    /// nil = Auto.
    var folder: ProjectFirst.Place?
    /// The folder came back with the project (memory): it never asks "use a fresh workspace?".
    var restoredFolder = false
    /// Folders the person answered Keep for.
    var kept: Set<String> = []
    /// The list values ticked for a plugin source (nil = the source's favourites).
    var values: [String: [String]]?
    /// The places the person chose in this sheet, per project (lowercased): they win over the
    /// derived memory when the project is picked again.
    var memory: [String: ProjectFirst.Memory] = [:]
    /// The note a project pick left, shown until the place changes.
    var note: Note?
    var noteKey: String?

    enum Note: Equatable {
        case lastUsedFolder(project: String, folder: String, host: String, ago: String)
        case lastUsedAuto(project: String, host: String, ago: String)
        case firstTime(project: String, host: String)
    }

    /// The place as one string, for "has it changed since the note".
    var placeKey: String { "\(project.lowercased())|\(host)|\(folder?.key ?? "auto")" }

    // MARK: Picks

    /// A project picked: its last place comes back (this sheet's choice, else the derived one): a
    /// folder on its host, or Auto on the host it last ran on; a project never used starts on Auto
    /// on its own host. The Inbox keeps the place as it is.
    mutating func pickProject(_ name: String, _ ctx: ProjectFirstContext) {
        project = name
        projectDetected = false
        values = nil
        guard !name.isEmpty else {
            note = nil
            return
        }
        let rows = Array(ctx.rows.values)
        let remembered = memory[name.lowercased()]
            ?? ProjectFirst.derivedMemory(project: name, sessions: ctx.sessions, dirs: ctx.dirs, rows: rows)
        let display = AskProjectName.display(name)
        let ago = remembered?.at.map(ctx.ago) ?? "earlier"
        if let place = remembered?.place {
            folder = place
            host = place.host
            restoredFolder = true
            note = .lastUsedFolder(project: display, folder: place.name, host: ctx.label(place.host), ago: ago)
        } else if let remembered {
            folder = nil
            host = remembered.host
            restoredFolder = false
            note = .lastUsedAuto(project: display, host: ctx.label(remembered.host), ago: ago)
        } else {
            folder = nil
            host = ProjectFirst.projectHost(ctx.row(name))
            restoredFolder = false
            note = .firstTime(project: display, host: ctx.label(host))
        }
        noteKey = placeKey
    }

    /// Auto on `host` (the Where sheet's first row, its way out, "Back to Auto").
    mutating func pickAuto(on host: String, _ ctx: ProjectFirstContext) {
        folder = nil
        self.host = PathRanking.hostAlias(host)
        projectDetected = false
        remember(ctx)
    }

    /// "Back to Auto": Auto on this host when it can run here, else on the project's own host.
    mutating func backToAuto(_ ctx: ProjectFirstContext) {
        let here = ctx.availability(project, on: host).isOK ? host : ProjectFirst.projectHost(ctx.row(project))
        pickAuto(on: here, ctx)
    }

    /// A folder picked by hand: it runs there, and with no project yet the folder names one.
    mutating func pickFolder(_ place: ProjectFirst.Place, _ ctx: ProjectFirstContext) {
        folder = place
        host = place.host
        restoredFolder = false
        if project.isEmpty, let found = ProjectFirst.detectProject(cwd: place.cwd, host: place.host, rows: Array(ctx.rows.values)) {
            project = found.project
            projectDetected = true
            values = nil
        }
        remember(ctx)
    }

    /// The Where sheet's host pill (the web's pickHost): Auto follows the host, and so does a
    /// folder, a home folder to that host's home. A folder stays (the line says it is elsewhere)
    /// only when it is known on another host and not on this one, or it is a home folder whose
    /// home this host has none known for.
    mutating func switchHost(_ alias: String, _ ctx: ProjectFirstContext) {
        host = PathRanking.hostAlias(alias)
        if let place = folder, place.host != host {
            if ProjectFirst.isHome(place.cwd) {
                if let home = ctx.home(on: host) { folder = ProjectFirst.Place(cwd: home, host: host) }
            } else if ProjectFirst.folderElsewhere(place.cwd, on: host, dirs: ctx.dirs) == nil {
                folder = ProjectFirst.Place(cwd: place.cwd, host: host)
            }
        }
        remember(ctx)
    }

    /// The suggestion's "Use fresh workspace": the folder's project, Auto on its host.
    mutating func useFreshWorkspace(_ ctx: ProjectFirstContext) {
        guard let place = folder,
              let found = ProjectFirst.detectProject(cwd: place.cwd, host: place.host, rows: Array(ctx.rows.values)) else { return }
        if found.project.lowercased() != project.lowercased() { values = nil }
        project = found.project
        let here = ctx.availability(found.project, on: place.host).isOK ? place.host : ProjectFirst.projectHost(ctx.row(found.project))
        pickAuto(on: here, ctx)
    }

    /// The suggestion's "Keep": no suggestion for this folder again in this sheet.
    mutating func keepFolder() {
        if let folder { kept.insert(folder.key) }
    }

    /// Tick or untick one list value of a plugin source.
    mutating func toggle(_ value: String, field: String, _ ctx: ProjectFirstContext) {
        guard let source = ctx.row(project)?.startSource else { return }
        var all = values ?? ProjectStartPick(project: project, source: source).values
        var list = all[field] ?? []
        if let at = list.firstIndex(of: value) { list.remove(at: at) } else { list.append(value) }
        all[field] = list
        values = all
    }

    /// Only a change the person makes is remembered (a restore keeps its "ago").
    private mutating func remember(_ ctx: ProjectFirstContext) {
        guard !project.isEmpty else { return }
        memory[project.lowercased()] = ProjectFirst.Memory(place: folder, host: folder?.host ?? host, at: ctx.now)
    }
}
