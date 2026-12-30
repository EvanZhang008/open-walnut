/**
 * `Walnut --app-core`: what the Electron app that takes the installed app's place asks about this
 * Mac (desktop/electron/src/server/core.ts), in the lines of helper/HelperLine.swift. The answers
 * come from the Swift app's own files: the Walnut install.sh puts in place (BundledRuntime), the
 * checkout an older app built (AppBuiltCheckout), the `walnut` command (CommandLineTool), whose a
 * server is (ServerLockHolder) and the app's own update (AppUpdater).
 *
 * The server itself is the Electron app's child, never this program's: it ends with the app that
 * macOS shows (OPEN_WALNUT_EXIT_ON_ORPHAN). A server that is not that app's child is stopped only
 * here, by `reclaim`, `replace` and `adopt`, each of which looks again right before it does.
 *
 * It is the app's own program, so `Bundle.main`, its signature and its version are the app's: that
 * is what the updater compares a download with. It never opens a window. It ends with its input.
 */
import Foundation

let appCoreFlag = "--app-core"

/// What the app says of its setup (WalnutConfig in desktop/main.swift).
struct CoreSetup {
    let home: String
    let source: String
    let runtime: BundledRuntime?
    let appBuiltCheckout: String?

    init?(_ body: [String: Any]) {
        guard let home = body["walnutHome"] as? String, let source = body["walnutSourceDir"] as? String else { return nil }
        self.home = home
        self.source = source
        runtime = (body["runtimeDir"] as? String).map { BundledRuntime(installDir: $0) }
        appBuiltCheckout = body["appBuiltCheckout"] as? String
    }

    /// AppDelegate.isOwnServerCommand.
    func startsServer(_ command: String) -> Bool {
        if let old = appBuiltCheckout, AppBuiltCheckout.isOldAppServerCommand(command, sourceDir: old) { return true }
        if let runtime { return runtime.isServerCommand(command) }
        return BundledRuntime.isCheckoutServerCommand(command, sourceDir: source)
    }
}

/// An answer the person reads, or a request this app does not make.
struct CoreRefusal: Error { let words: String }

enum AppCoreOps {
    static let environment = ProcessInfo.processInfo.environment
    /// Follows CFFIXED_USER_HOME, as the Swift app does, so a test's home is this one too.
    static let userHome = NSHomeDirectory()

    static func carried() -> BundledRuntime.CarriedRelease? {
        Bundle.main.resourcePath.flatMap {
            BundledRuntime.carriedRelease(resources: $0, arch: BundledRuntime.machineArch(), list: BundledRuntime.listDirectory)
        }
    }

    // MARK: The setup

    /// What a launch does with the setup it kept (applicationDidFinishLaunching).
    static func saved(_ setup: CoreSetup) -> String {
        guard FileManager.default.fileExists(atPath: setup.home) else { return "none" }
        if setup.runtime == nil, AppBuiltCheckout.isOldAppLocation(walnutHome: setup.home, sourceDir: setup.source) { return "old-app" }
        return BundledRuntime.setupRuns(runtimeDir: setup.runtime?.installDir, sourceDir: setup.source) ? "runs" : "none"
    }

    /// A folder the person picked (pickExistingFolder).
    static func folder(_ path: String) -> String {
        let there = { FileManager.default.fileExists(atPath: $0) }
        if BundledRuntime.isBuiltCheckout(path) { return "checkout" }
        if there(AppBuiltCheckout.location(walnutHome: path) + "/dist/cli.js") { return "old-app" }
        return there(path + "/config.yaml") ? "data" : "empty"
    }

