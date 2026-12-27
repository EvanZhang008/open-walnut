import XCTest
@testable import Walnut

/// What a new session's draft says its permission is, against what its start runs in.
final class DraftPermissionTests: XCTestCase {
    private func answer(_ json: String) throws -> EngineLaunchMode {
        try JSONDecoder().decode(EngineLaunchMode.self, from: Data(json.utf8))
    }

    /// Nothing picked: the pill says what the server starts the engine in, and nothing is sent.
    func testAnUntouchedDraftSaysTheServersModeAndSendsNone() throws {
        for (json, label) in [
            (#"{"engine":"claude","mode":"auto","source":"fallback"}"#, "Auto"),
            (#"{"engine":"claude","mode":"bypass","source":"settings"}"#, "Bypass"),
            (#"{"engine":"codex","preset":"agent","mode":"default","source":"fallback"}"#, "Approve for me"),
            (#"{"engine":"codex","preset":"agent-full-access","mode":"bypass","source":"walnut"}"#, "Full access"),
            (#"{"engine":"codex","preset":"read-only","mode":"default","source":"settings"}"#, "Ask for approval"),
            (#"{"engine":"gemini","mode":"bypass","source":"fallback"}"#, "Bypass"),
        ] {
            let server = try answer(json)
            let draft = DraftPermission(server: server, engine: server.engine)
            XCTAssertEqual(draft.label, label, json)
            XCTAssertNil(draft.wire)
        }
    }

    /// The answer is not in, or is not about this start: the draft claims no mode.
    func testAnAnswerThatIsNotKnownIsNeverGuessed() throws {
        XCTAssertNil(DraftPermission().label)
        let unread = try answer(#"{"engine":"codex","preset":"agent","mode":"default","source":"fallback","degraded":true}"#)
        XCTAssertNil(DraftPermission(server: unread, engine: "codex").label)
        let codex = try answer(#"{"engine":"codex","preset":"agent-full-access","mode":"bypass","source":"walnut"}"#)
        XCTAssertNil(DraftPermission(server: codex, engine: "claude").label, "a Claude model was just picked over the project's Codex")
        XCTAssertNil(DraftPermission(server: try answer(#"{"engine":"claude","mode":"default","source":"engine"}"#)).label, "a policy file decides, in a mode not read")
        XCTAssertNil(DraftPermission(project: .accept, engine: "codex").label, "Claude Code may run instead, in Accept Edits")
        XCTAssertThrowsError(try answer(#"{"mode":"default","source":"engine"}"#), "an answer that names no engine is not this route's")
    }

    /// Every pick is sent, on every engine and over any default. Bypass was not (2026-12-27).
    func testEveryPickIsSentAsPicked() {
        for engine in ["claude", "codex", "gemini"] {
            for project: DraftPermission.Mode? in [nil, .accept] {
                for mode in DraftPermission.choices(engine) {
                    let draft = DraftPermission(picked: mode, project: project, server: .init(engine: engine, mode: "auto"), engine: engine)
                    XCTAssertEqual(draft.wire, mode.rawValue)
                    XCTAssertEqual(draft.mode, mode)
                }
            }
        }
    }

    /// The project's mode is the server's to apply; an engine without it asks, and the pill says so.
    func testAProjectsModeShowsAndIsLeftToTheServer() {
        let claude = DraftPermission(project: .accept, server: .init(mode: "bypass"))
        XCTAssertEqual(claude.label, "Accept Edits")
        XCTAssertNil(claude.wire)
        let codex = EngineLaunchMode(engine: "codex", mode: "accept", source: "project")
        XCTAssertEqual(DraftPermission(project: .accept, server: codex, engine: "codex").label, "Approve for me")
        XCTAssertEqual(DraftPermission(project: .plan, server: codex, engine: "codex").label, "Plan")
    }

    @MainActor
    func testTheMenuChecksTheModeTheStartRunsIn() {
        func checked(_ draft: DraftPermission) -> [String] {
            NewSessionChatView.modeMenu(draft).sections[0].items.filter(\.checked).map(\.title)
        }
        XCTAssertEqual(checked(DraftPermission(server: .init(mode: "auto"))), ["Auto"])
        XCTAssertEqual(checked(DraftPermission(server: .init(engine: "codex", mode: "default", preset: "agent"), engine: "codex")), ["Approve for me"])
        XCTAssertEqual(checked(DraftPermission(server: .init(engine: "codex", mode: "default", preset: "read-only"), engine: "codex")), [])
        XCTAssertEqual(checked(DraftPermission()), [])
    }

    func testTheReadNamesTheStartItIsAbout() {
        XCTAssertEqual(LaunchModeQuery().path, "/api/v1/sessions/launch-mode")
        XCTAssertEqual(LaunchModeQuery(host: "devbox", cwd: "/w/a b", project: "Walnut", model: "sonnet", namesClaude: true).path,
                       "/api/v1/sessions/launch-mode?host=devbox&cwd=%2Fw%2Fa%20b&project=Walnut&model=sonnet&engine=claude")
        XCTAssertEqual(LaunchModeQuery(cwd: "typing", taskId: "t1").path, "/api/v1/sessions/launch-mode?taskId=t1", "half a path is no folder")
        XCTAssertEqual(LaunchModeQuery(host: "devbox", project: "Walnut", fromProject: true).path, "/api/v1/sessions/launch-mode?host=devbox&project=Walnut&fromProject=true")
        XCTAssertEqual(LaunchModeQuery(project: "Walnut", fromProject: true).path, "/api/v1/sessions/launch-mode?host=__local__&project=Walnut&fromProject=true",
                       "moved to the primary computer: no host would be the project's own")
        XCTAssertEqual(LaunchModeQuery(quickChat: true).path, "/api/v1/sessions/launch-mode?walnutAgent=true")
    }

    /// Another model on the same place keeps the words on screen; another place does not.
    func testOnlyAnotherModelKeepsTheLastAnswer() {
        let start = LaunchModeQuery(host: "devbox", cwd: "/w/a", project: "Walnut")
        var model = start
        (model.model, model.namesClaude) = ("opus", true)
        XCTAssertTrue(model.samePlace(as: start))
        for other in [LaunchModeQuery(cwd: "/w/a", project: "Walnut"), LaunchModeQuery(host: "devbox", cwd: "/w/b", project: "Walnut"),
                      LaunchModeQuery(host: "devbox", cwd: "/w/a", project: "Home")] {
            XCTAssertFalse(other.samePlace(as: start))
        }
    }
}
