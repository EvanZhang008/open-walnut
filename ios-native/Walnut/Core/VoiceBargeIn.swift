import Foundation

/// When the sound the microphone hears over the voice is the person. With the phone's own
/// voice taken out, what is left of it is quiet and steady; the person close to the phone
/// is louder, and keeps going. So: louder than the usual level heard while the voice plays
/// by `marginDB`, never below `minDB`, for `holdSeconds`, so a clatter or a word's
/// echo does not stop it. A gap between two syllables (`dipSeconds`) pauses that count and does
/// not start it again: with every reading asked to be loud, one that fell in a gap let a whole
/// sentence go by, more often the softer he spoke and the busier the phone. The usual level
/// follows only the quieter readings, so the person's own voice does not raise it.
///
/// Someone who talks as the voice begins must not pass for that usual level either (nothing
/// they said then stopped the voice, and none of it was recorded). So the room is listened to
/// before the voice too (`roomDB`): what is loud before the voice sounds is the person, and
/// the start of the voice teaches a usual level of at most `usualCapDB` over a quiet room.
///
/// Where the phone leaves much of its own voice in the microphone, one level for a whole reading is
/// wrong both ways: its loud syllables pass for the person, and between them the person has to be
/// as loud. The app knows how loud its voice is at each moment (`own`), so it learns how much of it
/// comes back (`leakDB`) and asks the person to be louder than that moment's share. That is the
/// phone's and its volume's, so the next reading starts with it, in a later voice mode too
/// (`VoiceLeaks`); in the first one ever the person may be in the very start, so the start teaches little.
struct BargeIn {
    var minDB: Float = -38
    var marginDB: Float = 12
    var holdSeconds: TimeInterval = 0.25
    /// The same once some of it had a voice's pitch: "Stop." from a metre away is loud for no longer. `minDB`
    /// stays for a voice too: under it, a television across the room stops the answer as often as he does.
    var voicedHoldSeconds: TimeInterval = 0.2
    /// The longest a quiet reading may come after a loud one and not start the count again.
    var dipSeconds: TimeInterval = 0.15
    /// The start of each stretch of the voice only learns what is usual (the echo canceller
    /// settles, a loud room is measured): nothing new cuts in then.
    var calibrateSeconds: TimeInterval = 0.3
    /// The most of the voice's own echo that start teaches; a louder room raises it.
    var usualCapDB: Float = -32
    /// Louder than what comes back of the voice by this much is not the voice.
    var leakMarginDB: Float = 5
    /// The echo canceller starts anew with the microphone, and for a moment more comes back than was
    /// learned: the first reading's start asks for this much instead, and teaches nothing.
    var settlingMarginDB: Float = 14
    var settleSeconds: TimeInterval = 0.5
    private var isSettling = false
    /// A sound with no words stopped it: a door, a car, or the voice itself, for what is known may be too low now
    /// (a hand over the phone) and what is over the bar teaches nothing. A little more is asked for each in a row,
    /// then it is learned afresh; a reading that is read to its end takes that back.
    static let doubtStepDB: Float = 3
    static let mostDoubts = 3
    private var doubts = 0
    /// What the reading began with. The next one begins with no more, unless the voice itself raised it
    /// (`raisedByTheVoice`): a street, or others talking close by, raise it for the reading they are heard in, and
    /// carried on from there each reading would ask the person to talk louder.
    private var leakAtStartDB: Float?
    private var wasStopped = false
    static let clearOfRoomDB: Float = 10
    /// The loudest heard against the loudest played, for each half second of loud voice: no more than that
    /// comes back, whoever else is heard. The least of these is what is kept (`measured`), and one well under
    /// what was learned ends that at once: a kept value that is too high would ask the person to shout.
    static let blockReadings = 10
    static let blocksToMeasure = 3
    static let tooHighDB: Float = 6
    static let overLeastDB: Float = 3
    private var block: [Float] = []
    private var blocks: [Float] = []
    /// What the last reading said comes back, and whether its room was quiet enough to say so: on a street
    /// the street itself is all that is heard. Nil: too short to tell.
    private(set) var measured: Measured?
    struct Measured: Equatable { let leakDB: Float; let inQuiet: Bool }
    static let quietRoomDB: Float = -52
    /// How fast what comes back is learned: up at its next loud syllable, down slowly.
    var leakRise: Float = 0.2
    var leakFall: Float = 0.03
    /// How far over `usualCapDB` the start of the first reading may teach. Less, and a phone that
    /// leaves more than that of its voice stops itself every time (what is over the bar teaches
    /// nothing); more, and a person who talks in that very start passes for its echo.
    var startOverDB: Float = 3
    /// The same once the voice stopped itself: its bar in the start is then where it was before the
    /// voice's own loudness was known (`usualCapDB + marginDB`), so it does so once and not every time.
    var startOverAfterSelfDB: Float = 7
    private var stoppedItself = false
    /// The voice's moments this much under its loudest teach nothing: what is heard then may be anyone.
    var ownSoftDB: Float = 12
    /// How much quieter the voice is in the microphone than as it is played.
    private(set) var leakDB: Float?
    /// An earlier reading told it.
    private var knowsLeak = false
    /// It is dropped when this reading ends.
    private var leakIsOld = false
    /// The loudest the voice was in this reading, and what its start sounded like in the microphone.
    private var ownLoudestDB: Float = -160
    private var startLoudestDB: Float = -160
    /// What the last reading was judged by, for the log.
    private var lastOwnDB: Float?
    private var lastThresholdDB: Float?
    /// What the microphone heard while the voice sounded and nobody was taken to talk.
    private var echoes: [Float] = []
    /// Gaps between words this long still are one stretch of talking.
    var gapSeconds: TimeInterval = 0.6
    private(set) var usualDB: Float?
    /// How loud the room is with no voice playing: falls at once, rises slowly.
    private(set) var roomDB: Float?
    private var soundingSince: Date?
    private(set) var loudestDB: Float = -160
    /// How long it was loud, dips left out, and the last loud reading.
    private var loudFor: TimeInterval = 0
    private var loudUntil: Date?
    private var lastWasLoud = false
    private var isVoiced = false
    /// Some of what `loudFor` counts had a voice's pitch.
    private var loudVoiced = false
    private var wasPlaying = false
    /// The stretch of talking heard last: from its first loud reading to its last.
    private var talkFrom: Date?
    private var talkUntil: Date?
    /// Some of it went on for `holdSeconds`: two knocks are no talk.
    private var talkHeld = false

