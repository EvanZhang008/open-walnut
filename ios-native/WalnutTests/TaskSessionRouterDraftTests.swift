import XCTest
@testable import Walnut

/// A task the new-task sheet's matches open (`TasksTabView.openFromDraft`) may still be asking the
/// server where its session is when the sheet goes (Cancel, a swipe) or starts a task of its own.
/// Its late answer must act on nothing: it used to switch the page or open the task's sheet after
/// he had cancelled (2026-12-01 review). The tab tells the router with `draftEnded`.
@MainActor
final class TaskSessionRouterDraftTests: XCTestCase {

    private func task(_ id: String) -> WalnutTask {
        WalnutTask(
            id: id, title: "Fix the album crash", status: "todo", phase: "TODO", priority: "none",
            project: "", dueDate: nil, createdAt: nil, updatedAt: nil, completedAt: nil,
            starred: nil, pinned: nil, tags: nil, summary: nil
        )
    }

    private func waitUntil(_ what: String, timeout: Double = 5, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() && Date() < deadline {
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(condition(), "timed out waiting for \(what)")
    }

    /// The draft is up and a match is tapped: a task whose sessions nobody has asked about yet, so
    /// the router asks first. The answer is held until the test lets it go; it then fails, which
    /// routes to the task's page.
    private func tapAMatchWhoseLookupIsHeld() async -> (TaskSessionRouter, CheckedContinuationGate, () -> Int) {
        let transport = MockTaskTransport()
        let gate = CheckedContinuationGate()
        transport.gate = gate
        let store = TasksStore(transport: transport)
        let router = TaskSessionRouter()
        router.draftSeed = .unattached
        var shown = 0
        router.open(BoardRow(task: task("t1"), session: nil, knownSessionIds: nil), tasks: store) { _ in shown += 1 }
        await waitUntil("the lookup to be asked") { transport.lastCall("taskDetail") != nil }
        return (router, gate, { shown })
    }

    func testALateAnswerOpensNothingOnceTheDraftHasGone() async {
        let (router, gate, shown) = await tapAMatchWhoseLookupIsHeld()
        router.draftSeed = nil   // Cancel
        router.draftEnded()
        gate.open()
        // Room for the answer to land: it would set the sheet within a few turns.
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertNil(router.draftSeed, "the late answer opened the task's sheet after Cancel")
        XCTAssertEqual(shown(), 0, "the late answer switched the page after Cancel")
        XCTAssertNil(router.resolvingRowId)
    }

    /// The same tap with the draft still up: the answer lands, so the test above proves the end
    /// of the draft is what stopped it.
    func testWithTheDraftUpTheAnswerOpensTheTask() async {
        let (router, gate, shown) = await tapAMatchWhoseLookupIsHeld()
        gate.open()
        await waitUntil("the task's page") { router.draftSeed?.taskId == "t1" }
        XCTAssertEqual(shown(), 0, "a task with no session has no session to show")
    }
}
