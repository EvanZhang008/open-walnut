import Foundation
import Security

// The Mac app's updater, done with the system's own pieces. AppUpdateMachine.swift
// holds the state and decides; this does the I/O and keeps these rules:
//
// - a check 15 s after launch, then every 4 minutes; none while downloading;
// - downloads are never automatic: the user starts one (the rail's update item
//   or the app menu), and it ends with a verified copy of the new app;
// - one action at a time (check, download, install), through a single reservation;
// - install = stop the server (5 s budget), hand the swap to apply-update.sh and
//   quit; the script waits for this process, swaps the app, and opens it;
// - all of that is about this app's own edition (AppEdition). The other one is only looked for, and is
//   downloaded and put in place only on the person's click: downloadEdition, then changeEdition.
//
// What a download proves (Squirrel's own check): the new app satisfies the
// designated requirement of the app that is running, so only a build signed by
// the same developer, for the same bundle id, can replace it.

final class AppUpdater: NSObject, URLSessionDownloadDelegate, URLSessionTaskDelegate {
    enum Action: String { case check, download, install }

    /// Called on the main thread after every state change.
    var onStateChange: ((AppUpdateState) -> Void)?
    /// Install: stop the server (within the given seconds), then quit the app.
    var stopServerAndQuit: ((_ timeout: TimeInterval) -> Void)?
    /// The data home this app's server uses: apply-update.sh leaves its planned-restart marker there.
    var dataHome: (() -> String?)?
    /// The app that quits: this process, unless the updater runs beside it (the Electron app's
    /// launcher, desktop/electron/native/launcher/AppCore.swift).
    var appPid = ProcessInfo.processInfo.processIdentifier
    /// apply-update.sh keeps the old app until a new one that says when it starts did.
    let starts: AppUpdateStarts
    let edition: AppEdition

    private(set) var state: AppUpdateState
    private var active: Action?
    private var waiting: [() -> Void] = []
    private var configured = false
    private var quitting = false
    private let feedBase: String?
    private let startupDelay: TimeInterval
    private let pollInterval: TimeInterval
    let cacheRoot: URL
    private var pollTimer: Timer?
    private var startupTimer: Timer?
    private var downloadTask: URLSessionDownloadTask?
    private var downloadWanted: Wanted?
    private var downloadDone: ((Bool) -> Void)?
    private lazy var downloadSession = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    /// HEAD requests that stop at the first redirect (the /latest hop names the version).
    private lazy var probeSession = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    /// HEAD requests that follow redirects (a release asset's lives elsewhere).
    private lazy var assetSession = URLSession(configuration: .ephemeral)
    private let workQueue = DispatchQueue(label: "walnut.app-update", qos: .utility)
    private let log = DesktopLogger.shared

    override init() {
        let env = ProcessInfo.processInfo.environment
        let info = Bundle.main.infoDictionary ?? [:]
        let version = (info["CFBundleShortVersionString"] as? String) ?? "0.0.0"
        edition = AppEdition.of(info) ?? .swift
        #if arch(arm64)
        let appArch = "arm64"
        #else
        let appArch = "x64"
        #endif
        state = AppUpdateMachine.initial(
            currentVersion: version, hostArch: BundledRuntime.machineArch(), appArch: appArch,
            translated: BundledRuntime.sysctlFlag("sysctl.proc_translated"))
        // A release build names its feed in Info.plist; a test names its own server.
        let feed = env["WALNUT_UPDATE_FEED_URL"].flatMap { $0.isEmpty ? nil : $0 } ?? (info["WalnutUpdateFeed"] as? String)
        feedBase = feed.flatMap { $0.isEmpty ? nil : $0 }
        startupDelay = (env["WALNUT_UPDATE_STARTUP_DELAY_MS"].flatMap(Double.init) ?? 15_000) / 1000
        pollInterval = max(5, (env["WALNUT_UPDATE_POLL_MS"].flatMap(Double.init) ?? 240_000) / 1000)
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        cacheRoot = caches.appendingPathComponent("Walnut/Updates", isDirectory: true)
        starts = AppUpdateStarts(cacheRoot: cacheRoot)
        super.init()
    }

    // MARK: - Configure

