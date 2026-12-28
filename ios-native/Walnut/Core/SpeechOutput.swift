import AVFoundation
import Observation

/// Where the voice is in what it reads: the words of one reading (`id`), and the
/// word being said now, so the screen can show it and an interruption can say
/// what the person heard.
struct VoiceReading: Equatable {
    let id: String
    /// Every piece of this reading handed to the speaker so far, one per line.
    var text: String
    /// The word being said, in `text` (UTF-16). Location 0, length 0 before the first.
    var spoken: NSRange

    /// The words said so far, the one being said included.
    var heard: String { heard(leavingOut: nil) }

    /// `heard`, never `rest`: the line Walnut added at the end of the reading to say the rest
    /// is on screen (when it added one), which is Walnut's, not the answer's. Only the
    /// caller knows it added it: an answer may end with the same sentence itself.
    func heard(leavingOut rest: String?) -> String {
        let ns = text as NSString
        var end = min(ns.length, spoken.location + spoken.length)
        // Whole characters: never half of an emoji.
        if end > 0, end < ns.length { end = NSMaxRange(ns.rangeOfComposedCharacterSequence(at: end - 1)) }
        if let rest, !rest.isEmpty {
            let at = ns.range(of: rest, options: [.backwards, .anchored])
            if at.location != NSNotFound, at.location < end { end = at.location }
        }
        return ns.substring(to: end).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The whole text has been said.
    var isDone: Bool { spoken.location + spoken.length >= (text as NSString).length }
}

/// Voice mode's speaker: the system's own text-to-speech, on the phone.
///
/// On-device on purpose. It costs nothing per answer, works with the Mac asleep
/// and the phone offline, and reads Chinese and English. A downloaded "Enhanced"
/// or "Premium" voice (Settings > Accessibility > Spoken Content) is picked up
/// automatically when there is one for the answer's language.
///
/// One reading can come in pieces (`enqueue`): an answer is read sentence by
/// sentence while the session still writes it. The pieces of one id play one after
/// the other; a new id replaces what is being said. `reading` says where the voice is.
///
/// Audio session: `.playback` + `.spokenAudio`, ducking other audio (music dips,
/// then comes back). `.playback` also plays with the silent switch on, which is
/// right here: the person turned voice mode on to hear the answer. The recorder
/// uses the same shared session for `.record`, so every switch-off goes through
/// `AudioSessionHandoff`, and a stop made to hand the session to the recorder
/// (`stop(handoff: true)`) does not queue a switch-off the recorder would lose.
@Observable
@MainActor
final class SpeechOutput: NSObject {
    /// One voice at a time in the whole app.
    static let shared = SpeechOutput()

    /// The id of what is being spoken (voice mode passes the message id), nil
    /// when silent.
    private(set) var speakingID: String?
    var isSpeaking: Bool { speakingID != nil }
    /// The newest reading and where the voice is in it. Kept after the voice ends
    /// or is stopped, until the next reading starts.
    private(set) var reading: VoiceReading?

    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    /// The last stop handed the session to the recorder: a session switched on meanwhile
    /// for a reading that was stopped is left on for it.
    @ObservationIgnored private var lastStopHandedOff = false
    /// The pieces handed to the synthesizer and not finished yet, in order, with where
    /// each starts in `reading.text`. By object identity, so a late callback for a
    /// piece that was replaced cannot clear the newer one's state. Callbacks for any other
    /// piece (stopped, replaced) are ignored: whoever stopped it decided the session.
    @ObservationIgnored private var queued: [(utterance: AVSpeechUtterance, start: Int)] = []
    /// Bumped by every stop: a speak still waiting for the session (`settle`) when the
    /// person stopped it, or a take took the session, says nothing.
    @ObservationIgnored private var generation = 0
    /// A silent run's pieces still to "say", and the generation whose runner is going.
    @ObservationIgnored private var silentQueue: [(text: String, start: Int)] = []
    @ObservationIgnored private var silentRunner: Int?
    /// Pieces waiting for the session to switch on (`activation`), in order.
    @ObservationIgnored private var waiting: [(AVSpeechUtterance, Int)] = []
    /// The session switching on; pieces that come meanwhile wait for the same one.
    @ObservationIgnored private var activation: Task<Bool, Never>?
    /// The reading the person stopped: pieces still on their way for it are not said.
    @ObservationIgnored private var stoppedID: String?
    /// The session's switch-off once the voice ran dry, a moment later, so a reading
    /// that goes on with its next sentence keeps it (music is not let up and ducked
    /// again between sentences).
    @ObservationIgnored private var switchOff: Task<Void, Never>?
    static let switchOffDelay: Duration = .seconds(3)

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    /// Speak `text` in `language`, replacing anything already being said.
    func speak(_ text: String, language: String, id: String) async {
        await say(text, language: language, id: id, replacing: true)
    }

