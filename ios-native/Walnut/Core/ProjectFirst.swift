import Foundation

// MARK: - New task, project first (experiment `project_first_start`): the pure rules
//
// The new-task sheet asks two things: the PROJECT, and WHERE the task runs. Where is a host plus
// either Auto (Walnut makes the place: a fresh worktree or plugin workspace from the project's
// code source, the project's own folder, or the home folder) or a folder. The web draft follows
// the same rules (web/src/components/sessions/draft-work-in.ts and its v6 twins); the words come
// from the v6 spec's copy table. Plain data, no SwiftUI, so WalnutTests drive every rule
// (ProjectFirstStartTests).

enum ProjectFirst {
    /// A folder on a host ("" = the primary box).
    struct Place: Equatable, Hashable, Codable {
        let cwd: String
        let host: String

        init(cwd: String, host: String) {
            self.cwd = cwd
            self.host = PathRanking.hostAlias(host)
        }

        var key: String { "\(host)::\(PathInput.trimmedDir(cwd))" }
        var name: String { PathRanking.pathBasename(cwd) }
    }

    /// `folder` is `root` or inside it.
    static func isInside(_ folder: String, _ root: String) -> Bool {
        let f = PathInput.trimmedDir(folder), r = PathInput.trimmedDir(root)
        guard !r.isEmpty else { return false }
        return f == r || f.hasPrefix(r == "/" ? "/" : r + "/")
    }

    /// A home folder: `~`, or a user's folder directly under a known parent of homes (and the root).
    static func isHome(_ folder: String) -> Bool {
        let path = PathInput.trimmedDir(folder)
        if path == "~" || path == "/" { return true }
        let parts = path.split(separator: "/")
        guard path.hasPrefix("/") else { return false }
        if parts.count == 2 { return parts[0] == "Users" || parts[0] == "home" }
        return parts.count == 3 && parts[0] == "local" && parts[1] == "home"
    }

    /// The folder where Walnut makes git worktrees, under the home folder.
    static let worktreesFolder = ".open-walnut-worktrees"

    /// A folder Walnut made for one task (a worktree under `~/.open-walnut-worktrees/<repo>/`).
    static func isWalnutWorkspace(_ cwd: String) -> Bool {
        worktreeRepo(PathInput.trimmedDir(cwd)) != nil
    }

    /// `<repo>` of a folder inside `~/.open-walnut-worktrees/<repo>/` (a worktree below it, not the
    /// folder that only holds them), with the length of the path through `<repo>`; or nil.
    static func worktreeRepo(_ folder: String) -> (name: String, prefixLength: Int)? {
        let parts = folder.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard let at = parts.firstIndex(of: worktreesFolder), at + 2 < parts.count,
              !parts[at + 1].isEmpty, !parts[at + 2].isEmpty else { return nil }
        let prefix = parts[...(at + 1)].joined(separator: "/")
        return (parts[at + 1], prefix.count)
    }

    // MARK: Which project a folder belongs to

    struct Detected: Equatable {
        let project: String
        /// It has a code source, so a fresh workspace of it can be offered instead.
        let hasSource: Bool
    }

