import Foundation
import Observation

/// Search folders on every host, or type a path: the ranked candidate set the web console's
/// path selector uses, shared by the folder picker (`SessionPathPicker`) and the new-task
/// sheet's Where sheet (`WhereSheet`).
///
/// The four input states (browse / dir-browse / segment / scoped-search), the frecency-decayed
/// history, the admission rule and the `host::cwd` identity are `Core/PathRanking.swift`'s (a port
/// of the web's `ranking.ts`). This holds what both sheets need around them: the typed text, the
/// host filter, and the live listing of the typed path's folder on each host, fetched in parallel
/// so one slow SSH host never holds up the rest, with an epoch guard so a slow reply never
/// overwrites newer input (the web's useLiveDirs).
///
/// Degrade, never block: launch options may be missing and a live listing may fail per host; a
/// typed absolute path is still usable (`typedIsUsable`).
@MainActor
@Observable
final class PathSearchEngine {
    var text = ""
    /// "" = every host, "__local__" = the Mac, else an alias.
    var hostFilter = ""
    /// Live listings keyed by host key ("__local__" / alias).
    private(set) var live: [String: HostListing] = [:]

    @ObservationIgnored private var listTask: Task<Void, Never>?
    /// Bumped per debounce fire; a stale response is dropped.
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private let api = WalnutAPI()

    struct HostListing: Equatable {
        enum Status: Equatable { case loading, done, failed(String) }
        var status: Status
        var parent: String = ""
        var exists: Bool = true
        var dirs: [String] = []
    }

    static let debounce = Duration.milliseconds(180)

    // MARK: The typed text

    var state: PathInputState { PathInput.classifyInput(text) }

    /// Space ambiguity ("/a/b my dir") resolved against the live children of the base, so a real
    /// folder whose name contains a space stays a PATH.
    var resolvedState: PathInputState {
        let children = live.values.filter { $0.status == .done }.flatMap(\.dirs)
        return PathInput.resolveSpaceAmbiguity(state: state, childrenOfBase: children)
    }

    var normalizedTyped: String { PathInput.trimmedDir(text) }

    /// Same absolute-path gate the server enforces, applied before Start so a doomed launch
    /// never becomes an opaque session error later.
    var typedIsUsable: Bool {
        normalizedTyped.hasPrefix("/") && normalizedTyped.count > 1
    }

    /// The host keys whose listing failed.
    var failedHosts: [String] {
        live.filter { if case .failed = $0.value.status { return true } else { return false } }.keys.sorted()
    }

    var anyLoading: Bool {
        live.values.contains { $0.status == .loading }
    }

    /// The typed folder's parent was listed on `key` and the folder is not in it (or the parent
    /// itself is not there): it does not exist there. nil: no verdict (no listing, still loading,
    /// it failed, or the listing is of another folder, one typed before this edit).
    func typedExists(on key: String) -> Bool? {
        Self.typedExists(typed: typedIsUsable ? normalizedTyped : nil, listing: live[key])
    }

    /// `typedExists`'s rule on its own, for the tests: only a listing of the typed path's parent
    /// or of the path itself gives a verdict.
    nonisolated static func typedExists(typed: String?, listing: HostListing?) -> Bool? {
        guard let typed, let listing, listing.status == .done else { return nil }
        let parent = PathInput.trimmedDir((typed as NSString).deletingLastPathComponent)
        let listed = PathInput.trimmedDir(listing.parent)
        guard listed == typed || listed == parent else { return nil }
        if !listing.exists { return false }
        if listed == typed { return true }
        return listing.dirs.contains { PathInput.trimmedDir($0) == typed }
    }

    // MARK: Candidates

