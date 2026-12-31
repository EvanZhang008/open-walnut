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

    /// "Stop." from a metre away is loud for 0.2 s, not 0.25 (2026-12-29: it stopped the voice one time in three).
    /// A knock as long does not stop it, nor a voice as soft as a television across the room.
    func testAShortWordStopsItAndASoundWithNoPitchOrASoftVoiceDoesNot() {
        for (level, voiced, stops) in [(Float(-34), true, true), (-34, false, false), (-40, true, false)] {
            var b = BargeIn()
            var fired = false
            for i in 0..<60 {
                let talks = (30..<35).contains(i)
                fired = b.feed(level: talks ? level : -58, playing: true, at: t0.addingTimeInterval(Double(i) * 0.05), voiced: { voiced }) || fired
            }
            XCTAssertEqual(fired, stops, "\(level) dB, voiced \(voiced)")
        }
    }

    func testAVoiceHasAPitchAndNoiseHasNone() {
        let n = VoicePitch.samples
        for hz in [90.0, 140, 220, 330] {
            var voice = [Float](repeating: 0, count: n)
            for overtone in 1...4 {
                let step = 2 * Double.pi * hz * Double(overtone) / 16_000
                for i in 0..<n { voice[i] += Float(sin(Double(i) * step)) * 0.01 / Float(overtone) }
            }
            XCTAssertTrue(VoicePitch.isIn(voice), "\(hz) Hz")
            // The same 5 dB over the noise around it.
            let power = voice.reduce(0) { $0 + $1 * $1 } / Float(n)
            let around = (3 * power / pow(10, 0.5)).squareRoot()
            let soft = voice.map { $0 + Float.random(in: -around...around) }
            XCTAssertTrue(VoicePitch.isIn(soft, repeats: VoicePitch.soft), "\(hz) Hz, soft")
        }
        var seed: UInt32 = 42
        for _ in 0..<20 {
            let noise = (0..<n).map { _ -> Float in
                seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5
                return Float(seed) / Float(UInt32.max) - 0.5
            }
            XCTAssertFalse(VoicePitch.isIn(noise, repeats: VoicePitch.soft))
        }
        XCTAssertFalse(VoicePitch.isIn([]))
        XCTAssertFalse(VoicePitch.isIn([Float](repeating: 0, count: n)))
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

    /// A phone that leaves much of its own voice in the microphone: a loud syllable comes back over the
    /// lowest level a person counts from. Known for what it is, it stops nothing; he still does.
    func testItsOwnLoudSyllablesAreNotThePersonAndHeStillIs() {
        func firedAt(_ his: Float?, knowsItself: Bool) -> Double? {
            var b = BargeIn()
            for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
            for i in 0..<100 {
                let at = Double(i) * 0.05
                // 0.3 s loud, 0.1 s soft; 20 dB quieter in the microphone.
                let own: Float = i % 8 < 6 ? -8 : -40
                let level = max(own - 20, at >= 2 ? his ?? -62 : -62)
                if b.feed(level: level, playing: true, own: knowsItself ? own : nil, at: t0.addingTimeInterval(2 + at)) { return at }
            }
            return nil
        }
        XCTAssertNotNil(firedAt(nil, knowsItself: false), "this echo is no test of it")
        XCTAssertNil(firedAt(nil, knowsItself: true), "its own voice stopped it")
        let his = firedAt(-18, knowsItself: true)
        XCTAssertGreaterThanOrEqual(his ?? 0, 2)
        XCTAssertLessThan(his ?? 9, 2.6, "he did not stop it")
    }

    /// He talks in the voice's first moment, which is often soft: taken for the voice's own echo, he
    /// would have to be louder than a phone can hear from then on.
    func testTalkingInItsFirstMomentStillStopsIt() {
        for start in [0.0, 0.05, 0.1, 0.2] {
            var b = BargeIn()
            for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
            let firedAt = (0..<60).map { Double($0) * 0.05 }.first { at in
                let own: Float = at < 0.1 ? -36 : -12
                return b.feed(level: at >= start ? -16 : -58, playing: true, own: own, at: t0.addingTimeInterval(2 + at))
            }
            XCTAssertLessThan(firedAt ?? 99, start + 0.9, "talking \(start) s in never stopped it")
        }
    }

    /// Once it is known how much of the voice comes back, a short word said just as the next reading begins
    /// stops it: it was taken for the voice's own start, and lost. The voice's start alone does not.
    func testAWordAsAKnownVoiceBeginsStopsItAndItsOwnStartDoesNot() {
        for talks in [true, false] {
            var b = BargeIn()
            var at = 0.0, fired = false
            func hear(_ seconds: Double, _ level: Float, playing: Bool) {
                for _ in 0..<Int(seconds / 0.05) {
                    at += 0.05
                    fired = b.feed(level: level, playing: playing, own: playing ? -12 : nil, at: t0.addingTimeInterval(at), voiced: { true }) || fired
                }
            }
            hear(1, -62, playing: false)
            hear(4, -50, playing: true)
            hear(1, -62, playing: false)
            XCTAssertFalse(fired)
            hear(0.35, talks ? -22 : -50, playing: true)
            XCTAssertEqual(fired, talks)
        }
    }

    /// What an earlier voice mode learned lets the very first reading tell a person from itself; the start of
    /// the echo canceller, when more comes back for a moment, is not one.
    func testTheFirstReadingStartsWithWhatAnEarlierVoiceModeLearned() {
        for talks in [true, false] {
            var b = BargeIn()
            b.microphoneStarted()
            b.outputChanged(knownLeakDB: -38)
            for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
            let fired = (0..<40).contains { i in
                let settling: Float = i < 8 ? 12 - Float(i) * 1.5 : 0
                return b.feed(level: talks && i < 7 ? -22 : -50 + settling, playing: true, own: -12,
                              at: t0.addingTimeInterval(2 + Double(i) * 0.05), voiced: { true })
            }
            XCTAssertEqual(fired, talks)
            XCTAssertEqual(b.leakDB ?? 0, -38, accuracy: 1, "the settling start taught it")
        }
    }

    /// Kept too low, the voice stops itself at the start of each voice mode and is taken for a person; kept too
    /// high, the person has to shout. Neither lasts.
    func testAKeptValueThatIsWrongIsRightAgainInAFewReadings() {
        for wrong: Float in [-46, -2] {
            var leaks = VoiceLeaks(), stops = 0
            leaks.learn(.init(leakDB: wrong, inQuiet: true), output: "Speaker", volume: 50)
            for _ in 0..<8 {
                var b = BargeIn()
                b.microphoneStarted()
                b.outputChanged(knownLeakDB: leaks.leakDB(output: "Speaker", volume: 50))
                for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
                var stopped = false
                for i in 0..<100 where b.feed(level: i % 8 < 6 ? -30 : -55, playing: true, own: i % 8 < 7 ? -8 : -40,
                                              at: t0.addingTimeInterval(2 + Double(i) * 0.05), voiced: { true }) {
                    stopped = true
                    stops += 1
                    break
                }
                _ = feed(&b, -62, at: 8, playing: false)
                if let measured = b.measured { leaks.learn(measured, output: "Speaker", volume: 50) }
                else if stopped { leaks.stopped(output: "Speaker", volume: 50) }
            }
            XCTAssertLessThanOrEqual(stops, VoiceLeaks.mostStops, "\(wrong)")
            XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 50) ?? 0, -22, accuracy: 4, "\(wrong)")
        }
    }

    /// He cuts in early every time: what is asked of him does not grow without end.
    func testStoppingEveryReadingEarlyDoesNotRaiseWhatIsAsked() {
        var leaks = VoiceLeaks()
        leaks.learn(.init(leakDB: -38, inQuiet: true), output: "Speaker", volume: 50)
        for _ in 0..<20 {
            leaks.stopped(output: "Speaker", volume: 50)
            XCTAssertLessThanOrEqual(leaks.leakDB(output: "Speaker", volume: 50) ?? -38, -32)
        }
    }

    /// On a street the street is all the microphone hears: that is no measure of what comes back, only its most.
    func testAStreetRaisesNothingThatWasKept() {
        var leaks = VoiceLeaks()
        leaks.learn(.init(leakDB: -38, inQuiet: true), output: "Speaker", volume: 50)
        leaks.learn(.init(leakDB: -25, inQuiet: false), output: "Speaker", volume: 50)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 50), -38)
        leaks.learn(.init(leakDB: -25, inQuiet: true), output: "Speaker", volume: 50)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 50), -35, "somebody may have talked all through it")
        leaks.learn(.init(leakDB: -40, inQuiet: true), output: "Speaker", volume: 50)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 50), -40)
        leaks.learn(.init(leakDB: -25, inQuiet: false), output: "Speaker", volume: 45)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 45), -40, "one key press softer, on a street")
        leaks.learn(.init(leakDB: -25, inQuiet: false), output: "Earphones", volume: 50)
        XCTAssertNil(leaks.leakDB(output: "Earphones", volume: 50), "a street alone tells nothing")
    }

    /// A street raised it for the reading it was heard in: the next one is as easy to talk over as the first.
    func testAReadingOnAStreetLeavesTheNextOneAsItWas() {
        var b = knowsItsVoice()
        read(&b, room: -42, at: 0, level: { $0 % 40 < 8 ? -32 : -44 }) { XCTAssertGreaterThan($0.leakDB ?? -99, -35, "the street passes for the voice while it is read") }
        XCTAssertEqual(b.leakDB, -38)
    }

    /// Kept too low, and it came back clear of the room: that is the voice, and it does not stop itself next time.
    func testWhatStoodClearOfTheRoomIsCarriedOn() {
        for room: Float in [-62, -52] {
            var b = knowsItsVoice()
            read(&b, room: room, at: 0, level: { $0 % 8 < 6 ? -39 : -55 })
            XCTAssertGreaterThan(b.leakDB ?? -99, -33, "room \(room)")
        }
    }

    /// The new volume is told a moment after the answer began: what came back at the old one caps nothing.
    func testALouderVolumeToldAsItIsReadIsNotHeldToTheOldOne() {
        for known: Float? in [-28, nil] {
            var b = knowsItsVoice()
            for i in 0..<40 { _ = feed(&b, -58, at: Double(i) * 0.05, playing: false) }
            _ = b.feed(level: -58, playing: true, own: -8, at: t0.addingTimeInterval(2))
            b.outputChanged(knownLeakDB: known)
            for i in 1..<40 { _ = b.feed(level: i < 30 ? -39 : -10, playing: true, own: -8, at: t0.addingTimeInterval(2 + Double(i) * 0.05), voiced: { true }) }
            _ = feed(&b, -58, at: 4.1, playing: false)
            XCTAssertNotEqual(b.leakDB, -38, "known \(String(describing: known))")
        }
    }

    /// A car or a door stopped it: that says nothing about the voice. Three in a row do: it may be the voice itself.
    func testASoundWithNoWordsForgetsNothingAtOnce() {
        var b = knowsItsVoice()
        XCTAssertFalse(b.stoppedByASound())
        XCTAssertFalse(b.stoppedByASound())
        XCTAssertEqual(b.leakDB, -38)
        read(&b, room: -62, at: 0, level: { _ in -50 })
        XCTAssertFalse(b.stoppedByASound(), "one was read to its end since")
        XCTAssertFalse(b.stoppedByASound())
        XCTAssertTrue(b.stoppedByASound())
        XCTAssertNil(b.leakDB)
    }

    private func knowsItsVoice() -> BargeIn {
        var b = BargeIn()
        b.microphoneStarted()
        b.outputChanged(knownLeakDB: -38)
        return b
    }

    /// 2 s of the room, 5 s of the voice at -8 dB, and the room again.
    private func read(_ b: inout BargeIn, room: Float, at: Double, level: (Int) -> Float, during: (BargeIn) -> Void = { _ in }) {
        for i in 0..<40 { _ = feed(&b, room, at: at + Double(i) * 0.05, playing: false) }
        for i in 0..<100 { XCTAssertFalse(b.feed(level: level(i), playing: true, own: -8, at: t0.addingTimeInterval(at + 2 + Double(i) * 0.05))) }
        during(b)
        _ = feed(&b, room, at: at + 7.1, playing: false)
    }

    /// Kept for each place the voice comes out of and volume; one from a much louder phone would ask them to shout.
    func testWhatComesBackIsKeptByOutputAndVolume() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "voice-leaks-\(UUID().uuidString)"))
        var leaks = VoiceLeaks.kept(in: defaults)
        XCTAssertNil(leaks.leakDB(output: "Speaker", volume: 50))
        leaks.learn(.init(leakDB: -38, inQuiet: true), output: "Speaker", volume: 50)
        leaks.learn(.init(leakDB: -20, inQuiet: true), output: "Speaker", volume: 100)
        leaks.keep(in: defaults)
        leaks = VoiceLeaks.kept(in: defaults)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 50), -38)
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 44), -38)
        XCTAssertNil(leaks.leakDB(output: "Speaker", volume: 56), "more comes back at a louder volume")
        XCTAssertNil(leaks.leakDB(output: "Speaker", volume: 25))
        XCTAssertNil(leaks.leakDB(output: "Earphones", volume: 50))
        leaks.forget(output: "Speaker", volume: 50)
        XCTAssertNil(leaks.leakDB(output: "Speaker", volume: 50))
        XCTAssertEqual(leaks.leakDB(output: "Speaker", volume: 100), -20)
    }

    /// What a reading told holds for the next one, until the volume or the headset changes.
    func testHowMuchComesBackIsKeptForTheNextReading() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
        for i in 0..<60 { XCTAssertFalse(b.feed(level: -30, playing: true, own: -10, at: t0.addingTimeInterval(2 + Double(i) * 0.05))) }
        for i in 0..<20 { _ = feed(&b, -62, at: 5 + Double(i) * 0.05, playing: false) }
        XCTAssertEqual(b.leakDB ?? 0, -20, accuracy: 3)
        // He talks from its first moment: taught before, it does not take him for its echo.
        let firedAt = (0..<40).map { Double($0) * 0.05 }.first { b.feed(level: -18, playing: true, own: -10, at: t0.addingTimeInterval(6 + $0)) }
        XCTAssertLessThan(firedAt ?? 99, 0.7)
        b.forgetLeak()
        XCTAssertEqual(b.leakDB ?? 0, -20, accuracy: 8, "a reading that goes on keeps what it has")
        _ = feed(&b, -62, at: 9, playing: false)
        XCTAssertNil(b.leakDB)
    }

    /// More comes back than before (a hand over the phone): it may stop itself once, not every time.
    func testItStopsItselfOnceNotEveryTime() {
        var b = BargeIn()
        var stops = 0
        for reading in 0..<6 {
            let from = Double(reading) * 10
            for i in 0..<40 { _ = feed(&b, -62, at: from + Double(i) * 0.05, playing: false) }
            for i in 0..<100 where b.feed(level: (i % 8 < 6 ? -8 : -40) - (reading == 0 ? 42 : 24), playing: true,
                                          own: i % 8 < 7 ? -8 : -40, at: t0.addingTimeInterval(from + 2 + Double(i) * 0.05)) {
                stops += 1
                _ = feed(&b, -62, at: from + 8, playing: false)
                b.forgetLeak()
                break
            }
        }
        XCTAssertLessThanOrEqual(stops, 1)
        XCTAssertGreaterThan(stops, 0, "this change is no test of it")
    }

    /// A long answer holds nearly every pair of letters: only what was being said counts.
    func testHisWordsOverALongAnswerAreHis() {
        let answer = """
        I looked at the three quotes for the kitchen counters. The first one is from the shop on Pine Street, and it \
        includes the sink cutout, the backsplash and taking the old counter away. The second costs a little less, but the \
        installer wants you to remove the old one yourself before they come. The third is still missing a price for the \
        edges, so I would ask them about that before you decide anything. If the date matters most, the first shop can start \
        in two weeks, while the others said about a month. I also checked the photos you sent me: the wall behind the stove \
        is not quite straight, so whoever does the work should measure it again before they cut the stone. Would you like me \
        to write to the contractor and ask which of these days would work, or should I first put everything into one table so \
        that you can compare them on your phone tonight?
        """
        let his = ["what about the staging one", "no, take the second one", "write to him tomorrow", "how much is the first",
                   "wait, which shop was that", "send it to my phone instead"]
        var wrong = 0, itself = 0, at = 0
        for place in stride(from: 40, to: (answer as NSString).length - 80, by: 45) {
            at += 1
            let said = BargeIn.said(of: answer, at: NSRange(location: place, length: 5))
            wrong += his.filter { BargeIn.onlyItself(heard: $0, said: said) }.count
            itself += BargeIn.onlyItself(heard: (answer as NSString).substring(with: NSRange(location: place - 15, length: 25)), said: said) ? 1 : 0
        }
        XCTAssertLessThanOrEqual(wrong, at * his.count / 30, "his own words passed for the voice's")
        XCTAssertEqual(itself, at, "its own words passed for his")
    }

    func testOnlyItsOwnWordsAreItself() {
        let said = "Okay, the labels for the bookshelf, let me look at that."
        for heard in ["", " ", "labels for the bookshelf", "Let me look at that"] {
            XCTAssertTrue(BargeIn.onlyItself(heard: heard, said: said), heard)
        }
        for heard in ["no, the staging one", "stop", "\u{505C}\u{4E00}\u{4E0B}", "what about the deploy"] {
            XCTAssertFalse(BargeIn.onlyItself(heard: heard, said: said), heard)
        }
        XCTAssertTrue(BargeIn.onlyItself(heard: "\u{6211}\u{770B}\u{4E00}\u{4E0B}", said: "\u{597D}\u{FF0C}\u{6211}\u{770B}\u{4E00}\u{4E0B}\u{4E66}\u{67B6}"))
    }

    /// Nothing over the bar teaches, so a loud echo has to be learned in the reading's start.
    func testALoudEchoDoesNotStopTheFirstReading() {
        for (loud, soft) in [(Float(-25), Float(-25)), (-27, -53)] {
            var b = BargeIn()
            for i in 0..<40 { _ = feed(&b, -62, at: Double(i) * 0.05, playing: false) }
            for i in 0..<70 {
                let own: Float = loud == soft ? -12 : -8
                let level = i % 8 < 6 ? loud : soft
                XCTAssertFalse(b.feed(level: level, playing: true, own: own, at: t0.addingTimeInterval(2 + Double(i) * 0.05)), "\(loud) dB, reading \(i)")
            }
        }
    }

    /// An echo louder than the start may teach stops the voice once; the next reading knows better.
    func testAVeryLoudEchoStopsItOnceAndNotAgain() {
        var b = BargeIn(), stops: [Int] = []
        for turn in 0..<4 {
            let at = Double(turn) * 10
            for i in 0..<40 { _ = feed(&b, -62, at: at + Double(i) * 0.05, playing: false) }
            for i in 0..<70 where b.feed(level: -22, playing: true, own: -12, at: t0.addingTimeInterval(at + 2 + Double(i) * 0.05)) {
                stops.append(turn)
                b.forgetLeak(itself: true)
                break
            }
        }
        XCTAssertEqual(stops, [0])
    }

    func testAnEchoUnderTheRoomTeachesNothing() {
        var b = BargeIn()
        for i in 0..<40 { _ = feed(&b, -45, at: Double(i) * 0.05, playing: false) }
        for i in 0..<40 { XCTAssertFalse(b.feed(level: -45, playing: true, own: i % 8 < 6 ? -8 : -40, at: t0.addingTimeInterval(2 + Double(i) * 0.05))) }
        XCTAssertNil(b.leakDB, "the room passed for its own voice, and he would have to shout")
    }

    func testTheLedgerKnowsHowLoudItsLastMomentsWere() throws {
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: PlayLedger.rate, channels: 1))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 22_050))
        buffer.frameLength = 22_050
        // Half a second at -6 dB, half a second at -46.
        for i in 0..<22_050 { buffer.floatChannelData![0][i] = i < 11_025 ? 0.5 : 0.005 }
        let ledger = PlayLedger()
        ledger.reset(generation: 1)
        XCTAssertNil(ledger.level(generation: 1), "nothing was handed over")
        ledger.beginPiece(start: 0, length: 10, generation: 1)
        ledger.scheduleIfCurrent(buffer.frameLength, levels: PlayLedger.levels(of: buffer), generation: 1) {}
        let now = Date()
        XCTAssertEqual(ledger.level(generation: 1, at: now.addingTimeInterval(0.4)) ?? 0, -6, accuracy: 0.5)
        XCTAssertEqual(ledger.level(generation: 1, at: now.addingTimeInterval(0.7)) ?? 0, -6, accuracy: 0.5, "it is still coming back")
        XCTAssertEqual(ledger.level(generation: 1, at: now.addingTimeInterval(0.95)) ?? 0, -46, accuracy: 0.5)
        ledger.playedBuffer(buffer.frameLength, generation: 1)
        XCTAssertEqual(ledger.level(generation: 1, at: now.addingTimeInterval(9)) ?? 0, -160)
        XCTAssertNil(ledger.level(generation: 2))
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

    /// The window is cut by character count, so its edges must move to word boundaries: a cut inside
    /// a word would show half of it ("ange" for "change") at the front.
    func testTheWindowShowsWholeWords() {
        let text = "Done. On your own computer I would make the change, run the tests and report back with a summary of it"
        let words = Set(text.split(separator: " ").map(String.init))
        for word in text.split(separator: " ") {
            let r = VoiceReading(id: "r", text: text, spoken: NSRange(word.startIndex..<word.endIndex, in: text))
            let w = r.window(back: 30, ahead: 25)
            for shown in (w.said + w.saying + w.toSay).split(separator: " ") {
                XCTAssertTrue(words.contains(String(shown)), "half a word at \(r.spoken.location): \(shown)")
            }
            XCTAssertEqual(w.saying, String(word))
            XCTAssertLessThanOrEqual((w.said as NSString).length, 30)
        }
        // Chinese has no spaces: it still goes back as far as it may.
        let chinese = String(repeating: "\u{6211}\u{770B}", count: 40)
        let w = VoiceReading(id: "c", text: chinese, spoken: NSRange(location: 60, length: 2)).window(back: 30, ahead: 20)
        XCTAssertEqual((w.said as NSString).length, 30)
        XCTAssertEqual((w.toSay as NSString).length, 18)
    }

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

    func testALongAnswerIsSaidInPartsThatKnowTheirPlace() {
        let long = (1...80).map { "Sentence \($0) costs 3.5 of \u{1F44D}\u{1F3FD} them." }.joined(separator: " ")
        let zh = String(repeating: "\u{6211}\u{770B}\u{8FC7}\u{4E86}\u{3002}", count: 200)
        for text in [long, zh, "Short.", String(repeating: "a", count: 900)] {
            let parts = SpokenText.parts(of: text)
            XCTAssertEqual(parts.map(\.text).joined(), text, "every character once")
            for part in parts {
                XCTAssertEqual((text as NSString).substring(with: NSRange(location: part.start, length: part.text.utf16.count)), part.text)
                XCTAssertFalse(part.text.hasSuffix("3."), "a number is never cut in two")
            }
        }
        XCTAssertGreaterThan(SpokenText.parts(of: long).count, 5)
        XCTAssertGreaterThan(SpokenText.parts(of: zh).count, 3)
        XCTAssertEqual(SpokenText.parts(of: "Short. Answer.").count, 1)
    }

    func testTheReportOfWhatWasHeardFitsTheServersCount() {
        let heard = String(repeating: "a", count: 3990) + String(repeating: "\u{1F44D}\u{1F3FD}", count: 20)
        let sent = WalnutAPI.end(of: heard, units: 4000)
        XCTAssertLessThanOrEqual(sent.utf16.count, 4000)
        XCTAssertTrue(heard.hasSuffix(sent))
        XCTAssertEqual(WalnutAPI.end(of: "Yes.", units: 4000), "Yes.")
    }

    func testHeardNeverEndsInHalfACharacter() {
        let emoji = "Yes \u{1F44D}\u{1F3FD} ok"
        let mid = VoiceReading(id: "r", text: emoji, spoken: NSRange(location: 5, length: 0))
        XCTAssertFalse(mid.heard.unicodeScalars.contains { $0.value == 0xFFFD })
        XCTAssertEqual(mid.heard, "Yes \u{1F44D}\u{1F3FD}", "the whole emoji, its skin tone too")
    }
}
