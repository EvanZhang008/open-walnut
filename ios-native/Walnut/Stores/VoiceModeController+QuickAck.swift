import Foundation

/// Hands-free says one short sentence about what the person just said, while the session
/// already works on it (Evan, 2026-12-22: answer him as soon as possible, "working on it",
/// and by then the work has started).
///
///   words ─┬─▶ the send (told that Walnut says the first sentence)
///          └─▶ the sentence is written beside it, and comes once the session has the words
///                  │ nothing of the answer read, nobody talking, not late
///                  ▼
///              it is said; the answer's first piece waits behind it
///
/// It is never a reading of an answer: Replay does not say it, and a cut during it tells the
/// session only about an answer that already waited behind it (`cutDuringAck`).
extension VoiceModeController {
    static let ackPrefix = "ack-"
    /// A sentence is at most 140 characters: well under this read aloud.
    static let ackLongest: TimeInterval = 25

    /// An acknowledgement being said.
    struct AckSpeaking: Equatable {
        let id: String
        /// The turn read before it began, if any: any other turn's pieces wait behind it.
        let turnBefore: String?
        /// An answer to read whole waits behind it.
        var rowWaits = false
    }

    /// The voice says the acknowledgement, not an answer.
    var isSayingAck: Bool { speaker.isSpeaking && speaker.reading?.id.hasPrefix(Self.ackPrefix) == true }

    /// The words go out: ask for their sentence. Answers the id to send them under, or nil
    /// when the session says its own first sentence.
    func beginAck(_ words: String) -> String? {
        dropAck()
        // Turned off while his words were turned into text: they are sent, and nothing is said.
        guard !isClosed, handsFree, let quickAck, quickAck.isOn else { return nil }
        let id = SendRetryPolicy.newMessageId()
        askForAck(words, messageID: id, busy: latestStreaming)
        return id
    }

    /// `messageID` nil: the words started this session (`ackForLaunch`).
    func askForAck(_ words: String, messageID: String?, busy: Bool) {
        guard let quickAck else { return }
        let since = Date()
        // What was read to them last in this voice mode, never a line of Walnut's own.
        let before = speaker.reading.flatMap { $0.id == readingAtStart || Self.isOwnLine($0.id) ? nil : $0.text }
        let saidAt = self.saidAt
        ackRound = Task { @MainActor [weak self] in
            guard let answer = await quickAck.write(words, before: before, busy: busy, messageID: messageID),
                  let say = answer.say, !Task.isCancelled else { return }
            if answer.kind == "answer", !busy {
                // It can answer at once: only when it does not is something said first.
                let left = (self?.ackAnswerGrace ?? 0) - (answer.reachedMsAgo ?? 0) / 1_000
                if left > 0 { try? await Task.sleep(for: .seconds(left)) }
            }
            guard !Task.isCancelled, let self else { return }
            if let why = self.ackIsPast(kind: answer.kind, busy: busy, since: since, saidAt: saidAt) {
                AppLog.info("voice-mode", "no quick acknowledgement", ["why": why])
                if why == Self.theyTalkOn { self.recordTalkOver(overVoice: false) }
                return
            }
            quickAck.noteSaid(say.text)
            self.sayAck(say)
        }
    }

    func dropAck() {
        ackRound?.cancel()
        ackRound = nil
    }

    /// With the microphone open they are heard going on, though no take runs: one starts,
    /// where the sentence would have talked over them.
    private static let theyTalkOn = "the person talks on"

    /// Why the acknowledgement has no place any more, or nil.
    private func ackIsPast(kind: String, busy: Bool, since: Date, saidAt: Date?) -> String? {
        if Date().timeIntervalSince(since) > VoiceQuickAck.lateSeconds { return "late" }
        if !awaitingAnswer { return "the answer came first" }
        if !isAppActive() { return "Walnut is away" }
        if recorder.state != .idle || startingTake { return "the person talks" }
        if duplex?.unrecordedTalk != nil { return Self.theyTalkOn }
        if speaker.isSpeaking || speakingSoon || ackSpeaking != nil { return "something is read" }
        if let turn = streamTurn, turn.read, !turn.over, !turn.stopped { return "the answer came first" }
        if kind == "answer", !busy, !latestLiveText.isEmpty { return "the answer came first" }
        // The person's wait began at their last word: a slow transcription is part of it. Last,
        // so someone who talks on is still recorded.
        if let saidAt, Date().timeIntervalSince(saidAt) > ackLongestSilence { return "late after a slow transcription" }
        return nil
    }

    private func sayAck(_ say: VoiceQuickAck.Answer.Say) {
        speakingFollow?.cancel()
        let id = Self.ackPrefix + UUID().uuidString
        ackSpeaking = AckSpeaking(id: id, turnBefore: streamTurn?.read == true ? streamTurn?.id : nil)
        AppLog.info("voice-mode", "quick acknowledgement", ["chars": String(say.text.count)])
        let speaker = self.speaker
        // In the chain of the answer's pieces: the first of them waits for it.
        let task = Task { @MainActor [weak self] in
            self?.stoppedReading = nil
            await speaker.speak(say.text, language: say.language, id: id)
            // Bounded: a voice the system never reports as ended must not hold the answer.
            let end = Date().addingTimeInterval(Self.ackLongest)
            while !Task.isCancelled, Date() < end, speaker.isSpeaking, speaker.reading?.id == id {
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard let self else { return }
            // What waits behind it goes on by itself (`speakingSoon`).
            if self.ackSpeaking?.rowWaits != true { self.ackSpeaking = nil }
            if !self.speakingSoon { self.followSpeaking() }
        }
        ackTask = task
        enqueueChain = task
    }

    /// An answer to read whole waits for the acknowledgement being said. False when the
    /// person cut in meanwhile: it is not read (Replay reads it).
    func waitForAck() async -> Bool {
        guard let id = ackSpeaking?.id, let ackTask else { return true }
        ackSpeaking?.rowWaits = true
        await ackTask.value
        guard ackCutID != id else { return false }
        if ackSpeaking?.id == id { ackSpeaking = nil }
        return true
    }

    /// The person cut in while the acknowledgement was said. Nil: none is being said. Else
    /// whether an answer waited behind it; none of that answer was heard, and it is not read.
    func cutDuringAck() -> Bool? {
        guard let ack = ackSpeaking else { return nil }
        ackSpeaking = nil
        ackCutID = ack.id
        let turnWaits = streamTurn.map { $0.read && !$0.stopped && $0.id != ack.turnBefore } ?? false
        guard turnWaits || ack.rowWaits else { return false }
        if turnWaits {
            streamTurn?.cut = true
            streamTurn?.stopped = true
            if let id = streamTurn?.id { reportedCuts.insert(id) }
        }
        return true
    }

    /// Said by Walnut itself, no answer of the session's.
    static func isOwnLine(_ id: String) -> Bool {
        id.hasPrefix("needs-answer-") || id.hasPrefix(ackPrefix)
    }
}