    var thresholdDB: Float { max(minDB, (usualDB ?? minDB - marginDB) + marginDB) }
    /// Over the voice as it is now; `thresholdDB` where its loudness or the room's is not known.
    private func thresholdDB(over own: Float?, settling: Bool) -> Float {
        guard let own, roomDB != nil else { return thresholdDB }
        return max(roomThresholdDB, own + (leakDB ?? -160) + Float(doubts) * Self.doubtStepDB + (settling ? settlingMarginDB : leakMarginDB))
    }
    /// With no voice sounding.
    private var roomThresholdDB: Float { max(minDB, (roomDB ?? minDB - marginDB) + marginDB) }

    /// True once, when the person talked over the voice for `holdSeconds`. `playing`: a reading
    /// goes on; `sounding`: some of its sound came (a voice takes a moment to be synthesized).
    /// `own`: how loud the voice was as it was played, the loudest of its last moments (the sound
    /// takes a while to come back). Nil: not known. `voiced`: whether it has a voice's pitch, asked
    /// only where it is loud enough to count.
    mutating func feed(level: Float, playing: Bool, sounding: Bool = true, own: Float? = nil, at now: Date,
                       voiced: () -> Bool = { false }) -> Bool {
        let reading = level.isFinite ? max(level, -160) : -160
        isVoiced = reading >= minDB && voiced()
        guard playing else {
            soundingSince = nil
            if wasPlaying { endReading() }
            wasPlaying = false
            noteRoom(reading)
            _ = held(reading, over: roomThresholdDB, at: now)
            return false
        }
        if !wasPlaying {
            leakAtStartDB = knowsLeak ? leakDB : nil
            wasStopped = false
        }
        wasPlaying = true
        loudestDB = max(loudestDB, reading)
        guard sounding || soundingSince != nil else {
            return held(reading, over: roomThresholdDB, at: now)
        }
        let since = soundingSince ?? now
        soundingSince = since
        // What comes back is known from a reading before: whoever talks as the voice begins is told from it at
        // once, not taken for its start.
        if now.timeIntervalSince(since) < calibrateSeconds, !(knowsLeak && own != nil && roomDB != nil) {
            // Talking already when it began: goes on being the person. A single loud reading
            // is not: the voice's own first echo would go on from it.
            if talkingSeconds(at: now) != nil, reading >= roomThresholdDB { return held(reading, over: roomThresholdDB, at: now) }
            forgetLoud()
            let cap = max(usualCapDB, roomDB ?? usualCapDB)
            usualDB = min(usualDB.map { $0 + (reading - $0) * 0.3 } ?? reading, cap)
            if let own { noteStart(reading, of: own, atMost: cap + (stoppedItself ? startOverAfterSelfDB : startOverDB)) }
            return false
        }
        if now.timeIntervalSince(since) >= settleSeconds { isSettling = false }
        if let own { noteBlock(reading, of: own) }
        let threshold = thresholdDB(over: own, settling: isSettling)
        lastOwnDB = own
        lastThresholdDB = threshold
        if reading < threshold {
            usualDB = usualDB.map { $0 + (reading - $0) * 0.05 } ?? reading
            if let own, !isSettling { noteEcho(reading, of: own) }
        }
        guard held(reading, over: threshold, at: now) else { return false }
        wasStopped = true
        return true
    }

