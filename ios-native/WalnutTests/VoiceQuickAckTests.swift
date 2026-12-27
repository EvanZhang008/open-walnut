import XCTest
@testable import Walnut

/// The quick acknowledgement in hands-free voice mode (Evan, 2026-12-22: answer him as soon
/// as possible, the work already running): said while the session works, true when it is
/// heard, never over the person or the answer.
@MainActor
final class VoiceQuickAckTests: XCTestCase {
    @MainActor
    private final class Speaker: VoiceSpeaker {
        private(set) var said: [String] = []
        private(set) var speakingID: String?
        private(set) var reading: VoiceReading?
        var isSpeaking: Bool { speakingID != nil }
        func speak(_ text: String, language: String, id: String) async {
            said.append(text)
            speakingID = id
            reading = VoiceReading(id: id, text: text, spoken: NSRange(location: 0, length: 0))
        }
        func enqueue(_ text: String, language: String, id: String) async {
            guard reading?.id == id else { return await speak(text, language: language, id: id) }
            said.append(text)
            speakingID = id
            reading?.text += "\n" + text
        }
        func stop(handoff: Bool) { speakingID = nil }
        func finish() {
            if let text = reading?.text { reading?.spoken = NSRange(location: (text as NSString).length, length: 0) }
            speakingID = nil
        }
    }

    @MainActor
    private final class Rig {
        let speaker = Speaker()
        var asks: [VoiceQuickAck.Ask] = []
        /// What the server answers, once the session has the message (nil: it fails).
        var answer: VoiceQuickAck.Answer? = .init(kind: "work", say: .init(text: "The deploy, let me look.", language: "en-US"), reachedMsAgo: 0)
        /// The session has the message.
        var reached = true
        var plain: [String] = []
        var acked: [(words: String, id: String)] = []
        var sends = true
        var cuts: [String] = []
        var mics = 0
        var active = true
        private(set) var voice: VoiceModeController!

        init(held: Bool = true, launchedWith: String? = nil) async {
            let ack = VoiceQuickAck(
                able: launchedWith != nil,
                isHeld: { held },
                ask: { [weak self] ask in
                    self?.asks.append(ask)
                    while self?.reached == false { try await Task.sleep(for: .milliseconds(10)) }
                    guard let self else { throw CancellationError() }
                    guard let answer = self.answer else { throw APIError.badResponse }
                    return answer
                },
                send: { [unowned self] words, id in
                    self.acked.append((words, id))
                    return self.sends
                }
            )
            voice = VoiceModeController(
                sessionID: "ack", rows: [], awaitingAnswer: launchedWith != nil, speaker: speaker, handsFree: true,
                liveWords: VoiceLiveWords(draft: { _ in "" }), isAppActive: { [weak self] in self?.active ?? false },
                notifications: NotificationCenter(), quickAck: ack, ackForLaunch: launchedWith,
                reportCut: { [weak self] in self?.cuts.append($0) }
            ) { [unowned self] text in
                self.plain.append(text)
                return self.sends
            }
            voice.ackAnswerGrace = 0.3
            voice.micOpener = { [weak self] in self?.mics += 1; return false }
            await ack.learn()
        }
    }

    /// The words go out, and their sentence was asked for (its task runs beside the send).
    private func talk(_ r: Rig, _ words: String) async {
        let before = r.asks.count
        await r.voice.deliverRecovered(words)
        await waitUntil("asked for") { r.asks.count > before }
    }

    private let asked = ChatMessage(id: "u1", role: "user", text: "look at the deploy", createdAt: "2026-12-23T05:00:01Z", kind: nil)

    private func waitUntil(_ what: String, seconds: Double = 5, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out waiting for \(what)")
    }

    /// Long enough for anything wrongly said to have been said.
    private func settle() async { try? await Task.sleep(for: .milliseconds(500)) }

    private func answerRow(_ text: String) -> ChatMessage {
        ChatMessage(id: "a1", role: "assistant", text: text, createdAt: "2026-12-23T05:00:09Z", kind: nil)
    }

