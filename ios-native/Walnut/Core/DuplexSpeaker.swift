import AVFoundation
import Observation
import os

/// Voice mode's speaker when the microphone stays open (`VoiceDuplex`): the same system
/// voices as `SpeechOutput`, synthesized into buffers and played through the duplex
/// engine, so the engine's echo cancellation can take them out of what the microphone
/// hears. Pieces of one reading (`enqueue`) play one after the other; they are
/// synthesized one at a time, so their sound never interleaves.
///
/// Where the voice is (`reading`) is estimated from the sound played so far: the share
/// of a piece's samples that played, mapped onto its words. Close enough to mark the
/// word on screen and to say what the person heard when they cut in.
@Observable
@MainActor
final class DuplexSpeaker: VoiceSpeaker {
    private(set) var speakingID: String?
    var isSpeaking: Bool { speakingID != nil || (fellBack && fallback.isSpeaking) }
    /// Where the voice is; the fallback's while it reads.
    var reading: VoiceReading? { fellBack ? fallback.reading : ownReading }
    private var ownReading: VoiceReading?
    /// The engine would not run again (a call took the audio, the hardware went away):
    /// this reading goes through the system speaker instead, so no answer goes unsaid.
    private var fellBack = false
    @ObservationIgnored private let fallback = SpeechOutput.shared

    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private let player = AVAudioPlayerNode()
    @ObservationIgnored private let format = AVAudioFormat(standardFormatWithSampleRate: PlayLedger.rate, channels: 1)!
    @ObservationIgnored private weak var engine: AVAudioEngine?
    @ObservationIgnored private let played = PlayLedger()
    /// Pieces not synthesized yet, in order.
    @ObservationIgnored private var pending: [(text: String, language: String, start: Int)] = []
    @ObservationIgnored private var synthesizing = false
    @ObservationIgnored private var pieceSeq = 0
    @ObservationIgnored private var generation = 0
    /// The reading the person stopped: pieces still on their way for it are not said.
    @ObservationIgnored private var stoppedID: String?
    @ObservationIgnored private let standIn: (any DuplexStandIn)?
    /// The hardware changes under it: silent, and still reading.
    @ObservationIgnored private var held = false
    /// Switches the duplex engine on again (it closes while Walnut is away).
    @ObservationIgnored var ensureRunning: (() async -> Bool)?

    init(standIn: (any DuplexStandIn)? = nil) { self.standIn = standIn }

    /// Some of the reading's sound went to the engine.
    var sounds: Bool { speakingID != nil && played.hasSound(generation: generation) }

    /// How loud the voice was as it was played, the loudest of its last moments. Nil: not known (the
    /// system speaker reads).
    var ownLevel: Float? { fellBack ? nil : played.level(generation: generation) }

    func attach(to engine: AVAudioEngine) {
        self.engine = engine
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
    }

    func detach(from engine: AVAudioEngine) {
        guard self.engine === engine else { return }
        engine.detach(player)
        self.engine = nil
    }

    func speak(_ text: String, language: String, id: String) async {
        let mine = generation
        let on = await running()
        // Stopped (a tap, a take) while the engine switched on: this reading is over.
        guard generation == mine else { return }
        guard on else {
            fellBack = true
            await fallback.speak(text, language: language, id: id)
            return
        }
        leaveFallback()
        say(text, language: language, id: id, replacing: true)
    }

    func enqueue(_ text: String, language: String, id: String) async {
        guard id != stoppedID else { return }
        if fellBack, fallback.reading?.id == id {
            await fallback.enqueue(text, language: language, id: id)
            return
        }
        guard await running(), id != stoppedID else {
            guard id != stoppedID else { return }
            fellBack = true
            await fallback.enqueue(text, language: language, id: id)
            return
        }
        leaveFallback()
        say(text, language: language, id: id, replacing: ownReading?.id != id)
    }

    /// The engine runs again: the system speaker's reading (if any) stops, so two voices
    /// never read at once.
    private func leaveFallback() {
        guard fellBack else { return }
        fallback.stop(handoff: true)
        fellBack = false
    }

    private func running() async -> Bool {
        if engine?.isRunning == true { return true }
        return await ensureRunning?() ?? false
    }

