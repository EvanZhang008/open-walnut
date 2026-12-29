#if DEBUG
import AVFoundation
import UIKit

/// A room with no hardware in it, for a walk of voice mode with the microphone open over the
/// voice (`VoiceDuplex`) where nothing may sound: the real engine, speaker, talk-over
/// detector, take and transcription run, over sound made of numbers.
///
///   engine (rendered by hand, no device) ──▶ the voice ──× echo──┐
///   a person's sound, when the walk says so ────────────────────┼─▶ the microphone ─▶ DuplexInput
///   the room's noise ───────────────────────────────────────────┘
///
/// What it cannot show: how well the phone's own echo canceller takes the voice out. `echoDB`
/// is a guess of what is left; a walk tries several.
@MainActor
final class SilentRoom: DuplexStandIn {
    nonisolated static let rate = 48_000.0
    nonisolated static let piece = 1_024
    /// The voice, a steady tone unlike the person's.
    nonisolated static let voiceHz = 880.0
    nonisolated static let voiceDB: Float = -12

    /// How loud the voice still is in the microphone.
    var echoDB: Float = -50
    var noiseDB: Float = -65
    /// The voice has loud and soft syllables, as speech has, and comes back this late.
    var syllables = false
    var echoLate: TimeInterval = 0
    /// How long the voice takes to make its first sound.
    var synthesisDelay: Duration = .milliseconds(120)
    /// Each room is its own, so nothing one walk learned is known in the next.
    var output = VoiceOutput(port: UUID().uuidString, kind: "room", volume: 50)
    /// The microphone is not to be had (a call has it).
    var refuses = false
    /// Said over the voice, this long after it began to sound; once.
    var talksOver: (after: TimeInterval, sound: [Float])?
    /// The earphones are taken out this long after the voice began to sound; once.
    var earphonesOut: TimeInterval?
    /// Said whenever listening begins, in turn.
    var turns: [[Float]] = []

    /// When the voice was first and last heard in the room, and the person.
    private(set) var voiceFrom: Date?
    private(set) var voiceUntil: Date?
    private(set) var personFrom: Date?
    private(set) var personUntil: Date?
    /// How many readings of the voice began (a silence of 0.3 s between them).
    private(set) var voices = 0
    /// Each text the voice was given to say.
    private(set) var said: [String] = []
    var personTalks: Bool { at < person.count }

    private var leaving: NSObjectProtocol?
    private var person: [Float] = []
    private var at = 0
    /// The voice on the room's own clock (`now`), which a held-up run slows down.
    private var heardFrom: Date?
    private var heardUntil: Date?
    private var pump: Task<Void, Never>?
    private var takeHeard: Int?
    /// What was played and has not come back yet.
    private var played: [Float] = []
    private(set) var now = Date()
    private let format = AVAudioFormat(standardFormatWithSampleRate: SilentRoom.rate, channels: 1)!

    /// The person begins to talk now.
    func talk(_ sound: [Float]) {
        person = sound
        at = 0
        personFrom = Date()
        personUntil = nil
    }

