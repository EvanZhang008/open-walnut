import Foundation

/// Hands-free voice mode: listen, hear the pause, send, read the answer, listen again.
///
///   listening ──(speech, then a 1.2 s pause)──▶ transcribing ──(words)──▶ waiting
///       ▲   │ (a tap before any words, a minute of quiet, a failure)             │
///       │   └──────────────▶ paused ──(a tap)──▶ listening                       ▼
///       └────────────(the answer was read, or the turn had nothing to read)── speaking
///
/// The same shape as the web's voice conversation (web/src/voice/conversation-machine.ts),
/// with one difference the phone forces: the mic is off while the answer is read, because
/// the speaker would be heard as speech. A tap of the mic (or Stop) ends the reading and
/// listens.
///
/// With the `voice_talk_over` experiment (`VoiceDuplex`), the mic stays open over the
/// answer, with the phone's own voice taken out of what it hears: talking over the voice
/// stops it and records the person from a moment before they were heard (`bargeIn`).
/// A duplex engine that will not start falls back to the speaker and recorder above.
///
/// Nothing throws words away. The pause detector only reads loudness, and it can miss a
/// voice it should hear (2026-12-20: a whole minute of the person talking went unheard,
/// the key showed "pause", and the tap that paused deleted the take). So a take that ran
/// a moment (`keepsTakeAfter`) is never deleted on its own: a tap or leaving Walnut send
/// it to the engine, which decides (words are sent, none pauses listening); a quiet
/// minute near speech level, a take that gives way to an answer, and one whose sound
/// stopped under it are kept with Retry (`yieldTake`, `endQuietTake`). A take the person
/// opened (a tap, talking over) never gives way. Only Cancel or a tap at once deletes one
/// (`discardTake`). Every take's end is logged
/// with the detector's readings, so a miss can be read from the phone's log.
extension VoiceModeController {
    static let monitorTick: Duration = .milliseconds(100)

    /// Voice mode was turned on: start listening, unless an answer is on its way.
    func begin() {
        guard handsFree else { return }
        listensOnItsOwn = true
        if let quickAck { Task { await quickAck.learn() } }
        if let words = ackForLaunch {
            ackForLaunch = nil
            askForAck(words, messageID: nil, busy: false)
        }
        if let duplex {
            duplex.onBargeIn = { [weak self] in self?.bargeIn() }
            // The engine first, so the first answer and the first take both go through it.
            Task {
                if !(await duplex.start()) {
                    self.duplex = nil
                    self.replaceSpeaker(with: SpeechOutput.shared)
                }
                self.resumeIfQuiet()
                self.evaluate(now: Date())
            }
            return
        }
        resumeIfQuiet()
    }

    /// What the status line and the box show while hands-free pauses.
    var pausedByPerson: Bool { handsFree && !listensOnItsOwn }

    /// Listen again when nothing else is going on: no take, no voice, no answer due.
    func resumeIfQuiet() {
        guard mayListenOnItsOwn, recorder.state == .idle, !startingTake else { return }
        Task { await startTake(fromTap: false) }
    }

    /// Nothing stands in the way of listening on its own. Read again once the mic is
    /// open, because the speaker or the person may have moved while it opened. Not while
    /// an answer is written and read (the speaker is quiet between its sentences); once
    /// the person cut it, it listens.
    private var mayListenOnItsOwn: Bool {
        handsFree && listensOnItsOwn && !pausedForAway && isAppActive()
            && !speaker.isSpeaking && !speakingSoon && ackSpeaking == nil && !awaitingAnswer && !streamTurnBeingRead
    }

    /// Listen now, as a tap of the mic does (after Stop).
    func listenNow() {
        listensOnItsOwn = true
        // Not a take the person opened to talk: an answer still coming is read over it.
        Task { await startTake(fromTap: true, byPerson: false) }
    }

