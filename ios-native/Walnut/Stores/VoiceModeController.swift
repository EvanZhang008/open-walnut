import Foundation
import Observation
import UIKit

/// What voice mode reads answers with: `SpeechOutput` in the app, a stand-in that
/// records what it was asked to say in tests.
@MainActor
protocol VoiceSpeaker: AnyObject {
    var isSpeaking: Bool { get }
    /// Where the voice is in what it reads (`SpeechOutput.reading`).
    var reading: VoiceReading? { get }
    func speak(_ text: String, language: String, id: String) async
    /// Say `text` after what reading `id` still has to say (an answer read as it is written).
    func enqueue(_ text: String, language: String, id: String) async
    func stop(handoff: Bool)
}

extension VoiceSpeaker {
    var reading: VoiceReading? { nil }
    func enqueue(_ text: String, language: String, id: String) async {
        await speak(text, language: language, id: id)
    }
}

extension SpeechOutput: VoiceSpeaker {}

/// Voice mode on a session page: talk to the session, hear its answer.
///
/// The loop: tap the mic, speak, tap again. The take is transcribed by the
/// user's own Walnut server (the same recorder and engine the composer's mic
/// uses) and SENT at once with `voice: true`, which asks the session for a short
/// spoken answer first (voice-reply.ts on the server). When a turn ends, the
/// newest answer is read aloud on the phone (`SpokenText` + `SpeechOutput`).
///
/// Reading starts at the answer's first sentence, while the session still writes it
/// (VoiceModeController+Streaming.swift, `VoiceReadQueue`): each finished sentence is
/// queued on the speaker, and the rest is read when the turn ends. When the person
/// cuts a reading short (a tap of the mic, Stop, closing voice mode), the words they
/// heard go to the server (`POST /sessions/:id/voice/cut`), which tells the session
/// with their next message where they stopped listening.
///
/// "A turn ends" covers turns nobody on the phone started: a Walnut agent that
/// handed work to another task is woken when that task finishes, and its answer
/// is a new turn on this same page. That is what lets voice mode say "it is
/// done, what next?" without the person asking again.
///
/// What is never read: anything already on the page when voice mode was turned
/// on (the baseline), and anything read before. A turn that ends while the person
/// is recording is held, not dropped: Replay reads it.
///
/// Hands-free goes on with Walnut left or the phone locked, while its card shows there
/// (VoiceModeController+Away.swift). Without the card, and in the voice mode of one tap a
/// take, nothing new starts speaking while Walnut is away: an answer that becomes due then
/// is read when Walnut is back, and one already being read is read to its end.
///
/// Hands-free (`handsFree`, the `voice_conversation` experiment): one tap turns
/// voice mode on and it listens on its own. A pause after speech sends the take
/// (`TalkPauseDetector`), the answer is read, and it listens again, with no tap in
/// between. While it listens, the words heard so far show in the box
/// (`VoiceLiveWords`). A tap of the mic sends what was said at once, or, before
/// anything was said, pauses listening; nothing else does. Over
/// the answer the mic is off (the phone's speaker would hear itself): a tap of the
/// mic or Stop ends the reading and listens. The loop is in
/// VoiceModeController+HandsFree.swift.
@Observable
@MainActor
final class VoiceModeController {
    enum Phase: Equatable {
        case ready
        case listening
        case transcribing
        /// The words went out; the session has not answered yet.
        case waiting
        case speaking
    }

    let recorder: VoiceRecorder
    /// The duplex engine's speaker while the microphone stays open over the voice, else
    /// `SpeechOutput` (a duplex engine that would not start falls back to it).
    private(set) var speaker: any VoiceSpeaker
    /// The microphone open while the answer is read, so the person can talk over it
    /// (`VoiceDuplex`, the `voice_talk_over` experiment); nil when off or unavailable.
    @ObservationIgnored var duplex: VoiceDuplex?
    /// Listens on its own, sends on a pause, listens again after the answer.
    let handsFree: Bool
    /// The page is Main's session, which also answers others (VoiceModeController+Central.swift).
    var central: VoiceCentral?
    /// The session's timeline scope: where what was read aloud is noted (`ReadAloudRows`).
    @ObservationIgnored let scope: String
    /// The words of the take being recorded, shown in the box (hands-free only).
    let liveWords: VoiceLiveWords
    /// Delivers one spoken message to the session (`voice: true`). Answers false
    /// when the send did not go through.
    private let send: (String) async -> Bool
    /// Tells the server the words heard of a reading the person cut short (best effort).
    /// What was heard before a cut, and words that were not begun at all.
    let reportCut: (_ heard: String, _ unheard: String?) async -> Void
    /// How the session is asked for an answer beside its running step (VoiceModeController+Beside.swift); nil: never.
    let beside: VoiceBeside?
    /// Whether the owner shows these words as a failed message of its own (a
    /// session page's failed bubble, with Retry). Words that could not be sent
    /// and are not shown there are kept here (`unsentText`).
    private let ownerShowsUnsent: (String) -> Bool
    /// Walnut is in front of the person (the app is active).
    let isAppActive: () -> Bool

    /// Hears a take while its closing pause is waited out (hands-free only).
    let hearAhead: VoiceHearAhead

