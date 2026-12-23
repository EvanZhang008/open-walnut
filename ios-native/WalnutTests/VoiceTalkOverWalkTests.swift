import AVFoundation
import XCTest
@testable import Walnut

/// The path Evan really uses (`voice_talk_over` on), walked with no audio hardware: the real
/// engine, speaker, talk-over detector, take and controller, in a room made of numbers
/// (`SilentRoom`). The quick acknowledgement is heard, his voice stops it, his words are kept
/// from the first one, and the acknowledgement's own echo is never taken for him.
///
/// Not shown here: how well a phone's own echo canceller works, and a real microphone.
@MainActor
final class VoiceTalkOverWalkTests: XCTestCase {
    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("voice-talk-over-\(UUID().uuidString)", isDirectory: true)
        VoiceRecordingStore._testResetDrainGate()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        VoiceRecordingStore._testResetDrainGate()
        try await super.tearDown()
    }

    @MainActor
    private final class Walk {
        let room = SilentRoom()
        let duplex: VoiceDuplex
        let recorder: VoiceRecorder
        private(set) var voice: VoiceModeController!
        var words = ["look at the deploy", "no, the staging one", "and the logs"]
        /// Every take's sound, as it went to be transcribed.
        private(set) var takes: [Data] = []
        private(set) var acked: [(words: String, id: String)] = []
        private(set) var cuts: [String] = []
        /// How long the server takes with the words, and with the sentence.
        var transcribes: Duration = .milliseconds(50)
        var writes: Duration = .milliseconds(50)
        var sentence = "The deploy, let me have a look at that for you right now."
        /// What the server hears in a take while its closing pause is waited out, given how many
        /// seconds of it came; nil answers a preview only, as an older server.
        var hears: ((Double) async throws -> String?)?
        /// The seconds of each take heard so.
        private(set) var heardAhead: [Double] = []

        init(store: VoiceRecordingStore) async {
            duplex = VoiceDuplex(standIn: room)
            recorder = VoiceRecorder(store: store)
            let ack = VoiceQuickAck(
                isHeld: { true },
                // Weak: a walk that ended may have a sentence still on its way.
                ask: { [weak self] _ in
                    guard let self else { throw CancellationError() }
                    try await Task.sleep(for: self.writes)
                    return .init(kind: "work", say: .init(text: self.sentence, language: "en-US"), reachedMsAgo: 0)
                },
                send: { [weak self] words, id in
                    guard let self else { return false }
                    self.acked.append((words, id))
                    return true
                }
            )
            voice = VoiceModeController(
                sessionID: "walk", rows: [], recorder: recorder, handsFree: true,
                liveWords: VoiceLiveWords(draft: { _ in "" }),
                hearAhead: VoiceHearAhead { [weak self] wav in try await self?.hear(wav) },
                isAppActive: { true },
                notifications: NotificationCenter(), duplex: duplex, quickAck: ack,
                reportCut: { [weak self] in self?.cuts.append($0) }
            ) { _ in
                XCTFail("sent without the acknowledgement")
                return true
            }
            recorder.uploadOverride = { [weak self] data in
                guard let self else { return "" }
                try await Task.sleep(for: self.transcribes)
                self.takes.append(data)
                return self.words.isEmpty ? "" : self.words.removeFirst()
            }
            await ack.learn()
        }

        private func hear(_ wav: Data) async throws -> String? {
            guard let hears else { return nil }
            let seconds = Double(wav.count - VoiceLiveWords.wavHeaderBytes) / 32_000
            heardAhead.append(seconds)
            return try await hears(seconds)
        }

        func end() {
            voice.shutDown()
            duplex.stop()
        }
    }

    private func walk() async -> Walk { await Walk(store: VoiceRecordingStore(baseDir: tempDir)) }

    private func waitUntil(_ what: String, seconds: Double = 15, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    /// Share of `hz` in the take, read in 20 ms pieces: seconds of it.
    private func seconds(of hz: Double, in data: Data) throws -> Double {
        let url = tempDir.appendingPathComponent("heard-\(UUID().uuidString).caf")
        try data.write(to: url)
        let file = try AVAudioFile(forReading: url)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
        try file.read(into: buffer)
        let rate = file.processingFormat.sampleRate
        let samples = try XCTUnwrap(buffer.floatChannelData?[0])
        let piece = Int(rate * 0.02)
        var found = 0
        for start in stride(from: 0, to: Int(buffer.frameLength) - piece, by: piece) {
            var re = 0.0, im = 0.0
            for i in 0..<piece {
                let angle = 2 * .pi * hz * Double(i) / rate
                re += Double(samples[start + i]) * cos(angle)
                im += Double(samples[start + i]) * sin(angle)
            }
            // -30 dBFS of that tone and up: the person's own is -20.
            if 2 * (re * re + im * im).squareRoot() / Double(piece) > 0.045 { found += 1 }
        }
        return Double(found) * 0.02
    }

    /// Turn it on, say the first words, and wait for the acknowledgement to sound.
    private func toTheAcknowledgement(_ w: Walk) async {
        w.room.turns = [SilentRoom.words(seconds: 1.5)]
        w.voice.begin()
        await waitUntil("the first words sent") { w.acked.count == 1 }
        await waitUntil("the acknowledgement heard in the room") { w.room.voices == 1 }
        XCTAssertTrue(w.voice.isSayingAck)
    }

    func testItIsHeardHisVoiceStopsItAndHisWordsAreKeptFromTheFirst() async throws {
        let w = await walk()
        defer { w.end() }
        w.room.talksOver = (0.9, SilentRoom.words(seconds: 1.5))
        await toTheAcknowledgement(w)
        await waitUntil("him talking over it") { w.room.personFrom! > w.room.voiceFrom! }
        let began = try XCTUnwrap(w.room.personFrom)
        await waitUntil("the voice stopped") { !w.voice.speaker.isSpeaking }
        await waitUntil("his words sent") { w.acked.count == 2 }
        let stopped = try XCTUnwrap(w.room.voiceUntil)
        print("voice-wait stopped after \(stopped.timeIntervalSince(began)) s of his voice")
        XCTAssertLessThan(stopped.timeIntervalSince(began), 1.5, "it talked on over him")
        XCTAssertEqual(w.acked.map(\.words), ["look at the deploy", "no, the staging one"])
        // 0.15 s of his first word, and all of the rest (its dips aside).
        let take = try XCTUnwrap(w.takes.last)
        XCTAssertGreaterThanOrEqual(try seconds(of: 500, in: take), 0.1, "his first word is cut")
        XCTAssertGreaterThanOrEqual(try seconds(of: 300, in: take), 1.0, "his words are cut")
        XCTAssertLessThan(try seconds(of: SilentRoom.voiceHz, in: take), 0.1, "Walnut's own sentence is in his take")
        XCTAssertTrue(w.cuts.isEmpty, "a cut acknowledgement was told to the session as a cut answer")
        XCTAssertEqual(w.duplex.selfStops, 0, "he passed for the voice's own sound")
    }

    /// The take that stopped it held no words, or only its own: what comes back is learned afresh.
    func testAStopWithNoWordsOfHisIsItsOwn() async {
        for heard in ["", "the staging one"] {
            let w = await walk()
            w.sentence = "Okay, the staging one, let me look at that."
            w.words = ["look at the deploy", heard]
            w.room.talksOver = (0.6, SilentRoom.words(seconds: 1))
            await toTheAcknowledgement(w)
            await waitUntil("the stop told as its own, heard \"\(heard)\"") { w.duplex.selfStops == 1 }
            w.end()
        }
    }

    func testItsOwnEchoIsNeverTakenForHim() async {
        for echo: Float in [-60, -45, -34, -25] {
            let w = await walk()
            w.room.echoDB = echo
            await toTheAcknowledgement(w)
            let from = w.room.voiceFrom!
            await waitUntil("said to its end") { !w.voice.speaker.isSpeaking }
            let said = w.room.voiceUntil!.timeIntervalSince(from)
            XCTAssertGreaterThan(said, AudioSilence.speechSeconds(w.sentence) - 0.4, "cut short by its own echo at \(echo) dB")
            try? await Task.sleep(for: .milliseconds(400))
            XCTAssertEqual(w.takes.count, 1, "its own echo was recorded as him at \(echo) dB")
            w.end()
        }
    }

    /// A phone that leaves a lot of its own voice in the microphone: loud syllables come back over the
    /// lowest level a person counts from, late. They do not stop it, and he still does.
    func testMuchOfItsOwnSpeechComesBackAndOnlyHeStopsIt() async {
        for talks in [false, true] {
            let w = await walk()
            w.room.syllables = true
            w.room.echoDB = -34
            w.room.echoLate = 0.12
            if talks { w.room.talksOver = (0.9, SilentRoom.words(seconds: 1.5, db: -18)) }
            await toTheAcknowledgement(w)
            let from = w.room.voiceFrom!
            await waitUntil("the voice ended") { !w.voice.speaker.isSpeaking }
            let said = w.room.voiceUntil!.timeIntervalSince(from)
            if talks {
                await waitUntil("his words sent") { w.acked.count == 2 }
                XCTAssertLessThan(w.room.voiceUntil!.timeIntervalSince(w.room.personFrom!), 1, "it talked on over him")
            } else {
                XCTAssertGreaterThan(said, AudioSilence.speechSeconds(w.sentence) - 0.6, "cut short by its own echo")
                try? await Task.sleep(for: .milliseconds(400))
                XCTAssertEqual(w.takes.count, 1, "its own echo was recorded as him")
            }
            w.end()
        }
    }

    /// He pauses, and goes on just as it begins: the first moment of the voice once taught the
    /// detector that he was the usual level, so nothing stopped it and nothing was recorded.
    func testHeGoesOnJustAsItBegins() async throws {
        for after in [0.0, 0.15, 0.35] {
            let w = await walk()
            w.room.talksOver = (after, SilentRoom.words(seconds: 1.6, db: -18))
            await toTheAcknowledgement(w)
            await waitUntil("his words sent, \(after) s in") { w.acked.count == 2 }
            let take = try XCTUnwrap(w.takes.last)
            XCTAssertGreaterThanOrEqual(try seconds(of: 300, in: take), 1.0, "his words are cut, \(after) s in")
            w.end()
        }
    }

    func testHeIsTalkingAlreadyWhenItIsReady() async throws {
        let w = await walk()
        defer { w.end() }
        w.writes = .milliseconds(1_200)
        w.room.turns = [SilentRoom.words(seconds: 1.5)]
        w.voice.begin()
        await waitUntil("the first words sent") { w.acked.count == 1 }
        // He goes on before the sentence is written.
        try? await Task.sleep(for: .milliseconds(500))
        w.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("his words sent") { w.acked.count == 2 }
        let take = try XCTUnwrap(w.takes.last)
        XCTAssertGreaterThanOrEqual(try seconds(of: 500, in: take), 0.1, "his first word is cut")
        XCTAssertGreaterThanOrEqual(try seconds(of: 300, in: take), 1.4, "his words are cut")
    }

    func testAShortStopIsSentToo() async {
        let w = await walk()
        defer { w.end() }
        w.room.talksOver = (0.9, SilentRoom.words(seconds: 0.6))
        await toTheAcknowledgement(w)
        await waitUntil("his one word sent") { w.acked.count == 2 }
        XCTAssertEqual(w.acked.last?.words, "no, the staging one")
    }

    // MARK: - Heard while the closing pause is waited out (`VoiceHearAhead`)

    private static func silence(_ seconds: Double) -> [Float] { [Float](repeating: 0, count: Int(seconds * SilentRoom.rate)) }

    /// He says `sound`; answers how long after his last sound his words were sent.
    @discardableResult
    private func say(_ sound: [Float], _ w: Walk) async -> TimeInterval {
        w.room.turns = [sound]
        w.voice.begin()
        await waitUntil("his words sent") { w.acked.count == 1 }
        return Date().timeIntervalSince(w.room.personUntil ?? .distantPast)
    }

    func testHisWordsAreHeardDuringThePauseAndSentAsItEnds() async {
        var waits: [Double] = []
        for _ in 0..<6 {
            let w = await walk()
            w.hears = { _ in
                try await Task.sleep(for: .milliseconds(600))
                return "look at the deploy"
            }
            w.transcribes = .seconds(3)
            waits.append(await say(SilentRoom.words(seconds: 1.5), w))
            XCTAssertEqual(w.acked.map(\.words), ["look at the deploy"])
            XCTAssertTrue(w.takes.isEmpty, "the whole take was heard again")
            w.end()
        }
        waits.sort()
        print("voice-wait sent with 0.6 s of transcription in the pause n=\(waits.count) median=\(waits[waits.count / 2]) slowest=\(waits.last!)")
        XCTAssertGreaterThan(waits[0], 1.1, "cut in on him before the pause was over")
        XCTAssertLessThan(waits[waits.count / 2], 2.5)
    }

    func testHePausesAndGoesOnNothingIsCutAndNothingIsLost() async {
        let w = await walk()
        defer { w.end() }
        // The words are how many seconds of the take they came from.
        w.hears = { String(format: "%.2f", $0) }
        await say(SilentRoom.words(seconds: 1.5) + Self.silence(0.75) + SilentRoom.words(seconds: 1), w)
        XCTAssertEqual(w.acked.count, 1, "his pause split what he said")
        XCTAssertGreaterThanOrEqual(w.heardAhead.count, 2, "the short pause was not heard ahead: this proves nothing")
        XCTAssertGreaterThan(Double(w.acked[0].words) ?? 0, 3.25, "what he said after the pause is not in the words sent")
    }

    func testASoftWordInThePauseHasTheWholeTakeHeard() async {
        let w = await walk()
        defer { w.end() }
        w.hears = { _ in "without the soft word" }
        // Too soft to count as speech (-50 and up), so the pause runs on; 10 dB over the room.
        await say(SilentRoom.words(seconds: 1.5) + Self.silence(0.75) + SilentRoom.words(seconds: 0.2, db: -52), w)
        XCTAssertFalse(w.heardAhead.isEmpty, "nothing was heard ahead: this proves nothing")
        XCTAssertEqual(w.acked.map(\.words), ["look at the deploy"], "sent without the soft word")
        XCTAssertEqual(w.takes.count, 1)
    }

    /// 40 ms between two readings of the level: only the finished file shows it.
    func testAShortSoundTheReadingsMissHasTheWholeTakeHeard() async {
        for _ in 0..<4 {
            let w = await walk()
            // The words are how many seconds of the take they came from: a reading that falls on the
            // sound has the pause heard again with it, which is right too.
            w.hears = { String(format: "%.2f", $0) }
            await say(SilentRoom.words(seconds: 1.5) + Self.silence(0.85) + SilentRoom.words(seconds: 0.04, db: -50.5), w)
            XCTAssertFalse(w.heardAhead.isEmpty, "nothing was heard ahead: this proves nothing")
            let words = w.acked.first?.words ?? ""
            // 0.8 s of breath, 1.5 of words, 0.85 still, then the sound.
            XCTAssertTrue(words == "look at the deploy" || (Double(words) ?? 0) >= 3.19, "sent without the short sound: \(words)")
            w.end()
        }
    }

    func testTwoCoughsDoNotTurnItOff() async {
        let w = await walk()
        defer { w.end() }
        var answers = ["", "", "heard in the pause"]
        w.hears = { _ in answers.isEmpty ? "" : answers.removeFirst() }
        w.words = ["", "", "heard whole"]
        w.room.turns = (0..<3).map { _ in SilentRoom.words(seconds: 1) }
        w.voice.begin()
        await waitUntil("his words sent", seconds: 25) { w.acked.count == 1 }
        XCTAssertEqual(w.acked.map(\.words), ["heard in the pause"])
    }

    func testInALoudRoomTheWholeTakeIsHeard() async {
        let w = await walk()
        defer { w.end() }
        w.room.noiseDB = -44
        w.hears = { _ in "heard ahead" }
        await say(SilentRoom.words(seconds: 1.5), w)
        XCTAssertTrue(w.heardAhead.isEmpty)
        XCTAssertEqual(w.acked.map(\.words), ["look at the deploy"])
    }

    func testAServerThatGivesPreviewsOnlyIsAskedOnce() async {
        let w = await walk()
        defer { w.end() }
        w.hears = { _ in nil }
        // Said over the acknowledgement once it is under way: words as loud as this in its first
        // 0.3 s pass for its echo (`BargeIn.calibrateSeconds`).
        w.room.talksOver = (0.9, SilentRoom.words(seconds: 1.5))
        await toTheAcknowledgement(w)
        await waitUntil("his next words sent") { w.acked.count == 2 }
        XCTAssertEqual(w.heardAhead.count, 1)
        XCTAssertEqual(w.takes.count, 2, "every take is heard whole")
    }

    func testAVoiceEngineThatNeverAnswersLeavesTheWholeTake() async {
        let w = await walk()
        defer { w.end() }
        w.voice.hearAhead.claimWait = 0.3
        w.hears = { _ in
            try await Task.sleep(for: .seconds(60))
            return "never"
        }
        await say(SilentRoom.words(seconds: 1.5), w)
        XCTAssertEqual(w.acked.map(\.words), ["look at the deploy"])
    }

    /// 34 s after he stopped, "let me have a look" is odd: his words go out, nothing is said first.
    func testAfterASlowTranscriptionNothingIsSaidFirst() async {
        let w = await walk()
        defer { w.end() }
        w.voice.ackLongestSilence = 2
        w.transcribes = .milliseconds(1_200)
        await say(SilentRoom.words(seconds: 1.5), w)
        try? await Task.sleep(for: .seconds(1))
        XCTAssertEqual(w.room.voices, 0, "said long after he stopped")
    }

    func testAnySoundAfterThePartHeardIsFound() {
        func wav(_ sound: [Float]) -> Data {
            var data = Data(count: VoiceLiveWords.wavHeaderBytes)
            for sample in sound { withUnsafeBytes(of: Int16(max(-1, min(1, sample)) * 32_767).littleEndian) { data.append(contentsOf: $0) } }
            return data
        }
        let rate = 16_000
        let room = SilentRoom.amplitude(-62)
        for _ in 0..<500 {
            var tail = (0..<Int(Double(rate) * 0.9)).map { _ in room * Float.random(in: -1...1) }
            XCTAssertTrue(VoiceHearAhead.isStill(wav(tail), from: 0, under: VoiceHearAhead.stillDB))
            // 40 ms, softer than speech usually is, anywhere in it.
            let at = Int.random(in: 0..<(tail.count - rate / 25))
            for i in 0..<(rate / 25) { tail[at + i] += SilentRoom.amplitude(-45) * Float(sin(2 * .pi * 300 * Double(i) / Double(rate))) }
            XCTAssertFalse(VoiceHearAhead.isStill(wav(tail), from: 0, under: VoiceHearAhead.stillDB), "missed a sound at \(at)")
            // The part that was transcribed is not judged.
            XCTAssertTrue(VoiceHearAhead.isStill(wav(tail), from: (at + rate / 25) * 2, under: VoiceHearAhead.stillDB))
        }
        XCTAssertFalse(VoiceHearAhead.isStill(Data(), from: 10, under: -48), "a file that cannot be read is not still")
    }

    /// The phone's own share of the wait, from his last sound to the voice's first, with a
    /// server that answers at once: what the real server's times are added to. Printed, and
    /// kept loose here: a shared runner is slower than a phone.
    func testThePhonesOwnShareOfTheWait() async {
        var waits: [Double] = []
        for _ in 0..<12 {
            let w = await walk()
            w.transcribes = .zero
            w.writes = .zero
            w.room.synthesisDelay = .zero
            await toTheAcknowledgement(w)
            waits.append(w.room.voiceFrom!.timeIntervalSince(w.room.personUntil!))
            w.end()
        }
        waits.sort()
        print("voice-wait phone share n=\(waits.count) median=\(waits[waits.count / 2]) slowest=\(waits.last!) all=\(waits)")
        XCTAssertGreaterThan(waits[0], 1.1, "sent before the pause was over")
        XCTAssertLessThan(waits[waits.count / 2], 3)
    }

    /// How long the system's voice takes to its first sound: written to buffers, never played.
    /// A measurement: it fails nothing, and runs only on a runner nobody sits at.
    func testTheSystemVoicesFirstSound() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] != nil
                          || FileManager.default.fileExists(atPath: "/Users/runner"), "measured on a CI runner only")
        let lines = [("en-US", "The deploy, let me have a look at that."), ("zh-CN", "\u{597D}\u{FF0C}\u{6211}\u{770B}\u{4E00}\u{4E0B}\u{90E8}\u{7F72}\u{7684}\u{60C5}\u{51B5}\u{3002}")]
        for (language, text) in lines {
            var waits: [Double] = []
            let synthesizer = AVSpeechSynthesizer()
            for _ in 0..<10 {
                let utterance = AVSpeechUtterance(string: text)
                utterance.voice = SpeechOutput.voice(for: language)
                let began = Date()
                var heard = false
                var ended = false
                synthesizer.write(utterance) { buffer in
                    let frames = (buffer as? AVAudioPCMBuffer)?.frameLength ?? 0
                    let at = Date()
                    DispatchQueue.main.async {
                        if frames > 0, !heard {
                            heard = true
                            waits.append(at.timeIntervalSince(began))
                        }
                        if frames == 0 { ended = true }
                    }
                }
                let limit = Date().addingTimeInterval(5)
                while !ended, Date() < limit { try? await Task.sleep(for: .milliseconds(20)) }
            }
            waits.sort()
            guard !waits.isEmpty else { continue }
            print("voice-wait first sound \(language) n=\(waits.count) median=\(waits[waits.count / 2]) slowest=\(waits.last ?? -1)")
        }
    }
}