    private mutating func noteBlock(_ reading: Float, of own: Float) {
        guard own > max(ownLoudestDB, own) - ownSoftDB else { return }
        ownLoudestDB = max(ownLoudestDB, own)
        block.append(reading - own)
        guard block.count >= Self.blockReadings, let most = block.max() else { return }
        block = []
        blocks.append(most)
        if let leakDB, knowsLeak, most < leakDB - Self.tooHighDB { self.leakDB = most + Self.overLeastDB }
    }

    /// The least but for a quarter of them: one that fell in a gap of the voice says too little.
    private func measure() -> Measured? {
        guard blocks.count >= Self.blocksToMeasure else { return nil }
        return Measured(leakDB: blocks.sorted()[(blocks.count - 1) / 4], inQuiet: (roomDB ?? 0) <= Self.quietRoomDB)
    }

    /// What this reading raised it to, where that was the voice: heard in every half second of it, and clear of the
    /// room each time. A car is not. Nil where it may have been anything.
    private var raisedByTheVoice: Float? {
        guard !wasStopped, let least = blocks.min(), let roomDB, ownLoudestDB + least >= roomDB + Self.clearOfRoomDB else { return nil }
        return least + Self.overLeastDB
    }

    private func isOverRoom(_ reading: Float) -> Bool { reading > (roomDB ?? -160) + 6 }

    /// The first reading's start says how much comes back before anyone is told from it: the loudest
    /// heard against the loudest played, and at most so much, since the person may be in it.
    private mutating func noteStart(_ reading: Float, of own: Float, atMost most: Float) {
        ownLoudestDB = max(ownLoudestDB, own)
        guard !knowsLeak, isOverRoom(reading) else { return }
        startLoudestDB = max(startLoudestDB, reading)
        leakDB = min(startLoudestDB, most) - ownLoudestDB
    }

    /// How much comes back is the phone's and its volume's, so the next reading starts with it.
    private mutating func endReading() {
        if let leakAtStartDB { leakDB = leakDB.map { min($0, max(leakAtStartDB, raisedByTheVoice ?? leakAtStartDB)) } }
        if !wasStopped, !blocks.isEmpty { doubts = 0 }
        knowsLeak = leakDB != nil && (knowsLeak || echoes.count >= 20)
        if !knowsLeak || leakIsOld { dropLeak() }
        measured = measure()
        block = []
        blocks = []
        lastOwnDB = nil
        lastThresholdDB = nil
        usualDB = nil
        echoes = []
        loudestDB = -160
        ownLoudestDB = -160
        startLoudestDB = -160
    }

    /// A sound with no words in it had stopped the reading. True when that was once too often.
    mutating func stoppedByASound() -> Bool {
        doubts += 1
        guard doubts >= Self.mostDoubts || leakDB == nil else { return false }
        forgetLeak(itself: true)
        return true
    }

    /// What came back before says nothing now: the volume or the headset changed, or the voice
    /// stopped itself (`itself`: more of it comes back than was learned, and nothing over the bar
    /// teaches). A reading that goes on keeps what it has, and the next one learns afresh.
    mutating func forgetLeak(itself: Bool = false) {
        stoppedItself = itself
        doubts = 0
        leakAtStartDB = nil
        if soundingSince != nil { leakIsOld = true } else { dropLeak() }
    }

    /// The microphone was switched on, or on again: its echo canceller knows nothing yet.
    mutating func microphoneStarted() {
        isSettling = true
        soundingSince = nil
    }

