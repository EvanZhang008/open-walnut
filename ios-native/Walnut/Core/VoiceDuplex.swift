import AVFoundation
import Observation
import os
import UIKit

/// In place of the phone's microphone and loudspeaker (`SilentRoom`, debug builds only).
@MainActor
protocol DuplexStandIn: AnyObject {
    /// Set the stopped engine to render by hand, never to a device; the microphone's format.
    func open(_ engine: AVAudioEngine) throws -> AVAudioFormat
    /// The engine runs: carry its sound, and what the microphone hears, into `input`.
    func run(_ engine: AVAudioEngine, into input: DuplexInput)
    func close()
    /// Its own clock: a held-up run slows the room, and the talk-over detector with it.
    var now: Date { get }
    /// The voice's sound for `text`, buffer by buffer, an empty one last.
    func synthesize(_ text: String, _ each: @escaping (AVAudioBuffer) -> Void)
}

/// Voice mode with the microphone open while the answer is read, so the person can talk
/// over it (the user, 2026-12-20: "interrupt at any time", as the Claude app does).
///
/// One audio engine does both: the answer's voice plays through it, and the microphone
/// is read through it with the system's voice processing on, which takes the phone's own
/// voice out of what the microphone hears (echo cancellation works on audio played
/// through the same engine, which is why the speech is synthesized into buffers here
/// instead of spoken by `SpeechOutput`). While the voice plays, a louder sound that lasts
/// (`BargeIn`) is the person talking: voice mode stops the voice and records them, from a
/// moment before they were heard (`preRoll`), so their first word is not cut.
///
///   engine: input (voice processing) ──▶ level, the last seconds, a take's file
///           player ◀── synthesized answer pieces
///
/// The takes it records are the recorder's takes (`DuplexCapture`): the same 16 kHz CAF,
/// store, live upload and transcription as an `AVAudioRecorder` take.
///
/// Never where `AudioSilence` is on (tests, the Simulator): it opens no audio at all
/// there, and voice mode uses its usual speaker and recorder. A walk of this path there
/// gives it a `DuplexStandIn`: the same engine rendered by hand, with no hardware under it.
@MainActor
final class VoiceDuplex {
    let speaker: DuplexSpeaker
    private let standIn: (any DuplexStandIn)?
    /// No audio hardware is under it.
    var isStandIn: Bool { standIn != nil }
    /// The person talked over the voice.
    var onBargeIn: (() -> Void)?

    private let engine = AVAudioEngine()
    private let input = DuplexInput()
    private var bargeIn = BargeIn()
    private var ticker: Task<Void, Never>?
    private var running = false
    /// Bumped by every stop: a start still switching on when voice mode closed gives up.
    private var generation = 0
    private var observers: [NSObjectProtocol] = []

    /// On, and the system did not stop it under us (a call, Siri, a headset change).
    var isOn: Bool { running && engine.isRunning }

