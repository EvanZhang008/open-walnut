import Foundation

/// Hands-free voice mode with Walnut left or the phone locked.
///
///   voice mode on ──▶ its card shows (Lock Screen, Dynamic Island) ──▶ the microphone opens
///   Walnut is left ──▶ it goes on: listens, sends, reads the answer
///   Turn off voice on the card, or the card swiped away ──▶ off
///   a call, Siri ──▶ stopped, a reading at its sentence; it goes on when iOS gives the microphone back, or when Walnut is opened
///
/// Only the person turns it off: a quiet minute, words that did not go out and earphones taken out do not.
/// iOS lets no app open the microphone from behind, so the engine is never switched off on the way
/// (`VoiceDuplex.changingOver`). With no card (Live Activities off for Walnut) nothing would say the
/// microphone is open: then leaving pauses it, as before, and the page says why on the return.
extension VoiceModeController {
    /// It goes on, or would, with Walnut left.
    var goesOnAway: Bool {
        guard handsFree, !isClosed, card?.isShowing == true else { return false }
        return duplex?.isOn ?? (micOpener != nil)
    }

    /// It may listen and speak: the person is in front of Walnut, or it goes on without.
    var isPresent: Bool { isAppActive() || goesOnAway }

    static let cardOffNote = "Voice mode paused while you were away. To let it go on, turn on Live Activities for Walnut in Settings."

    // MARK: - The card

    func status(working: Bool, needsAnswer: Bool) -> VoicePanelStatus {
        if wasTaken { return .stopped }
        // Nothing is said aloud, so the card says that it waits for them, also while it listens.
        if notAloud, needsAnswer, phase == .listening { return .needsAnswer }
        return VoicePanelStatus(
            phase: phase, handsFree: handsFree, pausedByPerson: pausedByPerson,
            working: working && worksForThem, needsAnswer: needsAnswer)
    }

    func cardState(working: Bool, needsAnswer: Bool) -> VoiceActivityAttributes.ContentState {
        let status = status(working: working, needsAnswer: needsAnswer)
        return .init(status: status, notAloud: notAloud ? true : nil, works: working && status == .listening && beside?.isOn() == true ? true : nil)
    }

    func putUpCard() {
        guard let card else { return }
        card.onGone = { [weak self] in self?.cardWent() }
        card.show(cardState(working: false, needsAnswer: false))
    }

    func endCard() {
        card?.end()
        awayChanged()
    }

    /// Swiped away, or ended by iOS after 8 hours. With Walnut left nothing says the microphone is open
    /// any more, so it closes; in front the next change puts the card up again.
    private func cardWent() {
        guard !isClosed, !isAppActive() else { return }
        AppLog.info("voice-mode", "its card went with Walnut left", [:])
        VoiceOnAir.shared.turnOff(self)
    }

    /// They paused it, and Walnut is left with nothing to read or wait for: the microphone closes too.
    func closeIfPaused(leaving: Bool = false) {
        guard leaving || !isAppActive(), pausedByPerson, !wasTaken, let duplex, duplex.isOn, recorder.state == .idle,
              !speaker.isSpeaking, !speakingSoon, !awaitingAnswer, !streamTurnBeingRead else { return }
        duplex.stop()
        awayChanged()
    }

    /// What it needs of the app sleeps or wakes with it.
    func awayChanged() {
        guard handsFree, !isAppActive() else { return }
        pausedForAway = !goesOnAway
        LifecycleHub.shared.voiceChanged()
    }

    func cameBack() {
        if let card, !card.isShowing {
            if pausedForAway, !card.isAllowed, !toldCardIsOff {
                toldCardIsOff = true
                notice = Self.cardOffNote
            }
            putUpCard()
        }
        if wasTaken { Task { await goOnAgain() } }
    }

    // MARK: - The microphone taken and given back

