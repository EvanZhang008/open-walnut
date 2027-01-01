import UIKit
import XCTest
@testable import Walnut

/// Voice mode keeps the pace of a live conversation: the answer is read from its first
/// sentence while the session still writes it, the person can cut in and the session
/// hears where, and a tap never throws their words away.
@MainActor
final class VoiceModeStreamingTests: XCTestCase {
    private var tempDir: URL!
    private var store: VoiceRecordingStore!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("voice-streaming-tests-\(UUID().uuidString)", isDirectory: true)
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

    /// Notes each piece; "reads" until the test ends the reading. The word being said is
    /// the first piece's last word until the test moves it.
    @MainActor
    private final class Speaker: VoiceSpeaker {
        private(set) var said: [String] = []
        private(set) var ids: [String] = []
        private(set) var speakingID: String?
        var reading: VoiceReading?
        var isSpeaking: Bool { speakingID != nil }
        func speak(_ text: String, language: String, id: String) async {
            said.append(text)
            ids.append(id)
            speakingID = id
            reading = VoiceReading(id: id, text: text, spoken: NSRange(location: 0, length: 0))
        }
        func enqueue(_ text: String, language: String, id: String) async {
            guard reading?.id == id else { return await speak(text, language: language, id: id) }
            said.append(text)
            ids.append(id)
            speakingID = id
            reading?.text += "\n" + text
        }
        func stop(handoff: Bool) { speakingID = nil }
        /// The voice reached the end of `heard` characters.
        func reach(_ heard: Int) {
            reading?.spoken = NSRange(location: max(0, heard - 1), length: 1)
        }
        func finish() {
            if let text = reading?.text { reading?.spoken = NSRange(location: (text as NSString).length, length: 0) }
            speakingID = nil
        }
    }

    private final class Rig {
        let voice: VoiceModeController
        let speaker: Speaker
        var mics: [LoudCapture] = []
        var sent: [String] = []
        var cuts: [String] = []
        var words = "Turn on the lights"
        var transcriptions = 0
        var takeURLs: [URL] = []
        var active = true
        var mic: LoudCapture { mics.last! }
        init(voice: VoiceModeController, speaker: Speaker) {
            self.voice = voice
            self.speaker = speaker
        }
    }

    private func row(_ id: String, _ role: String, _ text: String) -> ChatMessage {
        ChatMessage(id: id, role: role, text: text, createdAt: "2026-12-20T05:00:00Z", kind: nil)
    }

    private func rig(rows: [ChatMessage] = [], streamingNow: Bool = false) -> Rig {
        let recorder = VoiceRecorder(store: store)
        let speaker = Speaker()
        var sentBox: ((String) -> Void)?
        var cutBox: ((String) -> Void)?
        var activeBox: (() -> Bool)?
        let voice = VoiceModeController(
            sessionID: "streaming", rows: rows, recorder: recorder, speaker: speaker, handsFree: true,
            liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { activeBox?() ?? true },
            notifications: NotificationCenter(),
            streamingNow: streamingNow,
            reportCut: { heard, _ in cutBox?(heard) }
        ) { text in
            sentBox?(text)
            return true
        }
        voice.pauseToSendSeconds = 0.4
        voice.quietPauseSeconds = 5
        let rig = Rig(voice: voice, speaker: speaker)
        sentBox = { [weak rig] in rig?.sent.append($0) }
        cutBox = { [weak rig] in rig?.cuts.append($0) }
        activeBox = { [weak rig] in rig?.active ?? true }
        recorder.uploadOverride = { [weak rig] _ in
            rig?.transcriptions += 1
            return rig?.words ?? ""
        }
        let store = self.store!
        voice.micOpener = { [weak rig, weak recorder] in
            guard let rig, let recorder else { return false }
            let id = UUID().uuidString
            let url = store.newRecordingURL(id: id)
            try? Data(repeating: 0, count: 4_000).write(to: url)
            let capture = LoudCapture()
            rig.mics.append(capture)
            rig.takeURLs.append(url)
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

    private func say(_ rig: Rig) async {
        rig.mic.level = -20
        try? await Task.sleep(for: .milliseconds(500))
        // A stall of the main thread can leave the half second too few readings to be speech, and
        // a take nothing was heard in is never sent: loud until the take heard it.
        await waitUntil("speech heard") { rig.voice.takeHeardSpeech }
        rig.mic.level = -70
    }

    /// Voice mode on, the person said something, and it went out.
    private func sentOnce(_ r: Rig) async {
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await say(r)
        await waitUntil("sent") { r.sent == ["Turn on the lights"] }
    }

    private let asked = ChatMessage(id: "u1", role: "user", text: "Turn on the lights", createdAt: "2026-12-20T05:00:01Z", kind: nil)

    // MARK: - Reading as it is written

    func testTheFirstSentenceIsReadWhileTheAnswerIsStillWritten() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Sure. I am turning")
        await waitUntil("the first sentence read") { r.speaker.said == ["Sure."] }
        XCTAssertEqual(r.voice.phase, .speaking)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Sure. I am turning them on. Done")
        await waitUntil("the next sentence read") { r.speaker.said == ["Sure.", "I am turning them on."] }
        // The turn ends: the live text is gone, its provisional row holds the words.
        let provisional = row("provisional-reply-1", "assistant", "Sure. I am turning them on. Done")
        r.voice.observe(rows: [asked, provisional], streaming: false)
        await waitUntil("the rest read") { r.speaker.said == ["Sure.", "I am turning them on.", "Done."] }
        XCTAssertEqual(Set(r.speaker.ids).count, 1, "one answer is one reading")
        // The canonical row lands: never read again.
        r.voice.observe(rows: [asked, row("a1", "assistant", "Sure. I am turning them on. Done")], streaming: false)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said.count, 3, "the turn's row was read a second time")
        XCTAssertEqual(r.voice.lastAnswer?.id, "a1", "Replay reads the canonical row")
    }

