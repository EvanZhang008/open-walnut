import XCTest
@testable import Walnut

/// A read of a node's Threads outlives the task that asked for it (`OrgThreadsStore.load`): every
/// surface of the node shares one store, and a view's `.task` is cancelled whenever SwiftUI rebuilds
/// that view. A read cancelled while it was the newest left the page on "Loading threads…" for good,
/// with no read out and none failed (2026-12-16, main CI run 49798630997: 45 s on it).
@MainActor
final class OrgThreadsLoadCancelTests: XCTestCase {

    private func thread(_ id: String) -> OrgThread {
        OrgThread(id: id, title: "Thread \(id)", state: "answered", messages: [],
                  createdAt: "2026-12-16T09:00:00.000Z", updatedAt: "2026-12-16T09:00:00.000Z", shown: true)
    }

    /// A read the test answers itself, counting the calls: answered in a cancelled task, it throws
    /// as a URLSession read does.
    private final class Gate: @unchecked Sendable {
        private let lock = NSLock()
        private var waiting: [CheckedContinuation<Void, Never>] = []
        private(set) var calls = 0
        func read(_ threads: [OrgThread]) async throws -> OrgThreadsRead {
            lock.withLock { calls += 1 }
            await withCheckedContinuation { c in lock.withLock { waiting.append(c) } }
            try Task.checkCancellation()
            return OrgThreadsRead(threads: threads, shownCount: threads.count)
        }
        var pending: Int { lock.withLock { waiting.count } }
        func openAll() {
            let all = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
                defer { waiting = [] }
                return waiting
            }
            all.forEach { $0.resume() }
        }
    }

    private func until(_ ok: () -> Bool) async {
        for _ in 0..<200 where !ok() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    /// The asking task is cancelled while its read is out: the read goes on and fills the page.
    func testACancelledAskStillFillsThePage() async {
        let gate = Gate()
        let list = [thread("th-load-1")]
        let store = OrgThreadsStore(taskId: "task-load-cancel", cache: nil,
                                    read: { try await gate.read(list) })
        let ask = Task { await store.load() }
        await until { gate.pending == 1 }
        ask.cancel()
        gate.openAll()
        await ask.value
        await until { store.threads != nil }
        XCTAssertEqual(store.threads?.map(\.id), ["th-load-1"], "a cancelled ask left the page loading")
        XCTAssertFalse(store.loading)
        XCTAssertEqual(store.lastRead?.failed, false)
    }

    /// Two surfaces ask; the newest is cancelled (its view rebuilt) and the older read lands first:
    /// the page still ends with the threads, not on "Loading threads…".
    func testTheNewestAskCancelledWhileAnOlderOneIsOutStillFillsThePage() async {
        let gate = Gate()
        let list = [thread("th-load-2")]
        let store = OrgThreadsStore(taskId: "task-load-cancel-2", cache: nil,
                                    read: { try await gate.read(list) })
        let first = Task { await store.load() }
        await until { gate.pending == 1 }
        let newest = Task { await store.load() }
        await until { gate.pending == 2 }
        newest.cancel()
        gate.openAll()
        await first.value
        await newest.value
        await until { store.threads != nil }
        XCTAssertEqual(store.threads?.map(\.id), ["th-load-2"], "the newest ask cancelled left the page loading")
        XCTAssertFalse(store.loading)
        XCTAssertEqual(gate.calls, 2)
    }

    /// A pull that ends (`refresh`, its task cancelled) still reads the list.
    func testARefreshWhosePullEndsStillReads() async {
        let gate = Gate()
        let list = [thread("th-load-3")]
        let store = OrgThreadsStore(taskId: "task-load-cancel-3", cache: nil,
                                    read: { try await gate.read(list) },
                                    askRead: {})
        let pull = Task { await store.refresh() }
        await until { gate.pending == 1 }
        pull.cancel()
        gate.openAll()
        await pull.value
        await until { store.threads != nil }
        XCTAssertEqual(store.threads?.map(\.id), ["th-load-3"])
    }
}
