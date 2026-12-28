import XCTest

/// HOW EVERY UI TEST LAUNCHES THE APP, so that none of them talks to the server this
/// simulator happens to be paired to.
///
/// The hosted unit-test bundle is already safe: it runs INSIDE the app, `xcodebuild`
/// puts `XCTestConfigurationFilePath` in that process's environment, and `AppConfig`
/// pins the whole process at the discard port before the first request (see
/// `AppConfig.testBlackholeURL`). The app under XCUITest is a DIFFERENT process and
/// gets no such variable — deliberately, because a UI test may want to pair the app
/// against a fixture server of its own. The cost of that freedom was a plain
/// `xcodebuild test` sending live traffic at a dogfood pairing: `POST
/// /api/v1/client-logs`, `POST /api/v1/devices/self`, `GET /api/v1/human-inbox`, `GET
/// /api/v1/focus/tasks` and an SSE subscribe, all against the human's real server
/// (2026-09-12 gate).
///
/// So the default moves here, where every launch has to come through:
///
///  - a test that says nothing about a server gets the blackhole, and its fixtures come
///    from its own `-*-harness` launch arguments rather than from the network;
///  - a test that DOES pair itself (`BoardRingTapUITests`, `VoiceQuickActionUITests`
///    stand up throwaway servers) passes `-walnut.serverUrl` and keeps it — the helper
///    never overrides an explicit choice.
///
/// `UITestLaunchRatchetTests` fails if a launch is written by hand again.
enum UITestLaunch {

    /// The discard port (RFC 863) with nothing bound to it, so a loopback connect is
    /// REFUSED in microseconds. Fail-fast is the requirement: a blackhole that hung
    /// would trade live writes for a 30s URLSession timeout per call.
    static let blackholeURL = "http://127.0.0.1:9"

    /// The launch-argument name `AppConfig.serverURL` reads through `NSArgumentDomain`.
    static let serverURLArgument = "-walnut.serverUrl"

    /// Every launch keeps its device token apart from the real one
    /// (`KeychainHelper.Namespace`): "Try the demo" saves a pairing and "Leave demo"
    /// deletes one, and the Keychain they write is the simulator's, which no stage
    /// restores (2026-10-11).
    static let keychainArguments = ["-walnut.uiTestKeychain", "YES"]

    /// Every launch plays no sound (`AudioSilence`): the Simulator's audio is the Mac's
    /// speakers, and that Mac may have a person at it (2026-11-08).
    static let silentAudioArguments = ["-walnut.silentAudio", "YES"]

    /// The app opens on what the user left (`ViewMemory`: the tab, the page over an Org chat,
    /// the shelves and filters); a UI test starts with none of it kept, whatever the run before
    /// it left open, unless it tests that memory itself (`keepViewsArgument`).
    static let freshViewsArguments = ["-walnut.uiTestFreshViews", "YES"]
    static let keepViewsArgument = "-walnut.uiTestKeepViews"

    /// Every launch starts with no unsent thread Follow up (`ComposerDrafts`): the drafts
    /// outlive a launch on purpose, and tests reuse one simulator and the same thread ids.
    static let freshDraftArguments = ["-walnut.resetThreadFollowUps", "YES"]

    /// Every launch starts with no saved login (`SavedLogins`): pairing through the setup form
    /// saves one in the test Keychain namespace, which outlives the app. A test of the list
    /// across a relaunch passes `keepSavedLoginsArgument` instead.
    static let freshSavedLoginsArguments = ["-walnut.uiTestFreshSavedLogins", "YES"]
    static let keepSavedLoginsArgument = "-walnut.uiTestKeepSavedLogins"

    /// Every test starts with no copy of the server's data an earlier test left (the app's
    /// Caches, `LocalDataReset.eraseCachesForNewUITest`; every store paints its copy before it
    /// asks the server): tests share one simulator and the same fixture ids, and a Threads-off
    /// test opened the Threads an earlier test had read on (2026-11-26, CI run 45784774186).
    /// The value is this test's own (`TestCacheGeneration`), so a relaunch within the test keeps
    /// its copies (the cold offline tests read them there).
    static let cacheGenerationArgument = "-walnut.uiTestCacheGeneration"

    /// A paired launch sends its log lines every 2 s, uncompressed (`AppLog`), to the server the
    /// test pairs it to; `ChatPlaceFixtureServer` keeps them for the failure evidence.
    static let appLogArguments = ["-walnut.logUploadInterval", "2", "-walnut.logCompressionDisabled", "YES"]