    func handsFreeMicTapped() async {
        switch recorder.state {
        case .transcribing:
            return
        case .recording:
            let ran = takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0
            if detector.hasSpeech {
                // Done talking before the pause came: send now.
                logTakeEnd("tap", seconds: ran)
                await finishTake()
            } else if takeRanAMoment {
                // The detector heard nothing, but it only reads loudness: the engine
                // decides. Words are sent; none, and the tap paused listening.
                logTakeEnd("tap, nothing heard", seconds: ran)
                await finishTake(pausesIfEmpty: true)
            } else if takePreRoll >= Self.bargeInPreRoll {
                // Opened by talking over the voice: the words are in its pre-roll.
                logTakeEnd("tap after talking over", seconds: ran)
                await finishTake(pausesIfEmpty: true)
            } else {
                // Tapped at once: nobody spoke yet, the tap pauses listening.
                discardTake(reason: "tap at once")
                listensOnItsOwn = false
            }
        case .idle:
            listensOnItsOwn = true
            noteCut()
            speakingFollow?.cancel()
            speakingSoon = false
            speaker.stop(handoff: true)
            await startTake(fromTap: true)
        }
    }

    /// How long a take runs (from its own start, not its pre-roll) before nothing deletes
    /// it but Cancel: someone may have spoken in it (a short "yes" takes about half a second).
    static let keepsTakeAfter: TimeInterval = 0.6

    /// The take ran `keepsTakeAfter` or more.
    var takeRanAMoment: Bool {
        guard recorder.state == .recording else { return false }
        let ran = takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0
        return ran >= Self.keepsTakeAfter
    }

    /// The take may hold words: the detector heard speech, or the person opened it.
    var takeMayHoldWords: Bool { detector.hasSpeech || takeFromTap }

    /// The take gives way (an answer to read, a card to announce, a mic that opened too
    /// late): one that ran a moment is kept, with Retry, in case the detector missed the
    /// person; a shorter one held nobody's words and goes.
    func yieldTake(reason: String) {
        guard recorder.state == .recording else { return }
        let nearSpeech = takeCameNearSpeech
        let keep = takePreRoll >= Self.bargeInPreRoll || takeRanAMoment && (takeMayHoldWords || nearSpeech)
        logTakeEnd(keep ? "\(reason), kept" : reason, seconds: takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0)
        stopMonitor()
        forgetTakeWords()
        if keep {
            recorder.preserveAndStop(reason: "voice-mode: \(reason)")
        } else {
            recorder.cancel()
        }
    }

    /// A minute with no speech heard. The detector reads loudness only and can miss a
    /// voice, so a take that came near speech is kept with Retry, never sent on its own
    /// (an engine can find words in a quiet room); a take of a quiet room goes.
    func endQuietTake(seconds: TimeInterval) {
        guard recorder.state == .recording else { return }
        let nearSpeech = takeCameNearSpeech || takePreRoll >= Self.bargeInPreRoll
        logTakeEnd(nearSpeech ? "quiet minute, kept" : "quiet minute", seconds: seconds)
        stopMonitor()
        forgetTakeWords()
        if nearSpeech {
            recorder.preserveAndStop(reason: "voice-mode: quiet minute")
        } else {
            recorder.cancel()
        }
    }

    /// How far under the speech threshold a sound still counts as maybe a voice.
    static let nearSpeechDB: Float = 6

    /// The take's loudest sound came near speech: near the threshold, or near the
    /// quietest speech at all (the floor may have learned a soft voice that started at
    /// once, which lifts the threshold above it).
    var takeCameNearSpeech: Bool {
        detector.loudestDB >= min(detector.thresholdDB, detector.minSpeechDB) - Self.nearSpeechDB
    }

    /// Delete the take in progress, nothing sent: the person's Cancel, or a tap before
    /// anything could be said. The one way voice mode deletes a take.
    func discardTake(reason: String = "cancelled") {
        if recorder.state == .recording {
            logTakeEnd(reason, seconds: takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0)
        }
        stopMonitor()
        forgetTakeWords()
        if recorder.state == .recording { recorder.cancel() }
    }

