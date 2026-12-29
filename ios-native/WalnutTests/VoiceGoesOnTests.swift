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

    func testWhatTheyGoOnWithIsSentWhole() async {
        for (gap, roomDB): (Double, Float) in [(1.6, -65), (2.4, -65), (1.6, -44), (2.4, -44)] {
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

    /// Measured once, not a check: what is heard of the words they go on with, before and after.
    func testMeasureWhatIsHeardOfThem() async {
        for answered in [false, true] {
            for gap in [1.3, 1.6, 2.0, 3.0, 4.5] {
                var phones: [(String, SilentPhone)] = []
                for (roomDB, watched): (Float, Bool) in [(-65, false), (-65, true), (-44, false), (-44, true)] {
                    let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)))
                    p.hearsHowLong = true
                    p.hearsAfter = .milliseconds(1_160)
                    p.besideSays = .some(nil)
                    p.room.noiseDB = roomDB
                    if !watched { p.voice.goesOnWithin = 0 }
                    p.voice.begin()
                    phones.append(("room \(roomDB) \(watched ? "after" : "before")", p))
                }
                await waitUntil("listening") { phones.allSatisfy { $0.1.voice.phase == .listening } }
                let quiet = [Float](repeating: 0, count: Int(gap * SilentRoom.rate))
                for (_, p) in phones {
                    p.room.talk(SilentRoom.words(seconds: 1) + quiet + SilentRoom.words(seconds: 0.6))
                    guard answered else { continue }
                    Task {
                        while p.sent.isEmpty, !p.voice.isClosed { try? await Task.sleep(for: .milliseconds(20)) }
                        try? await Task.sleep(for: .seconds(1.5))
                        p.answer("The lights are on. The heating is set to come on at seven. The door is shut, and nobody is home yet.")
                    }
                }
                try? await Task.sleep(for: .seconds(gap + 6.5))
                for (name, p) in phones {
                    print("goes-on \(answered ? "answered 1.5 s later" : "no answer yet") | \(name) | gap \(gap) | sent \(p.sent) | kept \(p.voice.keptNote ?? "none") | said \(p.room.said.count)")
                    p.end()
                }
            }
        }
    }
}
