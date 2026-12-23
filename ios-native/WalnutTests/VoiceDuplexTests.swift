import AVFoundation
import XCTest
@testable import Walnut

/// The open-mic voice mode's pure parts (`voice_talk_over`): when a sound over the voice is
/// the person (`BargeIn`), and where the voice is in what it reads (`PlayLedger`,
/// `DuplexSpeaker.word`). The engine, with no hardware under it: VoiceTalkOverWalkTests.
final class VoiceDuplexTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_000)

    private func feed(_ b: inout BargeIn, _ level: Float, at seconds: Double, playing: Bool = true) -> Bool {
        b.feed(level: level, playing: playing, at: t0.addingTimeInterval(seconds))
    }

    func testTheVoicesOwnEchoNeverCutsIn() {
        var b = BargeIn()
        var fired = false
        for i in 0..<100 { fired = fired || feed(&b, -55 + Float(i % 3), at: Double(i) * 0.05) }
        XCTAssertFalse(fired)
        XCTAssertNotNil(b.usualDB)
    }

    func testTheirVoiceHeldAMomentCutsInOnce() {
        var b = BargeIn()
        for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
        XCTAssertFalse(feed(&b, -25, at: 1.0))
        XCTAssertFalse(feed(&b, -25, at: 1.1))
        XCTAssertTrue(feed(&b, -25, at: 1.3), "a quarter second of talking is the person")
        XCTAssertFalse(feed(&b, -25, at: 1.35), "once per stretch")
    }

    func testAClatterThatEndsAtOnceDoesNotCutIn() {
        var b = BargeIn()
        for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
        XCTAssertFalse(feed(&b, -15, at: 1.0))
        XCTAssertFalse(feed(&b, -56, at: 1.05))
        XCTAssertFalse(feed(&b, -15, at: 1.3), "the hold starts again after a quiet reading")
    }

    /// A reading that falls between two syllables once started the count again: at a normal
    /// rhythm nothing he said stopped the voice.
    func testTheGapsBetweenSyllablesDoNotKeepThemFromCuttingIn() {
        // Readings that come late on a busy phone too.
        for (loud, quiet, tick) in [(4, 1, 0.05), (3, 1, 0.08), (3, 1, 0.1), (2, 1, 0.08), (4, 2, 0.055)] {
            var b = BargeIn()
            for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
            let firedAt = (0..<40).first { feed(&b, $0 % (loud + quiet) < loud ? -25 : -50, at: 1 + Double($0) * tick) }
            XCTAssertLessThan(Double(firedAt ?? 99) * tick, 0.9, "\(loud) loud, \(quiet) quiet, every \(tick) s")
        }
    }

    /// Short sounds with real quiet between them are not one stretch of talking.
    func testPairsOfKnocksOverTheVoiceAreNoTalk() {
        var b = BargeIn()
        for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
        for i in 0..<60 { XCTAssertFalse(feed(&b, i % 6 < 2 ? -15 : -55, at: 1 + Double(i) * 0.05), "reading \(i)") }
    }

    /// A sound that ended just before the voice is not the start of its first echo's count.
    func testASoundBeforeTheVoiceIsNotCountedWithItsEcho() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, i >= 36 ? -30 : -60, at: Double(i) * 0.05, playing: false) }
        var fired = 0
        for i in 0..<9 where feed(&b, i < 6 ? -60 : -15, at: 2 + Double(i) * 0.05) { fired += 1 }
        XCTAssertEqual(fired, 0, "0.15 s of talk before the voice and 0.1 s over it are not 0.25 s of it")
    }

    func testQuickKnocksOverTheVoiceAreNoTalk() {
        var b = BargeIn()
        for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
        for i in 0..<40 { XCTAssertFalse(feed(&b, i % 2 == 0 ? -15 : -55, at: 1 + Double(i) * 0.05), "knock \(i / 2)") }
    }

    func testTheUsualLevelDoesNotClimbWithTheirVoice() {
        var b = BargeIn()
        for i in 0..<20 { _ = feed(&b, -55, at: Double(i) * 0.05) }
        let usual = b.usualDB
        _ = feed(&b, -20, at: 1.0)
        XCTAssertEqual(b.usualDB, usual)
    }

    func testNothingCutsInWhileNothingPlays() {
        var b = BargeIn()
        for i in 0..<20 { XCTAssertFalse(feed(&b, -10, at: Double(i) * 0.05, playing: false)) }
        XCTAssertNil(b.usualDB)
    }

    /// Talking before the voice has made a sound, or right as it begins, is the person: it once
    /// taught the detector that they were the usual level, and nothing stopped the voice.
    func testTalkingAsTheVoiceBeginsCutsIn() {
        for start in [-0.5, -0.1, 0.1, 0.2] {
            var b = BargeIn()
            for i in 0..<40 { _ = feed(&b, -60, at: Double(i) * 0.05, playing: false) }
            var firedAt: Double?
            for i in stride(from: -0.5, to: 2.0, by: 0.05) {
                let level: Float = i >= start ? -19 : -60
                if b.feed(level: level, playing: i >= -0.2, sounding: i >= 0, at: t0.addingTimeInterval(3 + i)), firedAt == nil { firedAt = i }
            }
            XCTAssertNotNil(firedAt, "talking \(start) s after the voice began never stopped it")
            XCTAssertLessThan(firedAt ?? 9, max(start, -0.2) + 0.85)
        }
    }

    func testTheRoomBeforeTheVoiceIsNoTalk() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, -30, at: Double(i) * 0.05, playing: false) }
        XCTAssertNil(b.talkingSeconds(at: t0.addingTimeInterval(2.7)), "a loud room was taken for the person")
        for i in 0..<8 { _ = feed(&b, -14, at: 3 + Double(i) * 0.05, playing: false) }
        XCTAssertEqual(b.talkingSeconds(at: t0.addingTimeInterval(3.4)) ?? 0, 0.4, accuracy: 0.01)
        XCTAssertNil(b.talkingSeconds(at: t0.addingTimeInterval(4.2)), "they stopped a while ago")
    }

    func testTwoKnocksAreNoTalk() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, i == 30 || i == 38 ? -15 : -60, at: Double(i) * 0.05, playing: false) }
        XCTAssertNil(b.talkingSeconds(at: t0.addingTimeInterval(1.95)))
    }

    /// The tail of a sound just before the voice's first one does not make its echo the person.
    func testAnEchoGoesOnFromNothing() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, i == 39 ? -30 : -60, at: Double(i) * 0.05, playing: false) }
        for i in 0..<30 { XCTAssertFalse(feed(&b, -34, at: 2 + Double(i) * 0.05), "its own echo cut it, reading \(i)") }
    }

    func testThePlayedShareOfAPieceMapsOntoItsWords() {
        let ledger = PlayLedger()
        ledger.reset(generation: 1)
        ledger.beginPiece(start: 0, length: 10, generation: 1)
        ledger.scheduled(1_000, generation: 1)
        ledger.endPiece(generation: 1)
        ledger.beginPiece(start: 11, length: 10, generation: 1)
        ledger.scheduled(1_000, generation: 1)
        ledger.playedBuffer(500, generation: 1)
        XCTAssertEqual(ledger.position(generation: 1)?.char, 5)
        ledger.playedBuffer(750, generation: 1)
        let second = ledger.position(generation: 1)
        XCTAssertEqual(second?.piece, NSRange(location: 11, length: 10))
        XCTAssertEqual(second?.char, 13)
        XCTAssertFalse(ledger.finished(generation: 1), "the second piece is still being written")
        ledger.endPiece(generation: 1)
        ledger.playedBuffer(750, generation: 1)
        XCTAssertTrue(ledger.finished(generation: 1))
        XCTAssertNil(ledger.position(generation: 2), "an old generation says nothing")
    }

    func testTheWordAroundAnOffsetStaysInItsPiece() {
        let text = "Hello there.\nGeneral words"
        let piece = NSRange(location: 13, length: 13)
        XCTAssertEqual(DuplexSpeaker.word(in: text, at: 15, within: piece), NSRange(location: 13, length: 7))
        XCTAssertEqual(DuplexSpeaker.word(in: text, at: 2, within: piece).location, 13, "clamped into the piece")
    }

    func testALoudRoomFromTheFirstMomentIsLearnedNotTakenForThePerson() {
        var b = BargeIn()
        var fired = false
        for i in 0..<40 { fired = fired || feed(&b, -35, at: Double(i) * 0.05) }
        XCTAssertFalse(fired, "a cafe's noise cut the voice in")
        XCTAssertFalse(feed(&b, -12, at: 2.0))
        XCTAssertTrue(feed(&b, -12, at: 2.3), "the person, well above the room, still cuts in")
    }

    func testOldGenerationsDoNotMoveTheLedger() {
        let ledger = PlayLedger()
        ledger.reset(generation: 2)
        ledger.beginPiece(start: 0, length: 10, generation: 2)
        ledger.scheduleIfCurrent(1_000, generation: 1) { XCTFail("an old reading's sound was scheduled") }
        var scheduled = false
        ledger.scheduleIfCurrent(1_000, generation: 2) { scheduled = true }
        XCTAssertTrue(scheduled)
        ledger.playedBuffer(1_000, generation: 1)
        XCTAssertEqual(ledger.position(generation: 2)?.char, 0, "an old reading's sound counted")
    }

    // MARK: - Where the voice is, on screen and in what is reported

    func testTheWindowNeverSplitsAnEmojiOrAChineseCharacter() {
        let text = "Done \u{1F44D}\u{1F3FD} now.\n\u{6211}\u{770B}\u{8FC7}\u{4E86}"
        let ns = text as NSString
        for location in 0...ns.length {
            for length in 0...2 {
                let r = VoiceReading(id: "r", text: text, spoken: NSRange(location: location, length: min(length, ns.length - location)))
                let w = r.window(back: 3, ahead: 3)
                for part in [w.said, w.saying, w.toSay] {
                    XCTAssertFalse(part.unicodeScalars.contains { (0xD800...0xDFFF).contains($0.value) || $0.value == 0xFFFD },
                                   "a broken character at \(location)/\(length)")
                }
            }
        }
    }

    func testTheWindowStartsAtTheSentenceBeingSaid() {
        let text = "First one. Second sentence here."
        let at = (text as NSString).range(of: "sentence")
        let w = VoiceReading(id: "r", text: text, spoken: at).window()
        XCTAssertEqual(w.said, "Second ")
        XCTAssertEqual(w.saying, "sentence")
        XCTAssertEqual(w.toSay, " here.")
    }

    func testHeardLeavesOutTheRestOnScreenAndHalfCharacters() {
        let text = "Short answer.\n" + SpokenText.restOnScreen
        let done = VoiceReading(id: "r", text: text, spoken: NSRange(location: (text as NSString).length, length: 0))
        XCTAssertEqual(done.heard(leavingOut: SpokenText.restOnScreen), "Short answer.")
        XCTAssertEqual(done.heard, text, "an answer that itself ends with the sentence keeps it when Walnut added none")
        let emoji = "Yes \u{1F44D}\u{1F3FD} ok"
        let mid = VoiceReading(id: "r", text: emoji, spoken: NSRange(location: 5, length: 0))
        XCTAssertFalse(mid.heard.unicodeScalars.contains { $0.value == 0xFFFD })
        XCTAssertEqual(mid.heard, "Yes \u{1F44D}\u{1F3FD}", "the whole emoji, its skin tone too")
    }
}
