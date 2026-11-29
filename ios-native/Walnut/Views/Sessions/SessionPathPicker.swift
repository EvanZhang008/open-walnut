import SwiftUI

/// Pick the folder (and host) a new session runs in: a searchable sheet over the
/// SAME ranked candidate set the web console's path selector uses.
///
/// Form-factor call: the desktop version is a wide flyout anchored to the cwd
/// pill (`SessionPathSelector.tsx`), which a phone has no room for. This is a
/// sheet with ONE field at the top and a ranked, sectioned list under it: the
/// same four input states (browse / dir-browse / segment / scoped-search), the
/// same frecency-decayed history, the same admission rule, and the same
/// `host::cwd` identity (`PathRanking.pathChipKey`) so a folder means the same
/// thing on both surfaces. Ranking lives in `Core/PathRanking.swift`, which is a
/// direct port of the web's `ranking.ts`.
///
/// Overflow discipline (the iOS analogue of the web's "menus never overflow"
/// rule): the candidate list is unbounded, so it is its own scrolling surface in
/// a sheet, never inline growth inside the composer. The host filter is a menu,
/// which UIKit places, so it cannot grow past the screen no matter how many hosts
/// are configured.
///
/// Degrade, never block (the fetch-and-degrade precedent): launch options may be
/// missing (first run, cloud relay down) and a live listing may fail per host. In
/// every case the field still accepts a typed absolute path and Start still works,
/// because being unable to reach a directory LISTING is not a reason to stop
/// someone who knows where they want to work.
struct SessionPathPicker: View {
    /// Frequent dirs + hosts from GET /sessions/launch-options (may be empty).
    let options: SessionLaunchOptions?
    /// Currently chosen path, so the sheet opens on it.
    let initialPath: String
    let initialHost: String
    let onSelect: (_ cwd: String, _ host: String) -> Void

    @Environment(\.dismiss) private var dismiss

