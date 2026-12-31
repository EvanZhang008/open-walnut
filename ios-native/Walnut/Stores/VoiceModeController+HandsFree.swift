import Foundation

/// Hands-free voice mode: listen, hear the pause, send, read the answer, listen again.
///
///   listening ──(speech, then a 1.2 s pause)──▶ transcribing ──(words)──▶ waiting
///       ▲   │ (a tap before any words, a failure)                                │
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
/// Nothing throws words away: which takes are kept, and how the person is told, is in
/// VoiceModeController+KeptTakes.swift. A take the person opened (a tap, talking over)
/// never gives way, but for a tap that stopped the voice and said nothing (`givesWayAfterTheTap`).
extension VoiceModeController {
    static let monitorTick: Duration = .milliseconds(100)

    /// Voice mode was turned on: start listening, unless an answer is on its way.
    func begin() {
        guard handsFree else { return }
        listensOnItsOwn = true
        followEarphones()
        // Known before anything is lost to it.
        link.start()
        // Before the microphone: iOS keeps one open with Walnut left only under a card that shows.
        putUpCard()
        VoiceSpeed.learn()
        if let duplex {
            duplex.onBargeIn = { [weak self] in self?.bargeIn() }
            // From before its first sound: no words in it do not mean that the voice stopped itself.
            duplex.onBeganWithTheVoice = { [weak self] in self?.bargeIn(from: 1.5, overNothing: true) }
            followTheHardware(duplex)
            // The engine first, so the first answer and the first take both go through it.
            Task {
                if !(await duplex.start()) {
                    self.loseDuplex()
                }
                // Walnut may have been left while it switched on.
                self.awayChanged()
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
        closeIfPaused()
        sayBeside()
        sayReports()
        if followMainOnceQuiet() { return }
        // A card that came while an answer was read, or while they talked.
        if handsFree, hasCardToSay, isPresent, !pausedForAway, !speaker.isSpeaking, !speakingSoon,
           recorder.state == .idle, !takeOpens, !isClosed {
            Task {
                await sayWaitingCard()
                if !speaker.isSpeaking, !speakingSoon { await startTake(fromTap: false) }
            }
            return
        }
        guard mayListenOnItsOwn, recorder.state == .idle, !takeOpens else {
            listenWhenTheWorkIsQuiet()
            return
        }
        Task { await startTake(fromTap: false) }
    }

    /// Nothing stands in the way of listening on its own. Read again once the mic is
    /// open, because the speaker or the person may have moved while it opened. Not while
    /// an answer is written and read (the speaker is quiet between its sentences); once
    /// the person cut it, it listens.
    private var mayListenOnItsOwn: Bool {
        handsFree && listensOnItsOwn && !retrying && !pausedForAway && isPresent
            && !speaker.isSpeaking && !speakingSoon && wholeOnItsWay == nil && (!answerIsDue || listensWhileItWorks && workIsQuiet)
    }

    /// Listen now, as a tap of the mic does (after Stop).
    func listenNow() {
        listensOnItsOwn = true
        forgetPausesOfLostTakes()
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
            } else if takeRanAMoment || takeHeldASound {
                // The detector heard nothing, but it only reads loudness: the engine
                // decides. Words are sent; none, and the tap paused listening.
                logTakeEnd("tap, nothing heard", seconds: ran)
                await finishTake(pausesIfEmpty: !takeHeardSoftVoice)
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
            forgetPausesOfLostTakes()
            hangUpBeside()
            listensOnItsOwn = true
            isQuiet = false
            if noteCut(goesOn: true) || speaker.isSpeaking || speakingSoon { saidOver = "" }
            speakingFollow?.cancel()
            speakingSoon = false
            calledOff += 1
            speaker.stop(handoff: true)
            await startTake(fromTap: true)
        }
    }

    /// The person talked over the voice (`VoiceDuplex`): stop it, say where, and record
    /// them from their first word, which may be longer ago than `bargeInPreRoll` when they
    /// talked before the voice began.
    /// `from`: how much of what was heard starts the take, when that is known.
    func bargeIn(from: TimeInterval? = nil, overNothing: Bool = false) {
        guard handsFree, recorder.state == .idle, !takeOpens, speaker.isSpeaking,
              isPresent, !pausedForAway else { return }
        listensOnItsOwn = true
        forgetPausesOfLostTakes()
        holdAnswer()
        speakingFollow?.cancel()
        speakingSoon = false
        calledOff += 1
        let said = speaker.reading.map { BargeIn.said(of: $0.text, at: $0.spoken) } ?? ""
        speaker.stop(handoff: true)
        saidOver = overNothing ? "" : said
        speechBeforeTake = true
        let talked = from ?? duplex?.unrecordedTalk ?? 0
        Task { await startTake(fromTap: true, preRoll: max(Self.bargeInPreRoll, talked)) }
    }

    /// They spoke while the take that stopped the answer was being heard, and nothing recorded them: another
    /// take, from where that one ended. The answer waits on for it.
    func hearWhatCameSince(over: String?) -> Bool {
        guard listensOnItsOwn, isPresent, !pausedForAway, recorder.state == .idle, !takeOpens,
              duplex?.heardSinceTheTake(over: detector.thresholdDB) == true else { return false }
        saidOver = over
        speechBeforeTake = true
        Task { await startTake(fromTap: true, preRoll: DuplexInput.keepSeconds, answerWaits: true) }
        return true
    }

    /// They paused, their words are on the way, and nothing records them until the session is quiet or was
    /// read: when they go on meanwhile, another take opens from where the last one ended. No longer than a
    /// moment, and not once the voice sounds: talking over it is `bargeIn`'s, with its echo in the microphone.
    func listenForMore() {
        mayGoOn = duplex != nil && goesOnWithin > 0
        goesOnWatch?.cancel()
        let until = Date().addingTimeInterval(goesOnWithin)
        goesOnWatch = Task { [weak self] in
            while !Task.isCancelled, let self, self.mayGoOn {
                guard Date() < until || self.retrying, !self.isClosed, self.listensOnItsOwn, self.recorder.state != .recording,
                      self.duplex?.speaker.sounds != true else {
                    self.mayGoOn = false
                    return
                }
                if self.recorder.state == .idle, !self.takeOpens, !self.retrying, self.waitingCards.isEmpty, self.wentOn {
                    if self.speaker.isSpeaking {
                        self.bargeIn(from: DuplexInput.keepSeconds)
                    } else if !self.speakingSoon {
                        self.speechBeforeTake = true
                        await self.startTake(fromTap: true)
                    }
                }
                try? await Task.sleep(for: .milliseconds(30))
            }
        }
    }

    /// As loud as their words were, since that take, and in no take.
    private var wentOn: Bool { mayGoOn && duplex?.heardSinceTheTake(over: detector.nearDB) == true }

    /// What a take that began over the voice turned out to hold. Nothing, or only the voice's own
    /// words: it stopped itself. Told to the detector, and to the log without a word of either.
    func noteHeard(_ heard: String, over said: String?) {
        guard let said, !said.isEmpty else { return }
        let itself = BargeIn.onlyItself(heard: heard, said: said)
        AppLog.info("voice-mode", "heard over the voice", ["what": itself ? "only itself" : "the person"])
        if itself { duplex?.stoppedItself(heard: heard.contains { $0.isLetter || $0.isNumber }) }
    }

    /// How much of what the mic heard before a talk-over was noticed starts the take.
    static let bargeInPreRoll: TimeInterval = 0.8

    /// `fromTap`: the person asked to talk, so an answer on its way or being read
    /// gives way; on its own it listens only when nothing else is going on.
    /// `answerWaits`: the take before this one stopped it, and what came since is still to be read.
    /// `byPerson`: the person opened this take to talk (a tap of the mic, talking over the
    /// voice), so nothing arriving makes it give way (`takeMayHoldWords`).
    private func startTake(fromTap: Bool, byPerson: Bool = true, preRoll: TimeInterval = 0.2, answerWaits: Bool = false) async {
        let goesOn = wentOn
        let spokeBefore = speechBeforeTake || goesOn
        let preRoll = goesOn ? DuplexInput.keepSeconds : preRoll
        speechBeforeTake = false
        let over = saidOver
        saidOver = nil
        guard recorder.state == .idle, !startingTake else { return }
        takeSaidOver = nil
        guard !retrying, fromTap ? handsFree && listensOnItsOwn && isPresent : mayListenOnItsOwn else {
            cutHeldAnswer()
            // An answer that came as it was about to open waited for it.
            if spokeBefore { evaluate(now: Date()) }
            return
        }
        // With the earphones out, or a call that took the audio, what is unread waits through every take.
        if !notAloud, !wasTaken, !aloudSoon, !answerWaits {
            leftForTake = nil
            leftAt = nil
            leftTurn = nil
            forgetHeldTurn()
            // A take that waits for the link held it: the session writes on, and that is read.
            if !fromTap, worksBeside, let turn = streamTurn, turn.held, !turn.over { streamTurn?.held = false }
        }
        startingTake = true
        wroteUnderTake = nil
        defer { startingTake = false }
        let standsBy = !fromTap && answerIsDue
        // The turn is read on once it says more, and the speaker reads no more of what it was stopped in.
        if !standsBy { speaker.stop(handoff: true) }
        AppLog.info("voice-mode", "listening", [
            "source": goesOn ? "they went on" : preRoll >= Self.bargeInPreRoll ? "talked over the voice" : fromTap ? "tap" : standsBy ? "while it works" : "on its own",
        ])
        let started = await openMic(preRoll: preRoll)
        takePreRoll = duplex != nil ? preRoll : 0
        // The audio is back with nobody saying so.
        let isBack = started && wasTaken
        if started { wasTaken = false }
        guard started else {
            cutHeldAnswer()
            listensOnItsOwn = false
            notice = recorder.errorMessage ?? "Couldn't start the microphone."
            return
        }
        // Turned off, the app left, or an answer started while the mic was opening:
        // the answer has the audio session, so the take gives way.
        guard listensOnItsOwn, !pausedForAway, isPresent, !speaker.isSpeaking, !speakingSoon else {
            yieldTake(reason: "opened too late")
            return
        }
        if isBack, !fromTap, !notAloud, hasUnread {
            yieldTake(reason: "gave way to what waited")
            startingTake = false
            if !readWhatTheSoundStopped() { resumeIfQuiet() }
            return
        }
        // What the session said meanwhile is told as unheard once these words go out.
        takeStandsBy = standsBy || goesOn && answerIsDue
        // Standing by, the first word wakes it.
        if !isQuiet, !standsBy { WalnutAPI.wakeVoiceEngine() }
        var detector = TalkPauseDetector()
        detector.sendsOnPause = true
        detector.pauseToSend = pauseToSendSeconds
        detector.noSpeechTimeout = quietPauseSeconds
        detector.roomDB = duplex?.roomDB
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

    func openMic(preRoll: TimeInterval) async -> Bool {
        if let micOpener { return await micOpener() }
        if let duplex {
            var on = duplex.isOn
            if !on { on = await duplex.start() }
            if on { return await recorder.start(on: duplex, preRoll: preRoll) }
            // A call has the microphone: it comes back with the call's end.
            if wasTaken, !duplex.isBroken { return false }
            // The engine would not start: the usual speaker and recorder, for this voice mode.
            loseDuplex()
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
                    self.cutHeldAnswer()
                    return
                }
                // The open mic stopped under the take (a call, a headset change): its file
                // is closed. Kept with Retry; listening waits for a tap.
                if let duplex = self.duplex, !duplex.isOn {
                    self.keepStoppedTake("the open mic stopped")
                    return
                }
                guard let level = self.recorder.liveLevel() else {
                    // Stopped under the take (a call): keep what it holds.
                    unread += 1
                    if unread >= 5 {
                        AppLog.warn("voice-mode", "the take's loudness stopped coming", [:])
                        self.keepStoppedTake("loudness stopped coming")
                        return
                    }
                    continue
                }
                unread = 0
                let elapsed = Date().timeIntervalSince(since)
                let decision = self.detector.feed(level: level, at: elapsed) { self.duplex?.isSoftlyVoiced == true }
                self.noteSoftVoice(at: Date())
                if self.detector.hasSpeech != self.takeHeardSpeech {
                    self.takeHeardSpeech = self.detector.hasSpeech
                    if self.takeHeardSpeech { self.noteSpokeAfterStop() }
                    if self.takeHeardSpeech {
                        self.isQuiet = false
                        // It may have gone back to sleep while nobody talked.
                        WalnutAPI.wakeVoiceEngine()
                        self.recorder.speechBegan()
                    }
                }
                self.hearTakeSoFar(elapsed: elapsed)
                if elapsed >= self.listenFirstSeconds, level < self.detector.thresholdDB, self.givesWayAfterTheTap() { return }
                switch decision {
                case .keepListening:
                    continue
                case .pauseAfterSpeech, .tooLong:
                    AppLog.info("voice-mode", "a pause sends the take", [
                        "seconds": String(Int(elapsed)), "source": decision == .tooLong ? "max-duration" : "pause",
                    ])
                    self.logTakeEnd(decision == .tooLong ? "max duration" : "pause", seconds: elapsed)
                    Task { await self.finishTake(byPause: true) }
                case .noSpeech where level >= self.detector.thresholdDB:
                    // Someone may be starting to talk: the next take would lack their first word.
                    continue
                case .noSpeech:
                    self.quietMinute()
                }
                return
            }
        }
    }