    /// The Walnut in `dir`, or where install.sh puts one when nil, beside the one this app carries.
    static func runtime(_ dir: String?) -> [String: Any] {
        let place = dir ?? BundledRuntime.installEnvironment(base: environment, home: userHome)["OPEN_WALNUT_INSTALL_DIR"]!
        let rt = BundledRuntime(installDir: place)
        let layout = rt.layout()
        let version = rt.installedVersion(layout: layout)
        let carries = carried()?.version
        let archive = layout == .archive
        var serving = "none"
        if let layout {
            switch BundledRuntime.servingUpdate(layout, installed: version) {
            case .selfUpdate: serving = "self-update"
            case .moveArchive: serving = "move-archive"
            case .none: break
            }
        }
        return [
            "dir": place, "link": rt.link, "installed": layout != nil, "version": version ?? NSNull(), "carried": carries ?? NSNull(),
            "upgrade": RuntimeUpgrade.shouldInstallCarried(carried: carries, installed: version, replacesArchive: archive),
            "keepsFound": layout != nil && RuntimeUpgrade.setupKeepsFound(carried: carries, installed: version, foundArchive: archive),
            "serving": serving,
        ]
    }

    /// How to start the server of this setup on `port`.
    static func launch(_ setup: CoreSetup, port: Int) throws -> [String: Any] {
        let launch: BundledRuntime.Launch
        let layout = setup.runtime?.layout()
        if let rt = setup.runtime {
            guard let layout else {
                throw CoreRefusal(words: "Walnut is no longer installed in \(rt.installDir). Choose Reset Setup... from the Walnut menu to install it again.")
            }
            launch = rt.serverLaunch(port: port, layout: layout)
        } else {
            let pin = BundledRuntime.bunPin(packageJson: FileManager.default.contents(atPath: setup.source + "/package.json"))
            guard let bun = findBun(pin: pin) else {
                throw CoreRefusal(words: "Running Walnut from the checkout at \(setup.source) needs Bun \(pin ?? "") or newer, and none was found.\n\nInstall it:\n  curl -fsSL https://bun.sh/install | bash\n\nor choose Reset Setup... from the Walnut menu to use the self-contained Walnut instead.")
            }
            launch = BundledRuntime.checkoutLaunch(bun: bun, sourceDir: setup.source, port: port)
        }
        let env = BundledRuntime.serverEnvironment(base: environment, userHome: userHome, dataHome: setup.home, launch: launch, runtime: setup.runtime, layout: layout)
        return ["executable": launch.executable, "arguments": launch.arguments, "directory": launch.directory,
                "env": env.filter { environment[$0.key] != $0.value }]
    }

    /// On PATH and in bun's and Homebrew's places, then what the login shell finds (findBunOrNil).
    private static func findBun(pin: String?) -> String? {
        let version = { (path: String) -> String? in
            guard let r = LocalProcess.run(path, ["--version"], cwd: "/tmp", timeout: 10), r.status == 0 else { return nil }
            return r.output
        }
        let runs = { FileManager.default.isExecutableFile(atPath: $0) }
        let known = BundledRuntime.bunCandidates(home: userHome, pathEnv: environment["PATH"])
        if let found = BundledRuntime.pickBun(candidates: known, pin: pin, fileExists: runs, version: version) { return found }
        let shell = LocalProcess.run("/bin/zsh", ["-l", "-c", "command -v bun 2>/dev/null"], timeout: 15)?.output.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let shell, shell.hasPrefix("/"), !known.contains(shell) else { return nil }
        return BundledRuntime.pickBun(candidates: [shell], pin: pin, fileExists: runs, version: version)
    }

    // MARK: Whose a server is

    /// AppDelegate.isWalnutServer.
    static func isWalnutServer(_ pid: Int32) -> Bool {
        guard pid > 1, LocalProcess.isAlive(pid), let line = LocalProcess.psLine(pid: pid), let ps = LocalProcess.parsePsLine(line) else { return false }
        return ServerLockHolder.isWalnutServerCommand(ps.command)
    }

    /// The live Walnut server that holds the data folder's lock, unless it is one of `not`.
    static func holder(home: String, not: [Int32]) -> Any {
        guard let found = ServerLockHolder.read(home: home), found.pid != getpid(), found.pid != getppid(), !not.contains(found.pid),
              isWalnutServer(found.pid) else { return NSNull() }
        return ["pid": Int(found.pid), "port": found.port ?? NSNull()] as [String: Any]
    }

