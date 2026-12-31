import AVFoundation
import UIKit
import XCTest
@testable import Walnut

/// Hands-free voice mode with Walnut in the background or the phone locked: while its card shows,
/// it listens, sends and reads on, and only the person turns it off. The real engine, speaker, take and
/// controller, in a room made of numbers (`SilentRoom`): no audio hardware is touched.
///
/// Not shown here: that iOS keeps a locked phone's microphone open, a real call, real earphones.
@MainActor
final class VoiceModeGoesOnAwayTests: XCTestCase {
    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-goes-on-\(UUID().uuidString)", isDirectory: true)
        VoiceRecordingStore._testResetDrainGate()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        VoiceRecordingStore._testResetDrainGate()
        try await super.tearDown()
    }

    private func phone() -> SilentPhone { SilentPhone(store: VoiceRecordingStore(baseDir: tempDir)) }

    private func waitUntil(_ what: String, seconds: Double = 15, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func listen(_ p: SilentPhone) async {
        p.voice.begin()
        XCTAssertTrue(p.card.isShowing, "the microphone opens before its card shows")
        await waitUntil("listening") { p.voice.phase == .listening }
    }

    // MARK: - It goes on

    func testWithWalnutLeftItListensSendsReadsAndListensAgain() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(p.voice.phase, .listening, "leaving ended the take")
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("his words sent") { p.sent == ["turn on the lights"] }
        p.answer("The lights are on.")
        await waitUntil("the answer read") { p.room.voices == 1 }
        await waitUntil("listening again") { p.voice.phase == .listening }
        XCTAssertTrue(p.voice.goesOnAway)
    }

    func testTheCardOfAPermissionIsSaidWithWalnutLeft() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        await p.voice.announceWaitingOnYou(requestIDs: ["perm-1"])
        await waitUntil("said") { p.room.voices == 1 }
    }

    /// A card that comes while an answer is read is said after it.
    func testACardThatComesDuringAReadingIsSaidAfterIt() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        p.answer("The lights are on, and the heating is set to come on at seven.")
        await waitUntil("reading") { p.room.voices == 1 }
        await p.voice.announceWaitingOnYou(requestIDs: ["perm-1"])
        await waitUntil("said after it") { p.voice.speaker.reading?.id == "needs-answer-perm-1" }
        await waitUntil("listening") { p.voice.phase == .listening }
        XCTAssertFalse(p.voice.hasCardToSay)
    }

    /// With no card nothing says the microphone is open: it pauses as before, and says why.
    func testWithoutItsCardLeavingPausesItAndThePageSaysWhy() async {
        let p = phone()
        defer { p.end() }
        p.card.isAllowed = false
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.leave()
        await waitUntil("the microphone closed") { !p.duplex.isOn && p.recorder.state == .idle }
        p.comeBack()
        XCTAssertEqual(p.voice.notice, VoiceModeController.cardOffNote)
        await waitUntil("listening on return") { p.voice.phase == .listening }
    }

    // MARK: - Only the person turns it off

    func testTheCardTurnsItOffAndSwipedAwayToo() async {
        for swipes in [false, true] {
            let p = phone()
            await listen(p)
            var offs = 0
            VoiceOnAir.shared.on(.init(voice: p.voice, inside: [], working: false, needsAnswer: false) {
                offs += 1
                p.voice.shutDown()
            })
            p.leave()
            XCTAssertTrue(VoiceOnAir.shared.goesOnAway)
            if swipes { p.card.swipeAway() } else { VoiceOnAir.shared.turnOffAll(why: "test") }
            XCTAssertEqual(offs, 1)
            XCTAssertFalse(p.duplex.isOn, "the microphone is still open")
            XCTAssertFalse(p.card.isShowing, "the card still says it listens")
            XCTAssertFalse(VoiceOnAir.shared.goesOnAway)
            VoiceOnAir.shared.off(p.voice)
        }
    }

    /// Paused by him, the microphone closes with Walnut left, and an answer on its way is read first.
    func testPausedAndLeftTheMicrophoneCloses() async {
        for awaits in [false, true] {
            let p = phone()
            await listen(p)
            if awaits {
                p.room.talk(SilentRoom.words(seconds: 1.5))
                await waitUntil("sent") { p.sent.count == 1 }
            } else {
                p.voice.cancelTake()
            }
            p.voice.listensOnItsOwn = false
            p.leave()
            XCTAssertEqual(p.duplex.isOn, awaits)
            if awaits {
                p.answer("The lights are on.")
                await waitUntil("the answer read") { p.room.voices == 1 }
                await waitUntil("the microphone closed") { !p.duplex.isOn }
            }
            XCTAssertEqual(p.voice.status(working: false, needsAnswer: false), .paused)
            p.end()
        }
    }

    func testQuietMinutesDoNotPauseIt() async {
        let p = phone()
        defer { p.end() }
        p.voice.quietPauseSeconds = 0.5
        await listen(p)
        p.leave()
        await waitUntil("a quiet minute") { p.voice.isQuiet }
        try? await Task.sleep(for: .seconds(1.5))
        await waitUntil("it listens on") { p.voice.phase == .listening }
        XCTAssertFalse(p.voice.pausedByPerson)
        XCTAssertTrue(p.takes.isEmpty, "quiet went to the server")
        // A word that comes later is still heard.
        p.voice.quietPauseSeconds = 60
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("his words sent") { p.sent.count == 1 }
        XCTAssertFalse(p.voice.isQuiet)
    }

    /// Nobody sees the page: that his words did not go out is said, once, and it listens on.
    func testWordsThatDidNotGoOutAreSaidAndItListensOn() async {
        let p = phone()
        defer { p.end() }
        p.delivers = false
        await listen(p)
        p.leave()
        for n in 1...2 {
            p.room.talk(SilentRoom.words(seconds: 1.5))
            await waitUntil("take \(n) heard") { p.takes.count == n }
            await waitUntil("listening after \(n)") { p.voice.phase == .listening }
        }
        XCTAssertEqual(p.room.voices, 1, "said once in half a minute")
        XCTAssertEqual(p.voice.unsentText, "turn on the lights\nturn on the lights", "his words are gone")
    }

    // MARK: - The microphone taken, and other hardware

    func testACallStopsItAndItGoesOnAfterwards() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        p.call(.began)
        await waitUntil("stopped") { p.voice.status(working: false, needsAnswer: false) == .stopped }
        XCTAssertFalse(p.duplex.isOn)
        XCTAssertFalse(p.voice.goesOnAway)
        try? await Task.sleep(for: .milliseconds(400))
        p.call(.ended)
        await waitUntil("listening after the call") { p.voice.phase == .listening }
        XCTAssertEqual(p.voice.status(working: false, needsAnswer: false), .listening)
    }

    private static let long = "The boats are red. The lighthouse is made of folded paper. The flag is blue, and the sail is yellow. The harbour is quiet."

    private func pastTheFirstSentence(_ p: SilentPhone) async {
        await waitUntil("its second sentence") { (p.voice.speaker.reading?.spoken.location ?? 0) > "The boats are red. The".utf16.count }
    }

    /// A call in the middle of the reading: `written`, what the session has written so far; nil, all of it.
    private func calledWhileReading(written: String? = nil, inFront: Bool) async -> SilentPhone {
        let p = phone()
        await listen(p)
        if let written { p.writes(written) } else { p.answer(Self.long) }
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        if !inFront { p.leave() }
        await pastTheFirstSentence(p)
        p.call(.began)
        await waitUntil("stopped") { p.voice.status(working: false, needsAnswer: false) == .stopped }
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it read into the call")
        return p
    }

    func testAReadingACallStoppedGoesOnFromItsSentence() async {
        for inFront in [false, true] {
            let p = await calledWhileReading(inFront: inFront)
            defer { p.end() }
            let before = p.room.said.count
            p.call(.ended)
            await waitUntil("reading on") { p.room.said.count > before }
            let rest = p.room.said[before]
            XCTAssertTrue(rest != Self.long && Self.long.hasSuffix(rest), "it did not go on where it was: \(rest)")
            XCTAssertTrue(["The lighthouse", "The flag"].contains { rest.hasPrefix($0) }, "not from the start of a sentence: \(rest)")
            await waitUntil("listening again") { p.voice.phase == .listening }
            XCTAssertEqual(p.cuts, [], "the session was told of a cut nobody made")
            XCTAssertFalse(p.voice.pausedByPerson)
        }
    }

    /// The session writes on during the call: each sentence is read once.
    func testATurnBeingWrittenGoesOnAfterACall() async {
        let first = "The boats are red. The lighthouse is made of folded paper. "
        let p = await calledWhileReading(written: first, inFront: false)
        defer { p.end() }
        p.answer(first + "The flag is blue. The harbour is quiet.")
        p.call(.ended)
        await waitUntil("the last words") { p.room.said.contains { $0.contains("The harbour is quiet") } }
        await waitUntil("listening again") { p.voice.phase == .listening }
        let all = p.room.said.joined(separator: "|")
        for once in ["The boats are red", "The flag is blue", "The harbour is quiet"] {
            XCTAssertEqual(all.components(separatedBy: once).count - 1, 1, "\(once): \(all)")
        }
        XCTAssertEqual(p.cuts, [])
    }

    /// They had paused the microphone: the reading goes on after the call, and it stays paused.
    func testAReadingStoppedWhilePausedGoesOnAndStaysPaused() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.answer(Self.long)
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        p.voice.listensOnItsOwn = false
        await pastTheFirstSentence(p)
        p.call(.began)
        try? await Task.sleep(for: .milliseconds(300))
        let before = p.room.said.count
        p.call(.ended)
        await waitUntil("reading on") { p.room.said.count > before }
        await waitUntil("read to its end") { !p.voice.speaker.isSpeaking }
        XCTAssertTrue(p.voice.pausedByPerson, "the call's end opened the microphone they had paused")
    }

    /// Opened while the call goes on, the microphone is refused: it still goes on once the call ends.
    func testWalnutOpenedDuringACallKeepsItsWayBack() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        p.room.refuses = true
        p.call(.began)
        try? await Task.sleep(for: .milliseconds(300))
        p.comeBack()
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertNotNil(p.voice.duplex, "the engine was given up for a call")
        XCTAssertNotEqual(p.voice.phase, .listening)
        p.room.refuses = false
        p.call(.ended)
        await waitUntil("listening after the call") { p.voice.phase == .listening }
    }

    /// Earphones put in while he talks: one take, with what he said before and after.
    func testOtherHardwareKeepsTheTakeBeingSaid() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.leave()
        p.room.talk(SilentRoom.words(seconds: 3))
        await waitUntil("heard") { p.voice.takeHeardSpeech }
        p.duplex._hardwareChanges()
        XCTAssertTrue(p.duplex.isOn, "it was switched off for other hardware")
        await waitUntil("sent") { p.sent.count == 1 }
        XCTAssertEqual(p.takes.count, 1, "the change split what he said")
        XCTAssertGreaterThan(Double(p.takes[0].count) / 32_000, 2.5, "what he said after the change is missing")
    }

    func testOtherHardwareKeepsTheReading() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.answer("The lights are on, and the heating is set to come on at seven.")
        await waitUntil("reading") { p.room.voices == 1 }
        try? await Task.sleep(for: .seconds(1))
        let at = p.voice.speaker.reading?.spoken.location ?? 0
        p.duplex._hardwareChanges()
        XCTAssertTrue(p.voice.speaker.isSpeaking)
        await waitUntil("read to its end") { !p.voice.speaker.isSpeaking }
        XCTAssertGreaterThan(at, 0)
        XCTAssertEqual(p.voice.speaker.reading?.spoken.location, "The lights are on, and the heating is set to come on at seven.".utf16.count)
        await waitUntil("listening again") { p.voice.phase == .listening }
    }

    /// Taken out, the answer does not go on aloud.
    func testEarphonesTakenOutStopTheReadingAndItListens() async {
        let p = phone()
        defer { p.end() }
        await listen(p)
        p.answer("The lights are on, and the heating is set to come on at seven.")
        await waitUntil("reading") { p.room.voices == 1 }
        SilentRoom.earphones(out: true)
        XCTAssertFalse(p.voice.speaker.isSpeaking)
        await waitUntil("listening") { p.voice.phase == .listening }
    }

    // MARK: - What stays awake for it

    private final class Part: LifecycleSuspendable {
        var staysAwake = false
        var runs = true
        func suspendForBackground() { runs = false }
        func resumeForForeground() { runs = true }
    }

    func testOnlyWhatVoiceModeNeedsStaysAwake() {
        let hub = LifecycleHub(), page = Part(), board = Part()
        page.staysAwake = true
        hub.register(page)
        hub.register(board)
        hub.suspendAll()
        XCTAssertEqual([page.runs, board.runs], [true, false])
        page.staysAwake = false
        hub.voiceChanged()
        XCTAssertEqual([page.runs, board.runs], [false, false], "turned off, its page still runs")
        page.staysAwake = true
        hub.voiceChanged()
        XCTAssertEqual([page.runs, board.runs], [true, false], "after a call its page sleeps on")
        hub.resumeAll()
        hub.voiceChanged()
        XCTAssertEqual([page.runs, board.runs], [true, true])
    }

    /// The page's stores feed it, with no view drawn.
    func testAnAnswerReachesItWithNoViewDrawn() async {
        let p = phone()
        defer { p.end() }
        let session = ScriptedSSE.session(id: "goes-on-page")
        let transport = MockSessionSendTransport()
        let page = SessionConversationStore(session: session, transport: transport)
        await page.open()
        defer { page.close() }
        let link = VoicePageLink(voice: p.voice, store: page, lifecycle: SessionLifecycleController(sessionId: session.id))
        defer { link.stop() }
        await listen(p)
        p.leave()
        XCTAssertTrue(page.staysAwake)
        page.handle(SSEEvent(id: nil, event: "turn-start", data: "{}"))
        page.handle(SSEEvent(id: nil, event: "text-delta", data: #"{"delta":"The lights are on. The door is shut. "}"#))
        await waitUntil("read while it is written") { p.room.voices >= 1 }
        await waitUntil("the card says so") { p.card.said.contains(.speaking) }
    }
}