    init(standIn: (any DuplexStandIn)? = nil) {
        self.standIn = standIn
        speaker = DuplexSpeaker(standIn: standIn)
        // Only in front of the person: away, nothing is listened to.
        speaker.ensureRunning = { [weak self] in
            guard UIApplication.shared.applicationState == .active else { return false }
            return await self?.start() ?? false
        }
        let center = NotificationCenter.default
        let names: [Notification.Name] = [
            AVAudioSession.interruptionNotification, .AVAudioEngineConfigurationChange,
            AVAudioSession.mediaServicesWereResetNotification,
        ]
        for name in names {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                MainActor.assumeIsolated { self?.systemStopped(note) }
            })
        }
    }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    /// The system stopped or changed the audio under the engine: everything off, so the
    /// next reading or take starts it again (or falls back to the usual speaker).
    private func systemStopped(_ note: Notification) {
        // The engine and its nodes are gone with the media services: no restart of them
        // works, so the rest of this voice mode uses the usual speaker.
        if note.name == AVAudioSession.mediaServicesWereResetNotification { broken = true }
        guard running else { return }
        switch note.name {
        case AVAudioSession.interruptionNotification:
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            guard type == .began else { return }
        case .AVAudioEngineConfigurationChange:
            // The engine stops itself on a change it cannot carry (a route change);
            // one it carries leaves it running.
            guard !engine.isRunning else { return }
        default: break
        }
        AppLog.info("voice-mode", "the open mic was stopped by the system", ["why": note.name.rawValue])
        stop()
    }

    /// A duplex engine when the person turned talking over the voice on and the app can
    /// play sound (never under `AudioSilence`).
    static func ifWanted() -> VoiceDuplex? {
        guard ServerClientSettings.shared.isOn(VoiceModeController.talkOverExperiment) else { return nil }
        #if DEBUG
        if let room = SilentRoom.asked() { return VoiceDuplex(standIn: room) }
        #endif
        guard !AudioSilence.isOn else { return nil }
        return VoiceDuplex()
    }

    private var starting: Task<Bool, Never>?
    /// The media services were reset under the engine.
    private var broken = false

    /// Switch the session and the engine on. False (and nothing left on) when it cannot.
    /// Callers that come while it is switching on wait for that one start.
    func start() async -> Bool {
        if isOn { return true }
        if running { stop() }
        if broken { return false }
        if let starting { return await starting.value }
        let task = Task { await self.switchOn() }
        starting = task
        let on = await task.value
        // A stop and a newer start may have come meanwhile: that one is not ours to clear.
        if starting == task { starting = nil }
        return on
    }

    private func switchOnStandIn(_ standIn: any DuplexStandIn) -> Bool {
        do {
            input.prepare(format: try standIn.open(engine))
            speaker.attach(to: engine)
            try engine.start()
        } catch {
            AppLog.warn("voice-mode", "the stand-in for the audio engine did not start", ["error": String(describing: error)])
            stop()
            return false
        }
        standIn.run(engine, into: input)
        running = true
        startTicker()
        return true
    }

    private func switchOn() async -> Bool {
        if let standIn { return running || switchOnStandIn(standIn) }
        guard !running, !AudioSilence.isOn else { return running }
        let mine = generation
        // The system speaker's reading and its pending switch-off end here: the
        // engine takes the session.
        SpeechOutput.shared.stop(handoff: true)
        await AudioSessionHandoff.settle()
        // Voice mode closed while the session settled.
        guard mine == generation, !running else { return running }
        var sessionOn = false
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .voiceChat,
                                    options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
            try session.setActive(true)
            sessionOn = true
            // Voice processing is set while the engine is stopped; it covers the output too.
            try engine.inputNode.setVoiceProcessingEnabled(true)
            let format = engine.inputNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                throw NSError(domain: "VoiceDuplex", code: 1, userInfo: [NSLocalizedDescriptionKey: "no microphone format"])
            }
            input.prepare(format: format)
            let input = self.input
            engine.inputNode.removeTap(onBus: 0)
            engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
                input.take(buffer)
            }
            speaker.attach(to: engine)
            engine.prepare()
            try engine.start()
        } catch {
            AppLog.warn("voice-mode", "talking over the voice is off: the audio engine did not start", [
                "error": String(describing: error),
            ])
            stop()
            if sessionOn { AudioSessionHandoff.deactivateOffMain() }
            return false
        }
        running = true
        startTicker()
        AppLog.info("voice-mode", "listening over the voice", [
            "inputRate": String(Int(engine.inputNode.outputFormat(forBus: 0).sampleRate)),
        ])
        return true
    }

    /// Everything off: the engine, the session, any take being written.
    func stop() {
        generation += 1
        starting = nil
        ticker?.cancel()
        ticker = nil
        speaker.halt()
        input.endTake()
        // A stand-in's engine has no input: asking for the node would open the hardware.
        if let standIn { standIn.close() } else { engine.inputNode.removeTap(onBus: 0) }
        if engine.isRunning { engine.stop() }
        speaker.detach(from: engine)
        if running, standIn == nil { AudioSessionHandoff.deactivateOffMain() }
        running = false
    }

    /// A take, written from `preRoll` seconds before now.
    func beginTake(url: URL, preRoll: TimeInterval) -> DuplexCapture? {
        guard isOn else { return nil }
        return input.beginTake(url: url, preRoll: preRoll)
    }

    /// The microphone's loudness now, in dBFS.
    var level: Float { input.level }

    private var now: Date { standIn?.now ?? Date() }

    /// The person is talking and nothing records them: how much of what the microphone heard
    /// starts a take that holds their first word. Nil: they are not.
    var unrecordedTalk: TimeInterval? {
        guard isOn, !input.writing else { return nil }
        return bargeIn.talkingSeconds(at: now).map { min($0 + 0.4, DuplexInput.keepSeconds) }
    }

    private func startTicker() {
        ticker?.cancel()
        ticker = Task { @MainActor [weak self] in
            var wasPlaying = false
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                guard let self, !Task.isCancelled else { return }
                self.speaker.updateProgress()
                let playing = self.speaker.isSpeaking && !self.input.writing
                // What the microphone heard of the voice, also when nobody cut in: on a real phone,
                // how much of it the echo canceller leaves.
                if wasPlaying, !playing { AppLog.info("voice-mode", "heard under the voice", self.bargeIn.summary) }
                wasPlaying = playing
                if self.bargeIn.feed(level: self.input.level, playing: playing, sounding: self.speaker.sounds, at: self.now) {
                    AppLog.info("voice-mode", "the person talked over the voice", self.bargeIn.summary)
                    self.onBargeIn?()
                }
            }
        }
    }
}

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
struct BargeIn {
    var minDB: Float = -38
    var marginDB: Float = 12
    var holdSeconds: TimeInterval = 0.25
    /// The longest a quiet reading may come after a loud one and not start the count again.
    var dipSeconds: TimeInterval = 0.15
    /// The start of each stretch of the voice only learns what is usual (the echo canceller
    /// settles, a loud room is measured): nothing new cuts in then.
    var calibrateSeconds: TimeInterval = 0.3
    /// The most of the voice's own echo that start teaches; a louder room raises it.
    var usualCapDB: Float = -32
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
    private var wasPlaying = false
    /// The stretch of talking heard last: from its first loud reading to its last.
    private var talkFrom: Date?
    private var talkUntil: Date?
    /// Some of it went on for `holdSeconds`: two knocks are no talk.
    private var talkHeld = false