    /// The server on `port` when it is the very one this app started on an earlier run and left
    /// behind: stopped (orphanedWalnutServerPid). `state`: none, stale (the kept pid is another
    /// program now), gone, alive (it did not end).
    static func reclaim(_ setup: CoreSetup, port: Int, recorded: Int32?) -> [String: Any] {
        guard let recorded, recorded > 1, recorded != getppid(), LocalProcess.listeners(port: port).first == recorded else { return ["state": "none"] }
        guard let line = LocalProcess.psLine(pid: recorded), let ps = LocalProcess.parsePsLine(line), setup.startsServer(ps.command) else { return ["state": "stale"] }
        DesktopLogger.shared.log("orphaned_server_reclaimed", fields: ["pid": String(recorded), "port": String(port)])
        return ["state": LocalProcess.stop(pid: recorded, grace: 8) ? "gone" : "alive", "pid": Int(recorded)]
    }

    /// The server on `port`, which says its login session ended: stopped (replaceEndedSessionServer).
    static func replace(home: String, port: Int, problems: String) -> [String: Any] {
        let locked = ServerLockHolder.read(home: home).flatMap { $0.port == port ? $0.pid : nil }
        guard let pid = locked ?? LocalProcess.listeners(port: port).first, pid != getppid(), isWalnutServer(pid) else { return ["state": "none"] }
        DesktopLogger.shared.log("ended_session_server_replaced", fields: ["pid": String(pid), "port": String(port), "problems": problems])
        return ["state": LocalProcess.stop(pid: pid, grace: 8) ? "gone" : "alive", "pid": Int(pid)]
    }

    // MARK: The checkout an older app built

    static func adopt(home: String, recorded: Int32?, ports: [Int]) -> [String: Any] {
        let source = AppBuiltCheckout.location(walnutHome: home)
        let runnable = FileManager.default.fileExists(atPath: source + "/dist/cli.js")
        let verdict = AppBuiltCheckout.check(sourceDir: source)
        let moves = AppBuiltCheckout.movesToRuntime(runnable: runnable, verdict: verdict)
        let stopped = moves ? AppBuiltCheckout.stopOldServers(sourceDir: source, recordedPid: recorded, ports: ports, checkoutIsAppBuilt: verdict == .appBuilt) : []
        var fields = ["home": home, "verdict": verdict.logValue, "runnable": String(runnable)]
        if !stopped.isEmpty { fields["stopped_old_server"] = stopped.map(String.init).joined(separator: ",") }
        DesktopLogger.shared.log(moves ? "app_built_checkout_migrated" : "user_checkout_kept", fields: fields)
        return ["moves": moves, "source": source, "removeLater": moves && AppBuiltCheckout.queuesRemoval(verdict), "stopped": stopped.map { Int($0) }]
    }

    /// Only asked once this app's own server has served (removeAppBuiltCheckoutIfServed). True: forget it.
    static func removeCheckout(_ setup: CoreSetup) -> Bool {
        guard let dir = setup.appBuiltCheckout, let rt = setup.runtime else { return false }
        let began = Date()
        let outcome = AppBuiltCheckout.removeIfServed(sourceDir: dir, walnutHome: setup.home, runtimeDir: rt.installDir, runtimeServed: true)
        var fields = ["dir": dir, "seconds": String(format: "%.1f", Date().timeIntervalSince(began))]
        var event = "app_built_checkout_removed"
        switch outcome {
        case .removed: break
        case .kept(let why): fields["reason"] = why; event = "app_built_checkout_kept"
        case .notYet(let why): fields["reason"] = why; event = "app_built_checkout_removal_deferred"
        }
        DesktopLogger.shared.log(event, fields: fields)
        return outcome.settled
    }

    // MARK: The walnut command