    func open(_ engine: AVAudioEngine) throws -> AVAudioFormat {
        if refuses { throw CancellationError() }
        if !engine.isInManualRenderingMode {
            try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 1_024)
        }
        return format
    }

    func run(_ engine: AVAudioEngine, into input: DuplexInput) {
        pump?.cancel()
        pump = Task { @MainActor [weak self, weak engine] in
            var last = Date()
            // Whole pieces only, as a microphone gives them: the level of a piece a few samples
            // long says nothing.
            var frames = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(10))
                guard !Task.isCancelled, let self, let engine, engine.isRunning else { return }
                let now = Date()
                // A held-up run slows the room down, never skips what was said.
                frames += Int(min(now.timeIntervalSince(last), 0.1) * Self.rate)
                last = now
                while frames >= Self.piece {
                    self.now += Double(Self.piece) / Self.rate
                    guard self.step(engine, Self.piece, into: input) else { return }
                    frames -= Self.piece
                }
            }
        }
    }

    func close() {
        pump?.cancel()
        pump = nil
    }

    func synthesize(_ text: String, _ each: @escaping (AVAudioBuffer) -> Void) {
        said.append(text)
        let delay = synthesisDelay
        Task { @MainActor in
            try? await Task.sleep(for: delay)
            let rate = 22_050.0
            let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
            var left = Int(AudioSilence.speechSeconds(text) * rate)
            var phase = 0.0
            var said = 0
            let syllables = self.syllables
            while left > 0 {
                let count = min(left, 2_205)
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count))!
                buffer.frameLength = AVAudioFrameCount(count)
                for i in 0..<count {
                    let soft = syllables && (Double(said) / rate).truncatingRemainder(dividingBy: 0.4) > 0.28
                    buffer.floatChannelData![0][i] = Self.amplitude(Self.voiceDB + (!syllables ? 0 : soft ? -22 : 4)) * Float(sin(phase))
                    said += 1
                    phase += 2 * .pi * Self.voiceHz / rate
                }
                each(buffer)
                left -= count
            }
            let end = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1)!
            end.frameLength = 0
            each(end)
        }
    }

    private func step(_ engine: AVAudioEngine, _ count: Int, into input: DuplexInput) -> Bool {
        guard let out = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: AVAudioFrameCount(count)),
              let mic = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              (try? engine.renderOffline(AVAudioFrameCount(count), to: out)) == .success else { return false }
        let now = Date()
        noteVoice(DuplexInput.dBFS(out) > -40, at: now)
        noteListening(input.takeBeingWritten)
        mic.frameLength = AVAudioFrameCount(count)
        let echo = pow(10, (echoDB - Self.voiceDB) / 20)
        let noise = Self.amplitude(noiseDB)
        let voice = out.floatChannelData![0]
        let heard = mic.floatChannelData![0]
        let late = Int(echoLate * Self.rate)
        played.append(contentsOf: UnsafeBufferPointer(start: voice, count: count))
        if played.count > late + count { played.removeFirst(played.count - late - count) }
        let before = played.count - count
        for i in 0..<count {
            let back = before + i - late
            var sample = (back >= 0 ? played[back] : 0) * echo + noise * Float.random(in: -1.7...1.7)
            if at < person.count {
                sample += person[at]
                at += 1
                if at == person.count { personUntil = now }
            }
            heard[i] = sample
        }
        input.take(mic)
        return true
    }

    private func noteVoice(_ sounds: Bool, at now: Date) {
        guard sounds else { return }
        if heardUntil.map({ self.now.timeIntervalSince($0) > 0.3 }) ?? true {
            voiceFrom = now
            heardFrom = self.now
            voices += 1
        }
        voiceUntil = now
        heardUntil = self.now
        if let after = earphonesOut, let from = heardFrom, self.now.timeIntervalSince(from) >= after {
            earphonesOut = nil
            Self.earphones(out: true)
        }
        if let over = talksOver, let from = heardFrom, self.now.timeIntervalSince(from) >= over.after {
            talksOver = nil
            talk(over.sound)
        }
    }

    /// As iOS says it.
    static func earphones(out: Bool) {
        let why: AVAudioSession.RouteChangeReason = out ? .oldDeviceUnavailable : .newDeviceAvailable
        NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification, object: nil,
                                        userInfo: [AVAudioSessionRouteChangeReasonKey: why.rawValue])
    }

    /// One take may follow the last between two pieces of sound.
    private func noteListening(_ take: Int?) {
        defer { takeHeard = take }
        guard take != nil, take != takeHeard, !personTalks, !turns.isEmpty else { return }
        // A breath first, as after "Listening" shows.
        talk([Float](repeating: 0, count: Int(0.8 * Self.rate)) + turns.removeFirst())
    }

    // MARK: - Sound

    nonisolated static func amplitude(_ rmsDB: Float) -> Float { pow(10, rmsDB / 20) * 2.0.squareRoot().asFloat }

    /// Words of a made-up person: `firstHz` for the first 0.15 s, so a take that cut their first
    /// word shows, then `hz`, with the short dips of speech.
    nonisolated static func words(seconds: Double, db: Float = -20, firstHz: Double = 500, hz: Double = 300) -> [Float] {
        (0..<Int(seconds * rate)).map { i in
            let t = Double(i) / rate
            let dip = t.truncatingRemainder(dividingBy: 0.5) > 0.46 ? 0.05 : 1.0
            return amplitude(db) * Float(dip * sin(2 * .pi * (t < 0.15 ? firstHz : hz) * t))
        }
    }

    /// A recorded sentence, at the room's rate.
    static func sound(of url: URL) -> [Float]? {
        guard let file = try? AVAudioFile(forReading: url),
              let read = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: read)) != nil, let from = read.floatChannelData?[0], read.frameLength > 1 else { return nil }
        let step = file.processingFormat.sampleRate / rate
        return (0..<Int(Double(read.frameLength - 1) / step)).map { i in
            let place = Double(i) * step
            let j = Int(place)
            let share = Float(place - Double(j))
            return from[j] * (1 - share) + from[j + 1] * share
        }
    }

    // MARK: - A UI test's room

    /// `-walnut.debug.silentRoom <sound file>`: the person says it
    /// `-walnut.debug.silentRoomTalksOver <seconds>` into the first thing the voice says, or
    /// `-walnut.debug.silentRoomSaysLeft <seconds>` after Walnut is left; the earphones are taken out
    /// `-walnut.debug.silentRoomEarphonesOut <seconds>` into the first thing the voice says. The words
    /// that launch the session come before this engine is on: `talkReplayFile` says those.
    static func asked() -> SilentRoom? {
        let defaults = UserDefaults.standard
        guard AudioSilence.isOn, let path = defaults.string(forKey: "walnut.debug.silentRoom"),
              let sound = sound(of: URL(fileURLWithPath: path)) else { return nil }
        let room = SilentRoom()
        let after = defaults.double(forKey: "walnut.debug.silentRoomTalksOver")
        if after > 0 { room.talksOver = (after, sound) }
        let left = defaults.double(forKey: "walnut.debug.silentRoomSaysLeft")
        if left > 0 { room.says(sound, afterLeaving: left) }
        let out = defaults.double(forKey: "walnut.debug.silentRoomEarphonesOut")
        if out > 0 { room.earphonesOut = out }
        // Somebody near talks on without end, this loud, on a street 8 dB under them.
        let others = defaults.double(forKey: "walnut.debug.silentRoomOthersDB")
        if others < 0 {
            room.noiseDB = Float(others) - 8
            room.turns = [words(seconds: 90, db: Float(others))]
        }
        return room
    }

    /// Said once Walnut has been left for `seconds`. No audio of this room keeps Walnut running behind other
    /// apps, as an open microphone does on a phone: iOS's own half minute does, which is a walk's length.
    private func says(_ sound: [Float], afterLeaving seconds: TimeInterval) {
        leaving = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                let time = VoiceBackgroundTime("silent-room")
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(seconds))
                    self?.talk(sound)
                    try? await Task.sleep(for: .seconds(25))
                    time.end()
                }
            }
        }
    }
}

private extension Double {
    var asFloat: Float { Float(self) }
}
#endif