    /// The newest answer this controller knows, for Replay.
    private(set) var lastAnswer: ChatMessage?
    /// A sentence for the person when something did not work ("No speech heard").
    var notice: String?
    /// True from a voice send until the next answer arrives.
    private(set) var awaitingAnswer = false
    /// Words that were transcribed but could not be sent, kept for Send again.
    /// Only when the owner shows no copy of its own (`ownerShowsUnsent`): the ask
    /// launch has no bubble before it starts, and a session page shows none when
    /// it takes no message at all (a session that cannot be woken). Otherwise the
    /// page's failed bubble, with its own Retry, is the one copy. Nothing said is
    /// lost without a trace.
    /// Kept with the recordings, so closing voice mode or Walnut does not lose it.
    var unsentText: String? {
        didSet { if unsentText != oldValue { saveUnsent() } }
    }
    /// Words on their way that nobody else has a copy of: saved with those above until they are sent.
    @ObservationIgnored var sending: String?
    /// The owner keeps no copy of a send of its own (a session page does, in its store).
    @ObservationIgnored var savesSends = false
    /// What waited here waits in the session now (`handOver`): nothing is saved here any more.
    @ObservationIgnored var handedOver = false
    /// The draft of the box voice mode closes over: words not sent go there then, where they are seen.
    @ObservationIgnored var closesInto: String?
    /// Takes whose words wait for the link, oldest first (VoiceModeController+LostLink.swift).
    @ObservationIgnored var lostTakes: [LostTake] = []
    @ObservationIgnored var linkWait: Task<Void, Never>?
    /// Goes up when the person takes the waiting takes over: what is being heard then is not sent.
    @ObservationIgnored var lostTakesRound = 0
    @ObservationIgnored var hearsLostTakes = false
    /// How long hearing them again may keep the person from talking.
    @ObservationIgnored var lostHearingLimit: TimeInterval = 60
    /// Messages on their way to the session.
    @ObservationIgnored var sendsOut = 0
    @ObservationIgnored var link = LinkWatch.shared
    /// How long after a failure a link that never went down is tried again.
    @ObservationIgnored var linkRetryAfter: TimeInterval = 5
    /// How often the waiting takes were asked for again since the link moved.
    @ObservationIgnored var lostTriesMade = 0
    /// A sentence older than the one going out was left behind: they are told after it.
    @ObservationIgnored var olderNotSent = false
    /// Does anyone answer at all? A cheap question, before a take is asked for again.
    @ObservationIgnored var serverAnswers: () async -> Bool = { await VoiceSpeed.serverAnswers() }
    /// How long a take is heard before that is asked of its server.
    @ObservationIgnored var answerPatience: TimeInterval = 10
    /// Retry is out: nothing starts to listen under it.
    @ObservationIgnored var retrying = false
    /// `shutDown` ran.
    var isClosed: Bool { activeObserver == nil }
    /// Why the takes that wait with Retry were not sent (VoiceModeController+KeptTakes.swift).
    var keptNote: String?
    /// The reading the person cut, where it was: shown until the voice reads again, or they
    /// have said what they cut it for and talk once more.
    var stoppedReading: VoiceReading?
    @ObservationIgnored var spokeSinceStop = false
    /// Hands-free is listening on its own: off after the person paused it, or after
    /// something failed, until a tap of the mic.
    var listensOnItsOwn = false
    /// The take being recorded has heard speech (a tap then sends it, not pauses).
    var takeHeardSpeech = false
    /// Someone talks in it too softly to be sent by a pause: a tap sends it.
    var takeHeardSoftVoice = false
    /// When the page said so last. With others talking on a street it would say it all the time.
    @ObservationIgnored var softVoiceToldAt = Date.distantPast
    @ObservationIgnored var softVoiceStays: TimeInterval = 8
    @ObservationIgnored var softVoiceApart: TimeInterval = 60

    // Hands-free state (VoiceModeController+HandsFree.swift).
    @ObservationIgnored var detector = TalkPauseDetector()
    @ObservationIgnored var monitor: Task<Void, Never>?
    @ObservationIgnored var speakingFollow: Task<Void, Never>?
    @ObservationIgnored var takeStartedAt: Date?
    /// A take is being started (the session switch is async): no second start.
    @ObservationIgnored var startingTake = false
    /// An answer is about to be read (its Task has not reached the speaker yet).
    @ObservationIgnored var speakingSoon = false
    /// Counts each time what is about to be read is called off: a tap, Stop, a call, a newer reading.
    @ObservationIgnored var calledOff = 0
    /// The row whose whole text is being fetched to be read at once (`speak`).
    @ObservationIgnored var rowBeingFetched: ChatMessage?
    /// Listening stopped because Walnut went to the background; it resumes on return.
    @ObservationIgnored var pausedForAway = false

