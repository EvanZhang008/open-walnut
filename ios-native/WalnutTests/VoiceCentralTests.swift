import XCTest
@testable import Walnut

/// Voice mode in Main's session (VoiceModeController+Central.swift): the session also answers other tasks and
/// is woken by their reports, so what is read is told by the records of each line it takes.
@MainActor
final class VoiceCentralTests: VoiceCentralCase {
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

    /// The page came back in the middle of it, or it is a line of the session's own: what it says goes by its rows.
    func testATurnNobodyNamedIsOnlyShown() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).count == 1 }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        page.begins()
        page.writes("Use the brass hinges.")
        await settle()
        page.endsUnsaved("Use the brass hinges.")
        await settle()
        page.phone.leave()
        await settle()
        page.lands()
        await settle()
        XCTAssertEqual(said(page).count, 1, "\(said(page))")
    }

    /// Their answer was being written, it ended with no stream, and a turn for someone else runs as the page is back.
    func testComingBackToAnotherTurnReadsNoneOfIt() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        page.takes("m1")
        page.writes("Two things need you. ")
        await waitUntil("the answer") { self.said(page).count == 1 }
        page.comesBack(to: [.init(line: .init(messageIds: []), shown: "")], "Use the brass hinges.")
        await settle()
        page.endsUnsaved("Use the brass hinges.")
        await settle()
        page.lands()
        await settle()
        XCTAssertFalse(said(page).contains { $0.contains("brass") }, "\(said(page))")
    }

    /// The page lost what the turn is for in the middle of their answer: the rest is read from its row, once.
    func testTheRestOfTheirAnswerIsReadFromItsRowAfterAGap() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        page.takes("m1")
        page.writes("Two things need you. ")
        await waitUntil("the answer") { self.said(page).count == 1 }
        page.turns.lost()
        page.writes("Two things need you. The paint comes first. ")
        page.endsUnsaved("Two things need you. The paint comes first.")
        await settle()
        XCTAssertFalse(said(page).joined().contains("paint"), "\(said(page))")
        page.lands()
        await waitUntil("the rest") { self.said(page).joined().contains("The paint comes first") }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        XCTAssertEqual(said(page).joined(separator: " ").components(separatedBy: "Two things").count, 2, "read twice: \(said(page))")
    }

    /// Its saved row is late: the row the page made is read for them, and only their part of it.
    func testALateRowIsReadForThemOnly() async {
        let page = await listening()
        defer { page.phone.end() }
        page.takes("vp-1")
        page.writes("Use the brass hinges.")
        page.endsUnsaved("Use the brass hinges.")
        await settle()
        XCTAssertEqual(said(page), [])
        page.lands()
        page.takes("vp-2")
        page.writes("Use the brass hinges.")
        await says(page, as: "m1")
        page.takes("m1")
        page.writes("Use the brass hinges.\n\nTwo things need you.")
        page.endsUnsaved("Two things need you.")
        await waitUntil("the answer") { self.said(page).joined().contains("Two things") }
        await settle()
        page.lands()
        await settle()
        XCTAssertFalse(said(page).contains { $0.contains("brass") }, "\(said(page))")
        XCTAssertEqual(said(page).filter { $0.contains("Two things") }.count, 1, "\(said(page))")
    }

    // MARK: - Reports

    func testAReportThatBeganWhileAwayWaitsForTheKeyThoughItStillRunsOnReturn() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.leave()
        page.phone.comeBack()
        // First heard of on return, from the snapshot.
        page.comesBack(to: [.init(line: .init(messageIds: ["t1"], taskReport: true), shown: "")], "The gate is painted green ")
        page.writes(gate)
        await settle()
        page.ends(gate)
        await settle()
        XCTAssertEqual(said(page), [], "a reconnect began to read it")
        XCTAssertEqual(page.phone.voice.reportsKey, "1 report. Tap to read.")
        await page.phone.voice.readReports()
        await waitUntil("the report") { self.said(page).joined().contains("painted green") }
    }

    /// It ended while the page had no stream: its row says so on the way back, and nothing reads it.
    func testAReportWhoseEndWasNotSeenWaitsForTheKey() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("hearing them") { page.phone.voice.takeHeardSpeech }
        page.takes("t1", report: true)
        page.turns.lost()
        page.ends(gate)
        await waitUntil("sent") { page.phone.sent.count == 1 }
        page.theySent("m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).contains { $0.contains("Two things") } }
        // The key is not shown over an answer being read.
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        await settle()
        XCTAssertFalse(said(page).contains { $0.contains("painted") }, "\(said(page))")
        XCTAssertEqual(page.phone.voice.reportsKey, "1 report. Tap to read.")
    }

    /// Earphones out in the middle of reports read whole: under their key again, also with no answer before them.
    func testEarphonesOutInAReportLeaveItUnderTheKey() async {
        let page = await listening()
        defer { page.phone.end() }
        page.phone.leave()
        page.turn("t1", gate, report: true)
        page.turn("t2", hinges, report: true)
        page.phone.comeBack()
        page.show()
        await waitUntil("the key") { page.phone.voice.reportsKey != nil }
        page.phone.room.earphonesOut = 1
        await page.phone.voice.readReports()
        await waitUntil("the earphones out") { page.phone.voice.notAloud }
        await settle()
        XCTAssertFalse(page.phone.voice.speaker.isSpeaking)
        XCTAssertEqual(page.phone.voice.reportsKey, "2 reports. Tap to read.")
        XCTAssertEqual(page.phone.cuts, [], "the session was told of a cut nobody made")
        // Its key asks for the voice.
        let before = said(page).count
        await page.phone.voice.readReports()
        await waitUntil("both") { self.said(page).dropFirst(before).joined().contains("hangs straight") }
        XCTAssertNil(page.phone.voice.reportsKey)
    }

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

    /// Another task's message often reaches the session without an id, so nobody says what that turn is of.
    func testATurnOfAnUnnamedLineIsBusyForSomeoneElse() async {
        let page = await listening()
        defer { page.phone.end() }
        await says(page, as: "m1")
        page.turn("m1", "Two things need you.")
        await waitUntil("the answer") { self.said(page).count == 1 }
        await waitUntil("listening again") { page.phone.voice.phase == .listening }
        page.begins()
        page.writes("Use the brass hinges.")
        await says(page, as: "m2")
        await waitUntil("got it") { self.said(page).last == "Got it." }
        page.show()
        XCTAssertTrue(page.central.isQueued)
        page.ends("Use the brass hinges.")
        XCTAssertTrue(page.central.isQueued)
        page.turn("m2", "The gate is next.")
        await waitUntil("the second answer") { self.said(page).last?.contains("gate is next") == true }
        XCTAssertFalse(page.central.isQueued)
        XCTAssertFalse(said(page).contains { $0.contains("brass") }, "\(said(page))")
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