    func testTheMicWaitsForTheTurnToEndEvenWhenTheVoiceCatchesUp() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Checking now. ")
        await waitUntil("read") { r.speaker.said == ["Checking now."] }
        r.speaker.finish()
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(r.mics.count, 1, "the mic opened while the session was still writing")
        r.voice.observe(rows: [asked], streaming: true, liveText: "Checking now. All good. ")
        await waitUntil("more read") { r.speaker.said == ["Checking now.", "All good."] }
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "Checking now. All good.")], streaming: false)
        r.speaker.finish()
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
    }

    func testAnAnswerThatCameAllAtOnceIsReadWholeAsBefore() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true)
        r.voice.observe(rows: [asked, row("a1", "assistant", "The lights are on.")], streaming: false)
        await waitUntil("read") { r.speaker.ids == ["a1"] }
    }

    // MARK: - Cutting in

    func testATapOverTheReadingTellsTheSessionWhatWasHeardAndReadsNoMore() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "First point here. Second point")
        await waitUntil("read") { r.speaker.said == ["First point here."] }
        r.speaker.reach(5)
        await r.voice.micTapped()
        XCTAssertEqual(r.voice.phase, .listening, "the tap listens")
        // The session goes on writing: none of it is read over the person.
        r.voice.observe(rows: [asked], streaming: true, liveText: "First point here. Second point here. Third. ")
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "First point here. Second point here. Third.")], streaming: false)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, ["First point here."])
        XCTAssertEqual(r.cuts, [], "the session was told before they said anything")
        r.words = "And the third"
        await say(r)
        await waitUntil("sent") { r.sent.last == "And the third" }
        XCTAssertEqual(r.cuts, ["First"])
    }

    func testStopOverTheReadingTellsTheSessionToo() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "One. Two. ")
        await waitUntil("read") { r.speaker.said == ["One. Two."] }
        r.speaker.reach(4)
        r.voice.stopSpeaking()
        await waitUntil("the cut reported") { r.cuts == ["One."] }
    }

    func testAReadingThatRanToItsEndIsNoCut() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: false)
        r.voice.observe(rows: [asked, row("a1", "assistant", "All done.")], streaming: false)
        await waitUntil("read") { r.speaker.ids == ["a1"] }
        r.speaker.finish()
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
        await r.voice.micTapped()
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(r.cuts, [], "nothing was cut short")
    }

    // MARK: - A tap never throws words away (2026-12-20)

    /// The person talked, the detector heard none of it (the key showed "pause"), and the
    /// tap that paused deleted the take. Now a tap on a take that ran a moment goes to the
    /// engine: words are sent.
    func testATapOnATakeTheDetectorMissedSendsItsWords() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        // Talking too softly for the detector.
        r.mic.level = -60
        try? await Task.sleep(for: .milliseconds(1200))
        XCTAssertFalse(r.voice.takeHeardSpeech, "the rig should miss the voice")
        await r.voice.micTapped()
        await waitUntil("sent") { r.sent == ["Turn on the lights"] }
    }

    func testATapOnATakeWithNoWordsAtAllPauses() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.words = ""
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        await r.voice.micTapped()
        await waitUntil("paused") { r.voice.pausedByPerson && r.voice.phase == .ready }
        XCTAssertEqual(r.transcriptions, 1, "the engine was asked, not the detector")
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(r.mics.count, 1, "the tap meant pause: it must not listen again")
        XCTAssertEqual(r.sent, [])
    }

    func testATapAtOnceDeletesTheEmptyTake() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await r.voice.micTapped()
        await waitUntil("paused") { r.voice.pausedByPerson && r.voice.phase == .ready }
        XCTAssertEqual(r.transcriptions, 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: r.takeURLs[0].path), "a take of nothing is not kept")
    }

    func testCancelStillThrowsTheTakeAway() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        r.voice.cancelTake()
        await waitUntil("idle") { r.voice.phase == .ready }
        XCTAssertFalse(FileManager.default.fileExists(atPath: r.takeURLs[0].path), "Cancel deletes the take")
        XCTAssertEqual(r.transcriptions, 0)
        XCTAssertEqual(store.pending().count, 0)
        XCTAssertEqual(r.sent, [])
    }

    /// The case of 2026-12-20 without a tap: the detector missed a minute of soft talking.
    /// The take is kept with Retry, never sent on its own.
    func testAQuietMinuteNearSpeechKeepsTheTake() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.quietPauseSeconds = 1
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        r.mic.level = -54
        await waitUntil("the next take") { r.takeURLs.count == 2 }
        let id = r.takeURLs[0].deletingPathExtension().lastPathComponent
        XCTAssertTrue(store.pending().contains { $0.id == id }, "the soft take is kept, with Retry")
        XCTAssertFalse(r.voice.pausedByPerson)
        XCTAssertEqual(r.sent, [], "nothing is sent on its own")
    }

    /// Retry sends at once in voice mode, so it never picks up a take of another box.
    func testRetryTakesOnlyWhatWasSaidToThisConversation() async throws {
        let r = rig()
        defer { r.voice.shutDown() }
        let url = store.newRecordingURL(id: "letter")
        try Data([1, 2, 3]).write(to: url)
        try store.preserveOrThrow(id: "letter", reason: "transcribe-failed", surface: "inbox.letter")
        let words = await r.voice.recorder.retryPending()
        XCTAssertNil(words, "a letter's dictation would go out as a message here")
        XCTAssertEqual(r.transcriptions, 0)
        XCTAssertEqual(store.pending().map(\.id), ["letter"])
    }

    func testAQuietMinuteOfSilenceKeepsNothing() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.quietPauseSeconds = 1
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await waitUntil("the next take") { r.takeURLs.count == 2 }
        XCTAssertFalse(FileManager.default.fileExists(atPath: r.takeURLs[0].path))
    }

    func testATakeThatGivesWayToAnAnswerIsKept() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        // Soft talking the detector misses, near speech level.
        r.mic.level = -54
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        // A turn nobody on the phone started (a woken agent) answers.
        r.voice.observe(rows: [row("a1", "assistant", "The worker is done.")], streaming: false)
        await waitUntil("read") { r.speaker.ids == ["a1"] }
        XCTAssertTrue(FileManager.default.fileExists(atPath: r.takeURLs[0].path), "the take was deleted")
        XCTAssertEqual(store.pending().count, 1, "the take is kept, with Retry")
    }

    func testASilentTakeThatGivesWayIsNotKept() async {
        let r = rig()
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("listening") { r.voice.phase == .listening }
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        r.voice.observe(rows: [row("a1", "assistant", "The worker is done.")], streaming: false)
        await waitUntil("read") { r.speaker.ids == ["a1"] }
        XCTAssertEqual(store.pending().count, 0, "a take of a silent room was kept with Retry")
        XCTAssertFalse(FileManager.default.fileExists(atPath: r.takeURLs[0].path))
    }

    /// The person tapped to talk before the answer had a sentence to read: their take is
    /// theirs, and the answer waits (held for Replay), however softly they talk.
    func testATakeThePersonOpenedNeverGivesWayToTheTurn() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Let me", turnEnds: 0)
        await r.voice.micTapped()
        await waitUntil("listening") { r.voice.phase == .listening && r.mics.count == 2 }
        r.mic.level = -60
        r.voice.observe(rows: [asked], streaming: true, liveText: "Let me check that. ", turnEnds: 0)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, [], "the answer was read over the person")
        XCTAssertEqual(r.voice.phase, .listening, "the person's take gave way")
        r.words = "Also the second one"
        // A tap at once deletes the take; this one has run a moment.
        await waitUntil("the take ran a moment") { r.voice.takeRanAMoment }
        await r.voice.micTapped()
        await waitUntil("sent") { r.sent == ["Turn on the lights", "Also the second one"] }
    }

    // MARK: - One turn, whatever the page does meanwhile

    func testAPauseInTheBackgroundDoesNotReadTheTurnAgain() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "First. Second", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["First."] }
        r.speaker.finish()
        // Walnut goes to the background: the page stops streaming, no turn end is counted.
        r.active = false
        r.voice.observe(rows: [asked], streaming: false, liveText: "First. Second", turnEnds: 0)
        r.active = true
        r.voice.appBecameActive()
        r.voice.observe(rows: [asked], streaming: true, liveText: "First. Second. Third. ", turnEnds: 0)
        await waitUntil("the rest read") { r.speaker.said == ["First.", "Second. Third."] }
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "First. Second. Third.")],
                        streaming: false, turnEnds: 1)
        r.voice.observe(rows: [asked, row("a1", "assistant", "First. Second. Third.")], streaming: false, turnEnds: 1)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, ["First.", "Second. Third."], "a sentence was read twice")
    }

    func testATurnThatEndedWhileAwayIsFinishedFromItsRows() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "First. Second", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["First."] }
        r.speaker.finish()
        r.active = false
        r.voice.observe(rows: [asked], streaming: false, liveText: "First. Second", turnEnds: 0)
        // Back: the page read the finished turn, no end was counted on it.
        r.active = true
        r.voice.observe(rows: [asked, row("a1", "assistant", "First. Second, and done.")], streaming: false, turnEnds: 0)
        await waitUntil("the rest read") { r.speaker.said == ["First.", "Second, and done."] }
    }

    func testAnotherTurnsAnswerAfterAReadTurnIsReadToo() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Checking now. ", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["Checking now."] }
        r.speaker.finish()
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "Checking now.")], streaming: false, turnEnds: 1)
        let a1 = row("a1", "assistant", "Checking now.")
        r.voice.observe(rows: [asked, a1], streaming: false, turnEnds: 1)
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
        // A woken turn's answer lands, never streamed on this page.
        r.voice.observe(rows: [asked, a1, row("a2", "assistant", "The worker finished the docs.")],
                        streaming: false, turnEnds: 1)
        await waitUntil("the woken answer read") { r.speaker.ids.last == "a2" }
    }

    func testAfterACutTheCutAnswerIsNotReadAgainButTheNextOneIs() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "First point here. Second")
        await waitUntil("read") { r.speaker.said == ["First point here."] }
        r.speaker.reach(5)
        await r.voice.micTapped()
        await waitUntil("listening") { r.voice.phase == .listening }
        r.words = "What about the second"
        await say(r)
        await waitUntil("sent") { r.sent.count == 2 }
        // The cut turn writes on and ends; its rows land.
        r.voice.observe(rows: [asked], streaming: true, liveText: "First point here. Second point. ")
        let a1 = row("a1", "assistant", "First point here. Second point.")
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "First point here. Second point.")], streaming: false)
        r.voice.observe(rows: [asked, a1], streaming: false)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, ["First point here."], "the cut answer was read again")
        // The answer to the new words is read.
        let asked2 = ChatMessage(id: "u2", role: "user", text: "What about the second", createdAt: "2026-12-20T05:00:09Z", kind: nil)
        r.voice.observe(rows: [asked, a1, asked2, row("a2", "assistant", "The second is done.")], streaming: false)
        await waitUntil("the new answer read") { r.speaker.ids.last == "a2" }
    }

    func testStopWhileTheTurnIsWrittenListensAtOnce() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "One. Two", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["One."] }
        r.voice.stopSpeaking()
        await waitUntil("listening") { r.voice.phase == .listening && r.mics.count == 2 }
        await waitUntil("the cut reported") { r.cuts.count == 1 }
        r.voice.observe(rows: [asked], streaming: true, liveText: "One. Two. Three. ", turnEnds: 0)
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "One. Two. Three.")], streaming: false, turnEnds: 1)
        r.voice.observe(rows: [asked, row("a1", "assistant", "One. Two. Three.")], streaming: false, turnEnds: 1)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, ["One."], "the cut answer was read on")
        XCTAssertEqual(r.voice.phase, .listening, "the take gave way to the cut answer's rows")
        // A second tap of the mic sends; it reports no cut again.
        await r.voice.micTapped()
        XCTAssertEqual(r.cuts.count, 1)
    }

    /// "Stop." (or nothing at all) said over an answer still being written: it listens on at once,
    /// not only when that answer is done; nothing is sent and nothing more of it is read.
    func testAStopAloneWhileTheTurnIsWrittenListensOnAtOnce() async {
        for heard in ["Stop.", ""] {
            let r = rig()
            defer { r.voice.shutDown() }
            r.voice.stopsOnAPhrase = { true }
            await sentOnce(r)
            r.voice.observe(rows: [asked], streaming: true, liveText: "One. Two", turnEnds: 0)
            await waitUntil("read") { r.speaker.said == ["One."] }
            r.words = heard
            r.voice.bargeIn()
            await waitUntil("listening on after \"\(heard)\"") { r.voice.phase == .listening && r.mics.count == 3 }
            r.voice.observe(rows: [asked], streaming: true, liveText: "One. Two. Three. ", turnEnds: 0)
            r.voice.observe(rows: [asked, row("a1", "assistant", "One. Two. Three.")], streaming: false, turnEnds: 1)
            XCTAssertEqual(r.sent, ["Turn on the lights"])
            XCTAssertEqual(r.speaker.said, ["One."], "the cut answer was read on")
            XCTAssertEqual(r.voice.phase, .listening)
        }
    }

    func testAMultiParagraphTurnCutInItsFirstPartIsNotReadOnWhenItsRowsLand() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Looking at the file now. It has two parts", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["Looking at the file now."] }
        r.voice.stopSpeaking()
        // A tool ran; the live text goes on with a second paragraph.
        let live = "Looking at the file now. It has two parts.\n\nThe second part is the config loader."
        r.voice.observe(rows: [asked], streaming: true, liveText: live, turnEnds: 0)
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", live)], streaming: false, turnEnds: 1)
        // The canonical rows: two answers with a tool call between them.
        let rows = [asked, row("a1", "assistant", "Looking at the file now. It has two parts."),
                    ChatMessage(id: "t1", role: "assistant", text: "Read config.swift", createdAt: "2026-12-20T05:00:02Z", kind: .tool),
                    row("a2", "assistant", "The second part is the config loader.")]
        r.voice.observe(rows: rows, streaming: false, turnEnds: 1)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(r.speaker.said, ["Looking at the file now."], "the cut turn's second part was read")
    }

    func testCuttingTheCardLineDoesNotCutTheAnswer() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Let me check the file", turnEnds: 0)
        await r.voice.announceWaitingOnYou(requestIDs: ["perm-1"])
        await waitUntil("the card line said") { r.speaker.ids.last == "needs-answer-perm-1" }
        r.voice.stopSpeaking()
        XCTAssertEqual(r.cuts, [], "the card line is Walnut's, not the answer")
        r.voice.observe(rows: [asked], streaming: true, liveText: "Let me check the file. It is fine. ", turnEnds: 0)
        // Both sentences came at once: one piece.
        await waitUntil("the answer read") { r.speaker.said.last?.hasSuffix("It is fine.") == true }
    }

    func testWithHandsFreeOffNothingIsReadAsItIsWrittenAndNoCutIsReported() async {
        let recorder = VoiceRecorder(store: store)
        let speaker = Speaker()
        var cuts: [String] = []
        let voice = VoiceModeController(
            sessionID: "tap-mode", rows: [], recorder: recorder, speaker: speaker, handsFree: false,
            liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { true },
            notifications: NotificationCenter(), reportCut: { heard, _ in cuts.append(heard) }
        ) { _ in true }
        defer { voice.shutDown() }
        voice.observe(rows: [], streaming: true, liveText: "First. Second. ", turnEnds: 0)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(speaker.said, [], "the tap mode read an answer as it was written")
        voice.observe(rows: [row("a1", "assistant", "First. Second.")], streaming: false, turnEnds: 1)
        await waitUntil("read whole") { speaker.ids == ["a1"] }
        voice.stopSpeaking()
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(cuts, [])
    }

    func testVoiceModeOpenedMidTurnSkipsWhatWasShownOnly() async {
        let r = rig(streamingNow: true)
        defer { r.voice.shutDown() }
        r.voice.observe(rows: [], streaming: true, liveText: "Shown before. Half")
        r.voice.observe(rows: [], streaming: true, liveText: "Shown before. Half done. ")
        await waitUntil("read") { r.speaker.said == ["Half done."] }
    }

    /// The chat knows a row it read by the row's opening, also when voice mode came on in its middle; the
    /// lines after it take no place in what is kept.
    func testARowReadAloudIsNotedOnceByItsOpening() async {
        let r = rig(streamingNow: true)
        defer { r.voice.shutDown() }
        let shown = "Not heard at all.\n\nOpening of the row. Half"
        r.voice.observe(rows: [], streaming: true, liveText: shown)
        r.voice.partClosed("Not heard at all.")
        r.voice.observe(rows: [], streaming: true, liveText: shown + " done.\n\nQuite another line. ")
        await waitUntil("read") { r.speaker.said == ["Half done.", "Quite another line."] }
        let noted = ReadAloudRows.shared.openings(in: "streaming")
        func has(_ row: String) -> Bool { ReadAloudRows.holds(self.row("x", "assistant", row), noted) }
        XCTAssertTrue(has("Opening of the row. Half done."))
        for other in ["Not heard at all.", "Half done.", "Quite another line."] { XCTAssertFalse(has(other), other) }
    }

    /// Its last sentence goes to the voice with the next row's first one.
    func testAShortRowIsNotedUpToItsEnd() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        let short = "\u{6211}\u{5148}\u{770B}\u{65E5}\u{5FD7}\u{3002}", next = "\u{78C1}\u{76D8}\u{6EE1}\u{4E86}\u{3002}\u{8981}\u{6E05}\u{7406}\u{3002}"
        r.voice.observe(rows: [asked], streaming: true, liveText: short)
        r.voice.partClosed(short)
        r.voice.observe(rows: [asked], streaming: true, liveText: short + "\n\n" + next + "\u{597D}")
        await waitUntil("read") { r.speaker.said.count == 2 }
        let noted = ReadAloudRows.shared.openings(in: "streaming")
        XCTAssertTrue(ReadAloudRows.holds(row("x", "assistant", short), noted), "\(noted)")
        XCTAssertTrue(ReadAloudRows.holds(row("x", "assistant", next), noted), "\(noted)")
    }

    func testVoiceModeOpenedAfterATurnEndedReadsTheNextTurnWhole() async {
        let r = rig(streamingNow: true)
        defer { r.voice.shutDown() }
        r.voice.observe(rows: [], streaming: false)
        r.voice.observe(rows: [], streaming: true, liveText: "Hello there. ")
        await waitUntil("read") { r.speaker.said == ["Hello there."] }
    }

    // MARK: - Round 3

    /// Words sent while a turn was written: the text the page writes below them is the
    /// answer to them, and is read.
    func testAnAnswerWrittenBelowWordsSentMidTurnIsRead() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Checking the logs. Still", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["Checking the logs."] }
        await r.voice.micTapped()
        await waitUntil("listening") { r.voice.phase == .listening && r.mics.count == 2 }
        r.words = "Look at the server too"
        await say(r)
        await waitUntil("sent") { r.sent.count == 2 }
        let asked2 = ChatMessage(id: "u2", role: "user", text: "Look at the server too", createdAt: "2026-12-20T05:00:09Z", kind: nil)
        r.voice.observe(rows: [asked, asked2], streaming: true, liveText: "On the server, the disk is full. ", turnEnds: 0)
        await waitUntil("the answer to the new words read") { r.speaker.said.last == "On the server, the disk is full." }
        XCTAssertEqual(r.speaker.said.filter { $0.contains("Checking") }.count, 1, "the cut part was read again")
    }

    /// A part the page moves into a row when a tool call begins is said to its end before
    /// the next part is read.
    func testAPartMovedIntoARowIsSaidToItsEnd() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Starting. Done with step one.", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["Starting."] }
        r.voice.observe(rows: [asked, row("run-1", "assistant", "Starting. Done with step one.")],
                        streaming: true, liveText: "Now step two. ", turnEnds: 0)
        await waitUntil("both parts read") { r.speaker.said == ["Starting.", "Done with step one.", "Now step two."] }
    }

    /// An answer that is only a page, after a first sentence and a tool call: the words in it are said after
    /// that sentence, not over it, and once.
    func testAPageAfterAFirstSentenceIsReadAfterIt() async {
        let page = "<div class=\"card\">\n<b>The ferry leaves at nine</b>\n</div>"
        let first = row("run-1", "assistant", "Let me look that up.")
        for counted in [true, false] {
            let r = rig()
            defer { r.voice.shutDown() }
            await sentOnce(r)
            r.voice.observe(rows: [asked], streaming: true, liveText: "Let me look that up. ", turnEnds: 0)
            await waitUntil("read") { r.speaker.said == ["Let me look that up."] }
            if counted {
                r.voice.observe(rows: [asked, first], streaming: true, liveText: page, turnEnds: 0)
                r.voice.observe(rows: [asked, first, row("provisional-reply-1", "assistant", page)], streaming: false, turnEnds: 1)
            }
            r.voice.observe(rows: [asked, first, row("a1", "assistant", page)], streaming: false, turnEnds: counted ? 1 : 0)
            await waitUntil("the page read") { r.speaker.said.count == 2 }
            XCTAssertEqual(r.speaker.said.last, "The ferry leaves at nine.")
            XCTAssertEqual(Set(r.speaker.ids).count, 1, "it was read over the first sentence")
            try? await Task.sleep(for: .milliseconds(300))
            XCTAssertEqual(r.speaker.said.count, 2, "\(r.speaker.said)")
        }
    }

    /// A woken agent's turn that ends from its rows is read from its own rows, not from
    /// the answer before it that ends with the same words.
    func testAWokenTurnFinishedFromRowsReadsOnlyItsOwnRows() async {
        let r = rig()
        defer { r.voice.shutDown() }
        await sentOnce(r)
        r.voice.observe(rows: [asked], streaming: true, liveText: "Worker done. ", turnEnds: 0)
        await waitUntil("read") { r.speaker.said == ["Worker done."] }
        r.speaker.finish()
        let a1 = row("a1", "assistant", "Worker done.")
        r.voice.observe(rows: [asked, row("provisional-reply-1", "assistant", "Worker done.")], streaming: false, turnEnds: 1)
        r.voice.observe(rows: [asked, a1], streaming: false, turnEnds: 1)
        await waitUntil("listening again") { r.voice.phase == .listening && r.mics.count == 2 }
        r.voice.observe(rows: [asked, a1], streaming: true, liveText: "Worker done. Docs", turnEnds: 1)
        await waitUntil("the woken turn read") { r.speaker.said == ["Worker done.", "Worker done."] }
        // Its end is not counted (the page was away): its rows say it ended.
        r.voice.observe(rows: [asked, a1, row("b1", "assistant", "Worker done. Docs are updated.")], streaming: false, turnEnds: 1)
        await waitUntil("the rest read") { r.speaker.said.count == 3 }
        XCTAssertEqual(r.speaker.said.last, "Docs are updated.")
    }

}