    var thresholdDB: Float { max(minDB, (usualDB ?? minDB - marginDB) + marginDB) }
    /// With no voice sounding.
    private var roomThresholdDB: Float { max(minDB, (roomDB ?? minDB - marginDB) + marginDB) }

    /// True once, when the person talked over the voice for `holdSeconds`. `playing`: a reading
    /// goes on; `sounding`: some of its sound came (a voice takes a moment to be synthesized).
    mutating func feed(level: Float, playing: Bool, sounding: Bool = true, at now: Date) -> Bool {
        let reading = level.isFinite ? max(level, -160) : -160
        guard playing else {
            if wasPlaying { usualDB = nil; loudestDB = -160 }
            wasPlaying = false
            soundingSince = nil
            noteRoom(reading)
            _ = held(reading, over: roomThresholdDB, at: now)
            return false
        }
        wasPlaying = true
        loudestDB = max(loudestDB, reading)
        guard sounding || soundingSince != nil else {
            return held(reading, over: roomThresholdDB, at: now)
        }
        let since = soundingSince ?? now
        soundingSince = since
        if now.timeIntervalSince(since) < calibrateSeconds {
            // Talking already when it began: goes on being the person. A single loud reading
            // is not: the voice's own first echo would go on from it.
            if talkingSeconds(at: now) != nil, reading >= roomThresholdDB { return held(reading, over: roomThresholdDB, at: now) }
            forgetLoud()
            let cap = max(usualCapDB, roomDB ?? usualCapDB)
            usualDB = min(usualDB.map { $0 + (reading - $0) * 0.3 } ?? reading, cap)
            return false
        }
        if reading < thresholdDB { usualDB = usualDB.map { $0 + (reading - $0) * 0.05 } ?? reading }
        return held(reading, over: thresholdDB, at: now)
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
        guard loudFor >= holdSeconds else { return false }
        forgetLoud()
        talkHeld = true
        return true
    }

    private mutating func forgetLoud() {
        loudFor = 0
        loudUntil = nil
        lastWasLoud = false
    }

    private mutating func noteRoom(_ reading: Float) {
        // No reading yet (a take just ended): not a silent room.
        guard reading > -120 else { return }
        roomDB = roomDB.map { $0 + (reading - $0) * (reading < $0 ? 0.5 : 0.005) } ?? reading
    }

    var summary: [String: String] {
        [
            "roomDB": roomDB.map { String(format: "%.0f", $0) } ?? "none",
            "usualDB": usualDB.map { String(format: "%.0f", $0) } ?? "none",
            "loudestDB": String(format: "%.0f", loudestDB),
            "thresholdDB": String(format: "%.0f", thresholdDB),
        ]
    }
}

