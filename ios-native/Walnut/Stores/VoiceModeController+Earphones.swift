import Foundation

/// Earphones taken out while voice mode is on: people may be near, so nothing more is read through the
/// phone's speaker. It listens and sends on, and says so on the voice bar, on a panel's strip and on its card.
///
///   earphones out ──▶ `notAloud`: the voice stops, and what it had not said waits
///   Read aloud, or earphones in ──▶ it reads on from the sentence it was in, or a newer answer instead
///
/// It is as a take with words that lasts that long: the same marks hold what waits (`leftForTake`,
/// `StreamTurn.heldForTake`) and `readWhatTheSoundStopped` reads it. A tap of the mic or talking does not end
/// it. Words of theirs end an answer the voice had begun, as any words do; one it never began waits on.
extension VoiceModeController {
    /// The voice mode that goes on in the session the first words started (`handOver`).
    static var notAloudGoesOnIn: String?

    func followEarphones() {
        if Self.notAloudGoesOnIn == scope { notAloud = true }
        Self.notAloudGoesOnIn = nil
        earphones = EarphoneWatch(
            gone: { [weak self] in self?.earphonesLeft() },
            back: { [weak self] in Task { await self?.readAloud(why: "earphones in") } }
        )
    }

    var hasUnread: Bool { leftForTake != nil || leftTurn != nil || streamTurn?.heldForTake == true }

    func earphonesLeft() {
        guard handsFree, !isClosed, !notAloud else { return }
        AppLog.info("voice-mode", "earphones out, not reading aloud", ["wasReading": String(speaker.isSpeaking)])
        let stopped = keepTheRest()
        notAloud = true
        if stopped { resumeIfQuiet() }
    }

    /// The voice stops here (earphones out, a call), and what it had not said waits, marked at its sentence.
    /// False: it was not reading.
    @discardableResult
    func keepTheRest() -> Bool {
        let sound = heldAnswer
        let reading = sound?.reading ?? speaker.reading
        // Also between two sentences of an answer still being written.
        let reads = speaker.isSpeaking || speakingSoon || streamTurn?.read == true && streamTurnBeingRead
        let turn = streamTurn
        if let sound {
            // A sound had stopped it a moment ago: its take may still hold words.
            heldAnswer = nil
            if let heard = sound.report { heldCut = (sound.reading.id, heard) }
        } else if reads {
            // Told once they say something.
            noteCut(goesOn: true)
        }
        guard sound != nil || reads else { return false }
        let isReports = reportsWait(insteadOf: reading)
        // Said again once it reads aloud.
        if speaker.isSpeaking, let id = reading?.id, id.hasPrefix("needs-answer-"), !id.contains("not-sent") { announcedRequests.subtract(waitingCards) }
        // What is being read is newer than anything that waited.
        if sound == nil, !isReports, reading.map({ !Self.isOwnLine($0.id) }) ?? true { (leftForTake, leftAt, leftTurn) = (nil, nil, nil) }
        if isReports {
            // Under their key.
        } else if let turn, turn.read, reading?.id == turn.id || !turn.over && !turn.stopped {
            streamTurn = waiting(turn, from: reading)
            awaitNoMore()
        } else if let reading, sound != nil || speaker.isSpeaking, !reading.isDone, !Self.isOwnLine(reading.id), !Self.isBeside(reading.id), leftForTake == nil {
            leftForTake = lastAnswer
            leftAt = reading
        }
        if let row = rowBeingFetched { leave(row) }
        rowBeingFetched = nil
        calledOff += 1
        guard sound == nil else { return false }
        speakingFollow?.cancel()
        speakingSoon = false
        speaker.stop(handoff: true)
        return true
    }

    /// `turn` as it waits to be read on from the sentence `reading` was in.
    func waiting(_ turn: StreamTurn, from reading: VoiceReading?) -> StreamTurn {
        var turn = turn
        var at = turn.queue.spokenCount
        if let reading, reading.id == turn.id, !reading.isDone {
            let said = (reading.text as NSString).substring(to: reading.sentenceStart)
            at = min(place(of: reading, in: turn), turn.readFrom + VoiceReadQueue.letters([said]).count)
        } else if reading.map({ !Self.isOwnLine($0.id) }) ?? true {
            // What was handed out and never reached the voice too.
            at = place(of: reading, in: turn)
        }
        let queue = turn.queue
        turn.readAgain(from: at)
        // All of it was said.
        if at == queue.spokenCount { turn.queue = queue }
        turn.stopped = false
        turn.cut = false
        turn.held = true
        turn.heldForTake = true
        return turn
    }

    /// Words of theirs go out: an answer the voice had begun is not gone on with.
    func forgetWhatItBegan() {
        if streamTurn?.read == true { forgetHeldTurn() }
        leftTurn = nil
        if leftAt != nil { leftForTake = nil }
        leftAt = nil
    }

    /// Read aloud was tapped, or earphones are in: what waits is read, never over their talking.
    func readAloud(why: String) async {
        guard notAloud, !isClosed else { return }
        AppLog.info("voice-mode", "reading aloud again", ["why": why, "unread": String(hasUnread)])
        notAloud = false
        aloudSoon = true
        defer { aloudSoon = false }
        while !isClosed, startingTake || recorder.state == .transcribing { try? await Task.sleep(for: .milliseconds(20)) }
        // A call has the audio: `goOnAgain` reads it.
        guard !notAloud, !isClosed, !wasTaken, !speaker.isSpeaking, !speakingSoon else { return }
        if hasUnread, recorder.state == .recording {
            // They talk, or may: its end reads it when it held no words.
            guard !detector.hasSpeech, takePreRoll < Self.bargeInPreRoll else { return }
            takeFromTap = false
            yieldTake(reason: "gave way to Read aloud")
        }
        if hasUnread, readWhatTheSoundStopped() { return }
        evaluate(now: Date())
        guard !speakingSoon else { return }
        if hasCardToSay { await sayWaitingCard() }
        resumeIfQuiet()
    }

    /// A line of Walnut's own.
    func say(_ line: String, language: String, id: String) async {
        guard !notAloud else { return }
        await speaker.speak(line, language: language, id: id)
    }
}
