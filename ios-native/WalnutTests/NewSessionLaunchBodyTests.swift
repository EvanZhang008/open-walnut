import XCTest
@testable import Walnut

/// The create call the chat-shaped launcher makes, and the directory listing it
/// ranks against.
///
/// The bug class: a session that silently launches somewhere other than where the
/// user pointed it. `cwd` and `host` are the two fields that decide which machine
/// and which folder the CLI wakes up in, and `201` means ACCEPTED not spawned, so
/// a wrong value here does not fail loudly: it becomes an opaque session error
/// minutes later. Each assertion pins one field's spelling on the wire.
final class NewSessionLaunchBodyTests: XCTestCase {

    private func body(
        cwd: String = "/Users/x/walnut", host: String? = nil, message: String = "hi",
        taskId: String? = nil, mode: String? = nil, model: String? = nil,
        effort: String? = nil, project: String? = nil
    ) -> WalnutAPI.CreateSessionBody {
        WalnutAPI.createSessionBody(
            cwd: cwd, host: host, message: message, taskId: taskId, mode: mode, model: model,
            effort: effort, project: project
        )
    }

    // MARK: - effort

    /// A picked level rides as `effort`; Default (nil or "") sends no field, so Claude Code's
    /// own setting decides and an older server behaves as before.
    func testEffortRidesOnlyWhenPicked() throws {
        XCTAssertEqual(body(effort: "xhigh").effort, "xhigh")
        XCTAssertNil(body(effort: nil).effort)
        XCTAssertNil(body(effort: "").effort)
        let json = try XCTUnwrap(String(data: JSONEncoder().encode(body()), encoding: .utf8))
        XCTAssertFalse(json.contains("effort"), "no effort key on the wire without a pick: \(json)")
    }

    // MARK: - cwd + host

    /// The picked folder rides verbatim: no trimming, no normalization the server
    /// didn't ask for.
    func testCwdRidesVerbatim() {
        XCTAssertEqual(body(cwd: "/Users/x/my project").cwd, "/Users/x/my project",
                       "a folder name with a space is a real path, not input to sanitize")
    }

    /// Local is expressed as ABSENT, not "". Both mean the primary box to the
    /// server, and one spelling keeps the "which machine" question single-valued.
    func testLocalHostIsOmittedRatherThanSentAsEmptyString() {
        XCTAssertNil(body(host: "").host)
        XCTAssertNil(body(host: nil).host)
    }

    func testRemoteHostAliasIsSentAsGiven() {
        XCTAssertEqual(body(host: "clouddev").host, "clouddev")
    }

    // MARK: - model

    /// The model the launcher picked must actually reach the server, or the
    /// session silently runs on the default and the pill lied at launch time.
    func testPickedModelRidesTheCreateCall() {
        XCTAssertEqual(body(model: "opus").model, "opus")
        XCTAssertEqual(body(model: "global.anthropic.claude-sonnet-5").model,
                       "global.anthropic.claude-sonnet-5")
    }

    /// "default" is the catalog's no-op row and nil is "server decides": both must
    /// omit the key so an old server behaves exactly as it did before the field.
    func testDefaultAndEmptyModelsAreOmitted() {
        XCTAssertNil(body(model: nil).model)
        XCTAssertNil(body(model: "").model)
        XCTAssertNil(body(model: "default").model, "'default' is the no-op row, not a model id")
    }

    // MARK: - mode

    /// bypass is the server's own default, so the launcher sends nil for it (the
    /// caller's rule); an explicitly chosen non-default mode must ride.
    func testExplicitModeRidesAndCallerCanOmitTheDefault() {
        XCTAssertEqual(body(mode: "plan").mode, "plan")
        XCTAssertNil(body(mode: nil).mode)
    }

    // MARK: - Encoded shape

