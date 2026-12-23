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
                liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { true },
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