    /// An app configured to reach nothing, plus whatever this test asked for.
    ///
    /// Not launched yet: a caller may still want to set `launchEnvironment` or take a
    /// reference before the app comes up.
    static func app(_ arguments: [String] = []) -> XCUIApplication {
        FailureEvidence.install()
        _ = UITestAppLog.shared
        let app = XCUIApplication()
        // An explicit pairing wins. Prepending unconditionally would leave two values
        // for one key in the argument domain and make the winner an ordering detail.
        let pinsItsOwnServer = arguments.contains(serverURLArgument)
        let keepsViews = arguments.contains(keepViewsArgument)
        let keepsLogins = arguments.contains(keepSavedLoginsArgument)
        let generation: [String] = [cacheGenerationArgument, TestCacheGeneration.current]
        // A paired app sends its log lines to the test's server often and plain, so a failure's
        // evidence holds them (`UITestAppLog`); a key the test set itself stays its own.
        let appLog = stride(from: 0, to: appLogArguments.count, by: 2)
            .filter { !arguments.contains(appLogArguments[$0]) }
            .flatMap { [appLogArguments[$0], appLogArguments[$0 + 1]] }
        app.launchArguments =
            (pinsItsOwnServer ? [] : [serverURLArgument, blackholeURL]) + (keepsViews ? [] : freshViewsArguments)
            + (keepsLogins ? [] : freshSavedLoginsArguments) + generation + (pinsItsOwnServer ? appLog : [])
            + freshDraftArguments + keychainArguments + silentAudioArguments + arguments
        // The app mirrors no log line onto stderr: XCTest's own lines for each query a test makes
        // (22 MB in one 36 s test) went there on the app's main thread (UITestStdio).
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        return app
    }

    /// The common case: configure, launch, hand it back.
    static func launch(_ arguments: [String] = []) -> XCUIApplication {
        let app = app(arguments)
        app.launch()
        return app
    }

    /// The paired server as a test hands it to the app, with a collapsed scheme put back.
    ///
    /// The `.xctestrun` held `https://demo.walnut.invalid`, yet the app paired by a test
    /// sent every request host-less: its request log showed `demo.walnut.invalid` as the
    /// first PATH segment, and the board sat offline (2026-10-09). The runner had been
    /// handed `https:/demo.walnut.invalid`, a URL with no host, which pairs nothing.
    static func pairedServer(_ raw: String) -> String {
        for scheme in ["https:/", "http:/"] where raw.hasPrefix(scheme) && !raw.hasPrefix(scheme + "/") {
            return scheme + "/" + raw.dropFirst(scheme.count)
        }
        return raw
    }

    /// Kill the app under test. Here so that no test needs to construct a bare
    /// `XCUIApplication()` of its own — that constructor is the one the ratchet forbids,
    /// because an app you can construct is an app you can launch unpinned.
    static func terminate() {
        XCUIApplication().terminate()
    }
}

extension XCUIApplication {
    /// Pairs on the setup page when the app opened on it (a Release build takes no token from the command line, so a
    /// test pairs it the way a person does). The app opens on that page or on its tabs, never one after the other
    /// (`WalnutApp`), so the tabs answer too: a wait for the page alone sat out its whole 5 s on every paired launch,
    /// 18 minutes over nine shards' logs (2026-12-28). `tests/scripts/ci-ios.test.ts` keeps every test on it.
    func pairIfAsked(_ token: String, deviceName: String? = nil) {
        let field = secureTextFields["setup.token"], tabs = tabBars.firstMatch
        _ = pollUntil(timeout: 5) { tabs.exists || field.exists }
        guard field.exists else { return }
        field.tap()
        field.typeWhole(token)
        let name = textFields["setup.deviceName"]
        if let deviceName, name.exists { name.tap(); name.typeWhole(deviceName) }
        buttons["setup.connect"].tap()
    }
}

/// One id per test case, for `UITestLaunch.cacheGenerationArgument`: every launch of one test
/// passes the same id, and the app drops its disk copies when the id is new to it. Installed by
/// the first launch; that test's start came before the install, so a missing id is made then.
final class TestCacheGeneration: NSObject, XCTestObservation {
    private static let shared: TestCacheGeneration = {
        let observer = TestCacheGeneration()
        XCTestObservationCenter.shared.addTestObserver(observer)
        return observer
    }()
    private var id: String?

    static var current: String {
        if let id = shared.id { return id }
        let id = UUID().uuidString
        shared.id = id
        return id
    }

    func testCaseWillStart(_ testCase: XCTestCase) { id = nil }
}

/// On a test's first failure (not a warning), attach what the screen showed and the app's element tree, so a
/// failure on a CI runner can tell "the test could not tap or read it" from "the app dropped
/// it" (ios-native/tests/ui-failure-evidence.py keeps both). XCTest records a screen video
/// but no screenshot at the failure. Installed by every launch through `UITestLaunch`.
final class FailureEvidence: NSObject, XCTestObservation {
    private static let shared: FailureEvidence = {
        let observer = FailureEvidence()
        XCTestObservationCenter.shared.addTestObserver(observer)
        return observer
    }()
    private var captured = false

    static func install() { _ = shared }

    func testCaseWillStart(_ testCase: XCTestCase) { captured = false }