    func testItIsSaidOnlyOnceTheSessionHasTheWordsAndTheSendCarriesTheSameId() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.reached = false
        await talk(r, "look at the deploy")
        XCTAssertEqual(r.acked.map(\.words), ["look at the deploy"])
        XCTAssertTrue(r.plain.isEmpty, "the session was also asked for its own first sentence")
        XCTAssertEqual(r.asks.first?.messageID, r.acked.first?.id, "the sentence waits for another message")
        await settle()
        XCTAssertTrue(r.speaker.said.isEmpty, "said before the session had the words")
        r.reached = true
        await waitUntil("said") { r.speaker.said == ["The deploy, let me look."] }
        XCTAssertTrue(r.voice.isSayingAck)
        // It ends: the answer is still awaited, so the mic stays off.
        r.speaker.finish()
        await settle()
        XCTAssertEqual(r.mics, 0, "the mic opened while the session worked")
    }

    /// Turned off while his words were turned into text: they go out, and nothing is said for them.
    func testTurnedOffWhileSendingSendsAndSaysNothing() async {
        let r = await Rig()
        r.voice.shutDown()
        await r.voice.deliverRecovered("look at the deploy")
        await settle()
        XCTAssertEqual(r.plain, ["look at the deploy"])
        XCTAssertTrue(r.speaker.said.isEmpty)
        XCTAssertEqual(r.mics, 0, "the mic opened after voice mode was turned off")
    }

    func testTheAnswersFirstSentenceWaitsForItAndIsNotCutOffByIt() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        await r.voice.deliverRecovered("look at the deploy")
        await waitUntil("said") { r.speaker.said.count == 1 }
        r.voice.observe(rows: [asked], streaming: true, liveText: "It went live. All")
        await settle()
        XCTAssertEqual(r.speaker.said.count, 1, "the answer cut the acknowledgement off")
        r.speaker.finish()
        await waitUntil("the answer read") { r.speaker.said == ["The deploy, let me look.", "It went live."] }
    }

    func testAnAnswerReadWholeWaitsForItToo() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        await r.voice.deliverRecovered("look at the deploy")
        await waitUntil("said") { r.speaker.said.count == 1 }
        r.voice.observe(rows: [asked, answerRow("It went live.")], streaming: false)
        await settle()
        XCTAssertEqual(r.speaker.said.count, 1)
        r.speaker.finish()
        await waitUntil("the answer read") { r.speaker.said.last == "It went live." }
        XCTAssertEqual(r.mics, 0, "the mic opened between the acknowledgement and the answer")
    }

    func testAnAnswerThatComesAtOnceHasNothingSaidBeforeIt() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.answer = .init(kind: "answer", say: .init(text: "Good question, let me think.", language: "en-US"), reachedMsAgo: 0)
        await r.voice.deliverRecovered("what is a deploy")
        r.voice.observe(rows: [asked], streaming: true, liveText: "A deploy puts")
        await settle()
        XCTAssertTrue(r.speaker.said.isEmpty, "said in front of an answer that was already coming")
        r.voice.observe(rows: [asked], streaming: true, liveText: "A deploy puts new code live. ")
        await waitUntil("the answer read") { r.speaker.said == ["A deploy puts new code live."] }
    }

    func testAnAnswerThatDoesNotComeAtOnceIsAcknowledged() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.answer = .init(kind: "answer", say: .init(text: "Good question, let me think.", language: "en-US"), reachedMsAgo: 0)
        await r.voice.deliverRecovered("what is a deploy")
        await waitUntil("said") { r.speaker.said == ["Good question, let me think."] }
    }

    func testACutDuringItTellsTheSessionNothingAndLeavesTheAnswerToCome() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        await r.voice.deliverRecovered("look at the deploy")
        await waitUntil("said") { r.speaker.said.count == 1 }
        r.voice.stopSpeaking()
        await settle()
        XCTAssertTrue(r.cuts.isEmpty, "the acknowledgement passed for a cut answer: \(r.cuts)")
        r.voice.observe(rows: [asked], streaming: true, liveText: "It went live. All")
        await waitUntil("the answer read") { r.speaker.said.last == "It went live." }
    }

    func testACutWithTheAnswerWaitingBehindItSaysNoneOfThatAnswerWasHeard() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.reached = false
        await r.voice.deliverRecovered("look at the deploy")
        // The turn runs before a word of it is written, as on a real page.
        r.voice.observe(rows: [asked], streaming: true)
        r.reached = true
        await waitUntil("said") { r.speaker.said.count == 1 }
        r.voice.observe(rows: [asked], streaming: true, liveText: "It went live. All")
        r.voice.stopSpeaking()
        await waitUntil("the cut told") { r.cuts == [""] }
        r.voice.observe(rows: [asked], streaming: true, liveText: "It went live. All good. ")
        await settle()
        XCTAssertEqual(r.speaker.said.count, 1, "an answer the person cut was read")
    }

    func testLeavingWalnutDuringItReadsTheAnswerOnReturnNeverAway() async {
        for ended in [false, true] {
            let r = await Rig()
            defer { r.voice.shutDown() }
            await r.voice.deliverRecovered("look at the deploy")
            await waitUntil("said") { r.speaker.said.count == 1 }
            r.voice.observe(rows: [asked], streaming: true, liveText: "It went live. All")
            if ended { r.voice.observe(rows: [asked, answerRow("It went live. All good.")], streaming: false) }
            r.active = false
            r.speaker.finish()
            await settle()
            XCTAssertEqual(r.speaker.said.count, 1, "an answer started in the background")
            if !ended { r.voice.observe(rows: [asked, answerRow("It went live. All good.")], streaming: false) }
            r.active = true
            r.voice.appBecameActive()
            await waitUntil("the answer read") { r.speaker.said.last?.contains("It went live.") == true }
        }
    }

    func testANewerSendIsNoMissAndASessionThatNeverGotItIs() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.reached = false
        for _ in 0..<3 { await talk(r, "look at the deploy") }
        XCTAssertEqual(r.acked.count, 3, "a newer send counted as a miss")
        r.answer = .init(kind: "work", say: nil, unreached: true)
        r.reached = true
        await settle()
        await r.voice.deliverRecovered("look at the deploy")
        await settle()
        await r.voice.deliverRecovered("look at the deploy")
        XCTAssertEqual(r.plain.count, 1, "the session is not asked for its own sentence when nobody says one")
    }

    func testASentenceNobodyHeldIsNotSaid() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.answer = .init(kind: "work", say: .init(text: "The deploy, let me look.", language: "en-US"), reachedMsAgo: nil)
        await talk(r, "look at the deploy")
        await settle()
        XCTAssertTrue(r.speaker.said.isEmpty, "said without word that the session has the message")
    }

    func testASendThatFailedIsNeverAcknowledged() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.reached = false
        r.sends = false
        await r.voice.deliverRecovered("look at the deploy")
        r.reached = true
        await settle()
        XCTAssertTrue(r.speaker.said.isEmpty)
    }

    func testAwayNothingIsSaid() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.active = false
        await r.voice.deliverRecovered("look at the deploy")
        await settle()
        XCTAssertTrue(r.speaker.said.isEmpty)
    }

    func testAServerThatCannotHoldItGetsThePlainSend() async {
        let r = await Rig(held: false)
        defer { r.voice.shutDown() }
        await r.voice.deliverRecovered("look at the deploy")
        await settle()
        XCTAssertEqual(r.plain, ["look at the deploy"])
        XCTAssertTrue(r.asks.isEmpty)
    }

    func testTwoMissesHandTheFirstSentenceBackToTheSession() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        r.answer = nil
        for _ in 0..<2 {
            await r.voice.deliverRecovered("look at the deploy")
            await settle()
        }
        XCTAssertEqual(r.acked.count, 2)
        await r.voice.deliverRecovered("look at the deploy")
        XCTAssertEqual(r.plain, ["look at the deploy"])
    }

    func testTheNextOneIsToldWhatWasSaidAndReadBefore() async {
        let r = await Rig()
        defer { r.voice.shutDown() }
        await r.voice.deliverRecovered("look at the deploy")
        await waitUntil("said") { r.speaker.said.count == 1 }
        r.speaker.finish()
        r.voice.observe(rows: [asked, answerRow("It went live.")], streaming: false)
        await waitUntil("the answer read") { r.speaker.said.last == "It went live." }
        r.speaker.finish()
        await talk(r, "and the tests")
        XCTAssertEqual(r.asks.last?.said, ["The deploy, let me look."])
        XCTAssertEqual(r.asks.last?.before, "It went live.")
        XCTAssertEqual(r.asks.last?.busy, false)
    }

    func testTheWordsThatStartedTheSessionAreAcknowledgedOnItsPage() async {
        let r = await Rig(launchedWith: "look at the deploy")
        defer { r.voice.shutDown() }
        r.voice.begin()
        await waitUntil("said") { r.speaker.said == ["The deploy, let me look."] }
        XCTAssertEqual(r.asks.map(\.words), ["look at the deploy"])
        XCTAssertNil(r.asks.first?.messageID, "it waits for the session's first line")
    }

    func testTheWire() throws {
        let ask = VoiceQuickAck.Ask(words: "hi", before: nil, said: ["Okay."], busy: true, messageID: "qm-1")
        XCTAssertEqual(
            WalnutAPI.voiceAckBody(sessionId: "s1", ask),
            .init(text: "hi", before: nil, said: ["Okay."], busy: true, sessionId: "s1", messageId: "qm-1")
        )
        XCTAssertEqual(WalnutAPI.voiceAskBody(agentID: "general", message: "hi", acked: true).voiceAcked, true)
        XCTAssertNil(WalnutAPI.voiceAskBody(agentID: "general", message: "hi").voiceAcked)
        let answer = try JSONDecoder().decode(VoiceQuickAck.Answer.self, from: Data(
            #"{"kind":"work","say":{"text":"Okay.","language":"en-US","truncated":false,"chunks":["Okay."]},"reachedMsAgo":12}"#.utf8))
        XCTAssertEqual(answer.say?.text, "Okay.")
        let late = try JSONDecoder().decode(VoiceQuickAck.Answer.self, from: Data(#"{"kind":"work","say":null,"unreached":true}"#.utf8))
        XCTAssertNil(late.say)
    }
}
