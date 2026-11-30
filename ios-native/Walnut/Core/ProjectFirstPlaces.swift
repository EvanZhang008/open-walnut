import Foundation

// MARK: - The places used before (experiment `project_first_start`): the sheet's list
//
// The new-task sheet lists five places used before, Recent or Most used, and the Where sheet's own
// folders follow the same order. The web's twins: draft-work-in.ts (`recentPlaces`,
// `mostUsedPlaces`, `isMadeFolder`) and DraftRecentList.tsx (what a row says, which row reads
// picked). Plain data, no SwiftUI: ProjectFirstPlacesTests drives every rule.

extension ProjectFirst {
    /// Recent or Most used: one kept choice for the sheet's list and the Where sheet's folders.
    enum PlaceOrder: String, CaseIterable, Identifiable {
        case recent, most

        var id: String { rawValue }
        var title: String { self == .recent ? "Recent" : "Most used" }

        /// Where the choice is kept (a `ViewMemory` key: a UI test starts with none kept).
        static let memoryKey = ViewMemory.key("newTask", "places")
    }

    /// Rows the sheet's list shows (Evan, 2026-11-25: "I want at least 5").
    static let placeRowCount = 5

    /// A place used before: a known project (its folders added up, `place` the newest of them), or
    /// a folder of no project.
    struct RecentPlace: Equatable, Identifiable {
        /// The project's name; nil for a folder of no project.
        let project: String?
        /// The newest folder it stands for.
        let place: Place
        let at: Date?
        /// The starts of every folder it stands for.
        var count: Int

        var id: String { project.map { "p:\($0.lowercased())" } ?? "f:\(place.key)" }
    }

    /// A folder Walnut made itself (a task's worktree, a task's own folder): never a place to pick.
    static func isMadeFolder(_ cwd: String) -> Bool {
        ["/\(worktreesFolder)/", "/open-walnut/tasks/"].contains { cwd.contains($0) }
    }

    /// The places used last, newest first: a folder of a known project is that project (its pick
    /// restores the project's place), any other folder itself; `count` adds up the starts of every
    /// folder a place stands for. A folder Walnut made that names no project is never a place.
    static func recentPlaces(dirs: [SessionLaunchOptions.Dir], rows: [WalnutProjectSource]) -> [RecentPlace] {
        var out: [RecentPlace] = []
        var index: [String: Int] = [:]
        for (dir, at) in newestFirst(dirs) {
            let project = detectProject(cwd: dir.cwd, host: dir.host, rows: rows)?.project
            if let project, AskProjectName.isAsk(project) { continue }
            if project == nil, isMadeFolder(dir.cwd) { continue }
            let item = RecentPlace(project: project, place: Place(cwd: dir.cwd, host: dir.host), at: at, count: max(0, dir.count))
            if let i = index[item.id] {
                out[i].count += item.count
                continue
            }
            index[item.id] = out.count
            out.append(item)
        }
        return out
    }

    /// The same places, most starts first (the newest first among equals).
    static func mostUsedPlaces(_ recent: [RecentPlace]) -> [RecentPlace] {
        recent.enumerated().sorted { a, b in
            if a.element.count != b.element.count { return a.element.count > b.element.count }
            let ta = a.element.at ?? .distantPast, tb = b.element.at ?? .distantPast
            return ta != tb ? ta > tb : a.offset < b.offset
        }.map { $0.element }
    }

    static func ordered(_ recent: [RecentPlace], by order: PlaceOrder) -> [RecentPlace] {
        order == .most ? mostUsedPlaces(recent) : recent
    }

    /// Folders in the order the kept choice names: the newest first, or the most starts first
    /// (the newest first among equals). The Where sheet's folders on a host.
    static func orderedDirs(_ dirs: [SessionLaunchOptions.Dir], by order: PlaceOrder) -> [SessionLaunchOptions.Dir] {
        let recent = newestFirst(dirs).map { $0.dir }
        guard order == .most else { return recent }
        return recent.enumerated().sorted { a, b in
            a.element.count != b.element.count ? a.element.count > b.element.count : a.offset < b.offset
        }.map { $0.element }
    }

    /// A row's last words, the same in every list: Recent says when, Most used how many starts.
    static func placeMeta(_ order: PlaceOrder, count: Int, ago: String?) -> String {
        let starts = "\(count.formatted()) \(count == 1 ? "start" : "starts")"
        return order == .recent ? (ago ?? starts) : starts
    }

    /// Newest first, a folder with no readable time last; equal times keep their order.
    private static func newestFirst(_ dirs: [SessionLaunchOptions.Dir]) -> [(dir: SessionLaunchOptions.Dir, at: Date?)] {
        dirs.enumerated().map { (offset: $0.offset, dir: $0.element, at: WalnutTask.parseISO($0.element.lastUsed)) }
            .sorted { a, b in
                let ta = a.at ?? .distantPast, tb = b.at ?? .distantPast
                return ta != tb ? ta > tb : a.offset < b.offset
            }
            .map { (dir: $0.dir, at: $0.at) }
    }

