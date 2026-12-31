import XCTest

/// Hands-free voice mode (the voice_conversation experiment) as a person drives it,
/// against the in-app demo server: one tap and it listens, the words show as they are
/// heard, a pause sends them, the answer is read, and it listens again on its own. The
/// microphone is a recorded take (`-walnut.debug.talkReplayFile`), so no permission is
/// asked. Its own class so the CI shard plan can place it apart from push-to-talk.
final class VoiceModeHandsFreeUITests: VoiceModeUITestBase {
    /// Hands-free: after the tap that opens voice mode, no further tap is needed.
    /// Talk to Walnut opens listening, the words show in the box as they are heard, a
    /// pause sends them, the answer is read, and it listens again on its own. The take
    /// is a recorded sentence played as the microphone (`talkReplayFile`), and the
    /// demo transcribes it to its fixed sentence.
    @MainActor
    func testHandsFreeListensSendsOnAPauseReadsAndListensAgain() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_conversation,chat_glass_edges",
            "-walnut.debug.talkReplayFile", audio,
        ])
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        chatTab.tap()
        let voiceButton = element(app, "chat.voiceMode")
        XCTAssertTrue(voiceButton.waitForExistence(timeout: 20), "no voice mode button on an empty chat composer")
        // The chat reads the server's switches when it appears.
        sleep(2)
        voiceButton.tap()

        // One tap: it is listening, nothing else to press.
        let status = element(app, "voiceMode.status")
        XCTAssertNotNil(waitForLabel(status, containing: ["Listening"], timeout: 15),
                        "voice mode did not start listening on its own: \(status.label)")
        let words = element(app, "voiceMode.liveWords")
        XCTAssertTrue(words.waitForExistence(timeout: 5), "no box for the words while it listens")
        XCTAssertNotNil(waitForLabel(words, containing: ["Remind me"], timeout: 20),
                        "the words heard did not show in the box: \(words.label)")
        attach(app, "hands-free-live-words")

        // The pause sends it: the ask launches and becomes its session page.
        XCTAssertTrue(element(app, "voiceAsk.page").waitForNonExistence(timeout: 40), "the pause did not send the take")
        let bubble = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "counter quotes")).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 15), "the spoken words are not on the page")
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 60),
                        "the answer was never read aloud: \(status.label)")
        attach(app, "hands-free-reading")

        // Read to its end, it listens again with no tap, and the next pause sends again.
        XCTAssertNotNil(waitForLabel(status, containing: ["Listening"], timeout: 60),
                        "it did not listen again after the answer: \(status.label)")
        attach(app, "hands-free-listening-again")
        // The first bubble scrolls out of the tree by now, so the second round is read
        // from the status line: the pause sends, then the new answer is read.
        XCTAssertNotNil(waitForLabel(status, containing: ["Sending", "Working"], timeout: 40),
                        "the second take was not sent on its own: \(status.label)")
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 60),
                        "the second answer was never read aloud: \(status.label)")
        attach(app, "hands-free-second-round")

        // The keyboard leaves voice mode; nothing listens after that.
        element(app, "voiceMode.exit").tap()
        XCTAssertTrue(element(app, "chat.mic").waitForExistence(timeout: 10), "the composer did not come back")
        XCTAssertTrue(element(app, "composer.glass").exists, "the composer is not on glass with the experiment on")
        attach(app, "hands-free-glass-composer")
        element(app, "voiceAsk.close").tap()
    }

    /// No engine could hear what he said: voice mode says so and keeps the recording, nothing is
    /// sent, and Retry sends the words of that same take.
    @MainActor
    func testWhatWasNotHeardIsKeptAndSentByRetry() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_conversation,chat_glass_edges",
            "-walnut.debug.talkReplayFile", audio,
            "-walnut.demoVoiceFailures", "1",
        ])
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        chatTab.tap()
        let voiceButton = element(app, "chat.voiceMode")
        XCTAssertTrue(voiceButton.waitForExistence(timeout: 20), "no voice mode button on an empty chat composer")
        sleep(2)
        voiceButton.tap()
        let retry = element(app, "voiceMode.voiceRetry")
        XCTAssertTrue(retry.waitForExistence(timeout: 60), "a take that was not transcribed offers no Retry")
        let said = element(app, "voiceMode.voiceError")
        XCTAssertTrue(said.label.hasSuffix("Transcription is unavailable. Recording saved."), "it does not say the recording is saved: \(said.label)")
        XCTAssertTrue(element(app, "voiceAsk.page").exists, "something was sent although nothing was heard")
        attach(app, "not-heard-kept-with-retry")
        retry.tap()
        XCTAssertTrue(element(app, "voiceAsk.page").waitForNonExistence(timeout: 40), "Retry did not send the take")
        XCTAssertTrue(text(app, containing: "counter quotes").waitForExistence(timeout: 15), "the words of the take are not on the page")
        XCTAssertNotNil(waitForLabel(element(app, "voiceMode.status"), containing: ["Reading the answer"], timeout: 90),
                        "the conversation did not go on after Retry")
        attach(app, "heard-on-retry-and-answered")
    }

    /// The engine finds no words in what he said: it listens on and says so, and Retry, tapped while
    /// it listens, sends it. The demo hears words only when asked again, so nothing else can.
    @MainActor
    func testNoWordsFoundIsShownWhileItListensAndRetrySendsIt() throws {
        let app = try openVoiceMode(["-walnut.demoVoiceNoWords", "YES"])
        let row = element(app, "voiceMode.voicePendingRow")
        XCTAssertTrue(row.waitForExistence(timeout: 40), "a take with no words found is not mentioned")
        XCTAssertNotNil(waitForLabel(row, containing: ["No words found in what you said. "], timeout: 10), "it does not say why: \(row.label)")
        XCTAssertNotNil(waitForLabel(element(app, "voiceMode.status"), containing: ["Pause and it sends"], timeout: 15), "it did not listen on")
        XCTAssertTrue(row.exists, "the row hides while it listens")
        attach(app, "no-words-found-still-listening")
        element(app, "voiceMode.voiceRetry").tap()
        XCTAssertTrue(element(app, "voiceAsk.page").waitForNonExistence(timeout: 40), "Retry did not send the take")
        XCTAssertTrue(text(app, containing: "counter quotes").waitForExistence(timeout: 15), "the words of the take are not on the page")
        attach(app, "no-words-retry-sent")
    }

    /// Voice mode closed while he talks: the chat's box under it offers the take at once.
    @MainActor
    func testClosingWhileHeTalksOffersTheTakeInTheChat() throws {
        let app = try openVoiceMode([])
        XCTAssertNotNil(waitForLabel(element(app, "voiceMode.status"), containing: ["Pause and it sends"], timeout: 20), "it did not hear him")
        element(app, "voiceMode.exit").tap()
        XCTAssertTrue(element(app, "chat.voicePendingRow").waitForExistence(timeout: 10), "what he was saying is offered nowhere")
        attach(app, "closed-mid-sentence-kept")
        element(app, "chat.voiceRetry").tap()
        XCTAssertTrue(element(app, "chat.voicePendingRow").waitForNonExistence(timeout: 20), "Retry did nothing")
        attach(app, "closed-mid-sentence-retried")
    }

    /// Talk to Walnut open and listening to the recorded sentence, over the demo server.
    @MainActor
    private func openVoiceMode(_ more: [String]) throws -> XCUIApplication {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_conversation,chat_glass_edges",
            "-walnut.debug.talkReplayFile", audio,
        ] + more)
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        chatTab.tap()
        let voiceButton = element(app, "chat.voiceMode")
        XCTAssertTrue(voiceButton.waitForExistence(timeout: 20), "no voice mode button on an empty chat composer")
        sleep(2)
        voiceButton.tap()
        return app
    }

    /// Voice mode keeps a spoken conversation flowing: the answer is read from its
    /// first sentence while the session still writes it, the screen shows the words being
    /// said, a tap of the mic cuts the reading and listens, the session hears where the
    /// person cut in, and the words said after that tap are sent by the tap that ends the
    /// take, never lost. The demo's turns run slowly (`demoTurnScale`) so the answer is
    /// still being written while its first sentence is read; the demo's answer opens with
    /// where it was cut (`DemoReplies.afterCut`), as the real server tells the session.
    @MainActor
    func testReadsFromTheFirstWordsAndATapCutsInWithoutLosingWords() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_conversation,chat_glass_edges",
            "-walnut.debug.talkReplayFile", audio,
            "-walnut.demoTurnScale", "10",
        ])
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        chatTab.tap()
        let voiceButton = element(app, "chat.voiceMode")
        XCTAssertTrue(voiceButton.waitForExistence(timeout: 20), "no voice mode button on an empty chat composer")
        sleep(2)
        voiceButton.tap()
        let status = element(app, "voiceMode.status")
        XCTAssertNotNil(waitForLabel(status, containing: ["Listening"], timeout: 15),
                        "voice mode did not start listening on its own: \(status.label)")
        XCTAssertTrue(element(app, "voiceAsk.page").waitForNonExistence(timeout: 60), "the pause did not send the take")

        // 1. Read from the first words: the reading shows while the answer's last
        // sentence is not written yet.
        let reading = element(app, "voiceMode.reading")
        XCTAssertNotNil(waitForLabel(status, containing: ["Reading the answer"], timeout: 120), "the answer was never read")
        let lastSentence = text(app, containing: "earlier in this session")
        XCTAssertFalse(lastSentence.exists, "the reading waited for the whole answer to be written")
        attach(app, "reads-from-the-first-words")

        // 2. The screen shows where the voice is: the word being said now, a word of the
        // answer, and it moves on.
        let answerText = Self.answerOpening
        let saying = (reading.value as? String) ?? ""
        XCTAssertTrue(!saying.isEmpty && answerText.contains(saying), "the word being said is not shown: \(saying)")
        sleep(2)
        let later = (reading.value as? String) ?? ""
        XCTAssertNotEqual(later, saying, "the voice did not move on from \(saying)")

        // 3. A tap of the mic, mid-answer, cuts the reading and listens at once.
        element(app, "voiceMode.mic").tap()
        XCTAssertNotNil(waitForLabel(status, containing: ["Listening"], timeout: 15),
                        "a tap during the reading did not listen: \(status.label)")
        XCTAssertTrue(reading.waitForNonExistence(timeout: 5), "the reading went on over the take")
        // The line stays where it was cut, while he says what he cut it for.
        let stopped = element(app, "voiceMode.stoppedReading")
        XCTAssertTrue(stopped.exists, "nothing shows where the voice was stopped")
        let stoppedAt = (stopped.value as? String) ?? ""
        XCTAssertTrue(!stoppedAt.isEmpty && answerText.contains(stoppedAt), "the word it was stopped at is not shown: \(stoppedAt)")
        attach(app, "cut-in-listening")

        // 4. He talks, then taps to end the take: the words go out (or the pause sent
        // them first), never lost.
        sleep(2)
        if status.label.contains("Listening") { element(app, "voiceMode.mic").tap() }
        let answer = text(app, containing: "You stopped me after")
        XCTAssertTrue(answer.waitForExistence(timeout: 120),
                      "the words after the tap were not sent, or the session never heard where he cut in")
        XCTAssertFalse(element(app, "voiceMode.sendAgain").exists, "the take was kept unsent instead of sent")
        XCTAssertFalse(
            text(app, containing: "before you heard any").exists,
            "the session was told that none of the answer was heard"
        )
        attach(app, "cut-reported-words-sent")

        element(app, "voiceMode.exit").tap()
        element(app, "voiceAsk.close").tap()
    }

    /// Talking over the voice with the `voice_talk_over` switch on, with no sound
    /// anywhere: the engine renders by hand and the speaker is a recorded sentence
    /// (`SilentRoom`). Speech starts over the answer's first words, while the rest is
    /// written: the answer stops, listening starts with no tap, the spoken words are sent,
    /// and the session is told where the answer was cut.
    @MainActor
    func testTalkingOverTheAnswerStopsItAndSendsHisWords() throws {
        let audio = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "talk-en", ofType: "caf"))
        let app = UITestLaunch.launch([
            UITestLaunch.serverURLArgument, Self.demoURL,
            "-walnut.deviceToken", Self.demoToken,
            "-walnut.debug.demoExperiments", "voice_conversation,voice_talk_over,chat_glass_edges",
            "-walnut.debug.talkReplayFile", audio,
            "-walnut.debug.silentRoom", audio,
            "-walnut.debug.silentRoomTalksOver", "2",
            "-walnut.demoTurnScale", "10",
        ])
        let chatTab = app.tab(.chat)
        XCTAssertTrue(chatTab.waitForExistence(timeout: 60), "the demo never opened")
        chatTab.tap()
        let voiceButton = element(app, "chat.voiceMode")
        XCTAssertTrue(voiceButton.waitForExistence(timeout: 20), "no voice mode button on an empty chat composer")
        sleep(2)
        voiceButton.tap()
        XCTAssertTrue(element(app, "voiceAsk.page").waitForNonExistence(timeout: 60), "the pause did not send the take")
        let status = element(app, "voiceMode.status")
        let reading = element(app, "voiceMode.reading")
        XCTAssertTrue(reading.waitForExistence(timeout: 120), "the answer was never read")
        XCTAssertEqual(reading.label, "Reading the answer", "something else was said first")
        attach(app, "talk-over-reading")
        // A bubble is a text view; the page's title is a static text with the same words.
        let bubbles = app.textViews.matching(NSPredicate(format: "label CONTAINS[c] %@", "counter quotes"))
        let before = bubbles.count
        XCTAssertNotNil(waitForLabel(status, containing: ["Listening"], timeout: 15),
                        "his voice did not stop the answer: \(status.label)")
        XCTAssertFalse(reading.exists, "it was said on over him")
        // The line stays where he stopped it, while he talks.
        let stoppedAt = (element(app, "voiceMode.stoppedReading").value as? String) ?? ""
        XCTAssertTrue(!stoppedAt.isEmpty && Self.answerOpening.contains(stoppedAt), "the word it was stopped at is not shown: \(stoppedAt)")
        attach(app, "talk-over-listening")
        XCTAssertNotNil(waitForLabel(status, containing: ["Sending", "Working"], timeout: 40),
                        "the pause did not end what he said over it: \(status.label)")
        // "Sending" is only the take on its way: his words are sent once they are on the page.
        let sent = Date().addingTimeInterval(60)
        while bubbles.count <= before, Date() < sent { usleep(300_000) }
        XCTAssertGreaterThan(bubbles.count, before, "the words he said over it never reached the page: \(status.label)")
        XCTAssertFalse(element(app, "voiceMode.sendAgain").exists, "his take was kept unsent")
        attach(app, "talk-over-sent")
        XCTAssertTrue(text(app, containing: "You stopped me after").waitForExistence(timeout: 120),
                      "the session never heard where he cut in")
        XCTAssertFalse(text(app, containing: "before you heard any").exists, "the session was told that none of the answer was heard")
        attach(app, "talk-over-cut-told")
        element(app, "voiceMode.exit").tap()
        element(app, "voiceAsk.close").tap()
    }

    /// How the demo's session answers the recorded sentence (`DemoReplies.session`).
    private static let answerOpening =
        "I read through the project to get oriented. This is the Walnut demo, so no real files change here."

    private func text(_ app: XCUIApplication, containing fragment: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch
    }
}
