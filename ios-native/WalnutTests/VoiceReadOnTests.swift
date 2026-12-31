import XCTest
@testable import Walnut

/// A sound over the answer stops it at once; when it held no words the answer goes on from the start of its
/// sentence, and the session is told of no cut. Outdoors that is most of what stops it.
@MainActor
final class VoiceReadOnTests: XCTestCase {
    private var tempDir: URL!
    private let answer = "The labels are on. The lantern is set to come on at seven. The roof is shut, and no paint is on yet."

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
    private func soundOverTheAnswer(
        hears words: String, written: String? = nil, sound: [Float] = SilentRoom.words(seconds: 1), roomDB: Float? = nil,
        talkDB: Double = -28, ahead: ((Double) async throws -> String?)? = nil
    ) async -> SilentPhone {
        // A folder of its own: a voice mode offers and sends whatever takes its folder holds.
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
        p.hears = [words]
        p.hearsAhead = ahead
        p.talkDB = talkDB
        if let roomDB { p.room.noiseDB = roomDB }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talksOver = (2, sound)
        if let written { p.writes(written) } else { p.answer(answer) }
        await waitUntil("the voice stopped for it") { p.voice.heldAnswer != nil }
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it talked on over the sound")
        XCTAssertEqual(p.cuts, [], "the session was told of a cut before anyone knew what the sound was")
        return p
    }

    // MARK: - An answer whose row is clipped (`VoiceModeController+Whole`)