    func testCase(_ testCase: XCTestCase, didRecord issue: XCTIssue) {
        // Only an issue that fails the test: a warning (Xcode's priority-inversion note as "Try
        // the demo" was tapped) took the one capture 90 s before the real failure, and the
        // pairing screen it showed read as the app signed out (CI, iOS 26.5, 2026-11-16).
        // Once per test: the captures below query the app, and a failed query records an
        // issue of its own.
        guard issue.isFailure, !captured else { return }
        captured = true
        let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screen.name = "failure-screen"
        screen.lifetime = .keepAlways
        testCase.add(screen)
        let app = XCUIApplication()
        if app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "failure-hierarchy"
            tree.lifetime = .keepAlways
            testCase.add(tree)
        }
        // After the screen and the tree, so both show the moment of the failure.
        attachAppLog(testCase)
    }

    /// The app's own lines up to the failure, when it sent them to a fixture server here: they
    /// tell a tap the app never got from one it acted on and then undid (CI 2026-12-05: a Back
    /// tap that left the page up, a push that never came).
    private func attachAppLog(_ testCase: XCTestCase) {
        guard UITestAppLog.shared.heard else { return }
        // The app moves lines to disk every 5 s and sends them every `appLogArguments` interval.
        _ = UITestAppLog.shared.waitForBatch(after: Date(), timeout: 9)
        let log = XCTAttachment(string: UITestAppLog.shared.text())
        log.name = "failure-app-log"
        log.lifetime = .keepAlways
        testCase.add(log)
    }
}

/// The app's own log lines as it sent them (`POST /api/v1/client-logs`) to a fixture server this
/// runner hosts (`ChatPlaceFixtureServer`), for `FailureEvidence`. Emptied as each test starts.
final class UITestAppLog: NSObject, XCTestObservation, @unchecked Sendable {
    static let shared: UITestAppLog = {
        let log = UITestAppLog()
        XCTestObservationCenter.shared.addTestObserver(log)
        return log
    }()
    private let lock = NSLock()
    private var started = Date()
    private var lines: [(at: Date, text: String)] = []
    private var lastBatchAt: Date?

    func testCaseWillStart(_ testCase: XCTestCase) {
        lock.lock(); defer { lock.unlock() }
        started = Date()
        lines.removeAll()
        lastBatchAt = nil
    }

    /// Whether this test's app sent any lines here.
    var heard: Bool { lock.lock(); defer { lock.unlock() }; return lastBatchAt != nil }

    /// One uploaded batch (ClientLogWire's JSON: `lines` of ts, subsystem, message, m_ fields).
    func note(_ body: Data) {
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let parse = ISO8601DateFormatter()
        parse.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var batch: [(at: Date, text: String)] = []
        for line in (object?["lines"] as? [[String: Any]]) ?? [] {
            guard let ts = line["ts"] as? String, let at = parse.date(from: ts) else { continue }
            let meta = line.filter { $0.key.hasPrefix("m_") }
                .sorted { $0.key < $1.key }
                .map { "\($0.key.dropFirst(2))=\(String(describing: $0.value).prefix(300))" }
                .joined(separator: " ")
            let row = "\(line["level"] as? String ?? "") \(line["subsystem"] as? String ?? "?"): \(line["message"] as? String ?? "") \(meta)"
            batch.append((at, Self.hidingCredentials(row)))
        }
        lock.lock(); defer { lock.unlock() }
        lines.append(contentsOf: batch)
        lastBatchAt = Date()
    }

    /// A value whose name says credential (`authorization=notDetermined`, `memoTokenTag=...`), shown
    /// as `<hidden>`. The evidence upload drops a whole text file that holds one such assignment
    /// (ios-native/tests/ui-failure-evidence.py, rule credential-assignment, the same names), and
    /// the push line `authorization=` took every paired failure's log with it (lane B, 2026-12-05).
    static let credentialPattern = #"((?:secret|token|passw(?:or)?d|api[_-]?key|access[_-]?key|auth)[\w.-]{0,64}["']?[ \t]{0,8}[:=][ \t]{0,8}["']?)[A-Za-z0-9+/_.~-]+"#
    private static let credential = try! NSRegularExpression(pattern: credentialPattern, options: [.caseInsensitive])

    static func hidingCredentials(_ row: String) -> String {
        credential.stringByReplacingMatches(
            in: row, range: NSRange(row.startIndex..., in: row), withTemplate: "$1<hidden>")
    }

    /// Waits until a batch arrives after `after`, or `timeout` passes; whether one did.
    func waitForBatch(after: Date, timeout: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            lock.lock(); let last = lastBatchAt; lock.unlock()
            if let last, last > after { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return false
    }

    /// The last 400 lines, oldest first, each at its seconds since the test began.
    func text() -> String {
        lock.lock(); defer { lock.unlock() }
        let shown = lines.sorted { $0.at < $1.at }.suffix(400)
        let rows = shown.map { String(format: "%+8.2fs ", $0.at.timeIntervalSince(started)) + $0.text }
        return rows.isEmpty ? "(no lines)" : rows.joined(separator: "\n")
    }
}
