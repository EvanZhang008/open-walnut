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
    /// Where the voice comes out and how loud the phone is set.
    var output: VoiceOutput { get }
    /// The voice's sound for `text`, buffer by buffer, an empty one last.
    func synthesize(_ text: String, _ each: @escaping (AVAudioBuffer) -> Void)
}

/// Where the voice comes out and how loud the phone is set.
struct VoiceOutput: Equatable {
    /// That very speaker or pair of earphones, and what kind it is.
    var port: String
    var kind: String
    /// In percent.
    var volume: Int
}

/// Voice mode with the microphone open while the answer is read, so the person can talk
/// over it and interrupt at any point.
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
    /// iOS took the audio (a call, Siri): about to switch off, the voice still where it was; off now (true:
    /// `onGivenBack` follows, when it can be had again).
    var onTaking: (() -> Void)?
    var onTaken: ((Bool) -> Void)?
    var onGivenBack: (() -> Void)?

    private let engine = AVAudioEngine()
    private let input = DuplexInput()
    private var bargeIn = BargeIn()
    private var ticker: Task<Void, Never>?
    /// Where the voice comes out and how loud the phone is set: what comes back of it holds for these.
    private var output: VoiceOutput?
    private var running = false
    /// Bumped by every stop: a start still switching on when voice mode closed gives up.
    private var generation = 0
    private var observers: [NSObjectProtocol] = []

    /// On, and the system did not stop it under us (a call, Siri, a headset change).
    var isOn: Bool { running && (engine.isRunning || changingOver != nil) }
    /// Other hardware took over (earphones in or out): the engine starts again on it, with the session, a take
    /// being written and the reading kept. Never switched off for it: with Walnut left, iOS lets no app open
    /// the microphone again.
    private var changingOver: Task<Bool, Never>?

    init(standIn: (any DuplexStandIn)? = nil) {
        self.standIn = standIn
        speaker = DuplexSpeaker(standIn: standIn)
        // Only in front of the person: away, nothing is listened to.
        speaker.ensureRunning = { [weak self] in
            if let changing = self?.changingOver { return await changing.value }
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
        switch note.name {
        case AVAudioSession.interruptionNotification:
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            guard type == .began else {
                if type == .ended { onGivenBack?() }
                return
            }
        case .AVAudioEngineConfigurationChange:
            // The engine stops itself on a change it cannot carry (a route change);
            // one it carries leaves it running.
            if running, !engine.isRunning, changingOver == nil { changeOver() }
            return
        default: break
        }
        guard running else { return }
        taken(why: note.name.rawValue, release: note.name != AVAudioSession.interruptionNotification)
    }

    private func taken(why: String, release: Bool = true) {
        AppLog.info("voice-mode", "the open mic was stopped by the system", ["why": why])
        onTaking?()
        stop(release: release)
        onTaken?(!release)
    }

    private func changeOver() {
        let mine = generation
        speaker.hold()
        changingOver = Task { @MainActor [weak self] in
            // The new hardware may take a moment to answer.
            for attempt in 0..<8 {
                if attempt > 0 { try? await Task.sleep(for: .milliseconds(250)) }
                guard let self, self.generation == mine else { return false }
                do {
                    try self.startAgain()
                } catch {
                    AppLog.info("voice-mode", "the audio engine did not start on the new hardware yet", ["error": String(describing: error)])
                    continue
                }
                self.changingOver = nil
                self.bargeIn.microphoneStarted()
                self.noteOutput()
                AppLog.info("voice-mode", "listening on other hardware", ["tries": String(attempt + 1)])
                self.speaker.goOn()
                return true
            }
            guard let self, self.generation == mine else { return false }
            self.taken(why: "other hardware")
            return false
        }
    }

    private func startAgain() throws {
        speaker.detach(from: engine)
        if let standIn {
            standIn.close()
            input.change(format: try standIn.open(engine))
            speaker.attach(to: engine)
            try engine.start()
            standIn.run(engine, into: input)
            return
        }
        input.change(format: try tapTheMicrophone())
        speaker.attach(to: engine)
        engine.prepare()
        try engine.start()
    }

    private func tapTheMicrophone() throws -> AVAudioFormat {
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw NSError(domain: "VoiceDuplex", code: 1, userInfo: [NSLocalizedDescriptionKey: "no microphone format"])
        }
        let input = self.input
        engine.inputNode.removeTap(onBus: 0)
        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in input.take(buffer) }
        return format
    }

    #if DEBUG
    /// The hardware changes under it, as iOS says it; the engine has stopped by then.
    func _hardwareChanges() {
        engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
    }
    #endif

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
    var isBroken: Bool { broken }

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
            input.prepare(format: try tapTheMicrophone())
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

    /// Everything off: the engine, the session, any take being written. `release` false: iOS has the session
    /// (a call), and says when it is over only to an app that did not give it up.
    func stop(release: Bool = true) {
        generation += 1
        starting = nil
        changingOver = nil
        ticker?.cancel()
        ticker = nil
        speaker.halt()
        input.endTake()
        // A stand-in's engine has no input: asking for the node would open the hardware.
        if let standIn { standIn.close() } else { engine.inputNode.removeTap(onBus: 0) }
        if engine.isRunning { engine.stop() }
        speaker.detach(from: engine)
        if running, release, standIn == nil { AudioSessionHandoff.deactivateOffMain() }
        running = false
    }

    /// A take, written from `preRoll` seconds before now.
    func beginTake(url: URL, preRoll: TimeInterval) -> DuplexCapture? {
        guard isOn else { return nil }
        return input.beginTake(url: url, preRoll: preRoll)
    }

    /// How loud they were in the last take that told it.
    var theirDB: Float?
    static let asLoudAsThem: Float = 8
    /// They were talking already, too shortly for a take, as the voice made its first sound.
    var onBeganWithTheVoice: (() -> Void)?

    /// The microphone's loudness now, in dBFS.
    var level: Float { input.level }

    /// How loud the room is when nobody talks, once it was heard.
    var roomDB: Float? { bargeIn.roomDB }

    /// How much of the voice comes back, as the reading is judged by.
    var leakDB: Float? { bargeIn.leakDB }

    /// What it heard last has a voice's pitch, though hardly over its room.
    var isSoftlyVoiced: Bool { input.isVoiced(repeats: VoicePitch.soft) }

    private var now: Date { standIn?.now ?? Date() }

    /// The person is talking and nothing records them: how much of what the microphone heard
    /// starts a take that holds their first word. Nil: they are not.
    var unrecordedTalk: TimeInterval? {
        guard isOn, !input.writing else { return nil }
        return bargeIn.talkingSeconds(at: now).map { min($0 + 0.4, DuplexInput.keepSeconds) }
    }

    /// A sound as loud as speech came since the last take ended, and is in no take.
    func heardSinceTheTake(over level: Float) -> Bool {
        isOn && !input.writing && input.secondsSinceTheTake(over: level) >= 0.15
    }

    /// Levels for the log, and how much sound each reading of the microphone covers.
    private var levels: [String: String] {
        bargeIn.summary.merging(["pieceMs": String(input.pieceMs)]) { a, _ in a }
    }

    /// The voice stopped itself: how much of it comes back is learned afresh. With no words heard (`heard`) it may
    /// as well have been a door or a car, which says nothing about the voice.
    func stoppedItself(heard: Bool) {
        selfStops += 1
        if heard { bargeIn.forgetLeak(itself: true) } else if !bargeIn.stoppedByASound() { return }
        guard let output else { return }
        var leaks = VoiceLeaks.kept()
        leaks.forget(output: output.port, volume: output.volume)
        leaks.keep()
    }
    private(set) var selfStops = 0

    private func noteOutput() {
        readOutput { $0.comesOut(of: $1) }
    }

    /// Off the main thread: the session answers through another process.
    private func readOutput(_ then: @escaping @MainActor (VoiceDuplex, VoiceOutput) -> Void) {
        if let standIn { return then(self, standIn.output) }
        Task { [weak self] in
            let now = await Task.detached {
                let session = AVAudioSession.sharedInstance(), port = session.currentRoute.outputs.first
                return VoiceOutput(port: port?.uid ?? "none", kind: port?.portType.rawValue ?? "none",
                                   volume: Int((session.outputVolume * 100).rounded()))
            }.value
            guard let self, self.running else { return }
            then(self, now)
        }
    }

    private func comesOut(of now: VoiceOutput) {
        guard output != now else { return }
        let known = VoiceLeaks.kept().leakDB(output: now.port, volume: now.volume)
        // The first word of where it comes out changes nothing that was learned.
        if known != nil || output != nil { bargeIn.outputChanged(knownLeakDB: known) }
        output = now
        AppLog.info("voice-mode", "the voice comes out of", [
            "output": "\(now.kind) \(now.volume)", "leakDB": known.map { String(format: "%.0f", $0) } ?? "none",
        ])
    }

    /// Somebody, or the voice itself, was heard over the reading.
    private var readingWasStopped = false

    /// What this reading told holds for the first reading of a later voice mode; not where the volume was
    /// changed on the way.
    private func keepWhatComesBack() {
        let measured = bargeIn.measured, stopped = readingWasStopped
        readingWasStopped = false
        guard let output, measured != nil || stopped else { return }
        readOutput { _, now in
            guard now == output else { return }
            var leaks = VoiceLeaks.kept()
            if let measured {
                leaks.learn(measured, output: output.port, volume: output.volume)
            } else {
                leaks.stopped(output: output.port, volume: output.volume)
            }
            leaks.keep()
        }
    }

    private func startTicker() {
        ticker?.cancel()
        readingWasStopped = false
        bargeIn.microphoneStarted()
        // Known before the first reading sounds.
        noteOutput()
        ticker = Task { @MainActor [weak self] in
            var wasPlaying = false
            var sounded: String?
            var soundedAt = Date.distantPast
            var lastLook = self?.now ?? Date()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                guard let self, !Task.isCancelled else { return }
                self.speaker.updateProgress()
                let playing = self.speaker.isSpeaking && !self.input.writing
                // What the microphone heard of the voice, also when nobody cut in: on a real phone,
                // how much of it the echo canceller leaves.
                if wasPlaying, !playing { AppLog.info("voice-mode", "heard under the voice", self.levels) }
                if !wasPlaying, playing { self.noteOutput() }
                // The end of the wait for an answer, which starts at "a pause sends the take".
                if self.speaker.sounds, let id = self.speaker.reading?.id, id == sounded { soundedAt = self.now }
                if self.speaker.sounds, let id = self.speaker.reading?.id, id != sounded {
                    sounded = id
                    AppLog.info("voice-mode", "the voice sounds", ["id": id])
                    // Whoever began just before it: `bargeIn` below would take them for the voice's own start.
                    // The reading before, and what of it is still on its way back, is not them.
                    let heard = min(0.7, self.now.timeIntervalSince(soundedAt) - 0.3)
                    soundedAt = self.now
                    // It began at any moment since the last look.
                    let own = max(0.1, self.now.timeIntervalSince(lastLook) + 0.05)
                    if !self.input.writing, let theirDB = self.theirDB,
                       self.input.hasVoice(over: theirDB - Self.asLoudAsThem, last: heard, but: own) {
                        AppLog.info("voice-mode", "the person began as the voice did", self.levels)
                        self.onBeganWithTheVoice?()
                    }
                }
                lastLook = self.now
                let readingEnded = wasPlaying && !playing
                wasPlaying = playing
                if self.bargeIn.feed(level: self.input.level, playing: playing, sounding: self.speaker.sounds,
                                     own: self.speaker.ownLevel, at: self.now, voiced: { self.input.isVoiced() }) {
                    AppLog.info("voice-mode", "the person talked over the voice", self.levels)
                    self.readingWasStopped = self.speaker.sounds
                    self.onBargeIn?()
                }
                if readingEnded { self.keepWhatComesBack() }
            }
        }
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
    static let keepSeconds: Double = 30
    private var file: AVAudioFile?
    private var written: AVAudioFramePosition = 0
    private var _level: Float = -160
    /// Which take is being written, so a late stop of an old one ends nothing.
    private var takeID = 0

    var level: Float { lock.withLock { _level } }
    private var _pieceMs = 0
    var pieceMs: Int { lock.withLock { _pieceMs } }
    var writing: Bool { takeBeingWritten != nil }
    var takeBeingWritten: Int? { lock.withLock { file == nil ? nil : takeID } }

    /// What it heard last has a voice's pitch.
    func isVoiced(repeats: Float = VoicePitch.sure) -> Bool {
        var heard: [Float] = []
        lock.withLock {
            for buffer in recent.reversed() where heard.count < VoicePitch.samples {
                guard let samples = buffer.int16ChannelData?[0] else { continue }
                heard.insert(contentsOf: (0..<Int(buffer.frameLength)).map { Float(samples[$0]) / 32_768 }, at: 0)
            }
        }
        return VoicePitch.isIn(heard, repeats: repeats)
    }

    /// A voice as loud as `level` for 0.06 s or more in the `last` seconds, `but` the newest of them.
    func hasVoice(over level: Float, last: TimeInterval, but newest: TimeInterval) -> Bool {
        let rate = Int(takeFormat.sampleRate), step = rate / 50
        var heard: [Float] = []
        lock.withLock {
            for buffer in recent.reversed() where heard.count < Int(last * Double(rate)) + VoicePitch.samples {
                guard let samples = buffer.int16ChannelData?[0] else { continue }
                heard.insert(contentsOf: (0..<Int(buffer.frameLength)).map { Float(samples[$0]) / 32_768 }, at: 0)
            }
        }
        guard last > newest else { return false }
        let end = heard.count - Int(newest * Double(rate))
        let floor = pow(10, level / 20)
        var loud: [Int] = []
        for at in stride(from: end, to: max(step, end - Int((last - newest) * Double(rate))), by: -step) {
            let sound = heard[(at - step)..<at]
            if (sound.reduce(0) { $0 + $1 * $1 } / Float(step)).squareRoot() >= floor { loud.append(at) }
        }
        guard loud.count >= 3 else { return false }
        return loud.contains { $0 >= VoicePitch.samples && VoicePitch.isIn(Array(heard[($0 - VoicePitch.samples)..<$0])) }
    }

    func prepare(format: AVAudioFormat) {
        lock.withLock {
            self.format = format
            converter = AVAudioConverter(from: format, to: takeFormat)
            recent = []
            recentFrames = 0
        }
    }

    /// The microphone is another one now: the take being written goes on.
    func change(format: AVAudioFormat) {
        lock.withLock {
            self.format = format
            converter = AVAudioConverter(from: format, to: takeFormat)
        }
    }

    /// One buffer from the microphone (the audio thread).
    func take(_ buffer: AVAudioPCMBuffer) {
        let level = Self.dBFS(buffer)
        lock.withLock {
            _level = level
            _pieceMs = Int(1_000 * Double(buffer.frameLength) / max(1, buffer.format.sampleRate))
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

    /// How much of what came since the last take ended is as loud as `level`.
    func secondsSinceTheTake(over level: Float) -> TimeInterval {
        lock.withLock {
            Double(recent.filter { Self.dBFS($0) >= level }.reduce(0) { $0 + $1.frameLength }) / takeFormat.sampleRate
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