    private func say(_ text: String, language: String, id: String, replacing: Bool) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, standIn != nil || !AudioSilence.isOn, let engine, engine.isRunning else { return }
        if replacing {
            stop(handoff: true)
            stoppedID = nil
            ownReading = VoiceReading(id: id, text: "", spoken: NSRange(location: 0, length: 0))
        }
        var current = ownReading ?? VoiceReading(id: id, text: "", spoken: NSRange(location: 0, length: 0))
        let joiner = current.text.isEmpty ? "" : "\n"
        let start = (current.text as NSString).length + (joiner as NSString).length
        current.text += joiner + trimmed
        ownReading = current
        speakingID = id
        pending += SpokenText.parts(of: trimmed).map { ($0.text, language, start + $0.start) }
        AppLog.info("voice-mode", replacing ? "speaking over the open mic" : "speaking on over the open mic", [
            "id": id, "language": language, "chars": String(trimmed.count),
        ])
        guard !held else { return }
        if !player.isPlaying { player.play() }
        synthesizeNext()
    }

    /// One piece at a time: its buffers go to the player as they come, then the next piece.
    private func synthesizeNext() {
        guard !synthesizing, !pending.isEmpty, standIn != nil || !AudioSilence.isOn else { return }
        synthesizing = true
        let piece = pending.removeFirst()
        pieceSeq += 1
        let seq = pieceSeq
        // A voice that never sends its last, empty buffer would hold the speaker forever:
        // the piece ends anyway after far longer than it takes to say.
        let limit = Duration.seconds(max(8, Double(piece.text.count) * 0.25))
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: limit)
            guard let self, self.pieceSeq == seq, self.synthesizing else { return }
            AppLog.warn("voice-mode", "a piece's synthesis never ended", ["chars": String(piece.text.count)])
            self.played.endPiece(generation: self.generation)
            self.synthesizing = false
            self.synthesizeNext()
        }
        let mine = generation
        let ledger = played
        let player = self.player
        let format = self.format
        ledger.beginPiece(start: piece.start, length: (piece.text as NSString).length, generation: mine)
        var converter: AVAudioConverter?
        let each: (AVAudioBuffer) -> Void = { [weak self] buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 {
                // The piece is synthesized whole.
                ledger.endPiece(generation: mine)
                Task { @MainActor in
                    guard let self, self.generation == mine, self.pieceSeq == seq else { return }
                    self.synthesizing = false
                    self.synthesizeNext()
                }
                return
            }
            if converter == nil || converter?.inputFormat != pcm.format {
                converter = AVAudioConverter(from: pcm.format, to: format)
            }
            guard let out = Self.convert(pcm, with: converter, to: format) else { return }
            // Checked and scheduled under the ledger's lock: a stop resets the ledger
            // before it stops the player, so a stopped reading's sound is never queued
            // after the stop to play at the start of the next one.
            let levels = PlayLedger.levels(of: out)
            ledger.scheduleIfCurrent(out.frameLength, levels: levels, generation: mine) {
                player.scheduleBuffer(out) {
                    // Off the caller's thread: a stop may run this while the lock is held.
                    DispatchQueue.global(qos: .userInitiated).async {
                        ledger.playedBuffer(out.frameLength, generation: mine)
                    }
                }
            }
        }
        if let standIn { return standIn.synthesize(piece.text, each) }
        guard !AudioSilence.isOn else { return }
        // With none set iOS picks one, any app's: the piece ends unsaid.
        guard let voice = SpeechOutput.voice(for: piece.language) else {
            AppLog.warn("voice-mode", "no voice of iOS's own", ["language": piece.language])
            if let nothing = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1) { each(nothing) }
            return
        }
        let utterance = AVSpeechUtterance(string: piece.text)
        utterance.voice = voice
        utterance.rate = VoiceSpeed.rate
        synthesizer.write(utterance, toBufferCallback: each)
    }

    /// Where the voice is, and whether it ended (the duplex engine's ticker, 20 times a second).
    func updateProgress() {
        guard speakingID != nil, !held else { return }
        let now = played.position(generation: generation)
        if let now, var current = ownReading {
            let word = Self.word(in: current.text, at: now.char, within: now.piece)
            // Only a move redraws the box (this runs 20 times a second).
            if word != current.spoken {
                current.spoken = word
                ownReading = current
            }
        }
        if played.finished(generation: generation), pending.isEmpty, !synthesizing {
            if var current = ownReading {
                current.spoken = NSRange(location: (current.text as NSString).length, length: 0)
                ownReading = current
            }
            speakingID = nil
        }
    }

    func stop(handoff: Bool) {
        stoppedID = reading?.id
        halt(handoff: handoff)
    }

    /// Silence the voice without ending its reading: the system stopped the engine (a
    /// call, a headset change), and the rest of the answer still comes (through the
    /// system speaker when the engine will not run again).
    func halt(handoff: Bool = false) {
        if fellBack {
            fallback.stop(handoff: handoff)
            fellBack = false
        }
        silence()
        speakingID = nil
        held = false
    }

    private func silence() {
        generation += 1
        pending = []
        synthesizing = false
        played.reset(generation: generation)
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        player.stop()
    }

    /// The engine stopped for other hardware and starts again at once: what was not said yet waits.
    func hold() {
        guard speakingID != nil, !held else { return }
        silence()
        held = true
    }

    /// Read on from the word it was at.
    func goOn() {
        guard held else { return }
        held = false
        guard let current = ownReading, speakingID == current.id else { return }
        sayRest(of: current, from: current.spoken.location)
    }

    /// Read a reading that was stopped on from `place` (UTF-16). False: it is not the newest one, or the
    /// engine is off.
    func readOn(id: String, from place: Int) -> Bool {
        guard speakingID == nil, let current = ownReading, current.id == id, engine?.isRunning == true else { return false }
        stoppedID = nil
        speakingID = id
        sayRest(of: current, from: place)
        return true
    }

    private func sayRest(of current: VoiceReading, from place: Int) {
        let text = current.text as NSString
        let rest = text.substring(from: min(place, text.length))
        guard rest.contains(where: \.isLetter), standIn != nil || !AudioSilence.isOn else { return }
        let language = SpokenText.language(of: rest), start = text.length - (rest as NSString).length
        pending = SpokenText.parts(of: rest).map { ($0.text, language, start + $0.start) }
        player.play()
        synthesizeNext()
    }

    /// The word around UTF-16 offset `char`, inside `piece`.
    nonisolated static func word(in text: String, at char: Int, within piece: NSRange) -> NSRange {
        let ns = text as NSString
        let location = min(max(char, piece.location), max(piece.location, NSMaxRange(piece) - 1))
        guard ns.length > 0, location < ns.length else { return NSRange(location: min(location, ns.length), length: 0) }
        var found = NSRange(location: location, length: 0)
        ns.enumerateSubstrings(in: piece, options: [.byWords, .substringNotRequired]) { _, range, _, stop in
            if NSMaxRange(range) > location {
                found = range
                stop.pointee = true
            }
        }
        return found
    }

    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter?, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        if buffer.format == format { return buffer }
        guard let converter else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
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
        return error == nil && out.frameLength > 0 ? out : nil
    }
}

