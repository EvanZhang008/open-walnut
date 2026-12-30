import XCTest
@testable import Walnut

/// Voice mode in the CEO's session (VoiceModeController+Central.swift): the session also answers other tasks and
/// is woken by their reports, so what is read is told by the records of each line it takes. The real engine,
/// speaker, take and controller in a room made of numbers (`SilentRoom`): no sound, no microphone.
@MainActor
final class VoiceCentralTests: XCTestCase {
    private var tempDir: URL!
    private let gate = "The gate is painted green and the paint is dry."
    private let hinges = "The hinges are in, and the gate hangs straight."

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

    /// The CEO's page as its store shows it, over the silent phone.
    @MainActor
    private final class Page {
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

        init(_ phone: SilentPhone) {
            self.phone = phone
            phone.voice.beginCentral(central)
        }

        /// What they said last went out as this message.
        func theySent(_ id: String) { turns.said(id) }

        func takes(_ id: String, report: Bool = false) {
            let line = VoiceTurns.Line(messageIds: [id], voice: nil, taskReport: report ? true : nil)
            turns.took(line, shown: live)
            self.line = line
            streaming = true
            show()
        }

        func writes(_ text: String) {
            live = text
            show()
        }

        /// The turn ends and its rows are read.
        func ends(_ text: String) {
            guard let line else { return }
            turns.turnEnded()
            ends += 1
            streaming = false
            live = ""
            let now = ISO8601DateFormatter().string(from: Date())
            var asked = ChatMessage(id: "u-\(line.messageIds[0])", role: "user", text: "…", createdAt: now, kind: nil)
            asked.walnutMessageId = line.messageIds[0]
            asked.taskReport = line.taskReport
            asked.sentBy = line.taskReport == true ? "walnut" : "person"
            rows.append(asked)
            rows.append(ChatMessage(id: "a-\(line.messageIds[0])", role: "assistant", text: text, createdAt: now, kind: nil))
            show()
        }

        /// A whole turn.
        func turn(_ id: String, _ text: String, report: Bool = false) {
            takes(id, report: report)
            writes(text)
            ends(text)
        }

        func show() {
            phone.voice.show(VoicePage(rows: rows, streaming: streaming, liveText: live, turnEnds: ends, turns: turns))
        }
    }

