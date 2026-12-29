import Foundation

/// Nothing the person said in voice mode is lost, and they are told of what was not sent.
///
/// The pause detector only reads loudness, and it can miss a voice it should hear
/// (2026-12-20: a whole minute of the person talking went unheard, the key showed "pause",
/// and the tap that paused deleted the take). So a take is deleted only by Cancel, or when
/// nothing in it was louder than the room (`takeHeldASound`), however short it was:
///
///   a tap, leaving Walnut ──▶ the engine decides: words are sent; none, and it is kept
///   an answer or a card takes its place, a quiet minute,
///   its sound stopped, voice mode closes ──▶ kept, never sent on its own
///   kept ──▶ a row with why, Retry and Discard, also while it listens on (`keptNote`)
///
/// The same rules as the web's voice conversation. Every take's end is logged with the
/// detector's readings, so a miss can be read from the phone's log.
extension VoiceModeController {
    static let noWordsNote = "No words found in what you said."
    static let maybeWordsNote = "This may have your words, not sent."

    /// A tap on a take that ran this long asks the engine even in a silent room: someone may
    /// have spoken in it (a short "yes" takes about half a second).
    static let keepsTakeAfter: TimeInterval = 0.6

    /// The take ran `keepsTakeAfter` or more.
    var takeRanAMoment: Bool {
        guard recorder.state == .recording else { return false }
        return takeRan >= Self.keepsTakeAfter
    }

    var takeRan: TimeInterval { takeStartedAt.map { Date().timeIntervalSince($0) } ?? 0 }

    /// The take may hold words: the detector heard speech, or the person opened it.
    var takeMayHoldWords: Bool { detector.hasSpeech || takeFromTap }

    /// How far under the speech threshold a sound still counts as maybe a voice.
    static let nearSpeechDB: Float = 6
    /// Louder than the room by this much is a sound, and the quietest one asked about.
    static let overRoomDB: Float = 8
    static let quietestSoundDB: Float = -60

    /// Something in the take was louder than its room, in two readings (0.1 s): a key's click is one.
    var takeRoseOverRoom: Bool {
        detector.hasSpeech || detector.heardSoftVoice || detector.floorDB.map { detector.steadyLoudestDB >= max(Self.quietestSoundDB, $0 + Self.overRoomDB) } ?? false
    }

    /// The same, or near speech at all: the floor may have learned a soft voice that started at
    /// once, which lifts the room up to it. A loud room is near speech too, so this only decides
    /// where the engine was not asked.
    var takeHeldASound: Bool {
        takeRoseOverRoom || detector.steadyLoudestDB >= min(detector.thresholdDB, detector.minSpeechDB) - Self.nearSpeechDB
    }

    /// One that stood by while the session worked gives way after nearly every answer, and any street has sounds in
    /// it: there only one in which somebody talks softly or may just have begun to is kept. In a quiet room a soft voice
    /// stands out, and is kept as ever.
    private var takeIsWorthKeeping: Bool {
        guard takeStandsBy else { return takeHeldASound }
        return detector.mayJustHaveBegun || detector.heardSoftVoice || detector.isInAQuietRoom && takeRoseOverRoom
    }

    /// The take gives way (an answer to read, a card to announce, a mic that opened too late, voice
    /// mode closing): kept with Retry when it may hold words, else it goes.
    func yieldTake(reason: String) {
        // One that never was listened to has no readings: those of the take before say nothing of it.
        endTake(reason, keep: takePreRoll >= Self.bargeInPreRoll || takeStartedAt != nil && (takeMayHoldWords || takeIsWorthKeeping))
    }

    /// A minute with no speech heard: kept when there was a sound, never sent on its own (an
    /// engine can find words in a quiet room).
    func endQuietTake() {
        endTake("quiet minute", keep: takeIsWorthKeeping || takePreRoll >= Self.bargeInPreRoll)
    }

    /// The take's sound stopped under it: kept, and it listens again on a tap.
    func keepStoppedTake(_ why: String) {
        endTake(why, keep: true)
        listensOnItsOwn = false
    }

    private func endTake(_ reason: String, keep: Bool) {
        guard recorder.state == .recording else { return }
        logTakeEnd(keep ? "\(reason), kept" : reason, seconds: takeRan)
        stopMonitor()
        forgetTakeWords()
        cutHeldAnswer()
        if keep {
            keptNote = Self.maybeWordsNote
            recorder.preserveAndStop(reason: "voice-mode: \(reason)")
        } else {
            recorder.cancel()
        }
    }

