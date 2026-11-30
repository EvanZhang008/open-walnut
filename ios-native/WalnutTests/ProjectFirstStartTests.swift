import XCTest
@testable import Walnut

/// The new-task sheet's rules (experiment `project_first_start`, v6): which project a folder is,
/// the Where crumbs, whether Auto can run on a host, the per-project memory, the line under the
/// group, and what Start sends. The web draft keeps the same rules (draft-work-in.ts and its v6
/// twins); every case here is one of the spec's states.
///
/// Fixtures: Marina starts in a fresh git worktree of /work/marina on the Mac; Acme in a plugin
/// "Package workspace" (packages alpha, beta) of /home/u/acme on the devbox; Notes works in its
/// own folder /work/notes on the Mac; Errands has no folder at all. ProjectFirstPlacesTests
/// shares them.
final class ProjectFirstStartTests: XCTestCase {

    // MARK: Fixtures

    static let marina = WalnutProjectSource(
        name: "Marina", source: "local",
        startSource: ProjectStartSource(provider: "git-worktree", providerName: "Git worktree", anchor: "/work/marina", host: "__local__"))
    static let acme = WalnutProjectSource(
        name: "Acme", source: "local",
        startSource: ProjectStartSource(provider: "multi", providerName: "Package workspace", anchor: "/home/u/acme", host: "devbox",
                                        hostLabel: "Devbox", inputs: ["packages": .array([.string("alpha"), .string("beta")])],
                                        suggestions: ["packages": ["alpha", "beta", "gamma"]]))
    static let notes = WalnutProjectSource(
        name: "Notes", source: "local", metadata: .init(defaultCwd: "/work/notes", defaultHost: "__local__"))
    static let errands = WalnutProjectSource(name: "Errands", source: "local")
    static let rows = [marina, acme, notes, errands]

    static func dir(_ cwd: String, _ host: String = "", ago: String = "2026-11-20T10:00:00Z") -> SessionLaunchOptions.Dir {
        .init(cwd: cwd, host: host, hostLabel: nil, lastUsed: ago, count: 1)
    }

    static func session(_ project: String?, cwd: String?, host: String = "", at: String) -> WalnutSession {
        WalnutSession(id: UUID().uuidString, title: "t", taskId: "t1", taskTitle: "t", project: project, host: host,
                      processStatus: "idle", model: nil, mode: nil, startedAt: at, lastActiveAt: at, messageCount: 0,
                      cwd: cwd, pinned: nil, focusTier: nil, description: nil)
    }

    private func ctx(dirs: [SessionLaunchOptions.Dir] = [], sessions: [WalnutSession] = []) -> ProjectFirstContext {
        Self.context(dirs: dirs, sessions: sessions)
    }

    /// The fixtures' context, shared with ProjectFirstPlacesTests.
    static func context(dirs: [SessionLaunchOptions.Dir] = [], sessions: [WalnutSession] = []) -> ProjectFirstContext {
        ProjectFirstContext(
            rows: Dictionary(uniqueKeysWithValues: Self.rows.map { ($0.name.lowercased(), $0) }),
            hosts: [.init(alias: "", label: "This Mac"), .init(alias: "devbox", label: "Devbox")],
            dirs: dirs, sessions: sessions, now: Date(timeIntervalSince1970: 1_800_000_000),
            ago: { _ in "yesterday" })
    }

    // MARK: Wire shapes

    func testStartSourceDecodesTolerantly() throws {
        let json = #"{"projects":[{"name":"Acme","source":"local","start_source":{"provider":"multi","provider_name":"Package workspace","anchor":"/a","host":"devbox","inputs":{"packages":["alpha"],"n":3},"suggestions":{"packages":["alpha","beta"],"bad":7}}},{"name":"Old","source":"local","start_source":"odd"},{"name":"Plain","source":"local","metadata":{"default_cwd":"/p","default_host":"__local__"}}]}"#
        struct Wrapper: Decodable { let projects: [WalnutProjectSource] }
        let rows = try JSONDecoder().decode(Wrapper.self, from: Data(json.utf8)).projects
        XCTAssertEqual(rows.count, 3, "an odd source never fails the list")
        let source = try XCTUnwrap(rows[0].startSource)
        XCTAssertEqual(source.hostAlias, "devbox")
        XCTAssertEqual(source.suggestions, ["packages": ["alpha", "beta"]])
        XCTAssertEqual(source.listFields.map(\.name), ["packages"])
        XCTAssertEqual(source.listFields.first?.favourites, ["alpha"])
        XCTAssertNil(rows[1].startSource)
        XCTAssertEqual(rows[2].home, ProjectFirst.Place(cwd: "/p", host: ""))
    }

