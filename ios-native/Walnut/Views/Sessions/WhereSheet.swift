import SwiftUI

/// Where a new task runs (experiment `project_first_start`, v6): the host on top (its pill is the
/// sheet's only host control), a search that looks on every host or takes a typed path, then
/// Auto first, then the folders used on this host (Recent or Most used, the sheet's list's kept
/// choice: `ProjectFirst.PlaceOrder`) and the projects' folders on it. Typing
/// shows the typed path (its crumbs, whether it is there, the project it is) and the matches,
/// grouped by host with this host first. The search engine is the folder picker's
/// (`PathSearchEngine`), so a folder ranks the same in both.
struct WhereSheet: View {
    @Binding var draft: ProjectFirstDraft
    let ctx: ProjectFirstContext
    let options: SessionLaunchOptions?

    @Environment(\.dismiss) private var dismiss
    @State private var search = PathSearchEngine()
    /// Recent or Most used: the new-task sheet's own list's choice, one kept choice for both.
    @AppStorage(ProjectFirst.PlaceOrder.memoryKey, store: AppPrefs.defaults)
    private var placeOrder: ProjectFirst.PlaceOrder = .recent

    /// Its first height: the host, the search, Auto and three of the folders used on the host
    /// (440 showed two, 2026-12-01 review); a drag opens it full height.
    static let height: CGFloat = 520

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                hostRow
                searchField
                List {
                    if search.text.trimmingCharacters(in: .whitespaces).isEmpty {
                        autoSection
                        recentSection
                        onHostSection
                    } else {
                        typedSection
                        resultSections
                    }
                }
                .listStyle(.plain)
            }
            .navigationTitle("Where")
            .navigationBarTitleDisplayMode(.inline)
            // A path typed and not picked is kept nowhere else: a push waits for it.
            .holdsNavigation(!search.text.isEmpty)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("where.done")
                }
            }
            .onChange(of: search.text) { _, _ in search.scheduleListing(options: options) }
            .onDisappear { search.cancel() }
        }
        .accessibilityIdentifier("where.sheet")
    }

    // MARK: Host and search

    private var hostRow: some View {
        HStack(spacing: 10) {
            Text("Host").font(.subheadline).foregroundStyle(.secondary)
            Menu {
                ForEach(options?.hosts ?? []) { h in
                    Button {
                        draft.switchHost(h.alias, ctx)
                    } label: {
                        if PathRanking.hostAlias(h.alias) == draft.host { Image(systemName: "checkmark") }
                        Text(h.label.isEmpty ? ctx.label(h.alias) : h.label)
                        // The second line never repeats the name.
                        Text(h.alias.isEmpty ? "This computer" : "Remote host")
                    }
                    .accessibilityIdentifier("where.hostChoice")
                }
            } label: {
                HStack(spacing: 6) {
                    Circle().fill(Theme.success).frame(width: 8, height: 8).accessibilityHidden(true)
                    Text(ctx.label(draft.host)).font(.subheadline.weight(.semibold)).foregroundStyle(.primary).lineLimit(1)
                    Image(systemName: "chevron.down").font(Theme.Glyph.xs.font(.semibold)).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12).frame(height: 32)
                .background(Color(.tertiarySystemFill), in: Capsule())
                .walnutTouchTarget()
            }
            .walnutMenuTouch()
            .accessibilityIdentifier("where.host")
            .accessibilityLabel("Host: \(ctx.label(draft.host))")
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .padding(.top, 4)
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField("Search every host or type a path…", text: $search.text)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit { useTyped() }
                .accessibilityIdentifier("where.search")
            if !search.text.isEmpty {
                Button { search.text = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary)
                }
                .accessibilityLabel("Clear")
                .accessibilityIdentifier("where.clear")
            }
        }
        .padding(.horizontal, 12).frame(height: 40)
        .background(Color(.secondarySystemBackground), in: Theme.Radius.shape(Theme.Radius.md))
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    // MARK: Empty query: Auto, then folders on this host

    @ViewBuilder
    private var autoSection: some View {
        let row = draft.autoRow(ctx)
        Section {
            autoRowView(row)
            if let field = row.tickField {
                ForEach(row.options, id: \.self) { value in
                    let on = row.ticked.contains(value)
                    Button {
                        draft.toggle(value, field: field.name, ctx)
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: on ? "checkmark.square.fill" : "square")
                                .foregroundStyle(on ? Theme.tint : Color.secondary)
                            Text(value).font(.subheadline).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .padding(.leading, 56)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(value), \(on ? "ticked" : "not ticked")")
                    .accessibilityIdentifier("where.value")
                }
            }
            if let way = row.wayOut {
                Button {
                    draft.pickAuto(on: way.host, ctx)
                    dismiss()
                } label: {
                    rowLabel(icon: "server.rack", title: way.title, subtitle: way.subtitle)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("where.autoWayOut")
            }
        }
    }

    @ViewBuilder
    private func autoRowView(_ row: ProjectFirstDraft.AutoRow) -> some View {
        switch row.state {
        case .pickable(let checked):
            Button {
                draft.pickAuto(on: draft.host, ctx)
                // With list values to tick the sheet stays open; otherwise the pick is done.
                if row.field == nil { dismiss() }
            } label: {
                rowLabel(icon: "sparkles", title: row.title, subtitle: row.subtitle, checked: checked,
                         tag: row.recommended ? "recommended" : nil)
            }
            .buttonStyle(.plain)
            .listRowBackground(checked ? Theme.tintSoft : Color.clear)
            .accessibilityIdentifier("where.auto")
            .accessibilityLabel("\(row.title). \(row.subtitle)")
            .accessibilityAddTraits(checked ? [.isSelected] : [])
        case .off, .noProject:
            // Not pickable: the title and its icon greyed, the reason at full strength.
            rowLabel(icon: row.state == .off ? "nosign" : "sparkles", title: row.title, subtitle: row.subtitle,
                     dimTitle: true, iconTint: row.state == .off ? Theme.warning : .secondary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("where.auto")
                .accessibilityLabel("\(row.title), not available. \(row.subtitle)")
        }
    }

    private var hostDirs: [SessionLaunchOptions.Dir] {
        ProjectFirst.orderedDirs((options?.dirs ?? []).filter { PathRanking.hostAlias($0.host) == draft.host }, by: placeOrder)
    }

    @ViewBuilder
    private var recentSection: some View {
        let dirs = hostDirs
        if !dirs.isEmpty {
            Section {
                ForEach(dirs) { dir in
                    let place = ProjectFirst.Place(cwd: dir.cwd, host: dir.host)
                    let ago = NewSessionSheet.relativeLastUsed(dir.lastUsed)
                    folderButton(place, subtitle: subtitle(place, ago: ProjectFirst.placeMeta(placeOrder, count: dir.count, ago: ago)))
                }
            } header: {
                HStack(spacing: 8) {
                    header("Used on \(ctx.label(draft.host))")
                    Spacer(minLength: 0)
                    ProjectFirstPlaceOrderSwitch(order: $placeOrder, identifier: "where.placeOrder")
                        .textCase(nil)
                }
            }
        }
    }

    private struct ProjectFolder: Identifiable {
        let place: ProjectFirst.Place
        let project: String
        var id: String { place.key }
    }

    /// The projects' own folders on this host that are not among the recent ones.
    private var projectFolders: [ProjectFolder] {
        var out: [ProjectFolder] = []
        var seen = Set(hostDirs.map { ProjectFirst.Place(cwd: $0.cwd, host: $0.host).key })
        for row in ctx.rows.values.sorted(by: { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }) {
            let candidates = [row.startSource.map { ProjectFirst.Place(cwd: $0.anchor, host: $0.hostAlias) }, row.home]
            for case let place? in candidates where place.host == draft.host && seen.insert(place.key).inserted {
                out.append(ProjectFolder(place: place, project: row.name))
            }
        }
        return out
    }

    @ViewBuilder
    private var onHostSection: some View {
        let folders = projectFolders
        if !folders.isEmpty {
            Section {
                ForEach(folders) { item in
                    folderButton(item.place, subtitle: AskProjectName.display(item.project))
                }
            } header: {
                header("On \(ctx.label(draft.host))")
            }
        }
    }

    // MARK: A query: the typed path, then matches grouped by host

    @ViewBuilder
    private var typedSection: some View {
        if search.typedIsUsable {
            let typed = search.normalizedTyped
            let place = ProjectFirst.Place(cwd: typed, host: draft.host)
            let missing = search.typedExists(on: PathRanking.hostKey(draft.host)) == false
            Section {
                crumbRow(typed)
                Button { useTyped() } label: {
                    rowLabel(icon: "arrow.turn.down.right", title: "Use this path",
                             subtitle: missing ? "Folder not found on \(ctx.label(draft.host))" : typedProjectLine(place),
                             dimTitle: missing)
                }
                .buttonStyle(.plain)
                .disabled(missing)
                .accessibilityIdentifier("where.useTyped")
            }
        } else if search.text.hasPrefix("~") {
            Section {
                ForEach(options?.hosts ?? []) { h in
                    if let home = ctx.home(on: h.alias) {
                        Button {
                            draft.switchHost(h.alias, ctx)
                            search.text = home + String(search.text.dropFirst()) + (search.text == "~" ? "/" : "")
                        } label: {
                            rowLabel(icon: "house", title: "~ on \(ctx.label(h.alias))", subtitle: home)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("where.home")
                    }
                }
            } header: {
                header("Home folders")
            }
        }
    }

    /// The typed path as crumbs: a tap searches from that folder.
    private func crumbRow(_ path: String) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                Text(ctx.label(draft.host)).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                ForEach(Array(ProjectFirst.crumbs(path, keep: 3).enumerated()), id: \.offset) { _, crumb in
                    Text("›").font(.footnote).foregroundStyle(.tertiary)
                    Button(crumb.title) { search.text = crumb.dir + "/" }
                        .font(.footnote.weight(crumb.kind == .last ? .semibold : .regular))
                        .foregroundStyle(crumb.kind == .last ? Color.primary : Color.secondary)
                        .buttonStyle(.plain)
                }
            }
        }
        .accessibilityIdentifier("where.crumbs")
    }

    @ViewBuilder
    private var resultSections: some View {
        let here = PathRanking.hostKey(draft.host)
        let sections = search.sections(options: options)
        let ordered = sections.filter { $0.hostKey == here } + sections.filter { $0.hostKey != here }
        ForEach(ordered) { section in
            Section {
                ForEach(section.items.prefix(20)) { item in
                    let place = ProjectFirst.Place(cwd: item.cwd, host: item.host ?? "")
                    folderButton(place, subtitle: subtitle(place, ago: item.history.flatMap { NewSessionSheet.relativeLastUsed($0.lastUsed) }))
                }
            } header: {
                header("On \(ctx.label(section.hostKey == PathRanking.localHostKey ? "" : section.hostKey))")
            }
        }
        if ordered.isEmpty, !search.typedIsUsable {
            Text(search.anyLoading ? "Looking…" : "No folder matches on any host. Type a path: / or ~")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("where.empty")
        }
    }

    // MARK: Rows

    private func folderButton(_ place: ProjectFirst.Place, subtitle: String) -> some View {
        let checked = draft.folder == place
        return Button {
            draft.pickFolder(place, ctx)
            dismiss()
        } label: {
            rowLabel(icon: "folder", title: place.name, subtitle: subtitle, checked: checked)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("where.folder")
        .accessibilityLabel("\(place.name). \(subtitle)")
        .accessibilityAddTraits(checked ? [.isSelected] : [])
    }

    /// "Walnut · 2 days ago", the project the folder is, then when it was used.
    private func subtitle(_ place: ProjectFirst.Place, ago: String?) -> String {
        let project = ProjectFirst.detectProject(cwd: place.cwd, host: place.host, rows: Array(ctx.rows.values))
            .map { AskProjectName.display($0.project) }
        return [project, ago].compactMap { $0 }.joined(separator: " · ")
    }

    private func typedProjectLine(_ place: ProjectFirst.Place) -> String {
        guard let found = ProjectFirst.detectProject(cwd: place.cwd, host: place.host, rows: Array(ctx.rows.values)) else {
            return "No project, use this folder"
        }
        return "Project: \(AskProjectName.display(found.project)) (detected)"
    }

    private func rowLabel(icon: String, title: String, subtitle: String, checked: Bool = false, tag: String? = nil,
                          dimTitle: Bool = false, iconTint: Color = .secondary) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(Theme.Glyph.md.font(.medium))
                .foregroundStyle(iconTint)
                .frame(width: 40, height: 40)
                .background(Color(.tertiarySystemFill), in: Theme.Radius.shape(Theme.Radius.sm))
                .opacity(dimTitle ? 0.55 : 1)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title).font(.body.weight(.medium)).lineLimit(1).truncationMode(.middle)
                        .opacity(dimTitle ? 0.55 : 1)
                    if let tag {
                        Text(tag).font(.caption2.weight(.semibold)).foregroundStyle(Theme.tint)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Theme.tintSoft, in: Capsule())
                    }
                }
                if !subtitle.isEmpty {
                    // The reason is read at full strength, never faded with the title.
                    Text(subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 4)
            if checked {
                Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.tint)
            }
        }
        .contentShape(Rectangle())
    }

    private func header(_ text: String) -> some View {
        Text(text.uppercased()).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
    }

    private func useTyped() {
        guard search.typedIsUsable, search.typedExists(on: PathRanking.hostKey(draft.host)) != false else { return }
        draft.pickFolder(ProjectFirst.Place(cwd: search.normalizedTyped, host: draft.host), ctx)
        dismiss()
    }
}
