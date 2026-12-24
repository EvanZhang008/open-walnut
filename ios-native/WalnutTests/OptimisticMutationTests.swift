import XCTest
@testable import Walnut

/// MOCK-LAYER tests (testing-ladder middle rung): the REAL TasksStore /
/// TaskDetailController mutation state machines against a scripted transport.
/// Every optimistic path asserts BOTH halves of the contract:
///   1. apply → the observed state flips BEFORE the request resolves
///      (gate-suspended transport), and
///   2. fail → revert: the exact original rows come back + an error message.
/// The pure projection halves (applyEdit, tierMap) live in EventsFeedTests /
/// FocusTierTests (unit rung); the live rung is the Maestro E2E flow.
@MainActor
final class OptimisticMutationTests: XCTestCase {

    private func makeTask(
        _ id: String, title: String = "t", status: String = "todo",
        pinned: Bool? = nil, updatedAt: String = "2026-08-16T00:00:00Z",
        unread: Bool? = nil
    ) -> WalnutTask {
        WalnutTask(
            id: id, title: title, status: status, phase: "TODO",
            priority: "none", project: "", dueDate: nil,
            createdAt: "2026-08-16T00:00:00Z", updatedAt: updatedAt,
            completedAt: nil, starred: nil, pinned: pinned, tags: nil, summary: nil,
            unread: unread
        )
    }