    func testAStartFromAProjectNamesItsHostAndTickedValues() throws {
        var pick = ProjectStartPick(project: "Acme", source: try XCTUnwrap(Self.acme.startSource), host: "")
        pick.values["packages"] = ["beta", "gamma"]
        var body = WalnutAPI.createSessionBody(cwd: "/ignored", host: nil, message: "go", taskId: nil, mode: nil, model: nil)
        body.startFrom(pick)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        XCTAssertEqual(json["fromProject"] as? Bool, true)
        XCTAssertEqual(json["project"] as? String, "Acme")
        XCTAssertEqual(json["host"] as? String, "__local__", "the primary box is named, never left to the project's default")
        XCTAssertEqual((json["workspaceInputs"] as? [String: Any])?["packages"] as? [String], ["beta", "gamma"])
        let plain = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(WalnutAPI.createSessionBody(cwd: "/w", host: nil, message: "", taskId: nil, mode: nil, model: nil))) as? [String: Any])
        XCTAssertNil(plain["fromProject"], "a folder launch sends no project-start fields")
        XCTAssertNil(plain["workspaceInputs"])
    }

    func testQuickChatIsAnAskWithNoFolder() throws {
        let json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(WalnutAPI.quickChatBody(message: "hi", model: "default", mode: nil))) as? [String: Any])
        XCTAssertEqual(json["walnutAgent"] as? Bool, true)
        XCTAssertNil(json["model"], "Default sends no model")
        XCTAssertNil(json["cwd"])
    }

    func testAPreparingAnswerWaitsAndAWorkspaceErrorHandsOver() throws {
        let preparing = try JSONDecoder().decode(SessionLaunched.self, from: Data(#"{"taskId":"t1","preparing":true}"#.utf8))
        XCTAssertEqual(LaunchAnswerStep.of(preparing), .awaitSession(taskId: "t1", preparing: true))
        let failed = try JSONDecoder().decode(SessionLaunched.self, from: Data(#"{"taskId":"t1","title":"x","preparing":false,"workspaceError":"No space"}"#.utf8))
        XCTAssertEqual(LaunchAnswerStep.of(failed), .workspaceFailed(taskId: "t1", message: "No space"))
        let plain = try JSONDecoder().decode(SessionLaunched.self, from: Data(#"{"sessionId":"s1","taskId":"t1","title":"x"}"#.utf8))
        XCTAssertEqual(LaunchAnswerStep.of(plain), .openSession("s1"))
    }

    // MARK: Which project a folder is

    func testDetectProjectFromFolder() {
        let rows = Self.rows
        XCTAssertEqual(ProjectFirst.detectProject(cwd: "/work/marina/web/", host: "", rows: rows)?.project, "Marina")
        XCTAssertEqual(ProjectFirst.detectProject(cwd: "/work/marina", host: "__local__", rows: rows)?.hasSource, true)
        XCTAssertNil(ProjectFirst.detectProject(cwd: "/work/marina", host: "devbox", rows: rows), "another host's folder is not its code")
        XCTAssertEqual(ProjectFirst.detectProject(cwd: "/work/notes", host: "", rows: rows), .init(project: "Notes", hasSource: false))
        XCTAssertNil(ProjectFirst.detectProject(cwd: "/work/notes/sub", host: "", rows: rows), "a project's own folder matches only itself")
        XCTAssertEqual(ProjectFirst.detectProject(cwd: "/Users/u/.open-walnut-worktrees/marina/fix-1", host: "", rows: rows)?.project, "Marina")
        XCTAssertNil(ProjectFirst.detectProject(cwd: "/Users/u/.open-walnut-worktrees/marina", host: "", rows: rows),
                     "the folder that only holds the worktrees is none of them")
        XCTAssertNil(ProjectFirst.detectProject(cwd: "/Users/u", host: "", rows: rows), "a home folder never names a project")
        let twin = WalnutProjectSource(name: "Marina Two", source: "local",
                                       startSource: ProjectStartSource(provider: "git-worktree", anchor: "/work/marina", host: "__local__"))
        XCTAssertNil(ProjectFirst.detectProject(cwd: "/work/marina", host: "", rows: rows + [twin]), "two projects at one folder name none")
    }

    // MARK: Crumbs

    func testCrumbsKeepTheLastPartsAndFoldTheMiddle() {
        let three = ProjectFirst.crumbs("/projects/u/remote/open-walnut", keep: 3)
        XCTAssertEqual(three.map(\.title), ["…", "u", "remote", "open-walnut"])
        XCTAssertEqual(three[0].dir, "/projects", "the … opens the folded level")
        XCTAssertEqual(three.last?.kind, .last)
        XCTAssertEqual(ProjectFirst.crumbs("/a/b", keep: 3).map(\.title), ["a", "b"], "a short path has no …")
        let tilde = ProjectFirst.crumbs("~/code/x/", keep: 1)
        XCTAssertEqual(tilde.map(\.title), ["…", "x"])
        XCTAssertEqual(tilde[0].dir, "~/code")
        XCTAssertEqual(ProjectFirst.crumbs("~/code", keep: 3).map(\.title), ["~", "code"])
        XCTAssertEqual(ProjectFirst.crumbs("~/code", keep: 3)[1].dir, "~/code")
        let fitted = ProjectFirst.fittedCrumbs("/a/b/c/d/folder-name") { $0.count <= 3 }
        XCTAssertEqual(fitted.map(\.title), ["…", "d", "folder-name"])
        XCTAssertEqual(ProjectFirst.fittedCrumbs("/a/b/c/d/e") { _ in false }.map(\.title), ["…", "e"],
                       "the folder name alone when nothing fits; it is never cut")
    }

    // MARK: Can Auto run here

    func testAutoAvailabilityPerHostAndSource() {
        let c = ctx(dirs: [Self.dir("/work/marina", "devbox")])
        XCTAssertEqual(c.availability("", on: ""), .noProject)
        XCTAssertEqual(c.availability("Marina", on: ""), .ok(moved: false))
        XCTAssertEqual(c.availability("Marina", on: "devbox"), .ok(moved: true), "a checkout there: Auto moves with the host")
        XCTAssertEqual(ctx().availability("Marina", on: "devbox"),
                       .cannot(main: "No Marina checkout", reason: "Devbox has no Marina checkout."))
        XCTAssertEqual(ctx().availability("Acme", on: ""),
                       .cannot(main: "No Package workspace", reason: "This Mac cannot make a Package workspace."))
        XCTAssertEqual(ctx().availability("Notes", on: "devbox"),
                       .cannot(main: "Its folder is on This Mac", reason: "notes is on This Mac, not on Devbox."))
        XCTAssertEqual(ctx().availability("Errands", on: ""), .ok(moved: false),
                       "no source and no folder: the home folder, which every host has (the web's autoOn)")
        XCTAssertEqual(ctx().availability("Errands", on: "devbox"), .ok(moved: false), "never said to have moved")
        XCTAssertEqual(ProjectFirst.homeFolder(on: "", dirs: [Self.dir("/Users/u/code/x")]), "/Users/u")
    }

    func testWhatAutoMakes() {
        XCTAssertEqual(ProjectFirst.autoKind(ProjectFirst.kind(Self.marina)), "New worktree")
        XCTAssertEqual(ProjectFirst.autoKind(ProjectFirst.kind(Self.acme)), "New Package workspace")
        XCTAssertEqual(ProjectFirst.autoKind(ProjectFirst.kind(Self.notes)), "Its folder notes")
        XCTAssertEqual(ProjectFirst.autoKind(ProjectFirst.kind(Self.errands)), "Home folder")
        let named = ProjectStartSource(provider: "x", providerName: "Alpha", anchor: "/a", host: "__local__")
        XCTAssertEqual(ProjectFirst.makes(named), "Alpha workspace")
        XCTAssertEqual(ProjectFirst.article("Alpha workspace"), "an")
        XCTAssertEqual(ProjectFirstDraft.count(1, "Packages"), "1 package")
        XCTAssertEqual(ProjectFirstDraft.count(2, "Packages"), "2 packages")
    }

    // MARK: Memory

    func testMemoryIsDerivedFromTheNewestPlace() {
        let rows = Self.rows
        let older = Self.session("Marina", cwd: "/work/marina", at: "2026-11-18T10:00:00Z")
        let worktree = Self.session("Marina", cwd: "/Users/u/.open-walnut-worktrees/marina/fix-2", at: "2026-11-19T10:00:00Z")
        XCTAssertEqual(ProjectFirst.derivedMemory(project: "Marina", sessions: [older, worktree], dirs: [], rows: rows)?.place, nil,
                       "a worktree Walnut made reads as Auto")
        XCTAssertEqual(ProjectFirst.derivedMemory(project: "marina", sessions: [older], dirs: [], rows: rows)?.place,
                       ProjectFirst.Place(cwd: "/work/marina", host: ""))
        let picked = Self.dir("/work/marina/web", ago: "2026-11-20T10:00:00Z")
        XCTAssertEqual(ProjectFirst.derivedMemory(project: "Marina", sessions: [worktree], dirs: [picked], rows: rows)?.place?.cwd,
                       "/work/marina/web", "a known folder of the project that is newer wins")
        let workspace = Self.session("Acme", cwd: "/home/u/ws/task-9", host: "devbox", at: "2026-11-20T10:00:00Z")
        let acme = ProjectFirst.derivedMemory(project: "Acme", sessions: [workspace], dirs: [], rows: rows)
        XCTAssertNil(acme?.place, "a plugin source's folder outside its own folder reads as Auto")
        XCTAssertEqual(acme?.host, "devbox")
        XCTAssertNil(ProjectFirst.derivedMemory(project: "Errands", sessions: [older], dirs: [], rows: rows), "never used: first time")
        XCTAssertEqual(ProjectFirst.recentProjects(sessions: [
            Self.session("Ask Walnut", cwd: "/x", at: "2026-11-21T10:00:00Z"), worktree, workspace, older,
        ]), ["Acme", "Marina"], "newest first, each once, never an ask")
    }

    func testPickingAProjectRestoresItsPlaceAndSaysSo() {
        let folder = Self.session("Marina", cwd: "/work/marina/web", at: "2026-11-19T10:00:00Z")
        let c = ctx(sessions: [folder, Self.session("Acme", cwd: "/home/u/ws/t", host: "devbox", at: "2026-11-19T10:00:00Z")])
        var d = ProjectFirstDraft()
        d.pickProject("Marina", c)
        XCTAssertEqual(d.folder?.cwd, "/work/marina/web")
        XCTAssertEqual(d.whereValue(c), .folder(name: "web", offHost: false))
        XCTAssertEqual(d.line(c)?.sentence, "Last used: web, yesterday.")
        XCTAssertEqual(d.line(c)?.secondary, .backToAuto)
        XCTAssertNil(d.suggestion(c), "a restored folder never asks for a fresh workspace")
        d.backToAuto(c)
        XCTAssertNil(d.folder)
        XCTAssertNil(d.line(c), "the note goes once the place changes")
        XCTAssertEqual(d.whereValue(c), .auto(kind: "New worktree"))

        d.pickProject("Acme", c)
        XCTAssertNil(d.folder)
        XCTAssertEqual(d.host, "devbox")
        XCTAssertEqual(d.line(c)?.sentence, "Last used: Auto on Devbox, yesterday.")

        d.pickProject("Errands", ctx(dirs: [Self.dir("/Users/u/x")]))
        XCTAssertEqual(d.line(ctx(dirs: [Self.dir("/Users/u/x")]))?.sentence, "First time with Errands: Auto on This Mac, its usual host.")

        d.pickProject("Marina", c)
        XCTAssertNil(d.folder, "this sheet's own choice (Auto) wins over the derived folder")
    }

    // MARK: Picks, the line and Start

    func testAFolderPickedByHandNamesItsProjectAndOffersAFreshWorkspace() {
        let c = ctx()
        var d = ProjectFirstDraft()
        d.pickFolder(ProjectFirst.Place(cwd: "/work/marina/api", host: ""), c)
        XCTAssertEqual(d.project, "Marina")
        XCTAssertTrue(d.projectDetected)
        XCTAssertEqual(d.line(c)?.text, "This folder is Marina’s code. Use a fresh workspace instead?")
        XCTAssertTrue(d.autoRow(c).recommended)
        XCTAssertEqual(d.start(c), .folder(cwd: "/work/marina/api", host: "", project: "Marina"))
        var kept = d
        kept.keepFolder()
        XCTAssertNil(kept.line(c), "Keep: no suggestion for this folder again")
        d.useFreshWorkspace(c)
        XCTAssertNil(d.folder)
        guard case .project(let pick) = d.start(c) else { return XCTFail("a fresh worktree of Marina") }
        XCTAssertEqual(pick.project, "Marina")
        XCTAssertEqual(pick.wireHost, "__local__")
    }

    func testAutoFollowsTheHostOrSaysWhyNot() {
        let c = ctx()
        var d = ProjectFirstDraft()
        d.pickProject("Acme", c)
        XCTAssertEqual(d.host, "devbox", "first time: its usual host")
        d.switchHost("", c)
        XCTAssertEqual(d.whereValue(c), .cannot(main: "No Package workspace"))
        let line = d.line(c)
        XCTAssertEqual(line?.kind, .cannot)
        XCTAssertEqual(line?.text, "This Mac cannot make a Package workspace.")
        XCTAssertEqual(line?.primary, .runOn(host: "devbox", label: "Devbox"))
        XCTAssertEqual(line?.secondary, .pickFolder)
        XCTAssertEqual(d.start(c), .blocked("This Mac cannot make a Package workspace."))
        let row = d.autoRow(c)
        XCTAssertEqual(row.state, .off)
        XCTAssertEqual(row.subtitle, "This Mac cannot make one.")
        XCTAssertEqual(row.wayOut?.title, "Auto on Devbox")
        XCTAssertEqual(row.wayOut?.subtitle, "Runs this on Devbox instead")
        XCTAssertNil(row.tickField)
        d.pickAuto(on: "devbox", c)
        XCTAssertEqual(d.whereValue(c), .auto(kind: "New Package workspace"))
        XCTAssertEqual(d.autoRow(c).subtitle, "2 packages · A fresh workspace, removed when merged")

        var moved = ProjectFirstDraft()
        let withCheckout = ctx(dirs: [Self.dir("/work/marina", "devbox")])
        moved.pickProject("Marina", withCheckout)
        moved.switchHost("devbox", withCheckout)
        XCTAssertEqual(moved.line(withCheckout)?.text, "Auto on Devbox: a new worktree from /work/marina.")
        XCTAssertEqual(moved.line(withCheckout)?.secondary, .backTo(host: "", label: "This Mac"))
    }

    func testAFolderOnAnotherHostBlocksStart() {
        let c = ctx(dirs: [Self.dir("/home/u/scratch", "devbox")])
        var d = ProjectFirstDraft()
        d.pickFolder(ProjectFirst.Place(cwd: "/home/u/scratch", host: "devbox"), c)
        d.switchHost("", c)
        XCTAssertEqual(d.whereValue(c), .folder(name: "scratch", offHost: true))
        XCTAssertEqual(d.line(c)?.text, "This folder is on Devbox, not on This Mac.")
        XCTAssertEqual(d.line(c)?.primary, .runOn(host: "devbox", label: "Devbox"))
        XCTAssertEqual(d.start(c), .blocked("This folder is on Devbox, not on This Mac."))
    }

    func testNoProjectAndTheTickedPackages() {
        let c = ctx()
        let empty = ProjectFirstDraft()
        XCTAssertEqual(empty.autoRow(c).state, .noProject)
        XCTAssertEqual(empty.autoRow(c).subtitle, "Pick a project first: Auto follows the project")
        XCTAssertEqual(empty.whereValue(c), .noProject)
        XCTAssertEqual(empty.start(c), .blocked("Pick a project or a folder first."))

        var d = ProjectFirstDraft()
        d.pickProject("Acme", c)
        XCTAssertEqual(d.autoRow(c).tickField?.name, "packages")
        XCTAssertEqual(d.autoRow(c).options, ["alpha", "beta", "gamma"])
        d.toggle("alpha", field: "packages", c)
        d.toggle("gamma", field: "packages", c)
        guard case .project(let pick) = d.start(c) else { return XCTFail("a start from Acme's source") }
        XCTAssertEqual(pick.values["packages"], ["beta", "gamma"])
        XCTAssertEqual(pick.wireHost, "devbox")
    }

    func testOwnFolderAndHomeStarts() {
        let c = ctx(dirs: [Self.dir("/Users/u/code/x")])
        var d = ProjectFirstDraft()
        d.pickProject("Notes", c)
        XCTAssertEqual(d.start(c), .folder(cwd: "/work/notes", host: "", project: "Notes"))
        d.pickProject("Errands", c)
        XCTAssertEqual(d.start(c), .folder(cwd: "/Users/u", host: "", project: "Errands"))
    }

    // MARK: Review fixes (2026-11-29)

    /// The page's mode is decided once: a flag read later never switches an open draft.
    func testThePageModeLatchesOnce() {
        var latch = ProjectFirstModeLatch()
        XCTAssertTrue(latch.isOn(live: true), "until it latches the page follows the flag as read now")
        XCTAssertFalse(latch.seeds, "nothing is seeded before the latch")
        latch.latch(false)
        latch.latch(true)
        XCTAssertFalse(latch.isOn(live: true), "a flag turned on later never switches the open page")
        XCTAssertFalse(latch.seeds, "today's draft never takes the sheet's project")
        var on = ProjectFirstModeLatch()
        on.latch(true)
        on.latch(false)
        XCTAssertTrue(on.isOn(live: false), "a flag turned off later keeps the sheet it opened")
        XCTAssertTrue(on.seeds)
    }

    /// The registry's rows and the case folding are the sheet's only: every other picker lists the
    /// projects that hold tasks or folders, exactly as before the sheet.
    @MainActor
    func testTheProjectPickerListsTheRegistryOnlyForTheSheet() {
        let held = ["Marina", "", "Acme"]
        XCTAssertEqual(TaskProjectPicker.projectNames(current: "", held: held, registry: nil), ["Acme", "Marina"])
        XCTAssertEqual(TaskProjectPicker.projectNames(current: "Notes", held: [], registry: nil), ["Notes"])
        XCTAssertEqual(Set(TaskProjectPicker.projectNames(current: "", held: ["Marina", "marina"], registry: nil)), ["Marina", "marina"],
                       "off: no case folding, as before the sheet")
        XCTAssertEqual(TaskProjectPicker.projectNames(current: "", held: held, registry: ["Errands", "MARINA", "Ask Walnut"]),
                       ["Acme", "Errands", "Marina"], "the sheet: registry rows too, one spelling per name, never an ask")
    }

    /// A plugin source's workspace folder is in the launch options' folders (the server records
    /// every session's folder), yet it reads as Auto: the next start never reuses it.
    func testAPluginWorkspaceListedAsAFolderStillReadsAsAuto() {
        let ws = Self.session("Acme", cwd: "/home/u/ws/task-9", host: "devbox", at: "2026-11-21T10:00:00Z")
        let memory = ProjectFirst.derivedMemory(project: "Acme", sessions: [ws], dirs: [Self.dir("/home/u/ws/task-9", "devbox")],
                                                rows: Self.rows)
        XCTAssertNil(memory?.place)
        XCTAssertEqual(memory?.host, "devbox")
        let own = Self.session("Acme", cwd: "/home/u/acme/web", host: "devbox", at: "2026-11-21T10:00:00Z")
        XCTAssertEqual(ProjectFirst.derivedMemory(project: "Acme", sessions: [own], dirs: [], rows: Self.rows)?.place?.cwd,
                       "/home/u/acme/web", "a folder inside the source's own folder is the person's")
    }

    /// Another host moves the picked folder there (the web's pickHost), unless the folder is known
    /// on another host only.
    func testSwitchingHostMovesTheFolderWhenThatHostCanHaveIt() {
        let both = ctx(dirs: [Self.dir("/work/app"), Self.dir("/work/app", "devbox")])
        var d = ProjectFirstDraft()
        d.pickFolder(ProjectFirst.Place(cwd: "/work/app", host: ""), both)
        d.switchHost("devbox", both)
        XCTAssertEqual(d.folder, ProjectFirst.Place(cwd: "/work/app", host: "devbox"))
        XCTAssertEqual(d.start(both), .folder(cwd: "/work/app", host: "devbox", project: ""))

        var unknown = ProjectFirstDraft()
        unknown.pickFolder(ProjectFirst.Place(cwd: "/work/typed", host: ""), ctx())
        unknown.switchHost("devbox", ctx())
        XCTAssertFalse(unknown.isOffHost, "a folder no host is known to hold moves too")

        let homes = ctx(dirs: [Self.dir("/Users/u/code"), Self.dir("/home/u/x", "devbox")])
        var home = ProjectFirstDraft()
        home.pickFolder(ProjectFirst.Place(cwd: "/Users/u", host: ""), homes)
        home.switchHost("devbox", homes)
        XCTAssertEqual(home.folder, ProjectFirst.Place(cwd: "/home/u", host: "devbox"), "a home folder goes to that host's home")
        home.switchHost("", homes)
        XCTAssertEqual(home.folder, ProjectFirst.Place(cwd: "/Users/u", host: ""))
    }

    /// Auto in the home folder: the home comes from the folders sessions ran in too, and a host
    /// whose home the phone never saw says so and offers a folder pick.
    func testAHomeStartNamesTheHomeOrSaysItIsUnknown() {
        let c = ctx(sessions: [Self.session("Marina", cwd: "/home/u/notes", host: "devbox", at: "2026-11-21T10:00:00Z")])
        var d = ProjectFirstDraft()
        d.pickProject("Errands", c)
        XCTAssertEqual(d.host, "", "first time: its usual host, the primary box")
        let text = "Walnut has not seen This Mac's home folder yet. Pick a folder there."
        XCTAssertEqual(d.start(c), .blocked(text))
        XCTAssertEqual(d.line(c), ProjectFirstDraft.Line(kind: .cannot, text: text, secondary: .pickFolder))
        d.switchHost("devbox", c)
        XCTAssertEqual(d.start(c), .folder(cwd: "/home/u", host: "devbox", project: "Errands"),
                       "a session there shows that host's home")
    }

    /// A listing of another folder (one typed before the edit) gives no verdict on the typed path.
    func testATypedPathIsJudgedOnlyByItsOwnParentsListing() {
        typealias L = PathSearchEngine.HostListing
        let gone = L(status: .done, parent: "/nope", exists: false, dirs: [])
        XCTAssertNil(PathSearchEngine.typedExists(typed: "/Users/u/real", listing: gone), "a stale listing says nothing")
        XCTAssertEqual(PathSearchEngine.typedExists(typed: "/nope/x", listing: gone), false)
        let home = L(status: .done, parent: "/Users/u/", exists: true, dirs: ["/Users/u/code"])
        XCTAssertEqual(PathSearchEngine.typedExists(typed: "/Users/u/code", listing: home), true)
        XCTAssertEqual(PathSearchEngine.typedExists(typed: "/Users/u/other", listing: home), false)
        XCTAssertEqual(PathSearchEngine.typedExists(typed: "/Users/u", listing: home), true, "the listed folder itself")
        XCTAssertNil(PathSearchEngine.typedExists(typed: "/Users/u/code", listing: L(status: .loading)))
        XCTAssertNil(PathSearchEngine.typedExists(typed: nil, listing: home))
    }

    /// One trailing-slash trim and one host mapping for every folder comparison.
    func testOneFolderSpellingAndOneHostMapping() throws {
        XCTAssertEqual(PathInput.trimmedDir(" /a/b// "), "/a/b")
        XCTAssertEqual(PathInput.trimmedDir("/"), "/")
        for primary in [nil, "", " ", "__local__", "local"] { XCTAssertEqual(PathRanking.hostAlias(primary), "") }
        XCTAssertEqual(PathRanking.hostAlias("devbox"), "devbox")
        XCTAssertEqual(PathRanking.hostKey(""), PathRanking.localHostKey)
        XCTAssertEqual(PathRanking.hostKey("devbox"), "devbox")
        XCTAssertEqual(ProjectStartPick(project: "Marina", source: try XCTUnwrap(Self.marina.startSource)).wireHost, "__local__")
    }

    /// Quick chat's body is the ask start's own: nothing of a task ask or a spoken one rides it.
    func testQuickChatSharesTheAskLaunchBody() throws {
        let json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(WalnutAPI.quickChatBody(message: "hi", model: "opus", mode: "plan"))) as? [String: Any])
        XCTAssertEqual(json["model"] as? String, "opus")
        XCTAssertEqual(json["mode"] as? String, "plan")
        XCTAssertNil(json["taskId"])
        XCTAssertNil(json["voice"])
        XCTAssertNil(json["agentId"])
    }

    /// A start whose workspace is being made waits in the background: the wait ends as soon as the
    /// page is left, so a session found later never opens over another page.
    @MainActor
    func testTheSessionWaitStopsOnceThePageIsLeft() async {
        let store = TasksStore(transport: MockTaskTransport())
        let found = await DraftLaunchDefaults.awaitSession(taskId: "t1", excluding: [], in: store,
                                                           timeout: .seconds(30), stop: { true })
        XCTAssertNil(found)
    }
}