    /// Say `text` after what this reading (`id`) still has to say. A different id
    /// replaces it, as `speak` does; a reading the person stopped says nothing more.
    func enqueue(_ text: String, language: String, id: String) async {
        guard id != stoppedID else { return }
        await say(text, language: language, id: id, replacing: reading?.id != id)
    }

    private func say(_ text: String, language: String, id: String, replacing: Bool) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        switchOff?.cancel()
        switchOff = nil
        if replacing {
            generation += 1
            stoppedID = nil
            handOffQueued()
            silentQueue = []
            waiting = []
            reading = VoiceReading(id: id, text: "", spoken: NSRange(location: 0, length: 0))
        }
        let mine = generation
        let start = append(trimmed)
        if AudioSilence.isOn {
            speakSilently(trimmed, start: start, id: id, generation: mine)
            return
        }
        // With none set iOS picks one, any app's: the words are then only shown as they pass.
        guard let voice = Self.voice(for: language) else {
            AppLog.warn("voice-mode", "no voice of iOS's own", ["language": language])
            speakSilently(trimmed, start: start, id: id, generation: mine)
            return
        }
        let utterance = AVSpeechUtterance(string: trimmed)
        utterance.voice = voice
        utterance.rate = VoiceSpeed.rate
        utterance.postUtteranceDelay = 0.05
        AppLog.info("voice-mode", replacing ? "speaking" : "speaking on", [
            "id": id, "language": language, "voice": utterance.voice?.identifier ?? "default",
            "chars": String(trimmed.count),
        ])
        waiting.append((utterance, start))
        // The session switching on for an earlier piece: it says this one too.
        if let activation {
            _ = await activation.value
            return
        }
        // The session is on while pieces are queued; a reading that ran dry between
        // pieces (or a new one) switches it on again, once.
        while queued.isEmpty, !waiting.isEmpty {
            let gen = generation
            let task = Task { @MainActor in
                await AudioSessionHandoff.settle()
                return gen == self.generation && Self.activatePlayback()
            }
            activation = task
            let on = await task.value
            activation = nil
            // A newer reading came while the session switched on: switch it on for that one.
            // Stopped instead, with no one to hand the session to: switch it off again.
            if gen != generation {
                if waiting.isEmpty, !lastStopHandedOff { AudioSessionHandoff.deactivateOffMain() }
                continue
            }
            if !on { waiting = []; return }
            break
        }
        guard !waiting.isEmpty, let current = reading?.id else { return }
        speakingID = current
        for piece in waiting {
            queued.append((piece.0, piece.1))
            synthesizer.speak(piece.0)
        }
        waiting = []
    }

    /// Stop what the synthesizer has, leaving the session to whoever takes it next.
    private func handOffQueued() {
        guard synthesizer.isSpeaking || !queued.isEmpty else { return }
        queued = []
        synthesizer.stopSpeaking(at: .immediate)
    }