    private func waitUntil(_ what: String, seconds: Double = 20, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func listening() async -> Page {
        let page = Page(SilentPhone(store: VoiceRecordingStore(baseDir: tempDir)))
        page.phone.voice.begin()
        page.show()
        await waitUntil("listening") { page.phone.voice.phase == .listening }
        return page
    }

    /// They say something and it goes out as `id`.
    private func says(_ page: Page, as id: String, seconds: Double = 1) async {
        let before = page.phone.sent.count
        page.phone.room.talk(SilentRoom.words(seconds: seconds))
        await waitUntil("sent") { page.phone.sent.count == before + 1 }
        page.theySent(id)
    }

    private func settle(_ seconds: Double = 0.6) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func said(_ page: Page) -> [String] { page.phone.room.said }

    // MARK: - What is read

    func testTheAnswerToWhatTheySaidIsRead() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).contains { $0.contains("Two things need you") } }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        XCTAssertEqual(said(page).count, 1, "read twice: \(said(page))")
    }

    func testAnAnswerToSomeoneElseIsOnlyShown() async {
        let page = await listening()
        defer { page.phone.end() }
        page.turn("vp-1", "Use the brass hinges.")
        await settle()
        XCTAssertEqual(said(page), [])
        XCTAssertEqual(page.phone.voice.phase, .listening, "it stopped listening for a turn that is not theirs")
        XCTAssertNil(page.phone.voice.reportsKey)
        // The next one, to them, is read.
        await says(page, as: "m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).count == 1 }
    }

    /// Their words are taken in the middle of a turn for someone else: what it says from there on is theirs.
    func testOnlyWhatComesAfterTheirWordsInATurnIsRead() async {
        let page = await listening()
        defer { page.phone.end() }
        page.takes("vp-1")
        page.writes("Use the brass hinges.")
        await says(page, as: "m1")
        page.takes("m1")
        page.writes("Use the brass hinges.\n\nTwo things need you, the paint first.")
        page.ends("Two things need you, the paint first.")
        await waitUntil("the answer") { self.said(page).contains { $0.contains("the paint first") } }
        XCTAssertFalse(said(page).contains { $0.contains("brass") }, "\(said(page))")
    }

    // MARK: - Reports

    func testAReportInFrontIsReadOnce() async {
        let page = await listening()
        defer { page.phone.end() }
        page.turn("t1", gate, report: true)
        await waitUntil("the report") { self.said(page).contains { $0.contains("painted green") } }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        await settle()
        XCTAssertEqual(said(page).filter { $0.contains("painted green") }.count, 1, "\(said(page))")
        XCTAssertNil(page.phone.voice.reportsKey)
    }

    func testReportsThatCameWhileAwayWaitForTheKeyAndAreReadAsOne() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.leave()
        page.turn("t1", gate, report: true)
        page.turn("t2", hinges, report: true)
        await settle()
        page.phone.comeBack()
        page.show()
        await settle()
        XCTAssertEqual(said(page), [], "read with nobody asking")
        XCTAssertEqual(page.phone.voice.reportsKey, "2 reports. Tap to read.")
        await page.phone.voice.readReports()
        await waitUntil("both") { self.said(page).joined().contains("hangs straight") }
        let all = said(page).joined(separator: " ")
        XCTAssertTrue(all.contains("2 reports") && all.contains("painted green"), all)
        XCTAssertNil(page.phone.voice.reportsKey)
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        // Dealt with.
        page.show()
        await settle()
        XCTAssertNil(page.phone.voice.reportsKey)
    }

    func testAReportWaitsWhileTheyTalkAndComesAfterTheirAnswer() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.room.talk(SilentRoom.words(seconds: 3))
        await waitUntil("hearing them") { page.phone.voice.takeHeardSpeech }
        page.turn("t1", gate, report: true)
        await settle()
        XCTAssertEqual(said(page), [], "read over them")
        XCTAssertEqual(page.phone.voice.phase, .listening)
        await waitUntil("sent") { page.phone.sent.count == 1 }
        page.theySent("m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("both") { self.said(page).contains { $0.contains("painted green") } }
        let order = said(page).filter { $0.contains("Two things") || $0.contains("painted green") }
        XCTAssertTrue(order.first?.contains("Two things") == true, "\(order)")
    }

    func testLeavingStopsAReportAndItIsNotTakenUpAgain() async {
        let long = String(repeating: "The gate is painted green and the paint is dry. ", count: 6)
        let page = await listening()
        defer { page.phone.end() }
        page.turn("t1", long, report: true)
        await waitUntil("the report") { page.phone.voice.speaker.isSpeaking }
        page.phone.leave()
        XCTAssertFalse(page.phone.voice.speaker.isSpeaking, "a private report went on with Walnut left")
        let voices = said(page).count
        page.phone.comeBack()
        page.show()
        await settle()
        XCTAssertEqual(said(page).count, voices, "it went on by itself")
        XCTAssertEqual(page.phone.voice.reportsKey, "1 report. Tap to read.")
    }

    func testTheNetworkGoingStopsAReport() async {
        let page = await listening()
        defer { page.phone.end() }
        page.takes("t1", report: true)
        page.writes(String(repeating: "The gate is painted green and the paint is dry. ", count: 6))
        await waitUntil("the report") { page.phone.voice.speaker.isSpeaking }
        page.phone.link.pathChanged(SilentPhone.noLink)
        XCTAssertFalse(page.phone.voice.speaker.isSpeaking)
        page.phone.link.pathChanged(SilentPhone.wifi)
        page.ends(gate)
        await settle()
        XCTAssertEqual(page.phone.voice.reportsKey, "1 report. Tap to read.")
    }

    /// Only reports stay unread: what they said themselves is answered aloud on a walk.
    func testTheirOwnAnswerIsReadWithWalnutLeft() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.leave()
        await says(page, as: "m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).contains { $0.contains("Two things") } }
    }

    // MARK: - Busy

    func testBusyItSaysThatItGotTheWordsAndShowsThemQueued() async {
        let page = await listening()
        defer { page.phone.end() }
        page.takes("vp-1")
        page.writes("Let me look at the hinges.")
        await says(page, as: "m1")
        await waitUntil("got it") { self.said(page) == ["Got it."] }
        page.show()
        XCTAssertTrue(page.central.isQueued)
        page.ends("Use the brass hinges.")
        XCTAssertTrue(page.central.isQueued)
        page.takes("m1")
        XCTAssertFalse(page.central.isQueued)
        page.writes("Two things need you.")
        page.ends("Two things need you.")
        await waitUntil("the answer") { self.said(page).last?.contains("Two things") == true }
        XCTAssertFalse(said(page).contains { $0.contains("brass") })
    }

    func testIdleItSaysNothingOfItsOwn() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        await settle()
        XCTAssertEqual(said(page), [])
        XCTAssertFalse(page.central.isQueued)
    }

    func testTheAcknowledgementIsInTheLanguageTheySpoke() {
        XCTAssertEqual(VoiceCentral.gotIt(for: "Paint the gate").line, "Got it.")
        XCTAssertEqual(VoiceCentral.gotIt(for: "\u{628A}\u{95E8}\u{6F06}\u{6210}\u{7EFF}\u{8272}").line, "\u{6536}\u{5230}\u{3002}")
    }

    // MARK: - The key

    func testTheChatKeyOpensTheCeoOnlyForWalnutItselfAndWithBothSwitches() {
        let both: (String) -> Bool = { ["voice_central", "voice_conversation"].contains($0) }
        XCTAssertTrue(VoiceCentral.opens(for: ChatStore.mainAgentID, isOn: both))
        XCTAssertFalse(VoiceCentral.opens(for: "gardener", isOn: both))
        XCTAssertFalse(VoiceCentral.opens(for: ChatStore.mainAgentID) { $0 == "voice_conversation" })
        XCTAssertFalse(VoiceCentral.opens(for: ChatStore.mainAgentID) { $0 == "voice_central" })
    }

    func testTheKeyFindsTheSessionTheCeoIsInNow() async {
        let tasks = TasksStore(transport: MockTaskTransport())
        let none = await VoiceCentral.mainSession(tasks) { _ in "s-new" }
        XCTAssertNil(none, "no Main here: the key starts a voice ask")
        func task(_ id: String, role: String?) -> WalnutTask {
            var task = WalnutTask(id: id, title: id, status: "in_progress", phase: "WAITING", priority: "none", project: "",
                                  dueDate: nil, createdAt: "2026-12-29T08:00:00Z", updatedAt: "2026-12-29T08:00:00Z",
                                  completedAt: nil, starred: nil, pinned: nil, tags: nil, summary: nil, startDate: nil)
            task.orgRole = role
            return task
        }
        func session(_ id: String, of taskId: String, at: String) -> WalnutSession {
            WalnutSession(id: id, title: "s", taskId: taskId, taskTitle: "t", project: nil, host: "", processStatus: "idle",
                          model: nil, mode: nil, startedAt: at, lastActiveAt: at, messageCount: 1, cwd: nil, pinned: nil,
                          focusTier: nil, description: nil)
        }
        tasks.tasks = [task("gate", role: nil), task("ceo", role: "main")]
        tasks.sessions = [session("s-gate", of: "gate", at: "2026-12-29T10:00:00Z"), session("s-ceo", of: "ceo", at: "2026-12-29T09:00:00Z")]
        var asked: [String] = []
        let named = await VoiceCentral.mainSession(tasks) { asked.append($0); return "s-ceo" }
        XCTAssertEqual(named?.id, "s-ceo")
        XCTAssertEqual(asked, ["ceo"])
        // Its record can not be read now: the session the phone knows.
        let offline = await VoiceCentral.mainSession(tasks) { _ in nil }
        XCTAssertEqual(offline?.id, "s-ceo")
    }
}