    /// One row of the list as the sheet draws it.
    struct PlaceRow: Equatable, Identifiable {
        let id: String
        /// SF Symbol: the project's kind (a repo, a package, its folder), or a folder.
        let icon: String
        let name: String
        /// A folder's path (`~` for the home folder), or what a project's Auto makes.
        let line: String
        let hostLabel: String
        let meta: String
        /// The draft's place now: one row at most.
        let picked: Bool
        let place: RecentPlace

        var accessibilityLabel: String { "\(name). \(hostLabel), \(line). \(meta)" }
    }

    /// The project's icon in the Repo or package field, a place row and a chip: a worktree source,
    /// a plugin source, its own folder, or the Inbox.
    static func icon(_ row: WalnutProjectSource?, project: String) -> String {
        guard !project.isEmpty else { return "tray" }
        switch kind(row) {
        case .git: return "arrow.triangle.branch"
        case .plugin: return "shippingbox"
        case .folder, .home: return "folder"
        }
    }
}

extension ProjectFirstDraft {
    /// Where picking `name` puts the draft (what `pickProject` restores): this sheet's choice for
    /// it, else where it last ran; nil for a project never used (Auto on its own host).
    func placeOf(_ name: String, _ ctx: ProjectFirstContext) -> ProjectFirst.Memory? {
        guard !name.isEmpty else { return nil }
        return memory[name.lowercased()]
            ?? ProjectFirst.derivedMemory(project: name, sessions: ctx.sessions, dirs: ctx.dirs, rows: Array(ctx.rows.values))
    }

    /// The list's rows: the first five places in `order`, each saying where its pick goes.
    func placeRows(_ order: ProjectFirst.PlaceOrder, _ ctx: ProjectFirstContext,
                   limit: Int = ProjectFirst.placeRowCount) -> [ProjectFirst.PlaceRow] {
        let recent = ProjectFirst.recentPlaces(dirs: ctx.dirs, rows: Array(ctx.rows.values))
        let shown = Array(ProjectFirst.ordered(recent, by: order).prefix(limit))
        let picked = pickedPlaceID(shown, ctx)
        return shown.map { placeRow($0, order: order, picked: $0.id == picked, ctx) }
    }

    /// The row that reads picked: the folder in use when it is a row of its own, else the
    /// project's row only when the place its pick restores is the draft's place now (a project
    /// row naming another folder of that project is not "in use"); nil when neither.
    func pickedPlaceID(_ shown: [ProjectFirst.RecentPlace], _ ctx: ProjectFirstContext) -> String? {
        if let folder {
            let id = "f:\(folder.key)"
            if shown.contains(where: { $0.id == id }) { return id }
        }
        let id = "p:\(project.lowercased())"
        guard !project.isEmpty, shown.contains(where: { $0.id == id }) else { return nil }
        let restores = placeOf(project, ctx)
        let restoreKey = Self.placeKey(restores?.place, host: restores?.host ?? ProjectFirst.projectHost(ctx.row(project)))
        return restoreKey == Self.placeKey(folder, host: host) ? id : nil
    }

    /// A row picked: a project comes back to its place, a folder is used as it is.
    mutating func pick(_ place: ProjectFirst.RecentPlace, _ ctx: ProjectFirstContext) {
        if let name = place.project { pickProject(name, ctx) } else { pickFolder(place.place, ctx) }
    }

    private func placeRow(_ p: ProjectFirst.RecentPlace, order: ProjectFirst.PlaceOrder, picked: Bool,
                          _ ctx: ProjectFirstContext) -> ProjectFirst.PlaceRow {
        let meta = ProjectFirst.placeMeta(order, count: p.count, ago: p.at.map(ctx.ago))
        guard let name = p.project else {
            return .init(id: p.id, icon: "folder", name: p.place.name, line: Approval.shortPath(p.place.cwd),
                         hostLabel: ctx.label(p.place.host), meta: meta, picked: picked, place: p)
        }
        let row = ctx.row(name)
        let restores = placeOf(name, ctx)
        let host = restores?.host ?? ProjectFirst.projectHost(row)
        let line = restores?.place.map { Approval.shortPath($0.cwd) }
            ?? "Auto · \(ProjectFirst.autoKind(ProjectFirst.kind(row)))"
        return .init(id: p.id, icon: ProjectFirst.icon(row, project: name), name: AskProjectName.display(name), line: line,
                     hostLabel: ctx.label(host), meta: meta, picked: picked, place: p)
    }

    /// A place's identity as the list compares it: a folder, or Auto on a host.
    private static func placeKey(_ folder: ProjectFirst.Place?, host: String) -> String {
        folder?.key ?? "auto::\(PathRanking.hostAlias(host))"
    }
}
