import XCTest
@testable import Walnut

/// The session answers beside its running step (`VoiceModeController+Beside.swift`), and is listened to while it
/// works: the real engine, speaker, take and controller in a room made of numbers.
@MainActor
final class VoiceBesideTests: XCTestCase {
    private var tempDir: URL!
    private let beside = "The build is still running, about two minutes more."

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-beside-\(UUID().uuidString)", isDirectory: true)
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

    /// The session has read its first sentence aloud and runs a step.
    private func working(says: String??) async -> SilentPhone {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        // No step runs yet when the first message goes out: the server has nothing to say beside it.
        p.besideSays = says.map { _ in nil }
        p.voice.workQuietSeconds = 0.4
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent") { p.sent.count == 1 }
        p.writes("I am building it now. ")
        await waitUntil("the first sentence") { p.room.said.count == 1 && !p.voice.speaker.isSpeaking }
        p.besideSays = says
        return p
    }

    private func talk(_ p: SilentPhone) async {
        let before = p.sent.count
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("sent") { p.sent.count == before + 1 }
    }

    func testSaidDuringAStepItIsAnsweredBesideItAndTheAnswerComesAfter() async {
        let p = await working(says: beside)
        defer { p.end() }
        await talk(p)
        await waitUntil("the words beside the step") { p.room.said.last == self.beside }
        XCTAssertEqual(p.besideAsked.last, "turn on the lights")
        XCTAssertEqual(p.besideShown.last, "turn on the lights > \(beside)")
        await waitUntil("listening again") { p.voice.phase == .listening }
        p.answer("The build is done.")
        await waitUntil("the answer") { p.room.said.last == "The build is done." }
        XCTAssertEqual(p.room.said.filter { $0 == beside }.count, 1)
        XCTAssertEqual(p.cuts, [])
    }

    /// The take that stands by gives way to the session's next words, all of them.
    func testWhatTheSessionSaysNextIsReadWhole() async {
        let p = await working(says: beside)
        defer { p.end() }
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        XCTAssertEqual(p.voice.cardState(working: true, needsAnswer: false).works, true)
        p.writes("I am building it now. The build is done. ")
        await waitUntil("the next sentence") { p.room.said.last?.contains("The build is done") == true }
        await waitUntil("listening again") { p.voice.phase == .listening }
        p.answer("I am building it now. The build is done. All tests passed.")
        await waitUntil("the last one") { p.room.said.last?.contains("All tests passed") == true }
        XCTAssertEqual(p.room.said.joined(separator: "|").components(separatedBy: "The build is done").count - 1, 1)
        XCTAssertNil(p.voice.keptNote, "a take nobody spoke into was kept")
    }

    /// Its own answer lands while the words beside the step are read: after them, not over them.
    func testTheAnswerWaitsForTheWordsBesideTheStep() async {
        let p = await working(says: beside)
        defer { p.end() }
        await talk(p)
        await waitUntil("the words beside the step") { p.room.said.last == self.beside }
        p.answer("The build is done.")
        await waitUntil("the answer") { p.room.said.last == "The build is done." }
        XCTAssertEqual(p.cuts, [])
    }

    /// The answer begins as the words beside the step end: what comes back of those is not the person, however
    /// softly the person talks.
    func testAnAnswerRightAfterAnotherReadingIsNotStoppedByThatOnesEcho() async {
        let p = await working(says: beside)
        defer { p.end() }
        p.room.echoDB = -36
        await talk(p)
        await waitUntil("the words beside the step") { p.room.said.last == self.beside }
        p.duplex.theirDB = -34
        p.answer("The build is done.")
        await waitUntil("the answer") { p.room.said.last == "The build is done." }
        await waitUntil("its end") { p.voice.phase == .listening || p.voice.phase == .ready }
        XCTAssertEqual(p.cuts, [])
        XCTAssertEqual(p.sent.count, 2)
    }

