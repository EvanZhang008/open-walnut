import XCTest
@testable import Walnut

/// The unlink key on a row of a team (`TasksStore.releaseFromLeader`): the worker leaves every
/// team list on the phone at once, the PATCH sends `parent_task_id: ""`, a refusal puts the
/// leader back with words to show, and a link the feed brings back shows again.
@MainActor
final class TeamReleaseTests: XCTestCase {
    private func row(_ id: String, leader: String?) -> WalnutTask {
        WalnutTask(
            id: id, title: id, status: "todo", phase: "IN_PROGRESS", priority: "none", project: "Walnut",
            dueDate: nil, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
            completedAt: nil, starred: nil, pinned: nil, tags: nil, summary: nil,
            parentTaskId: leader
        )
    }

    private func store(_ mock: MockTaskTransport) -> TasksStore {
        let store = TasksStore(transport: mock)
        store.tasks = [row("lead", leader: nil), row("w1", leader: "lead"), row("w2", leader: "lead")]
        return store
    }

    func testTheWorkerLeavesTheTeamAtOnceAndTheServerIsToldToLetItGo() async {
        let mock = MockTaskTransport()
        let gate = CheckedContinuationGate()
        mock.gate = gate
        let tasks = store(mock)
        let release = Task { await tasks.releaseFromLeader(id: "w1") }
        // Mid-flight: the team no longer lists it, and its page hides the Leader row.
        let deadline = Date().addingTimeInterval(5)
        while mock.callCount("releaseFromLeader") == 0, Date() < deadline { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertNil(tasks.tasks.first { $0.id == "w1" }?.parentTaskId)
        XCTAssertEqual(TeamStatusModel.build(ownerId: "lead", tasks: tasks.tasks, includeOwner: false).open.map(\.task.id), ["w2"])
        XCTAssertTrue(tasks.wasReleased("w1", from: "lead"))
        gate.open()
        let error = await release.value
        XCTAssertNil(error)
        XCTAssertEqual(mock.lastCall("releaseFromLeader")?.args, ["w1"])
        XCTAssertNil(tasks.tasks.first { $0.id == "w1" }?.parentTaskId, "the server's row keeps no leader")
        XCTAssertEqual(tasks.tasks.first { $0.id == "w2" }?.parentTaskId, "lead", "only the tapped worker leaves")
    }

    func testARefusalPutsTheLeaderBackAndSaysWhy() async {
        let mock = MockTaskTransport()
        mock.errorsByEndpoint["releaseFromLeader"] = APIError.server(
            status: 501, code: "not_supported_cloud", message: "Leaders and workers are set on the primary box only",
            serverHash: nil, serverContent: nil
        )
        let tasks = store(mock)
        let error = await tasks.releaseFromLeader(id: "w1")
        XCTAssertEqual(error, "Leaders and workers are changed on your Walnut computer only, not on the cloud copy.")
        XCTAssertEqual(tasks.tasks.first { $0.id == "w1" }?.parentTaskId, "lead")
        XCTAssertFalse(tasks.wasReleased("w1", from: "lead"), "its page shows the Leader row again")
    }

    func testAWorkerThisPhoneHasNoRowOfIsReleasedFromTheLeaderItsPageShows() async {
        let mock = MockTaskTransport()
        let tasks = store(mock)
        let error = await tasks.releaseFromLeader(id: "elsewhere", leaderId: "lead")
        XCTAssertNil(error)
        XCTAssertTrue(tasks.wasReleased("elsewhere", from: "lead"))
    }

    func testALinkTheFeedBringsBackShowsAgain() async {
        let mock = MockTaskTransport()
        let tasks = store(mock)
        _ = await tasks.releaseFromLeader(id: "w1")
        XCTAssertTrue(tasks.wasReleased("w1", from: "lead"))
        // Adopted again elsewhere (the console's Leader menu): the feed's row names the leader.
        if let i = tasks.tasks.firstIndex(where: { $0.id == "w1" }) { tasks.tasks[i].parentTaskId = "lead" }
        XCTAssertFalse(tasks.wasReleased("w1", from: "lead"))
    }

    func testARowThatPredatesTheReleaseIsReplayedWithoutItsLeader() {
        // What the feed and a list read do with a row while the release is out (`inFlightEdits`).
        let replayed = TasksStore.applyEdit(TasksStore.TaskEdit(leaveLeader: true), to: row("w1", leader: "lead"))
        XCTAssertNil(replayed.parentTaskId)
        XCTAssertFalse(TasksStore.TaskEdit(leaveLeader: true).isEmpty)
        XCTAssertEqual(TasksStore.applyEdit(TasksStore.TaskEdit(priority: "high"), to: row("w1", leader: "lead")).parentTaskId, "lead",
                       "any other edit keeps the leader")
    }

    func testOnceThePageReadItsRelationsAgainTheServerSaysIt() async {
        let mock = MockTaskTransport()
        let tasks = store(mock)
        _ = await tasks.releaseFromLeader(id: "elsewhere", leaderId: "lead")
        tasks.forgetRelease("elsewhere")
        XCTAssertFalse(tasks.wasReleased("elsewhere", from: "lead"), "a link made again elsewhere shows on the next read")
    }

    func testOtherFailuresSayWhatTheServerSaid() {
        let notFound = APIError.server(status: 404, code: "not_found", message: "Task not found", serverHash: nil, serverContent: nil)
        XCTAssertEqual(TasksStore.releaseErrorText(notFound), "This task no longer exists on the server.")
        let other = APIError.server(status: 400, code: "bad_request", message: "nope", serverHash: nil, serverContent: nil)
        XCTAssertEqual(TasksStore.releaseErrorText(other), "Couldn't release it from its leader: nope")
    }
}