    /// The take is not sent: nothing more is heard of it.
    func forgetTakeWords() {
        liveWords.clear()
        hearAhead.drop()
    }

    /// `fromTap`: the person asked to talk, so an answer on its way or being read
    /// gives way; on its own it listens only when nothing else is going on.
    /// The person talked over the voice (`VoiceDuplex`): stop it, say where, and record
    /// them from a moment before they were heard.
    func bargeIn() {
        guard handsFree, recorder.state == .idle, !startingTake, speaker.isSpeaking,
              isAppActive(), !pausedForAway else { return }
        listensOnItsOwn = true
        noteCut()
        speakingFollow?.cancel()
        speakingSoon = false
        let said = speaker.reading.map { BargeIn.said(of: $0.text, at: $0.spoken) } ?? ""
        speaker.stop(handoff: true)
        recordTalkOver(over: said)
    }

    /// What a take that began over the voice turned out to hold. Nothing, or only the voice's own
    /// words: it stopped itself. Told to the detector, and to the log without a word of either.
    func noteHeard(_ heard: String, over said: String?) {
        guard let said else { return }
        let itself = BargeIn.onlyItself(heard: heard, said: said)
        AppLog.info("voice-mode", "heard over the voice", ["what": itself ? "only itself" : "the person"])
        if itself { duplex?.stoppedItself() }
    }

    /// The person talks while nothing records them (`VoiceDuplex.unrecordedTalk`): record
    /// them from their first word, which may be longer ago than `bargeInPreRoll` when they
    /// talked before the voice began. `overVoice` false: no voice was cut by it, so what is
    /// heard may as well be the room; an answer that comes is read unless they say more, and
    /// only talk longer than a noise counts as words before the take began.
    func recordTalkOver(overVoice: Bool = true, over said: String? = nil) {
        listensOnItsOwn = true
        saidOver = said
        let talked = duplex?.unrecordedTalk ?? 0
        speechBeforeTake = overVoice || talked >= Self.surelyTalkSeconds
        Task {
            await startTake(fromTap: true, byPerson: overVoice, preRoll: max(Self.bargeInPreRoll, talked))
        }
    }

    /// Longer than a cough or a door, the 0.4 s before the first loud reading included.
    static let surelyTalkSeconds: TimeInterval = 1.2

    /// How much of what the mic heard before a talk-over was noticed starts the take.
    static let bargeInPreRoll: TimeInterval = 0.8

    /// `byPerson`: the person opened this take to talk (a tap of the mic, talking over the
    /// voice), so nothing arriving makes it give way (`takeMayHoldWords`).
    private func startTake(fromTap: Bool, byPerson: Bool = true, preRoll: TimeInterval = 0.2) async {
        let spokeBefore = speechBeforeTake
        speechBeforeTake = false
        let over = saidOver
        saidOver = nil
        guard recorder.state == .idle, !startingTake else { return }
        takeSaidOver = nil
        guard fromTap ? handsFree && listensOnItsOwn && isAppActive() : mayListenOnItsOwn else { return }
        startingTake = true
        defer { startingTake = false }
        speaker.stop(handoff: true)
        AppLog.info("voice-mode", "listening", [
            "source": preRoll >= Self.bargeInPreRoll ? "talked over the voice" : fromTap ? "tap" : "on its own",
        ])
        let started = await openMic(preRoll: preRoll)
        takePreRoll = duplex != nil ? preRoll : 0
        guard started else {
            listensOnItsOwn = false
            notice = recorder.errorMessage ?? "Couldn't start the microphone."
            return
        }
        // Turned off, the app left, or an answer started while the mic was opening:
        // the answer has the audio session, so the take gives way.
        guard listensOnItsOwn, !pausedForAway, isAppActive(), !speaker.isSpeaking, !speakingSoon else {
            yieldTake(reason: "opened too late")
            return
        }
        var detector = TalkPauseDetector()
        detector.sendsOnPause = true
        detector.pauseToSend = pauseToSendSeconds
        detector.noSpeechTimeout = quietPauseSeconds
        // What was heard before a talk-over's take began is speech: a short "stop" may be all
        // of it, and its pause sends it too.
        if spokeBefore { detector.noteSpeechBefore() }
        self.detector = detector
        startMonitor(since: Date())
        // After the monitor starts: starting it clears the last take's.
        takeFromTap = fromTap && byPerson
        takeSaidOver = over
        // An answer that ended while the mic opened was left for now: read it
        // (the take has heard nothing yet, so it gives way).
        startingTake = false
        evaluate(now: Date())
    }

