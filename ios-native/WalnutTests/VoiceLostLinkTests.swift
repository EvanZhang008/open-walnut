import XCTest
@testable import Walnut

/// Hands-free voice mode with no link (the user, 2026-12-28): what was said waits, voice mode listens on,
/// and the words go out by themselves, once, in order, when the link is back. Never what the person gave
/// up. The real controller, take and engine in a room made of numbers; the phone's network is a stand-in.
@MainActor
final class VoiceLostLinkTests: XCTestCase {
    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-lost-link-\(UUID().uuidString)", isDirectory: true)
        VoiceRecordingStore._testResetDrainGate()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        VoiceRecordingStore._testResetDrainGate()
        try await super.tearDown()
    }

    private func waitUntil(_ what: String, seconds: Double = 15, line: UInt = #line, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)", line: line)
    }

    /// Hands-free, listening.
    private func listeningPhone() async -> SilentPhone {
        // A folder of its own: a voice mode offers and sends whatever takes its folder holds.
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        return p
    }

    /// He talks with no link, `takes` times: each one waits, and it listens on.
    private func loseTakes(_ takes: Int = 1, on p: SilentPhone, line: UInt = #line) async {
        p.link.pathChanged(SilentPhone.noLink)
        for n in 1...takes {
            await waitUntil("listening", line: line) { p.voice.phase == .listening }
            p.loses += 1
            p.room.talk(SilentRoom.words(seconds: 1.5))
            await waitUntil("take \(n) waits", line: line) { p.voice.lostTakes.count == n }
        }
        XCTAssertEqual(p.voice.keptNote, VoiceModeController.noLinkNote, line: line)
        XCTAssertNil(p.recorder.errorMessage, line: line)
        await waitUntil("listening on", line: line) { p.voice.phase == .listening }
        XCTAssertEqual(p.sent, [], line: line)
    }

    /// The link comes back, and time enough passes for anything that would go out.
    private func linkIsBackForAWhile(_ p: SilentPhone) async {
        p.link.pathChanged(SilentPhone.cellular)
        try? await Task.sleep(for: .seconds(3))
    }

    // MARK: - The link is back

    func testTwoTakesGoOutOnceAndInOrderWhenTheLinkIsBack() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(2, on: p)
        p.hears = ["turn on the lights", "and close the door"]
        await linkIsBackForAWhile(p)
        await waitUntil("sent") { !p.sent.isEmpty }
        // Another change of network, and Walnut opened again, send nothing more.
        p.link.pathChanged(SilentPhone.wifi)
        p.recorder.resumeForForeground()
        try? await Task.sleep(for: .seconds(1))
        XCTAssertEqual(p.sent, ["turn on the lights and close the door"])
        XCTAssertEqual(p.takes.count, 4, "each take is heard once more, not again")
        XCTAssertNil(p.voice.unsentText)
        XCTAssertNil(p.voice.keptNote)
        await p.recorder.recountPending()
        XCTAssertEqual(p.recorder.pendingCount, 0, "its row still offers Retry")
    }

    /// The server was gone, or the request was caught on an old connection: the path itself never went down.
    func testALinkThatNeverWentDownIsTriedAgainALittleLater() async {
        let p = await listeningPhone()
        defer { p.end() }
        p.voice.linkRetryAfter = 0.5
        p.loses = 1
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("the take waits") { p.voice.lostTakes.count == 1 }
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
        XCTAssertEqual(p.takes.count, 2)
    }

    /// Said again before the link's change was noticed: the older words come first, as one message.
    func testNewerWordsAreJoinedAfterTheOlder() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.hears = ["and close the door", "turn on the lights"]
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("sent") { !p.sent.isEmpty }
        await linkIsBackForAWhile(p)
        XCTAssertEqual(p.sent, ["turn on the lights and close the door"])
        XCTAssertEqual(p.takes.count, 3)
    }

    func testATakeWithSpeechIsNotCutByTheLinkComingBack() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.hears = ["and close the door", "turn on the lights"]
        p.room.talk(SilentRoom.words(seconds: 3))
        await waitUntil("talking") { p.voice.takeHeardSpeech }
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.sent, ["turn on the lights and close the door"])
        XCTAssertEqual(p.takes.count, 3)
    }

    func testWithWalnutLeftItSaysSoAndSendsByItself() async {
        let p = await listeningPhone()
        defer { p.end() }
        p.leave()
        await loseTakes(on: p)
        XCTAssertTrue(p.room.said.joined(separator: " ").contains("No connection"), "\(p.room.said)")
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
    }

    func testNoWordsInItSendsNothingAndItListensOn() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.hears = [""]
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("heard") { p.takes.count == 2 }
        await waitUntil("listening on") { p.voice.phase == .listening }
        XCTAssertEqual(p.sent, [])
        XCTAssertEqual(p.voice.keptNote, VoiceModeController.noWordsNote)
    }

    // MARK: - What the person gave up is not sent

    func testDiscardRetryCancelTurningOffAndTenMinutesEachEndTheWait() async throws {
        enum End: CaseIterable { case discard, retry, cancel, turnOff, tooOld }
        // Only Retry asks for the one upload at a time, so none of them waits for another.
        try await sideBySide(End.allCases, lanes: 5) { [self] end in
            let p = await listeningPhone()
            await loseTakes(on: p)
            switch end {
            case .discard: await p.recorder.discardPending()
            case .retry:
                await p.voice.retryKept()
                XCTAssertEqual(p.sent, ["turn on the lights"])
            case .cancel: p.voice.cancelTake()
            case .turnOff: p.voice.shutDown()
            case .tooOld:
                p.voice.lostTakes = p.voice.lostTakes.map { .init(id: $0.id, ended: Date().addingTimeInterval(-VoiceModeController.sendsLostWithin)) }
            }
            await linkIsBackForAWhile(p)
            XCTAssertEqual(p.sent.count, end == .retry ? 1 : 0, "\(end)")
            XCTAssertEqual(p.takes.count, end == .retry ? 2 : 1, "\(end)")
            XCTAssertNil(p.voice.unsentText, "\(end)")
            XCTAssertNotEqual(p.voice.keptNote, VoiceModeController.noLinkNote, "\(end)")
            await p.recorder.recountPending()
            XCTAssertEqual(p.recorder.pendingCount, end == .discard || end == .retry ? 0 : 1, "\(end)")
            p.end()
        }
    }

    /// Turned off while the engine hears it: the words are kept to send again, and none goes out.
    func testTurnedOffWhileItIsHeardTheWordsAreKeptNotSent() async {
        let p = await listeningPhone()
        await loseTakes(on: p)
        p.hearsAfter = .milliseconds(500)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("being heard") { p.recorder.state == .transcribing }
        p.voice.shutDown()
        await waitUntil("kept") { p.recorder.store.unsentWords(surface: p.recorder.surface) == "turn on the lights" }
        XCTAssertEqual(p.sent, [])
        p.duplex.stop()
    }

    func testStillNoAnswerWaitsOnAndGoesOutOnceWhenItIsHeard() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.voice.linkRetryAfter = 0.3
        p.loses = 2
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent at the third try") { !p.sent.isEmpty }
        await linkIsBackForAWhile(p)
        XCTAssertEqual(p.sent, ["turn on the lights"])
        XCTAssertEqual(p.takes.count, 4, "the first, two with no answer, and the one heard")
        XCTAssertTrue(p.voice.listensOnItsOwn)
        XCTAssertNil(p.recorder.errorMessage)
        XCTAssertNil(p.voice.keptNote)
    }

    /// However long the Mac is away, the take keeps its retries: its row never says it cannot be transcribed.
    func testAskingAgainAndAgainWearsNothingOut() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.voice.linkRetryAfter = 0.05
        p.loses = 100
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("asked ten times", seconds: 60) { p.takes.count >= 10 }
        XCTAssertEqual(p.recorder.store.recording(id: p.voice.lostTakes[0].id)?.attempts, 1)
        await p.recorder.recountPending()
        XCTAssertEqual(p.recorder.pendingCount, 1)
        p.loses = 0
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.sent, ["turn on the lights"])
    }

    /// Nothing listens while a take is heard, so it is asked for only once somebody answers.
    func testWhileNobodyAnswersItListensAndAsksForNothing() async {
        let p = await listeningPhone()
        defer { p.end() }
        var up = false, questions = 0
        p.voice.serverAnswers = { questions += 1; return up }
        p.voice.linkRetryAfter = 0.1
        await loseTakes(on: p)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("asked whether anyone is there") { questions >= 4 }
        XCTAssertEqual(p.takes.count, 1)
        XCTAssertEqual(p.voice.phase, .listening)
        XCTAssertEqual(p.voice.keptNote, VoiceModeController.noAnswerNote)
        up = true
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.takes.count, 2)
    }

    /// The Mac falls asleep with a take in its hands: it is not held for minutes.
    func testATakeNobodyAnswersIsLetGoAndSentLater() async {
        let p = await listeningPhone()
        defer { p.end() }
        var up = false
        p.voice.serverAnswers = { up }
        p.voice.answerPatience = 0.3
        p.voice.linkRetryAfter = 0.2
        p.hearsAfter = .seconds(60)
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("waits") { p.voice.lostTakes.count == 1 }
        await waitUntil("listening on") { p.voice.phase == .listening }
        XCTAssertEqual(p.sent, [])
        p.hearsAfter = .zero
        up = true
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.sent, ["turn on the lights"])
    }

    /// Ten minutes with Walnut left: they were told it goes out by itself, so that is taken back.
    func testGivenUpWithWalnutLeftIsSaid() async {
        let p = await listeningPhone()
        defer { p.end() }
        p.leave()
        await loseTakes(on: p)
        await waitUntil("listening on") { p.voice.phase == .listening }
        p.voice.lostTakes = p.voice.lostTakes.map { .init(id: $0.id, ended: Date().addingTimeInterval(-VoiceModeController.sendsLostWithin)) }
        await waitUntil("told") { p.room.said.last == VoiceModeController.olderNotSentLine }
        await waitUntil("listening on") { p.voice.phase == .listening }
        XCTAssertEqual(p.voice.lostTakes, [])
        XCTAssertEqual(p.sent, [])
    }

    // MARK: - Order, age and what else goes on

    /// The first of two gets no answer again: the second does not go out before it.
    func testNoAnswerToTheFirstKeepsTheSecondBehindIt() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(2, on: p)
        p.voice.linkRetryAfter = 0.3
        p.loses = 1
        p.hears = ["turn on the lights", "and close the door"]
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.sent, ["turn on the lights and close the door"])
        XCTAssertEqual(p.takes.count, 5)
    }

    /// The server refuses the first of two: both are left to Retry, and it says so.
    func testARefusalLeavesTheLaterTakesToRetryToo() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(2, on: p)
        p.recorder.uploadOverride = { _ in
            throw APIError.server(status: 413, code: "too_large", message: "too large", serverHash: nil, serverContent: nil)
        }
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("waits for a tap") { !p.voice.listensOnItsOwn }
        XCTAssertNotNil(p.recorder.errorMessage)
        XCTAssertEqual(p.voice.lostTakes, [])
        p.link.pathChanged(SilentPhone.noLink)
        await linkIsBackForAWhile(p)
        XCTAssertEqual(p.sent, [])
        await p.recorder.recountPending()
        XCTAssertEqual(p.recorder.pendingCount, 2)
    }

    func testNothingIsHeardAgainWhileAMessageIsOnItsWay() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.holdsSends = true
        p.voice.unsentText = "good morning"
        let send = Task { await p.voice.retryUnsent() }
        await waitUntil("on its way") { p.voice.sendsOut == 1 }
        await linkIsBackForAWhile(p)
        XCTAssertEqual(p.takes.count, 1)
        p.holdsSends = false
        await send.value
        await waitUntil("both, in turn") { p.sent == ["good morning", "turn on the lights"] }
    }

    /// The age runs from the end of the take, also when the request failed long after, and is read
    /// again before the words go out.
    func testTheAgeRunsFromTheEndOfTheTake() async {
        let p = await listeningPhone()
        defer { p.end() }
        let old = Date().addingTimeInterval(-VoiceModeController.sendsLostWithin - 1)
        XCTAssertFalse(p.voice.waitForTheLink(.init(id: "old", ended: old)))
        XCTAssertEqual(p.voice.lostTakes, [])
        await loseTakes(on: p)
        XCTAssertLessThan(p.voice.lostTakes[0].ended, Date())
        // Old enough only once it was heard.
        p.voice.lostTakes = p.voice.lostTakes.map { .init(id: $0.id, ended: Date().addingTimeInterval(5 - VoiceModeController.sendsLostWithin)) }
        p.hearsAfter = .seconds(6)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("shown with Send again") { p.voice.unsentText == "turn on the lights" }
        XCTAssertEqual(p.sent, [])
    }

    func testHearingThemAgainHasALimit() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.voice.lostHearingLimit = 0.5
        p.hearsAfter = .seconds(60)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("being heard") { p.voice.hearsLostTakes }
        await waitUntil("he can talk again", seconds: 5) { p.voice.phase == .listening }
        XCTAssertEqual(p.voice.lostTakes.count, 1, "it waits on")
        XCTAssertEqual(p.sent, [])
    }

    /// Another box holds the one upload at a time: nothing was asked, so nothing failed.
    func testAnotherBoxesUploadIsNotAFailure() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(2, on: p)
        XCTAssertEqual(VoiceRecordingStore.claimDrain(owner: "chat", automatic: false, cooldown: 0), .granted)
        await linkIsBackForAWhile(p)
        XCTAssertEqual(p.takes.count, 2)
        XCTAssertEqual(p.voice.lostTakes.count, 2)
        p.hears = ["turn on the lights", "and close the door"]
        p.hearsAfter = .milliseconds(300)
        VoiceRecordingStore.releaseDrain(owner: "chat")
        await waitUntil("the first being heard") { p.takes.count == 3 }
        // It comes in between the two as well.
        let other = Task {
            while VoiceRecordingStore.claimDrain(owner: "chat", automatic: false, cooldown: 0) != .granted { await Task.yield() }
            try? await Task.sleep(for: .milliseconds(500))
            VoiceRecordingStore.releaseDrain(owner: "chat")
        }
        await waitUntil("sent") { !p.sent.isEmpty }
        await other.value
        XCTAssertEqual(p.sent, ["turn on the lights and close the door"])
        XCTAssertEqual(p.takes.count, 4)
    }

    /// The tap that ended it meant "send", not "pause": there were words in it.
    func testATapThatTurnsOutToBeWordsListensAgain() async {
        let p = await listeningPhone()
        defer { p.end() }
        p.link.pathChanged(SilentPhone.noLink)
        p.loses = 1
        await p.voice.finishTake(pausesIfEmpty: true)
        XCTAssertEqual(p.voice.lostTakes.count, 1)
        XCTAssertFalse(p.voice.listensOnItsOwn)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
        XCTAssertTrue(p.voice.listensOnItsOwn)
    }

    func testStopAloneOverAnAnswerIsNotSentLater() async {
        let p = await listeningPhone()
        defer { p.end() }
        p.voice.stopsOnAPhrase = { true }
        p.voice.takeSaidOver = "The lights are on, and the door is closed."
        await loseTakes(on: p)
        p.hears = ["Stop."]
        await linkIsBackForAWhile(p)
        await waitUntil("listening on") { p.voice.phase == .listening }
        XCTAssertEqual(p.takes.count, 2)
        XCTAssertEqual(p.sent, [])
        XCTAssertNil(p.voice.unsentText)
    }

    func testAnAnswerThatCameWhileAnEmptyTakeWasHeardIsRead() async {
        let p = await listeningPhone()
        defer { p.end() }
        await loseTakes(on: p)
        p.hears = [""]
        p.hearsAfter = .milliseconds(500)
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("being heard") { p.takes.count == 2 }
        p.answer("The garden gate is open.")
        await waitUntil("read") { p.room.said.contains { $0.contains("garden gate") } }
        XCTAssertEqual(p.sent, [])
    }

    /// Turned off with newer words waiting for the older ones: neither goes out.
    func testTurnedOffWhileTheOlderIsHeardKeepsTheNewerToo() async {
        let p = await listeningPhone()
        await loseTakes(on: p)
        p.hears = ["and close the door", "turn on the lights"]
        p.hearsAfter = .milliseconds(500)
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("the older being heard") { p.takes.count == 3 }
        p.voice.shutDown()
        await waitUntil("kept") {
            p.recorder.store.unsentWords(surface: p.recorder.surface) == "turn on the lights and close the door"
        }
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(p.sent, [])
        p.duplex.stop()
    }

    // MARK: - A server that answers

    /// A server that answers with an error is not a lost link: he is told as before.
    /// The server answers for a Mac that does not: the take waits.
    func testAServerWithNoMacToAskKeepsItWaiting() async {
        let p = await listeningPhone()
        defer { p.end() }
        let hears = p.recorder.uploadOverride
        p.voice.linkRetryAfter = 0.2
        p.recorder.uploadOverride = { _ in
            throw APIError.server(status: 503, code: "stt_pending", message: "Your Mac does not answer", serverHash: nil, serverContent: nil)
        }
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("waits") { p.voice.lostTakes.count == 1 }
        XCTAssertEqual(p.voice.keptNote, VoiceModeController.noAnswerNote)
        XCTAssertNil(p.recorder.errorMessage)
        XCTAssertTrue(p.voice.listensOnItsOwn)
        p.recorder.uploadOverride = hears
        await waitUntil("sent") { !p.sent.isEmpty }
        XCTAssertEqual(p.sent, ["turn on the lights"])
        XCTAssertNil(p.voice.keptNote)
    }

    /// A refusal of the take or of this phone, and a server with no voice engine, are told at once.
    func testARefusalDoesNotWait() async throws {
        let refusals = [APIError.unauthorized,
                        .server(status: 503, code: "stt_unavailable", message: "No engine", serverHash: nil, serverContent: nil),
                        .server(status: 413, code: "too_large", message: "too large", serverHash: nil, serverContent: nil)]
        try await sideBySide(refusals) { [self] error in
            let p = await listeningPhone()
            p.recorder.uploadOverride = { _ in throw error }
            p.room.talk(SilentRoom.words(seconds: 1.5))
            await waitUntil("waits for a tap") { !p.voice.listensOnItsOwn }
            XCTAssertEqual(p.voice.lostTakes, [])
            XCTAssertNotNil(p.recorder.errorMessage)
            p.end()
        }
    }
}
