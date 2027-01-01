import XCTest
@testable import Walnut

/// The phone's Transfer sheet: what the server offers, when Transfer is off, and that an unpicked way is not sent.
final class TaskTransferTests: XCTestCase {
    private func options(_ defaultMode: String = "") throws -> TransferOptions {
        let json = """
        { "taskId": "t-1", "source": { "sessionId": "s-1", "engine": "claude", "host": "__local__", "cwd": null },
          "engines": [{ "id": "claude", "displayName": "Claude Code" }, { "id": "codex", "displayName": "Codex" }],
          "hosts": [{ "alias": "__local__", "kind": "laptop", "probedAt": null }, { "alias": "devbox", "label": "Dev box", "kind": "dev-box", "probedAt": null }],
          "options": [{ "engine": "claude", "host": "devbox" }, { "engine": "codex", "host": "devbox", "blockedReason": "Codex is not installed there" }]\(defaultMode) }
        """
        return try JSONDecoder().decode(TransferOptions.self, from: Data(json.utf8))
    }

    func testTransferNeedsAnotherPlaceThatCanRunIt() throws {
        let options = try options()
        var pick = TransferPick(try XCTUnwrap(options.source))
        XCTAssertEqual(pick.blocker(options), "Pick another harness or host.")
        pick.host = "devbox"
        XCTAssertNil(pick.blocker(options))
        pick.engine = "codex"
        XCTAssertEqual(pick.blocker(options), "Codex is not installed there")
        XCTAssertEqual(options.hosts.map(\.name), ["Mac", "Dev box"])
    }

    func testTheServersDefaultIsShownUntilThePersonPicks() throws {
        let old = try options()
        var pick = TransferPick(try XCTUnwrap(old.source))
        XCTAssertEqual(pick.shownMode(old), "carry")
        let new = try options(#", "defaultMode": "brief""#)
        XCTAssertEqual(pick.shownMode(new), "brief")
        XCTAssertNil(pick.mode)
        pick.mode = "carry"
        XCTAssertEqual(pick.shownMode(new), "carry")
    }

    func testAPickedSummaryStartsANewSessionInPlace() throws {
        let options = try options(#", "defaultMode": "brief""#)
        var pick = TransferPick(try XCTUnwrap(options.source))
        XCTAssertNotNil(pick.blocker(options))
        pick.mode = "brief"
        XCTAssertNil(pick.blocker(options))
        XCTAssertNil(pick.place(options))
    }

    func testOnlyAPickedWayIsSent() throws {
        let options = try options(#", "defaultMode": "brief""#)
        var pick = TransferPick(try XCTUnwrap(options.source))
        pick.host = "devbox"
        func sent() throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(pick.body)) as? [String: Any])
        }
        XCTAssertNil(try sent()["mode"])
        XCTAssertEqual(try sent()["host"] as? String, "devbox")
        pick.mode = "carry"
        XCTAssertEqual(try sent()["mode"] as? String, "carry")
        XCTAssertEqual(pick.place(options), "Dev box")
        pick.engine = "codex"
        XCTAssertEqual(pick.place(options), "Codex on Dev box")
    }

    @MainActor
    func testWhatWasTypedOnTheOldSessionGoesOnInTheNewOne() {
        let drafts = ComposerDrafts()
        let old = "session:move-from-\(UUID().uuidString)", new = "session:move-to-\(UUID().uuidString)"
        defer { drafts.clear(old); drafts.clear(new) }
        drafts.setDraft("Water the ferns @[Garden]", key: old)
        drafts.setRefs(["@[Garden]": "<task-ref id=\"t-9\"/>"], key: old)
        drafts.moves(old, into: new)
        XCTAssertEqual(drafts.draft(new), "Water the ferns @[Garden]")
        XCTAssertEqual(drafts.refs(new), ["@[Garden]": "<task-ref id=\"t-9\"/>"])
        XCTAssertEqual(drafts.draft(old), "")
        // Words typed in both: none of them go.
        drafts.setDraft("And the moss", key: old)
        drafts.moves(old, into: new)
        XCTAssertEqual(drafts.draft(new), "And the moss\nWater the ferns @[Garden]")
        // Nothing typed there: the new box keeps its own.
        drafts.moves(old, into: new)
        XCTAssertEqual(drafts.draft(new), "And the moss\nWater the ferns @[Garden]")
    }

    private func job(_ json: String) throws -> TransferJob { try JSONDecoder().decode(TransferJob.self, from: Data(json.utf8)) }