    /// Omission must be real omission in JSON, not `null`: the server's validator
    /// reads absent and null the same way today, but a present-null key is a
    /// promise this client shouldn't make.
    func testOmittedFieldsEncodeAsAbsentKeys() throws {
        let encoded = try JSONEncoder().encode(body(host: "", mode: nil, model: "default"))
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        )
        XCTAssertEqual(object["cwd"] as? String, "/Users/x/walnut")
        XCTAssertNil(object["host"], "local must not appear as a host key at all")
        XCTAssertNil(object["model"])
        XCTAssertNil(object["mode"])
        XCTAssertNil(object["taskId"])
        XCTAssertNil(object["project"])
    }

    /// A task-linked launch keeps its link (the sheet path still uses this).
    func testTaskIdRidesWhenLinking() {
        XCTAssertEqual(body(taskId: "task-7").taskId, "task-7")
    }

    // MARK: - project

    /// The draft's project pill files the task the launch creates.
    func testAPickedProjectRidesATasklessLaunch() {
        XCTAssertEqual(body(project: "marina").project, "marina")
    }

    /// "" is the Inbox, which absent already means; whitespace is no project either.
    func testTheInboxIsSentAsAbsent() {
        XCTAssertNil(body(project: nil).project)
        XCTAssertNil(body(project: "").project)
        XCTAssertNil(body(project: "   ").project)
    }

    /// A launch linked to a task keeps that task's project: the field would only be a
    /// second, conflicting answer.
    func testATaskLinkedLaunchNeverSendsAProject() {
        XCTAssertNil(body(taskId: "task-7", project: "marina").project)
    }

    // MARK: - DirListing decoding

    /// `exists: false` still arrives as HTTP 200 (the listed directory is absent),
    /// which the picker must be able to read rather than treating as an error.
    func testDirListingDecodesTheAbsentDirectoryCase() throws {
        let json = #"{"dirs":[],"parent":"/Users/x","exists":false}"#
        let listing = try JSONDecoder().decode(DirListing.self, from: Data(json.utf8))
        XCTAssertFalse(listing.exists)
        XCTAssertEqual(listing.parent, "/Users/x")
        XCTAssertTrue(listing.dirs.isEmpty)
    }

    /// An older server omits `exists`. Defaulting to false would make every
    /// listing look like a missing directory, so it defaults to true.
    func testDirListingDefaultsExistsToTrueWhenTheServerOmitsIt() throws {
        let json = #"{"dirs":["/Users/x/a"],"parent":"/Users/x"}"#
        let listing = try JSONDecoder().decode(DirListing.self, from: Data(json.utf8))
        XCTAssertTrue(listing.exists)
        XCTAssertEqual(listing.dirs, ["/Users/x/a"])
    }

    /// A malformed listing degrades to empty instead of throwing: the picker's
    /// whole point is that a failed listing never blocks a typed path.
    func testDirListingDegradesRatherThanThrowing() throws {
        let json = #"{"dirs":"nope","parent":null}"#
        let listing = try JSONDecoder().decode(DirListing.self, from: Data(json.utf8))
        XCTAssertTrue(listing.dirs.isEmpty)
        XCTAssertEqual(listing.parent, "")
        XCTAssertTrue(listing.exists)
    }

    // MARK: - Chip identity across the launcher

    /// The launcher's "is this the folder I already picked" check must agree with
    /// the web's chip identity, including the wire's "" vs the ranker's nil.
    func testQuickFolderIdentityMatchesTheWebChipKey() {
        let wire = SessionLaunchOptions.Dir(
            cwd: "/Users/x/walnut", host: "", hostLabel: nil,
            lastUsed: "2026-08-27T00:00:00Z", count: 3
        )
        XCTAssertEqual(
            PathRanking.pathChipKey(dir: wire),
            PathRanking.pathChipKey(cwd: "/Users/x/walnut", host: nil),
            "an empty-string host and a nil host are the same machine"
        )
        let remote = SessionLaunchOptions.Dir(
            cwd: "/workspace", host: "clouddev", hostLabel: "Big box",
            lastUsed: "2026-08-27T00:00:00Z", count: 1
        )
        XCTAssertEqual(PathRanking.pathChipKey(dir: remote), "clouddev::/workspace")
    }

    /// The launch bar's folder label is the web's pathLabel: basename, plus the
    /// host when remote, and an explicit prompt when nothing is chosen.
    func testLaunchBarFolderLabelMatchesTheWebPathLabel() {
        XCTAssertEqual(PathRanking.pathLabel(cwd: "", host: nil, hostLabel: nil), "Choose folder…")
        XCTAssertEqual(PathRanking.pathLabel(cwd: "/Users/x/walnut", host: nil, hostLabel: nil), "walnut")
        XCTAssertEqual(
            PathRanking.pathLabel(cwd: "/workspace/proj", host: "clouddev", hostLabel: "Big box"),
            "proj · Big box"
        )
    }

    // MARK: - The model and mode pills on the composer's bottom row

    /// The model menu: Default first (the empty id, which the pick maps back to no
    /// model at all), then the aliases the launch route accepts, the pick checked.
    func testDraftModelMenuOffersDefaultThenTheLaunchAliases() {
        let menu = NewSessionChatView.modelMenu(selected: nil)
        // Section 0 is the model; the Effort section after it has its own test.
        let items = menu.sections[0].items
        XCTAssertEqual(items.map(\.title), ["Default", "Opus", "Sonnet", "Haiku"])
        XCTAssertEqual(items.map(\.choice), [.model(""), .model("opus"), .model("sonnet"), .model("haiku")])
        XCTAssertEqual(items.filter(\.checked).map(\.title), ["Default"])
        XCTAssertEqual(menu.sections.map(\.title), ["Model: Default", "Effort"], "headed by the pick, like the live pill")

        let picked = NewSessionChatView.modelMenu(selected: "sonnet").sections[0].items
        XCTAssertEqual(picked.filter(\.checked).map(\.title), ["Sonnet"], "exactly one row is checked")
    }

    /// The effort section: Default (the empty level, which the pick maps back to no
    /// --effort), then every level, the pick checked and named in the heading.
    func testDraftMenuOffersEffortDefaultThenEveryLevel() {
        let none = NewSessionChatView.modelMenu(selected: nil).sections[1]
        XCTAssertEqual(none.items.map(\.choice), [.effort(""), .effort("low"), .effort("medium"), .effort("high"), .effort("xhigh"), .effort("max")])
        XCTAssertEqual(none.items.filter(\.checked).map(\.title), ["Default"])
        let picked = NewSessionChatView.modelMenu(selected: "opus", effort: "max").sections[1]
        XCTAssertEqual(picked.items.filter(\.checked).map(\.title), ["Max"])
        XCTAssertEqual(picked.title, "Effort: Max")
    }

    /// The mode menu lists every mode the launch can carry, by its wire spelling,
    /// so a pick round-trips into the create call unchanged.
    func testDraftModeMenuListsEveryModeByItsWireSpelling() {
        let items = NewSessionChatView.modeMenu(DraftPermission(picked: .plan)).sections.flatMap(\.items)
        XCTAssertEqual(items.map(\.choice), NewSessionSheet.PermissionMode.allCases.map { .mode($0.rawValue) })
        XCTAssertEqual(items.filter(\.checked).map(\.title), ["Plan"])
        XCTAssertEqual(NewSessionChatView.modeMenu(DraftPermission(picked: .plan)).sections.map(\.title), ["Mode: Plan"])
        for case .mode(let raw) in items.map(\.choice) {
            XCTAssertNotNil(NewSessionSheet.PermissionMode(rawValue: raw), "\(raw) must parse back")
        }
    }

    /// The pill's words: the picked alias, or a plain statement of the default.
    func testDraftModelPillLabel() {
        XCTAssertEqual(NewSessionChatView.modelLabel(nil), "Default model")
        XCTAssertEqual(NewSessionChatView.modelLabel("opus"), "Opus")
    }
}
