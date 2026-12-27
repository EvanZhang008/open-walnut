import UIKit
import XCTest
@testable import Walnut

/// Nothing the person says in voice mode is lost (the user, 2026-12-20: "my voice was lost too"):
/// what was not sent is kept, they are told, and it can be sent again. The microphone is a fake
/// whose loudness the test sets, so no sound is played or recorded.
@MainActor
final class VoiceKeptTakesTests: XCTestCase {
    private var tempDir: URL!
    private var store: VoiceRecordingStore!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("voice-kept-\(UUID().uuidString)", isDirectory: true)
        store = VoiceRecordingStore(baseDir: tempDir)
        VoiceRecordingStore._testResetDrainGate()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        VoiceRecordingStore._testResetDrainGate()
        try await super.tearDown()
    }

    // MARK: - Rig

    private final class LoudCapture: AudioCapture, AudioLevelSource {
        var currentTime: TimeInterval = 2
        var level: Float = -70
        func stop() {}
    }

    @MainActor
    private final class Speaker: VoiceSpeaker {
        private(set) var ids: [String] = []
        private(set) var isSpeaking = false
        var reading: VoiceReading?
        func speak(_ text: String, language: String, id: String) async {
            ids.append(id)
            isSpeaking = true
            reading = VoiceReading(id: id, text: text, spoken: NSRange(location: 0, length: 0))
        }
        func stop(handoff: Bool) { isSpeaking = false }
    }

    private final class Rig {
        let voice: VoiceModeController
        let speaker: Speaker
        var mics: [LoudCapture] = []
        var takes: [String] = []
        var sent: [String] = []
        /// What the engine hears in each take, then "Turn on the lights".
        var hears: [String] = []
        /// The sends that do not go through, by their words.
        var refused: Set<String> = []
        var mic: LoudCapture { mics.last! }
        init(voice: VoiceModeController, speaker: Speaker) {
            self.voice = voice
            self.speaker = speaker
        }
    }

    /// `onSend`: runs while the words are on their way.
    private func rig(handsFree: Bool = true, app: NotificationCenter = NotificationCenter(), onSend: @escaping () async -> Void = {}) -> Rig {
        let recorder = VoiceRecorder(store: store)
        let speaker = Speaker()
        var send: ((String) -> Bool)?
        let voice = VoiceModeController(
            sessionID: "kept", rows: [], recorder: recorder, speaker: speaker, handsFree: handsFree,
            liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { true },
            notifications: app
        ) { words in
            let sent = send?(words) ?? true
            await onSend()
            return sent
        }
        voice.pauseToSendSeconds = 0.4
        voice.quietPauseSeconds = 30
        let rig = Rig(voice: voice, speaker: speaker)
        send = { [weak rig] words in
            guard let rig, !rig.refused.contains(words) else { return false }
            rig.sent.append(words)
            return true
        }
        recorder.uploadOverride = { [weak rig] _ in
            guard let rig, !rig.hears.isEmpty else { return "Turn on the lights" }
            return rig.hears.removeFirst()
        }
        let store = self.store!
        voice.micOpener = { [weak rig, weak recorder] in
            guard let rig, let recorder else { return false }
            let id = UUID().uuidString
            let url = store.newRecordingURL(id: id)
            try? Data(repeating: 0, count: 4_000).write(to: url)
            let capture = LoudCapture()
            rig.mics.append(capture)
            rig.takes.append(id)
            recorder._testBeginTake(capture: capture, url: url, id: id)
            return true
        }
        return rig
    }

    private func waitUntil(_ what: String, seconds: Double = 5, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func listening(_ r: Rig) async {
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
    }

    /// Speech, then quiet: the take a person says and stops.
    private func say(_ r: Rig) async {
        r.mic.level = -20
        await waitUntil("speech heard") { r.voice.takeHeardSpeech }
        r.mic.level = -70
    }

    private let answer = ChatMessage(id: "a1", role: "assistant", text: "The worker is done.", createdAt: "2026-12-26T10:00:00Z", kind: nil)

    // MARK: - Too soft for the detector

    /// A soft "yes" and a tap within half a second: the take went before anyone looked at it.
    func testAShortSoftTakeIsHeardWhenHeTapsNotDeleted() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.mic.level = -54
        await waitUntil("the soft sound was read") { r.voice.detector.steadyLoudestDB >= -54 }
        // A slow machine must not make it a long take.
        r.voice.takeStartedAt = Date()
        await r.voice.micTapped()
        XCTAssertEqual(r.sent, ["Turn on the lights"])
    }

    /// In a very quiet room a soft voice is far over the room and still far under "speech".
    func testASoftVoiceInAQuietRoomIsKeptWhenAnAnswerBegins() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        await waitUntil("the room was read") { r.voice.detector.floorDB == -70 }
        r.mic.level = -58
        await waitUntil("the soft voice was read") { r.voice.detector.steadyLoudestDB == -58 }
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("the answer read") { r.speaker.ids == ["a1"] }
        XCTAssertEqual(store.pending().map(\.id), r.takes, "what he said as the answer began was deleted")
    }

    // MARK: - Cut off, closed, killed

    /// With a tap for each take, leaving Walnut left the microphone on behind other apps. The take
    /// ends there, and its words wait for his tap. Control Center over Walnut is not leaving it.
    func testLeavingWalnutEndsATakeHeOpenedWithATapAndKeepsItsWords() async {
        let app = NotificationCenter()
        let r = rig(handsFree: false, app: app)
        defer { r.voice.shutDown() }
        await r.voice.micTapped()
        XCTAssertEqual(r.voice.phase, .listening)
        app.post(name: UIApplication.willResignActiveNotification, object: nil)
        XCTAssertEqual(r.voice.phase, .listening, "a glance at Control Center ended his take")
        app.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        XCTAssertNotEqual(r.voice.recorder.state, .recording, "it records on behind other apps")
        await waitUntil("its words shown") { r.voice.unsentText == "Turn on the lights" }
        XCTAssertEqual(r.sent, [], "words went out without his tap")
    }

    /// He taps the mic and swipes home before it opened: it must not open behind the other app.
    func testLeavingWhileTheMicOpensLeavesNothingRecording() async {
        let app = NotificationCenter()
        let r = rig(handsFree: false, app: app)
        defer { r.voice.shutDown() }
        let open = r.voice.micOpener
        r.voice.micOpener = {
            app.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
            return await open?() ?? false
        }
        await r.voice.micTapped()
        XCTAssertEqual(r.mics.count, 1)
        XCTAssertNotEqual(r.voice.recorder.state, .recording, "it records behind other apps")
    }

    /// A call ends the take. Its words were transcribed and shown nowhere.
    func testTheWordsOfATakeACallCutOffAreShown() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.recorder._testSimulateInterruption()
        await waitUntil("the take transcribed") { r.voice.recorder.state == .idle && store.pending().isEmpty }
        XCTAssertEqual(r.voice.unsentText, "Turn on the lights")
        XCTAssertEqual(r.sent, [], "old words were sent on their own")
    }

    /// Words that did not go out stood there until the next ones went out, then were gone.
    func testWordsNotSentStayWhenTheNextOnesAreSent() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = ["The first thing", "The second thing"]
        r.refused = ["The first thing"]
        await listening(r)
        await say(r)
        await waitUntil("the first kept") { r.voice.unsentText == "The first thing" }
        await r.voice.micTapped()
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
        await say(r)
        await waitUntil("the second sent") { r.sent == ["The second thing"] }
        XCTAssertEqual(r.voice.unsentText, "The first thing")
    }

    /// And closing voice mode threw them away.
    func testWordsNotSentAreThereWhenVoiceModeOpensAgain() async {
        let r = rig()
        r.refused = ["Turn on the lights"]
        await listening(r)
        await say(r)
        await waitUntil("kept") { r.voice.unsentText == "Turn on the lights" }
        r.voice.shutDown()
        let again = rig()
        defer { again.voice.shutDown() }
        XCTAssertEqual(again.voice.unsentText, "Turn on the lights")
    }

    /// The app was killed while he talked: the file is there, and no row said so.
    func testATakeOpenWhenTheAppWasKilledIsOfferedAgain() async throws {
        let url = store.newRecordingURL(id: "killed")
        try Data(repeating: 0, count: 4_000).write(to: url)
        try store.preserveOrThrow(id: "killed", reason: "recording", createdAt: Date().addingTimeInterval(-3_600), surface: "voice:kept")
        let r = rig()
        defer { r.voice.shutDown() }
        await r.voice.recorder.recountPending()
        XCTAssertEqual(r.voice.recorder.pendingCount, 1)
    }

    // MARK: - He is told

    /// The engine finds no words: it listens on, and the take waits with why, also while it listens.
    func testNoWordsFoundIsSaidWhileItListensOn() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = [""]
        await listening(r)
        await say(r)
        await waitUntil("listening on") { r.voice.phase == .listening && r.mics.count == 2 }
        await waitUntil("the take offered") { r.voice.recorder.pendingCount == 1 }
        XCTAssertEqual(r.voice.keptNote, VoiceModeController.noWordsNote)
        XCTAssertEqual(
            VoiceNoticeCopy.pending(count: 1, why: r.voice.keptNote).full,
            "No words found in what you said. Recording saved."
        )
        XCTAssertEqual(r.sent, [])
    }

    /// Nothing louder than the room and no words: nobody spoke, so nothing is kept or said.
    func testATapInAQuietRoomKeepsAndSaysNothing() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = [""]
        await listening(r)
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        await r.voice.micTapped()
        XCTAssertTrue(r.voice.pausedByPerson)
        XCTAssertNil(r.voice.keptNote)
        XCTAssertEqual(store.pending().count, 0)
    }

    /// Retry while it listens: the take being recorded makes way, and what he says in it goes along.
    func testRetryWhileListeningSendsWhatWasKeptAndWhatHeWasSaying() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = ["", "The first thing", "The second thing"]
        r.voice.pauseToSendSeconds = 30
        await listening(r)
        r.mic.level = -20
        await waitUntil("speech heard") { r.voice.takeHeardSpeech }
        await r.voice.micTapped()
        await waitUntil("kept") { r.voice.keptNote != nil && r.voice.phase == .listening && r.mics.count == 2 }
        r.mic.level = -20
        await waitUntil("speech heard again") { r.voice.takeHeardSpeech }
        await r.voice.retryKept()
        XCTAssertEqual(r.sent, ["The first thing The second thing"])
        XCTAssertNil(r.voice.keptNote)
        XCTAssertTrue(r.voice.listensOnItsOwn, "after the answer it must listen again")
    }

    func testARetryThatHearsNothingStopsAndSaysWhy() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = ["", ""]
        await listening(r)
        await say(r)
        await waitUntil("kept, listening on") { r.voice.keptNote != nil && r.voice.phase == .listening && r.mics.count == 2 }
        await r.voice.retryKept()
        XCTAssertEqual(r.voice.phase, .ready)
        XCTAssertNotNil(r.voice.recorder.errorMessage)
        XCTAssertEqual(store.pending().map(\.id), [r.takes[0]], "the quiet take in progress was kept, or his was not")
    }

    // MARK: - Closing

    func testClosingWhileHeTalksKeepsIt() async {
        let r = rig()
        await listening(r)
        r.mic.level = -20
        await waitUntil("speech heard") { r.voice.takeHeardSpeech }
        r.voice.shutDown()
        XCTAssertEqual(store.pending().map(\.id), r.takes)
        XCTAssertEqual(r.sent, [])
    }

    /// Closed with nothing said: no row about a recording in the chat's box each time.
    func testClosingInAQuietRoomKeepsNothing() async {
        let r = rig()
        await listening(r)
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        r.voice.shutDown()
        XCTAssertEqual(store.pending().count, 0)
    }

    /// The first words of Talk to Walnut start a session: what waited on that page goes with them.
    func testWhatWaitedBeforeTheSessionBeganWaitsInTheSession() async throws {
        let r = rig()
        defer { r.voice.shutDown() }
        let url = store.newRecordingURL(id: "before")
        try Data(repeating: 0, count: 4_000).write(to: url)
        try store.preserveOrThrow(id: "before", reason: "transcribe-failed", surface: "voice:kept")
        r.voice.keepUnsent("The first thing")
        await r.voice.handOver(to: "started")
        XCTAssertEqual(store.pending().map(\.surface), ["voice:started"])
        XCTAssertEqual(store.unsentWords(surface: "voice:started"), "The first thing")
        XCTAssertNil(store.unsentWords(surface: "voice:kept"))
    }

    /// A tap that opened the take is no sound in it.
    func testClosingAfterATapInAQuietRoomKeepsNothing() async {
        let r = rig()
        await listening(r)
        await r.voice.micTapped()
        await waitUntil("paused") { r.voice.phase == .ready }
        await r.voice.micTapped()
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
        r.voice.shutDown()
        XCTAssertEqual(store.pending().count, 0)
    }

    /// Voice mode closes over a box: words not sent go in its draft, where he sees them.
    func testWordsNotSentGoInTheDraftOfTheBoxItClosesOver() async {
        let key = "voice-kept-\(UUID().uuidString)"
        defer { ComposerDrafts.shared.setDraft("", key: key) }
        ComposerDrafts.shared.setDraft("Before.", key: key)
        let r = rig()
        r.voice.closesInto = key
        r.voice.keepUnsent("The first thing")
        r.voice.shutDown()
        XCTAssertEqual(ComposerDrafts.shared.draft(key), "Before. The first thing")
        XCTAssertNil(store.unsentWords(surface: "voice:kept"), "they are kept twice")
    }

    /// Voice mode closed while a take a call cut off was still being heard.
    func testWordsHeardAfterItClosedAreKept() async {
        var r: Rig? = rig()
        let recorder = r!.voice.recorder
        await listening(r!)
        r!.voice.shutDown()
        r = nil
        recorder.onAutoStopText?("The first thing")
        XCTAssertEqual(store.unsentWords(surface: "voice:kept"), "The first thing")
    }

    /// Coming back to Walnut asks the engine again on its own; a second "no words" would take his
    /// Retry away.
    func testComingBackDoesNotSpendHisRetry() async throws {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = [""]
        await listening(r)
        r.mic.level = -20
        await waitUntil("speech heard") { r.voice.takeHeardSpeech }
        await r.voice.micTapped()
        let take = try XCTUnwrap(store.recording(id: r.takes[0]))
        XCTAssertEqual(take.lastErrorKind, .empty)
        XCTAssertFalse(r.voice.recorder.ownsForAutomaticDrain(take))
    }

    /// A drain must not end the state of a take being opened, and it listens again after one.
    func testItListensAgainAfterADrain() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.recorder.cancel()
        r.voice.stopMonitor()
        r.voice.recorder.onDrainEnded?()
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
    }

    /// Talk to Walnut: the first words did not go out, Send again starts the session. They are sent,
    /// so the session must not offer them again.
    func testWordsThatStartedTheSessionDoNotWaitInIt() async {
        var r: Rig!
        let store = self.store!
        r = rig(onSend: { await r.voice.handOver(to: "started") })
        defer { r.voice.shutDown() }
        r.voice.keepUnsent("The first thing")
        await r.voice.retryUnsent()
        XCTAssertEqual(r.sent, ["The first thing"])
        XCTAssertNil(store.unsentWords(surface: "voice:started"))
        XCTAssertNil(store.unsentWords(surface: "voice:kept"))
    }

    /// Killed while the words are on their way: a page that keeps no copy finds them next time.
    func testWordsOnTheirWayAreSavedUntilTheyAreSent() async {
        var r: Rig!
        var during: String?
        let store = self.store!
        r = rig(onSend: { during = store.unsentWords(surface: "voice:kept") })
        defer { r.voice.shutDown() }
        r.voice.savesSends = true
        await listening(r)
        await say(r)
        await waitUntil("sent") { r.sent == ["Turn on the lights"] && r.voice.sending == nil }
        XCTAssertEqual(during, "Turn on the lights")
        XCTAssertNil(store.unsentWords(surface: "voice:kept"))
    }

    // MARK: - Where the voice was stopped

    func testAnAnswerReadAgainAndCutAgainShowsWhereItStoppedNow() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("read") { r.voice.phase == .speaking }
        r.speaker.reading?.spoken = NSRange(location: 4, length: 6)
        r.voice.stopSpeaking()
        await r.voice.replay()
        r.speaker.reading?.spoken = NSRange(location: 11, length: 2)
        r.voice.stopSpeaking()
        XCTAssertEqual(r.voice.stoppedReading?.spoken, NSRange(location: 11, length: 2))
    }

    /// The line stays where it was cut, through what he says then; it goes when he talks once more.
    func testTheLineHeCutStaysThroughWhatHeSaysThenAndGoesWhenHeTalksOnceMore() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.hears = ["", "", ""]
        await listening(r)
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("read") { r.voice.phase == .speaking }
        r.speaker.reading?.spoken = NSRange(location: 4, length: 6)
        let cut = r.speaker.reading
        await r.voice.micTapped()
        await waitUntil("listening") { r.voice.phase == .listening && r.mics.count == 2 }
        XCTAssertEqual(r.voice.stoppedReading, cut)
        await say(r)
        await waitUntil("listening on") { r.voice.phase == .listening && r.mics.count == 3 }
        XCTAssertEqual(r.voice.stoppedReading, cut, "it went while he said what he cut it for")
        await say(r)
        XCTAssertNil(r.voice.stoppedReading)
    }

    /// "Stop." over the reading stops it and is no message. It was his one word at the cut, so the
    /// line goes with the next thing he says.
    func testAStopAloneOverTheReadingIsNotSentAndTheLineGoesWithHisNextWords() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.stopsOnAPhrase = { true }
        r.hears = ["Stop.", "Start with the logs"]
        await listening(r)
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("read") { r.voice.phase == .speaking }
        r.speaker.reading?.spoken = NSRange(location: 4, length: 6)
        let cut = r.speaker.reading
        r.voice.bargeIn()
        await waitUntil("listening on after the stop") { r.voice.phase == .listening && r.mics.count == 3 }
        XCTAssertEqual(r.sent, [], "the stop went to the session")
        XCTAssertEqual(r.voice.stoppedReading, cut)
        await say(r)
        XCTAssertNil(r.voice.stoppedReading, "the line stayed through the next thing he said")
        await waitUntil("his next words sent") { r.sent == ["Start with the logs"] }
    }

    /// A sentence with a stop in it is a sentence, and "stop" with no voice to stop is a message.
    func testOtherStopsAreStillSent() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.stopsOnAPhrase = { true }
        r.hears = ["Stop."]
        await listening(r)
        await say(r)
        await waitUntil("sent") { r.sent == ["Stop."] }
        for words in ["Stop the server first.", "Don't stop.", "Top.", ""] { XCTAssertFalse(StopPhrase.matches(words), words) }
        for words in ["Stop.", "Hold on!", "That's enough.", "\u{505c}\u{4e00}\u{4e0b}\u{3002}"] { XCTAssertTrue(StopPhrase.matches(words), words) }
    }

    func testTheNextReadingTakesTheLinesPlace() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("read") { r.voice.phase == .speaking }
        r.speaker.reading?.spoken = NSRange(location: 4, length: 6)
        r.voice.stopSpeaking()
        XCTAssertNotNil(r.voice.stoppedReading)
        await r.voice.replay()
        XCTAssertNil(r.voice.stoppedReading)
    }

    func testAReadingCutBeforeItsFirstWordLeavesNoLine() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("read") { r.voice.phase == .speaking }
        r.voice.stopSpeaking()
        XCTAssertNil(r.voice.stoppedReading)
    }
}
