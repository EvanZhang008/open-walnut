import AVFoundation
import Observation
import os
import UIKit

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
/// there, and voice mode uses its usual speaker and recorder.
@MainActor
final class VoiceDuplex {
    let speaker: DuplexSpeaker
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

    init() {
        speaker = DuplexSpeaker()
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
        guard ServerClientSettings.shared.isOn(VoiceModeController.talkOverExperiment), !AudioSilence.isOn else { return nil }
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

    private func switchOn() async -> Bool {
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
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
        speaker.detach(from: engine)
        if running { AudioSessionHandoff.deactivateOffMain() }
        running = false
    }

    /// A take, written from `preRoll` seconds before now.
    func beginTake(url: URL, preRoll: TimeInterval) -> DuplexCapture? {
        guard isOn else { return nil }
        return input.beginTake(url: url, preRoll: preRoll)
    }

    /// The microphone's loudness now, in dBFS.
    var level: Float { input.level }

    private func startTicker() {
        ticker?.cancel()
        ticker = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                guard let self, !Task.isCancelled else { return }
                self.speaker.updateProgress()
                let playing = self.speaker.isSpeaking && !self.input.writing
                if self.bargeIn.feed(level: self.input.level, playing: playing, at: Date()) {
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
/// by `marginDB`, never below `minDB`, held for `holdSeconds`, so a clatter or a word's
/// echo does not stop it. The usual level follows only the quieter readings, so the
/// person's own voice does not raise it.
struct BargeIn {
    var minDB: Float = -38
    var marginDB: Float = 12
    var holdSeconds: TimeInterval = 0.25
    /// The start of each stretch of the voice only learns what is usual (the echo canceller
    /// settles, a loud room is measured): nothing cuts in then.
    var calibrateSeconds: TimeInterval = 0.3
    private(set) var usualDB: Float?
    private var playingSince: Date?
    private(set) var loudestDB: Float = -160
    private var loudSince: Date?
    private var wasPlaying = false

    var thresholdDB: Float { max(minDB, (usualDB ?? minDB - marginDB) + marginDB) }

    /// True once, when the person talked over the voice for `holdSeconds`.
    mutating func feed(level: Float, playing: Bool, at now: Date) -> Bool {
        guard playing else {
            if wasPlaying { usualDB = nil; loudestDB = -160 }
            wasPlaying = false
            loudSince = nil
            playingSince = nil
            return false
        }
        wasPlaying = true
        let reading = level.isFinite ? max(level, -160) : -160
        loudestDB = max(loudestDB, reading)
        let since = playingSince ?? now
        playingSince = since
        if now.timeIntervalSince(since) < calibrateSeconds {
            usualDB = usualDB.map { $0 + (reading - $0) * 0.3 } ?? reading
            return false
        }
        guard reading >= thresholdDB else {
            usualDB = usualDB.map { $0 + (reading - $0) * 0.05 } ?? reading
            loudSince = nil
            return false
        }
        let loud = loudSince ?? now
        loudSince = loud
        guard now.timeIntervalSince(loud) >= holdSeconds else { return false }
        loudSince = nil
        return true
    }

    var summary: [String: String] {
        [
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
    /// The last seconds, already in the take format.
    private var recent: [AVAudioPCMBuffer] = []
    private var recentFrames: AVAudioFrameCount = 0
    private let keepSeconds: Double = 2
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
            let keep = AVAudioFrameCount(keepSeconds * takeFormat.sampleRate)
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