    /// The voice comes out of another place, or as loud as it was not: what came back there before (`VoiceLeaks`).
    mutating func outputChanged(knownLeakDB: Float?) {
        guard let knownLeakDB else { return forgetLeak() }
        leakDB = knownLeakDB
        leakAtStartDB = knownLeakDB
        knowsLeak = true
        leakIsOld = false
        stoppedItself = false
        doubts = 0
    }

    private mutating func dropLeak() {
        leakIsOld = false
        knowsLeak = false
        leakDB = nil
    }

    /// What the voice was saying as it stopped: a take holds a moment before that, and the sound on
    /// its way. Never the whole reading: a long answer has nearly every pair of letters in it.
    static func said(of text: String, at spoken: NSRange) -> String {
        let ns = text as NSString
        let from = max(0, min(spoken.location, ns.length) - 36), to = min(ns.length, NSMaxRange(spoken) + 18)
        return from < to ? ns.substring(with: NSRange(location: from, length: to - from)) : ""
    }

    /// Whether what a take heard was only the voice it seemed to talk over (`said`), or nothing at all.
    static func onlyItself(heard: String, said: String) -> Bool {
        func pairs(_ text: String) -> [String] {
            let letters = Array(text.lowercased().filter { $0.isLetter || $0.isNumber })
            return letters.count < 2 ? letters.map(String.init) : zip(letters, letters.dropFirst()).map { String([$0, $1]) }
        }
        let these = pairs(heard)
        let those = Set(pairs(said))
        return Double(these.filter(those.contains).count) >= 0.75 * Double(these.count)
    }

    /// Up fast (its next loud syllable is as loud), down slowly (its soft ones say less).
    private mutating func noteEcho(_ reading: Float, of own: Float) {
        if echoes.count < 2_400 { echoes.append(reading) }
        ownLoudestDB = max(ownLoudestDB, own)
        guard own > ownLoudestDB - ownSoftDB else { return }
        let leak = reading - own
        guard let leakDB else {
            if isOverRoom(reading) { self.leakDB = leak }
            return
        }
        if leak < leakDB { self.leakDB = leakDB + (leak - leakDB) * leakFall }
        else if isOverRoom(reading) { self.leakDB = leakDB + (leak - leakDB) * leakRise }
    }

    /// How long the person has been talking, nil when they are not. The takes' own sound
    /// counts too: ask only while none is recorded.
    func talkingSeconds(at now: Date) -> TimeInterval? {
        guard talkHeld, let talkFrom, let talkUntil, now.timeIntervalSince(talkUntil) < gapSeconds else { return nil }
        return now.timeIntervalSince(talkFrom)
    }

    /// `reading` made it `holdSeconds` over `threshold`, once per stretch.
    private mutating func held(_ reading: Float, over threshold: Float, at now: Date) -> Bool {
        guard reading >= threshold else {
            lastWasLoud = false
            // Asked of the quiet readings only: with a late one the next loud reading is further off
            // than the gap it closes.
            if let loudUntil, now.timeIntervalSince(loudUntil) > dipSeconds { forgetLoud() }
            return false
        }
        if talkFrom == nil || talkUntil.map({ now.timeIntervalSince($0) > gapSeconds }) == true {
            if !lastWasLoud { forgetLoud() }
            talkFrom = now
            talkHeld = false
        }
        talkUntil = now
        if lastWasLoud, let loudUntil { loudFor += now.timeIntervalSince(loudUntil) }
        loudUntil = now
        lastWasLoud = true
        loudVoiced = loudVoiced || isVoiced
        guard loudFor >= (loudVoiced ? voicedHoldSeconds : holdSeconds) else { return false }
        forgetLoud()
        talkHeld = true
        return true
    }

    private mutating func forgetLoud() {
        loudFor = 0
        loudUntil = nil
        lastWasLoud = false
        loudVoiced = false
    }

    private mutating func noteRoom(_ reading: Float) {
        // No reading yet (a take just ended): not a silent room.
        guard reading > -120 else { return }
        roomDB = roomDB.map { $0 + (reading - $0) * (reading < $0 ? 0.5 : 0.005) } ?? reading
    }

