import XCTest
import SwiftUI
import UIKit
@testable import Walnut

/// Markdown tables on a phone: a cell too wide for the screen
/// WRAPS inside its column instead of running off the right edge, a line runs
/// between rows, and only a table whose columns cannot all hold their longest word
/// scrolls sideways.
///
/// The chat draws each cell in a frame of the height the actor computed, so a cell
/// whose wrapped text needs more lines than that is CUT (the hosted-row parity gate
/// cannot see it: the frame is exactly the height it was given). This gate lays
/// every cell out in SwiftUI at its column width and compares.
@MainActor
final class MarkdownTableLayoutTests: XCTestCase {
    private let pageWidth: CGFloat = 393

    // MARK: - Column widths

    func testATableThatFitsKeepsEveryColumnAtItsOwnWidth() {
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [60, 120], available: 300, spacing: 16, minColumnWidth: 96), [60, 120])
    }

    func testTheWideColumnWrapsAndTheNarrowOneKeepsItsWidth() {
        // The reported shape: a short host name beside a long list of tasks.
        let widths = MarkdownTableLayout.columnWidths(
            natural: [70, 640], available: 329, spacing: 16, minColumnWidth: 96)
        XCTAssertEqual(widths[0], 70)
        XCTAssertEqual(widths[1], 243)
        XCTAssertLessThanOrEqual(MarkdownTableLayout.contentWidth(widths, spacing: 16), 329)
    }

    func testWideColumnsShareTheRoomByTheirContent() {
        let widths = MarkdownTableLayout.columnWidths(
            natural: [400, 800], available: 316, spacing: 16, minColumnWidth: 96)
        XCTAssertEqual(widths, [100, 200])
    }

    func testAColumnNeverWrapsNarrowerThanTheFloor() {
        let widths = MarkdownTableLayout.columnWidths(
            natural: [90, 1200], available: 300, spacing: 16, minColumnWidth: 96)
        // 90 is under an even share (142), so it stays whole; the wide one takes the rest.
        XCTAssertEqual(widths, [90, 194])
        let tiny = MarkdownTableLayout.columnWidths(
            natural: [300, 900], available: 200, spacing: 16, minColumnWidth: 96)
        XCTAssertEqual(tiny[0], 96, "a wrapped column keeps the floor even when the table must scroll")
    }

    func testTooManyWideColumnsMakeTheTableScroll() {
        let widths = MarkdownTableLayout.columnWidths(
            natural: [200, 200, 300, 300, 300], available: 329, spacing: 16, minColumnWidth: 96)
        XCTAssertEqual(widths, [96, 96, 96, 96, 96])
        XCTAssertGreaterThan(MarkdownTableLayout.contentWidth(widths, spacing: 16), 329)
    }

    // MARK: - Down to the longest word (2026-12-25: a table was cut at the right edge
    // though every column could have wrapped)

    func testAColumnGoesDownToItsLongestWordBeforeTheTableScrolls() {
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [300, 300, 300, 300, 300], words: [50, 50, 50, 50, 50],
            available: 329, spacing: 16, minColumnWidth: 96), [53, 53, 53, 53, 53])
    }

    func testALongWordKeepsItsColumnWideEnough() {
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [40, 300, 300], words: [40, 150, 80],
            available: 329, spacing: 16, minColumnWidth: 96), [40, 150, 107])
    }

    func testAColumnThatWouldFitWholeGivesWayToTheOthersWords() {
        let widths = MarkdownTableLayout.columnWidths(
            natural: [100, 500, 500], words: [50, 120, 120],
            available: 332, spacing: 16, minColumnWidth: 96)
        XCTAssertEqual(widths, [50, 124, 124])
        XCTAssertLessThanOrEqual(MarkdownTableLayout.contentWidth(widths, spacing: 16), 332)
    }

    func testWordsTooLongForThePageAreNeverCutInTwo() {
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [200, 200, 300, 300, 300], words: [120, 40, 120, 120, 120],
            available: 329, spacing: 16, minColumnWidth: 96), [120, 96, 120, 120, 120])
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [900], words: [420], available: 300, spacing: 16, minColumnWidth: 96), [420], "one column scrolls as many do")
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [900, 60], words: [420, 60], available: 300, spacing: 16, minColumnWidth: 96), [420, 60])
    }

    /// By the screen's left and right, in a table read from the right too.
    // MARK: - One a little too wide, and one that is cut (2026-12-26)

    private func fitted(_ natural: [CGFloat], _ words: [CGFloat], _ available: CGFloat) -> (widths: [CGFloat], spacing: CGFloat) {
        MarkdownTableLayout.fitted(natural: natural, words: words, available: available, margin: 12, spacing: 16, minColumnWidth: 96)
    }

    func testColumnsComeCloserBeforeTheTableScrolls() {
        let wide = fitted([100, 100, 100], [60, 60, 60], 212)
        XCTAssertEqual(wide.spacing, 16, "it fits with its room")
        let tight = fitted([100, 100, 100], [64, 64, 64], 210)
        XCTAssertEqual(tight.spacing, 8)
        XCTAssertLessThanOrEqual(MarkdownTableLayout.contentWidth(tight.widths, spacing: 8), 210)
        XCTAssertTrue(tight.widths.allSatisfy { $0 >= 64 }, "no word is cut in two: \(tight.widths)")
    }

    /// The ferry timetable on a thread card: Boat, Leaves, Lands, Days, Bikes, Fare.
    func testTheCutLeavesAThirdOfTheNextColumnInSight() {
        let natural: [CGFloat] = [54, 52, 46, 150, 160, 44], words: [CGFloat] = [54, 52, 46, 66, 46, 44]
        let t = fitted(natural, words, 301)
        XCTAssertGreaterThan(MarkdownTableLayout.contentWidth(t.widths, spacing: t.spacing), 301, "it still scrolls")
        var left: CGFloat = 0
        for (w, word) in zip(t.widths, words) {
            XCTAssertGreaterThanOrEqual(w, word - 0.01, "a word is cut in two")
            if left < 313, left + w > 313 { XCTAssertGreaterThanOrEqual(313 - left, w / 3 - 0.01, "the cut shows \(313 - left) of \(w)") }
            left += w + t.spacing
        }
    }

    /// Closer columns show enough of the next one: none is made narrower, which would add a line to eight of its rows.
    func testColumnsComeCloserBeforeOneIsNarrowed() {
        let t = fitted([49, 50, 44, 146, 157, 38], [51, 50, 44, 65, 39, 41], 303)
        XCTAssertEqual(t.widths, [49, 50, 44, 96, 96, 38])
        XCTAssertEqual(t.spacing, 8)
    }

    func testTheColumnsBeforeTheCutGiveOnlyWhatTheyHave() {
        XCTAssertEqual(MarkdownTableLayout.showingTheNext([100, 100, 90], floors: [70, 90, 90], edge: 226, spacing: 8), [85, 95, 90])
        XCTAssertEqual(MarkdownTableLayout.showingTheNext([100, 100, 90], floors: [70, 90, 90], edge: 250, spacing: 8), [100, 100, 90], "enough of it shows")
        XCTAssertNil(MarkdownTableLayout.showingTheNext([100, 100, 90], floors: [98, 100, 90], edge: 226, spacing: 8))
    }

    /// No room for a third of the last column at either spacing: the page ends with the one before it.
    func testWithNoThirdToShowThePageEndsAtAColumn() {
        let wide: [CGFloat] = [170, 140, 80], t = fitted(wide, wide, 331)
        XCTAssertEqual(t.widths, [170, 141, 80])
        XCTAssertEqual(t.widths[0] + t.widths[1] + 2 * t.spacing, 343, "one point of the last column showed")
    }

    func testTheFadeStandsAtTheEdgeWithMoreBehindIt() {
        // The right edge's own space: the content goes on 200 points past what is seen.
        let right = TableEdgeFade.place(right: true, width: 32, seen: CGRect(x: -468, y: 0, width: 300, height: 90))
        XCTAssertEqual(right.x, -200)
        XCTAssertEqual(right.opacity, 1)
        let end = TableEdgeFade.place(right: true, width: 32, seen: CGRect(x: -268, y: 0, width: 300, height: 90))
        XCTAssertEqual(end.x, 0)
        XCTAssertEqual(end.opacity, 0, "nothing more is there")
        let left = TableEdgeFade.place(right: false, width: 32, seen: CGRect(x: 200, y: 0, width: 300, height: 90))
        XCTAssertEqual(left.x, 200)
        XCTAssertEqual(left.opacity, 1)
        XCTAssertEqual(TableEdgeFade.place(right: false, width: 32, seen: nil).opacity, 0)
    }

    func testTheLongestWordsOfAColumn() {
        // CJK breaks anywhere: pieces of four, each character as wide as two letters.
        XCTAssertEqual(MarkdownTableLayout.words("ab \u{4F60}\u{4F60}\u{4F60}\u{4F60}\u{4F60}c").map(\.weight),
                       [2, 8, 2, 1])
        let words = MarkdownTableLayout.longestWords(
            header: [AttributedString("Host"), AttributedString("Why")],
            rows: [[AttributedString("a box-one of mine")], [AttributedString("an old"), AttributedString("signing here")]],
            columns: 2).map { String($0.characters) }
        XCTAssertEqual(words[0], "box-one\nHost\nmine")
        XCTAssertEqual(words[1], "signing\nhere\nWhy")
    }

    func testEmptyAndSingleColumnTables() {
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [], available: 300, spacing: 16, minColumnWidth: 96), [])
        XCTAssertEqual(MarkdownTableLayout.columnWidths(
            natural: [900], available: 300, spacing: 16, minColumnWidth: 96), [300])
    }

    // MARK: - The chat's table rows

    /// A narrow host column and a column of several tasks per cell,
    /// joined by `<br>`, in English and CJK.
    /// No line sits near a wrap boundary at any size the tests use: each line the layout measures a
    /// little narrow may keep one line to spare, and two such lines are over the check's one.
    private let running = """
    | \u{5728}\u{54EA}\u{8DD1} | \u{6B63}\u{5728}\u{8DD1}\u{7684}\u{4EFB}\u{52A1} |
    |---|---|
    | box-one | Every seed tray keeps its planting label (\u{6807}\u{7B7E}\u{6C38}\u{4E45}\u{4FDD}\u{5B58},\u{6362}\u{82B1}\u{76C6}\u{4E5F}\u{5728})<br>Kites & Lanterns labels and box colors<br>Rye bread and the oven timer<br>Garden lead (Garden A) |
    | Mac | Shed (\u{82B1})<br>Library lead (Library A)<br>Boat - \u{706F}\u{5854} Walnut \u{6A21}\u{578B}\u{8BBE}\u{8BA1} \u{B7} Paper Sail<br>Library sorts books and maps in a box<br>Oven timer \u{4E0E}\u{82B1}\u{56ED}\u{7684}\u{6C34}\u{58F6} \u{B7} Shelf Labels<br>Paper Boat Race and Lighthouse\u{3001}Garden: water and seed list<br>\u{8FD8}\u{6709}\u{51E0}\u{4E2A}\u{6682}\u{65F6}\u{7A7A}\u{95F2}\u{7684}:\u{82B1}\u{56ED}\u{548C} Shed \u{91CD}\u{65B0}\u{7C89}\u{5237}\u{3001}Seeds & Tools \u{6E05}\u{5355}\u{91CD}\u{505A} |
    """

    private let wide = """
    | Host | Owner | What runs there | Why it runs there | Next step |
    |---|---|---|---|---|
    | box-one | Garden lead | Seed lists, bed plans and transplantation gates | Always on, more room for counterclockwiseness | Move the nightly wheelbarrowing there |
    | Mac | Bob | The library, shelf labels and simulators | Printing and labels need the Mac | Keep the simulators on shelf B |
    """

    private let mixed = """
    | Key | Value |
    |---|---|
    | path | `ios-native/Walnut/Timeline/TimelineComponentCells.swift` is where the cell lives |
    | url | https://example.com/a/really/long/path/that/has/no/spaces/at/all/anywhere |
    | **bold** | **a bold sentence that is long enough to wrap onto a second line here** |
    | empty |  |
    """

    private func table(_ markdown: String, category: UIContentSizeCategory = .unspecified) async -> TimelineTable? {
        let actor = TimelineLayoutActor()
        let snapshot = await actor.buildSnapshot(TimelineInput(
            messages: [ChatMessage(id: "t-1", role: "assistant", text: markdown,
                                   createdAt: "2026-10-27T06:00:00Z", kind: nil)],
            streaming: false, liveText: "", liveTextTruncated: false, activity: nil,
            showLoadEarlier: false, width: pageWidth, expandedRowIDs: [],
            queuedMessageStates: [:], sizeCategory: category, listHidden: false
        ))
        for row in snapshot.rows { if case .table(let table) = row.content { return table } }
        return nil
    }

    /// SwiftUI's height for one cell's text at its column width.
    private func renderedHeight(_ cell: AttributedString, width: CGFloat, header: Bool,
                                category: UIContentSizeCategory) -> CGFloat {
        let text = Text(cell).font(header ? .subheadline.weight(.semibold) : .subheadline)
        let content: AnyView = DynamicTypeSize(category).map {
            AnyView(text.dynamicTypeSize($0))
        } ?? AnyView(text)
        let host = UIHostingController(rootView: content)
        if category != .unspecified { host.traitOverrides.preferredContentSizeCategory = category }
        return host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }

    private func assertEveryCellFits(_ table: TimelineTable, _ label: String,
                                     category: UIContentSizeCategory = .unspecified,
                                     file: StaticString = #filePath, line: UInt = #line) {
        let lines = [table.header] + table.rows
        for (r, row) in lines.enumerated() {
            for (c, cell) in row.enumerated() where c < table.columnWidths.count {
                let rendered = renderedHeight(cell, width: table.columnWidths[c],
                                              header: r == 0, category: category)
                XCTAssertLessThanOrEqual(
                    rendered, table.rowHeights[r] + 0.5,
                    "\(label): row \(r) column \(c) needs \(rendered)pt at "
                        + "\(table.columnWidths[c])pt wide but its row is \(table.rowHeights[r])pt: "
                        + "the cell is cut", file: file, line: line)
            }
            // Room to spare is at most one line, the slack measuring a little narrow buys.
            let tallest = row.enumerated().filter { $0.offset < table.columnWidths.count }.map {
                renderedHeight($0.element, width: table.columnWidths[$0.offset],
                               header: r == 0, category: category)
            }.max() ?? 0
            let oneLine = TimelineTextStyler.subheadlineFont.lineHeight
                + TimelineTextStyler.subheadlineFont.leading
            XCTAssertLessThanOrEqual(table.rowHeights[r], tallest + oneLine + 1,
                                     "\(label): row \(r) reserves more than a spare line",
                                     file: file, line: line)
        }
    }

    func testTheReportedTableWrapsInsideThePage() async throws {
        let built = await table(running)
        let table = try XCTUnwrap(built)
        XCTAssertFalse(table.overflows, "two columns fit a phone: nothing scrolls, nothing is cut")
        let content = MarkdownTableLayout.contentWidth(table.columnWidths,
                                                       spacing: table.columnSpacing)
        XCTAssertLessThanOrEqual(content, TimelineMetrics.tableContentWidth(pageWidth))
        // Several tasks per cell, each now on one line or more: taller than its breaks.
        XCTAssertGreaterThan(table.rowHeights[2], table.rowHeights[1])
        assertEveryCellFits(table, "reported table")
    }

    func testAWideTableScrollsAndKeepsReadableColumns() async throws {
        let built = await table(wide)
        let table = try XCTUnwrap(built)
        XCTAssertTrue(table.overflows)
        let floor = TimelineTextStyler.scaled(MarkdownTableLayout.baseMinColumnWidth, relativeTo: .subheadline)
        // The three long columns wrap at the floor; the short ones keep their own width.
        XCTAssertGreaterThanOrEqual(table.columnWidths.filter { $0 >= floor }.count, 3)
        assertEveryCellFits(table, "wide table")
    }

    /// Four columns of plain words, wider than the page at the readable floor: they wrap.
    func testATableWhoseWordsFitWrapsInsideThePage() async throws {
        let built = await table("""
        | Room | What we do there | What it costs us | Who is on it |
        |---|---|---|---|
        | Hall | Paint the walls and the doors | Two days and a lot of paint | The two of us, next week |
        | Bath | New taps, then the floor | A plumber for a day or two | A man from the shop in town |
        """)
        let table = try XCTUnwrap(built)
        XCTAssertFalse(table.overflows)
        assertEveryCellFits(table, "words fit")
    }

    func testCodePathsUrlsBoldAndEmptyCellsFit() async throws {
        let built = await table(mixed)
        let table = try XCTUnwrap(built)
        assertEveryCellFits(table, "mixed cells")
    }

    func testCellsFitAtLargeAndAccessibilityTextSizes() async throws {
        for category: UIContentSizeCategory in [.extraSmall, .extraExtraExtraLarge, .accessibilityLarge] {
            for (name, markdown) in [("reported", running), ("wide", wide), ("mixed", mixed)] {
                let built = await table(markdown, category: category)
        let table = try XCTUnwrap(built)
                assertEveryCellFits(table, "\(name) at \(category.rawValue)", category: category)
            }
        }
        // Leave the shared fonts at the simulator's own size for the next test.
        _ = await table(running)
    }

    /// Headers that break or wrap, bold that is long enough to fill a column without
    /// wrapping, and a table with no body rows yet (a reply mid-stream). Each was a
    /// way the computed heights came out short (review, 2026-10-27).
    private let headers = """
    | Step<br>(owner) | **Estimated completion date for the whole migration** | Notes |
    |---|---|---|
    | Build | **a bold phrase that fits** | one<br>two |
    """
    private let headerOnly = """
    | Host | What runs there |
    |---|---|
    """

    func testBrokenWrappedAndBoldHeadersFit() async throws {
        for category: UIContentSizeCategory in [.unspecified, .extraExtraExtraLarge] {
            let built = await table(headers, category: category)
            let table = try XCTUnwrap(built)
            XCTAssertGreaterThan(table.rowHeights[0], table.rowHeights[1] - 1,
                                 "the two-line header is at least as tall as a two-line row")
            assertEveryCellFits(table, "headers at \(category.rawValue)", category: category)
        }
        _ = await table(running)
    }

    /// The row the collection view reserves against what the hosted grid really lays
    /// out: rules, spacing and the caption row included, with and without body rows.
    func testTheRowHeightIsTheGridItDraws() async throws {
        let long = "| n | text |\n|---|---|\n" + (0..<70).map { "| \($0) | row \($0) |" }.joined(separator: "\n")
        for (name, markdown) in [("reported", running), ("wide", wide), ("header only", headerOnly),
                                 ("capped", long), ("headers", headers)] {
            let actor = TimelineLayoutActor()
            let snapshot = await actor.buildSnapshot(TimelineInput(
                messages: [ChatMessage(id: "g-1", role: "assistant", text: markdown,
                                       createdAt: "2026-10-27T06:00:00Z", kind: nil)],
                streaming: false, liveText: "", liveTextTruncated: false, activity: nil,
                showLoadEarlier: false, width: pageWidth, expandedRowIDs: [],
                queuedMessageStates: [:], sizeCategory: .unspecified, listHidden: false
            ))
            let row = try XCTUnwrap(snapshot.rows.first { $0.content.reuseKind == "table" }, name)
            let host = UIHostingController(rootView: TimelineHostedCell.content(for: row, delegate: nil))
            let rendered = host.sizeThatFits(in: CGSize(width: pageWidth, height: .greatestFiniteMagnitude)).height
            XCTAssertEqual(rendered, row.height, accuracy: 1, "\(name): the grid lays out at another height")
        }
    }
}
