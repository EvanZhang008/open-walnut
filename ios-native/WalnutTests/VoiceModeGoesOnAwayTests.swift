import AVFoundation
import UIKit
import XCTest
@testable import Walnut

/// Hands-free voice mode with Walnut left or the phone locked (the user, 2026-12-28): while its card shows,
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

    @MainActor
    private final class Card: VoiceCard {
        var isShowing = false
        var isAllowed = true
        var said: [VoicePanelStatus] = []
        var onGone: (() -> Void)?
        func show(_ status: VoicePanelStatus) {
            guard isAllowed else { return }
            isShowing = true
            said.append(status)
        }
        func end() { isShowing = false }
        func swipeAway() {
            isShowing = false
            onGone?()
        }
    }

    @MainActor
    private final class Phone {
        let room = SilentRoom()
        let duplex: VoiceDuplex
        let card = Card()
        let recorder: VoiceRecorder
        let center = NotificationCenter()
        var active = true
        var delivers = true
        var sent: [String] = []
        var takes: [Data] = []
        private(set) var voice: VoiceModeController!

        init(store: VoiceRecordingStore) {
            duplex = VoiceDuplex(standIn: room)
            recorder = VoiceRecorder(store: store)
            voice = VoiceModeController(
                sessionID: "goes-on", rows: [], recorder: recorder, handsFree: true,
                liveWords: VoiceLiveWords(draft: { _ in "" }), hearAhead: VoiceHearAhead { _ in nil },
                isAppActive: { [weak self] in self?.active ?? false }, notifications: center, duplex: duplex
            ) { [weak self] words in
                guard let self else { return false }
                if self.delivers { self.sent.append(words) }
                return self.delivers
            }
            voice.card = card
            recorder.uploadOverride = { [weak self] data in
                self?.takes.append(data)
                return "turn on the lights"
            }
        }

        func leave() {
            center.post(name: UIApplication.willResignActiveNotification, object: nil)
            active = false
        }

        func comeBack() {
            active = true
            center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        }

        func answer(_ text: String) {
            voice.observe(rows: [
                ChatMessage(id: "u1", role: "user", text: "turn on the lights", createdAt: "2026-12-28T10:00:00Z", kind: nil),
                ChatMessage(id: "a1", role: "assistant", text: text, createdAt: "2026-12-28T10:00:05Z", kind: nil),
            ], streaming: false)
        }

        /// As iOS says it; the recorder's own observers listen to the session only, and hear nothing.
        func call(_ type: AVAudioSession.InterruptionType) {
            NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                                            userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue])
        }

        func end() {
            voice.shutDown()
            duplex.stop()
        }
    }

    private func phone() -> Phone { Phone(store: VoiceRecordingStore(baseDir: tempDir)) }

    private func waitUntil(_ what: String, seconds: Double = 15, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func listen(_ p: Phone) async {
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
        NotificationCenter.default.post(
            name: AVAudioSession.routeChangeNotification, object: nil,
            userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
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
