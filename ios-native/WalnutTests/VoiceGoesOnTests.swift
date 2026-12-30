import XCTest
@testable import Walnut

/// They pause long enough for their words to be sent, and then go on. Nothing records them while those words are
/// heard and sent, nor until the session is quiet or was read: what they say then opens a take of its own.
@MainActor
final class VoiceGoesOnTests: XCTestCase {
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

    private func waitUntil(_ what: String, seconds: Double = 20, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    /// 1 s of words, `gap` of quiet, 0.6 s of words. The server writes how long it heard someone talk.
    private func goesOn(after gap: Double, roomDB: Float = -65, watched: Bool = true) async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
        p.hearsHowLong = true
        p.hearsAfter = .milliseconds(1_100)
        p.room.noiseDB = roomDB
        if !watched { p.voice.goesOnWithin = 0 }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        let quiet = [Float](repeating: 0, count: Int(gap * SilentRoom.rate))
        p.room.talk(SilentRoom.words(seconds: 1) + quiet + SilentRoom.words(seconds: 0.6))
        return p
    }

    private func seconds(_ p: SilentPhone) -> [Double] { p.sent.compactMap(Double.init) }

    func testWhatTheyGoOnWithIsSentWhole() async throws {
        try await sideBySide([(1.6, -65), (2.4, -65), (1.6, -44), (2.4, -44)] as [(Double, Float)], lanes: 4) { [self] gap, roomDB in
            let p = await goesOn(after: gap, roomDB: roomDB)
            await waitUntil("both sent, \(gap) s, room \(roomDB)") { p.sent.count == 2 }
            let all = seconds(p)
            XCTAssertEqual(all.first ?? 0, 0.95, accuracy: 0.1, "\(gap) s, room \(roomDB)")
            XCTAssertEqual(all.last ?? 0, 0.55, accuracy: 0.1, "cut, \(gap) s, room \(roomDB): \(p.sent)")
            p.end()
        }
    }

    /// The answer to their first words lands as they go on: it waits for what they say.
    func testTheAnswerWaitsForThem() async {
        let p = await goesOn(after: 1.8)
        defer { p.end() }
        await waitUntil("the first words") { p.sent.count == 1 }
        await waitUntil("going on") { p.recorder.state == .recording }
        p.answer("The lights are on. The heating is set to come on at seven.")
        await waitUntil("both sent") { p.sent.count == 2 }
        XCTAssertEqual(p.room.said, [], "it read over them")
    }

    /// They go on just as the voice begins: a short word that is half before it is in neither's hands.
    func testAShortWordAsTheAnswerBeginsIsSent() async {
        // Once it knows its own voice, however late they begin; before that, long enough to be told from its start.
        // One at a time: a neighbour that holds the main actor up would move the word away from the voice's start.
        for (early, roomDB, known): (Double, Float, Bool) in [
            (0.05, -65, true), (0.1, -65, true), (0.1, -44, true), (0.2, -65, false), (0.2, -44, false),
        ] {
            let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
            p.hearsHowLong = true
            p.room.noiseDB = roomDB
            p.room.synthesisDelay = .seconds(early)
            if known {
                var leaks = VoiceLeaks.kept()
                leaks.learn(.init(leakDB: -38, inQuiet: true), output: p.room.output.port, volume: p.room.output.volume)
                leaks.keep()
            }
            p.voice.begin()
            await waitUntil("listening") { p.voice.phase == .listening }
            p.room.talk(SilentRoom.words(seconds: 1))
            await waitUntil("the first words") { p.sent.count == 1 }
            p.answer("The lights are on. The heating is set to come on at seven.")
            await waitUntil("about to be read") { p.voice.phase == .speaking }
            p.room.talk(SilentRoom.words(seconds: 0.5))
            await waitUntil("sent too, \(early) s, room \(roomDB)") { p.sent.count == 2 }
            XCTAssertEqual(seconds(p).last ?? 0, 0.45, accuracy: 0.15, "cut, \(early) s, room \(roomDB): \(p.sent)")
            p.end()
        }
    }

    /// A short word said over the very start of a voice mode's first reading, once an earlier voice mode has
    /// heard its own voice from the same speaker.
    func testAShortWordOverTheFirstReadingOfALaterVoiceModeIsSent() async {
        let speaker = VoiceOutput(port: UUID().uuidString, kind: "room", volume: 50)
        for later in [false, true] {
            let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
            p.hearsHowLong = true
            p.room.output = speaker
            p.voice.begin()
            await waitUntil("listening") { p.voice.phase == .listening }
            p.room.talk(SilentRoom.words(seconds: 1))
            await waitUntil("the first words") { p.sent.count == 1 }
            if later { p.room.talksOver = (0.05, SilentRoom.words(seconds: 0.4)) }
            p.answer("The lights are on. The heating is set to come on at seven.")
            if later {
                await waitUntil("sent too") { p.sent.count == 2 }
                XCTAssertEqual(seconds(p).last ?? 0, 0.35, accuracy: 0.15, "cut: \(p.sent)")
            } else {
                await waitUntil("read") { p.room.voices > 0 && !p.duplex.speaker.isSpeaking }
                await waitUntil("kept") { VoiceLeaks.kept().leakDB(output: speaker.port, volume: 50) != nil }
            }
            p.end()
        }
    }

