import XCTest

/// Guards for where the collapsed preview's seat sits (`DockFloorSighting`), read from the
/// app's sources. Two ways a new view gets the seat wrong again:
///
///  1. It reports a height to the dock with no probe, so the dock clears it while it is
///     under a pushed page: the seat hangs mid-page (2026-12-05, a VP's Threads).
///  2. It puts a bar at the bottom of a page and says nothing, so the seat is drawn on
///     the bar's keys (a letter's reply box, the Inbox selection keys).
///
/// Each test fails on the new member and names what to do.
final class PreviewDockFloorGuardTests: XCTestCase {

    private static var appRoot: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Walnut")
    }

    /// Code only: the doc comments name these calls in prose.
    private func code(_ text: String) -> String {
        text.components(separatedBy: "\n")
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func count(_ needle: String, in text: String) -> Int {
        text.components(separatedBy: needle).count - 1
    }

    /// Every Swift file of the app, as (path under `Walnut/`, code).
    private func sources() throws -> [(path: String, code: String)] {
        guard let walker = FileManager.default.enumerator(at: Self.appRoot, includingPropertiesForKeys: nil) else {
            throw XCTSkip("no app sources at \(Self.appRoot.path)")
        }
        var found: [(path: String, code: String)] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let path = String(url.path.dropFirst(Self.appRoot.path.count + 1))
            found.append((path, code(try String(contentsOf: url, encoding: .utf8))))
        }
        guard !found.isEmpty else { throw XCTSkip("no app sources at \(Self.appRoot.path)") }
        return found.sorted { $0.path < $1.path }
    }

    // MARK: - 1. A height is never reported without a probe

    func testOnlyAFloorWithAProbeReportsAHeightToTheDock() throws {
        let allowed = [
            "Stores/FilePreviewDock.swift": "the store itself",
            "Stores/PreviewDockFloor.swift": "previewDockFloor: the probe and the report together",
            "Views/Chat/ComposerView.swift": "ComposerBar: its own report, with a DockFloorProbe beside it",
        ]
        for (path, text) in try sources() where text.contains("reportComposer(") {
            XCTAssertNotNil(allowed[path], """
                \(path) reports a height to the file-preview dock itself. A height with no probe is \
                cleared even while its bar is under a pushed page, and the preview seat then hangs \
                mid-page. Use .previewDockFloor(key:surface:) on the bar instead.
                """)
        }
        let composer = try String(
            contentsOf: Self.appRoot.appendingPathComponent("Views/Chat/ComposerView.swift"), encoding: .utf8)
        XCTAssertTrue(code(composer).contains(".background(DockFloorProbe(key: draftKey, surface: surface))"),
                      "ComposerBar lost its DockFloorProbe: the seat would clear a composer that is not on screen")
    }

    // MARK: - 2. Every bar at the bottom of a page is accounted for

    private enum Bar {
        /// The seat sits above it: the file marks a floor.
        case floor
        /// The seat is never drawn over it, and why.
        case notUnderSeat(String)
    }

    /// Every file that puts a bar at the bottom of a page (`.safeAreaInset(edge: .bottom`), with
    /// how many it has: one more in a file already listed is a new bar too.
    /// The seat is an overlay on the tab view: a sheet covers it, a tab page does not.
    private static let bars: [String: (sites: Int, bar: Bar)] = [
        // The composer, and two bands that stand in for the tab bar's room.
        "Views/Chat/ChatView.swift": (3, .floor),
        // The composer, or the voice bar in its place.
        "Views/Sessions/SessionConversationView.swift": (1, .floor),
        "Views/Sessions/VoiceAskPage.swift": (1, .floor),
        "Views/Inbox/LetterReaderView.swift": (1, .floor),
        "Views/Inbox/InboxView.swift": (1, .floor),
        "Views/Settings/RoutinesView.swift": (1, .floor),
        "Views/Shared/VoiceSearch.swift": (1, .floor),
        "Views/Sessions/NewSessionChatView.swift": (1, .notUnderSeat("a sheet; its composer is a ComposerBar all the same")),
        "Views/Tasks/TasksTabView.swift": (1, .notUnderSeat("fills the tab bar's own room while the drawer hides the tab bar")),
        "Views/Inbox/InboxItemTaskSelector.swift": (1, .notUnderSeat("a sheet")),
        "Views/Inbox/InboxItemConfirmation.swift": (1, .notUnderSeat("a sheet")),
        "Views/Org/TaskThreadsSheet.swift": (1, .notUnderSeat("a sheet")),
        // The key to what came, on a page of a tab too.
        "Views/Org/OrgThreadsLight.swift": (1, .floor),
        "Views/Sessions/TaskTransferSheet.swift": (1, .notUnderSeat("a sheet")),
        "Views/Sessions/SessionExtrasSheets.swift": (1, .notUnderSeat("a sheet")),
        "Views/Sessions/Changes/DiffReviewViews.swift": (1, .notUnderSeat("inside the Changes sheet")),
        "Views/Sessions/Changes/SessionChangesSheet.swift": (1, .notUnderSeat("a sheet")),
        "Views/Sessions/Changes/SessionFileDiffView.swift": (1, .notUnderSeat("inside the Changes sheet")),
        "Views/Approvals/ApprovalSheet.swift": (1, .notUnderSeat("a sheet")),
        "Views/Artifacts/ArtifactListView.swift": (1, .notUnderSeat("a sheet")),
        "Timeline/TimelineComponentCells.swift": (1, .notUnderSeat("the activity sheet")),
        "Views/Sessions/AskQuestionHarnessView.swift": (1, .notUnderSeat("a DEBUG harness root: no tab view, no seat")),
    ]

    func testEveryBarAtTheBottomOfAPageIsAFloorOrNeverUnderTheSeat() throws {
        let floorMarks = ["ComposerBar(", "ComposerView()", ".previewDockFloor("]
        let whatToDo = """
            On a page of a tab the collapsed preview's seat is drawn over a bar it does not know: \
            add .previewDockFloor(key:) to the bar and list the file as .floor. In a sheet (which \
            covers the seat) list it as .notUnderSeat with the reason.
            """
        var seen: Set<String> = []
        for (path, text) in try sources() {
            let sites = count(".safeAreaInset(edge: .bottom", in: text)
            guard sites > 0 else { continue }
            seen.insert(path)
            guard let known = Self.bars[path] else {
                XCTFail("\(path) puts a bar at the bottom of a page and PreviewDockFloorGuardTests does not know it. \(whatToDo)")
                continue
            }
            XCTAssertEqual(sites, known.sites,
                           "\(path) has \(sites) bars at the bottom of a page, the list says \(known.sites). \(whatToDo)")
            if case .floor = known.bar {
                XCTAssertTrue(floorMarks.contains { text.contains($0) },
                              "\(path) is listed as a floor and marks none (\(floorMarks.joined(separator: ", ")))")
            }
        }
        for path in Self.bars.keys.sorted() where !seen.contains(path) {
            XCTFail("\(path) no longer puts a bar at the bottom of a page: remove it from the list")
        }
    }
}