    /// Told for a moment and not again for a while: whoever it was, they saw it or were not looking.
    func noteSoftVoice(at now: Date) {
        var tells = detector.heardSoftVoice
        if tells, !takeHeardSoftVoice {
            tells = now.timeIntervalSince(softVoiceToldAt) >= softVoiceApart
            if tells { softVoiceToldAt = now }
        } else if now.timeIntervalSince(softVoiceToldAt) >= NoticeTiming.seconds(softVoiceStays) {
            tells = false
        }
        if tells != takeHeardSoftVoice { takeHeardSoftVoice = tells }
    }

    /// A tap stopped the voice and nothing was said: the take is one they did not open from here on, and
    /// what the session wrote meanwhile is read.
    private func givesWayAfterTheTap() -> Bool {
        guard takeSaidOver == "", takeFromTap, !detector.hasSpeech else { return false }
        takeFromTap = false
        guard leftForTake != nil || streamTurn?.heldForTake == true else { return false }
        yieldTake(reason: "nothing said after the tap")
        if !readWhatTheSoundStopped() { resumeIfQuiet() }
        return true
    }

    /// The words so far: the whole take once it has gone still (`VoiceHearAhead`), a draft for
    /// the box while they talk.
    private func hearTakeSoFar(elapsed: TimeInterval) {
        let url = recorder.liveTakeURL
        let stillFor = heldAnswer != nil ? detector.calmFor : detector.stillFor
        if hearAhead.tick(takeURL: url, stillFor: detector.hasSpeech ? stillFor : nil, elapsed: elapsed) {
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

    func stopMonitor() {
        monitor?.cancel()
        monitor = nil
        takeStartedAt = nil
        takeFromTap = false
        if let db = detector.talkerDB { duplex?.theirDB = db }
        if takeHeardSpeech { takeHeardSpeech = false }
        if takeHeardSoftVoice { takeHeardSoftVoice = false }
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
            self.lastWord = Date()
            // What the session wrote while the words beside its step were read.
            if Self.isBeside(self.speaker.reading?.id ?? "") { self.evaluate(now: Date()) }
            // Read to its end with Walnut away: the open mic closes (nothing is listened
            // to away); a take reopens it on return.
            if self.pausedForAway || !self.isPresent, self.recorder.state != .recording {
                self.duplex?.stop()
            }
            self.resumeIfQuiet()
        }
    }

    /// Walnut leaves the front. With its card showing, voice mode goes on. Without: a take nobody
    /// spoke into is dropped and listening waits for the return; words already said are sent.
    func appWillResign() {
        reportsStayUnread()
        guard !goesOnAway else {
            AppLog.info("voice-mode", "going on with Walnut left", [:])
            closeIfPaused(leaving: true)
            return
        }
        // Away, nothing is listened to: the open mic closes unless the voice still reads
        // (an answer being read is read to its end); a take reopens it on return.
        if let duplex, duplex.isOn, !speaker.isSpeaking, recorder.state != .recording {
            duplex.stop()
        }
        guard handsFree, listensOnItsOwn else { return }
        pausedForAway = true
        guard recorder.state == .recording else { return }
        if detector.hasSpeech || takeRanAMoment || takeHeldASound {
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