/// What was handed to the player and what of it played, per piece, written from the
/// synthesizer's and the player's own threads.
final class PlayLedger: @unchecked Sendable {
    private struct Piece {
        let start: Int
        let length: Int
        var firstFrame: AVAudioFramePosition
        var frames: AVAudioFramePosition = 0
        var done = false
    }

    private let lock = OSAllocatedUnfairLock()
    private var generation = 0
    private var pieces: [Piece] = []
    private var scheduledFrames: AVAudioFramePosition = 0
    private var playedFrames: AVAudioFramePosition = 0
    /// How loud each short stretch handed over is, by its first frame, and when `playedFrames` was so.
    private var levels: [(frame: AVAudioFramePosition, db: Float)] = []
    private var playedAt = Date()
    static let rate = 22_050.0
    private static let levelFrames = 441
    /// The voice comes back late (the phone's own delay, the room), so its last moments count.
    static let levelSeconds = 0.3

    func reset(generation: Int) {
        lock.withLock {
            self.generation = generation
            pieces = []
            scheduledFrames = 0
            playedFrames = 0
            levels = []
        }
    }

    func isCurrent(_ generation: Int) -> Bool { lock.withLock { self.generation == generation } }

    /// Note `frames` as handed to the player and run `schedule`, only for the current
    /// generation, under the lock (`reset` takes it too).
    func scheduleIfCurrent(_ frames: AVAudioFrameCount, levels new: [Float] = [], generation: Int, _ schedule: () -> Void) {
        lock.withLock {
            guard self.generation == generation, !pieces.isEmpty else { return }
            // Nothing was playing: this plays from now.
            if playedFrames >= scheduledFrames { playedAt = Date() }
            for (i, db) in new.enumerated() { levels.append((scheduledFrames + AVAudioFramePosition(i * Self.levelFrames), db)) }
            scheduledFrames += AVAudioFramePosition(frames)
            pieces[pieces.count - 1].frames += AVAudioFramePosition(frames)
            schedule()
        }
    }

