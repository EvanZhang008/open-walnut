import XCTest
@testable import Walnut

/// The new-task sheet's list of places used before (experiment `project_first_start`): which
/// places there are, Recent and Most used, the five rows and what each says, which one row reads
/// picked, what a pick does, and the Where sheet's folders in the same order. The web keeps the
/// same rules (draft-work-in.ts `recentPlaces` / `mostUsedPlaces`, DraftRecentList.tsx). The
/// fixtures are ProjectFirstStartTests' (Marina, Acme, Notes, Errands).
final class ProjectFirstPlacesTests: XCTestCase {

    private static func dir(_ cwd: String, _ host: String = "", at: String, count: Int) -> SessionLaunchOptions.Dir {
        .init(cwd: cwd, host: host, hostLabel: nil, lastUsed: at, count: count)
    }

    /// Seven places: Marina (its checkout and a worktree Walnut made), scratch, Acme (two folders
    /// on the devbox), and four plain folders; a made folder of no project and a task's own folder
    /// are never places.
    private static let dirs: [SessionLaunchOptions.Dir] = [
        dir("/work/marina", at: "2026-11-20T10:00:00Z", count: 5),
        dir("/Users/u/.open-walnut-worktrees/marina/fix-2", at: "2026-11-21T10:00:00Z", count: 2),
        dir("/work/scratch", at: "2026-11-19T10:00:00Z", count: 40),
        dir("/Users/u/.open-walnut-worktrees/other/x", at: "2026-11-22T10:00:00Z", count: 9),
        dir("/home/u/.local/state/open-walnut/tasks/t1", "devbox", at: "2026-11-23T10:00:00Z", count: 3),
        dir("/home/u/acme/web", "devbox", at: "2026-11-18T10:00:00Z", count: 7),
        dir("/home/u/acme", "devbox", at: "2026-11-17T10:00:00Z", count: 1),
        dir("/work/b", at: "2026-11-16T10:00:00Z", count: 8),
        dir("/work/c", at: "2026-11-15T10:00:00Z", count: 2),
        dir("/work/d", at: "2026-11-14T10:00:00Z", count: 1),
        dir("/work/e", at: "", count: 0),
    ]

    private func ctx(_ dirs: [SessionLaunchOptions.Dir] = ProjectFirstPlacesTests.dirs) -> ProjectFirstContext {
        ProjectFirstStartTests.context(dirs: dirs)
    }

    private func names(_ places: [ProjectFirst.RecentPlace]) -> [String] {
        places.map { $0.project ?? $0.place.name }
    }

    // MARK: Places

    func testAFolderOfAProjectIsThatProjectAndMadeFoldersAreNoPlace() {
        let places = ProjectFirst.recentPlaces(dirs: Self.dirs, rows: ProjectFirstStartTests.rows)
        XCTAssertEqual(names(places), ["Marina", "scratch", "Acme", "b", "c", "d", "e"],
                       "newest first, a folder without a time last; the worktree is Marina's, the other made folders none")
        XCTAssertEqual(places[0].count, 7, "a project adds up the starts of every folder it stands for")
        XCTAssertEqual(places[0].place.cwd, "/Users/u/.open-walnut-worktrees/marina/fix-2", "its newest folder")
        XCTAssertEqual(places[2].count, 8)
        XCTAssertEqual(places[2].place.host, "devbox")
        XCTAssertTrue(ProjectFirst.isMadeFolder("/Users/u/.open-walnut-worktrees/other/x"))
        XCTAssertTrue(ProjectFirst.isMadeFolder("/home/u/.local/state/open-walnut/tasks/t1"))
        XCTAssertFalse(ProjectFirst.isMadeFolder("/work/open-walnut"))
    }

    func testMostUsedIsTheMostStartsFirstThenTheNewest() {
        let places = ProjectFirst.recentPlaces(dirs: Self.dirs, rows: ProjectFirstStartTests.rows)
        XCTAssertEqual(names(ProjectFirst.mostUsedPlaces(places)), ["scratch", "Acme", "b", "Marina", "c", "d", "e"],
                       "Acme and b both have 8 starts: Acme ran later")
        XCTAssertEqual(ProjectFirst.ordered(places, by: .recent), places)
    }

    func testAMetaSaysWhenForRecentAndHowManyForMostUsed() {
        XCTAssertEqual(ProjectFirst.placeMeta(.recent, count: 3, ago: "yesterday"), "yesterday")
        XCTAssertEqual(ProjectFirst.placeMeta(.recent, count: 1, ago: nil), "1 start", "no time: the starts")
        XCTAssertEqual(ProjectFirst.placeMeta(.most, count: 1, ago: "yesterday"), "1 start")
        XCTAssertEqual(ProjectFirst.placeMeta(.most, count: 12, ago: "yesterday"), "12 starts")
    }

    // MARK: Rows

