import XCTest
@testable import Walnut

/// A sound over the answer stops it at once; when it held no words the answer goes on from the start of its
/// sentence, and the session is told of no cut. Outdoors that is most of what stops it.
@MainActor
final class VoiceReadOnTests: XCTestCase {
    private var tempDir: URL!
    private let answer = "The lights are on. The heating is set to come on at seven. The door is shut, and nobody is home yet."

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-read-on-\(UUID().uuidString)", isDirectory: true)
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

    /// Reads the answer with a sound over it 2 s in, in which the server hears `words`. `written`: what the
    /// session has written of it so far; nil, and it is all there.
    private func soundOverTheAnswer(hears words: String, written: String? = nil) async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        p.hears = [words]
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talksOver = (2, SilentRoom.words(seconds: 1))
        if let written { p.writes(written) } else { p.answer(answer) }
        await waitUntil("the voice stopped for it") { p.voice.heldAnswer != nil }
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it talked on over the sound")
        XCTAssertEqual(p.cuts, [], "the session was told of a cut before anyone knew what the sound was")
        return p
    }

    func testASoundWithNoWordsLetsTheAnswerGoOn() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        await waitUntil("reading on") { p.voice.speaker.isSpeaking }
        XCTAssertEqual(p.room.said.count, 2)
        let rest = p.room.said.last ?? ""
        XCTAssertTrue(rest != answer && answer.hasSuffix(rest), "it did not go on where it was: \(rest)")
        XCTAssertTrue(["The heating", "The door"].contains { rest.hasPrefix($0) }, "not from the start of a sentence: \(rest)")
        await waitUntil("read to its end") { !p.voice.speaker.isSpeaking }
        XCTAssertEqual(p.voice.speaker.reading?.isDone, true)
        await waitUntil("listening again") { p.voice.phase == .listening }
        XCTAssertEqual(p.cuts, [], "the session was told of a cut nobody made")
        XCTAssertEqual(p.sent, [])
    }

    func testWordsOverItCutItAndAreSent() async {
        let p = await soundOverTheAnswer(hears: "turn them off")
        defer { p.end() }
        await waitUntil("sent") { p.sent == ["turn them off"] }
        XCTAssertEqual(p.cuts.count, 1, "the session was not told where they stopped it")
        XCTAssertFalse(p.voice.speaker.isSpeaking)
        XCTAssertNil(p.voice.heldAnswer)
    }

    func testAnAnswerThatCameDuringTheSoundIsReadInstead() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        p.answer(answer, then: "The garden gate is open.")
        await waitUntil("the newer answer") { p.room.said.last == "The garden gate is open." }
        XCTAssertEqual(p.cuts, [])
        XCTAssertEqual(p.sent, [])
    }

    func testWhatTheSessionWroteDuringTheSoundIsReadAfterIt() async {
        let first = "The lights are on. The heating is set to come on at seven. "
        let p = await soundOverTheAnswer(hears: "", written: first)
        defer { p.end() }
        p.writes(first + "The door is shut")
        // A tool call: the page begins a new part.
        p.writes("Now the garden. It is dry. ")
        await waitUntil("the new part") { p.room.said.contains { $0.contains("It is dry") } }
        let all = p.room.said.joined(separator: "|")
        let door = all.range(of: "The door is shut"), garden = all.range(of: "Now the garden")
        XCTAssertNotNil(door, "the end of the part before was never said: \(all)")
        XCTAssertNotNil(garden, "the new part lost its opening: \(all)")
        if let door, let garden { XCTAssertLessThan(door.lowerBound, garden.lowerBound) }
        XCTAssertEqual(p.cuts, [])
    }

    func testATurnThatEndedDuringTheSoundIsReadToItsEndOnce() async {
        let first = "The lights are on. The heating is set to come on at seven. "
        let p = await soundOverTheAnswer(hears: "", written: first)
        defer { p.end() }
        p.writes(first + "The door is shut.")
        p.writes("Now the garden. It is dry.")
        p.answer(first + "The door is shut.", then: "Now the garden. It is dry.")
        await waitUntil("the last words") { p.room.said.contains { $0.contains("It is dry") } }
        await waitUntil("read to its end") { p.voice.phase == .listening }
        let all = p.room.said.joined(separator: "|")
        for once in ["The lights are on", "The door is shut", "Now the garden", "It is dry"] {
            XCTAssertEqual(all.components(separatedBy: once).count - 1, 1, "\(once): \(all)")
        }
        XCTAssertEqual(p.cuts, [])
    }

    func testAnAnswerIsNotLostToATurnThatOnlyBegan() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        await waitUntil("recording") { p.recorder.state == .recording }
        p.answer(answer, then: "The garden gate is open.")
        p.answer(answer, then: "The garden gate is open.", writingOn: true)
        await waitUntil("the answer that landed") { p.room.said.last == "The garden gate is open." }
        XCTAssertEqual(p.cuts, [])
    }

    /// The take opens a moment after the sound was noticed: an answer that lands in between waits for it.
    func testAnAnswerThatLandsAsTheTakeOpensIsNotReadOverThem() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.hears = ["turn them off"]
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.answer(answer)
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        p.voice.bargeIn()
        XCTAssertTrue(p.voice.takeOpens)
        p.answer(answer, then: "The garden gate is open.")
        XCTAssertFalse(p.voice.speakingSoon, "it began to read over them")
        await waitUntil("recording") { p.recorder.state == .recording }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent") { p.sent == ["turn them off"] }
        XCTAssertEqual(p.room.said.count, 1, "\(p.room.said)")
    }

    func testASecondSoundLetsTheNewerAnswerGoOnToo() async {
        let newer = "The garden gate is open. The hose is still running by the shed. The cat is in the kitchen again."
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        p.hears = ["", ""]
        await waitUntil("recording") { p.recorder.state == .recording }
        // It is written while the sound is recorded, then lands.
        p.answer(answer, writingOn: true)
        p.writes("The garden gate is open. ", after: answer)
        XCTAssertEqual(p.voice.streamTurn?.heldForTake, true)
        p.answer(answer, then: newer)
        await waitUntil("the newer answer") { p.room.said.last == newer }
        // Not before: the tail of the first voice would spend it.
        p.room.talksOver = (2, SilentRoom.words(seconds: 1))
        await waitUntil("stopped again") { p.voice.heldAnswer != nil }
        let before = p.room.said.count
        await waitUntil("reading on") { p.room.said.count > before }
        let rest = p.room.said.last ?? ""
        XCTAssertTrue(rest != newer && newer.hasSuffix(rest), "it did not go on where it was: \(rest)")
        XCTAssertEqual(p.cuts, [])
    }

    func testEarphonesTakenOutDuringTheSoundLeaveItUnread() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        SilentRoom.earphones(out: true)
        await waitUntil("heard, and listening again") { p.takes.count == 1 && p.voice.phase == .listening }
        XCTAssertEqual(p.room.said.count, 1, "it went on out loud")
        XCTAssertEqual(p.cuts, [], "the session was told of a cut nobody made")
        await p.voice.readAloud(why: "test")
        await waitUntil("reading on") { p.room.said.count == 2 }
    }

    /// A call ends the take under it: nobody learns what the sound was.
    func testATakeStoppedUnderneathLeavesNothingHeld() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        await waitUntil("recording") { p.recorder.state == .recording }
        p.recorder.preserveAndStop(reason: "test: a call")
        await waitUntil("settled") { p.voice.heldAnswer == nil }
        await waitUntil("told") { p.cuts.count == 1 }
        XCTAssertFalse(p.voice.speaker.isSpeaking)
    }

    func testTheSentenceStartIsFoundInBothLanguages() {
        let english = VoiceReading(id: "a", text: answer, spoken: NSRange(location: 30, length: 3))
        XCTAssertEqual(english.sentenceStart, 19)
        let chinese = "\u{706F}\u{5F00}\u{4E86}\u{3002}\u{95E8}\u{5173}\u{4E86}\u{3002}"
        XCTAssertEqual(VoiceReading(id: "b", text: chinese, spoken: NSRange(location: 6, length: 1)).sentenceStart, 4)
    }
}