    /// Levels only, never sound: what a phone's echo canceller leaves of the voice, told from use.
    var summary: [String: String] {
        let sorted = echoes.sorted()
        func share(_ of: Double) -> String { sorted.isEmpty ? "none" : String(format: "%.0f", sorted[Int(Double(sorted.count - 1) * of)]) }
        return [
            "leakDB": leakDB.map { String(format: "%.0f", $0) } ?? "none",
            "measuredLeakDB": measure().map { String(format: "%.0f", $0.leakDB) } ?? "none",
            "echoMedianDB": share(0.5), "echo95DB": share(0.95), "echoReadings": String(sorted.count),
            "roomDB": roomDB.map { String(format: "%.0f", $0) } ?? "none",
            "usualDB": usualDB.map { String(format: "%.0f", $0) } ?? "none",
            "loudestDB": String(format: "%.0f", loudestDB),
            "thresholdDB": String(format: "%.0f", lastThresholdDB ?? thresholdDB),
            "ownDB": lastOwnDB.map { String(format: "%.0f", $0) } ?? "none",
        ]
    }
}

/// How much of the voice came back into the microphone, for each place it came out of and how loud the
/// phone was set, kept between voice modes. With nothing kept, every voice mode took its first 0.3 s of
/// reading to learn it, and a word said just then was taken for the voice (the user, 2026-12-28).
struct VoiceLeaks: Codable, Equatable {
    struct Leak: Codable, Equatable {
        var dB: Float
        /// The readings that were stopped since, before they told anything.
        var stops = 0
    }
    /// By output, then by volume in percent.
    private(set) var learned: [String: [Int: Leak]] = [:]
    static let mostOutputs = 12
    /// Two presses of the volume key. No more comes back than at a slightly louder volume; one from a much
    /// louder volume asks the person to shout.
    static let nearVolume = 13

    /// At that volume, or at a slightly louder one.
    func leakDB(output: String, volume: Int) -> Float? {
        near(output, volume).map { $0.value.dB + Float($0.value.stops) * Self.stopStepDB }
    }

    private func near(_ output: String, _ volume: Int) -> (key: Int, value: Leak)? {
        learned[output]?.filter { (volume...(volume + Self.nearVolume)).contains($0.key) }.min { $0.key < $1.key }
    }

    mutating func learn(_ measured: BargeIn.Measured, output: String, volume: Int) {
        guard measured.leakDB.isFinite else { return }
        // It is at most this: somebody may have talked all through it, and on a street the street does. So down
        // at once, up a little for each reading, and not at all for a loud room.
        let before = near(output, volume)?.value.dB
        guard before != nil || measured.inQuiet else { return }
        let dB = min(measured.leakDB, (before ?? measured.leakDB) + (measured.inQuiet ? Self.stopStepDB : 0))
        if learned[output] == nil, learned.count >= Self.mostOutputs { learned = [:] }
        learned[output, default: [:]][volume] = Leak(dB: dB)
    }

    /// A reading was stopped before it told anything: by the person, or by itself, for what is kept is too
    /// low now. A little more is asked each time, and then it is learned afresh.
    static let stopStepDB: Float = 3
    static let mostStops = 3
    mutating func stopped(output: String, volume: Int) {
        guard let at = near(output, volume)?.key else { return }
        learned[output]?[at]?.stops += 1
        if let stops = learned[output]?[at]?.stops, stops >= Self.mostStops { learned[output]?[at] = nil }
    }

    /// The voice stopped itself there: more came back than was learned.
    mutating func forget(output: String, volume: Int) {
        learned[output] = learned[output]?.filter { !(volume...(volume + Self.nearVolume)).contains($0.key) }
    }

    private static let key = "walnut.voiceMode.leaks.2"
    static func kept(in defaults: UserDefaults = .standard) -> VoiceLeaks {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(VoiceLeaks.self, from: $0) } ?? VoiceLeaks()
    }
    func keep(in defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }
}

/// Whether the last moment of a sound has a voice's pitch: it repeats itself 80 to 400 times a second.
/// Most doors and dishes, and the wind, do not; a ring or a beep does.
enum VoicePitch {
    static let rate = 16_000
    private static let size = 512, least = rate / 400, most = rate / 80
    static let samples = size + most

    /// How much of it repeats. A voice only 5 dB over its room is a quarter noise, and never reaches `sure`.
    static let sure: Float = 0.8
    static let soft: Float = 0.6

    static func isIn(_ x: [Float], repeats: Float = sure) -> Bool {
        guard x.count >= samples else { return false }
        let a = x.count - samples
        var own: Float = 0
        for i in a..<(a + size) { own += x[i] * x[i] }
        for lag in least...most {
            var both: Float = 0, later: Float = 0
            for i in a..<(a + size) {
                both += x[i] * x[i + lag]
                later += x[i + lag] * x[i + lag]
            }
            if both > repeats * (own * later + 1e-12).squareRoot() { return true }
        }
        return false
    }
}
