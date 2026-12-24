#if DEBUG
import XCTest
@testable import Walnut

/// A UI test's first launch drops the caches an earlier test left; a relaunch in the same test
/// keeps its own (`LocalDataReset.eraseCachesForNewUITest`, passed by `UITestLaunch`).
/// 2026-11-26, CI run 45784774186: a Threads-off test opened the Threads sheet from the copies
/// of the test before it.
@MainActor
final class UITestCacheGenerationTests: XCTestCase {
    private var root: URL!
    private var suite: String!

    override func setUp() async throws {
        try await super.setUp()
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("ui-test-generation-\(UUID().uuidString)", isDirectory: true)
        suite = "ui-test-generation-\(UUID().uuidString)"
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
        UserDefaults().removePersistentDomain(forName: suite)
        try await super.tearDown()
    }

    /// Scratch folders standing in for the app's, with a server copy, a letter body and the
    /// HTTP cache's own folder in Caches.
    private func scratch() throws -> (LocalDataReset.Locations, UserDefaults) {
        let fm = FileManager.default
        let caches = root.appendingPathComponent("Caches", isDirectory: true)
        for dir in ["WalnutCache", "letter-bodies", Bundle.main.bundleIdentifier ?? "bundle"] {
            try fm.createDirectory(at: caches.appendingPathComponent(dir), withIntermediateDirectories: true)
        }
        try Data("[]".utf8).write(to: caches.appendingPathComponent("WalnutCache/tasks-list.json"))
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let locations = LocalDataReset.Locations(
            applicationSupport: root.appendingPathComponent("Support"), caches: caches,
            temporary: root.appendingPathComponent("tmp"), documents: root.appendingPathComponent("docs"),
            defaults: defaults, defaultsDomain: suite
        )
        return (locations, defaults)
    }

    private func names(_ locations: LocalDataReset.Locations) -> Set<String> {
        Set((try? FileManager.default.contentsOfDirectory(atPath: locations.caches.path)) ?? [])
    }

    func testANewTestErasesTheCachesAndARelaunchKeepsThem() throws {
        let (locations, defaults) = try scratch()
        let bundle = Bundle.main.bundleIdentifier ?? "bundle"
        defaults.set("test-1", forKey: LocalDataReset.uiTestGenerationArgument)

        let first = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertEqual(Set(first ?? []), ["WalnutCache", "letter-bodies"], "a new test's first launch kept an earlier test's copies")
        XCTAssertEqual(names(locations), [bundle], "the HTTP cache's folder is the sweep's to leave")

        try FileManager.default.createDirectory(at: locations.caches.appendingPathComponent("WalnutCache"), withIntermediateDirectories: true)
        XCTAssertNil(LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations), "a relaunch in the same test erased")
        XCTAssertTrue(names(locations).contains("WalnutCache"), "a relaunch lost the test's own copies")

        defaults.set("test-2", forKey: LocalDataReset.uiTestGenerationArgument)
        XCTAssertEqual(LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations), ["WalnutCache"])
    }

    func testANewTestForgetsTheSessionAnEarlierTestLeftOverTheChat() throws {
        let (locations, defaults) = try scratch()
        locations.defaults.set(Data("{}".utf8), forKey: ChatPlace.openSessionKey)
        defaults.set("test-1", forKey: LocalDataReset.uiTestGenerationArgument)
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertNil(locations.defaults.data(forKey: ChatPlace.openSessionKey), "a new test opened on the session an earlier test pushed")
        // A relaunch inside the test keeps the place it set.
        locations.defaults.set(Data("{}".utf8), forKey: ChatPlace.openSessionKey)
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertNotNil(locations.defaults.data(forKey: ChatPlace.openSessionKey), "a relaunch in the same test lost its chat place")
    }

    /// CI run 47677519449: a Brief an earlier test read wore no dot in the next test.
    func testANewTestForgetsTheMarksAnEarlierTestLeftInThePreferences() throws {
        let (locations, defaults) = try scratch()
        for key in LocalDataReset.perTestPreferenceKeys { locations.defaults.set("left by an earlier test", forKey: key) }
        defaults.set("test-1", forKey: LocalDataReset.uiTestGenerationArgument)
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        for key in LocalDataReset.perTestPreferenceKeys {
            XCTAssertNil(locations.defaults.object(forKey: key), "\(key) outlived the test that wrote it")
        }
        // A relaunch inside the test keeps what it marked.
        locations.defaults.set(["vp": "2026-12-06T00:00:00.000Z"], forKey: OrgBriefSeen.key)
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertNotNil(locations.defaults.object(forKey: OrgBriefSeen.key), "a relaunch in the same test lost the Brief it read")
    }

    /// CI run 51548800638: a recording an earlier test never sent was offered over the next test's tab bar.
    func testANewTestForgetsTheUnsentWorkAnEarlierTestLeft() throws {
        let (locations, defaults) = try scratch()
        let store = locations.applicationSupport.appendingPathComponent("WalnutDurable", isDirectory: true)
        let log = locations.applicationSupport.appendingPathComponent(try XCTUnwrap(LocalDataReset.logFiles.first))
        func leave() throws {
            try FileManager.default.createDirectory(at: store, withIntermediateDirectories: true)
            try Data("[]".utf8).write(to: store.appendingPathComponent("\(TalkOutbox.storeKey).json"))
        }
        try leave()
        try Data().write(to: log)
        defaults.set("test-1", forKey: LocalDataReset.uiTestGenerationArgument)
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.path), "an earlier test's unsent take reached a new test")
        XCTAssertTrue(FileManager.default.fileExists(atPath: log.path), "the log's own file is the log's to empty")
        // A relaunch inside the test keeps what it left unsent.
        try leave()
        _ = LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.path), "a relaunch in the same test lost its unsent take")
    }

    func testALaunchOutsideAUITestErasesNothing() throws {
        let (locations, defaults) = try scratch()
        XCTAssertNil(LocalDataReset.eraseCachesForNewUITest(defaults: defaults, locations: locations))
        XCTAssertTrue(names(locations).isSuperset(of: ["WalnutCache", "letter-bodies"]))
    }

    func testADisconnectKeepsTheTestsGeneration() {
        XCTAssertTrue(LocalDataReset.keptAcrossErase.contains(LocalDataReset.uiTestGenerationSeenKey))
    }
}
#endif