    /// The typed text, the host filter and the live listings (shared with the Where sheet).
    @State private var search = PathSearchEngine()
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                pathField
                Divider()
                candidateList
            }
            .navigationTitle("Working Folder")
            .navigationBarTitleDisplayMode(.inline)
            // A path he typed and has not picked is kept nowhere else: a push waits for it.
            .holdsNavigation(!search.text.isEmpty && search.text != initialPath)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    hostMenu
                }
            }
            .onAppear {
                if search.text.isEmpty {
                    search.text = initialPath
                    search.hostFilter = initialHost.isEmpty ? "" : initialHost
                }
                focused = true
                search.scheduleListing(options: options)
            }
            .onChange(of: search.text) { _, _ in search.scheduleListing(options: options) }
            .onChange(of: search.hostFilter) { _, _ in search.scheduleListing(options: options) }
            .onDisappear { search.cancel() }
        }
    }

    // MARK: - Field

    private var pathField: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "folder")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                TextField("/path/to/project, or a name to search", text: $search.text)
                    .font(.system(.subheadline, design: .monospaced))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.done)
                    .focused($focused)
                    .onSubmit { commitTyped() }
                    .accessibilityIdentifier("pathPicker.field")
                if !search.text.isEmpty {
                    Button {
                        search.text = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .accessibilityIdentifier("pathPicker.clear")
                }
                // Shell-style one level up. A phone keyboard has no
                // Option+Backspace, so the web's deleteLastSegment gets a button.
                if search.text.contains("/") {
                    Button {
                        search.text = PathInput.deleteLastSegment(search.text)
                    } label: {
                        Image(systemName: "arrow.up.left")
                            .font(.caption.weight(.semibold))
                    }
                    .accessibilityIdentifier("pathPicker.up")
                }
            }
            statusLine
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    /// One honest line about the typed path. Never blocks: a host that timed out
    /// yields no verdict, so the user who knows the path is right still proceeds.
    @ViewBuilder
    private var statusLine: some View {
        let failures = search.failedHosts
        if !failures.isEmpty {
            Text(failures.count == 1
                 ? "\(hostLabel(failures[0])) didn't answer. You can still type a path."
                 : "\(failures.count) hosts didn't answer. You can still type a path.")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("pathPicker.degraded")
        } else if options == nil {
            Text("No recent folders yet. Type an absolute path.")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("pathPicker.noOptions")
        } else if !search.typedIsUsable, !search.text.isEmpty {
            Text("Paths must be absolute (start with /).")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private var hostMenu: some View {
        Menu {
            Button {
                search.hostFilter = ""
            } label: {
                if search.hostFilter.isEmpty { Label("All hosts", systemImage: "checkmark") } else { Text("All hosts") }
            }
            ForEach(options?.hosts ?? []) { host in
                let key = host.alias.isEmpty ? PathRanking.localHostKey : host.alias
                Button {
                    search.hostFilter = key
                } label: {
                    if search.hostFilter == key {
                        Label(host.label, systemImage: "checkmark")
                    } else {
                        Label(host.label, systemImage: NewSessionSheet.hostIcon(alias: host.alias, label: host.label))
                    }
                }
            }
        } label: {
            Text(search.hostFilter.isEmpty ? "All hosts" : hostLabel(search.hostFilter))
                .font(.subheadline)
                .lineLimit(1)
        }
        .accessibilityIdentifier("pathPicker.hostFilter")
    }

    // MARK: - List

    private var candidateList: some View {
        List {
            // A typed absolute path that isn't already the top candidate: offer it
            // verbatim. This is the escape hatch that keeps a missing listing from
            // being a dead end.
            if search.typedIsUsable, !sections.contains(where: { $0.items.first?.cwd == search.normalizedTyped }) {
                Section {
                    Button {
                        commitTyped()
                    } label: {
                        row(
                            title: PathRanking.pathBasename(search.normalizedTyped),
                            subtitle: search.normalizedTyped,
                            icon: "arrow.turn.down.right",
                            trailing: "use this path"
                        )
                    }
                    .accessibilityIdentifier("pathPicker.useTyped")
                }
            }
            ForEach(sections) { section in
                Section(section.label) {
                    // prefix(40): the list is lazy, but a 300-entry directory
                    // (measured: /Users/…/myCode lists 306) makes the sheet a wall
                    // of rows with no way to see the ranked head. Typing narrows it.
                    ForEach(section.items.prefix(40)) { item in
                        Button {
                            pick(item)
                        } label: {
                            row(
                                title: PathRanking.pathBasename(item.cwd),
                                subtitle: item.cwd,
                                icon: item.source == .history ? "clock.arrow.circlepath" : "folder",
                                trailing: trailingText(item),
                                selected: item.cwd == search.normalizedTyped
                            )
                        }
                        .accessibilityIdentifier("pathPicker.row")
                    }
                }
            }
            if sections.isEmpty, !search.typedIsUsable {
                Section {
                    Text(search.anyLoading ? "Looking…" : "Nothing matched. Type an absolute path to use it anyway.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("pathPicker.empty")
                }
            }
        }
        .listStyle(.plain)
    }

    private func row(
        title: String, subtitle: String, icon: String,
        trailing: String? = nil, selected: Bool = false
    ) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: 16)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(selected ? Theme.tint : .primary)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            Spacer(minLength: 4)
            if selected {
                Image(systemName: "checkmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.tint)
            } else if let trailing {
                Text(trailing)
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
            }
        }
        .contentShape(Rectangle())
    }

    private func trailingText(_ item: RankedPath) -> String? {
        if let history = item.history, let ago = NewSessionSheet.relativeLastUsed(history.lastUsed) {
            return ago
        }
        guard let host = item.host, !host.isEmpty else { return nil }
        return item.hostLabel ?? host
    }

    // MARK: - Candidates

    private var sections: [PathSection] { search.sections(options: options) }

    // MARK: - Selection

    private func pick(_ item: RankedPath) {
        // The wire wants "" for local; the ranker uses nil. One conversion point.
        onSelect(item.cwd, item.host ?? "")
        dismiss()
    }

    private func commitTyped() {
        guard search.typedIsUsable else { return }
        // A typed path has no host of its own, so it lands on whichever host the
        // filter names; "all hosts" means the primary box (the only host a path
        // can be assumed to exist on without a listing to prove otherwise).
        let host = (search.hostFilter.isEmpty || search.hostFilter == PathRanking.localHostKey) ? "" : search.hostFilter
        onSelect(search.normalizedTyped, host)
        dismiss()
    }

    // MARK: - Hosts

    private func hostLabel(_ key: String) -> String {
        if key == PathRanking.localHostKey { return "Mac" }
        return options?.hosts.first { $0.alias == key }?.label ?? key
    }
}