    /// History (frequent dirs) + live children, filtered by the host filter, fed to the shared
    /// ranker. Exactly the web's candidate assembly.
    func candidates(options: SessionLaunchOptions?) -> [PathCandidate] {
        var out: [PathCandidate] = []
        var seen = Set<String>()

        let historyEntries = (options?.dirs ?? []).filter { passesHostFilter(PathRanking.hostKey($0.host)) }
        var historyByKey: [String: SessionLaunchOptions.Dir] = [:]
        for dir in historyEntries {
            historyByKey[PathRanking.pathChipKey(dir: dir)] = dir
        }

        // Live children first so a directory that is BOTH live and historical is emitted once,
        // as a live row carrying its history (marker + frecency).
        for (key, listing) in live {
            guard passesHostFilter(key), listing.status == .done else { continue }
            let parent = listing.parent.hasSuffix("/") ? listing.parent : listing.parent + "/"
            for cwd in listing.dirs {
                let chipKey = PathRanking.pathChipKey(cwd: cwd, host: key == PathRanking.localHostKey ? nil : key)
                guard !seen.contains(chipKey) else { continue }
                seen.insert(chipKey)
                let relative = cwd.hasPrefix(parent) ? String(cwd.dropFirst(parent.count)) : cwd
                let depth = max(1, relative.split(separator: "/").count)
                let hist = historyByKey[chipKey]
                out.append(PathCandidate(
                    cwd: cwd,
                    host: key == PathRanking.localHostKey ? nil : key,
                    hostLabel: hist?.hostLabel ?? Self.remoteLabel(key, options: options),
                    source: .live,
                    depth: depth,
                    history: hist.map { .init(count: $0.count, lastUsed: $0.lastUsed) }
                ))
            }
        }

        for dir in historyEntries {
            let chipKey = PathRanking.pathChipKey(dir: dir)
            guard !seen.contains(chipKey) else { continue }
            seen.insert(chipKey)
            out.append(PathCandidate(
                cwd: dir.cwd,
                host: dir.host.isEmpty ? nil : dir.host,
                hostLabel: dir.hostLabel,
                source: .history,
                depth: 0,
                history: .init(count: dir.count, lastUsed: dir.lastUsed)
            ))
        }
        return out
    }

    /// The ranked candidates in sections, by host while no host filter narrows them.
    func sections(options: SessionLaunchOptions?) -> [PathSection] {
        let ranked = PathRanking.rankCandidates(state: resolvedState, candidates: candidates(options: options))
        var activity: [String: Int] = [:]
        for dir in options?.dirs ?? [] {
            activity[PathRanking.hostKey(dir.host), default: 0] += dir.count
        }
        return PathRanking.buildSections(ranked: ranked, hostGrouping: hostFilter.isEmpty, hostActivity: activity)
    }

    // MARK: Listing

    /// List the typed path's folder on every target host, after the debounce.
    func scheduleListing(options: SessionLaunchOptions?) {
        listTask?.cancel()
        epoch += 1
        let myEpoch = epoch
        guard let parent = PathInput.parentDirOf(resolvedState), parent.count >= 2 else {
            // browse mode: history only, nothing to list.
            if !live.isEmpty { live = [:] }
            return
        }
        let targets = listingTargets(options: options)
        guard !targets.isEmpty else { return }
        let api = self.api
        listTask = Task { [weak self] in
            try? await Task.sleep(for: PathSearchEngine.debounce)
            guard let self, !Task.isCancelled, myEpoch == self.epoch else { return }
            self.live = Dictionary(uniqueKeysWithValues: targets.map { ($0, HostListing(status: .loading)) })
            await withTaskGroup(of: (String, HostListing).self) { group in
                for key in targets {
                    group.addTask {
                        do {
                            let listing = try await api.listDirs(
                                prefix: parent,
                                host: key == PathRanking.localHostKey ? nil : key
                            )
                            return (key, HostListing(status: .done, parent: listing.parent,
                                                     exists: listing.exists, dirs: listing.dirs))
                        } catch {
                            return (key, HostListing(status: .failed(error.localizedDescription)))
                        }
                    }
                }
                for await (key, listing) in group {
                    // Epoch guard on EVERY arrival: the group outlives a keystroke.
                    guard myEpoch == self.epoch else { continue }
                    self.live[key] = listing
                }
            }
        }
    }

    func cancel() { listTask?.cancel() }

    private func listingTargets(options: SessionLaunchOptions?) -> [String] {
        if !hostFilter.isEmpty { return [hostFilter] }
        var keys = [PathRanking.localHostKey]
        for host in options?.hosts ?? [] where !host.alias.isEmpty {
            keys.append(host.alias)
        }
        return keys
    }

    // MARK: Hosts

    func passesHostFilter(_ key: String) -> Bool {
        hostFilter.isEmpty || hostFilter == key
    }

    static func remoteLabel(_ key: String, options: SessionLaunchOptions?) -> String? {
        guard key != PathRanking.localHostKey else { return nil }
        return options?.hosts.first { $0.alias == key }?.label
    }
}