    private func clipped(whole: String?) async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
        p.voice.wholeText = { ref in
            try? await Task.sleep(for: .milliseconds(300))
            return ref == "r1" ? whole : nil
        }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.answerClipped("The labels are on. The lantern is", ref: "r1")
        return p
    }

    func testAClippedAnswerIsReadToItsLastWordOnceAndAgainOnReplay() async {
        let p = await clipped(whole: answer)
        defer { p.end() }
        await waitUntil("reading") { p.room.said.count == 1 }
        XCTAssertEqual(p.room.said, [answer])
        await waitUntil("listening again") { p.voice.phase == .listening }
        XCTAssertEqual(p.room.said, [answer], "read twice")
        await p.voice.replay()
        await waitUntil("read again") { p.room.said.count == 2 }
        XCTAssertEqual(p.room.said.last, answer)
    }

    func testAClippedAnswerIsReadAsFarAsItGoesWithoutTheRest() async {
        for other in [nil, "Another text altogether, and longer than the row that asked for it."] {
            let p = await clipped(whole: other)
            defer { p.end() }
            await waitUntil("reading") { p.room.said.count == 1 }
            XCTAssertTrue(p.room.said[0].hasPrefix("The labels are on. The lantern is"), "\(p.room.said)")
            await waitUntil("listening again") { p.voice.phase == .listening }
        }
    }

    /// A tap while the rest is fetched: nothing is read over them.
    func testATapWhileTheWholeIsFetchedEndsIt() async {
        let p = await clipped(whole: answer)
        defer { p.end() }
        await waitUntil("reading") { p.room.said.count == 1 }
        await waitUntil("listening again") { p.voice.phase == .listening }
        p.voice.wholeAnswers = [:]
        let again = Task { await p.voice.replay() }
        await waitUntil("being fetched") { p.voice.rowBeingFetched != nil }
        await p.voice.handsFreeMicTapped()
        await again.value
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it read over their tap")
        XCTAssertEqual(p.room.said.count, 1)
    }

    /// The turn's end was missed: the rest of what was being read comes from its clipped row.
    func testTheRestOfATurnComesFromTheWholeOfItsClippedRow() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.wholeText = { [answer] _ in answer }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes("The labels are on. ")
        await waitUntil("reading") { p.room.said.count == 1 }
        p.answerClipped("The labels are on. The lantern is", ref: "r1")
        await waitUntil("the last words") { p.room.said.contains { $0.contains("no paint is on yet") } }
        await waitUntil("listening again") { p.voice.phase == .listening }
        let all = p.room.said.joined(separator: "|")
        XCTAssertEqual(all.components(separatedBy: "The labels are on").count - 1, 1, all)
    }

    func testASoundWithNoWordsLetsTheAnswerGoOn() async {
        let p = await soundOverTheAnswer(hears: "")
        defer { p.end() }
        await waitUntil("reading on") { p.voice.speaker.isSpeaking }
        XCTAssertEqual(p.room.said.count, 2)
        let rest = p.room.said.last ?? ""
        XCTAssertTrue(rest != answer && answer.hasSuffix(rest), "it did not go on where it was: \(rest)")
        XCTAssertTrue(["The lantern", "The roof"].contains { rest.hasPrefix($0) }, "not from the start of a sentence: \(rest)")
        await waitUntil("read to its end") { !p.voice.speaker.isSpeaking }
        XCTAssertEqual(p.voice.speaker.reading?.isDone, true)
        await waitUntil("listening again") { p.voice.phase == .listening }
        XCTAssertEqual(p.cuts, [], "the session was told of a cut nobody made")
        XCTAssertEqual(p.sent, [])
    }

    // MARK: - Read on as the closing pause ends (`VoiceHearAhead.Found.noWords`)

    private static func silence(_ seconds: Double) -> [Float] { [Float](repeating: 0, count: Int(seconds * SilentRoom.rate)) }
    /// A quiet room, and one as loud as a street.
    private let rooms: [Float] = [-65, -44, -40]

    func testNoWordsAreKnownBeforeThePauseEndsAndNothingIsHeardTwice() async throws {
        try await sideBySide(rooms) { [self] roomDB in
            let p = await soundOverTheAnswer(hears: "", roomDB: roomDB) { _ in
                try await Task.sleep(for: .milliseconds(300))
                return ""
            }
            await waitUntil("reading on, room \(roomDB)") { p.voice.speaker.isSpeaking }
            let wait = Date().timeIntervalSince(p.room.personUntil ?? .distantPast)
            print("voice-wait read on after a sound with no words, room \(roomDB) dB: \(wait) s")
            XCTAssertGreaterThan(wait, 1.1, "the pause was cut short")
            XCTAssertTrue(p.takes.isEmpty, "the whole take was heard again")
            XCTAssertEqual(p.voice.keptNote, VoiceModeController.noWordsNote, "the sound is not kept")
            await waitUntil("read to its end") { p.voice.speaker.reading?.isDone == true }
            XCTAssertEqual(p.cuts, [])
            XCTAssertEqual(p.sent, [])
            p.end()
        }
    }

    /// A cough, and then what they had to say: while the cough is being heard, and just after.
    func testWordsAfterTheSoundAreSentOnce() async throws {
        let variants = rooms.flatMap { roomDB in [0.5, 0.9].map { gap in (roomDB, gap) } }
        try await sideBySide(variants) { [self] roomDB, gap in
            let p = await soundOverTheAnswer(
                hears: "turn them off", sound: SilentRoom.words(seconds: 0.6) + Self.silence(gap) + SilentRoom.words(seconds: 1.2), roomDB: roomDB
            ) { talked in
                try await Task.sleep(for: .milliseconds(300))
                // The cough alone is 0.6 s.
                return talked < 0.8 ? "" : "turn them off"
            }
            await waitUntil("sent, room \(roomDB), gap \(gap)") { !p.sent.isEmpty }
            try? await Task.sleep(for: .seconds(2))
            XCTAssertEqual(p.sent, ["turn them off"], "room \(roomDB), gap \(gap)")
            XCTAssertEqual(p.cuts.count, 1, "room \(roomDB), gap \(gap)")
            p.end()
        }
    }

    /// A short word said and over while the sound before it is still being heard: nothing records then.
    func testAWordSaidWhileTheSoundIsHeardIsSent() async {
        let p = await soundOverTheAnswer(
            hears: "", sound: SilentRoom.words(seconds: 1) + Self.silence(1.8) + SilentRoom.words(seconds: 0.6)
        )
        defer { p.end() }
        p.hears = ["", "turn them off"]
        p.hearsAfter = .seconds(2)
        await waitUntil("sent") { p.sent == ["turn them off"] }
        XCTAssertEqual(p.takes.count, 2)
        XCTAssertEqual(p.room.said.count, 1, "it read on over a word nobody heard: \(p.room.said)")
        XCTAssertEqual(p.cuts.count, 1)
    }

    /// The voice takes a moment to sound again: a word said in it stops it, one too soft to stop a voice too.
    func testAWordSaidJustBeforeItSoundsAgainIsSent() async {
        let p = await soundOverTheAnswer(
            hears: "", sound: SilentRoom.words(seconds: 1) + Self.silence(2) + SilentRoom.words(seconds: 0.6, db: -42)
        ) { $0 > 0.8 ? "" : "turn them off" }
        defer { p.end() }
        p.room.synthesisDelay = .seconds(3)
        await waitUntil("sent", seconds: 40) { p.sent == ["turn them off"] }
        XCTAssertEqual(p.cuts.count, 1)
        XCTAssertEqual(p.takes.count, 0)
    }

    func testAnAnswerThatCameWaitsForASecondSoundToo() async {
        let p = await soundOverTheAnswer(
            hears: "", sound: SilentRoom.words(seconds: 1) + Self.silence(1.8) + SilentRoom.words(seconds: 0.6)
        )
        defer { p.end() }
        p.hears = ["", ""]
        p.hearsAfter = .seconds(2)
        await waitUntil("recording") { p.recorder.state == .recording }
        p.answer(answer, then: "The garden gate is open.")
        await waitUntil("the newer answer") { p.room.said.last == "The garden gate is open." }
        XCTAssertEqual(p.takes.count, 2)
        XCTAssertEqual(p.cuts, [])
        XCTAssertEqual(p.sent, [])
    }

    /// Too soft to count as speech, and over the room. On a street it keeps the take open, so that the part
    /// heard ahead holds it too; then the whole take is heard for it.
    func testASoftWordAfterTheSoundHasTheWholeTakeHeard() async throws {
        try await sideBySide([(-65, -52), (-44, -32)] as [(Float, Float)]) { [self] roomDB, word in
            let p = await soundOverTheAnswer(
                hears: "turn them off", sound: SilentRoom.words(seconds: 1) + Self.silence(0.75) + SilentRoom.words(seconds: 0.4, db: word), roomDB: roomDB, talkDB: -35
            ) { talked in
                try await Task.sleep(for: .milliseconds(500))
                return talked > 1.2 ? "turn them off" : ""
            }
            await waitUntil("sent, room \(roomDB)") { p.sent == ["turn them off"] }
            XCTAssertFalse(p.heardAhead.isEmpty, "nothing was heard ahead: this proves nothing")
            XCTAssertEqual(p.takes.count, 1)
            p.end()
        }
    }

    func testAPassWithNoAnswerHasTheWholeTakeHeard() async throws {
        try await sideBySide(rooms) { [self] roomDB in
            let p = await soundOverTheAnswer(hears: "turn them off", roomDB: roomDB) { _ in throw URLError(.networkConnectionLost) }
            await waitUntil("sent, room \(roomDB)") { p.sent == ["turn them off"] }
            XCTAssertEqual(p.takes.count, 1)
            p.end()
        }
    }

    /// Words heard ahead in a street are not the message: one as soft as the street could be missing.
    func testInALoudRoomTheWordsSentAreThoseOfTheWholeTake() async {
        let p = await soundOverTheAnswer(hears: "turn them all off", roomDB: -44) { _ in "turn them" }
        defer { p.end() }
        await waitUntil("sent") { p.sent == ["turn them all off"] }
        XCTAssertFalse(p.heardAhead.isEmpty, "nothing was heard ahead: this proves nothing")
        XCTAssertEqual(p.takes.count, 1)
        XCTAssertEqual(p.cuts.count, 1)
    }

    /// Nothing waits for a take that stopped no answer: its pause is as long as ever.
    func testASoundWhileItOnlyListensKeepsItsPause() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.hears = ["turn them off"]
        p.hearsAhead = { $0 < 0.8 ? "" : "turn them off" }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 0.6) + Self.silence(0.7) + SilentRoom.words(seconds: 1.2))
        await waitUntil("sent") { p.sent == ["turn them off"] }
        XCTAssertNil(p.voice.keptNote, "the take was split at the sound")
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
        let first = "The labels are on. The lantern is set to come on at seven. "
        let p = await soundOverTheAnswer(hears: "", written: first)
        defer { p.end() }
        p.writes(first + "The roof is shut")
        // A tool call: the page begins a new part.
        p.writes("Now the garden. It is dry. ")
        await waitUntil("the new part") { p.room.said.contains { $0.contains("It is dry") } }
        let all = p.room.said.joined(separator: "|")
        let door = all.range(of: "The roof is shut"), garden = all.range(of: "Now the garden")
        XCTAssertNotNil(door, "the end of the part before was never said: \(all)")
        XCTAssertNotNil(garden, "the new part lost its opening: \(all)")
        if let door, let garden { XCTAssertLessThan(door.lowerBound, garden.lowerBound) }
        XCTAssertEqual(p.cuts, [])
    }

    func testATurnThatEndedDuringTheSoundIsReadToItsEndOnce() async {
        let first = "The labels are on. The lantern is set to come on at seven. "
        let p = await soundOverTheAnswer(hears: "", written: first)
        defer { p.end() }
        p.writes(first + "The roof is shut.")
        p.writes("Now the garden. It is dry.")
        p.answer(first + "The roof is shut.", then: "Now the garden. It is dry.")
        await waitUntil("the last words") { p.room.said.contains { $0.contains("It is dry") } }
        await waitUntil("read to its end") { p.voice.phase == .listening }
        let all = p.room.said.joined(separator: "|")
        for once in ["The labels are on", "The roof is shut", "Now the garden", "It is dry"] {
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
