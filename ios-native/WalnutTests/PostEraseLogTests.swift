import Foundation
import XCTest
@testable import Walnut

/// After Disconnect (or Leave demo) erases the app's data, the app keeps logging
/// into a fresh log. Those lines must name nothing of the pairing just erased
/// (App Store gate, 2026-10-01): the unregister result carried a 12-character
/// push token prefix, and the heartbeat kept the old screen name, crumb trail
/// and main-thread work trail.
@MainActor
final class PostEraseLogTests: XCTestCase {
    override func tearDown() async throws {
        FreezeContext.shared.eraseHistory()
    }

    func testTheEraseClearsWhatTheHeartbeatSamples() throws {
        let context = FreezeContext.shared
        context.setScreen("tasks")
        context.setScreen("session:s-crash1")
        context.note("send", 42)
        context.setHistoryRows(549, on: .session("s-crash1"))
        context.setDraftChars(17)
        let started = context.beginWork("tasks.loadSessions", count: 549)
        _ = context.endWork(startedAt: started)
        _ = context.beginWork("tasks.load", count: 66)
        let before = context.snapshotMeta()
        XCTAssertTrue(before["ctxScreen"]?.contains("s-crash1") == true, "the setup did not take")

        let scratch = try LocalDataResetTests.scratchLocations()
        defer { try? FileManager.default.removeItem(at: scratch.root) }
        let saved = LocalDataReset.registrationForTesting
        defer { LocalDataReset.registrationForTesting = saved }
        LocalDataReset.registrationForTesting = (nil, nil, nil, nil, nil)
        LocalDataReset.eraseAll(reason: "test", locations: scratch.locations)

        let after = context.snapshotMeta()
        XCTAssertEqual(after["ctxScreen"], "?")
        XCTAssertEqual(after["ctxTrail"], "-")
        XCTAssertEqual(after["ctxMainWork"], "-")
        XCTAssertEqual(after["ctxHistoryRows"], "0")
        XCTAssertEqual(after["ctxRowsOf"], "-")
        XCTAssertEqual(after["ctxDraftChars"], "0")
        for value in after.values {
            XCTAssertFalse(value.contains("s-crash1") || value.contains("549") || value.contains("tasks."), value)
        }
        // A screen left after the erase does not bring the old one back.
        context.clearScreen("session:s-crash1")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "?")
    }

    /// The pairing screen that replaces the tab view is the screen while it is
    /// up. On a real Leave demo the retained tabs ran their appear and leave
    /// hooks after it had appeared, and the heartbeat kept naming the Inbox.
    func testThePairingScreenStaysTheScreenWhileTheTabsGoAway() {
        let context = FreezeContext.shared
        defer { context.clearRoot("setup") }
        context.setScreen("inbox")
        context.setScreen("settings")
        context.eraseHistory()

        context.setRoot("setup")
        context.setScreen("inbox")
        context.setScreen("settings")
        context.clearScreen("settings")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "setup")
        context.clearScreen("inbox")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "setup")

        // Pairing again: the pairing screen leaves and the new tab view's tab counts.
        context.setScreen("chat")
        context.clearRoot("setup")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "chat")
        // Leaving a root that is not up changes nothing.
        context.clearRoot("setup")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "chat")
    }

    // MARK: - Loads still running at the erase

    private func erase() throws {
        let scratch = try LocalDataResetTests.scratchLocations()
        defer { try? FileManager.default.removeItem(at: scratch.root) }
        let saved = LocalDataReset.registrationForTesting
        defer { LocalDataReset.registrationForTesting = saved }
        LocalDataReset.registrationForTesting = (nil, nil, nil, nil, nil)
        LocalDataReset.eraseAll(reason: "test", locations: scratch.locations)
    }

    private func waitFor(_ timeout: TimeInterval, _ condition: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(25))
        }
        return condition()
    }

    /// An image download still running at Disconnect used to finish after the
    /// erase and leave its response in the HTTP cache (App Store gate,
    /// 2026-10-02). The erase cancels it, so it never lands.
    func testADownloadStillRunningAtTheEraseIsCancelledAndCachesNothing() async throws {
        URLProtocol.registerClass(SlowImageProtocol.self)
        defer { URLProtocol.unregisterClass(SlowImageProtocol.self) }
        SlowImageProtocol.stopped = false
        SlowImageProtocol.started = false
        let url = URL(string: "https://slow-image.walnut.invalid/photo-\(UUID().uuidString).png")!
        let request = URLRequest(url: url)
        final class Outcome: @unchecked Sendable { var error: URLError?; var done = false }
        let outcome = Outcome()
        let task = URLSession.shared.dataTask(with: request) { _, _, error in
            outcome.error = error as? URLError
            outcome.done = true
        }
        task.resume()
        let started = await waitFor(3) { SlowImageProtocol.started }
        XCTAssertTrue(started, "the stub never saw the download")

        try erase()

        let finished = await waitFor(3) { outcome.done }
        XCTAssertTrue(finished)
        XCTAssertEqual(outcome.error?.code, .cancelled, "the download was not cancelled by the erase")
        // The session calls the loader's stopLoading on its own thread, and may do so after it
        // handed the cancellation to the completion (CI 2026-12-06: the error read cancelled and
        // `stopped` was still false that instant), so the stop is waited for, not read at once.
        let stopped = await waitFor(3) { SlowImageProtocol.stopped }
        XCTAssertTrue(stopped, "the cancelled download's loader was never stopped")
        // Past the moment the stub would have answered: still nothing cached.
        try? await Task.sleep(for: .milliseconds(Int(SlowImageProtocol.answerAfter * 1000) + 300))
        XCTAssertNil(URLCache.shared.cachedResponse(for: request))
    }

    /// A response written just after the erase (a transfer that finished as it
    /// was cancelled) does not outlive it. On the iOS 26.2 simulator no removal took one out
    /// of the shared cache's memory once it had been there 300 ms or more, so this failed 18
    /// runs in 30 until the shared cache kept nothing (`AppHTTP.keepNoSharedCache`); the erase's
    /// passes themselves are checked on a cache of its own (the purge test below).
    func testAResponseCachedJustAfterTheEraseIsClearedToo() async throws {
        let url = URL(string: "https://late.walnut.invalid/api/v1/tasks?probe=\(UUID().uuidString)")!
        try erase()
        URLCache.shared.storeCachedResponse(
            CachedURLResponse(
                response: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!,
                data: Data("late".utf8)
            ),
            for: URLRequest(url: url)
        )
        // Generous: a busy runner can stall the process for seconds, and the wait ends as soon
        // as the entry is gone.
        let gone = await waitFor(LocalDataReset.lateCacheClearDelay + 10) {
            URLCache.shared.cachedResponse(for: URLRequest(url: url)) == nil
        }
        let cache = URLCache.shared
        XCTAssertTrue(gone, "a response cached right after the erase survived it (memory \(cache.currentMemoryUsage) B, "
                      + "disk \(cache.currentDiskUsage) B)")
    }

    /// The purge itself, on a cache of its own: what it held on disk is gone (a
    /// fresh cache opened on the same folder finds nothing), and the cache keeps working, and
    /// keeping, afterwards.
    func testThePurgeEmptiesTheCacheOnDiskAndLeavesItWorking() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("purge-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let cache = URLCache(memoryCapacity: 4 << 20, diskCapacity: 20 << 20, directory: folder)
        func onDisk(_ request: URLRequest) -> Bool {
            URLCache(memoryCapacity: 0, diskCapacity: 20 << 20, directory: folder).cachedResponse(for: request) != nil
        }
        func store(_ name: String) -> URLRequest {
            let url = URL(string: "https://purge.walnut.invalid/\(name)")!
            cache.storeCachedResponse(
                CachedURLResponse(response: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!,
                                  data: Data(name.utf8)),
                for: URLRequest(url: url))
            return URLRequest(url: url)
        }
        let before = store("before")
        XCTAssertNotNil(cache.cachedResponse(for: before), "the setup did not take")
        // The disk write lands after the store returns.
        let written = await waitFor(10) { onDisk(before) }
        XCTAssertTrue(written, "the setup never reached the disk")

        LocalDataReset.purgeHTTPCache(cache)
        // What it held on disk is gone. The same object's memory copy is not checked: iOS 26.0
        // still answered from it 10 s after every removal call (2026-11-16 lane B), which is
        // why the app keeps no HTTP cache at all (testTheAppsSessionsKeepNoHTTPCache).
        let erased = await waitFor(10) { !onDisk(before) }
        XCTAssertTrue(erased, "the purge left a response on disk")
        XCTAssertEqual(cache.memoryCapacity, 4 << 20, "the purge shrank the cache for good")
        let after = store("after")
        XCTAssertNotNil(cache.cachedResponse(for: after), "the cache keeps nothing after a purge")
    }

    /// Every session the app loads through keeps no HTTP cache, so nothing it loads reaches one.
    func testTheAppsSessionsKeepNoHTTPCache() {
        let config = URLSessionConfiguration.default.keepingNoHTTPCache()
        XCTAssertNil(config.urlCache)
        XCTAssertEqual(config.requestCachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertNil(AppHTTP.session.configuration.urlCache)
        XCTAssertEqual(AppHTTP.session.configuration.requestCachePolicy, .reloadIgnoringLocalCacheData)
        // Nor does the shared cache a framework's loads write to: what reached its memory could
        // not be removed again (AppHTTP.keepNoSharedCache).
        XCTAssertEqual(URLCache.shared.memoryCapacity, 0, "the shared HTTP cache keeps responses in memory")
        XCTAssertEqual(URLCache.shared.diskCapacity, 0, "the shared HTTP cache keeps responses on disk")
    }

    func testTheUnregisterResultNamesNoTokenAndNoServer() {
        let success = PushRegistration.unregisterOutcome(.success(()))
        XCTAssertEqual(success.meta, [:])

        let failingURL = "https://walnut.old-server.example/api/push/register"
        let refused = URLError(.cannotConnectToHost, userInfo: [NSURLErrorFailingURLStringErrorKey: failingURL])
        let unreachable = PushRegistration.unregisterOutcome(.failure(APIError.network(underlying: refused)))
        XCTAssertEqual(unreachable.meta, ["error": "network -1004"])

        XCTAssertEqual(PushRegistration.unregisterOutcome(.failure(APIError.cancelled)).meta, ["error": "cancelled"])
        XCTAssertEqual(PushRegistration.unregisterOutcome(.failure(CancellationError())).meta, ["error": "cancelled"])
        let server = APIError.server(status: 500, code: "x", message: "token 61d9d74bfddc at \(failingURL)",
                                     serverHash: nil, serverContent: nil)
        XCTAssertEqual(PushRegistration.unregisterOutcome(.failure(server)).meta, ["error": "http 500"])
        for outcome in [success, unreachable] {
            XCTAssertNil(outcome.meta["tokenPrefix"])
            XCTAssertFalse(outcome.meta.values.contains { $0.contains("old-server") })
        }
    }
}

/// A cacheable image that takes a moment to arrive, for the in-flight erase test.
final class SlowImageProtocol: URLProtocol {
    static var started = false
    static var stopped = false
    static let answerAfter: TimeInterval = 0.6
    private var cancelled = false

    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "slow-image.walnut.invalid"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.started = true
        DispatchQueue.global().asyncAfter(deadline: .now() + Self.answerAfter) { [weak self] in
            guard let self, !self.cancelled, let url = self.request.url else { return }
            let response = HTTPURLResponse(
                url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "image/png", "Cache-Control": "max-age=3600"]
            )!
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .allowed)
            self.client?.urlProtocol(self, didLoad: DemoImage.png)
            self.client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {
        cancelled = true
        Self.stopped = true
    }
}
