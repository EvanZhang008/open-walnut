import Observation
import XCTest
@testable import Walnut

/// A view that names one task by id redraws when that task changes, never on another's change.
/// 2026-12-17: thread cards looked their chips' tasks up in the whole list, so each of the ~40
/// task changes a minute of a busy account redrew every card on the Threads page.
@MainActor
final class RowWatchesTests: XCTestCase {
    private struct Row: Equatable { let id: String; var title: String }

    /// A store's list and its watches, as `TasksStore` wires them: each write goes to both.
    @MainActor private final class List {
        let watches = RowWatches<Row>(id: \.id)
        var rows: [Row] = [] { didSet { watches.update(rows) } }
        init() { watches.source = { [unowned self] in self.rows } }
        func row(_ id: String) -> Row? { watches.row(id) }
    }

    /// Runs `read` under observation and says whether `change` invalidated what it read.
    private func invalidates(_ read: () -> Void, by change: () -> Void) -> Bool {
        var fired = false
        withObservationTracking(read) { fired = true }
        change()
        return fired
    }

    func testAWatchedRowChangesOnlyWithItsOwnRow() {
        let list = List()
        list.rows = [Row(id: "a", title: "A"), Row(id: "b", title: "B")]
        let rows = list.watches
        XCTAssertEqual(rows.row("a")?.title, "A")
        XCTAssertFalse(invalidates({ _ = rows.row("a") }, by: {
            list.rows = ([Row(id: "a", title: "A"), Row(id: "b", title: "B2")])
        }), "another row's change redrew a view that names only a")
        XCTAssertFalse(invalidates({ _ = rows.row("a") }, by: {
            list.rows = ([Row(id: "b", title: "B2"), Row(id: "c", title: "C"), Row(id: "a", title: "A")])
        }), "a row added before it, or the list reordered, redrew a view that names only a")
        XCTAssertTrue(invalidates({ _ = rows.row("a") }, by: {
            list.rows = ([Row(id: "a", title: "A2"), Row(id: "b", title: "B2")])
        }), "a's own change did not redraw the view that names it")
        XCTAssertEqual(rows.row("a")?.title, "A2")
        XCTAssertTrue(invalidates({ _ = rows.row("a") }, by: { list.rows = ([Row(id: "b", title: "B2")]) }),
                      "a's leaving the list did not redraw the view that names it")
        XCTAssertNil(rows.row("a"))
    }

    func testARowNotYetInTheListAppearsWhenItComes() {
        let list = List()
        let rows = list.watches
        XCTAssertNil(rows.row("z"))
        XCTAssertTrue(invalidates({ _ = rows.row("z") }, by: { list.rows = ([Row(id: "z", title: "Z")]) }))
        XCTAssertEqual(rows.row("z")?.title, "Z")
        XCTAssertEqual(rows.watchedCount, 1)
    }

    /// The store's own lookup: a feed change to one of many tasks leaves a view naming another
    /// alone, through the real feed path.
    func testTheStoresTaskLookupIgnoresOtherTasksFeedChanges() {
        let store = TasksStore()
        let rows = (0..<800).map { i in
            WalnutTask(
                id: "t\(i)", title: "Task \(i)", status: "todo", phase: "TODO", priority: "none", project: "",
                dueDate: nil, createdAt: "2026-12-17T00:00:00Z", updatedAt: "2026-12-17T00:00:00Z",
                completedAt: nil, starred: nil, pinned: nil, tags: nil, summary: nil
            )
        }
        store._applyFeedMutationsForTesting([.snapshot(tasks: rows, sessions: [])])
        XCTAssertEqual(store.taskRows.row("t5")?.title, "Task 5")
        let activity = WalnutLiveActivity(kind: "tool", tool: "Bash", since: "2026-12-17T12:00:00Z")
        XCTAssertFalse(invalidates({ _ = store.taskRows.row("t5") }, by: {
            store._applyFeedMutationsForTesting([.taskActivity(id: "t700", activity: activity)])
        }), "another task's live activity redrew a view that names t5")
        XCTAssertTrue(invalidates({ _ = store.taskRows.row("t5") }, by: {
            store._applyFeedMutationsForTesting([.taskActivity(id: "t5", activity: activity)])
        }), "t5's own change did not reach the view that names it")
    }

    /// The class: a Threads view (every `Views/Org/OrgThread*.swift`, and the node page that holds
    /// them) finds a task or session by id through `taskRows` / `sessionRows`, never by reading the
    /// store's whole list.
    func testThreadViewsNeverSearchTheWholeTaskList() throws {
        let org = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut/Views/Org")
        let files = try FileManager.default.contentsOfDirectory(atPath: org.path)
            .filter { ($0.hasPrefix("OrgThread") || $0 == "OrgNodePage.swift") && $0.hasSuffix(".swift") }
        XCTAssertGreaterThan(files.count, 5, "the Threads views were not found")
        // Any read of the store's lists (`tasks.tasks`, `tasksStore?.sessions`, ...), not only a search.
        let whole = try NSRegularExpression(pattern: #"\btasks(Store)?\??\.(tasks|sessions)\b"#)
        for name in files {
            let src = try String(contentsOf: org.appendingPathComponent(name), encoding: .utf8)
            for (n, line) in src.components(separatedBy: "\n").enumerated() where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                let hit = whole.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil
                XCTAssertFalse(hit, "\(name):\(n + 1) searches the whole list (use taskRows.row(id) / sessionRows.row(id)): \(line)")
            }
        }
    }
}
