import XCTest
@testable import Walnut

/// The new-task sheet's tasks like the one being typed (experiment `project_first_start`): what
/// the search reads (the first line, from 3 characters on) and which tasks show, in what order.
/// The web keeps the same rules (DraftTaskMatches.tsx `matchQuery` / `pickMatches`); the order is
/// the Tasks tab's search (`SearchArrangement`), so the two can never disagree.
final class NewTaskMatchesTests: XCTestCase {

    private func task(_ id: String, _ title: String, done: Bool = false, project: String = "",
                      completedAt: String = "2026-11-01T00:00:00Z") -> WalnutTask {
        WalnutTask(
            id: id, title: title, status: done ? "done" : "todo", phase: done ? "COMPLETE" : "TODO",
            priority: "none", project: project, dueDate: nil, createdAt: nil, updatedAt: nil,
            completedAt: done ? completedAt : nil, starred: nil, pinned: nil, tags: nil, summary: nil
        )
    }

    private func row(_ id: String, _ title: String, snippet: String? = nil) -> GlobalSearchResult {
        GlobalSearchResult(type: "task", resultId: id, title: title, snippet: snippet ?? title, score: 0.5,
                           taskId: id, matchField: "title")
    }

    private func ids(_ hits: [SearchHit]) -> [String] { hits.map(\.id) }

    // MARK: The query

    func testTheQueryIsTheFirstLineFromThreeCharacters() {
        XCTAssertEqual(NewTaskMatches.query(""), "")
        XCTAssertEqual(NewTaskMatches.query("re"), "", "under three characters nothing is searched")
        XCTAssertEqual(NewTaskMatches.query("  re  "), "", "spaces are not characters of the query")
        XCTAssertEqual(NewTaskMatches.query("  rel  "), "rel")
        XCTAssertEqual(NewTaskMatches.query("release notes\nand the rest of the brief"), "release notes")
        XCTAssertEqual(NewTaskMatches.query("\nrelease notes"), "", "an empty first line searches nothing")
        XCTAssertEqual(NewTaskMatches.query("ab\r\nrelease notes"), "", "a Windows line end ends the line too")
    }

    // MARK: Which tasks, in what order

    func testLiteralHitsLeadAndKeepTheirPlaceWhenTheSearchAnswers() {
        let open = task("open", "Write release notes for 2.4", project: "Pebble")
        let done = task("done", "Release notes for 2.3", done: true, project: "Pebble")
        let other = task("other", "Book the plumber")
        let store = [other, done, open]

        let before = NewTaskMatches.pick(query: "release notes", answer: nil, storeTasks: store)
        XCTAssertEqual(ids(before), ["open", "done"], "open title hits first, then the done ones")

        // The search answers: a task whose note shows the words joins after them; one the
        // semantic lane alone found never shows.
        let answer = GlobalSearchResponse(results: [
            row("open", open.title),
            row("launch", "Prepare the launch", snippet: "…attach the release notes to the store page…"),
            row("loose", "Plan the next sprint", snippet: "a few words about planning"),
        ], tasks: [task("launch", "Prepare the launch"), task("loose", "Plan the next sprint")])
        let after = NewTaskMatches.pick(query: "release notes", answer: answer, storeTasks: store)
        XCTAssertEqual(ids(after), ["open", "done", "launch"])
        XCTAssertEqual(Array(ids(after).prefix(2)), ids(before), "the literal hits moved when the search answered")
    }

    func testAtMostFourShowAndThreeOfThemDone() {
        let open = task("o1", "Picnic for the marina")
        let done = (1...5).map { task("d\($0)", "Picnic list \($0)", done: true, completedAt: "2026-10-0\($0)T00:00:00Z") }
        let hits = NewTaskMatches.pick(query: "picnic", answer: nil, storeTasks: done + [open])
        XCTAssertEqual(ids(hits), ["o1", "d5", "d4", "d3"], "the open hit, then the three most recently done")
        XCTAssertEqual(hits.count, NewTaskMatches.shown)
    }