    /// The project whose code lives at `cwd` on `host`, on the same host (the web's
    /// detectProjectForFolder, the same rules):
    /// - a code source's folder that is `cwd` or holds it (the longest wins);
    /// - a project's own folder (no source needed) only when it IS `cwd`;
    /// - a folder inside `~/.open-walnut-worktrees/<repo>/` belongs to the project whose source's
    ///   folder is named `<repo>`.
    /// Two or more different projects at the best length name none, and a home folder never matches.
    static func detectProject(cwd: String, host: String, rows: [WalnutProjectSource]) -> Detected? {
        let folder = PathInput.trimmedDir(cwd)
        guard !folder.isEmpty, !isHome(folder) else { return nil }
        let here = PathRanking.hostAlias(host)
        var bestLength = -1
        var best: [WalnutProjectSource] = []
        func consider(_ row: WalnutProjectSource, _ length: Int) {
            if length > bestLength {
                bestLength = length
                best = [row]
            } else if length == bestLength {
                best.append(row)
            }
        }
        func root(_ place: Place) -> String? {
            let r = PathInput.trimmedDir(place.cwd)
            guard place.host == here, !r.isEmpty, !isHome(r) else { return nil }
            return r
        }
        let repo = worktreeRepo(folder)
        for row in rows {
            if let source = row.startSource, let r = root(Place(cwd: source.anchor, host: source.hostAlias)) {
                if isInside(folder, r) { consider(row, r.count) }
                if let repo, PathRanking.pathBasename(r) == repo.name { consider(row, repo.prefixLength) }
            }
            if let home = row.home, let r = root(home), folder == r { consider(row, r.count) }
        }
        let names = Set(best.map { $0.name.lowercased() })
        guard names.count == 1 else { return nil }
        let row = best.first(where: { $0.startSource != nil }) ?? best[0]
        return Detected(project: row.name, hasSource: row.startSource != nil)
    }

    // MARK: What Auto makes

