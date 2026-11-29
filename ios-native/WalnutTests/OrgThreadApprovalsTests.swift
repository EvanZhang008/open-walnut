import XCTest
@testable import Walnut

/// An approval its work waits on shows on the thread's card (2026-11-29, the user: "在这个 thread
/// 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve"): the thread whose tasks hold the
/// asker, else the nearest task above it; one card each; never a closed thread. The twin of
/// tests/web/thread-approvals.test.ts.
final class OrgThreadApprovalsTests: XCTestCase {
    private func thread(_ id: String, tasks: [String], updatedAt: String = "2026-11-29T10:00:00.000Z", closed: Bool = false) -> OrgThread {
        var t = OrgThread(id: id, title: "Thread \(id)", state: "answered", messages: [],
                          createdAt: "2026-11-29T09:00:00.000Z", updatedAt: updatedAt)
        t.tasks = tasks
        if closed { t.closed = .init(how: "acked", at: "2026-11-29T11:00:00.000Z", by: "human") }
        return t
    }

    private func approval(_ id: String, task: String?) throws -> Approval {
        let taskJSON = task.map { #","taskId":"\#($0)","taskTitle":"Pay the power bill""# } ?? ""
        let json = """
        {"id":"\(id)","what":"Pay $30.00","digest":"d","mode":"tap","untilBack":true,
         "requester":{"host":"mac"\(taskJSON)},"createdAt":"2026-11-29T10:00:00.000Z",
         "expiresAt":"2026-12-29T10:00:00.000Z","status":"pending"}
        """
        return try JSONDecoder().decode(Approval.self, from: Data(json.utf8))
    }

    func testTheThreadOfTheAskingTaskShowsIt() throws {
        let a = try approval("apr-pay1", task: "t-bill")
        XCTAssertEqual(a.untilBack, true)
        let out = OrgThreadApprovalsModel.byThread(
            [thread("th-bill", tasks: ["t-bill"]), thread("th-other", tasks: ["t-other"])], approvals: [a]) { _ in nil }
        XCTAssertEqual(out["th-bill"]?.map(\.id), ["apr-pay1"])
        XCTAssertNil(out["th-other"])
    }

    func testASubtaskOfTheThreadsTaskIsFoundThroughItsParent() throws {
        let a = try approval("apr-sub", task: "t-sub")
        let out = OrgThreadApprovalsModel.byThread([thread("th-lead", tasks: ["t-lead"])], approvals: [a]) { $0 == "t-sub" ? "t-lead" : nil }
        XCTAssertEqual(out["th-lead"]?.map(\.id), ["apr-sub"])
    }

    func testOneCardEachTheNewestAndNeverAClosedOne() throws {
        let a = try approval("apr-one", task: "t-bill")
        let out = OrgThreadApprovalsModel.byThread([
            thread("th-old", tasks: ["t-bill"], updatedAt: "2026-11-29T08:00:00.000Z"),
            thread("th-new", tasks: ["t-bill"], updatedAt: "2026-11-29T12:00:00.000Z"),
            thread("th-closed", tasks: ["t-bill"], updatedAt: "2026-11-29T13:00:00.000Z", closed: true),
        ], approvals: [a]) { _ in nil }
        XCTAssertEqual(out.keys.sorted(), ["th-new"])
    }

    func testAFoldHidingTheCardOpensForItAndAnOpenGroupNeedsNothing() throws {
        var working = thread("th-work", tasks: ["t-work"])
        working.state = "working"
        working.shown = false
        var needs = thread("th-needs", tasks: ["t-needs"])
        needs.state = "needs"
        needs.shown = true
        let all = [working, needs]
        let sections = OrgThreadModel.sections(all, now: Date())
        let out = OrgThreadApprovalsModel.folds(sections, all: all,
            approvals: [try approval("apr-w", task: "t-work"), try approval("apr-n", task: "t-needs")]) { _ in nil }
        XCTAssertEqual(out, ["apr-w": .working])
    }

    func testTheEmptyListSaysApprovalsWaitBelowNeverThatNothingIsForHim() {
        XCTAssertEqual(OrgThreadApprovalsModel.emptyTitle(quiet: true, waiting: 1), "1 approval waits for you below")
        XCTAssertEqual(OrgThreadApprovalsModel.emptyTitle(quiet: true, waiting: 2), "2 approvals wait for you below")
        XCTAssertEqual(OrgThreadApprovalsModel.emptyTitle(quiet: true, waiting: 0), "Nothing for you now")
        XCTAssertEqual(OrgThreadApprovalsModel.emptyTitle(quiet: false, waiting: 0), "No open threads")
    }

    func testAScriptWithNoTaskAndAParentLoopShowNowhere() throws {
        let none = try approval("apr-none", task: nil)
        let loop = try approval("apr-loop", task: "t-a")
        let out = OrgThreadApprovalsModel.byThread([thread("th", tasks: ["t-z"])], approvals: [none, loop]) { $0 == "t-a" ? "t-b" : "t-a" }
        XCTAssertTrue(out.isEmpty)
    }
}