    // Going on with Walnut left (VoiceModeController+Away.swift).
    @ObservationIgnored var card: (any VoiceCard)?
    /// iOS took the microphone while it listened on its own: it goes on once it can have it again.
    var wasTaken = false
    /// They had paused the microphone when it was taken in the middle of a reading: it stays paused.
    @ObservationIgnored var takenWhilePaused = false
    /// Nobody has said anything for `quietPauseSeconds`: listening goes on, and the screen may go dark.
    var isQuiet = false
    @ObservationIgnored var troubleSaidAgainFrom = Date.distantPast
    @ObservationIgnored var toldCardIsOff = false
    /// The cards on the page that wait for the person, some maybe not said yet.
    @ObservationIgnored var waitingCards: [String] = []
    @ObservationIgnored var resignObserver: NSObjectProtocol?
    /// How long a quiet stretch after speech sends the take (the web's endSilenceMs),
    /// and how long a take with nothing said runs before the next one begins. The unit
    /// tests shorten them.
    @ObservationIgnored var pauseToSendSeconds: TimeInterval = 1.2
    @ObservationIgnored var quietPauseSeconds: TimeInterval = 60
    /// How long a tap that stopped the voice waits for words before what the session says next is read.
    @ObservationIgnored var listenFirstSeconds: TimeInterval = 6
    /// Seconds of sound before the take's start that it holds (a talk-over's pre-roll).
    @ObservationIgnored var takePreRoll: TimeInterval = 0
    /// The next take begins with words of theirs in its pre-roll.
    @ObservationIgnored var speechBeforeTake = false
    /// A take opens, or will at once for a person who talks already (`bargeIn`): nothing is read over it.
    var takeOpens: Bool { startingTake || speechBeforeTake }
    /// What the voice was saying as the next take, and this one, began over it; nil when it began
    /// otherwise, and empty when a tap stopped the voice.
    @ObservationIgnored var saidOver: String?
    @ObservationIgnored var takeSaidOver: String?
    /// A pause ended the last take, and the voice has not sounded since (`listenForMore`).
    @ObservationIgnored var mayGoOn = false
    @ObservationIgnored var goesOnWatch: Task<Void, Never>?
    /// How long after their words are heard that is watched for.
    @ObservationIgnored var goesOnWithin: TimeInterval = 4
    @ObservationIgnored var stopsOnAPhrase: () -> Bool = { ServerClientSettings.shared.isOn(StopPhrase.experiment) }
    /// The person opened this take (a tap, or talking over the voice): it may hold words
    /// the detector cannot hear, so nothing on its way gives way over it.
    @ObservationIgnored var takeFromTap = false
    /// Test seam: opens a take in place of the microphone.
    @ObservationIgnored var micOpener: (() async -> Bool)?

    // Reading as the answer is written (VoiceModeController+Streaming.swift).
    /// The newest turn read as it was written; kept after it ends, so its rows are
    /// known as read when they land.
    @ObservationIgnored var streamTurn: StreamTurn?
    @ObservationIgnored var latestLiveText = ""
    @ObservationIgnored var latestLiveTruncated = false
    /// The page's count of turn ends (`SessionConversationStore.turnEnds`).
    @ObservationIgnored var latestTurnEnds: Int?
    /// Voice mode was turned on while a turn ran: what that turn had shown is not read.
    @ObservationIgnored var midTurnAtStart = false
    /// The speaker calls of this turn, one after the other, so pieces keep their order.
    @ObservationIgnored var enqueueChain: Task<Void, Never>?
    /// The report of where the person cut in, still out: the next send waits for it.
    @ObservationIgnored var pendingCut: Task<Void, Never>?
    /// The answer a sound stopped, until its take says whether it was the person.
    @ObservationIgnored var heldAnswer: HeldAnswer?
    /// Where a tap stopped the voice, by reading: told once they say something.
    @ObservationIgnored var heldCut: (id: String, heard: String)?
    /// The answer that came during the take, not read for it.
    @ObservationIgnored var leftForTake: ChatMessage?
    /// Where the voice was in that answer when the earphones left; nil: none of it was said.
    @ObservationIgnored var leftAt: VoiceReading?
    /// The whole texts of answers whose rows are clipped, by their handle (VoiceModeController+Whole.swift).
    @ObservationIgnored var wholeAnswers: [String: String] = [:]
    @ObservationIgnored var wholeMissing: Set<String> = []
    @ObservationIgnored var wholeOnItsWay: String?
    @ObservationIgnored var wholeText = VoiceModeController.fetchWhole
    /// The turn they stopped it in, once another one began.
    @ObservationIgnored var leftTurn: StreamTurn?
    /// The earphones left while voice mode was on: nothing is read aloud (VoiceModeController+Earphones.swift).
    var notAloud = false
    /// Read aloud was tapped, and what waits is about to be read.
    @ObservationIgnored var aloudSoon = false
    @ObservationIgnored var earphones: EarphoneWatch?
    // The session answers beside its running step, and is listened to while it works (VoiceModeController+Beside.swift).
    @ObservationIgnored var besideAsk: Task<Void, Never>?
    /// It came, and waits for a sound or a line of Walnut's own to be over.
    @ObservationIgnored var besideWaits: VoiceBeside.Answer?
    /// The message whose answer beside the step was never begun: the next one covers it too.
    @ObservationIgnored var besideUnsaid: String?
    /// The one whose answer the voice was given last.
    @ObservationIgnored var besideSaid: String?
    /// Those words are about to be read (the speaker has not begun).
    @ObservationIgnored var besideSoon = false
    /// The microphone listens while the session works: its next words take the take's place.
    @ObservationIgnored var takeStandsBy = false
    /// What the session wrote first while they talked or a take was being heard, not read over them.
    @ObservationIgnored var wroteUnderTake: String?
    /// When the session last wrote or the voice last read something.
    @ObservationIgnored var lastWord = Date.distantPast
    @ObservationIgnored var listenOnceQuiet: Task<Void, Never>?
    /// How long both are silent before it listens while the session works.
    @ObservationIgnored var workQuietSeconds: TimeInterval = 2
    /// Readings whose cut was reported: a later tap reports nothing again.
    @ObservationIgnored var reportedCuts: Set<String> = []