    private static func activatePlayback() -> Bool {
        guard !AudioSilence.isOn else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try session.setActive(true)
            return true
        } catch {
            AppLog.warn("voice-mode", "speaker could not take the audio session", [
                "error": String(describing: error),
            ])
            return false
        }
    }

    /// Add `text` to the reading's words, on a line of its own; answers where it starts
    /// (UTF-16).
    private func append(_ text: String) -> Int {
        var current = reading ?? VoiceReading(id: "", text: "", spoken: NSRange(location: 0, length: 0))
        let joiner = current.text.isEmpty ? "" : "\n"
        let start = (current.text as NSString).length + (joiner as NSString).length
        current.text += joiner + text
        reading = current
        return start
    }

    /// Where a test or an agent runs the app (`AudioSilence`): no session and no
    /// synthesizer, only the time the words would take, word by word as the synthesizer
    /// reports them (`willSpeakRangeOfSpeechString`), so voice mode reads, shows where it
    /// is, is cut mid-sentence, finishes and listens again as it does aloud. (Piece by
    /// piece, a cut during the last sentence found it read to its end and told the
    /// session nothing.) A stop or a newer reading ends it early. One runner per reading
    /// (`silentRunner`).
    private func speakSilently(_ text: String, start: Int, id: String, generation mine: Int) {
        speakingID = id
        silentQueue.append((text, start))
        AppLog.info("voice-mode", "speaking silently", ["id": id, "chars": String(text.count)])
        guard silentRunner != mine else { return }
        silentRunner = mine
        Task { [weak self] in
            var first = true
            while let self, self.generation == mine, !self.silentQueue.isEmpty {
                let piece = self.silentQueue.removeFirst()
                let seconds = AudioSilence.speechSeconds(piece.text)
                // A UI test's floor once per reading, so it can see "Reading"; not per piece.
                let floored = first
                first = false
                let words = Self.wordRanges(piece.text)
                let length = Double(max(1, (piece.text as NSString).length))
                for (index, word) in words.enumerated() {
                    guard self.generation == mine else { break }
                    self.reading?.spoken = NSRange(location: piece.start + word.location, length: word.length)
                    // Each word takes its share of the piece's time, up to the next word.
                    let next = index + 1 < words.count ? words[index + 1].location : Int(length)
                    let share = Double(next - word.location) / length
                    try? await Task.sleep(for: .seconds(share * (floored ? NoticeTiming.seconds(seconds) : seconds)))
                }
            }
            guard let self, self.silentRunner == mine else { return }
            self.silentRunner = nil
            guard self.generation == mine, self.speakingID == id else { return }
            if let text = self.reading?.text {
                self.reading?.spoken = NSRange(location: (text as NSString).length, length: 0)
            }
            self.speakingID = nil
        }
    }

    /// The words of `text` (UTF-16 ranges); the whole text when it has none.
    static func wordRanges(_ text: String) -> [NSRange] {
        let ns = text as NSString
        var ranges: [NSRange] = []
        ns.enumerateSubstrings(in: NSRange(location: 0, length: ns.length), options: [.byWords, .substringNotRequired]) { _, range, _, _ in
            ranges.append(range)
        }
        return ranges.isEmpty ? [NSRange(location: 0, length: ns.length)] : ranges
    }

    /// Stop now. `handoff`: the recorder is about to take the session, so leave
    /// switching it off to the recorder. `reading` stays, with where the voice was,
    /// and nothing more is said for it (`enqueue`).
    func stop(handoff: Bool = false) {
        generation += 1
        silentQueue = []
        silentRunner = nil
        waiting = []
        lastStopHandedOff = handoff
        // The voice had run dry and the session was still on for its next sentence.
        let sessionOn = switchOff != nil || synthesizer.isSpeaking || !queued.isEmpty
        switchOff?.cancel()
        switchOff = nil
        stoppedID = reading?.id
        speakingID = nil
        handOffQueued()
        // Nobody takes the session next: switch it off now (the stopped pieces' callbacks
        // are ignored). A recorder about to take it switches it itself.
        if sessionOn, !handoff, !AudioSilence.isOn { AudioSessionHandoff.deactivateOffMain() }
    }

    /// The best of iOS's own installed voices for the language: Premium, then Enhanced, then
    /// the system's default for it. Novelty and Personal Voice entries are skipped, and a voice
    /// another app installed is never picked: that app's code gets the words, may send them
    /// anywhere, and nobody chose it for Walnut (`isSystemVoice`). Looked up
    /// once per language: the list of voices is long, and an answer is read piece by piece.
    static func voice(for language: String) -> AVSpeechSynthesisVoice? {
        if let known = voices[language] { return known }
        let found = findVoice(for: language)
        // None found is asked again: the list of voices can come back empty once.
        if let found { voices[language] = found }
        return found
    }

    private static var voices: [String: AVSpeechSynthesisVoice] = [:]

    private static func findVoice(for language: String) -> AVSpeechSynthesisVoice? {
        let base = String(language.prefix(2))
        let usable = AVSpeechSynthesisVoice.speechVoices().filter {
            isSystemVoice($0.identifier)
                && !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice)
        }
        let exact = usable.filter { $0.language == language }
        let pool = exact.isEmpty ? usable.filter { $0.language.hasPrefix(base) } : exact
        if let best = pool.max(by: { $0.quality.rawValue < $1.quality.rawValue }),
           best.quality.rawValue > AVSpeechSynthesisVoiceQuality.default.rawValue {
            return best
        }
        let preset = [AVSpeechSynthesisVoice(language: language), AVSpeechSynthesisVoice(language: nil)]
            .map { $0.flatMap { isSystemVoice($0.identifier) ? $0 : nil } }
        // Eloquence, the robotic one, only when the language has nothing else.
        let natural = pool.first { !$0.identifier.hasPrefix("com.apple.eloquence.") }
        return preset[0] ?? natural ?? pool.first ?? preset[1] ?? usable.first
    }

    /// One of iOS's own voices, by the name Apple gives them. A voice from an app's speech extension
    /// carries the identifier that app gave it (`AVSpeechSynthesisProviderVoice`); iOS says no more
    /// about where a voice comes from.
    nonisolated static func isSystemVoice(_ identifier: String) -> Bool {
        identifier.hasPrefix("com.apple.")
    }

    private func willSpeak(_ range: NSRange, of utterance: AVSpeechUtterance) {
        guard let piece = queued.first(where: { $0.utterance === utterance }) else { return }
        reading?.spoken = NSRange(location: piece.start + range.location, length: range.length)
    }

    private func finished(_ utterance: AVSpeechUtterance) {
        // A piece that is no longer queued was stopped or replaced: whoever did it
        // decided the session.
        guard let index = queued.firstIndex(where: { $0.utterance === utterance }) else { return }
        let piece = queued.remove(at: index)
        reading?.spoken = NSRange(location: piece.start, length: (utterance.speechString as NSString).length)
        guard queued.isEmpty else { return }
        speakingID = nil
        guard waiting.isEmpty, activation == nil else { return }
        switchOff?.cancel()
        switchOff = Task { [weak self] in
            try? await Task.sleep(for: Self.switchOffDelay)
            guard let self, !Task.isCancelled, !self.synthesizer.isSpeaking, self.queued.isEmpty,
                  self.waiting.isEmpty, self.activation == nil else { return }
            self.switchOff = nil
            AudioSessionHandoff.deactivateOffMain()
        }
    }
}

