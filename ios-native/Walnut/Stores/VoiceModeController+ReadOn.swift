import Foundation

/// A sound that turns out to hold no words (a cough, a car, wind) costs nothing of the answer: one it stopped
/// goes on from the start of the sentence it was in, as on the web, and one that came meanwhile is read.
/// Whether there were words is the whole test.
///
///   talk-over ──▶ the voice stops at once, the answer is held ──▶ the take is heard
///                    words ──▶ the answer is cut: the session learns where, and the words are sent
///                 no words ──▶ it is read on, and what the session wrote meanwhile after it
///
/// Any other end of the take (Cancel, a call, no network, Walnut left with no card) is a cut.
struct HeldAnswer {
    let reading: VoiceReading
    /// The turn being read as it was before the cut; nil for an answer read whole.
    let turn: StreamTurn?
    /// What the session is told once it is a cut.
    var report: String?
}

extension VoiceModeController {
    /// They seem to talk over the voice: note the cut, and tell nobody yet.
    func holdAnswer() {
        guard let reading = speaker.reading, speaker.isSpeaking, !Self.isOwnLine(reading.id) else {
            noteCut()
            return
        }
        heldAnswer = HeldAnswer(reading: reading, turn: streamTurn, report: nil)
        noteCut()
    }

    /// It was the person: the answer is cut where it stopped.
    func cutHeldAnswer() {
        guard let held = heldAnswer else { return }
        heldAnswer = nil
        if let heard = held.report { sendCutReport(heard: heard) }
    }

    /// There were no words: read what the sound stopped, or what came while it was recorded and is newer.
    /// False: there is nothing to read.
    func readWhatTheSoundStopped() -> Bool {
        let row = leftForTake
        leftForTake = nil
        if let turn = streamTurn, turn.heldForTake, row == nil || !turn.over {
            heldAnswer = nil
            streamTurn?.held = false
            streamTurn?.heldForTake = false
            streamTurn?.done = false
            evaluate(now: Date())
            return speakingSoon
        }
        if let row {
            heldAnswer = nil
            forgetHeldTurn()
            guard isPresent else {
                // Read on return.
                takeAsUnread(row)
                return false
            }
            speakingSoon = true
            Task { await speak(row) }
            return true
        }
        guard let held = heldAnswer else { return false }
        let from = held.reading.sentenceStart
        guard let duplex, isPresent, !speaker.isSpeaking, duplex.speaker.readOn(id: held.reading.id, from: from) else {
            cutHeldAnswer()
            return false
        }
        heldAnswer = nil
        AppLog.info("voice-mode", "no words over the answer, reading on", ["fromChar": String(from)])
        if held.report != nil { reportedCuts.remove(held.reading.id) }
        stoppedReading = nil
        if let turn = held.turn, turn.id == streamTurn?.id {
            streamTurn?.cut = turn.cut
            streamTurn?.stopped = turn.stopped
            // Its end came while it was held: read after this (`evaluate`).
            streamTurn?.done = turn.done
        }
        followSpeaking()
        evaluate(now: Date())
        return true
    }

    /// A part of the turn moved into a row while the turn waits on what a sound was: its rest is read then.
    func keepClosedPart(_ text: String) -> Bool {
        guard let turn = streamTurn, turn.heldForTake || turn.stopped && heldAnswer?.turn?.id == turn.id else { return false }
        streamTurn?.closedParts.append(text)
        return true
    }

    /// The rest of those parts, once the turn may be read again (`evaluate`).
    func readClosedParts() {
        guard let turn = streamTurn, !turn.closedParts.isEmpty, !turn.stopped, !turn.held, !turn.done,
              isPresent, !startingTake, recorder.state == .idle else { return }
        streamTurn?.closedParts = []
        // Over, and only its rows are left: they hold every part, and the turn's end is read from them.
        if turn.over, latestLiveText.isEmpty { return }
        streamTurn?.read = true
        turn.closedParts.forEach(flushPart)
    }

    /// The turn a take kept unread stays so: its row was read, or words were said.
    func forgetHeldTurn() {
        guard streamTurn?.heldForTake == true else { return }
        streamTurn?.heldForTake = false
        streamTurn?.closedParts = []
    }
}

extension VoiceReading {
    /// Where the sentence being said starts (UTF-16).
    var sentenceStart: Int {
        let ns = text as NSString
        var start = 0
        ns.enumerateSubstrings(in: NSRange(location: 0, length: ns.length), options: [.bySentences, .substringNotRequired]) { _, range, _, stop in
            if range.location > spoken.location { stop.pointee = true } else { start = range.location }
        }
        return start
    }
}
