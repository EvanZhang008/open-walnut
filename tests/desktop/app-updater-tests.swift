import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The Mac app's updater itself (desktop/AppUpdater.swift) against a releases page that changes under it
// (tests/fixtures/releases-page.mjs), without an app: which release it takes the other edition from while the
// newest one still builds its files, a press that meets a running check, and the marks of versions that did
// not start. Compiled with AppUpdateMachine.swift by scripts/test-desktop.sh. What only an app can answer
// (its signature, unpacking a DMG) is stood in for below; no app is made, opened or replaced.

final class DesktopLogger {
    static let shared = DesktopLogger()
    func log(_ event: String, fields: [String: String] = [:]) {}
}
enum BundledRuntime {
    static func machineArch() -> String { "arm64" }
    static func sysctlFlag(_ name: String) -> Bool { false }
}
extension AppUpdater {
    static func runningAppHasStableSignature() -> Bool { true }
    static func runningAppRequirement() -> String? { nil }
    static func run(_ tool: String, _ args: [String]) -> (ok: Bool, output: String) { (false, "") }
    static func unpack(dmg: URL, mount: URL, into app: URL) -> String? {
        try? FileManager.default.createDirectory(at: app, withIntermediateDirectories: true)
        return nil
    }
    static func verify(app: URL, version: String, edition: AppEdition, bundleId: String?, requirement: String?) -> String? { nil }
}

@main
enum AppUpdaterTests {
    typealias Answer = (accepted: Bool, second: Bool, why: String?)
    static let mine = "Walnut-arm64.dmg", other = "Walnut-Chromium-arm64.dmg"

    /// The newest version, then the files that are up.
    static func page(_ newest: String, _ files: String...) {
        try! ([newest] + files).joined(separator: "\n").write(toFile: ProcessInfo.processInfo.environment["RELEASES_PAGE"]!, atomically: true, encoding: .utf8)
    }
    static func turn(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
    static func wait(_ over: () -> Bool) {
        let end = Date().addingTimeInterval(30)
        while !over() { precondition(Date() < end, "nothing came"); turn(0.02) }
    }
    static func start() -> AppUpdater {
        let u = AppUpdater()
        // configure() deletes old downloads: only ever this test's own. Foundation says /var where the shell's
        // pwd -P says /private/var: both are read the same way.
        let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["APP_UPDATER_TEST_HOME"]!).resolvingSymlinksInPath().path
        let cache = u.cacheRoot.resolvingSymlinksInPath().path
        precondition(cache.hasPrefix(home + "/"), "not this test's home: \(cache) is not in \(home)")
        u.configure()
        return u
    }
    /// A check, and what it finds out beside its answer.
    static func check(_ u: AppUpdater, asked: Bool = false) {
        var over = false
        precondition(u.check(reason: "test", asked: asked) { _ in over = true })
        wait { over }
        turn(0.5)
    }
    static func downloadOther(_ u: AppUpdater) -> Answer {
        var got: Answer?
        u.downloadEdition { got = ($0, $1, $2) }
        wait { got != nil }
        return got!
    }

    static func main() {
        // A test app has no Info.plist: it is 0.0.0, the Swift app.
        page("0.1.0", "v0.0.0/\(other)")
        var u = start()
        check(u)
        precondition(u.state.otherEdition?.available == true && u.state.otherEdition?.version == "0.0.0", "a fresh start while the newest release builds: the app's own release has it")
        precondition(downloadOther(u) == (true, true, nil) && u.state.otherEdition?.step == .downloaded)
        check(u)
        check(u)
        page("0.1.0")
        check(u)
        precondition(u.state.otherEdition?.step == .downloaded, "a release without the file takes nothing away")
        page("0.1.0", "v0.1.0/\(other)")
        check(u)
        precondition(u.state.otherEdition?.version == "0.1.0" && u.state.otherEdition?.step == nil, "the newest that has it is the one on offer")

        // A press waits for the check that runs, then goes on; one that cannot says why.
        var got: Answer?
        precondition(u.check(reason: "poll"))
        u.downloadEdition { got = ($0, $1, $2) }
        precondition(got == nil && u.activeAction == .check)
        wait { got != nil }
        precondition(got! == (true, true, nil) && u.state.otherEdition?.step == .downloaded)
        let stage = u.cacheRoot.appendingPathComponent("0.1.0-chromium")
        precondition(FileManager.default.fileExists(atPath: stage.appendingPathComponent("verified").path))
        // Something else took what was downloaded: the word for it does not vouch for what comes next.
        try! FileManager.default.removeItem(at: stage.appendingPathComponent("Walnut.app"))
        u.downloadEdition { _, _, _ in }
        precondition(!FileManager.default.fileExists(atPath: stage.appendingPathComponent("verified").path))
        var refused: Answer?
        u.changeEdition { refused = ($0, $1, $2) }
        precondition(refused?.accepted == false && refused?.why?.isEmpty == false)
        wait { u.state.otherEdition?.step == .downloaded }
        // No apply-update.sh here, so the swap cannot start: the app stays, and what was downloaded is still good.
        refused = nil
        u.changeEdition { refused = ($0, $1, $2) }
        wait { refused != nil }
        precondition(refused! == (true, true, nil) && u.state.errorContext == .change)
        precondition(FileManager.default.fileExists(atPath: stage.appendingPathComponent("Walnut.app").path))
        precondition(FileManager.default.fileExists(atPath: stage.appendingPathComponent("verified").path))

        // Both editions of 0.1.0 were put back here once.
        page("0.1.0", "v0.1.0/\(mine)", "v0.1.0/\(other)")
        for edition in AppEdition.allCases { try! "0.1.0\n".write(to: u.starts.failedMark(edition), atomically: true, encoding: .utf8) }
        u = start()
        check(u)
        precondition(u.state.status == .upToDate && u.state.otherEdition?.didNotStart == true, "a poll passes over it")
        precondition(downloadOther(u).accepted && u.starts.failed("0.1.0", .swift) && !u.starts.failed("0.1.0", .chromium), "one mark for each edition")
        check(u)
        precondition(u.state.status == .upToDate, "so nothing offers this one's by itself")
        check(u, asked: true)
        precondition(u.state.status == .available && u.state.didNotStart && u.starts.failed("0.1.0", .swift), "asking shows it, marked, and tries nothing")
        check(u)
        precondition(u.state.status == .available && u.state.didNotStart, "it stays on offer")
        var done: Bool?
        u.download { done = $1 }
        wait { done != nil }
        precondition(done == true && u.state.status == .downloaded && !u.state.didNotStart && !u.starts.failed("0.1.0", .swift), "the person's own try takes the mark off")
        print("app-updater-tests: ok")
    }
}