    private func openMic(preRoll: TimeInterval) async -> Bool {
        if let micOpener { return await micOpener() }
        if let duplex {
            var on = duplex.isOn
            if !on { on = await duplex.start() }
            if on { return await recorder.start(on: duplex, preRoll: preRoll) }
            // The engine would not start: the usual speaker and recorder, for this voice mode.
            self.duplex = nil
            replaceSpeaker(with: SpeechOutput.shared)
        }
        #if DEBUG
        if let path = TalkDebug.replayFile {
            // The file stands in for the microphone's sound only; the session is
            // switched on as a real take does it, except in a silent run
            // (`AudioSilence`), which switches nothing on.
            if await recorder.activateForReplay() != nil { return false }
            return recorder._beginReplayTake(source: URL(fileURLWithPath: path))
        }
        #endif
        return await recorder.start()
    }

    /// Read the take's loudness from `since` on. The start is set here, after the old
    /// loop is stopped: `stopMonitor` clears it, and a loop with no start ends at once.
    private func startMonitor(since: Date) {
        stopMonitor()
        takeStartedAt = since
        monitor = Task { @MainActor [weak self] in
            var unread = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.monitorTick)
                guard !Task.isCancelled, let self, let since = self.takeStartedAt else { return }
                guard self.recorder.state == .recording else {
                    // Stopped under the take (a call, Siri) and not by this loop: the
                    // recorder kept its audio. Listening waits for a tap.
                    self.listensOnItsOwn = false
                    return
                }
                // The open mic stopped under the take (a call, a headset change): its file
                // is closed. Kept with Retry; listening waits for a tap.
                if let duplex = self.duplex, !duplex.isOn {
                    self.keepStoppedTake("the open mic stopped", seconds: Date().timeIntervalSince(since))
                    return
                }
                guard let level = self.recorder.liveLevel() else {
                    // Stopped under the take (a call): keep what it holds.
                    unread += 1
                    if unread >= 5 {
                        AppLog.warn("voice-mode", "the take's loudness stopped coming", [:])
                        self.keepStoppedTake("loudness stopped coming", seconds: Date().timeIntervalSince(since))
                        return
                    }
                    continue
                }
                unread = 0
                let elapsed = Date().timeIntervalSince(since)
                let decision = self.detector.feed(level: level, at: elapsed)
                if self.detector.hasSpeech != self.takeHeardSpeech {
                    self.takeHeardSpeech = self.detector.hasSpeech
                    // It may have gone back to sleep while nobody talked.
                    if self.takeHeardSpeech { WalnutAPI.wakeVoiceEngine() }
                }
                self.hearTakeSoFar(elapsed: elapsed)
                switch decision {
                case .keepListening:
                    continue
                case .pauseAfterSpeech, .tooLong:
                    AppLog.info("voice-mode", "a pause sends the take", [
                        "seconds": String(Int(elapsed)), "source": decision == .tooLong ? "max-duration" : "pause",
                    ])
                    self.logTakeEnd(decision == .tooLong ? "max duration" : "pause", seconds: elapsed)
                    Task { await self.finishTake() }
                case .noSpeech:
                    AppLog.info("voice-mode", "listening paused after a quiet minute", [:])
                    self.endQuietTake(seconds: elapsed)
                    self.listensOnItsOwn = false
                }
                return
            }
        }
    }

    /// The words so far: the whole take once it has gone still (`VoiceHearAhead`), a draft for
    /// the box while they talk.
    private func hearTakeSoFar(elapsed: TimeInterval) {
        let url = recorder.liveTakeURL
        if hearAhead.tick(takeURL: url, stillFor: detector.hasSpeech ? detector.stillFor : nil, elapsed: elapsed) {
            liveWords.yieldEngine()
        }
        if !hearAhead.isHearing {
            liveWords.tick(takeURL: url, heardSpeech: detector.hasSpeech, elapsed: elapsed)
        }
    }

    /// One line per take's end with what the detector read, so a voice it missed can be
    /// told from a quiet room in the phone's log.
    func logTakeEnd(_ how: String, seconds: TimeInterval) {
        AppLog.info("voice-mode", "take ended", [
            "how": how, "seconds": String(format: "%.1f", seconds),
            "heardSpeech": String(detector.hasSpeech),
            "floorDB": detector.floorDB.map { String(format: "%.0f", $0) } ?? "none",
            "loudestDB": String(format: "%.0f", detector.loudestDB),
            "thresholdDB": String(format: "%.0f", detector.thresholdDB),
        ])
    }

    /// The take's sound stopped under it: keep it with Retry, listen again on a tap.
    private func keepStoppedTake(_ why: String, seconds: TimeInterval) {
        logTakeEnd(why, seconds: seconds)
        stopMonitor()
        forgetTakeWords()
        listensOnItsOwn = false
        recorder.preserveAndStop(reason: "voice-mode: \(why)")
    }

    func stopMonitor() {
        monitor?.cancel()
        monitor = nil
        takeStartedAt = nil
        takeFromTap = false
        if takeHeardSpeech { takeHeardSpeech = false }
    }

    /// The speaker was asked to read: listen again once it is quiet.
    func followSpeaking() {
        speakingFollow?.cancel()
        speakingFollow = Task { @MainActor [weak self] in
            // The speaker reports speaking from its first word; give it a moment.
            try? await Task.sleep(for: .milliseconds(150))
            while !Task.isCancelled, let self, self.speaker.isSpeaking {
                try? await Task.sleep(for: .milliseconds(150))
            }
            guard !Task.isCancelled, let self else { return }
            self.speakingSoon = false
            // Read to its end with Walnut away: the open mic closes (nothing is listened
            // to away); a take reopens it on return.
            if self.pausedForAway || !self.isAppActive(), self.recorder.state != .recording {
                self.duplex?.stop()
            }
            self.resumeIfQuiet()
        }
    }

    /// Walnut leaves the front: a take nobody spoke into is dropped and listening
    /// waits for the return; words already said are sent.
    func appWillResign() {
        // Away, nothing is listened to: the open mic closes unless the voice still reads
        // (an answer being read is read to its end); a take reopens it on return.
        if let duplex, duplex.isOn, !speaker.isSpeaking, recorder.state != .recording {
            duplex.stop()
        }
        guard handsFree, listensOnItsOwn else { return }
        pausedForAway = true
        guard recorder.state == .recording else { return }
        if detector.hasSpeech || takeRanAMoment {
            // Words said, or maybe said: the engine decides; none, and it listens on return.
            logTakeEnd(detector.hasSpeech ? "left Walnut" : "left Walnut, nothing heard", seconds: takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0)
            Task {
                await finishTake()
                if self.pausedForAway, !self.speaker.isSpeaking { self.duplex?.stop() }
            }
        } else {
            discardTake(reason: "left Walnut at once")
            duplex?.stop()
        }
    }
}
