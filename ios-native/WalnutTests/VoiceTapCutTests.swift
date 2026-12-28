import XCTest
@testable import Walnut

/// A tap that stops the voice with nothing said after it stops only the part being read: a tap on a first
/// sentence ("I will look at the log first") left the whole answer, a minute later, unread (2026-12-28).
@MainActor
final class VoiceTapCutTests: XCTestCase {
    private var tempDir: URL!
    private let first = "I will look at the log of the last build first, and then at the one before it. "
    private var closed: String { first + "Both are long" }
    private var later: String { closed + "\n\nThe disk is full. It needs a clean-up. " }

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-tap-\(UUID().uuidString)", isDirectory: true)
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

    /// The first sentence is being read when they tap. `toolRuns`: the tool call after it began before that.
    private func tapOverTheFirstSentence(hears: String = "", toolRuns: Bool = false, listenFirst: TimeInterval = 6) async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        p.hears = [hears]
        p.voice.stopsOnAPhrase = { true }
        p.voice.listenFirstSeconds = listenFirst
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes(toolRuns ? closed : first)
        if toolRuns { p.voice.partClosed(closed) }
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        await p.voice.micTapped()
        XCTAssertFalse(p.voice.speaker.isSpeaking, "it talked on after the tap")
        await waitUntil("listening after the tap") { p.recorder.state == .recording }
        return p
    }

    private func readLater(_ p: SilentPhone) -> Bool { p.room.said.contains { $0.contains("clean-up") } }

    func testWithNothingSaidTheNextPartIsRead() async {
        for toolRuns in [false, true] {
            let p = await tapOverTheFirstSentence(toolRuns: toolRuns, listenFirst: 0.5)
            defer { p.end() }
            if !toolRuns {
                p.writes(closed)
                p.voice.partClosed(closed)
            }
            p.writes(later)
            await waitUntil("the later part") { readLater(p) }
            let all = p.room.said.joined(separator: "|")
            XCTAssertTrue(all.contains("The disk is full"), "the later part lost its opening: \(all)")
            XCTAssertFalse(all.contains("Both are long"), "the part they stopped was read on: \(all)")
            XCTAssertEqual(all.components(separatedBy: "look at the log").count - 1, 1, all)
            XCTAssertEqual(p.cuts, [], "nothing was said, and the session was told of a cut")
            XCTAssertEqual(p.sent, [])
        }
    }

    /// The page dropped the first part from its live text (it moved into a row).
    func testALaterPartThatStartsTheLiveTextOverIsReadToo() async {
        let p = await tapOverTheFirstSentence(listenFirst: 0.5)
        defer { p.end() }
        p.writes("The disk is full. It needs a clean-up. ")
        await waitUntil("the later part") { readLater(p) }
        XCTAssertEqual(p.cuts, [])
    }

    func testTheSamePartGoingOnIsNotRead() async {
        let p = await tapOverTheFirstSentence(listenFirst: 0.5)
        defer { p.end() }
        p.writes(later)
        p.answer(later)
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(p.room.said.count, 1, "\(p.room.said)")
    }

    func testATurnThatEndedWhileItListenedIsReadToItsEnd() async {
        let p = await tapOverTheFirstSentence(toolRuns: true, listenFirst: 1.5)
        defer { p.end() }
        p.writes(later)
        p.answer(closed, then: "The disk is full. It needs a clean-up.")
        XCTAssertFalse(readLater(p), "it was read over the take they had just opened")
        await waitUntil("the later part") { readLater(p) }
        await waitUntil("listening again") { p.voice.phase == .listening }
        XCTAssertEqual(p.room.said.filter { $0.contains("clean-up") }.count, 1, "\(p.room.said)")
        XCTAssertEqual(p.cuts, [])
    }

    func testNewWordsEndTheWholeTurnAndTellTheSession() async {
        let p = await tapOverTheFirstSentence(hears: "look at the server instead", toolRuns: true)
        defer { p.end() }
        XCTAssertEqual(p.cuts, [], "the session was told before anything was said")
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("their voice") { p.voice.takeHeardSpeech }
        p.writes(later)
        await waitUntil("sent") { p.sent == ["look at the server instead"] }
        XCTAssertEqual(p.cuts.count, 1, "the session was not told where they stopped it")
        p.writes(later + "And the cache is old. ")
        try? await Task.sleep(for: .seconds(1))
        XCTAssertEqual(p.room.said.count, 1, "the answer they cut was read on: \(p.room.said)")
    }

    func testAStopAloneEndsTheWholeTurnAndIsNotSent() async {
        let p = await tapOverTheFirstSentence(hears: "Stop.", toolRuns: true, listenFirst: 0.5)
        defer { p.end() }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("told") { p.cuts.count == 1 }
        await waitUntil("listening on") { p.voice.phase == .listening }
        p.writes(later)
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(p.room.said.count, 1, "\(p.room.said)")
        XCTAssertEqual(p.sent, [])
    }

    func testTheStopButtonEndsTheWholeTurnAndTellsAtOnce() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes(first)
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        p.voice.stopSpeaking()
        await waitUntil("told") { p.cuts.count == 1 }
        p.voice.partClosed(first)
        p.writes(first + "\n\nThe disk is full. It needs a clean-up. ")
        try? await Task.sleep(for: .seconds(1))
        XCTAssertEqual(p.room.said.count, 1, "\(p.room.said)")
    }

    func testAWholeAnswerCutByATapStaysCutAndIsToldWithTheNextWords() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.hears = ["and the heating"]
        p.voice.listenFirstSeconds = 0.5
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.answer("The lights are on. The heating is set to come on at seven.")
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        await p.voice.micTapped()
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(p.room.said.count, 1, "it read on: \(p.room.said)")
        XCTAssertEqual(p.cuts, [], "nothing was said yet")
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("sent") { p.sent == ["and the heating"] }
        XCTAssertEqual(p.cuts.count, 1)
    }

    /// The session writes faster than the voice reads.
    func testPartsWrittenBeforeTheTapAreReadAfterIt() async {
        let second = "The disk is full. It needs a clean-up."
        for over in [false, true] {
            let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
            defer { p.end() }
            p.voice.listenFirstSeconds = 0.5
            p.voice.begin()
            await waitUntil("listening") { p.voice.phase == .listening }
            p.writes(first)
            p.voice.partClosed(first)
            p.writes(first + "\n\n" + second)
            p.voice.partClosed(first + "\n\n" + second)
            p.writes(first + "\n\n" + second + "\n\nI cleared it. ")
            await waitUntil("reading") { p.voice.speaker.isSpeaking }
            if over { p.answer(first, then: second + "\n\nI cleared it.") }
            await p.voice.micTapped()
            XCTAssertFalse(p.voice.speaker.isSpeaking)
            await waitUntil("the parts after it") { p.voice.speaker.isSpeaking }
            await waitUntil("read to the end") { p.voice.speaker.reading?.text.contains("I cleared it") == true }
            let read = p.voice.speaker.reading?.text ?? ""
            XCTAssertTrue(read.hasPrefix("The disk is full"), "over \(over): \(read)")
            XCTAssertEqual(p.cuts, [])
        }
    }

    func testATapInTheLastPartReadsNothingMore() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.listenFirstSeconds = 0.5
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes("Yes. ")
        p.voice.partClosed("Yes.")
        p.writes("Yes.\n\n" + first)
        p.answer("Yes.", then: first)
        await waitUntil("in the last part") { (p.voice.speaker.reading?.spoken.location ?? 0) > 12 }
        await p.voice.micTapped()
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertFalse(p.voice.speaker.isSpeaking)
        XCTAssertEqual(p.voice.phase, .listening)
    }

    func testItListensAgainAfterACoughWhileTheToolRuns() async {
        let p = await tapOverTheFirstSentence(toolRuns: true)
        defer { p.end() }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("heard, no words") { p.takes.count == 1 }
        await waitUntil("listening again") { p.recorder.state == .recording }
        p.writes(later)
        await waitUntil("the later part") { readLater(p) }
        XCTAssertEqual(p.room.said.filter { $0.contains("look at the log") }.count, 1, "\(p.room.said)")
        XCTAssertEqual(p.cuts, [])
    }

    /// The tool runs on past the wait for their words: nothing is there to read yet.
    func testThePartTheyStoppedIsNotReadAgainWhileTheToolRuns() async {
        let part = "I look at the log of the last build. Then I look at the disk. Both take a while."
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.listenFirstSeconds = 0.5
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes(part)
        p.voice.partClosed(part)
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        await p.voice.micTapped()
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertFalse(p.voice.speaker.isSpeaking, "the part they stopped was read again: \(p.room.said)")
        XCTAssertEqual(p.recorder.state, .recording, "it stopped listening")
        p.writes(part + "\n\nThe disk is full. It needs a clean-up. ")
        await waitUntil("the later part") { readLater(p) }
        let all = p.room.said.joined(separator: "|")
        for once in ["last build", "The disk is full"] { XCTAssertEqual(all.components(separatedBy: once).count - 1, 1, "\(once): \(all)") }
        XCTAssertEqual(p.cuts, [])
    }

    func testALaterPartKeptByAPauseIsReadAfterTheResume() async {
        for over in [false, true] {
            let p = await tapOverTheFirstSentence(toolRuns: true)
            defer { p.end() }
            p.writes(later)
            XCTAssertEqual(p.voice.streamTurn?.heldForTake, true)
            if over { p.answer(closed, then: "The disk is full. It needs a clean-up.") }
            await p.voice.micTapped()
            await waitUntil("paused") { p.voice.pausedByPerson && p.recorder.state == .idle }
            XCTAssertFalse(readLater(p), "it was read into the pause")
            p.voice.listenFirstSeconds = 0.5
            await p.voice.micTapped()
            await waitUntil("the later part, over \(over)") { readLater(p) }
            XCTAssertEqual(p.room.said.filter { $0.contains("look at the log") }.count, 1, "\(p.room.said)")
        }
    }

    func testAStopLastsThroughAPauseAndAResume() async {
        let p = await tapOverTheFirstSentence(hears: "Stop.", toolRuns: true, listenFirst: 0.5)
        defer { p.end() }
        p.hears.append("")
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("told") { p.cuts.count == 1 }
        await waitUntil("listening on") { p.voice.phase == .listening }
        await p.voice.micTapped()
        await waitUntil("paused") { p.voice.pausedByPerson && p.recorder.state == .idle }
        await p.voice.micTapped()
        await waitUntil("listening once more") { p.recorder.state == .recording }
        p.writes(later)
        p.voice.partClosed(later)
        p.writes(later + "\n\nAnd the cache is old. ")
        try? await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(p.room.said.count, 1, "read after a stop: \(p.room.said)")
        XCTAssertEqual(p.sent, [])
    }

    func testWordsTheLinkLostHoldTheLaterPart() async {
        let p = await tapOverTheFirstSentence(hears: "look at the server instead", toolRuns: true, listenFirst: 0.5)
        defer { p.end() }
        p.link.pathChanged(SilentPhone.noLink)
        p.loses = 1
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("the take waits") { p.voice.lostTakes.count == 1 }
        p.writes(later)
        try? await Task.sleep(for: .seconds(1))
        XCTAssertEqual(p.room.said.count, 1, "read before their words were heard: \(p.room.said)")
        p.link.pathChanged(SilentPhone.cellular)
        await waitUntil("sent") { p.sent == ["look at the server instead"] }
        XCTAssertEqual(p.cuts.count, 1)
    }

    /// The first flush of the new live text is a word the old one holds too.
    func testALaterPartThatOpensWithAWordOfTheOldOneIsReadWhole() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.listenFirstSeconds = 0.5
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.writes("I look at the log. The last build is in it, and the one before it. ")
        await waitUntil("reading") { p.voice.speaker.isSpeaking }
        await p.voice.micTapped()
        p.writes("The")
        p.writes("The disk is full. It needs a clean-up. ")
        await waitUntil("the later part") { readLater(p) }
        XCTAssertTrue(p.room.said.contains { $0.hasPrefix("The disk is full") }, "\(p.room.said)")
    }

    func testThePageTellsWhereAPartEnds() throws {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "tap-parts"), transport: MockSessionSendTransport())
        var parts: [String] = []
        store.onPartClosed = { parts.append($0) }
        let tool = SSEEvent(id: nil, event: "tool", data: #"{"name":"Bash","toolUseId":"t1"}"#)
        store.handle(SSEEvent(id: nil, event: "text-delta", data: #"{"delta":"I will look first."}"#))
        store.handle(tool)
        XCTAssertEqual(parts, ["I will look first."])
        // The stream comes back: a snapshot of the turn, then its newest calls once more.
        let snapshot = ScriptedSSE.Snapshot(blocks: [
            .init(content: "I will look first."), .init(type: "tool_call", name: "Bash", status: "done"),
            .init(content: "The disk is full."), .init(type: "tool_call", name: "Bash", status: "done"),
            .init(content: "I cleared it"),
        ])
        store.handle(SSEEvent(id: nil, event: "snapshot", data: String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self)))
        store.handle(tool)
        XCTAssertEqual(parts, ["I will look first.", "I will look first.\n\nThe disk is full."])
    }
}
