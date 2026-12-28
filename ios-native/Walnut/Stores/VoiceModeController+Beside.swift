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
/// from it. Not said after all (they talk again, the real answer began): the session is told that too. No answer,
/// a failure or 25 s: as if it had not been asked.
struct VoiceBeside {
    static let experiment = "voice_answer_beside"
    let isOn: () -> Bool
    let ask: (_ text: String) async -> String?
    /// The words are being read: show them, after the message `to`.
    let show: (_ words: String, _ to: String) -> Void
}

extension VoiceModeController {
    static func isBeside(_ id: String) -> Bool { id.hasPrefix("beside-") }

    /// Words beside the step are being read, or about to be.
    var saysBeside: Bool { besideSoon || speaker.isSpeaking && Self.isBeside(speaker.reading?.id ?? "") }

    /// The words just went out.
    func askBeside(_ text: String) {
        guard handsFree, !isClosed, !notAloud, let beside, beside.isOn() else { return }
        besideAsk = Task { [weak self] in
            guard let words = await beside.ask(text), !Task.isCancelled, let self else { return }
            if self.sayBeside(words) {
                beside.show(words, text)
            } else {
                AppLog.info("voice-mode", "the answer beside the step is not said", [:])
                self.sendCutReport(heard: "")
            }
        }
    }

    /// They say something newer, or want silence: nobody waits for it (the server ends its question too).
    func hangUpBeside() {
        besideAsk?.cancel()
        besideAsk = nil
    }

    /// False: not read. They are talking, or the session's own answer has begun.
    private func sayBeside(_ words: String) -> Bool {
        let answering = streamTurn.map { !$0.over && $0.read } ?? false
        guard !isClosed, isPresent, !notAloud, !retrying, awaitingAnswer, !answering, !takeOpens,
              !speaker.isSpeaking, !speakingSoon, recorder.state != .transcribing,
              recorder.state != .recording || !takeMayHoldWords,
              let prepared = SpokenText.prepare(words) else { return false }
        if recorder.state == .recording { yieldTake(reason: "gave way to an answer beside the step") }
        speakingSoon = true
        besideSoon = true
        stoppedReading = nil
        dropHeldCut()
        ReadAloudRows.shared.note(prepared.text, in: scope)
        Task {
            await speaker.speak(prepared.text, language: prepared.language, id: "beside-\(UUID().uuidString)")
            besideSoon = false
            followSpeaking()
        }
        return true
    }

    // MARK: - Listening while it works

    /// The session has not said all it has to.
    var answerIsDue: Bool { awaitingAnswer || streamTurnBeingRead }

    /// Only over the microphone that is open anyway: nothing is switched on and off between two sentences. Not
    /// while a card waits for them: it is answered on the screen, and the card says so.
    var listensWhileItWorks: Bool {
        duplex?.isOn == true && beside?.isOn() == true && sendsOut == 0 && waitingCards.isEmpty
    }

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