    /// `asked`: from the menu, which shows what came of it. nil: nothing to decide.
    static func walnutCommand(_ setup: CoreSetup?, asked: Bool) -> String? {
        let runtimeCommand = setup?.runtime.flatMap { rt in rt.layout().map { rt.command(layout: $0) } }
        guard let setup, let target = CommandLineTool.target(runtimeCommand: runtimeCommand, sourceDir: setup.runtime == nil ? setup.source : nil) else {
            return asked ? "Walnut is not set up yet." : nil
        }
        let tool = CommandLineTool(home: userHome)
        if !asked && !tool.needsCheck(target: target) { return nil }
        let (outcome, view) = tool.check(target: target)
        DesktopLogger.shared.log("walnut_command_checked", fields: outcome.logFields(shellAnswered: view != nil))
        return outcome.summary
    }
}

/// install.sh. The setup screen's run is kept, since the person can leave it for another setup.
final class CoreInstall {
    private let lock = NSLock()
    private var setupProcess: Process?

    /// `what`: `setup` (the first install), `upgrade` (the carried one over an older one) or `move`
    /// (the newest release's file in place of a Node archive, while its server runs).
    func run(_ what: String, dir: String) throws -> [String: Any] {
        guard let script = Bundle.main.path(forResource: "install", ofType: "sh") else {
            throw CoreRefusal(words: "This copy of Walnut.app is missing its installer (Contents/Resources/install.sh). Download it again from \(AppUpdateFeed.defaultBase)/latest")
        }
        let forScreen = what == "setup"
        var base = AppCoreOps.environment
        base["OPEN_WALNUT_INSTALL_DIR"] = dir
        let env = BundledRuntime.installEnvironment(base: base, home: AppCoreOps.userHome, carried: what == "move" ? nil : AppCoreOps.carried())
        var mine: Process?
        let result = BundledRuntime.runInstaller(script: script, environment: env, onStart: { [self] process in if forScreen { mine = process; keep(process) } }) { now in
            guard forScreen else { return }
            HelperOutput.write(HelperLine.event("install", ["status": now.status, "fraction": now.fraction ?? NSNull()]))
        }
        if let mine { forget(mine) }
        let rt = BundledRuntime(installDir: dir)
        return ["ok": result.success, "output": String(result.output.suffix(200_000)), "installed": rt.isInstalled(),
                "version": rt.installedVersion(layout: rt.layout()) ?? NSNull()]
    }

    private func keep(_ process: Process) {
        lock.lock()
        setupProcess = process
        lock.unlock()
    }

    /// Only its own: the person may have left this install, and another one runs.
    private func forget(_ process: Process) {
        lock.lock()
        if setupProcess === process { setupProcess = nil }
        lock.unlock()
    }

    /// The setup screen's install only: this program started it.
    func stop() {
        lock.lock()
        let process = setupProcess
        setupProcess = nil
        lock.unlock()
        if let process, process.isRunning { process.terminate() }
    }
}

/// The app's update, for the page's `walnutUpdate` requests and the menu (AppUpdateBridge.swift).
/// On the main thread, as in the Swift app.
final class CoreUpdate {
    private let updater = AppUpdater()
    private var home: String?

    func start() {
        updater.appPid = getppid()
        updater.dataHome = { [weak self] in self?.home }
        updater.onStateChange = { HelperOutput.write(HelperLine.event("update", ["state": Self.object($0)])) }
        // The swap waits for the app: it stops its server and quits.
        updater.stopServerAndQuit = { HelperOutput.write(HelperLine.event("quit-for-update", ["seconds": $0])) }
        updater.configure()
    }

    /// The app shows its first window, or the person quits it: an update to it has worked.
    func started() { updater.starts.started() }

    static func object(_ state: AppUpdateState) -> Any {
        (try? JSONSerialization.jsonObject(with: Data(state.json().utf8))) ?? NSNull()
    }