    /// Answer rows present when voice mode was turned on: never read.
    @ObservationIgnored private var baseline: Set<String> = []
    /// Rows already read (or deliberately skipped), by id.
    @ObservationIgnored private var spokenIDs: Set<String> = []
    /// Texts of PROVISIONAL rows that were read: the canonical row that replaces
    /// one has a new id and the same words, and counts as read once. Only
    /// provisional texts, so a later answer that happens to say the same words
    /// ("Done.") is still read.
    @ObservationIgnored private var provisionalTexts: Set<String> = []
    /// When the newest candidate was first seen as a provisional row: after a
    /// grace period it is read even if the canonical row never comes.
    @ObservationIgnored private var provisionalSince: (id: String, at: Date)?
    @ObservationIgnored private var provisionalTimer: Task<Void, Never>?
    @ObservationIgnored var latestRows: [ChatMessage] = []
    @ObservationIgnored var latestStreaming = false
    /// A turn ran since the last voice send. A turn that then ends with no answer
    /// (only tool calls) must still end the wait, or the bar says "waiting" forever.
    @ObservationIgnored private var sawTurnSinceSend = false

    /// Permission and question cards already announced, by request id.
    @ObservationIgnored var announcedRequests: Set<String> = []
    /// Walnut coming back to the front (`appBecameActive`); removed by `shutDown`.
    @ObservationIgnored private var activeObserver: NSObjectProtocol?
    private let notifications: NotificationCenter

    /// Said when the session stops to ask the person something on screen.
    static let needsAnswerLine = "It needs your answer on the screen."

    /// How long a provisional row may stand in for the canonical one.
    static let provisionalGrace: TimeInterval = 4
    /// The same for this one: a test's own is short.
    @ObservationIgnored var grace = VoiceModeController.provisionalGrace