    func testTheServersOwnTitleHitsFillTheSlotsLeftAndMoveNoRowOfThePhones() {
        let open = task("o1", "Picnic for the marina")
        let done = (1...3).map { task("d\($0)", "Picnic list \($0)", done: true, completedAt: "2026-10-0\($0)T00:00:00Z") }
        let store = done + [open]
        let before = NewTaskMatches.pick(query: "picnic", answer: nil, storeTasks: store)
        XCTAssertEqual(ids(before), ["o1", "d3", "d2", "d1"])

        // An open task the phone does not hold, whose title holds the words: it would sort among
        // the open ones and push the last row out. And a task finished weeks ago, nearer the
        // start and more recent than none: it would sort into the three done slots.
        let answer = GlobalSearchResponse(results: [row("o2", "Picnic basket"), row("old", "Picnic", snippet: "Picnic")],
                                          tasks: [task("o2", "Picnic basket"),
                                                  task("old", "Picnic", done: true, completedAt: "2026-11-20T00:00:00Z")])
        XCTAssertEqual(ids(NewTaskMatches.pick(query: "picnic", answer: answer, storeTasks: store)), ids(before),
                       "a row the phone found moved or went when the search answered")

        // With a slot free, the server's own title hit takes it, after the phone's rows.
        let two = [task("d1", "Picnic list 1", done: true), open]
        XCTAssertEqual(ids(NewTaskMatches.pick(query: "picnic", answer: answer, storeTasks: two)), ["o1", "d1", "o2", "old"])
    }

    func testOnlyWholeRowsShowAndTheRestScroll() {
        let all = NewTaskMatches.visibleRows([44, 66, 44], room: 200)
        XCTAssertEqual(all.height, 154)
        XCTAssertFalse(all.more)

        let some = NewTaskMatches.visibleRows([44, 66, 44], room: 120)
        XCTAssertEqual(some.height, 110, "the third row would be cut through its words")
        XCTAssertTrue(some.more)

        let tight = NewTaskMatches.visibleRows([66, 44], room: 30)
        XCTAssertEqual(tight.height, 66, "the first row shows whole, whatever the room")
        XCTAssertTrue(tight.more)
        XCTAssertEqual(NewTaskMatches.visibleRows([], room: 100).height, 0)
    }

    func testTheRowsBelowTheVisibleFootAreCountedForTheCue() {
        let heights: [CGFloat] = [44, 66, 44, 44]
        let start = NewTaskMatches.hiddenBelow(heights, visibleBottom: 44)
        XCTAssertEqual(start.count, 3)
        XCTAssertEqual(start.first, 1, "N more scrolls the second row up")
        let scrolled = NewTaskMatches.hiddenBelow(heights, visibleBottom: 154)
        XCTAssertEqual(scrolled.count, 1)
        XCTAssertEqual(scrolled.first, 3)
        let end = NewTaskMatches.hiddenBelow(heights, visibleBottom: 198)
        XCTAssertEqual(end.count, 0, "nothing below: no cue")
        XCTAssertNil(end.first)
        XCTAssertEqual(NewTaskMatches.hiddenBelow(heights, visibleBottom: 153.8).count, 1, "half a point is no row")
    }

    func testWithNoHitLeadingTheDoneOnesThatShowTheWordsAnswer() {
        // A task finished weeks ago, which only the search finds, whose note shows the words.
        let answer = GlobalSearchResponse(
            results: [row("old", "Book the tables", snippet: "…confirmed the picnic venue…")],
            tasks: [task("old", "Book the tables", done: true)]
        )
        XCTAssertEqual(ids(NewTaskMatches.pick(query: "picnic", answer: answer, storeTasks: [])), ["old"])
    }

    func testOnlyTheSemanticLaneFoundNothingShows() {
        let answer = GlobalSearchResponse(
            results: [row("loose", "Plan the next sprint", snippet: "a few words about planning")],
            tasks: [task("loose", "Plan the next sprint")]
        )
        XCTAssertTrue(NewTaskMatches.pick(query: "picnic", answer: answer, storeTasks: []).isEmpty)
        XCTAssertTrue(NewTaskMatches.pick(query: "", answer: nil, storeTasks: [task("a", "anything")]).isEmpty)
    }

    // MARK: What a row says

    func testARowSaysItsTitleAndVoiceOverHearsItsProjectAndDone() throws {
        let done = task("done", "Release notes for 2.3", done: true, project: "Pebble")
        let hit = try XCTUnwrap(NewTaskMatches.pick(query: "release", answer: nil, storeTasks: [done]).first)
        XCTAssertEqual(NewTaskMatches.title(hit), "Release notes for 2.3")
        XCTAssertEqual(NewTaskMatches.detail(hit), "Pebble, Done")
        XCTAssertEqual(NewTaskMatches.task(hit).id, "done")

        // A hit the phone holds no task for opens by its id, titled by its search row.
        let bare = SearchHit(id: "gone", task: nil, row: row("gone", "Old release checklist"), snippet: nil,
                             showsQuery: true, literal: false)
        XCTAssertEqual(NewTaskMatches.title(bare), "Old release checklist")
        XCTAssertEqual(NewTaskMatches.detail(bare), "")
        XCTAssertEqual(NewTaskMatches.task(bare).id, "gone")
        XCTAssertEqual(NewTaskMatches.task(bare).title, "Old release checklist")
    }
}
