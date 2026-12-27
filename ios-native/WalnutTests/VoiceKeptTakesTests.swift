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

    private func rig() -> Rig {
        let recorder = VoiceRecorder(store: store)
        let speaker = Speaker()
        var send: ((String) -> Bool)?
        let voice = VoiceModeController(
            sessionID: "kept", rows: [], recorder: recorder, speaker: speaker, handsFree: true,
            liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { true },
            notifications: NotificationCenter()
        ) { send?($0) ?? true }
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
        await waitUntil("the soft sound was read") { r.voice.detector.loudestDB >= -54 }
        // A slow machine must not make it a long take.
        r.voice.takeStartedAt = Date()
        await r.voice.micTapped()
        XCTExpectFailure("what he said is lost today; the fix follows")
        XCTAssertEqual(r.sent, ["Turn on the lights"])
    }

    /// In a very quiet room a soft voice is far over the room and still far under "speech".
    func testASoftVoiceInAQuietRoomIsKeptWhenAnAnswerBegins() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        await waitUntil("the room was read") { r.voice.detector.floorDB == -70 }
        r.mic.level = -58
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        r.voice.observe(rows: [answer], streaming: false)
        await waitUntil("the answer read") { r.speaker.ids == ["a1"] }
        XCTExpectFailure("what he said is lost today; the fix follows")
        XCTAssertEqual(store.pending().map(\.id), r.takes, "what he said as the answer began was deleted")
    }

    // MARK: - Cut off, closed, killed

    /// A call ends the take. Its words were transcribed and shown nowhere.
    func testTheWordsOfATakeACallCutOffAreShown() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await listening(r)
        r.voice.recorder._testSimulateInterruption()
        await waitUntil("the take transcribed") { r.voice.recorder.state == .idle && store.pending().isEmpty }
        XCTExpectFailure("what he said is lost today; the fix follows")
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
        XCTExpectFailure("what he said is lost today; the fix follows")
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
        XCTExpectFailure("what he said is lost today; the fix follows")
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
        XCTExpectFailure("what he said is lost today; the fix follows")
        XCTAssertEqual(r.voice.recorder.pendingCount, 1)
    }
}