extension SpeechOutput: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished(utterance) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished(utterance) }
    }

    nonisolated func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange,
        utterance: AVSpeechUtterance
    ) {
        Task { @MainActor in self.willSpeak(characterRange, of: utterance) }
    }
}

extension VoiceReading {
    /// What the voice box shows while an answer is read: the sentence being said
    /// (from its start, at most `back` characters before the word), the word being
    /// said, and what comes after it (at most `ahead` characters). Both ends are whole words.
    struct Window: Equatable {
        let said: String
        let saying: String
        let toSay: String
    }

    func window(back: Int = 90, ahead: Int = 160) -> Window {
        let ns = text as NSString
        guard ns.length > 0 else { return Window(said: "", saying: "", toSay: "") }
        // Whole characters only: every edge is snapped once to a character's bounds, so
        // an emoji or a surrogate pair is never split.
        func startOf(_ i: Int) -> Int { i >= ns.length ? ns.length : ns.rangeOfComposedCharacterSequence(at: i).location }
        func endOf(_ i: Int) -> Int { i <= 0 ? 0 : NSMaxRange(ns.rangeOfComposedCharacterSequence(at: min(i, ns.length) - 1)) }
        // The characters on both sides of `i` are one word, or a word and its comma. Chinese and Japanese
        // write no spaces: any character there starts a word.
        func joined(_ i: Int) -> Bool {
            guard i > 0, i < ns.length else { return false }
            return [i - 1, i].allSatisfy { at in
                ns.substring(with: ns.rangeOfComposedCharacterSequence(at: at)).unicodeScalars.allSatisfy {
                    !CharacterSet.whitespacesAndNewlines.contains($0) && !(0x2E80...0xFFEF).contains($0.value)
                }
            }
        }
        let location = startOf(min(spoken.location, ns.length))
        let end = max(location, endOf(min(ns.length, spoken.location + spoken.length)))
        // Back to where the current sentence starts, within `back`, a character at a time.
        let ends = CharacterSet(charactersIn: ".!?;\u{3002}\u{FF01}\u{FF1F}\u{FF1B}\n")
        let floor = max(0, location - back)
        var start = location
        while start > floor {
            let previous = ns.rangeOfComposedCharacterSequence(at: start - 1)
            if ns.substring(with: previous).unicodeScalars.contains(where: ends.contains) { break }
            start = previous.location
        }
        // Cut short of the sentence's start: from a whole word on, never "ange, run the tests".
        if start <= floor { while start < location, joined(start) { start = endOf(start + 1) } }
        while start < location, ns.substring(with: ns.rangeOfComposedCharacterSequence(at: start))
            .unicodeScalars.allSatisfy(CharacterSet.whitespaces.contains) {
            start = NSMaxRange(ns.rangeOfComposedCharacterSequence(at: start))
        }
        start = startOf(start)
        var aheadEnd = max(end, endOf(min(ns.length, end + ahead)))
        while aheadEnd > end, joined(aheadEnd) { aheadEnd = startOf(aheadEnd - 1) }
        func piece(_ from: Int, _ to: Int) -> String {
            to > from ? ns.substring(with: NSRange(location: from, length: to - from)) : ""
        }
        return Window(said: piece(start, location), saying: piece(location, end), toSay: piece(end, aheadEnd))
    }
}
