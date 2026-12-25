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
        private var count = 0
        var calls: Int { lock.withLock { count } }
        func read(_ threads: [OrgThread]) async throws -> OrgThreadsRead {
            lock.withLock { count += 1 }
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

    /// Waits up to 2 s for `ok`; false when it never held (the test then fails instead of hanging).
    private func until(_ ok: () -> Bool) async -> Bool {
        for _ in 0..<200 where !ok() { try? await Task.sleep(for: .milliseconds(10)) }
        return ok()
    }

    /// The asking task is cancelled while its read is out: the read goes on and fills the page.
    func testACancelledAskStillFillsThePage() async {
        let gate = Gate()
        let list = [thread("th-load-1")]
        let store = OrgThreadsStore(taskId: "task-load-cancel", cache: nil,
                                    read: { try await gate.read(list) })
        let ask = Task { await store.load() }
        guard await until({ gate.pending == 1 }) else { return XCTFail("the read never started") }
        ask.cancel()
        gate.openAll()
        await ask.value
        _ = await until { store.threads != nil }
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
        guard await until({ gate.pending == 1 }) else { return XCTFail("the first read never started") }
        let newest = Task { await store.load() }
        guard await until({ gate.pending == 2 }) else { return XCTFail("the newest read never started") }
        newest.cancel()
        gate.openAll()
        await first.value
        await newest.value
        _ = await until { store.threads != nil }
        XCTAssertEqual(store.threads?.map(\.id), ["th-load-2"], "the newest ask cancelled left the page loading")
        XCTAssertFalse(store.loading)
        XCTAssertEqual(gate.calls, 2)
    }

    /// The chat's read ahead (`warm`) starts none while one is out; that one's asking task is then
    /// cancelled: the page still ends with the threads.
    func testAWarmThatFindsAReadOutAndThatReadsAskCancelledStillFillsThePage() async {
        let gate = Gate()
        let list = [thread("th-load-3")]
        let store = OrgThreadsStore(taskId: "task-load-cancel-3", cache: nil, read: { try await gate.read(list) })
        let ask = Task { await store.load() }
        guard await until({ gate.pending == 1 }) else { return XCTFail("the read never started") }
        await store.warm()
        XCTAssertEqual(gate.calls, 1, "warm started a second read while one was out")
        ask.cancel()
        gate.openAll()
        await ask.value
        _ = await until { store.threads != nil }
        XCTAssertEqual(store.threads?.map(\.id), ["th-load-3"], "the page was left loading")
    }

    // MARK: - A read that lands while he scrolls

    /// His finger on the list.
    @MainActor private final class Finger { var down = false }

    private func closed(_ id: String) -> OrgThread {
        OrgThread(id: id, title: "Thread \(id)", state: "answered", messages: [],
                  createdAt: "2026-12-16T09:00:00.000Z", updatedAt: "2026-12-16T10:00:00.000Z",
                  closed: .init(how: "acked", at: "2026-12-16T10:00:00.000Z", by: "human"), shown: true)
    }

    /// The read is over at once (his keys and the retries wait for it); the page is drawn once the list
    /// stands still, all of it together.
    func testAReadThatLandsWhileHeScrollsIsDrawnOnceTheListStandsStill() async {
        let finger = Finger()
        var list = [thread("th-rest-1")]
        let store = OrgThreadsStore(taskId: "task-rest", cache: nil,
                                    read: { OrgThreadsRead(threads: list, shownCount: list.count) }, moving: { finger.down })
        finger.down = true
        await store.load()
        XCTAssertEqual(store.threads?.map(\.id), ["th-rest-1"], "a page with nothing on it is filled at once")
        let first = store.lastRead

        list = [thread("th-rest-1"), thread("th-rest-2")]
        await store.load()
        XCTAssertFalse(store.loading, "the read is over while he scrolls")
        XCTAssertEqual(store.latest?.count, 2)
        list.append(thread("th-rest-3"))
        await store.load()
        XCTAssertEqual(store.threads?.count, 1, "the list was drawn anew under his finger")
        XCTAssertEqual(store.lastRead, first, "the page says of no list that it was read before it shows it")
        XCTAssertEqual(store.shownCount, 1)
        finger.down = false
        guard await until({ store.threads?.count == 3 }) else { return XCTFail("the list never came") }
        XCTAssertEqual(store.shownCount, 3)
        XCTAssertNotEqual(store.lastRead, first)
    }

    /// His press shows under his finger, with a read waiting, its write out and its write answered.
    func testHisPressShowsAtOnceWithAReadWaiting() async {
        let finger = Finger(), gate = Gate(), closed = closed("th-rest-4")
        var list = [thread("th-rest-4")]
        let store = OrgThreadsStore(taskId: "task-rest-2", cache: nil,
                                    read: { OrgThreadsRead(threads: list, shownCount: list.count) },
                                    write: { _, _ in _ = try await gate.read([]); list = [closed] }, tasks: { nil }, moving: { finger.down })
        await store.load()
        finger.down = true
        await store.load()
        let act = Task { await store.edit("th-rest-4", .acknowledge) }
        guard await until({ gate.pending == 1 }) else { return XCTFail("the write never went") }
        let pressed = store.threads?.first
        XCTAssertNotEqual(pressed, list[0], "his press did not show while the list moved")
        // The list stands still with the write out: the read from before his press takes nothing back.
        finger.down = false
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(store.threads?.first, pressed, "the older read took his press back")
        finger.down = true
        gate.openAll()
        let took = await act.value
        XCTAssertTrue(took, "his press waits for no scroll to end")
        finger.down = false
        guard await until({ store.threads?.first == closed }) else { return XCTFail("the server's word never came") }
    }

    /// A refusal is said while he scrolls, and what waited does not wipe it off after.
    func testARefusedPressIsSaidWhileHeScrollsAndStays() async {
        struct Refused: Error {}
        let finger = Finger(), list = [thread("th-rest-5")]
        let store = OrgThreadsStore(taskId: "task-rest-3", cache: nil,
                                    read: { OrgThreadsRead(threads: list, shownCount: 1) },
                                    write: { _, _ in throw Refused() }, tasks: { nil }, moving: { finger.down })
        await store.load()
        finger.down = true
        let took = await store.edit("th-rest-5", .watch(true))
        XCTAssertFalse(took)
        XCTAssertNotNil(store.error)
        XCTAssertEqual(store.refusedThreadId, "th-rest-5")
        finger.down = false
        try? await Task.sleep(for: .milliseconds(150))
        XCTAssertNotNil(store.error, "a read that waited wiped the refusal off the page")
    }
}