    init(
        sessionID: String,
        rows: [ChatMessage],
        awaitingAnswer: Bool = false,
        ownerShowsUnsent: @escaping (String) -> Bool = { _ in false },
        // Optional, built here: a default argument is evaluated outside the
        // main actor, where none of these can be made.
        recorder: VoiceRecorder? = nil,
        speaker: (any VoiceSpeaker)? = nil,
        handsFree: Bool = false,
        liveWords: VoiceLiveWords? = nil,
        hearAhead: VoiceHearAhead? = nil,
        isAppActive: (() -> Bool)? = nil,
        notifications: NotificationCenter = .default,
        streamingNow: Bool = false,
        duplex: VoiceDuplex? = nil,
        beside: VoiceBeside? = nil,
        reportCut: @escaping (_ heard: String, _ unheard: String?) async -> Void = { _, _ in },
        send: @escaping (String) async -> Bool
    ) {
        self.recorder = recorder ?? VoiceRecorder()
        self.speaker = duplex?.speaker ?? speaker ?? SpeechOutput.shared
        self.duplex = duplex
        self.handsFree = handsFree
        self.liveWords = liveWords ?? VoiceLiveWords()
        self.hearAhead = hearAhead ?? VoiceHearAhead()
        self.send = send
        self.reportCut = reportCut
        self.beside = beside
        self.midTurnAtStart = streamingNow
        self.ownerShowsUnsent = ownerShowsUnsent
        self.isAppActive = isAppActive ?? { UIApplication.shared.applicationState == .active }
        self.notifications = notifications
        self.awaitingAnswer = awaitingAnswer
        self.scope = TimelineScope.sanitize(sessionID)
        self.recorder.surface = Self.surface(sessionID)
        // Listening for hours sends the server nothing until someone talks.
        self.recorder.uploadsOnceSpoken = handsFree
        // Retry sends at once here, so it takes only what was said to this conversation; a take of
        // another box (a letter's, another chat's) waits with Retry in that box and the chat's.
        self.recorder.restrictRecoveryToSurface = true
        self.hearAhead.onWords = { [weak self] in 
            self?.liveWords.show($0)
            // Somebody spoke: the session is told where before the words go out.
            self?.cutHeldAnswer()
            self?.tellHeldCut()
        }
        baseline = Set(rows.filter(Self.isAnswer).map(\.id))
        lastAnswer = rows.last(where: Self.isAnswer)
        latestRows = rows
        // A kept take transcribed on the way back to the front: words said minutes ago
        // are shown with Send again, never sent on their own.
        // So are those of a take a call cut off.
        // Once voice mode closed, `shutDown` says where they go.
        let show: (String) -> Void = { [weak self] text in
            MainActor.assumeIsolated {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard let self, !trimmed.isEmpty, !self.ownerShowsUnsent(trimmed) else { return }
                self.keepUnsent(trimmed)
            }
        }
        self.recorder.leavesNoWordsToThem = true
        self.recorder.mayDrain = { [weak self] in self.map { !$0.takeOpens && !$0.retrying } ?? true }
        self.recorder.isWaitedFor = { [weak self] id in self?.lostTakes.contains { $0.id == id } ?? false }
        self.recorder.onDrainEnded = { [weak self] in self?.resumeIfQuiet() }
        self.recorder.onDrainedText = show
        self.recorder.onAutoStopText = show
        // What voice mode closed with before it could be sent.
        unsentText = self.recorder.store.unsentWords(surface: self.recorder.surface)
        // What was kept here before shows its row at once.
        self.recorder.refreshPending()
        activeObserver = notifications.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.appBecameActive() }
        }
        // Hands-free pauses for anything over Walnut. A take the person opened and closes with a tap
        // ends only when Walnut is really left: the recorder alone goes on behind other apps.
        resignObserver = notifications.addObserver(
            forName: handsFree ? UIApplication.willResignActiveNotification : UIApplication.didEnterBackgroundNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.handsFree { return self.appWillResign() }
                self.pausedForAway = true
                self.recorder.stopAsLeft()
            }
        }
    }

    var phase: Phase {
        switch recorder.state {
        case .recording: return .listening
        case .transcribing: return .transcribing
        case .idle: break
        }
        if speaker.isSpeaking { return .speaking }
        if awaitingAnswer { return .waiting }
        return .ready
    }

    // MARK: - Talking

    /// The one big button: start a take, or end it and send it. A tap while an
    /// answer is being read stops the voice first (barge-in).
    func micTapped() async {
        notice = nil
        if handsFree {
            await handsFreeMicTapped()
            return
        }
        switch recorder.state {
        case .transcribing:
            return
        case .recording:
            await finishTake()
        case .idle:
            noteCut()
            speaker.stop(handoff: true)
            guard await openMic(preRoll: 0) else {
                notice = recorder.errorMessage
                return
            }
            // Left while the microphone was opening.
            if pausedForAway { recorder.stopAsLeft() }
        }
    }

    /// Drop the take in progress.
    func cancelTake() {
        if handsFree {
            forgetLostTakes()
            discardTake()
            listensOnItsOwn = false
            return
        }
        recorder.cancel()
    }

    /// `pausesIfEmpty`: the person tapped a take the detector heard nothing in; if the
    /// engine finds no words either, the tap meant pause. `byPause`: they only stopped for a moment, and
    /// may go on.
    func finishTake(pausesIfEmpty: Bool = false, byPause: Bool = false) async {
        // Background time from Stop to the send's answer: the person may lock the
        // phone or switch apps right after tapping send. The recorder's own
        // assertion ends with the transcription, before the words go out.
        await withBackgroundTime("voice-take") {
            let stillLevel = detector.stillLevelDB, calmLevel = detector.calmLevelDB
            let takesWords = detector.stillFor != nil
            let heldASound = takeRoseOverRoom || takePreRoll >= Self.bargeInPreRoll
            let takeID = recorder.liveTakeID
            let ended = Date()
            central?.look()
            stopMonitor()
            // No more drafts: the engine is the take's own now. Its words stay shown.
            liveWords.freeze()
            let over = takeSaidOver
            takeSaidOver = nil
            let hanging = handsFree ? endWhenNobodyAnswers() : nil
            let heard = await recorder.stopAndTranscribe(ahead: handsFree ? { [hearAhead] url in
                await hearAhead.claim(takeURL: url, level: stillLevel, calmLevel: calmLevel, takesWords: takesWords)
            } : nil)
            let nobodyAnswered = await hanging?.end() ?? false
            if byPause { listenForMore() }
            guard let text = heard else {
                // The recorder kept the audio (or there was nothing to keep) and set
                // its own sentence; the notice rows show it with Retry.
                liveWords.clear()
                if recorder.lastTakeHadNoWords { noteHeard("", over: over) }
                if handsFree, !nobodyAnswered, recorder.errorMessage == nil || recorder.lastTakeHadNoWords {
                    // No words in it (a cough, a door, or a voice the engine missed): listen on,
                    // and say so beside it.
                    if recorder.lastTakeHadNoWords { noteNoWords(take: takeID, heldASound: heldASound) }
                    if !pausesIfEmpty, recorder.lastTakeHadNoWords {
                        if over?.isEmpty == false, hearWhatCameSince(over: over) { return }
                        if readWhatTheSoundStopped() { return }
                    }
                    cutHeldAnswer()
                    if pausesIfEmpty {
                        listensOnItsOwn = false
                        closeIfPaused()
                    } else {
                        listenOnAfterTheCut()
                    }
                    return
                }
                cutHeldAnswer()
                // It may hold words: nothing of the turn they stopped is read before it is heard.
                stopWholeTurn()
                if handsFree, !isClosed, nobodyAnswered || recorder.lastTakeGotNoAnswer, let takeID,
                   waitForTheLink(LostTake(id: takeID, ended: ended, paused: pausesIfEmpty, over: over)) { return }
                // The recorder's own sentence says why.
                keptNote = nil
                if handsFree { waitForTheirTap() }
                if recorder.errorMessage == nil { notice = "No speech heard. Tap the mic and try again." }
                return
            }
            liveWords.clear()
            noteHeard(text, over: over)
            cutHeldAnswer()
            if onlyAskedToStop(text, over: over) {
                listenOnAfterTheCut()
                return
            }
            guard let words = await afterLostTakes(text) else { return }
            await deliver(words, pausesIfEmpty: pausesIfEmpty)
            tellOlderNotSent()
        }
    }

    /// "Stop." alone over an answer did its work as the voice stopped: no message for the session.
    func onlyAskedToStop(_ text: String, over: String?) -> Bool {
        guard over != nil, stopsOnAPhrase(), StopPhrase.matches(text) else { return false }
        tellHeldCut()
        stopWholeTurn()
        forgetWhatItBegan()
        AppLog.info("voice-mode", "only asked the voice to stop", [:])
        return true
    }

    /// A take held nothing to send: listen on.
    private func listenOnAfterTheCut() {
        awaitNoMoreOfTheCut()
        // The words beside the step first, then what came while the take was heard.
        sayBeside()
        evaluate(now: Date())
        resumeIfQuiet()
    }

    /// An answer the person cut off while it is still written is awaited no more (words sent during it
    /// end that turn, `streamTurnSentDuring`).
    func awaitNoMoreOfTheCut() {
        if let turn = streamTurn, turn.cut || turn.cutAt != nil, !turn.over { awaitingAnswer = false }
    }

    /// The answer is there, and not read aloud: it listens.
    func awaitNoMore() { awaitingAnswer = false }

    /// A saved take the person retried from the notice rows.
    /// `waited`: said before whatever is unread now, so it ends none of that.
    func deliverRecovered(_ text: String, waited: Bool = false) async {
        await deliver(text, waited: waited)
    }

    private func deliver(_ text: String, pausesIfEmpty: Bool = false, waited: Bool = false) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            if handsFree {
                // The engine found no words in it: listen on (or stay paused, for a tap).
                if pausesIfEmpty { listensOnItsOwn = false }
                // Paused, it only closes the microphone when Walnut was left meanwhile.
                resumeIfQuiet()
                return
            }
            notice = "No speech heard. Tap the mic and try again."
            return
        }
        if !waited || !notAloud {
            tellHeldCut()
            tellWhatWaitedUnheard()
            // What they cut to say this is not read on.
            stopWholeTurn()
            forgetWhatItBegan()
        }
        hangUpBeside()
        let waitsItsTurn = isBusyElsewhere
        if savesSends { sending = trimmed }
        saveUnsent()
        awaitingAnswer = true
        sawTurnSinceSend = false
        sendsOut += 1
        defer {
            sendsOut -= 1
            listenWhenTheWorkIsQuiet()
        }
        let sent = await withBackgroundTime("voice-send") {
            await awaitPendingCut()
            streamTurnSentDuring()
            return await send(trimmed)
        }
        if !sent {
            awaitingAnswer = false
            // Not sent: listening on would talk past words that are not there.
            waitForTheirTap(said: trimmed)
            if !ownerShowsUnsent(trimmed) { keepUnsent(trimmed) }
        }
        lastWord = Date()
        // Sent to Main's new session (`sendToMain`): the one here has nothing to say of it.
        if sent, central?.sentElsewhere.isEmpty ?? true {
            askBeside(trimmed)
            if waitsItsTurn { sayGotIt(trimmed) }
        }
        sending = nil
        saveUnsent()
    }

    /// Runs `work` with background time asked of iOS, so a send started just
    /// before the person leaves Walnut can finish. iOS's expiry ends it too: a
    /// request still out then is suspended with the app, not cut by a kill.
    private func withBackgroundTime<T>(_ name: String, _ work: () async -> T) async -> T {
        let time = VoiceBackgroundTime(name)
        defer { time.end() }
        return await work()
    }

    /// Send the kept words again (the person tapped Send again).
    func retryUnsent() async {
        guard let text = unsentText else { return }
        sending = text
        unsentText = nil
        await deliver(text)
    }

    func discardUnsent() {
        unsentText = nil
    }

    // MARK: - Hearing

    /// Feed the page's current rows and turn state. Reads the newest answer when
    /// the session is idle and that answer has not been read.
    ///
    /// `turnRowsPending`: the turn has ended but the rows that hold it are not on
    /// the page yet (`SessionConversationStore.turnRowsPending`, the turn-end read
    /// is still out). The end of streaming alone does not say the turn had nothing
    /// to read: its answer may land with that read. Ending the wait then opened the
    /// mic first, the take heard the person, and the answer that landed a moment
    /// later was taken as read and never spoken ("never over a take").
    ///
    /// `turnEnds`: the page's count of turn ends, which tells a turn's end from the page
    /// pausing in the background (nil: the end of `streaming` is the turn's end).
    func observe(
        rows: [ChatMessage], streaming: Bool, turnRowsPending: Bool = false,
        liveText: String = "", liveTextTruncated: Bool = false, turnEnds: Int? = nil
    ) {
        if streaming { sawTurnSinceSend = true }
        let wasStreaming = latestStreaming
        if liveText != latestLiveText { lastWord = Date() }
        // Before an answer that comes whole.
        if streaming != wasStreaming { VoiceSpeed.learn() }
        latestRows = rows
        latestStreaming = streaming
        latestLiveText = liveText
        latestLiveTruncated = liveTextTruncated
        latestTurnEnds = turnEnds
        // While it is written, each finished sentence; when the turn ends, the rest.
        observeStream(wasStreaming: wasStreaming)
        evaluate(now: Date())
        if awaitingAnswer, !streaming, !turnRowsPending, sawTurnSinceSend, provisionalSince == nil {
            awaitingAnswer = false
        }
        // A turn that ended with nothing to read, now that its rows are in: listen again.
        resumeIfQuiet()
    }

    /// The session is waiting on the person (a permission or a question card).
    /// They may not be looking, so say it once per request; never over a take
    /// or an answer being read (hands-free says it after, `resumeIfQuiet`).
    func announceWaitingOnYou(requestIDs: [String]) async {
        waitingCards = requestIDs
        await sayWaitingCard()
        // It did not listen for them meanwhile (`listensWhileItWorks`).
        if requestIDs.isEmpty { resumeIfQuiet() }
    }

    var hasCardToSay: Bool { !Self.newRequests(waitingCards, announced: announcedRequests).isEmpty }

    func sayWaitingCard() async {
        let fresh = Self.newRequests(waitingCards, announced: announcedRequests)
        if !handsFree { announcedRequests.formUnion(waitingCards) }
        // Not while Walnut is away and nothing is read there. The card and
        // the status line are on the page when the person is back.
        guard let first = fresh.first, isPresent, !notAloud, !speaker.isSpeaking, !takeOpens else { return }
        // A hands-free take nobody spoke into yet gives way; one with words does not.
        if handsFree, recorder.state == .recording, !takeMayHoldWords { yieldTake(reason: "gave way to a card") }
        guard recorder.state == .idle else { return }
        announcedRequests.formUnion(waitingCards)
        speakingSoon = true
        stoppedReading = nil
        await say(Self.needsAnswerLine, language: "en-US", id: "needs-answer-\(first)")
        followSpeaking()
    }

    nonisolated static func newRequests(_ ids: [String], announced: Set<String>) -> [String] {
        ids.filter { !announced.contains($0) }
    }

    /// Stop the voice (the person tapped Stop).
    func stopSpeaking() {
        hangUpBeside()
        let cutTheTurn = noteCut()
        speakingSoon = false
        calledOff += 1
        // Hands-free listens right after: the recorder takes the session, so the
        // speaker must not switch it off under the new take.
        speaker.stop(handoff: handsFree)
        guard handsFree, recorder.state == .idle else { return }
        // The person stopped the answer being written to say something: no more of it
        // is awaited, so it listens now, as a tap of the mic would.
        if cutTheTurn { awaitingAnswer = false }
        listenNow()
    }

    /// Walnut is back in front of the person: an answer that became due while it
    /// was away is read now. Also when nothing on the page changes on return (the
    /// provisional row's grace ran out while away, and its canonical row is late).
    func appBecameActive() {
        evaluate(now: Date())
        cameBack()
        if pausedForAway {
            pausedForAway = false
            resumeIfQuiet()
        }
    }

    /// Read the newest answer again, or for the first time if it arrived while
    /// the person was recording.
    func replay() async {
        // It asks for the voice too: what is unread first.
        if notAloud {
            await readAloud(why: "replay")
            guard !speaker.isSpeaking, !speakingSoon else { return }
        }
        guard let answer = lastAnswer, !takeOpens else { return }
        wholeMissing.removeAll()
        await speak(answer)
    }

    /// Voice mode is closing: silence, and no take left running.
    func shutDown() {
        provisionalTimer?.cancel()
        forgetLostTakes()
        if hearsLostTakes {
            // Whoever hears them now holds the words and says where they go: not in two places.
            sending = nil
            saveUnsent()
        }
        // Kept with Retry in the chat's box, unless hands-free heard nothing at all in it (a tap that
        // opened it says nothing of that).
        if handsFree {
            takeFromTap = false
            yieldTake(reason: "voice mode closed")
        }
        stopMonitor()
        speakingFollow?.cancel()
        hangUpBeside()
        listenOnceQuiet?.cancel()
        listensOnItsOwn = false
        forgetTakeWords()
        if let activeObserver {
            notifications.removeObserver(activeObserver)
            self.activeObserver = nil
        }
        if let resignObserver {
            notifications.removeObserver(resignObserver)
            self.resignObserver = nil
        }
        earphones = nil
        cutHeldAnswer()
        noteCut()
        enqueueChain?.cancel()
        speaker.stop(handoff: false)
        duplex?.stop()
        endCentral()
        endCard()
        if recorder.state == .recording { recorder.preserveAndStop(reason: "view-dismissed") }
        if closesInto != nil, let words = unsentText {
            unsentText = nil
            keepUnsent(words)
        }
        // Words of a take still being heard come after this controller is gone.
        let store = recorder.store, surface = recorder.surface, box = closesInto
        let keep: (String) -> Void = { text in
            MainActor.assumeIsolated {
                let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !words.isEmpty else { return }
                if let box { Self.addToDraft(words, key: box) } else { store.addUnsentWords(words, surface: surface) }
            }
        }
        recorder.onDrainedText = keep
        recorder.onAutoStopText = keep
    }

    func evaluate(now: Date) {
        // The rest of a turn that ended while Walnut was away or a take was opening.
        readPendingStreamEnd()
        // What a turn still being written showed while a take was opening or Walnut was
        // away waits for this: read it now.
        readWaitingStream()
        let decision = Self.nextToSpeak(
            rows: latestRows, streaming: latestStreaming, baseline: baseline,
            spokenIDs: spokenIDs, provisionalTexts: provisionalTexts,
            provisionalSince: provisionalSince, now: now, grace: grace
        )
        if case .speak(let row) = decision, waitsForItsWhole(row) { return }
        // A turn counted as being written whose rows came in: it ended while the
        // page was away. The rest is read from its rows.
        switch decision {
        case .speak, .replacesReadProvisional: finishStreamTurnFromRows()
        case .nothing, .waitForCanonical: break
        }
        // The turn was read as it was written: its rows (provisional, then canonical)
        // are taken as read when they land, never read again. Another turn's are read.
        switch decision {
        case .nothing: break
        case .waitForCanonical(let id):
            if let row = latestRows.first(where: { $0.id == id }), streamTurnClaims(row) {
                provisionalSince = nil
                spokenIDs.insert(id)
                provisionalTexts.insert(Self.textKey(row.text))
                return
            }
        case .replacesReadProvisional(let row), .speak(let row):
            if streamTurnClaims(row) {
                provisionalSince = nil
                spokenIDs.insert(row.id)
                lastAnswer = row
                return
            }
        }
        switch decision {
        case .nothing:
            provisionalSince = nil
        case .replacesReadProvisional(let row):
            provisionalSince = nil
            spokenIDs.insert(row.id)
            provisionalTexts.remove(Self.textKey(row.text))
            lastAnswer = row
            if let left = leftForTake, Self.textKey(left.text) == Self.textKey(row.text) { leftForTake = row }
        case .waitForCanonical(let id):
            if provisionalSince?.id != id {
                provisionalSince = (id, now)
                provisionalTimer?.cancel()
                provisionalTimer = Task { [weak self] in
                    guard let self else { return }
                    let grace = self.latestRows.first { $0.id == id }.map { Self.wait(for: $0, grace: self.grace) } ?? self.grace
                    try? await Task.sleep(for: .seconds(grace + 0.2))
                    guard !Task.isCancelled else { return }
                    self.evaluate(now: Date())
                }
            }
        case .speak(let row):
            // Away (the phone locked, another app in front): nothing new starts
            // speaking. The answer is not taken yet, so `appBecameActive` (or the
            // rows the page reads on return) reads it then. Before this, the
            // provisional row's grace timer could fire away from the page and read
            // a new answer in the background (App Store gate r9, LOW 2).
            guard isPresent else { return }
            // A take is opening: decided once it is open (`startTake` asks again).
            guard !takeOpens else { return }
            // After the words beside the step (`followSpeaking` asks again).
            guard !saysBeside else { return }
            provisionalSince = nil
            spokenIDs.insert(row.id)
            if Self.isProvisional(row) { provisionalTexts.insert(Self.textKey(row.text)) }
            lastAnswer = row
            awaitingAnswer = false
            // A hands-free take nobody spoke into yet gives way to the answer.
            if handsFree, !notAloud, recorder.state == .recording, !takeMayHoldWords { yieldTake(reason: "gave way to an answer") }
            // Never over a take: the person is talking. Replay reads it later.
            guard recorder.state == .idle, !notAloud else {
                leave(row)
                // Not read aloud, and nothing listened while it was awaited.
                resumeIfQuiet()
                return
            }
            speakingSoon = true
            Task { await self.speak(row) }
        }
    }

    /// Not read now: the newest one that waits.
    func leave(_ row: ChatMessage, at reading: VoiceReading? = nil) {
        leftForTake = row
        leftAt = reading
        leftTurn = nil
    }

    /// `reading`: where the voice was in it when the earphones left; it goes on from that sentence.
    func speak(_ row: ChatMessage, goingOn reading: VoiceReading? = nil) async {
        speakingSoon = true
        calledOff += 1
        // Left Walnut as it was about to be read: read on return, as any new answer.
        if !isPresent, row.id == lastAnswer?.id, takeAsUnread(row) {
            // Also closes an open mic (`followSpeaking`).
            followSpeaking()
            return
        }
        guard !notAloud else {
            leave(row, at: reading)
            followSpeaking()
            return
        }
        // What the screen shows: never the agent-ack line or an Org chat's tasks line.
        var text = known(row)
        if reading == nil {
            // Newer than what waited.
            (leftForTake, leftAt, leftTurn) = (nil, nil, nil)
            if streamTurn?.over == true { forgetHeldTurn() }
            if needsWhole(row) {
                if handsFree, recorder.state == .recording { yieldTake(reason: "gave way to a reading") }
                speakingFollow?.cancel()
                rowBeingFetched = row
                let before = calledOff
                text = await whole(row)
                // They tapped, or the earphones left or a call came (`keepTheRest` left it).
                if rowBeingFetched?.id == row.id { rowBeingFetched = nil }
                guard before == calledOff, !isClosed else { return }
                speakingSoon = true
            }
        }
        guard let prepared = SpokenText.prepare(TimelineTurnMarker.strip(text, listHidden: ServerClientSettings.shared.listHidden)) else {
            speakingSoon = false
            resumeIfQuiet()
            return
        }
        if handsFree, recorder.state == .recording { yieldTake(reason: "gave way to a reading") }
        stoppedReading = nil
        dropHeldCut()
        let id = reading?.id ?? row.id
        if let reading {
            if duplex?.speaker.readOn(id: id, from: reading.sentenceStart) != true {
                let rest = (reading.text as NSString).substring(from: reading.sentenceStart)
                await speaker.speak(rest, language: prepared.language, id: id)
            }
        } else {
            ReadAloudRows.shared.note(prepared.text, in: scope)
            await speaker.speak(prepared.text, language: prepared.language, id: id)
        }
        // The earphones left before its first word.
        if notAloud, leftForTake == nil, speaker.reading?.id != id { leave(row, at: reading) }
        followSpeaking()
    }

    /// Taken as read, but not one word of it was said: `evaluate` finds it again.
    @discardableResult
    func takeAsUnread(_ row: ChatMessage) -> Bool {
        provisionalTexts.remove(Self.textKey(row.text))
        return spokenIDs.remove(row.id) != nil
    }

    /// The duplex engine would not start: read with `replacement` from now on.
    func replaceSpeaker(with replacement: any VoiceSpeaker) {
        speaker.stop(handoff: false)
        speaker = replacement
    }
}