    func followTheHardware(_ duplex: VoiceDuplex) {
        var stoppedAReading = false
        duplex.onTaking = { [weak self] in
            // A take over the answer may hold words: the answer is cut, as for any other end of that take.
            guard let self, self.handsFree, !self.isClosed, !self.notAloud, self.heldAnswer == nil else { return }
            // Read on from its sentence once the audio is back (`goOnAgain`).
            stoppedAReading = self.keepTheRest()
        }
        duplex.onTaken = { [weak self] byACall in
            guard let self else { return }
            if self.listensOnItsOwn || stoppedAReading {
                self.wasTaken = true
                self.takenWhilePaused = !self.listensOnItsOwn
            }
            self.awayChanged()
            // No call's end will say that the audio is back.
            if stoppedAReading, !byACall { Task { await self.goOnAgain() } }
            stoppedAReading = false
        }
        duplex.onGivenBack = { [weak self] in Task { await self?.goOnAgain() } }
    }

    private func goOnAgain() async {
        guard handsFree, wasTaken, !isClosed, let duplex, isAppActive() || card?.isShowing == true else { return }
        let on = await duplex.start()
        // Refused, by a call still going or because Walnut is behind: the call's end or the next return
        // tries again. An engine that cannot come back leaves the usual recorder, in front.
        guard wasTaken, !isClosed, on || duplex.isBroken && isAppActive() else { return }
        // The take it cut off is still being heard.
        while !isClosed, recorder.state == .transcribing { try? await Task.sleep(for: .milliseconds(100)) }
        guard wasTaken, !isClosed, duplex.isOn || duplex.isBroken else { return }
        AppLog.info("voice-mode", "going on after the microphone was taken", ["inFront": String(isAppActive())])
        wasTaken = false
        listensOnItsOwn = !takenWhilePaused
        awayChanged()
        evaluate(now: Date())
        // What the call stopped, or what waited for earphones put in during it.
        if !speakingSoon, readWhatTheSoundStopped() { return }
        resumeIfQuiet()
    }

    /// The duplex engine would not start: the usual speaker and recorder, which cannot go on with Walnut left.
    func loseDuplex() {
        duplex = nil
        replaceSpeaker(with: SpeechOutput.shared)
        card?.end()
        card = nil
    }

    // MARK: - Only they turn it off

    /// A minute with no speech: the take ends, and the next one begins with the sound since. It never pauses
    /// for it, as on the web: silence is no sign that the person is done, so only they pause it.
    func quietMinute() {
        endQuietTake()
        isQuiet = true
        resumeIfQuiet()
    }

    static let notSentLine = "That is not sent yet. It is kept in Walnut."
    static let notSentLineChinese = "\u{8FD9}\u{53E5}\u{8FD8}\u{6CA1}\u{53D1}\u{51FA}\u{53BB}\u{FF0C}\u{5DF2}\u{7ECF}\u{5B58}\u{5728} Walnut \u{91CC}\u{3002}"
    static let troubleApart: TimeInterval = 30

    /// Words did not go out, or could not be heard. In front the page says so and waits for a tap; with
    /// Walnut left nobody sees it, so it is said, and it listens on. The words are kept either way.
    func waitForTheirTap(said words: String? = nil) {
        if !sayFromBehind(Self.notSentLine, chinese: Self.notSentLineChinese, said: words) { listensOnItsOwn = false }
    }

    /// Says `line` and listens on, in the language of `words` or of the last answer. False with Walnut
    /// in front, where the page says it.
    func sayFromBehind(_ line: String, chinese: String, said words: String? = nil) -> Bool {
        guard !isAppActive(), goesOnAway else { return false }
        // Not over them: said once what they say now is sent.
        guard recorder.state != .recording, !takeOpens else {
            olderNotSent = true
            return true
        }
        // With no network and wind on the microphone, not after every gust. Never out loud with the earphones
        // out: the page has the words with why.
        guard !notAloud, Date() >= troubleSaidAgainFrom else {
            resumeIfQuiet()
            return true
        }
        troubleSaidAgainFrom = Date().addingTimeInterval(Self.troubleApart)
        let language = SpokenText.language(of: words ?? lastAnswer?.text ?? "")
        speakingSoon = true
        Task {
            await say(SpokenText.isChinese(language) ? chinese : line, language: language,
                      id: "needs-answer-not-sent-\(UUID().uuidString)")
            followSpeaking()
        }
        return true
    }
}