    /// Delete the take in progress, nothing sent: the person's Cancel, or a tap before
    /// anything was heard.
    func discardTake(reason: String = "cancelled") {
        if recorder.state == .recording { logTakeEnd(reason, seconds: takeRan) }
        stopMonitor()
        forgetTakeWords()
        cutHeldAnswer()
        if recorder.state == .recording { recorder.cancel() }
    }

    /// The take is not sent: nothing more is heard of it.
    func forgetTakeWords() {
        liveWords.clear()
        hearAhead.drop()
    }

    /// The engine found no words in the take `id`. With a sound in it the person is told, and it
    /// is kept; the engine and the loudness both found nothing in any other, and it goes.
    func noteNoWords(take id: String?, heldASound: Bool) {
        // Its sentence would only stop the conversation, and starting to listen clears it.
        recorder.errorMessage = nil
        if heldASound { keptNote = Self.noWordsNote } else if let id { recorder.discardKept(id: id) }
    }

    /// The person tapped Retry on what was kept: the take being recorded makes way first (kept with
    /// them, and heard with them, when there is a sound in it). Words go out as if just said; none,
    /// and it waits for a tap with the reason on screen.
    func retryKept(includeRetired: Bool = false) async {
        guard !retrying, !isClosed else { return }
        // Every kept take goes with this tap, those that waited for the link too.
        forgetLostTakes()
        retrying = true
        // The microphone may be opening for the next take: that one makes way too.
        let deadline = Date().addingTimeInterval(3)
        while takeOpens, Date() < deadline { try? await Task.sleep(for: .milliseconds(20)) }
        if recorder.state == .recording {
            takeFromTap = false
            yieldTake(reason: "gave way to Retry")
        }
        let text = await recorder.retryPending(includeRetired: includeRetired)
        retrying = false
        guard let text else {
            if recorder.errorMessage != nil { listensOnItsOwn = false } else { resumeIfQuiet() }
            return
        }
        keptNote = nil
        // Closed meanwhile: old words are not sent behind their back.
        if isClosed { keepUnsent(text) } else { await deliverRecovered(text) }
    }

    static func surface(_ sessionID: String) -> String { "voice:\(sessionID)" }

    /// The first words started a session: what was said before them and not sent waits there.
    func handOver(to sessionID: String) async {
        await releaseLostTakes()
        // The words that started it are sent: they do not go along.
        sending = nil
        saveUnsent()
        handedOver = true
        if notAloud { Self.notAloudGoesOnIn = TimelineScope.sanitize(sessionID) }
        let store = recorder.store, from = recorder.surface, to = Self.surface(sessionID)
        let takes = await VoicePendingScans.shared.pending(in: store)
        await Task.detached(priority: .userInitiated) { store.moveUnsent(takes, from: from, to: to) }.value
    }

    /// Words that could not be sent, beside any kept before them. With voice mode closed they go in
    /// the draft of the box it closed over.
    func keepUnsent(_ text: String) {
        if isClosed, let closesInto { return Self.addToDraft(text, key: closesInto) }
        unsentText = [unsentText, text].compactMap(\.self).joined(separator: "\n")
    }

    static func addToDraft(_ words: String, key: String) {
        let draft = ComposerDrafts.shared.draft(key)
        ComposerDrafts.shared.setDraft(draft.isEmpty ? words : draft + " " + words, key: key)
    }

    func saveUnsent() {
        guard !handedOver else { return }
        let words = [sending, unsentText].compactMap(\.self)
        recorder.store.keepUnsentWords(words.isEmpty ? nil : words.joined(separator: "\n"), surface: recorder.surface)
    }

    // MARK: - Where the voice was stopped

    /// They cut the voice in `reading`: its line stays as it was, through what they say now.
    func holdStoppedReading(_ reading: VoiceReading) {
        guard NSMaxRange(reading.spoken) > 0 else { return }
        stoppedReading = reading
        spokeSinceStop = false
    }

    /// They began to talk: the first time since the stop is what they stopped it for, the next
    /// one is not.
    func noteSpokeAfterStop() {
        if spokeSinceStop { stoppedReading = nil }
        spokeSinceStop = true
    }
}