    func beginPiece(start: Int, length: Int, generation: Int) {
        lock.withLock {
            guard self.generation == generation else { return }
            pieces.append(Piece(start: start, length: length, firstFrame: scheduledFrames))
        }
    }

    func scheduled(_ frames: AVAudioFrameCount, generation: Int) {
        lock.withLock {
            guard self.generation == generation, !pieces.isEmpty else { return }
            scheduledFrames += AVAudioFramePosition(frames)
            pieces[pieces.count - 1].frames += AVAudioFramePosition(frames)
        }
    }

    func endPiece(generation: Int) {
        lock.withLock {
            guard self.generation == generation, !pieces.isEmpty else { return }
            pieces[pieces.count - 1].done = true
        }
    }

    func playedBuffer(_ frames: AVAudioFrameCount, generation: Int) {
        lock.withLock {
            guard self.generation == generation else { return }
            playedFrames += AVAudioFramePosition(frames)
            playedAt = Date()
        }
    }

    /// The loudness of each 20 ms of a buffer in the player's format.
    static func levels(of buffer: AVAudioPCMBuffer) -> [Float] {
        guard let samples = buffer.floatChannelData?[0] else { return [] }
        let count = Int(buffer.frameLength)
        return stride(from: 0, to: count, by: levelFrames).map { from in
            let to = min(count, from + levelFrames)
            var sum: Float = 0
            for i in from..<to { sum += samples[i] * samples[i] }
            return sum > 0 ? max(-160, 10 * log10(sum / Float(to - from))) : -160
        }
    }

    /// The loudest the voice was in its last `levelSeconds`.
    func level(generation: Int, at now: Date = Date()) -> Float? {
        lock.withLock {
            guard self.generation == generation, scheduledFrames > 0 else { return nil }
            let back = AVAudioFramePosition(Self.levelSeconds * Self.rate)
            // Kept from what is known to have played: a player that starts late plays them yet.
            if let first = levels.firstIndex(where: { $0.frame >= playedFrames - back }), first > 0 { levels.removeFirst(first) }
            let here = playedFrames + AVAudioFramePosition(max(0, now.timeIntervalSince(playedAt)) * Self.rate)
            let from = here - back
            return levels.prefix { $0.frame <= here }.reduce(-160) { max($0, $1.frame >= from ? $1.db : -160) }
        }
    }

    /// The UTF-16 offset the voice is at, and the piece it is in.
    func position(generation: Int) -> (char: Int, piece: NSRange)? {
        lock.withLock {
            guard self.generation == generation else { return nil }
            guard let piece = pieces.last(where: { $0.firstFrame <= playedFrames }) ?? pieces.first else { return nil }
            let into = max(0, playedFrames - piece.firstFrame)
            let share = piece.frames > 0 ? min(1, Double(into) / Double(piece.frames)) : 0
            return (piece.start + Int(share * Double(piece.length)), NSRange(location: piece.start, length: piece.length))
        }
    }

    /// Something of the current generation was handed to the player.
    func hasSound(generation: Int) -> Bool { lock.withLock { self.generation == generation && scheduledFrames > 0 } }

    /// Everything synthesized so far has played, and every piece is whole.
    func finished(generation: Int) -> Bool {
        lock.withLock {
            self.generation == generation && pieces.allSatisfy(\.done) && playedFrames >= scheduledFrames
        }
    }
}