    /// Poll (≤2s) until `condition` holds; `markRead` runs its PATCH in its own Task.
    private func eventually(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func makeSession(_ id: String, title: String? = nil) -> WalnutSession {
        WalnutSession(
            id: id, title: title ?? "Session: demo — hi", taskId: nil, taskTitle: nil,
            project: nil, host: "", processStatus: "idle", model: nil, mode: nil,
            startedAt: "2026-08-16T00:00:00Z", lastActiveAt: "2026-08-16T00:00:00Z",
            messageCount: 1, cwd: nil, pinned: nil, focusTier: nil, description: nil
        )
    }

    private func makeStore(_ mock: MockTaskTransport) -> TasksStore {
        let store = TasksStore(transport: mock)
        return store
    }

    private let boom = APIError.server(
        status: 500, code: "internal", message: "server exploded",
        serverHash: nil, serverContent: nil
    )

    // MARK: - updateTask (status circle / rename / priority / due)

    /// Apply half: the row flips INSTANTLY while the PATCH is still hanging.
    func testUpdateTaskAppliesBeforeTransportResolves() async {
        let mock = MockTaskTransport()
        let gate = CheckedContinuationGate()
        mock.gate = gate
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", status: "todo")]

        let patch = Task { try? await store.updateTask(id: "t1", edit: .init(status: "done")) }
        // Poll (≤2s) until the optimistic write lands — it happens before the
        // first suspension point inside the store, so this is quick.
        for _ in 0..<200 where store.tasks[0].status != "done" {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(store.tasks[0].status, "done",
            "status must flip optimistically while the PATCH is in flight")
        gate.open()
        _ = await patch.value
        XCTAssertEqual(store.tasks[0].status, "done")
    }

    /// Revert half: failure restores the original row and rethrows.
    func testUpdateTaskRevertsOnFailure() async {
        let mock = MockTaskTransport()
        mock.error = boom
        let store = makeStore(mock)
        let original = makeTask("t1", title: "old title", status: "todo")
        store.tasks = [original]

        do {
            _ = try await store.updateTask(id: "t1", edit: .init(title: "new title"))
            XCTFail("must rethrow")
        } catch { /* expected */ }
        XCTAssertEqual(store.tasks[0], original, "failed edit must restore the exact original row")
    }

    /// Rename is the same machine — assert the field specifically.
    func testTitleRenameOptimisticAndRevert() async {
        let mock = MockTaskTransport()
        mock.error = boom
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", title: "before")]
        _ = try? await store.updateTask(id: "t1", edit: .init(title: "after"))
        XCTAssertEqual(store.tasks[0].title, "before")

        mock.error = nil
        _ = try? await store.updateTask(id: "t1", edit: .init(title: "after"))
        XCTAssertEqual(store.tasks[0].title, "after")
    }

    // MARK: - markRead (opening a task clears the board's unread dot)

    /// Apply half: the dot clears at once, while the PATCH (carrying `unread: false`)
    /// is still hanging.
    func testMarkReadClearsTheDotBeforeThePatchResolves() async {
        let mock = MockTaskTransport()
        let gate = CheckedContinuationGate()
        mock.gate = gate
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", unread: true)]

        store.markRead(taskId: "t1")
        await eventually { !store.tasks[0].isUnread && mock.callCount("updateTask") == 1 }
        XCTAssertFalse(store.tasks[0].isUnread, "the dot must clear optimistically")
        XCTAssertEqual(mock.calls.first { $0.name == "updateTask" }?.args.last, "unread=false",
            "the PATCH must carry the read marker and nothing else")
        gate.open()
        // The mock's answer stamps this `updatedAt`, so seeing it means the server row
        // was adopted.
        await eventually { store.tasks[0].updatedAt == "2026-08-16T00:00:01Z" }
        XCTAssertEqual(store.tasks[0].updatedAt, "2026-08-16T00:00:01Z")
        XCTAssertFalse(store.tasks[0].isUnread)
        XCTAssertEqual(mock.callCount("updateTask"), 1, "one open, one request")
    }

    /// A read task costs no request, and neither does an id the store does not hold.
    func testMarkReadOnAReadTaskSendsNothing() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.tasks = [makeTask("t1")]
        store.markRead(taskId: "t1")
        store.markRead(taskId: "not-on-this-phone")
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(mock.callCount("updateTask"), 0)
    }

    /// A second open while the first PATCH runs finds the row already read: one request.
    func testMarkReadTwiceInARowSendsOneRequest() async {
        let mock = MockTaskTransport()
        let gate = CheckedContinuationGate()
        mock.gate = gate
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", unread: true)]
        store.markRead(taskId: "t1")
        await eventually { !store.tasks[0].isUnread }
        store.markRead(taskId: "t1")
        gate.open()
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(mock.callCount("updateTask"), 1)
    }

    /// Revert half: a failed PATCH brings the dot back, because the server still says
    /// unread.
    func testMarkReadFailureBringsTheDotBack() async {
        let mock = MockTaskTransport()
        mock.error = boom
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", unread: true)]
        store.markRead(taskId: "t1")
        await eventually { mock.callCount("updateTask") == 1 && store.tasks[0].isUnread }
        XCTAssertEqual(mock.callCount("updateTask"), 1)
        XCTAssertTrue(store.tasks[0].isUnread, "the rollback must restore the unread row")
    }

    /// Every copy of a row carries the marker: an unrelated edit or a pin must not clear
    /// the dot until the next refresh.
    func testUnrelatedEditsAndPinsKeepTheUnreadMarker() {
        let unread = makeTask("t1", unread: true)
        XCTAssertTrue(TasksStore.applyEdit(.init(status: "done"), to: unread).isUnread)
        XCTAssertTrue(TasksStore.applyEdit(.init(title: "renamed"), to: unread).isUnread)
        XCTAssertTrue(TasksStore.withPinned(unread, true).isUnread)
        XCTAssertFalse(TasksStore.applyEdit(.init(unread: false), to: unread).isUnread)
        XCTAssertNil(
            TasksStore.applyEdit(.init(unread: false), to: unread).unread,
            "read is nil on the row, the projection's own encoding"
        )
    }

    /// A feed upsert that lands mid-PATCH still carrying `unread: true` (emitted for an
    /// unrelated reason) must not flash the dot back on: the in-flight edit is replayed.
    func testAFeedUpsertMidMarkReadDoesNotBringTheDotBack() {
        let store = makeStore(MockTaskTransport())
        store.tasks = [makeTask("t1", unread: true)]
        store._setInFlightEditForTesting(id: "t1", edit: .init(unread: false))
        store._applyFeedMutationsForTesting([.taskUpsert(makeTask("t1", title: "x", unread: true))])
        XCTAssertFalse(store.tasks[0].isUnread)
        XCTAssertEqual(store.tasks[0].title, "x", "the rest of the server row is adopted")
    }

    // MARK: - setPinned

    func testPinAppliesInstantlyAndSetsSatelliteTier() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", pinned: nil)]

        let failure = await store.setPinned(store.tasks[0], pinned: true)
        XCTAssertNil(failure)
        XCTAssertEqual(store.tasks[0].pinned, true)
        XCTAssertEqual(store.tierId(for: "t1"), "satellite", "new pins land in the default tier")
        XCTAssertEqual(mock.callCount("pinTask"), 1)
        // No blocking list refetch on the success path (instant-first rule).
        XCTAssertEqual(mock.callCount("tasks"), 0)
    }

