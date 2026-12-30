import XCTest
@testable import Walnut

/// The threads store's rules for copies read by id and for the phone's cached copy:
///
///  1. A thread a read by id brought is dropped once a later read by id says it is gone, unless a
///     list read holds it itself (`OrgThreadsStore.afterGone`), and a reveal of such a copy reads
///     it by id again first (`OrgThreadRevealModel.outcome` with `byIdOnly`).
///  2. A new page starts from the phone's last copy of the node's threads (`OrgThreadsCache`),
///     which round-trips through its disk form, and a failed read over that copy says so.
@MainActor
final class OrgThreadsStoreRulesTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private static let now = WalnutTask.parseISO("2026-11-08T12:00:00Z")!

    private func thread(_ id: String, state: String = "needs", closedAt: String? = nil,
                        title: String? = nil, updatedAt: String = "2026-11-04T10:00:00Z") throws -> OrgThread {
        let closed = closedAt.map { #","closed":{"how":"acked","at":"\#($0)","by":"human"}"# } ?? ""
        let shownTitle = title ?? "Title \(id)"
        let json = #"{"id":"\#(id)","title":"\#(shownTitle)","state":"\#(state)","messages":[],"createdAt":"2026-11-04T09:00:00Z","updatedAt":"\#(updatedAt)"\#(closed)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    // MARK: - 1. A copy read by id

    func testACopyReadByIdGoesWhenTheServerSaysItIsGone() throws {
        let listed = try thread("th-000001")
        let byId = try thread("th-0000c0", state: "answered", closedAt: "2026-10-01T10:00:00Z")
        let shown = OrgThreadsStore.merged([listed], keeping: [byId.id: byId])
        XCTAssertEqual(shown.map(\.id), ["th-000001", "th-0000c0"])

        let after = OrgThreadsStore.afterGone(byId.id, threads: shown, found: [byId.id: byId], listIds: [listed.id])
        XCTAssertEqual(after.threads?.map(\.id), ["th-000001"], "the copy leaves the page")
        XCTAssertTrue(after.found.isEmpty, "and the store")

        let kept = OrgThreadsStore.afterGone(listed.id, threads: shown, found: [listed.id: listed], listIds: [listed.id])
        XCTAssertEqual(kept.threads?.map(\.id), shown.map(\.id), "a thread the list read holds itself stays")
    }

    /// A second read by id of a thread the page already holds a copy of (from the first push's
    /// read by id) shows what the server says now, in the copy's place.
    func testTheNewestReadByIdReplacesTheCopyThePageHolds() throws {
        let listed = try thread("th-000001")
        let first = try thread("th-0000c0", state: "answered", closedAt: "2026-10-01T10:00:00Z", title: "Old title")
        let shown = OrgThreadsStore.merged([listed], keeping: [first.id: first])
        let second = try thread("th-0000c0", state: "answered", closedAt: "2026-10-01T10:00:00Z",
                                title: "New title", updatedAt: "2026-11-08T10:00:00Z")
        let after = OrgThreadsStore.afterFound(second, threads: shown)
        XCTAssertEqual(after.map(\.id), ["th-000001", "th-0000c0"], "one copy, in its place")
        XCTAssertEqual(after.last?.title, "New title", "the newest read wins over the older copy")
        // The old seam kept the old copy: the list's own copy wins in `merged`, which is a list read's rule.
        XCTAssertEqual(OrgThreadsStore.merged(shown, keeping: [second.id: second]).last?.title, "Old title")
        // A thread the page did not hold joins it.
        XCTAssertEqual(OrgThreadsStore.afterFound(second, threads: [listed]).map(\.id), ["th-000001", "th-0000c0"])
        XCTAssertEqual(OrgThreadsStore.afterFound(second, threads: nil).map(\.id), ["th-0000c0"])
        // A list read that brings the thread itself wins over the copy read by id before it.
        let relisted = try thread("th-0000c0", state: "answered", closedAt: "2026-10-01T10:00:00Z", title: "Listed title")
        XCTAssertEqual(OrgThreadsStore.merged([listed, relisted], keeping: [second.id: second]).last?.title, "Listed title")

        let code = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Views/Org/OrgThreadsStore.swift"), encoding: .utf8)
        XCTAssertTrue(code.contains("readThreads = Self.afterFound(thread, threads: readThreads)"), "a read by id goes through this rule")
    }

    func testARevealOfACopyReadByIdAsksAgainFirst() throws {
        // Closed today: a day after its close it is in Archived instead.
        let byId = try thread("th-0000c0", state: "answered", closedAt: "2026-11-08T10:00:00Z")
        let threads = [byId]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0 + 1, failed: false)
        let focus = OrgThreadFocus(threadId: byId.id, at: t0)
        let old = OrgThreadRevealModel.Probe(startedAt: t0 - 60, result: .found)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: threads, sections: sections, lastRead: read,
                                                    probe: old, byIdOnly: [byId.id]), .probe,
                       "a copy found before this request is asked again")
        let fresh = OrgThreadRevealModel.Probe(startedAt: t0 + 2, result: .found)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: threads, sections: sections, lastRead: read,
                                                    probe: fresh, byIdOnly: [byId.id]), .show(.closed))
        let failed = OrgThreadRevealModel.Probe(startedAt: t0 + 2, result: .failed)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: threads, sections: sections, lastRead: read,
                                                    probe: failed, byIdOnly: [byId.id]), .unchecked)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: threads, sections: sections, lastRead: read,
                                                    probe: old), .show(.closed), "a listed thread shows as it is")
    }

    // MARK: - 2. The phone's copy

    func testTheCopyRoundTripsThroughItsDiskForm() throws {
        let entry = OrgThreadsCache.Entry(threads: [try thread("th-000001"), try thread("th-000002", closedAt: "2026-11-07T10:00:00Z")],
                                          shownCount: 1, closedCount: 1, savedAt: t0)
        let data = try JSONEncoder().encode(entry)
        XCTAssertEqual(try JSONDecoder().decode(OrgThreadsCache.Entry.self, from: data), entry)
    }

    func testANewPageStartsFromTheCopy() throws {
        let cache = OrgThreadsCache.shared
        let node = "task-copy-\(UUID().uuidString.prefix(8))"
        cache.save(node, threads: [try thread("th-000001")], shownCount: 1, closedCount: 0)
        let store = OrgThreadsStore(taskId: node)
        XCTAssertEqual(store.threads?.map(\.id), ["th-000001"])
        XCTAssertTrue(store.fromCache)
        XCTAssertEqual(store.shownCount, 1)
        cache.drop("th-000001", from: node)
        XCTAssertEqual(cache.cached(node)?.threads.count, 0, "a thread gone for him leaves the copy")
        XCTAssertNil(OrgThreadsStore(taskId: "task-never-read-\(UUID().uuidString)").threads, "no copy: nothing yet")
    }

    /// Two callers asking for a node's copy while it is still coming off the disk both get it: a
    /// cold offline open asked whether a copy existed (its notice) a moment before the page asked
    /// for the copy, and the page was answered "nothing" (2026-11-09 fleet run, round 3).
    func testTwoLoadsAtOnceBothGetTheCopyOnDisk() async throws {
        let cache = OrgThreadsCache.shared
        let node = "task-disk-\(UUID().uuidString.prefix(8))"
        let entry = OrgThreadsCache.Entry(threads: [try thread("th-000001")], shownCount: 1, closedCount: 0, savedAt: t0)
        DiskCache.save(entry, key: OrgThreadsCache.key(node))
        defer { DiskCache.remove(key: OrgThreadsCache.key(node)) }
        async let first = cache.has(node)
        async let second = cache.load(node)
        let (had, loaded) = await (first, second)
        XCTAssertTrue(had, "the first caller finds the copy")
        XCTAssertEqual(loaded?.threads.map(\.id), ["th-000001"], "the caller that came while it was read gets it too")
        let store = OrgThreadsStore(taskId: node)
        XCTAssertEqual(store.threads?.map(\.id), ["th-000001"], "and a page opened after starts from it")

        let code = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Views/Org/OrgThreadsCache.swift"), encoding: .utf8)
        XCTAssertTrue(code.contains("if let inFlight = reading[taskId] { return await inFlight.value }"),
                      "a load while the disk read is on its way waits for it")
        let store2 = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Views/Org/OrgThreadsStore.swift"), encoding: .utf8)
        XCTAssertTrue(store2.contains("if threads == nil { await hydrate() }"), "a failed read takes the copy before it says it could not load")
    }

    /// The Threads switch never counts threads the page cannot show.
    func testTheThreadsCountIsOnlyWhatThePageCanShow() {
        XCTAssertEqual(OrgThreadsStore.tabCount(read: 3, serverCount: 3, nodeCount: 14, readFailed: false), 3)
        XCTAssertEqual(OrgThreadsStore.tabCount(read: 3, serverCount: nil, nodeCount: 14, readFailed: true), 3,
                       "the phone's copy is on the page: its count")
        XCTAssertEqual(OrgThreadsStore.tabCount(read: 0, serverCount: 2, nodeCount: nil, readFailed: false), 2,
                       "a read that brought none of them shows the count it names, as its page says")
        XCTAssertEqual(OrgThreadsStore.tabCount(read: nil, serverCount: nil, nodeCount: 14, readFailed: false), 14,
                       "before the first read: the node's own count")
        XCTAssertEqual(OrgThreadsStore.tabCount(read: nil, serverCount: nil, nodeCount: nil, readFailed: false), 0, "Threads 0")
        XCTAssertNil(OrgThreadsStore.tabCount(read: nil, serverCount: nil, nodeCount: 14, readFailed: true),
                     "nothing read and nothing on the page: no number")
    }

    func testAFailedReadSaysWhatThePageShows() {
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: false, fromCache: false).hasPrefix("Couldn't load"))
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: true, fromCache: true).contains("as the phone last saw them"))
        XCTAssertEqual(OrgThreadsStore.readError(hasThreads: true, fromCache: false), "Couldn't refresh the threads.")
        // Out of reach, the threads a read of this run brought are the phone's last copy too.
        let offline = APIError.network(underlying: URLError(.networkConnectionLost))
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: true, fromCache: false, cause: offline)
            .contains("as the phone last saw them"))
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: false, fromCache: false, cause: offline).hasPrefix("Couldn't load"))
    }

    func testARefreshWithThreadsOnScreenWaitsForThePrimaryToReturn() async throws {
        let old = try thread("th-000001", title: "Old title")
        let fresh = try thread("th-000001", title: "Refreshed title")
        var reads = 0
        let store = OrgThreadsStore(taskId: "node-reconnect", threads: [old], cache: nil, read: {
            reads += 1
            if reads == 1 {
                throw APIError.server(status: 503, code: "primary_only", message: "Primary unavailable", serverHash: nil, serverContent: nil)
            }
            return OrgThreadsRead(threads: [fresh], shownCount: 1, closedCount: 0)
        })
        let loading = Task { await store.load() }
        await Task.yield()
        XCTAssertEqual(store.threads?.first?.title, "Old title")
        await loading.value
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(store.threads?.first?.title, "Refreshed title")
        XCTAssertNil(store.error)
        XCTAssertEqual(store.lastRead?.failed, false)
    }

    func testANewerRefreshWinsWhileAnOlderReadWaitsForReconnect() async throws {
        let old = try thread("th-000001", title: "Old title")
        let fresh = try thread("th-000001", title: "Newest title")
        var reads = 0
        let store = OrgThreadsStore(taskId: "node-reconnect", threads: [old], cache: nil, read: {
            reads += 1
            if reads == 1 {
                throw APIError.server(status: 503, code: "primary_only", message: "Primary unavailable", serverHash: nil, serverContent: nil)
            }
            return OrgThreadsRead(threads: [fresh], shownCount: 1, closedCount: 0)
        })
        let older = Task { await store.load() }
        while reads == 0 { await Task.yield() }
        await store.load()
        await older.value
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(store.threads?.first?.title, "Newest title")
        XCTAssertNil(store.error)
        XCTAssertFalse(store.loading)
    }

    func testEndingTheNativePullDoesNotCancelItsReconnectRead() async throws {
        let old = try thread("th-000001", title: "Old title")
        let fresh = try thread("th-000001", title: "Refreshed title")
        var reads = 0
        var askReads: [Bool] = []
        let store = OrgThreadsStore(taskId: "node-pull", threads: [old], cache: nil, read: {
            reads += 1
            if reads == 1 {
                throw APIError.server(status: 503, code: "primary_only", message: "Primary unavailable", serverHash: nil, serverContent: nil)
            }
            try Task.checkCancellation()
            return OrgThreadsRead(threads: [fresh], shownCount: 1, closedCount: 0)
        }, askRead: {
            // The cards' asks are read on the same pull, and its end cancels that read neither.
            await Task.yield()
            askReads.append(Task.isCancelled)
        })
        let pull = Task { await store.refresh() }
        while reads == 0 { await Task.yield() }
        pull.cancel()
        await pull.value
        XCTAssertEqual(askReads, [false], "the pull reads the cards' asks once, and its end does not cancel that read")
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(store.threads?.first?.title, "Refreshed title")
        XCTAssertNil(store.error)
        XCTAssertEqual(store.lastRead?.failed, false)
        XCTAssertFalse(store.loading)

        let code = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Views/Org/OrgThreadsView.swift"), encoding: .utf8)
        XCTAssertTrue(code.contains(".refreshable { await store.refresh() }"), "the native pull uses the cancellation-independent read")
    }

    /// Every replica answers primary_only in its own words (src/web/routes/org-threads-v1.ts
    /// primaryOnly): the companion and a host replica alike, so the phone names neither itself.
    func testAnUnavailablePrimaryNamesTheReplicaThatCouldNotReachTheMacAndKeepsTheCopy() {
        let replicas = [
            "The cloud companion could not get the threads from your Mac just now.",
            "The Walnut server on box-one could not get the threads from your Mac just now.",
        ]
        for sentence in replicas {
            let cause = APIError.server(status: 503, code: "primary_only", message: sentence, serverHash: nil, serverContent: nil)
            for fromCache in [false, true] {
                let message = OrgThreadsStore.readError(hasThreads: true, fromCache: fromCache, cause: cause)
                XCTAssertTrue(message.hasPrefix(sentence), message)
                XCTAssertTrue(message.contains("not been refreshed"))
                XCTAssertTrue(message.contains("automatically"))
            }
            XCTAssertFalse(OrgThreadsStore.readError(hasThreads: false, fromCache: false, cause: cause).contains("shown here"))
        }
        // An older server's sentence with no stop, and one with none at all.
        let bare = APIError.server(status: 503, code: "primary_only", message: "this server could not reach the primary", serverHash: nil, serverContent: nil)
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: false, fromCache: false, cause: bare).hasPrefix("this server could not reach the primary. It will"))
        let empty = APIError.server(status: 503, code: "primary_only", message: "  ", serverHash: nil, serverContent: nil)
        XCTAssertTrue(OrgThreadsStore.readError(hasThreads: false, fromCache: false, cause: empty).hasPrefix("Walnut couldn't reach your Mac"))
        XCTAssertEqual(OrgThreadsStore.readError(hasThreads: true, fromCache: false, cause: .unauthorized), "Couldn't refresh the threads.")
    }

    // MARK: - Read ahead

    /// A task's chat with Threads on reads them before the sheet opens (`warm`): one read, never a
    /// second while one answered or is on its way, so opening the sheet finds them there.
    func testWarmReadsOnceAndTheSheetOpensOnWhatItRead() async throws {
        let node = "task-warm-\(UUID().uuidString)"
        var reads = 0
        let listed = try thread("th-0000a1")
        let gate = AsyncStream<Void>.makeStream()
        let store = OrgThreadsStore(taskId: node, cache: nil, read: {
            reads += 1
            for await _ in gate.stream { break }
            return OrgThreadsRead(threads: [listed], shownCount: 1)
        })
        XCTAssertNil(store.threads)
        let first = Task { await store.warm() }
        while !store.loading { await Task.yield() }
        await store.warm()
        XCTAssertEqual(reads, 1, "a second warm read while the first was on its way")
        gate.continuation.yield()
        await first.value
        XCTAssertEqual(store.threads?.map(\.id), ["th-0000a1"])
        await store.warm()
        XCTAssertEqual(reads, 1, "a warm read again after one answered")
    }
}