    func configure() {
        let env = ProcessInfo.processInfo.environment
        let reason = AppUpdatePolicy.disabledReason(.init(
            hasFeed: feedBase != nil,
            hasStableSignature: Self.runningAppHasStableSignature(),
            disabledByEnv: ["1", "true", "yes"].contains((env["WALNUT_DISABLE_AUTO_UPDATE"] ?? "").lowercased()),
            bundlePath: Bundle.main.bundlePath))
        setState(AppUpdateMachine.base(state, disabledReason: reason))
        log.log("app_update_configured", fields: [
            "enabled": String(reason == nil), "reason": reason ?? "", "version": state.currentVersion,
            "feed": feedBase ?? "", "edition": edition.rawValue, "hostArch": state.hostArch, "appArch": state.appArch,
        ])
        guard reason == nil else { return }
        configured = true
        removeStaleDownloads()
        startupTimer = Timer.scheduledTimer(withTimeInterval: startupDelay, repeats: false) { [weak self] _ in
            self?.check(reason: "startup")
        }
        pollTimer = Timer.scheduledTimer(withTimeInterval: pollInterval, repeats: true) { [weak self] _ in
            self?.check(reason: "poll")
        }
    }

    // MARK: - Check

    /// Returns false when the check did not run (disabled, busy, quitting). `asked`: by the person.
    @discardableResult
    func check(reason: String, asked: Bool = false, done: ((Bool) -> Void)? = nil) -> Bool {
        guard configured, !quitting else { done?(false); return false }
        if state.status == .downloading {
            log.log("app_update_check_skipped", fields: ["reason": reason, "status": state.status.rawValue])
            done?(false); return false
        }
        guard tryStart(.check) else { done?(false); return false }
        setState(AppUpdateMachine.onCheckStart(state, checkedAt: Self.now()))
        log.log("app_update_checking", fields: ["reason": reason])
        resolveLatest(asked: asked) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let message):
                self.setState(AppUpdateMachine.onCheckFailure(self.state, message: message, checkedAt: Self.now()))
                self.log.log("app_update_check_failed", fields: ["message": message])
            case .none:
                self.setState(AppUpdateMachine.onNoUpdate(self.state, checkedAt: Self.now()))
            case .some(let version):
                let failed = self.starts.failed(version, self.edition)
                self.setState(AppUpdateMachine.onUpdateAvailable(self.state, version: version, checkedAt: Self.now(), didNotStart: failed))
                self.log.log("app_update_available", fields: ["version": version, "didNotStart": String(failed)])
            }
            self.finish(.check)
            done?(true)
        }
        return true
    }

    private enum Latest { case failure(String), none, some(String) }

    /// The newest release, when it is newer than this app and its DMG for this Mac is up.
    private func resolveLatest(asked: Bool, _ done: @escaping (Latest) -> Void) {
        guard let base = feedBase, let url = AppUpdateFeed.latestURL(base: base) else { done(.failure("No update feed.")); return }
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = "HEAD"
        probeSession.dataTask(with: req) { [weak self] _, response, error in
            guard let self = self else { return }
            var newest: String?
            // Whatever this check ends with: the way to the other edition depends on none of it.
            defer { self.lookForOtherEdition(newest, base: base) }
            if let error = error { done(.failure("Could not reach the update server: \(error.localizedDescription)")); return }
            guard let http = response as? HTTPURLResponse else { done(.failure("No answer from the update server.")); return }
            let location = (http.value(forHTTPHeaderField: "Location")).map { URL(string: $0, relativeTo: url)?.absoluteString ?? $0 }
            guard (300..<400).contains(http.statusCode), let loc = location else {
                // No release yet answers the list page itself (200) or 404.
                if http.statusCode == 200 || http.statusCode == 404 { done(.none) } else {
                    done(.failure("The update server answered \(http.statusCode)."))
                }
                return
            }
            guard let version = AppUpdateFeed.version(fromRedirect: loc) else { done(.none); return }
            newest = version
            guard AppUpdateVersion.isNewer(version, than: self.state.currentVersion) else { done(.none); return }
            // One that was put back because it did not start is offered only to the person who asks, and then
            // stays on offer; a newer one is as any other.
            guard asked || !self.starts.failed(version, self.edition) || (self.state.didNotStart && self.state.availableVersion == version) else { done(.none); return }
            // The release exists before its DMGs are attached (mac-app.yml runs after the
            // archives): until this Mac's is up, there is nothing to offer.
            guard let dmg = AppUpdateFeed.dmgURL(base: base, version: version, arch: self.state.hostArch, edition: self.edition) else { done(.none); return }
            var head = URLRequest(url: dmg, timeoutInterval: 30)
            head.httpMethod = "HEAD"
            self.assetSession.dataTask(with: head) { _, response, error in
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                DispatchQueue.main.async {
                    if let error = error { done(.failure("Could not reach the update server: \(error.localizedDescription)")) }
                    else if code == 200 { done(.some(version)) }
                    else if code == 404 {
                        self.log.log("app_update_dmg_pending", fields: ["version": version, "url": dmg.absoluteString])
                        done(.none)
                    } else { done(.failure("The update server answered \(code) for \(dmg.lastPathComponent).")) }
                }
            }.resume()
        }.resume()
    }

    /// Which release has the other edition for this Mac, for the page and the menu to offer. Its own
    /// requests, so a check waits for nothing more; nothing is asked once the newest is known to have it.
    private func lookForOtherEdition(_ newest: String?, base: String) {
        let other = edition.other
        let ask = AppUpdateMachine.otherEditionReleases(state, newest: newest).compactMap { version in
            AppUpdateFeed.dmgURL(base: base, version: version, arch: state.hostArch, edition: other).map { (version, $0) }
        }
        look(for: other, in: ask[...], unknown: false)
    }

    private func look(for other: AppEdition, in releases: ArraySlice<(String, URL)>, unknown: Bool, first: String? = nil) {
        guard let (version, dmg) = releases.first else {
            // No answer says nothing about a release, so the next check asks again.
            guard !unknown, let first else { return }
            setState(AppUpdateMachine.onOtherEdition(state, AppOtherEdition(edition: other, available: false, version: first))); return
        }
        var head = URLRequest(url: dmg, timeoutInterval: 30)
        head.httpMethod = "HEAD"
        assetSession.dataTask(with: head) { [weak self] _, response, _ in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            DispatchQueue.main.async {
                guard let self else { return }
                guard code == 200 else {
                    self.look(for: other, in: releases.dropFirst(), unknown: unknown || code != 404, first: first ?? version); return
                }
                let runs = AppUpdatePolicy.runs(on: ProcessInfo.processInfo.operatingSystemVersion, needs: other.minMacos)
                let found = AppOtherEdition(edition: other, available: runs, minMacos: runs ? nil : other.minMacos, version: version, didNotStart: self.starts.failed(version, other))
                self.setState(AppUpdateMachine.onOtherEdition(self.state, found))
                self.log.log("app_other_edition", fields: ["edition": other.rawValue, "version": version, "available": String(runs), "didNotStart": String(found.didNotStart)])
            }
        }.resume()
    }

    // Stop at the /latest redirect so its Location names the version. Downloads follow theirs.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(session === probeSession ? nil : request)
    }

    // MARK: - Download

    /// One app of one release.
    private struct Wanted {
        let version: String
        let edition: AppEdition
        var folder: String { edition.folder(version) }
    }

    /// `completed` once the new app is downloaded and verified. One that did not start here is downloaded
    /// only when the person asks for it (`didNotStart`), so it is tried once more.
    func download(done: @escaping (_ accepted: Bool, _ completed: Bool) -> Void) {
        guard configured, state.status == .available, let version = state.availableVersion else { done(false, false); return }
        guard tryStart(.download) else { done(false, false); return }
        starts.tryAgain(version, edition)
        setState(AppUpdateMachine.onDownloadStart(state))
        log.log("app_update_downloading", fields: ["version": version])
        fetch(Wanted(version: version, edition: edition)) { [weak self] failure in
            guard let self = self else { return }
            if let failure = failure {
                self.setState(AppUpdateMachine.onDownloadFailure(self.state, message: failure))
                self.log.log("app_update_download_failed", fields: ["version": version, "message": failure])
            } else {
                self.setState(AppUpdateMachine.onDownloadComplete(self.state, version: version))
                self.log.log("app_update_downloaded", fields: ["version": version])
            }
            self.finish(.download)
            done(true, failure == nil)
        }
    }

    /// The first half of a change, by the person's click: the other edition of the newest release that has it,
    /// which may be this very version, or an older one. The update's own state is back as it was once this ends.
    /// `why`: it was not accepted.
    func downloadEdition(done: @escaping (_ accepted: Bool, _ completed: Bool, _ why: String?) -> Void) {
        if afterCheck({ [weak self] in self?.downloadEdition(done: done) }) { return }
        guard configured, !quitting, AppUpdateMachine.canChange(state), let other = state.otherEdition, let version = other.version,
              tryStart(.download) else { done(false, false, AppUpdateMachine.whyNoChange(state)); return }
        starts.tryAgain(version, other.edition)
        let before = state
        setState(AppUpdateMachine.onChangeStart(state))
        log.log("app_edition_downloading", fields: ["edition": other.edition.rawValue, "version": version])
        fetch(Wanted(version: version, edition: other.edition)) { [weak self] failure in
            guard let self = self else { return }
            self.setState(failure.map { AppUpdateMachine.onChangeFailure(self.state, before: before, message: $0) }
                ?? AppUpdateMachine.onChangeDownloaded(self.state, before: before))
            self.log.log(failure == nil ? "app_edition_downloaded" : "app_edition_download_failed",
                         fields: ["edition": other.edition.rawValue, "version": version, "message": failure ?? ""])
            self.finish(.download)
            done(true, failure == nil, nil)
        }
    }

    /// Downloads and checks one app; nil once it is in the cache, else why not.
    private func fetch(_ wanted: Wanted, finish: @escaping (String?) -> Void) {
        // A copy already downloaded and verified (an earlier launch) is used as it is.
        if verifiedStage(wanted) != nil { finish(nil); return }
        guard let base = feedBase, let url = AppUpdateFeed.dmgURL(base: base, version: wanted.version, arch: state.hostArch, edition: wanted.edition) else {
            finish("No download for this Mac."); return
        }
        // The word for what was there before is not one for what comes now.
        try? FileManager.default.removeItem(at: verifiedFile(wanted))
        downloadWanted = wanted
        downloadDone = { [weak self] ok in
            guard let self = self else { return }
            if !ok { return }
            self.prepare(wanted, finish: finish)
        }
        pendingFailure = finish
        let task = downloadSession.downloadTask(with: URLRequest(url: url, timeoutInterval: 60))
        downloadTask = task
        task.resume()
    }

    private var pendingFailure: ((String?) -> Void)?

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        let percent = min(100, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite) * 100)
        if AppUpdateMachine.shouldBroadcastProgress(state, nextPercent: percent) {
            setState(AppUpdateMachine.onDownloadProgress(state, percent: percent))
        } else {
            state.downloadPercent = percent // kept current for the menu; pushed per 10%
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let wanted = downloadWanted else { return }
        let code = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            failDownload("The download answered \(code)."); return
        }
        // The file is removed when this returns: move it now.
        let dir = cacheRoot.appendingPathComponent(wanted.folder, isDirectory: true)
        let dmg = dir.appendingPathComponent(AppUpdateFeed.dmgName(arch: state.hostArch, edition: wanted.edition))
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: dmg)
            try FileManager.default.moveItem(at: location, to: dmg)
        } catch {
            failDownload("Could not keep the download: \(error.localizedDescription)"); return
        }
        let done = downloadDone
        downloadDone = nil
        self.downloadTask = nil
        done?(true)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard session === downloadSession, let error = error else { return }
        failDownload("The download stopped: \(error.localizedDescription)")
    }

    private func failDownload(_ message: String) {
        downloadDone = nil
        downloadTask = nil
        let fail = pendingFailure
        pendingFailure = nil
        fail?(message)
    }

    /// Mount the DMG, copy its Walnut.app out, check it is ours and the version
    /// we asked for. Off the main thread: a 300 MB copy takes seconds.
    private func prepare(_ wanted: Wanted, finish: @escaping (String?) -> Void) {
        pendingFailure = nil
        let version = wanted.version
        let dir = cacheRoot.appendingPathComponent(wanted.folder, isDirectory: true)
        let dmg = dir.appendingPathComponent(AppUpdateFeed.dmgName(arch: state.hostArch, edition: wanted.edition))
        let app = dir.appendingPathComponent("Walnut.app", isDirectory: true)
        let mount = dir.appendingPathComponent("mnt", isDirectory: true)
        let said = verifiedFile(wanted)
        let requirement = Self.runningAppRequirement()
        let bundleId = Bundle.main.bundleIdentifier
        workQueue.async { [weak self] in
            let failure = Self.unpack(dmg: dmg, mount: mount, into: app)
                ?? Self.verify(app: app, version: version, edition: wanted.edition, bundleId: bundleId, requirement: requirement)
            if failure == nil {
                try? FileManager.default.removeItem(at: dmg)
                FileManager.default.createFile(atPath: said.path, contents: Data(version.utf8))
            } else {
                try? FileManager.default.removeItem(at: app)
            }
            DispatchQueue.main.async { if self != nil { finish(failure) } }
        }
    }

    /// There while the app beside it is one that passed the check: gone before anything else takes its place.
    private func verifiedFile(_ wanted: Wanted) -> URL {
        cacheRoot.appendingPathComponent(wanted.folder, isDirectory: true).appendingPathComponent("verified")
    }

    private func verifiedStage(_ wanted: Wanted) -> URL? {
        let app = verifiedFile(wanted).deletingLastPathComponent().appendingPathComponent("Walnut.app", isDirectory: true)
        guard FileManager.default.fileExists(atPath: verifiedFile(wanted).path),
              FileManager.default.fileExists(atPath: app.path) else { return nil }
        return app
    }

    /// Older downloads (an update since installed, a release since replaced) go, so does every one of the
    /// other edition (the change that asked for it is over, and it would be one more app of 300 MB), and
    /// so does a copy an interrupted install left beside the app. The last
    /// swap's log stays, and its last line goes into desktop.log.
    private func removeStaleDownloads() {
        let fm = FileManager.default
        let current = state.currentVersion
        let target = Bundle.main.bundleURL
        let log = self.log
        workQueue.async { [cacheRoot, edition] in
            for name in (try? fm.contentsOfDirectory(atPath: cacheRoot.path)) ?? [] {
                guard let kept = AppEdition.download(folder: name), kept.edition != edition || !AppUpdateVersion.isNewer(kept.version, than: current) else { continue }
                try? fm.removeItem(at: cacheRoot.appendingPathComponent(name))
            }
            let parent = target.deletingLastPathComponent()
            for name in (try? fm.contentsOfDirectory(atPath: parent.path)) ?? [] where name.hasPrefix(".Walnut-") && name.hasSuffix(".app") {
                if AppEdition.download(folder: String(name.dropFirst(".Walnut-".count).dropLast(".app".count))) != nil { try? fm.removeItem(at: parent.appendingPathComponent(name)) }
            }
            let applyLog = cacheRoot.appendingPathComponent("apply-update.log")
            if let text = try? String(contentsOf: applyLog, encoding: .utf8),
               let last = text.split(separator: "\n").last {
                log.log("app_update_last_apply", fields: ["line": String(last)])
            }
        }
    }

    // MARK: - Install

    /// `failed` comes back only when the swap could not be prepared; on
    /// success the app quits and the new one opens.
    func install(done: @escaping (_ accepted: Bool, _ failed: Bool) -> Void) {
        guard !quitting, configured, AppUpdateMachine.isInstallable(state), let version = state.downloadedVersion else {
            done(false, false); return
        }
        guard tryStart(.install) else { done(false, false); return }
        let wanted = Wanted(version: version, edition: edition)
        guard let stage = verifiedStage(wanted) else {
            // The cache was cleared under it: offer the download again.
            var n = state
            n.downloadedVersion = nil
            n = AppUpdateMachine.onUpdateAvailable(n, version: version, checkedAt: Self.now())
            n.message = "The downloaded update is gone; download it again."
            n.errorContext = .download
            n.canRetry = true
            finish(.install)
            setState(n)
            done(true, true); return
        }
        swap(wanted, stage: stage, done: done) { [weak self] message in
            guard let self = self else { return }
            self.setState(AppUpdateMachine.onInstallFailure(self.state, message: message))
        }
    }

    /// The second half of a change: the other edition, once downloaded, takes this app's place.
    func changeEdition(done: @escaping (_ accepted: Bool, _ failed: Bool, _ why: String?) -> Void) {
        if afterCheck({ [weak self] in self?.changeEdition(done: done) }) { return }
        guard !quitting, configured, let other = state.otherEdition, other.step == .downloaded, let version = other.version,
              tryStart(.install) else { done(false, false, AppUpdateMachine.whyNoChange(state, swap: true)); return }
        let failed: (String) -> Void = { [weak self] message in
            guard let self = self else { return }
            self.setState(AppUpdateMachine.onChangeFailure(self.state, before: self.state, message: message))
        }
        let wanted = Wanted(version: version, edition: other.edition)
        guard let stage = verifiedStage(wanted) else {
            finish(.install)
            failed("The download is gone; download it again.")
            done(true, true, nil); return
        }
        swap(wanted, stage: stage, done: { done($0, $1, nil) }, failed: failed)
    }

    /// Puts the app at `stage` beside this one, starts apply-update.sh and has the app quit.
    private func swap(_ wanted: Wanted, stage: URL, done: @escaping (_ accepted: Bool, _ failed: Bool) -> Void, failed: @escaping (String) -> Void) {
        let target = Bundle.main.bundleURL
        let placed = target.deletingLastPathComponent().appendingPathComponent(".Walnut-\(wanted.folder).app", isDirectory: true)
        let said = verifiedFile(wanted)
        log.log("app_update_installing", fields: ["version": wanted.version, "edition": wanted.edition.rawValue, "target": target.path])
        workQueue.async { [weak self] in
            // Put next to the app first: if this folder is not ours to write, say so now,
            // while everything still runs, instead of after quitting. A rename when the
            // cache and the app share a volume (the usual case), a copy otherwise.
            let fm = FileManager.default
            try? fm.removeItem(at: placed)
            try? fm.removeItem(at: said)
            let moved = (try? fm.moveItem(at: stage, to: placed)) != nil
            let copy = moved ? (ok: true, output: "") : Self.run("/usr/bin/ditto", [stage.path, placed.path])
            DispatchQueue.main.async {
                guard let self = self else { return }
                let undo = {
                    if moved { try? fm.moveItem(at: placed, to: stage) } else { try? fm.removeItem(at: placed) }
                    fm.createFile(atPath: said.path, contents: Data(wanted.version.utf8))
                }
                guard copy.ok else {
                    undo()
                    let message = "Walnut cannot replace itself in \(target.deletingLastPathComponent().path). Move Walnut to the Applications folder, or download it again from the release page."
                    failed(message)
                    self.log.log("app_update_install_failed", fields: ["message": message, "detail": String(copy.output.prefix(300))])
                    self.finish(.install)
                    done(true, true)
                    return
                }
                guard self.launchApplyScript(target: target, placed: placed, wanted: wanted) else {
                    undo()
                    failed("Could not start the update.")
                    self.finish(.install)
                    done(true, true)
                    return
                }
                self.quitting = true
                self.pollTimer?.invalidate()
                self.startupTimer?.invalidate()
                done(true, false)
                self.stopServerAndQuit?(5)
            }
        }
    }

    private func launchApplyScript(target: URL, placed: URL, wanted: Wanted) -> Bool {
        guard let script = Bundle.main.path(forResource: "apply-update", ofType: "sh") else {
            log.log("app_update_install_failed", fields: ["message": "apply-update.sh missing from the app"])
            return false
        }
        // Run a copy: the original lives inside the bundle that is about to move.
        let copy = cacheRoot.appendingPathComponent("apply-update.sh")
        try? FileManager.default.createDirectory(at: cacheRoot, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: copy)
        guard (try? FileManager.default.copyItem(atPath: script, toPath: copy.path)) != nil else { return false }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = [copy.path, String(appPid), target.path, placed.path,
                          cacheRoot.appendingPathComponent("apply-update.log").path]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        var env = ProcessInfo.processInfo.environment
        if let home = dataHome?(), !home.isEmpty { env["OPEN_WALNUT_HOME"] = home }
        env["WALNUT_APPLY_UPDATE_STARTING"] = starts.mark(for: placed)?.path
        env["WALNUT_APPLY_UPDATE_FAILED"] = starts.failedMark(wanted.edition).path
        env["WALNUT_APPLY_UPDATE_VERSION"] = wanted.version
        proc.environment = env
        do { try proc.run() } catch {
            log.log("app_update_install_failed", fields: ["message": error.localizedDescription])
            return false
        }
        log.log("app_update_apply_started", fields: ["pid": String(proc.processIdentifier)])
        return true
    }

    // MARK: - The single action reservation

    var activeAction: Action? { active }

    private func tryStart(_ action: Action) -> Bool {
        if active != nil { return false }
        active = action
        return true
    }

    private func finish(_ action: Action) {
        if active == action { active = nil }
        guard action == .check, !waiting.isEmpty else { return }
        let next = waiting
        waiting = []
        // After what the check itself still says.
        DispatchQueue.main.async { next.forEach { $0() } }
    }

    /// A check runs by itself every few minutes: the person's step waits for the one that runs. False: none does.
    private func afterCheck(_ step: @escaping () -> Void) -> Bool {
        guard active == .check else { return false }
        waiting.append(step)
        return true
    }

    private func setState(_ next: AppUpdateState) {
        state = next
        onStateChange?(next)
    }

    func releaseURL(version: String) -> URL? {
        feedBase.flatMap { AppUpdateFeed.releaseURL(base: $0, version: version) }
    }

    // MARK: - Helpers

    static func now() -> String { ISO8601DateFormatter().string(from: Date()) }
}