    func testFiveRowsEachSayingWhereItsPickGoes() throws {
        let c = ctx()
        let rows = ProjectFirstDraft().placeRows(.recent, c)
        XCTAssertEqual(rows.map(\.name), ["Marina", "scratch", "Acme", "b", "c"], "five rows, newest first")
        let marina = rows[0]
        XCTAssertEqual(marina.line, "Auto · New worktree", "its newest place was a worktree Walnut made: its pick is Auto")
        XCTAssertEqual(marina.hostLabel, "This Mac")
        XCTAssertEqual(marina.icon, "arrow.triangle.branch")
        XCTAssertEqual(marina.meta, "yesterday")
        let acme = rows[2]
        XCTAssertEqual(acme.line, "~/acme/web", "a folder inside its source's own folder comes back as it is")
        XCTAssertEqual(acme.hostLabel, "Devbox")
        XCTAssertEqual(acme.icon, "shippingbox")
        let scratch = rows[1]
        XCTAssertEqual(scratch.icon, "folder")
        XCTAssertEqual(scratch.line, "/work/scratch")
        XCTAssertEqual(scratch.accessibilityLabel, "scratch. This Mac, /work/scratch. yesterday")

        let most = ProjectFirstDraft().placeRows(.most, c)
        XCTAssertEqual(most.map(\.name), ["scratch", "Acme", "b", "Marina", "c"])
        XCTAssertEqual(most.map(\.meta), ["40 starts", "8 starts", "8 starts", "7 starts", "2 starts"])
        XCTAssertTrue(ProjectFirstDraft().placeRows(.recent, ctx([])).isEmpty, "a new user has no places")
    }

    func testOneRowAtMostReadsPicked() throws {
        let c = ctx()
        var draft = ProjectFirstDraft()
        XCTAssertEqual(draft.placeRows(.recent, c).filter(\.picked).count, 0, "nothing picked yet")

        draft.pickProject("Marina", c)
        XCTAssertEqual(draft.placeRows(.recent, c).filter(\.picked).map(\.name), ["Marina"],
                       "the project's row: its pick restores the place the draft has now")

        let scratch = ProjectFirst.Place(cwd: "/work/scratch", host: "")
        draft.pickFolder(scratch, c)
        XCTAssertEqual(draft.placeRows(.recent, c).filter(\.picked).map(\.name), ["scratch"],
                       "a folder with a row of its own wins over the project's row")

        draft.pickFolder(ProjectFirst.Place(cwd: "/work/elsewhere", host: ""), c)
        XCTAssertEqual(draft.placeRows(.recent, c).filter(\.picked).map(\.name), ["Marina"],
                       "a folder with no row: the project's row names the place its pick restores")

        var other = ProjectFirstDraft()
        other.pickFolder(ProjectFirst.Place(cwd: "/work/elsewhere", host: ""), c)
        XCTAssertEqual(other.placeRows(.recent, c).filter(\.picked).count, 0, "no project and no row: none")

        // A project's row whose restore is another place than the draft's is not in use.
        var moved = ProjectFirstDraft()
        moved.project = "Acme"
        moved.host = "devbox"
        XCTAssertNil(moved.pickedPlaceID(ProjectFirst.recentPlaces(dirs: Self.dirs, rows: ProjectFirstStartTests.rows), c),
                     "Auto on the devbox is not ~/acme/web, the place Acme's pick restores")
    }

    func testAPickRestoresTheProjectOrUsesTheFolder() throws {
        let c = ctx()
        let rows = ProjectFirstDraft().placeRows(.recent, c)
        var draft = ProjectFirstDraft()
        draft.pick(try XCTUnwrap(rows.first { $0.name == "Acme" }).place, c)
        XCTAssertEqual(draft.project, "Acme")
        XCTAssertEqual(draft.folder, ProjectFirst.Place(cwd: "/home/u/acme/web", host: "devbox"))
        XCTAssertEqual(draft.folder, draft.placeOf("Acme", c)?.place, "a pick puts the draft where its row said")
        XCTAssertEqual(draft.note, .lastUsedFolder(project: "Acme", folder: "web", host: "Devbox", ago: "yesterday"))

        draft.pick(try XCTUnwrap(rows.first { $0.name == "Marina" }).place, c)
        XCTAssertEqual(draft.project, "Marina")
        XCTAssertNil(draft.folder, "Marina's pick is Auto")
        XCTAssertEqual(draft.host, "")

        var fresh = ProjectFirstDraft()
        fresh.pick(try XCTUnwrap(rows.first { $0.name == "scratch" }).place, c)
        XCTAssertEqual(fresh.folder, ProjectFirst.Place(cwd: "/work/scratch", host: ""))
        XCTAssertEqual(fresh.project, "", "a folder of no project names none")
    }

    // MARK: The Where sheet's folders

    func testTheWhereSheetsFoldersFollowTheSameOrder() {
        let here = [
            Self.dir("/a", at: "2026-11-10T10:00:00Z", count: 3),
            Self.dir("/b", at: "2026-11-12T10:00:00Z", count: 1),
            Self.dir("/c", at: "2026-11-11T10:00:00Z", count: 3),
        ]
        XCTAssertEqual(ProjectFirst.orderedDirs(here, by: .recent).map(\.cwd), ["/b", "/c", "/a"])
        XCTAssertEqual(ProjectFirst.orderedDirs(here, by: .most).map(\.cwd), ["/c", "/a", "/b"],
                       "the most starts first, the newer first among equals")
        XCTAssertEqual(ProjectFirst.PlaceOrder.memoryKey, ViewMemory.key("newTask", "places"),
                       "one kept choice, forgotten at a UI test's start like every view choice")
    }
}