    /// A car goes by while it is read: the next answer of the same voice mode is as easy to talk over as this one was.
    func testAStreetWhileItIsReadLeavesTheNextAnswerAsEasyToTalkOver() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.room.noiseDB = -50
        var leaks = VoiceLeaks.kept()
        leaks.learn(.init(leakDB: -38, inQuiet: true), output: p.room.output.port, volume: p.room.output.volume)
        leaks.keep()
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("the first words") { p.sent.count == 1 }
        p.answer("The lights are on. The heating is set to come on at seven, and the door is locked.")
        await waitUntil("being read") { p.duplex.speaker.sounds }
        p.room.noiseDB = -42
        await waitUntil("raised by the car") { (p.duplex.leakDB ?? -99) > -34 }
        await waitUntil("read") { !p.duplex.speaker.isSpeaking }
        p.room.noiseDB = -50
        await waitUntil("as it was") { (p.duplex.leakDB ?? 0) <= -38 }
        XCTAssertEqual(p.sent.count, 1, "nobody said anything")
    }

    /// Louder or softer while it was read: what came back is no measure of either volume.
    func testWhatComesBackIsNotKeptWhereTheVolumeChangedOnTheWay() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("the first words") { p.sent.count == 1 }
        p.answer("The lights are on. The heating is set to come on at seven.")
        await waitUntil("sounds") { p.duplex.speaker.sounds }
        let port = p.room.output.port
        p.room.output.volume = 80
        await waitUntil("read") { !p.duplex.speaker.isSpeaking }
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertNil(VoiceLeaks.kept().leakDB(output: port, volume: 50))
        XCTAssertNil(VoiceLeaks.kept().leakDB(output: port, volume: 80))
    }

    /// Others who talk on without end are told of once in a while, not all the time.
    func testASoftVoiceIsToldForAMomentAndNotAgainForAWhile() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.room.noiseDB = -42
        p.voice.softVoiceStays = 1
        p.voice.softVoiceApart = 5
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk([Float](repeating: 0, count: Int(SilentRoom.rate)) + SilentRoom.words(seconds: 12, db: -34))
        await waitUntil("told") { p.voice.takeHeardSoftVoice }
        let told = p.voice.softVoiceToldAt
        await waitUntil("gone") { !p.voice.takeHeardSoftVoice }
        XCTAssertLessThan(Date().timeIntervalSince(told), 4)
        await waitUntil("told again") { p.voice.takeHeardSoftVoice }
        XCTAssertGreaterThanOrEqual(p.voice.softVoiceToldAt.timeIntervalSince(told), 5)
        XCTAssertEqual(p.sent, [])
    }

    /// A passer-by, whose sound does not keep a take open, opens none either.
    func testAPasserByOpensNoTake() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.hearsHowLong = true
        p.room.noiseDB = -54
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk([Float](repeating: 0, count: Int(SilentRoom.rate / 2)) + SilentRoom.words(seconds: 6) + SilentRoom.words(seconds: 8, db: -38))
        await waitUntil("sent") { p.sent.count == 1 }
        try? await Task.sleep(for: .seconds(1))
        XCTAssertNotEqual(p.recorder.state, .recording)
        p.answer("The lights are on.")
        await waitUntil("read") { p.room.said == ["The lights are on."] }
        XCTAssertEqual(p.sent.count, 1)
    }

    /// Nothing said: it reads the answer, and no take is made of the quiet.
    func testQuietAfterTheirWordsMakesNoTake() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.hearsHowLong = true
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent") { p.sent.count == 1 }
        try? await Task.sleep(for: .seconds(2))
        XCTAssertEqual(p.recorder.state, .idle)
        p.answer("The lights are on.")
        await waitUntil("read") { p.room.said == ["The lights are on."] }
        XCTAssertNil(p.voice.keptNote)
    }

    /// Too soft on a street to be taken for them, but told, and a tap sends it.
    func testASoftVoiceOnAStreetIsToldAndATapSendsIt() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.room.noiseDB = -42
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk([Float](repeating: 0, count: Int(SilentRoom.rate)) + SilentRoom.words(seconds: 3, db: -34))
        await waitUntil("told") { p.voice.takeHeardSoftVoice }
        XCTAssertFalse(p.voice.takeHeardSpeech)
        XCTAssertEqual(p.sent, [])
        await waitUntil("said") { !p.room.personTalks }
        await p.voice.micTapped()
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
        XCTAssertFalse(p.voice.takeHeardSoftVoice)
    }
}