    func take(_ op: String, home: String?, version: String?, done: @escaping (Any?) -> Void) {
        self.home = home
        let reply = { [updater] (fields: [String: Any]) in
            var out = fields
            out["state"] = Self.object(updater.state)
            out["installable"] = AppUpdateMachine.isInstallable(updater.state)
            done(out)
        }
        switch op {
        case "getState": reply([:])
        case "check": updater.check(reason: "app", asked: true) { reply(["checked": $0]) }
        case "download": updater.download { reply(["accepted": $0, "completed": $1]) }
        case "downloadEdition": updater.downloadEdition { reply(["accepted": $0, "completed": $1, "why": $2 ?? ""]) }
        case "changeEdition": updater.changeEdition { reply(["accepted": $0, "completed": false, "failed": $1, "why": $2 ?? ""]) }
        case "install": updater.install { reply(["accepted": $0, "completed": false, "failed": $1]) }
        case "release": done(updater.releaseURL(version: version ?? "")?.absoluteString)
        default: done(nil)
        }
    }
}

private func coreAnswer(_ request: HelperRequest, _ install: CoreInstall) throws -> Any? {
    let body = request.fields
    let setup = (body["setup"] as? [String: Any]).flatMap { CoreSetup($0) }
    let recorded = (body["recorded"] as? Int).flatMap { Int32(exactly: $0) }
    func need<T>(_ value: T?) throws -> T {
        guard let value else { throw CoreRefusal(words: "not a request this app makes: \(request.op)") }
        return value
    }
    func port() throws -> Int { try need(HelperRequest.port(body["port"])) }
    func home() throws -> String { try need(body["home"] as? String) }
    switch request.op {
    case "ping": return nil
    case "saved": return AppCoreOps.saved(try need(setup))
    case "folder": return AppCoreOps.folder(try need(body["path"] as? String))
    case "runtime": return AppCoreOps.runtime(body["dir"] as? String)
    case "launch": return try AppCoreOps.launch(try need(setup), port: try port())
    case "holder": return AppCoreOps.holder(home: try home(), not: (body["not"] as? [Int] ?? []).compactMap { Int32(exactly: $0) })
    case "is-server": return AppCoreOps.isWalnutServer(try need((body["pid"] as? Int).flatMap { Int32(exactly: $0) }))
    case "reclaim": return AppCoreOps.reclaim(try need(setup), port: try port(), recorded: recorded)
    case "replace": return AppCoreOps.replace(home: try home(), port: try port(), problems: body["problems"] as? String ?? "")
    case "adopt": return AppCoreOps.adopt(home: try home(), recorded: recorded, ports: body["ports"] as? [Int] ?? [])
    case "remove-checkout": return AppCoreOps.removeCheckout(try need(setup))
    case "walnut-command": return AppCoreOps.walnutCommand(setup, asked: body["asked"] as? Bool == true)
    case "install": return try install.run(try need(body["what"] as? String), dir: try need(body["dir"] as? String))
    case "install-stop": install.stop(); return nil
    case "planned-restart": writeAppUpdatePlannedRestart(home: try home()); return nil
    default: throw CoreRefusal(words: "unknown request")
    }
}

func runAppCoreIfRequested(_ args: [String] = CommandLine.arguments) {
    guard args.count == 2, args[1] == appCoreFlag else { return }
    signal(SIGPIPE, SIG_IGN)
    let install = CoreInstall()
    let update = CoreUpdate()
    // Each request on a thread of its own: an install takes minutes, and a look at a server waits for `ps`.
    Thread.detachNewThread {
        while let line = readLine() {
            guard let request = HelperRequest.parse(line) else {
                DesktopLogger.shared.log("core_line_unread", fields: ["bytes": String(line.utf8.count)])
                continue
            }
            let done = { (value: Any?) in HelperOutput.write(HelperLine.answer(request.id, value: value)) }
            // Here and now: the app may be quitting, and this loop ends with its input.
            if request.op == "started" { update.started(); done(nil); continue }
            if request.op == "update" {
                let body = request.fields
                DispatchQueue.main.async {
                    update.take(body["op"] as? String ?? "", home: body["home"] as? String, version: body["version"] as? String, done: done)
                }
                continue
            }
            Thread.detachNewThread {
                do { done(try coreAnswer(request, install)) } catch {
                    HelperOutput.write(HelperLine.refusal(request.id, (error as? CoreRefusal)?.words ?? error.localizedDescription))
                }
            }
        }
        install.stop()
        exit(0)
    }
    update.start()
    while true { RunLoop.main.run() }
}
