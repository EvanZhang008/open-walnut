import XCTest
@testable import Walnut

/// Earphones taken out while voice mode is on: nothing more is read through the phone's speaker, it listens
/// and sends on, and what was not said waits for Read aloud or for earphones.
@MainActor
final class VoiceEarphonesTests: XCTestCase {
    private var tempDir: URL!
    private let answer = "The boats are red. The lighthouse is made of folded paper. The flag is blue, and the sail is yellow."
    private let newer = "The paper boat is green."

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-earphones-\(UUID().uuidString)", isDirectory: true)
        VoiceRecordingStore._testResetDrainGate()
        VoiceModeController.notAloudGoesOnIn = nil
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

    private func listening() async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        return p
    }

    /// The earphones leave 2 s into the answer. `written`: what the session has written of it so far.
    private func outWhileReading(written: String? = nil) async -> SilentPhone {
        let p = await listening()
        p.room.earphonesOut = 2
        if let written { p.writes(written) } else { p.answer(answer) }
        await waitUntil("the earphones out") { p.voice.notAloud }
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it read on through the speaker")
        await waitUntil("listening on") { p.voice.phase == .listening }
        return p
    }

    private func assertGoesOnFromASentence(_ p: SilentPhone) {
        let rest = p.room.said.last ?? ""
        XCTAssertTrue(rest != answer && answer.hasSuffix(rest), "it did not go on where it was: \(rest)")
        XCTAssertTrue(["The lighthouse", "The flag"].contains { rest.hasPrefix($0) }, "not from the start of a sentence: \(rest)")
    }

    func testReadAloudGoesOnFromTheSentence() async {
        let p = await outWhileReading()
        defer { p.end() }
        XCTAssertEqual(p.voice.cardState(working: false, needsAnswer: false), .init(status: .listening, notAloud: true))
        await p.voice.readAloud(why: "test")
        await waitUntil("reading on") { p.room.said.count == 2 }
        assertGoesOnFromASentence(p)
        XCTAssertNil(p.voice.cardState(working: false, needsAnswer: false).notAloud)
        await waitUntil("read to its end") { p.voice.phase == .listening }
        XCTAssertEqual(p.room.said.count, 2, "\(p.room.said)")
        XCTAssertEqual(p.cuts, [], "the session was told of a cut nobody made")
        // From here it reads as before.
        p.answer(answer, then: newer)
        await waitUntil("the next answer") { p.room.said.last == self.newer }
    }

    func testEarphonesBackGoOnByThemselves() async {
        let p = await outWhileReading()
        defer { p.end() }
        SilentRoom.earphones(out: false)
        await waitUntil("reading on") { p.room.said.count == 2 }
        assertGoesOnFromASentence(p)
        XCTAssertFalse(p.voice.notAloud)
    }

    func testAnAnswerThatLandsWaitsAndIsReadInstead() async {
        let p = await outWhileReading()
        defer { p.end() }
        p.answer(answer, then: newer)
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(p.room.said.count, 1, "it was read through the speaker")
        XCTAssertEqual(p.voice.phase, .listening)
        await p.voice.readAloud(why: "test")
        await waitUntil("the newer answer") { p.room.said.last == self.newer }
        await waitUntil("read to its end") { p.voice.phase == .listening }
        XCTAssertEqual(p.room.said, [answer, newer])
    }

    func testATurnWrittenAcrossAllOfItIsReadToItsEndOnce() async {
        let first = "The boats are red. The lighthouse is made of folded paper. "
        let p = await outWhileReading(written: first)
        defer { p.end() }
        let before = p.room.said.count
        p.writes(first + "The flag is blue.")
        p.writes("Now the garden. It is dry.")
        p.answer(first + "The flag is blue.", then: "Now the garden. It is dry.")
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(p.room.said.count, before, "it was read through the speaker")
        XCTAssertEqual(p.voice.phase, .listening)
        await p.voice.readAloud(why: "test")
        await waitUntil("the last words") { p.room.said.contains { $0.contains("It is dry") } }
        await waitUntil("read to its end") { p.voice.phase == .listening }
        let all = p.room.said.joined(separator: "|")
        for once in ["The boats are red", "The flag is blue", "Now the garden", "It is dry"] {
            XCTAssertEqual(all.components(separatedBy: once).count - 1, 1, "\(once): \(all)")
        }
        XCTAssertEqual(p.cuts, [])
    }

    /// The earphones left before the turn: none of it is said, and it is read as it is written from the tap on.
    func testATurnThatBeganUnreadIsReadFromItsStart() async {
        let p = await listening()
        defer { p.end() }
        SilentRoom.earphones(out: true)
        p.writes("The boats are red. The flag is blue. ")
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(p.room.said, [])
        XCTAssertEqual(p.voice.phase, .listening, "it does not listen while an answer it will not read is written")
        await p.voice.readAloud(why: "test")
        await waitUntil("from its start") { p.room.said.first?.hasPrefix("The boats are red") == true }
        p.writes("The boats are red. The flag is blue. The garden is dry. ")
        await waitUntil("and on") { p.room.said.contains { $0.contains("The garden is dry") } }
    }

    /// Another turn that says nothing takes nothing away.
    func testATurnWithNothingToReadKeepsTheOneBefore() async {
        let first = "The boats are red. The lighthouse is made of folded paper. "
        let p = await outWhileReading(written: first)
        defer { p.end() }
        p.answer(first + "The flag is blue.")
        p.answer(first + "The flag is blue.", writingOn: true)
        p.answer(first + "The flag is blue.")
        await p.voice.readAloud(why: "test")
        await waitUntil("the rest") { p.room.said.contains { $0.contains("The flag is blue") } }
        XCTAssertEqual(p.room.said.joined(separator: "|").components(separatedBy: "The boats are red").count - 1, 1)
    }

    func testTheirWordsEndWhatItHadBegun() async {
        let p = await outWhileReading()
        defer { p.end() }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
        XCTAssertEqual(p.cuts.count, 1, "the session was not told where the listener stopped hearing it")
        XCTAssertTrue(p.voice.notAloud, "talking turned the voice on again")
        await p.voice.readAloud(why: "test")
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(p.room.said, [answer], "it went back to an answer they had left")
    }

    func testASoundAndATapOfTheMicKeepIt() async {
        let p = await outWhileReading()
        defer { p.end() }
        p.hears = ["", ""]
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("heard, and listening again") { p.takes.count == 1 && p.voice.phase == .listening }
        await p.voice.micTapped()
        XCTAssertTrue(p.voice.notAloud)
        XCTAssertEqual(p.cuts, [])
        await p.voice.readAloud(why: "test")
        await waitUntil("reading on") { p.room.said.count == 2 }
        assertGoesOnFromASentence(p)
    }

    func testItIsNeverReadOverTheirTalking() async {
        let p = await outWhileReading()
        defer { p.end() }
        p.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        SilentRoom.earphones(out: false)
        await waitUntil("sent") { p.sent == ["turn on the lights"] }
        XCTAssertEqual(p.room.said, [answer], "it read over them")
    }

    func testACardIsSaidOnceItReadsAloudAgain() async {
        let p = await listening()
        defer { p.end() }
        SilentRoom.earphones(out: true)
        await p.voice.announceWaitingOnYou(requestIDs: ["r1"])
        XCTAssertEqual(p.room.said, [])
        await p.voice.readAloud(why: "test")
        await waitUntil("the line") { p.room.said == [VoiceModeController.needsAnswerLine] }
    }

    /// Off and on again reads aloud; the session that the first words start does not.
    func testItEndsWithVoiceModeAndGoesAlongToTheSessionItStarts() async {
        let ask = await listening()
        SilentRoom.earphones(out: true)
        ask.end()
        let next = await listening()
        XCTAssertFalse(next.voice.notAloud)
        SilentRoom.earphones(out: true)
        next.end()
        await next.voice.handOver(to: "goes-on")
        let session = await listening()
        defer { session.end() }
        XCTAssertTrue(session.voice.notAloud)
    }

    /// A session that only records names no output, so the route says nothing about the earphones.
    func testARouteWithNoOutputIsNotThePhone() {
        XCTAssertFalse(EarphoneWatch.isThePhone([]))
        XCTAssertTrue(EarphoneWatch.isThePhone([.builtInSpeaker]))
        XCTAssertFalse(EarphoneWatch.isThePhone([.bluetoothA2DP]))
    }

    /// Nothing is said aloud, so its card says what waits for them, while it listens too.
    func testTheCardSaysThatAnAnswerIsWaitedFor() async {
        let p = await listening()
        defer { p.end() }
        XCTAssertEqual(p.voice.status(working: true, needsAnswer: true), .listening)
        SilentRoom.earphones(out: true)
        XCTAssertEqual(p.voice.status(working: true, needsAnswer: true), .needsAnswer)
    }

    /// What they said before the answer goes out late: it ends nothing of that answer.
    func testWordsThatWaitedForTheMacKeepTheAnswer() async {
        let p = await outWhileReading()
        defer { p.end() }
        await p.voice.deliverRecovered("turn on the lights", waited: true)
        XCTAssertEqual(p.sent, ["turn on the lights"])
        XCTAssertEqual(p.cuts, [])
        await p.voice.readAloud(why: "test")
        await waitUntil("reading on") { p.room.said.count == 2 }
        assertGoesOnFromASentence(p)
    }

    /// The answer being read is newer than one that waited unread before.
    func testTheNewerAnswerIsTheOneReadOn() async {
        let p = await listening()
        defer { p.end() }
        SilentRoom.earphones(out: true)
        p.answer("The paint is wet.")
        try? await Task.sleep(for: .milliseconds(300))
        // Earphones in while they talk: it is not read then.
        p.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        SilentRoom.earphones(out: false)
        await waitUntil("sent") { !p.sent.isEmpty }
        p.room.earphonesOut = 2
        p.answer("The paint is wet.", then: answer)
        await waitUntil("the earphones out again") { p.voice.notAloud }
        let before = p.room.said.count
        await p.voice.readAloud(why: "test")
        await waitUntil("reading on") { p.room.said.count == before + 1 }
        assertGoesOnFromASentence(p)
    }
}