/// The microphone side, fed on the audio thread: the level, the last seconds (for a take's
/// pre-roll), and the file of the take being written. Everything behind one lock.
final class DuplexInput: @unchecked Sendable {
    private let lock = OSAllocatedUnfairLock()
    private var format: AVAudioFormat?
    private var converter: AVAudioConverter?
    /// 16 kHz mono 16-bit, the recorder's take format.
    private let takeFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    /// The last seconds, already in the take format; since the last take ended, so no words are
    /// in two takes.
    private var recent: [AVAudioPCMBuffer] = []
    private var recentFrames: AVAudioFrameCount = 0
    static let keepSeconds: Double = 10
    private var file: AVAudioFile?
    private var written: AVAudioFramePosition = 0
    private var _level: Float = -160
    /// Which take is being written, so a late stop of an old one ends nothing.
    private var takeID = 0

    var level: Float { lock.withLock { _level } }
    var writing: Bool { lock.withLock { file != nil } }

    func prepare(format: AVAudioFormat) {
        lock.withLock {
            self.format = format
            converter = AVAudioConverter(from: format, to: takeFormat)
            recent = []
            recentFrames = 0
        }
    }

    /// One buffer from the microphone (the audio thread).
    func take(_ buffer: AVAudioPCMBuffer) {
        let level = Self.dBFS(buffer)
        lock.withLock {
            _level = level
            guard let converted = convert(buffer) else { return }
            if let file {
                if (try? file.write(from: converted)) != nil { written += AVAudioFramePosition(converted.frameLength) }
            }
            recent.append(converted)
            recentFrames += converted.frameLength
            let keep = AVAudioFrameCount(Self.keepSeconds * takeFormat.sampleRate)
            while recentFrames > keep, let first = recent.first, recentFrames - first.frameLength >= keep {
                recentFrames -= first.frameLength
                recent.removeFirst()
            }
        }
    }

    /// Start writing a take to `url`, from `preRoll` seconds ago.
    func beginTake(url: URL, preRoll: TimeInterval) -> DuplexCapture? {
        lock.withLock {
            guard let opened = try? AVAudioFile(forWriting: url, settings: VoiceRecorder.captureSettings,
                                                commonFormat: .pcmFormatInt16, interleaved: true) else { return nil }
            file = opened
            written = 0
            takeID += 1
            // The newest buffers that make up `preRoll`.
            var frames: AVAudioFrameCount = 0
            let want = AVAudioFrameCount(max(0, preRoll) * takeFormat.sampleRate)
            var lead: [AVAudioPCMBuffer] = []
            for buffer in recent.reversed() where frames < want {
                lead.insert(buffer, at: 0)
                frames += buffer.frameLength
            }
            for buffer in lead where (try? opened.write(from: buffer)) != nil {
                written += AVAudioFramePosition(buffer.frameLength)
            }
            return DuplexCapture(input: self, take: takeID)
        }
    }

    /// Stop writing (`take`: only if that take is the one being written); releasing the
    /// file writes its final header. The level reads as silence until the mic is heard again.
    func endTake(_ take: Int? = nil) {
        lock.withLock {
            guard take == nil || take == takeID else { return }
            file = nil
            recent = []
            recentFrames = 0
            _level = -160
        }
    }

    var takeSeconds: TimeInterval { lock.withLock { Double(written) / takeFormat.sampleRate } }

    /// Called under the lock.
    private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let converter, let format else { return nil }
        let ratio = takeFormat.sampleRate / format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: takeFormat, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, out.frameLength > 0 else { return nil }
        return out
    }

    /// The buffer's loudness: RMS of its first channel, in dBFS.
    static func dBFS(_ buffer: AVAudioPCMBuffer) -> Float {
        let n = Int(buffer.frameLength)
        guard n > 0 else { return -160 }
        var sum: Float = 0
        if let samples = buffer.floatChannelData?[0] {
            for i in 0..<n { sum += samples[i] * samples[i] }
        } else if let samples = buffer.int16ChannelData?[0] {
            for i in 0..<n {
                let v = Float(samples[i]) / 32768
                sum += v * v
            }
        } else {
            return -160
        }
        let rms = (sum / Float(n)).squareRoot()
        return rms > 0 ? max(-160, 20 * log10(rms)) : -160
    }
}

/// A take the duplex engine writes: what `VoiceRecorder` reads as its capture.
final class DuplexCapture: AudioCapture, AudioLevelSource {
    private let input: DuplexInput
    private let take: Int
    private var stoppedAt: TimeInterval?

    init(input: DuplexInput, take: Int) {
        self.input = input
        self.take = take
    }

    var currentTime: TimeInterval { stoppedAt ?? input.takeSeconds }
    var level: Float { input.level }

    func stop() {
        guard stoppedAt == nil else { return }
        stoppedAt = input.takeSeconds
        input.endTake(take)
    }
}
