import Foundation

/// A message that reaches the session in the middle of a step is read only once the step ends, so the person
/// would hear nothing for as long as a build runs. With the `voice_answer_beside` experiment on, as on the web
/// (web/src/hooks/useVoiceConversation.ts, `answeredBeside`):
///
///   the session works, nothing is said for 2 s ──▶ it listens (the open microphone of `VoiceDuplex`)
///        │                                            └─ the session says more ──▶ that is read, the take gives way
///        ▼
///   they talk, the words go out ──▶ the session is asked for a sentence beside its step ──▶ read, and shown
///
/// It is the session's own answer, and the session is told what it said, so the answer at the step's end goes on
/// from it. Not said after all (they talk again, the real answer began): the session is told that too, and the
/// next such answer covers that message as well (on the web 21 of 39 were let go, and what they answered was
/// taken for answered). No answer,
/// a failure or 25 s: as if it had not been asked.
struct VoiceBeside {
    static let experiment = "voice_answer_beside"
    struct Answer {
        let words: String
        let messageID: String
        /// They are being read: the page shows them after the message they answer.
        let show: () -> Void
    }
    let isOn: () -> Bool
    let ask: (_ text: String, _ unsaid: String?) async -> Answer?
}

extension VoiceModeController {
    static func isBeside(_ id: String) -> Bool { id.hasPrefix("beside-") }

    /// Words beside the step are being read, or about to be.
    var saysBeside: Bool { besideSoon || speaker.isSpeaking && Self.isBeside(speaker.reading?.id ?? "") }

    /// The words just went out.
    func askBeside(_ text: String) {
        guard handsFree, !isClosed, !notAloud, let beside, beside.isOn() else { return }
        let unsaid = besideUnsaid
        besideUnsaid = nil
        besideAsk = Task { [weak self] in
            let answer = await beside.ask(text, unsaid)
            guard let self else { return }
            guard let answer, !Task.isCancelled else {
                // It may not have reached the server.
                if self.besideUnsaid == nil { self.besideUnsaid = unsaid }
                return
            }
            self.besideWaits = answer
            self.sayBeside()
        }
    }

    /// They say something newer, or want silence: nobody waits for it (the server ends its question too).
    func hangUpBeside() {
        besideAsk?.cancel()
        besideAsk = nil
        leaveBesideUnsaid()
    }

    /// The session was told that its words are read aloud, so it is told when they are not.
    private func leaveBesideUnsaid() {
        guard let answer = besideWaits else { return }
        besideWaits = nil
        besideUnsaid = answer.messageID
        AppLog.info("voice-mode", "the answer beside the step is not said", [:])
        tellNothingWasHeard(unheard: answer.words)
    }

    /// Unless it is about to hear of another cut: the server keeps the newest one only.
    func tellNothingWasHeard(_ heard: String = "", unheard: String? = nil) {
        guard heldAnswer == nil, heldCut == nil, pendingCut == nil else { return }
        sendCutReport(heard: heard, unheard: unheard)
    }

    /// Read what waits, once nothing is in its way: a sound, whose take holds no words after all, and a line of
    /// Walnut's own only hold it up (`resumeIfQuiet` asks again after either).
    func sayBeside() {
        guard let answer = besideWaits else { return }
        let answering = streamTurn.map { !$0.over && $0.read } ?? false
        guard !isClosed, !notAloud, awaitingAnswer, !answering,
              let prepared = SpokenText.prepare(TimelineTurnMarker.strip(answer.words, listHidden: ServerClientSettings.shared.listHidden)) else {
            leaveBesideUnsaid()
            return
        }
        guard isPresent, !retrying, !takeOpens, !speaker.isSpeaking, !speakingSoon, recorder.state != .transcribing,
              recorder.state != .recording || !takeMayHoldWords else { return }
        if recorder.state == .recording { yieldTake(reason: "gave way to an answer beside the step") }
        besideWaits = nil
        besideSaid = answer.messageID
        speakingSoon = true
        besideSoon = true
        stoppedReading = nil
        dropHeldCut()
        ReadAloudRows.shared.note(prepared.text, in: scope)
        answer.show()
        Task {
            await speaker.speak(prepared.text, language: prepared.language, id: "beside-\(UUID().uuidString)")
            besideSoon = false
            followSpeaking()
        }
    }

    /// They talked while the session wrote, and that was then not read over them: it is told where they stopped
    /// hearing it, and how the words start that nobody heard. Without those it takes them for heard, and what they
    /// answered is never answered aloud (on the web until 2026-12-29).
    func tellWhatWaitedUnheard() {
        let unheard = leftForTake.map { SpokenText.prepare($0.text)?.text ?? $0.text } ?? wroteUnderTake
        guard !notAloud, unheard != nil || takeStandsBy && streamTurn?.heldForTake == true else { return }
        let turn = streamTurn
        let reading = speaker.reading.flatMap { leftForTake == nil && turn?.read == true && $0.id == turn?.id ? $0 : nil }
        let rest = restSaid.flatMap { $0.id == reading?.id ? $0.line : nil }
        tellNothingWasHeard(reading?.heard(leavingOut: rest) ?? "", unheard: unheard)
    }

    // MARK: - Listening while it works

    /// The session has not said all it has to.
    var answerIsDue: Bool { awaitingAnswer || streamTurnBeingRead }

    /// Only over the microphone that is open anyway: nothing is switched on and off between two sentences. Not
    /// while a card waits for them: it is answered on the screen, and the card says so.
    var listensWhileItWorks: Bool { worksBeside && waitingCards.isEmpty }

    var worksBeside: Bool { duplex?.isOn == true && beside?.isOn() == true && sendsOut == 0 }

    var workIsQuiet: Bool { Date().timeIntervalSince(lastWord) >= workQuietSeconds }

    /// Not yet: the session wrote, or the voice read, a moment ago.
    func listenWhenTheWorkIsQuiet() {
        listenOnceQuiet?.cancel()
        guard handsFree, listensOnItsOwn, !isClosed, answerIsDue, listensWhileItWorks, recorder.state == .idle,
              !takeOpens, !speaker.isSpeaking, !speakingSoon, !workIsQuiet else { return }
        let wait = workQuietSeconds - Date().timeIntervalSince(lastWord) + 0.05
        listenOnceQuiet = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            self?.resumeIfQuiet()
        }
    }
}
