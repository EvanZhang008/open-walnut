import XCTest
@testable import Walnut

/// What the tests of voice mode in Main's session share: the page as its store shows it, over a silent phone.
/// The real engine, speaker, take and controller in a room made of numbers (`SilentRoom`): no sound, no microphone.
@MainActor
class VoiceCentralCase: XCTestCase {
    private var tempDir: URL!
    let gate = "The gate is painted green and the paint is dry."
    let hinges = "The hinges are in, and the gate hangs straight."

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-central-\(UUID().uuidString)", isDirectory: true)
        VoiceRecordingStore._testResetDrainGate()
        VoiceModeController.notAloudGoesOnIn = nil
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        VoiceRecordingStore._testResetDrainGate()
        try await super.tearDown()
    }

    /// Main's page as its store shows it, over the silent phone.
    @MainActor
    final class Page {
        let phone: SilentPhone
        let central = VoiceCentral(since: Date().addingTimeInterval(-5))
        var turns = VoiceTurns()
        private var rows: [ChatMessage] = [
            ChatMessage(id: "u0", role: "user", text: "Good morning", createdAt: "2026-12-29T08:00:00Z", kind: nil),
            ChatMessage(id: "a0", role: "assistant", text: "Good morning.", createdAt: "2026-12-29T08:00:05Z", kind: nil),
        ]
        private var line: VoiceTurns.Line?
        private var ends = 0
        private var streaming = false
        private var live = ""

        private var owed = false
        private var made: (row: ChatMessage, saved: [ChatMessage])?

        init(_ phone: SilentPhone) {
            self.phone = phone
            // Past it in a test's own time: "nothing was said" then says something (`settle`).
            phone.voice.grace = VoiceCentralCase.grace
            phone.voice.beginCentral(central)
        }

        /// What they said last went out as this message.
        func theySent(_ id: String) { turns.said(id) }

        func takes(_ id: String, report: Bool = false) {
            let line = VoiceTurns.Line(messageIds: [id], taskReport: report ? true : nil)
            turns.took(line, shown: live)
            self.line = line
            streaming = true
            show()
        }

        /// A turn begins and nobody says what it is of.
        func begins() {
            streaming = true
            show()
        }

        /// The page comes back in the middle of a turn: a snapshot says which lines it took.
        func comesBack(to lines: [VoiceTurns.Took], _ text: String) {
            turns.started(over: lines)
            line = lines.last?.line
            streaming = true
            live = text
            show()
        }

        /// The turn ends and its rows are not in yet: the page shows the row it made of the live words.
        func endsUnsaved(_ text: String) {
            let id = "provisional-reply-\(ends + 1)"
            turns.turnEnded(live: live, row: id)
            ends += 1
            streaming = false
            owed = true
            let now = ISO8601DateFormatter().string(from: Date())
            made = (ChatMessage(id: id, role: "assistant", text: live, createdAt: now, kind: nil), saved(text, at: now))
            live = ""
            show()
        }

        /// They land.
        func lands() {
            guard let made else { return }
            rows += made.saved
            self.made = nil
            owed = false
            show()
        }

        private func saved(_ text: String, at now: String) -> [ChatMessage] {
            let id = line?.messageIds.first
            var asked = ChatMessage(id: "u-\(id ?? "hidden-\(ends)")", role: "user", text: "…", createdAt: now, kind: nil)
            asked.walnutMessageId = id
            asked.taskReport = line?.taskReport
            asked.sentBy = line?.taskReport == true || id == nil ? "walnut" : "person"
            return [asked, ChatMessage(id: "a-\(id ?? "hidden-\(ends)")", role: "assistant", text: text, createdAt: now, kind: nil)]
        }

        func writes(_ text: String) {
            live = text
            show()
        }

        /// The turn ends and its rows are read.
        func ends(_ text: String) {
            turns.turnEnded(live: live)
            ends += 1
            streaming = false
            live = ""
            rows += saved(text, at: ISO8601DateFormatter().string(from: Date()))
            line = nil
            show()
        }

        /// A whole turn.
        func turn(_ id: String, _ text: String, report: Bool = false) {
            takes(id, report: report)
            writes(text)
            ends(text)
        }

        func show() {
            phone.voice.show(VoicePage(rows: rows + (made.map { [$0.row] } ?? []), streaming: streaming, turnRowsPending: owed,
                                       liveText: live, turnEnds: ends, turns: turns))
        }
    }

    func waitUntil(_ what: String, seconds: Double = 20, _ condition: @escaping () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    func listening() async -> Page {
        let page = Page(SilentPhone(store: VoiceRecordingStore(baseDir: tempDir)))
        page.phone.voice.begin()
        page.show()
        await waitUntil("listening") { page.phone.voice.phase == .listening }
        return page
    }

    /// They say something and it goes out as `id`.
    func says(_ page: Page, as id: String, seconds: Double = 1) async {
        let before = page.phone.sent.count
        page.phone.room.talk(SilentRoom.words(seconds: seconds))
        await waitUntil("sent") { page.phone.sent.count == before + 1 }
        page.theySent(id)
    }

    static let grace: TimeInterval = 0.2
    /// Longer than a row the page made may wait for its saved one, and a moment for the voice to begin.
    func settle(_ seconds: Double = grace + 0.8) async { try? await Task.sleep(for: .seconds(seconds)) }

    func said(_ page: Page) -> [String] { page.phone.room.said }
}