    func testAnAcceptedMoveIsNotADoneOne() throws {
        XCTAssertNil(TaskTransfers.stage(job: try job(#"{"transferId":"xf-1","state":"running"}"#)))
        XCTAssertNil(TaskTransfers.stage(job: try job(#"{"transferId":"xf-1","state":"done","switchState":"pending","switchId":"sw-1"}"#)))
        XCTAssertEqual(TaskTransfers.stage(job: try job(#"{"transferId":"xf-1","state":"done","switchState":"done","sessionId":"s-2"}"#)), .landed(sessionId: "s-2"))
        XCTAssertEqual(TaskTransfers.stage(job: try job(#"{"transferId":"xf-1","state":"unconfirmed","error":"No word"}"#)), .failed("No word"))
    }

    func testTheTasksOwnRecordSaysWhereAMoveStands() {
        func at(_ state: String, step: String? = nil, session: String? = nil, error: String? = nil) -> TaskTransfers.Stage {
            TaskTransfers.stage(of: .init(id: "sw-1", state: state, step: step, session_id: session, error: error))
        }
        XCTAssertEqual(at("pending"), .waitingForTurn)
        XCTAssertEqual(at("switching"), .moving)
        XCTAssertEqual(at("switching", step: "writing_summary"), .writingSummary)
        XCTAssertEqual(at("done", session: "s-2"), .landed(sessionId: "s-2"))
        XCTAssertEqual(at("failed", error: "The disk is full there"), .failed("The disk is full there"))
    }

    func testALostLinkIsReadAgainAndARefusalIsNot() {
        func server(_ status: Int, _ code: String) -> APIError {
            .server(status: status, code: code, message: "words", serverHash: nil, serverContent: nil)
        }
        XCTAssertTrue(TaskTransfers.readAgain(after: APIError.network(underlying: URLError(.timedOut))))
        XCTAssertTrue(TaskTransfers.readAgain(after: server(502, "http_error")))
        XCTAssertTrue(TaskTransfers.readAgain(after: server(503, "needs_leader")))
        XCTAssertFalse(TaskTransfers.readAgain(after: server(502, "host_offline")))
        XCTAssertFalse(TaskTransfers.readAgain(after: server(409, "switch_running")))
    }

    func testWhileTheMacIsAwayOnlyTheHostIsPickedAndTheHarnessStays() throws {
        let away = try options(#", "defaultMode": "brief""#).away(host: "")
        var pick = TransferPick(try XCTUnwrap(away.source))
        XCTAssertNotNil(pick.blocker(away))
        pick.host = "devbox"
        XCTAssertNil(pick.blocker(away))
        XCTAssertEqual(pick.place(away), "Dev box")
        XCTAssertEqual(pick.says(away), "Dev box, starts from a summary")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(pick.body)) as? [String: Any])
        XCTAssertNil(sent["engine"])
        XCTAssertEqual(sent["host"] as? String, "devbox")
    }

    func testOnlyAMoveTheMacNeverSawIsKept() {
        func server(_ status: Int, _ code: String) -> APIError {
            .server(status: status, code: code, message: "words", serverHash: nil, serverContent: nil)
        }
        XCTAssertTrue(TaskTransfers.keeps(after: server(503, "needs_leader")))
        XCTAssertFalse(TaskTransfers.keeps(after: server(501, "not_supported_cloud")))
        XCTAssertFalse(TaskTransfers.keeps(after: APIError.network(underlying: URLError(.timedOut))))
        XCTAssertFalse(TaskTransfers.keeps(after: server(409, "host_offline")))
    }

    /// A move whose answer was lost may have been made: sent again, it would start another new session.
    func testOnlyARequestThatNeverLeftIsSentAgain() {
        XCTAssertTrue(TaskTransfers.neverSent(APIError.network(underlying: URLError(.notConnectedToInternet))))
        XCTAssertFalse(TaskTransfers.neverSent(APIError.network(underlying: URLError(.timedOut))))
        XCTAssertFalse(TaskTransfers.neverSent(APIError.network(underlying: URLError(.networkConnectionLost))))
        XCTAssertFalse(TaskTransfers.neverSent(APIError.badResponse))
    }

    func testALostAnswerIsLookedForAndARefusalIsShown() {
        func server(_ status: Int, _ code: String) -> APIError {
            .server(status: status, code: code, message: "words", serverHash: nil, serverContent: nil)
        }
        XCTAssertTrue(TaskTransfers.answerLost(APIError.network(underlying: URLError(.timedOut))))
        XCTAssertTrue(TaskTransfers.answerLost(APIError.network(underlying: URLError(.networkConnectionLost))))
        XCTAssertTrue(TaskTransfers.answerLost(APIError.badResponse))
        XCTAssertTrue(TaskTransfers.answerLost(server(504, "http_error")))
        XCTAssertFalse(TaskTransfers.answerLost(APIError.network(underlying: URLError(.notConnectedToInternet))))
        XCTAssertFalse(TaskTransfers.answerLost(server(500, "http_error")))
        XCTAssertFalse(TaskTransfers.answerLost(server(409, "engine_unavailable")))
        XCTAssertFalse(TaskTransfers.answerLost(server(503, "needs_leader")))
        XCTAssertFalse(TaskTransfers.answerLost(server(501, "not_supported_cloud")))
    }

    func testALostMoveIsFoundByTheSessionItLeft() throws {
        let asked = try XCTUnwrap(ApprovalDates.parse("2027-01-01T09:00:00.000Z"))
        func found(_ state: String, from: String = "s-1", at: String = "2027-01-01T09:00:01.000Z", active: String = "s-1") throws -> (String?, Bool) {
            let json = #"{"activeSessionId":"\#(active)","engineSwitch":{"id":"sw-1","state":"\#(state)","from_session_id":"\#(from)","at":"\#(at)","to":{"engine":"claude","host":"cloud"}}}"#
            let now = try JSONDecoder().decode(TaskSwitchAnswer.self, from: Data(json.utf8))
            return (now.move(from: "s-1", to: "cloud", askedAt: asked)?.id, now.stillOn("s-1"))
        }
        XCTAssertEqual(try found("switching").0, "sw-1")
        XCTAssertEqual(try found("done", active: "s-2").0, "sw-1")
        XCTAssertEqual(try found("failed").0, "sw-1")
        XCTAssertNil(try found("failed", at: "2027-01-01T08:40:00.000Z").0, "an earlier try that failed is not this one")
        XCTAssertNil(try found("done", from: "s-0").0, "the move that made this session is not one that left it")
        XCTAssertTrue(try found("done", from: "s-0").1)
        XCTAssertFalse(try found("done", from: "s-2", active: "s-3").1, "the task went on without it: nothing is asked again")
    }

    func testEachChatOfAMoveLeadsToTheOther() {
        typealias Link = TaskTransfers.Link
        var links = TaskTransfers.linked([], Link(from: "a", to: "b", place: "Dev box"))
        links = TaskTransfers.linked(links, Link(from: "b", to: "c", place: nil))
        XCTAssertEqual(links.map(\.to), ["b", "c"])
        // Back to the first session: it leads on to nowhere, and the last one leads to it.
        links = TaskTransfers.linked(links, Link(from: "c", to: "a", place: nil))
        XCTAssertNil(links.first { $0.from == "a" })
        XCTAssertEqual(links.last, Link(from: "c", to: "a", place: nil))
    }

    func testARefusalSaysWhatToDo() {
        func server(_ status: Int, _ code: String, _ words: String) -> APIError {
            .server(status: status, code: code, message: words, serverHash: nil, serverContent: nil)
        }
        XCTAssertTrue(TaskTransfers.why(APIError.network(underlying: URLError(.notConnectedToInternet))).contains("nothing was moved"))
        XCTAssertFalse(TaskTransfers.why(server(500, "http_error", "Internal Server Error")).contains("Internal"))
        XCTAssertTrue(TaskTransfers.why(server(501, "not_supported_cloud", "Runs on your Mac only")).contains("Your Mac is not connected"))
        XCTAssertEqual(TaskTransfers.why(server(409, "host_offline", "Dev box is not connected now.")), "Dev box is not connected now.")
    }

    func testPicksAreKeptOnlyWhileTheyStillHold() throws {
        let options = try options(#", "defaultMode": "brief""#)
        var pick = TransferPick(try XCTUnwrap(options.source))
        pick.host = "devbox"
        XCTAssertTrue(pick.holds(in: options))
        XCTAssertEqual(pick.says(options), "Claude Code on Dev box, starts from a summary")
        pick.mode = "carry"
        XCTAssertEqual(pick.says(options), "Claude Code on Dev box, carries the conversation")
        pick.host = "gone"
        XCTAssertFalse(pick.holds(in: options))
    }

    func testAnotherMoveOfTheTaskIsNotTakenForThisOne() throws {
        let json = #"{"engineSwitch":{"id":"sw-1","state":"switching","step":"writing_summary","to":{"engine":"claude","host":"cloud"}}}"#
        let now = try XCTUnwrap(JSONDecoder().decode(TaskSwitchAnswer.self, from: Data(json.utf8)).engineSwitch)
        XCTAssertTrue(now.goes(to: "cloud"))
        XCTAssertFalse(now.goes(to: "devbox"))
        XCTAssertFalse(now.takenBack)
        let gone = TaskSwitchAnswer.Switch(id: "sw-1", state: "failed", error: "cancelled")
        XCTAssertTrue(gone.takenBack)
        XCTAssertTrue(gone.goes(to: "devbox"))
    }

    func testAMoveJoinedToAnotherOneSaysWhereItWent() throws {
        let asked = TransferBody(engine: "claude", host: "devbox", mode: nil, wait_ms: 1)
        func at(_ target: String) throws -> String? {
            TaskTransfers.elsewhere(try job(#"{"transferId":"xf-1","state":"done","target":\#(target)}"#), asked: asked)
        }
        XCTAssertNil(try at(#"{"engine":"claude","host":"devbox","cwd":"/w"}"#))
        XCTAssertEqual(try at(#"{"engine":"claude","host":"__local__"}"#), "Mac")
        XCTAssertEqual(try at(#"{"engine":"codex","host":"cloud"}"#), "codex on cloud")
    }
}