    func testPinRevertsOnFailure() async {
        let mock = MockTaskTransport()
        mock.errorsByEndpoint["pinTask"] = APIError.server(
            status: 409, code: "conflict", message: "Cannot pin a completed task",
            serverHash: nil, serverContent: nil
        )
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", pinned: nil)]

        let failure = await store.setPinned(store.tasks[0], pinned: true)
        XCTAssertEqual(failure, "Completed tasks can't be pinned.")
        XCTAssertNotEqual(store.tasks[0].pinned, true, "failed pin must revert the flag")
        XCTAssertNil(store.tierId(for: "t1"), "failed pin must revert the tier map")
    }

    func testUnpinClearsTierAndRevertsOnFailure() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", pinned: true)]
        store.taskTiers = ["t1": "focus"]

        // Success: tier entry cleared.
        let ok = await store.setPinned(store.tasks[0], pinned: false)
        XCTAssertNil(ok)
        XCTAssertNil(store.tierId(for: "t1"))

        // Failure: pinned flag AND tier entry restored.
        store.tasks = [makeTask("t1", pinned: true)]
        store.taskTiers = ["t1": "focus"]
        mock.errorsByEndpoint["unpinTask"] = boom
        let failure = await store.setPinned(store.tasks[0], pinned: false)
        XCTAssertNotNil(failure)
        XCTAssertEqual(store.tasks[0].pinned, true)
        XCTAssertEqual(store.tierId(for: "t1"), "focus")
    }

    // MARK: - setTier

    func testTierMoveOptimisticThenAdoptsServerSplit() async {
        let mock = MockTaskTransport()
        mock.tierSplitResult = FocusTierResult(
            pinnedTasks: ["t1"], focusTasks: ["t1"], satelliteTasks: [],
            backlogTasks: [], waitTasks: [], customTierTasks: [:]
        )
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", pinned: true)]
        store.taskTiers = ["t1": "satellite"]

        let moveResult = await store.setTier(taskId: "t1", tier: "focus")
        XCTAssertNil(moveResult)
        XCTAssertEqual(store.tierId(for: "t1"), "focus")
        XCTAssertEqual(mock.calls.last, .init(name: "setTaskFocusTier", args: ["t1", "focus"]))
    }

    func testTierMoveRevertsOnFailure() async {
        let mock = MockTaskTransport()
        mock.errorsByEndpoint["setTaskFocusTier"] = APIError.server(
            status: 400, code: "bad_request", message: "Task is not pinned",
            serverHash: nil, serverContent: nil
        )
        let store = makeStore(mock)
        store.taskTiers = ["t1": "satellite"]

        let failure = await store.setTier(taskId: "t1", tier: "focus")
        XCTAssertEqual(failure, "Pin the task first, then choose a tier.")
        XCTAssertEqual(store.tierId(for: "t1"), "satellite", "failed move must revert the map")
    }

    // MARK: - batchSetDone

    func testBatchCompleteAppliesInstantlyRollsBackFailedIds() async {
        let mock = MockTaskTransport()
        mock.batchPhaseResult = BatchPhaseResult(
            changed: [BatchTaskRow(id: "t1", title: nil)],
            failed: [BatchFailure(id: "t2", error: "sync conflict")],
            syncFailed: nil
        )
        let store = makeStore(mock)
        let t2Original = makeTask("t2", status: "todo")
        store.tasks = [makeTask("t1", status: "todo"), t2Original]

        let summary = await store.batchSetDone(["t1", "t2"], done: true)
        XCTAssertNotNil(summary)
        XCTAssertTrue(summary!.contains("1 updated"))
        XCTAssertEqual(store.tasks.first(where: { $0.id == "t1" })?.status, "done",
            "successful id keeps the optimistic flip")
        XCTAssertEqual(store.tasks.first(where: { $0.id == "t2" }), t2Original,
            "failed id must roll back to its original row")
        // No blocking loadTasks() on the batch path anymore.
        XCTAssertEqual(mock.callCount("tasks"), 0)
    }

    func testBatchCompleteFullFailureRollsEverythingBack() async {
        let mock = MockTaskTransport()
        mock.error = boom
        let store = makeStore(mock)
        let originals = [makeTask("t1"), makeTask("t2")]
        store.tasks = originals

        let summary = await store.batchSetDone(["t1", "t2"], done: true)
        XCTAssertNotNil(summary)
        XCTAssertEqual(store.tasks, originals, "thrown batch must restore every row")
    }

    // MARK: - batchDelete / deleteTask

    func testBatchDeleteRemovesInstantlyRestoresFailures() async {
        let mock = MockTaskTransport()
        mock.batchDeleteResult = BatchDeleteResult(
            deleted: [BatchTaskRow(id: "t1", title: nil)],
            failed: [BatchFailure(id: "t2", error: "active sessions")]
        )
        let store = makeStore(mock)
        store.tasks = [makeTask("t1"), makeTask("t2"), makeTask("t3")]

        let summary = await store.batchDelete(["t1", "t2"])
        XCTAssertNotNil(summary) // partial failure reported
        XCTAssertEqual(store.tasks.map(\.id), ["t2", "t3"],
            "t1 stays deleted; failed t2 reappears near its old position")
    }

    func testSingleDeleteOptimisticAndRevert() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.tasks = [makeTask("t1"), makeTask("t2")]

        let deleteResult = await store.deleteTask(id: "t1")
        XCTAssertNil(deleteResult)
        XCTAssertEqual(store.tasks.map(\.id), ["t2"])

        // Failure path: row comes back at its old index; 409 arms force.
        mock.errorsByEndpoint["deleteTask"] = APIError.server(
            status: 409, code: "conflict", message: "2 active sessions",
            serverHash: nil, serverContent: nil
        )
        let failure = await store.deleteTask(id: "t2")
        XCTAssertNotNil(failure)
        XCTAssertEqual(store.tasks.map(\.id), ["t2"], "failed delete must restore the row")
        XCTAssertTrue(store.deleteNeedsForceIds.contains("t2"),
            "409 must arm the force-delete ladder")
    }

    // MARK: - Session rename / archive

    func testSessionRenameOptimisticAndRevert() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.sessions = [makeSession("s1", title: "Old")]

        let renameOk = await store.renameSession(id: "s1", title: "New")
        XCTAssertNil(renameOk)
        XCTAssertEqual(store.sessions[0].title, "New")

        mock.errorsByEndpoint["patchSession"] = boom
        let renameFail = await store.renameSession(id: "s1", title: "Bad")
        XCTAssertNotNil(renameFail)
        XCTAssertEqual(store.sessions[0].title, "New", "failed rename must revert")
    }

    func testSessionArchiveRemovesRowAndRestoresOnFailure() async {
        let mock = MockTaskTransport()
        let store = makeStore(mock)
        store.sessions = [makeSession("s1"), makeSession("s2")]

        let archiveOk = await store.setSessionArchived(id: "s1", archived: true)
        XCTAssertNil(archiveOk)
        XCTAssertEqual(store.sessions.map(\.id), ["s2"], "archive removes the row instantly")

        mock.errorsByEndpoint["patchSession"] = boom
        let archiveFail = await store.setSessionArchived(id: "s2", archived: true)
        XCTAssertNotNil(archiveFail)
        XCTAssertEqual(store.sessions.map(\.id), ["s2"], "failed archive must restore the row")
    }

    // MARK: - TaskDetailController (star / description / note)

    private func makeDetail(starred: Bool? = nil, description: String? = nil, note: String? = nil) -> TaskDetail {
        TaskDetail(
            id: "t1", title: "t", status: "todo", phase: "TODO",
            priority: "none", project: "", description: description,
            summary: nil, note: note, tags: nil, starred: starred, pinned: nil,
            dependsOn: nil, isBlocked: nil, resolvedDependencies: nil,
            dependents: nil, children: nil, parent: nil, sessionIds: nil
        )
    }

    func testStarToggleOptimisticAndRevert() async {
        let mock = MockTaskTransport()
        mock.taskDetailResult = makeDetail(starred: false)
        let controller = TaskDetailController(taskId: "t1", transport: mock)
        await controller.load()

        mock.starResult = true
        await controller.toggleStar()
        XCTAssertEqual(controller.detail?.starred, true)

        mock.errorsByEndpoint["toggleTaskStar"] = boom
        await controller.toggleStar()
        XCTAssertEqual(controller.detail?.starred, true, "failed toggle must revert to starred")
        XCTAssertNotNil(controller.errorMessage)
    }

    func testDescriptionSaveOptimisticAndRevert() async {
        let mock = MockTaskTransport()
        mock.taskDetailResult = makeDetail(description: "old")
        let controller = TaskDetailController(taskId: "t1", transport: mock)
        await controller.load()

        // Success: text swaps instantly (synchronous), API behind.
        controller.save(.description, "new", from: "old")
        XCTAssertEqual(controller.detail?.description, "new",
            "readback must show the new text before the PUT resolves")
        await controller.lastSave?.value
        XCTAssertEqual(controller.detail?.description, "new")
        XCTAssertEqual(mock.lastCall("setTaskField")?.args, ["t1", "description", "new", TextVersion.of("old")])

        // Failure: revert + error, and the words open again with the next Edit.
        mock.errorsByEndpoint["setTaskField"] = boom
        controller.save(.description, "doomed", from: "new")
        XCTAssertEqual(controller.detail?.description, "doomed") // optimistic
        await controller.lastSave?.value
        XCTAssertEqual(controller.detail?.description, "new", "failed save must revert")
        XCTAssertNotNil(controller.errorMessage)
        XCTAssertEqual(controller.edit(.description).text, "doomed")
        XCTAssertEqual(controller.edit(.description).from, "new")
        XCTAssertEqual(controller.edit(.note).text, "", "the other field has its own words")
    }

    func testSaveOverATextChangedElsewhereKeepsBothTexts() async {
        let mock = MockTaskTransport()
        mock.taskDetailResult = makeDetail(note: "old")
        let controller = TaskDetailController(taskId: "t1", transport: mock)
        await controller.load()
        mock.errorsByEndpoint["setTaskField"] = APIError.server(
            status: 409, code: "conflict", message: "changed", serverHash: nil, serverContent: "from the agent")
        controller.save(.note, "mine", from: "old")
        await controller.lastSave?.value
        XCTAssertEqual(controller.detail?.note, "from the agent", "the text there now is shown")
        XCTAssertNotNil(controller.errorMessage)
        let edit = controller.edit(.note)
        XCTAssertEqual(edit.text, "mine\n\nfrom the agent")

        // Saved from there, it goes over the text the person has now seen.
        mock.errorsByEndpoint["setTaskField"] = nil
        controller.save(.note, edit.text, from: edit.from)
        await controller.lastSave?.value
        XCTAssertEqual(mock.lastCall("setTaskField")?.args.last, TextVersion.of("from the agent"))
        XCTAssertEqual(controller.edit(.note).text, "mine\n\nfrom the agent")
        XCTAssertTrue(controller.unsaved.isEmpty)
    }

    func testTheNextSaveNamesTheVersionTheServerStored() async {
        let mock = MockTaskTransport()
        mock.taskDetailResult = makeDetail(note: "old")
        mock.storedVersion = "stored-other" // it masked a secret: not the text that was sent
        let controller = TaskDetailController(taskId: "t1", transport: mock)
        await controller.load()
        controller.save(.note, "one", from: "old")
        controller.save(.note, "two", from: "one")
        await controller.lastSave?.value
        XCTAssertEqual(mock.lastCall("setTaskField")?.args, ["t1", "note", "two", "stored-other"])
    }

    func testTextVersion() {
        // The server's computeContentHash of the same texts.
        XCTAssertEqual(TextVersion.of(""), "e3b0c44298fc")
        XCTAssertEqual(TextVersion.of("caf\u{e9} \u{4f60}"), "346612e0cc48")
        XCTAssertEqual(TextVersion.both("mine\n", "theirs"), "mine\n\ntheirs")
        XCTAssertEqual(TextVersion.both("mine", " \n"), "mine")
        XCTAssertEqual(TextVersion.both("", "theirs"), "theirs")
        XCTAssertNil(TextVersion.theirs(APIError.server(status: 409, code: "conflict", message: "x", serverHash: nil, serverContent: nil)))
        XCTAssertNil(TextVersion.theirs(APIError.cancelled))
    }

    /// A note the answering box does not know is not an empty one: the note box shows a message, not a blank to type over it.
    func testSessionNoteIsUnknownOnlyWhenTheMacDidNotAnswer() throws {
        func note(_ record: String, _ extra: String = "") throws -> String? {
            let json = #"{"session":{"claudeSessionId":"s1"\#(record)},"pendingPermissions":[]\#(extra)}"#
            return try JSONDecoder().decode(SessionDetail.self, from: Data(json.utf8)).knownNote
        }
        XCTAssertEqual(try note(""), "")
        XCTAssertNil(try note("", #","degraded":true"#))
        XCTAssertNil(try note("", #","viaHost":true"#))
        XCTAssertEqual(try note(#","human_note":"mine""#, #","viaHost":true"#), "mine")
    }

    // MARK: - REST refresh must not clobber an in-flight optimistic edit

    func testLoadTasksReplaysInFlightEditOverStaleProjection() async {
        let mock = MockTaskTransport()
        let gate = CheckedContinuationGate()
        let store = makeStore(mock)
        store.tasks = [makeTask("t1", status: "todo")]
        // The projection the refresh will serve still says todo (pre-edit).
        mock.tasksResponse = TasksResponse(
            tasks: [makeTask("t1", status: "todo")], syncedAt: "2026-08-16T00:00:02Z"
        )

        // Start a PATCH that hangs at the transport.
        mock.gate = gate
        let patch = Task { try? await store.updateTask(id: "t1", edit: .init(status: "done")) }
        for _ in 0..<200 where store.tasks[0].status != "done" {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }

        // A refresh lands mid-PATCH: the fetch itself must not be gated.
        mock.gate = nil
        await store.loadTasks()
        XCTAssertEqual(store.tasks[0].status, "done",
            "stale REST refresh must not flash the optimistic edit back")

        gate.open()
        _ = await patch.value
    }
}
