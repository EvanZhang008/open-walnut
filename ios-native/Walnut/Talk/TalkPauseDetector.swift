import Foundation

/// Decides when a Talk to Walnut take is over, from the microphone's loudness.
///
/// The person presses the Action Button and talks. The take ends when they say
/// so (Send, or a second press), never on a pause by itself, because a pause
/// that sends puts pressure on the speaker; it gives up on its own only
/// when nothing at all was heard, and ends at `maxDuration`. A pause ends it
/// only with `sendsOnPause`. Pure value logic: fed one level reading at a
/// time (`feed`), it answers what to do, which is what the unit tests drive.
///
/// The threshold follows the room: the quietest stretch heard so far is the
/// noise floor, and speech is anything clearly above it. A fixed dB line
/// either missed soft speech in a quiet room or never heard a pause on a street.
struct TalkPauseDetector {
    enum Decision: Equatable {
        case keepListening
        /// Speech came and then a pause: send what was said.
        case pauseAfterSpeech
        /// Nothing that sounded like speech in `noSpeechTimeout`.
        case noSpeech
        /// The take reached `maxDuration`: it ends (and waits for the person to send it).
        case tooLong
    }

    /// Whether a pause after speech ends the take. Off: Talk sends only when the
    /// person says so.
    var sendsOnPause = false
    /// How long a quiet stretch after speech ends the take (with `sendsOnPause`).
    /// Long enough for a breath between two sentences, short enough to feel immediate.
    var pauseToSend: TimeInterval = 1.8
    /// Outdoors a passer-by, a siren or steps stand over the room's floor and never let the pause come. Whoever
    /// talks into the phone is louder than those: this long with nothing nearer than `underVoiceDB` to their
    /// own voice ends the take too. Not in a room as quiet as `quietRoomDB`, where such a sound is them.
    var farSoundsToSend: TimeInterval = 2
    var underVoiceDB: Float = 8
    /// No voice counts as louder: a truck before their first word would pass for it, and they for a far sound.
    var loudestVoiceDB: Float = -25
    var quietRoomDB: Float = -60
    var noSpeechTimeout: TimeInterval = 8
    var maxDuration: TimeInterval = 300
    /// Speech must stand this far above the noise floor.
    var speechMarginDB: Float = 12
    /// Never call anything quieter than this speech, however silent the room.
    var minSpeechDB: Float = -50
    /// Loud enough is speech, whatever the floor did (a noisy room's floor
    /// creeps up while someone talks without a gap).
    var surelySpeechDB: Float = -22
    /// Speech must add up to this much before a pause can end the take, so a
    /// cough or a door does not send an empty sentence.
    var minSpeech: TimeInterval = 0.3
    /// The floor the threshold uses is never above this: someone who starts
    /// talking at once makes their own voice the first "quiet" reading, and a
    /// floor that high would call normal speech (-30 dBFS) silence.
    var floorCapDB: Float = -42

    private(set) var floorDB: Float?
    private(set) var heardSpeech: TimeInterval = 0
    /// The loudest reading so far: a take that never counted as speech but was
    /// not silent either is still worth transcribing.
    private(set) var loudestDB: Float = -160
    /// The second loudest reading: as loud as this for two of them, so no single click.
    private(set) var steadyLoudestDB: Float = -160
    private var lastTime: TimeInterval?
    private var quietSince: TimeInterval?
    private var stillSince: TimeInterval?
    private var calmSince: TimeInterval?
    /// How loud their voice is on average, once 5 readings told it.
    private var voiceDB: Float?
    private var voiceReadings: Float = 0
    /// The same, with nothing learned from a far sound.
    private(set) var talkerDB: Float?
    private var onlyFarSince: TimeInterval?

    /// How long nothing at all was heard, not even a sound softer than speech; nil right after
    /// one, and after a gap in the readings that could hide one (`VoiceHearAhead`).
    var stillFor: TimeInterval? { stillSince.flatMap { since in lastTime.map { $0 - since } } }

    /// What is a sound to `stillFor`: a little over this room, so a word too soft to count as
    /// speech is one too. Never over `VoiceHearAhead.stillDB`: past that a soft word cannot be
    /// told from the room.
    var stillLevelDB: Float { min(VoiceHearAhead.stillDB, max(-60, (floorDB ?? -160) + 8)) }

    /// The same against this room however loud it is: how long nothing stood out of it. A word as soft
    /// as the street hides in it, so this ends only a take in which no word was heard (`VoiceHearAhead`).
    var calmFor: TimeInterval? { calmSince.flatMap { since in lastTime.map { $0 - since } } }
    var calmLevelDB: Float { max(stillLevelDB, min(thresholdDB, (floorDB ?? -160) + 8)) }

    var hasSpeech: Bool { heardSpeech >= minSpeech }

    var thresholdDB: Float {
        let floor = min(floorDB ?? minSpeechDB - speechMarginDB, floorCapDB)
        return min(max(floor + speechMarginDB, minSpeechDB), surelySpeechDB)
    }

    /// Anything above the quietest speech was heard, speech or not.
    var heardSomething: Bool { loudestDB >= minSpeechDB }