    /// What one start from `source` makes, without "new": "worktree", "Package workspace". A
    /// provider whose name already ends in "workspace" or "worktree" is not followed by
    /// "workspace" again (the web's sourceMakes).
    static func makes(_ source: ProjectStartSource) -> String {
        if source.isGit { return "worktree" }
        let name = (source.providerName ?? source.provider).trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return "workspace" }
        let last = name.split(whereSeparator: \.isWhitespace).last.map { $0.lowercased() } ?? ""
        return ["workspace", "workspaces", "worktree", "worktrees"].contains(last) ? name : "\(name) workspace"
    }

    /// "a" or "an" before `word`.
    static func article(_ word: String) -> String {
        guard let first = word.lowercased().first else { return "a" }
        return "aeiou".contains(first) ? "an" : "a"
    }

    /// The kind of place Auto makes for a project.
    enum Kind: Equatable {
        /// A fresh git worktree of its checkout.
        case git(anchor: String)
        /// A fresh plugin workspace ("Package workspace"), made of the ticked list values.
        case plugin(makes: String, anchor: String)
        /// Its own folder, used in place.
        case folder(Place)
        /// No folder of its own: the home folder.
        case home
    }

    static func kind(_ row: WalnutProjectSource?) -> Kind {
        if let source = row?.startSource {
            return source.isGit ? .git(anchor: source.anchor) : .plugin(makes: makes(source), anchor: source.anchor)
        }
        if let home = row?.home { return .folder(home) }
        return .home
    }

    /// The host a project lives on: its code source's, else its folder's, else the primary box.
    static func projectHost(_ row: WalnutProjectSource?) -> String {
        if let source = row?.startSource { return source.hostAlias }
        return row?.home?.host ?? ""
    }

    /// What Auto makes, in two or three words: "New worktree", "New plugin workspace",
    /// "Its folder notes", "Home folder".
    static func autoKind(_ kind: Kind) -> String {
        switch kind {
        case .git: return "New worktree"
        case .plugin(let makes, _): return "New \(makes)"
        case .folder(let home): return "Its folder \(home.name)"
        case .home: return "Home folder"
        }
    }

    /// The home folder of `host` as the known folders show it (`/Users/<name>`, `/home/<name>`):
    /// the launch options' folders first, then the folders sessions ran in; nil when none is
    /// under one.
    static func homeFolder(on host: String, dirs: [SessionLaunchOptions.Dir], sessions: [WalnutSession] = []) -> String? {
        let here = PathRanking.hostAlias(host)
        let known = dirs.map { ($0.cwd, $0.host) } + sessions.compactMap { s in s.cwd.map { ($0, s.host) } }
        for (cwd, at) in known where PathRanking.hostAlias(at) == here {
            let parts = PathInput.trimmedDir(cwd).split(separator: "/").map(String.init)
            if parts.count >= 2, parts[0] == "Users" || parts[0] == "home" { return "/\(parts[0])/\(parts[1])" }
            if parts.count >= 3, parts[0] == "local", parts[1] == "home" { return "/local/home/\(parts[2])" }
        }
        return nil
    }

    /// The host a folder is known on when Walnut knows it on another host and not on `host`
    /// (the web's folderElsewhere); nil otherwise. A home folder exists everywhere.
    static func folderElsewhere(_ cwd: String, on host: String, dirs: [SessionLaunchOptions.Dir]) -> String? {
        let dir = PathInput.trimmedDir(cwd)
        guard !dir.isEmpty, !isHome(dir) else { return nil }
        let here = PathRanking.hostAlias(host)
        let same = dirs.filter { PathInput.trimmedDir($0.cwd) == dir }
        if same.contains(where: { PathRanking.hostAlias($0.host) == here }) { return nil }
        return same.first.map { PathRanking.hostAlias($0.host) }
    }

    // MARK: Can Auto run on a host

    enum Availability: Equatable {
        /// No project: Auto follows the project.
        case noProject
        /// Auto runs here. `moved`: not the project's own host, said under the group.
        case ok(moved: Bool)
        /// It cannot: `main` for the field ("No Package workspace"), `reason` for the line.
        case cannot(main: String, reason: String)

        var isOK: Bool { if case .ok = self { return true } else { return false } }
    }

    /// Whether Auto can run for `project` on `host` (the rule the web shares, `autoOn`): the
    /// project's own host always can; another host can make a worktree or plugin workspace only
    /// when one of its known folders is the source's folder or inside it (the server makes it
    /// from that folder); a project's own folder lives on its host only; a project with neither
    /// runs in the home folder, which every host has, so Auto runs anywhere and never "moved".
    static func availability(project: String, row: WalnutProjectSource?, on host: String,
                             dirs: [SessionLaunchOptions.Dir], label: (String) -> String) -> Availability {
        guard !project.isEmpty else { return .noProject }
        let here = PathRanking.hostAlias(host), own = projectHost(row), hostName = label(here)
        let display = AskProjectName.display(project)
        switch kind(row) {
        case .git(let anchor), .plugin(_, let anchor):
            if here == own { return .ok(moved: false) }
            let known = dirs.contains { PathRanking.hostAlias($0.host) == here && isInside($0.cwd, anchor) }
            if known { return .ok(moved: true) }
            if case .plugin(let makes, _) = kind(row) {
                return .cannot(main: "No \(makes)", reason: "\(hostName) cannot make \(article(makes)) \(makes).")
            }
            return .cannot(main: "No \(display) checkout", reason: "\(hostName) has no \(display) checkout.")
        case .folder(let home):
            if here == home.host { return .ok(moved: false) }
            return .cannot(main: "Its folder is on \(label(home.host))", reason: "\(home.name) is on \(label(home.host)), not on \(hostName).")
        case .home:
            return .ok(moved: false)
        }
    }

    // MARK: Per-project memory

    /// Where a project last ran: a folder, or Auto (`place` nil) on `host`, and when.
    struct Memory: Equatable {
        let place: Place?
        let host: String
        let at: Date?
    }

    /// The project's last place, derived from what Walnut already keeps: its newest session with a
    /// folder, or a known folder of it, whichever is newer. A folder Walnut made for one task (a
    /// worktree, or for a plugin source a folder outside its source's folder) reads as Auto on
    /// that host. nil: the project never ran (first time).
    static func derivedMemory(project: String, sessions: [WalnutSession], dirs: [SessionLaunchOptions.Dir],
                              rows: [WalnutProjectSource]) -> Memory? {
        guard !project.isEmpty else { return nil }
        let key = project.lowercased()
        var seen: [(place: Place, at: Date?)] = []
        for s in sessions where (s.project ?? "").lowercased() == key {
            guard let cwd = s.cwd, !PathInput.trimmedDir(cwd).isEmpty else { continue }
            seen.append((Place(cwd: cwd, host: s.host), WalnutTask.parseISO(s.startedAt)))
        }
        for dir in dirs where detectProject(cwd: dir.cwd, host: dir.host, rows: rows)?.project.lowercased() == key {
            seen.append((Place(cwd: dir.cwd, host: dir.host), WalnutTask.parseISO(dir.lastUsed)))
        }
        guard let newest = seen.max(by: { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }) else { return nil }
        let row = rows.first { $0.name.lowercased() == key }
        let madeByWalnut = isWalnutWorkspace(newest.place.cwd)
            || isPluginWorkspace(newest.place, source: row?.startSource)
        return Memory(place: madeByWalnut ? nil : newest.place, host: newest.place.host, at: newest.at)
    }

    /// A folder a plugin source made for one task: any folder outside the source's own folder.
    /// The web tells them by the tasks' workspace roots (draft-work-in.ts `derivedPlace`); the
    /// phone has no roots, and the launch options' folders cannot tell either, since the server
    /// records every session's folder there, workspaces included. So a folder of the project
    /// outside its source's folder reads as Auto: a start never reuses another task's workspace.
    static func isPluginWorkspace(_ place: Place, source: ProjectStartSource?) -> Bool {
        guard let source, !source.isGit else { return false }
        return !isInside(place.cwd, source.anchor)
    }

    /// The projects of the newest sessions, newest first, each once; the Ask projects left out.
    static func recentProjects(sessions: [WalnutSession], limit: Int = 3) -> [String] {
        var out: [String] = []
        var seen = Set<String>()
        for s in sessions.sorted(by: { $0.startedAt > $1.startedAt }) {
            guard let p = s.project, !p.isEmpty, !AskProjectName.isAsk(p), seen.insert(p.lowercased()).inserted else { continue }
            out.append(p)
            if out.count == limit { break }
        }
        return out
    }

    // MARK: A folder path as a breadcrumb

    struct Crumb: Equatable {
        enum Kind: Equatable { case root, ellipsis, part, last }
        let title: String
        /// The folder this crumb stands for: a tap searches from there.
        let dir: String
        let kind: Kind
    }

    /// `path` as crumbs: its last `keep` parts, the parts before them folded into one "…" (a
    /// path under `~` starts with "~"). The folder name is always whole.
    static func crumbs(_ path: String, keep: Int) -> [Crumb] {
        let p = PathInput.trimmedDir(path)
        let tilde = p == "~" || p.hasPrefix("~/")
        let rest = tilde ? String(p.dropFirst(min(2, p.count))) : p
        let segs = rest.split(separator: "/").map(String.init)
        let base = tilde ? "~" : ""
        func dir(_ count: Int) -> String {
            let joined = segs.prefix(count).joined(separator: "/")
            return tilde ? (joined.isEmpty ? "~" : "~/\(joined)") : "/\(joined)"
        }
        let from = max(0, segs.count - max(1, keep))
        var out: [Crumb] = []
        if from > 0 {
            out.append(Crumb(title: "…", dir: dir(from), kind: .ellipsis))
        } else if tilde {
            out.append(Crumb(title: base, dir: "~", kind: .root))
        }
        for i in from..<segs.count {
            out.append(Crumb(title: segs[i], dir: dir(i + 1), kind: i == segs.count - 1 ? .last : .part))
        }
        return out
    }

    /// The crumbs with the most parts kept (3, then 2, then 1) that `fits` accepts; the folder
    /// name alone when none does.
    static func fittedCrumbs(_ path: String, fits: ([Crumb]) -> Bool) -> [Crumb] {
        for keep in [3, 2] {
            let c = crumbs(path, keep: keep)
            if fits(c) { return c }
        }
        return crumbs(path, keep: 1)
    }
}