    /// A car goes by as the words come: they are said once its take holds nothing.
    func testASoundOnlyHoldsTheWordsUp() async {
        let p = await working(says: beside)
        defer { p.end() }
        p.besideHolds = true
        await talk(p)
        await waitUntil("listening on") { p.voice.phase == .listening }
        p.hears = [""]
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("hearing it") { p.voice.takeHeardSpeech }
        p.besideHolds = false
        await waitUntil("the words beside the step") { p.room.said.last == self.beside }
        XCTAssertEqual(p.cuts, [])
    }

    /// The turn ends while a sound's take is being heard: its last words are read after it.
    func testTheEndThatCameWhileASoundWasHeardIsRead() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.hears = [""]
        p.hearsAfter = .milliseconds(500)
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("being heard") { p.voice.phase == .transcribing }
        p.answer("I am building it now. All tests passed.")
        await waitUntil("the end of it") { p.room.said.last?.contains("All tests passed") == true }
    }

    /// The session writes on under their words: it is told how far they heard it.
    func testWhatWasWrittenUnderTheirWordsIsToldAsUnheard() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        p.writes("I am building it now. Two tests failed. ")
        await waitUntil("sent") { p.sent.count == 2 }
        XCTAssertEqual(p.cuts.count, 1)
        XCTAssertFalse(p.cuts.first?.contains("Two tests failed") ?? true, "\(p.cuts)")
        XCTAssertEqual(p.unheard, ["Two tests failed."])
    }

    /// The link drops under words said during a step: they go out once it is back, not at the step's end.
    func testWordsTheLinkLostGoOutWhileItStillWorks() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        p.voice.serverAnswers = { true }
        p.voice.linkRetryAfter = 0.3
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.loses = 1
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("asked for again and sent") { p.sent.count == 2 }
    }

    /// An even noise, with no gap a floor could be read from.
    private func street(_ seconds: Double, db: Float) -> [Float] {
        let loud = SilentRoom.amplitude(db)
        return (0..<Int(seconds * SilentRoom.rate)).map { loud * Float(sin(2 * .pi * 200 * Double($0) / SilentRoom.rate)) }
    }

    /// The session is quiet, and an answer nobody asked for just now lands as they talk: theirs goes first, and the
    /// session is told which words they never heard.
    func testAnAnswerThatLandsAsTheyTalkIsToldAsUnheard() async {
        let p = SilentPhone(store: VoiceRecordingStore(baseDir: tempDir))
        defer { p.end() }
        p.voice.begin()
        await waitUntil("listening") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 2))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        p.writes("The nightly build failed. ")
        p.answer("The nightly build failed.")
        await waitUntil("sent") { p.sent.count == 1 }
        XCTAssertEqual(p.unheard, ["The nightly build failed."])
        XCTAssertEqual(p.cuts, [""])
        XCTAssertEqual(p.room.said, [])
    }

    /// The session writes on while their words are being heard: it is told that too.
    func testWhatWasWrittenWhileTheyWereHeardIsToldAsUnheard() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.hearsAfter = .milliseconds(600)
        p.room.talk(SilentRoom.words(seconds: 1))
        await waitUntil("being heard") { p.voice.phase == .transcribing }
        p.writes("I am building it now. Two tests failed. ")
        await waitUntil("sent") { p.sent.count == 2 }
        XCTAssertEqual(p.cuts.count, 1)
        XCTAssertFalse(p.cuts.first?.contains("Two tests failed") ?? true, "\(p.cuts)")
        XCTAssertEqual(p.unheard, ["Two tests failed."])
    }

    /// The session writes under words the link then loses: the rest of the turn is still read.
    func testTheTurnIsReadOnAfterATakeThatWaitsForTheLink() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        p.voice.linkRetryAfter = 30
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        p.loses = 1
        p.room.talk(SilentRoom.words(seconds: 1.5))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        p.writes("I am building it now. Two tests failed. ")
        await waitUntil("read after all") { p.room.said.last?.contains("Two tests failed") == true }
    }

    /// Sounds of a street in a take that stood by leave no recording behind.
    func testAStreetLeavesNoRecordings() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        // Before the take opens: its room is the street from its first reading.
        p.room.talk(street(3, db: -52) + street(0.3, db: -43) + street(0.5, db: -52) + street(0.3, db: -43) + street(20, db: -52))
        await waitUntil("listening while it works") { p.voice.phase == .listening }
        try? await Task.sleep(for: .milliseconds(4500))
        XCTAssertFalse(p.voice.takeHeardSpeech)
        p.writes("I am building it now. The build is done. ")
        await waitUntil("the next sentence") { p.room.said.last?.contains("The build is done") == true }
        XCTAssertNil(p.voice.keptNote)
    }

    func testNotReadOverTheirTalkingAndTheSessionIsTold() async {
        let p = await working(says: beside)
        defer { p.end() }
        p.besideHolds = true
        await talk(p)
        await waitUntil("listening on") { p.voice.phase == .listening }
        p.room.talk(SilentRoom.words(seconds: 3))
        await waitUntil("hearing them") { p.voice.takeHeardSpeech }
        p.besideHolds = false
        try? await Task.sleep(for: .milliseconds(200))
        // The newer sentence gets none.
        p.besideSays = .some(nil)
        await waitUntil("told") { p.cuts == [""] }
        XCTAssertEqual(p.unheard, [beside])
        XCTAssertFalse(p.room.said.contains(beside))
        XCTAssertEqual(p.besideShown.count, 0)
        // Its answer covers the one that was never said, and only the next does.
        // The first words went out before the step, and were asked about too.
        await waitUntil("asked again") { p.besideUnsaid.count == 3 }
        XCTAssertEqual(p.besideUnsaid, [nil, nil, "to \(p.besideAsked[1])"])
    }

    /// A newer sentence, Stop and voice mode off end the wait for the one before.
    func testANewerSentenceAndTurningItOffHangUp() async {
        let p = await working(says: beside)
        p.besideHolds = true
        await talk(p)
        await talk(p)
        await waitUntil("the first hung up") { p.besideHungUp == 1 }
        p.end()
        await waitUntil("the second too") { p.besideHungUp == 2 }
        XCTAssertFalse(p.room.said.contains(beside))
    }

    /// Nothing to say, or no answer from the server: it goes on waiting, and listens.
    func testNoAnswerIsAsIfItHadNotAsked() async {
        let p = await working(says: .some(nil))
        defer { p.end() }
        await talk(p)
        await waitUntil("listening on") { p.voice.phase == .listening }
        XCTAssertEqual(p.cuts, [])
        p.answer("The build is done.")
        await waitUntil("the answer") { p.room.said.last == "The build is done." }
    }

    func testWithTheExperimentOffItWaitsAsBefore() async {
        let p = await working(says: nil)
        defer { p.end() }
        try? await Task.sleep(for: .milliseconds(900))
        XCTAssertNotEqual(p.voice.phase, .listening)
        XCTAssertEqual(p.besideAsked, [])
    }

    /// A card on the screen waits for them: it does not stand by over it.
    func testItDoesNotStandByOverACard() async {
        let p = await working(says: beside)
        defer { p.end() }
        await p.voice.announceWaitingOnYou(requestIDs: ["r1"])
        await waitUntil("the line") { p.room.said.last == VoiceModeController.needsAnswerLine && !p.voice.speaker.isSpeaking }
        try? await Task.sleep(for: .milliseconds(900))
        XCTAssertNotEqual(p.voice.phase, .listening)
        await p.voice.announceWaitingOnYou(requestIDs: [])
        await waitUntil("listening again") { p.voice.phase == .listening }
    }

    // MARK: - Their place on the page

    private func row(_ id: String, _ role: String, _ message: String? = nil) -> ChatMessage {
        var row = ChatMessage(id: id, role: role, text: id, createdAt: "2026-12-28T10:00:00Z", kind: nil)
        row.walnutMessageId = message
        return row
    }

    func testTheWordsStandAfterTheirMessageUntilTheirOwnRowComes() {
        let said = [
            SaidBeside(words: "one", bubbleID: "pending-1", messageID: "qm-1", createdAt: "2026-12-28T10:00:01Z"),
            SaidBeside(words: "two", bubbleID: "pending-2", messageID: "qm-2", createdAt: "2026-12-28T10:00:02Z"),
        ]
        let ids = { (rows: [ChatMessage]) in SaidBeside.placed(said, in: rows).map(\.id) }
        XCTAssertEqual(ids([row("a", "assistant"), row("pending-1", "user"), row("b", "assistant"), row("pending-2", "user")]),
                       ["a", "pending-1", "beside-qm-1", "b", "pending-2", "beside-qm-2"])
        let landed = [row("u1", "user", "qm-1"), row("s1", "aside"), row("pending-2", "user")]
        XCTAssertEqual(ids(landed), ["u1", "s1", "pending-2", "beside-qm-2"])
        XCTAssertEqual(SaidBeside.notIn(landed, said).map(\.messageID), ["qm-2"])
        XCTAssertEqual(ids([row("a", "assistant")]), ["a"])
        // Both read at the step's end: theirs first, the session's after.
        let both = [row("u1", "user", "qm-1"), row("u2", "user", "qm-2"), row("s1", "aside"), row("s2", "aside")]
        XCTAssertEqual(ids(both), ["u1", "u2", "s1", "s2"])
    }

    /// Both went into the session as one line: the page shows them as two, and no "System" card.
    func testHisMessageAndTheWordsBesideItInOneLineAreTwoRows() {
        let note = #"<walnut-message kind="notification" from="Walnut" outcome="said-aloud" note="your own words, as your answer to &quot;How far&quot;">"#
        var line = row("u1", "user", "qm-1")
        line.text = "How far is it\n\n\(note)\nAbout two minutes more.\n</walnut-message>"
        let shown = SaidBeside.placed([], in: [row("a", "assistant"), line, row("b", "assistant")])
        XCTAssertEqual(shown.map(\.id), ["a", "u1", "u1-aside", "b"])
        XCTAssertEqual(shown.map(\.role), ["assistant", "user", "aside", "assistant"])
        XCTAssertEqual(shown[1].text, "How far is it")
        XCTAssertEqual(shown[2].text, "About two minutes more.")
        let said = [SaidBeside(words: "About two minutes more.", bubbleID: "pending-1", messageID: "qm-1", createdAt: "2026-12-28T10:00:01Z")]
        XCTAssertEqual(SaidBeside.placed(said, in: [line]).map(\.id), ["u1", "u1-aside"])
        XCTAssertEqual(SaidBeside.notIn([line], said), [])
    }

    /// He talked on before the first was read, so the second answers both: shown once, whether its row is there
    /// yet, both went in as one line, or the first had begun to be read.
    func testWordsThatWereNeverSaidAreShownOnceByTheAnswerThatSaysThem() {
        var first = row("s1", "aside"), both = row("s2", "aside")
        first.saidFor = "qm-1"
        both.saidFor = "qm-2"
        both.saidInstead = ["qm-1"]
        let his = [row("u1", "user", "qm-1"), row("u2", "user", "qm-2")]
        let said = [
            SaidBeside(words: "one", bubbleID: "u1", messageID: "qm-1", createdAt: "2026-12-28T10:00:01Z"),
            SaidBeside(words: "both", bubbleID: "u2", messageID: "qm-2", instead: "qm-1", createdAt: "2026-12-28T10:00:02Z"),
        ]
        let ids = { (said: [SaidBeside], rows: [ChatMessage]) in SaidBeside.placed(said, in: rows).map(\.id) }
        XCTAssertEqual(ids([], [his[0], first, his[1]]), ["u1", "s1", "u2"])
        XCTAssertEqual(ids([], [his[0], first, his[1], both]), ["u1", "u2", "s2"])
        XCTAssertEqual(ids(said, his), ["u1", "u2", "beside-qm-2"])
        XCTAssertEqual(ids(said, his + [first, both]), ["u1", "u2", "s2"])
        XCTAssertEqual(SaidBeside.notIn(his + [first, both], said), [])
        func note(_ id: String, _ more: String = "", _ words: String) -> String {
            "<walnut-message kind=\"notification\" from=\"Walnut\" outcome=\"said-aloud\" note=\"n\" answers=\"\(id)\"\(more)>\n\(words)\n</walnut-message>"
        }
        var line = row("u1", "user", "qm-1")
        line.text = "How long\n\n\(note("qm-1", "", "one"))\n\nAnd then\n\n\(note("qm-2", " instead=\"qm-1\"", "both"))"
        let shown = SaidBeside.placed([], in: [line])
        XCTAssertEqual(shown.map(\.role), ["user", "aside"])
        XCTAssertEqual(shown.last?.text, "both")
        XCTAssertFalse(shown[0].text.contains("walnut-message"), shown[0].text)
    }

    /// One row holds the words said for two messages: each stands for its own, so none is drawn again, and the one
    /// whose words a later answer says is left out.
    func testARowWithTheWordsOfSeveralIsDrawnAsTheirRows() {
        let his = [row("u1", "user", "qm-1"), row("u2", "user", "qm-2"), row("u3", "user", "qm-3")]
        var several = row("s1", "aside"), later = row("s2", "aside")
        several.text = "one\n\ntwo"
        several.saidParts = [.init(saidFor: "qm-1", text: "one"), .init(saidFor: "qm-2", text: "two")]
        let said = ["one", "two"].enumerated().map { n, words in
            SaidBeside(words: words, bubbleID: "u\(n + 1)", messageID: "qm-\(n + 1)", createdAt: "2026-12-29T10:00:01Z")
        }
        let shown = SaidBeside.placed(said, in: his + [several])
        XCTAssertEqual(shown.filter { $0.role == "aside" }.map(\.text), ["one", "two"])
        XCTAssertEqual(SaidBeside.notIn(his + [several], said), [])
        later.saidFor = "qm-3"
        later.saidInstead = ["qm-2"]
        later.text = "two and three"
        XCTAssertEqual(SaidBeside.placed(said, in: his + [several, later]).filter { $0.role == "aside" }.map(\.text), ["one", "two and three"])
    }

    /// The bar says so while the session makes room in its context, and no longer than that.
    func testCompactingIsSaidUntilItEndsOrWordsCome() async {
        let store = SessionConversationStore(session: ScriptedSSE.session(id: "compacting"), transport: MockSessionSendTransport())
        func send(_ event: String, _ data: String) { store.handle(SSEEvent(id: nil, event: event, data: data)) }
        send("turn-start", "{}")
        for (event, data) in [("compacting", #"{"on":false}"#), ("text-delta", #"{"delta":"Done."}"#), ("turn-end", "{}")] {
            send("compacting", #"{"on":true}"#)
            XCTAssertTrue(store.compacting)
            send(event, data)
            XCTAssertFalse(store.compacting, event)
        }
        // The phone is away as it ends; one that comes while it goes on is told too, and the turn's frames
        // sent once more after the snapshot do not end it.
        send("compacting", #"{"on":true}"#)
        store.suspend()
        XCTAssertFalse(store.compacting)
        let clock = ManualStreamClock()
        let late = SessionConversationStore(session: ScriptedSSE.session(id: "compacting"), transport: MockSessionSendTransport(), clock: clock)
        let row = #"{"type":"system","variant":"compact","message":"Compacting context...","progress":true}"#
        late.handle(SSEEvent(id: nil, event: "snapshot", data: #"{"blocks":[\#(row)],"isStreaming":true,"completedLen":0,"processStatus":"running"}"#))
        late.handle(SSEEvent(id: nil, event: "text-delta", data: #"{"delta":"Building."}"#))
        XCTAssertTrue(late.compacting)
        await clock.advance(by: 3)
        late.handle(SSEEvent(id: nil, event: "text-delta", data: #"{"delta":" Done."}"#))
        XCTAssertFalse(late.compacting)
        late.suspend()
    }
}