    /// On a street a soft voice hides under what counts as speech. With a voice's pitch this little over the
    /// room is one: it keeps a take open that has speech in it, for `softVoiceHolds` after the last of that,
    /// as anyone passing by is as loud. It opens none for the same reason, but the person is told
    /// (`heardSoftVoice`).
    static let voicedMarginDB: Float = 5
    static let softVoiceReadings = 3
    static let softVoiceWithin: TimeInterval = 1
    static let softVoiceStays: TimeInterval = 8
    static let softVoiceHolds: TimeInterval = 3
    /// How loud the room was before the take: one that opens as others talk has not heard how quiet it is.
    var roomDB: Float?
    private var loudAt: TimeInterval = 0
    private var softReadings: [TimeInterval] = []
    private var softVoiceAt: TimeInterval?

    /// Somebody talks, too softly to be taken for the person.
    var heardSoftVoice: Bool {
        guard !hasSpeech, let at = softVoiceAt, let now = lastTime else { return false }
        return now - at <= Self.softVoiceStays
    }

    private func isSoftVoice(_ reading: Float, _ voiced: () -> Bool) -> Bool {
        guard let floorDB, min(floorDB, roomDB ?? floorDB) > quietRoomDB, reading < thresholdDB else { return false }
        return reading >= max(minSpeechDB, floorDB + Self.voicedMarginDB) && voiced()
    }

    private mutating func noteSoftVoice(at time: TimeInterval) {
        softReadings = softReadings.suffix(Self.softVoiceReadings - 1) + [time]
        if softReadings.count == Self.softVoiceReadings, time - softReadings[0] <= Self.softVoiceWithin { softVoiceAt = time }
    }

    /// The take began with speech already heard, in its pre-roll.
    mutating func noteSpeechBefore() { heardSpeech = max(heardSpeech, minSpeech) }

    var isInAQuietRoom: Bool { floorDB.map { $0 <= quietRoomDB } ?? false }

    /// As loud as whoever talked in this take: a passer-by, whose sound let it end, is not.
    var nearDB: Float { isInAQuietRoom ? thresholdDB : max(thresholdDB, talkerDB.map { $0 - underVoiceDB } ?? thresholdDB) }

    /// A sound as loud as speech within the last second, too short so far to be taken for it.
    var mayJustHaveBegun: Bool {
        guard voiceReadings > 0, let now = lastTime else { return false }
        return quietSince.map { now - $0 < 1 } ?? true
    }

    /// One reading: `level` in dBFS at `time` seconds into the take. `voiced`: what was heard has a voice's pitch.
    mutating func feed(level: Float, at time: TimeInterval, voiced: () -> Bool = { false }) -> Decision {
        let step = lastTime.map { max(0, min(time - $0, 0.5)) } ?? 0
        lastTime = time
        let reading = level.isFinite ? max(level, -160) : -160
        steadyLoudestDB = max(steadyLoudestDB, min(loudestDB, reading))
        loudestDB = max(loudestDB, reading)
        // The floor drops at once to a quieter reading and rises slowly, so a
        // long sentence does not lift it to the speech itself.
        if let floor = floorDB {
            floorDB = reading < floor ? reading : floor + min(reading - floor, 0.5) * Float(step)
        } else {
            floorDB = reading
        }
        let isSoft = isSoftVoice(reading, voiced)
        if isSoft { noteSoftVoice(at: time) }
        if reading >= thresholdDB { loudAt = time }
        let isHeldOpen = isSoft && hasSpeech && time - loudAt < Self.softVoiceHolds
        if reading >= thresholdDB {
            heardSpeech += step
            quietSince = nil
        } else if isHeldOpen {
            quietSince = nil
        } else if quietSince == nil {
            quietSince = time
        }
        noteVoice(reading, at: time)
        if reading >= stillLevelDB || step > 0.25 {
            stillSince = nil
        } else if stillSince == nil {
            stillSince = time
        }
        if isHeldOpen || reading >= calmLevelDB || step > 0.25 {
            calmSince = nil
        } else if calmSince == nil {
            calmSince = time
        }
        if time >= maxDuration { return .tooLong }
        if sendsOnPause, hasSpeech, let quiet = quietSince, time - quiet >= pauseToSend { return .pauseAfterSpeech }
        if sendsOnPause, hasSpeech, let far = onlyFarSince, time - far >= farSoundsToSend, (floorDB ?? -160) > quietRoomDB {
            return .pauseAfterSpeech
        }
        // Without a pause to end it, a take that heard something (soft speech the room
        // hid) listens on until the person sends it: only silence gives up.
        if !hasSpeech, time >= noSpeechTimeout, sendsOnPause || !heardSomething { return .noSpeech }
        return .keepListening
    }

    /// Far sounds teach little, or a long one would pass for the voice; not nothing, as they may turn away.
    private mutating func noteVoice(_ reading: Float, at time: TimeInterval) {
        let isLoud = reading >= thresholdDB
        let isFar = voiceReadings >= 5 && voiceDB.map { reading < $0 - underVoiceDB } == true
        if isFar { onlyFarSince = onlyFarSince ?? time } else if isLoud { onlyFarSince = nil }
        guard isLoud else { return }
        voiceReadings += 1
        let voice = voiceDB ?? reading
        voiceDB = min(loudestVoiceDB, voice + (reading - voice) * max(1 / voiceReadings, isFar ? 0.015 : 0.05))
        if !isFar { talkerDB = voiceDB }
    }
}
