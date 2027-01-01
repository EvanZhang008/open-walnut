import AVFoundation
import Observation
import os

/// Seam over the live capture object so the retry/persistence state machine is
/// unit-testable without a microphone (tests inject a fake; production uses
/// AVAudioRecorder).
protocol AudioCapture: AnyObject {
    var currentTime: TimeInterval { get }
    func stop()
}

extension AVAudioRecorder: AudioCapture {}

/// A capture that reports its own loudness (the DEBUG file replay Talk to
/// Walnut's tests drive, and a silent run's take). A real take reads the
/// recorder's meters instead.
protocol AudioLevelSource: AnyObject {
    /// dBFS: -160 is silence, 0 the loudest.
    var level: Float { get }
}

/// Voice-input recorder: mic → CAF (signed 16-bit PCM, 16kHz mono) → server transcription.
/// The server routes to the best engine (Mac whisper via bridge when
/// reachable, OpenAI Whisper as the cloud fallback) — the phone just uploads.
/// NSObject base is required for AVAudioRecorderDelegate conformance below.
///
/// Resilience contract (field incident 2026-08-09 — a long dictation vanished
/// when the phone auto-locked mid-take):
///  - NO duration cap. Recording continues across screen lock / background
///    (UIBackgroundModes: audio keeps the process + mic alive).
///  - Audio records straight into a persistent store (Application Support via
///    `VoiceRecordingStore`). Both audio and recognized words are retained in
///    history; only an explicit user cancel or discard deletes them.
///  - Every failure path (upload error, interruption, view dismissal, app
///    suspension mid-upload, crash) PRESERVES the file; the composer surfaces
///    a "saved recording — retry" affordance driven by `pendingCount`.
@Observable
@MainActor
final class VoiceRecorder: NSObject {
    enum State: Equatable {
        case idle
        case recording
        case transcribing
    }

    /// Which input the recorder binds to. `.automatic` = system routing
    /// (AirPods / headset mic when connected); `.builtInMic` = always the
    /// phone's own mic, even with a headset on. Persisted in UserDefaults,
    /// surfaced in Settings.
    enum MicRoute: String, CaseIterable {
        case automatic
        case builtInMic
    }

    static let micRouteKey = "walnut.voice.micRoute"

    /// Signed 16-bit PCM in CAF remains readable when capture ends in a crash.
    nonisolated static var captureSettings: [String: Any] {
        [
            AVFormatIDKey: Int(kAudioFormatLinearPCM),
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
        ]
    }

    /// The sentence for a denied microphone. Named, so a notice can offer the
    /// Settings button beside exactly this one.
    nonisolated static let microphoneDeniedMessage = "Microphone access denied. Enable it in Settings."

    /// How this recorder ends a sentence about takes it KEPT for a retry, and one
    /// about takes it GAVE UP on. The notices show such a sentence as one notice
    /// with those takes' row (`VoiceNoticeCopy`), and discarding the takes takes
    /// the sentence with them: once the recordings are gone it is false (build 84
    /// gate, P1). Any other sentence (a denied microphone) is not about a take.
    nonisolated static let keptTakeEndings = [" Recording saved.", " Saved for retry.", " Recording kept.", " Recordings kept."]
    nonisolated static let givenUpTakeEndings = [
        " Discard it or keep it for later.", " Discard it.", " Discard to clear it.", " Discard to clear them.",
    ]

    nonisolated static func isAboutKeptTakes(_ message: String) -> Bool {
        keptTakeEndings.contains { message.hasSuffix($0) }
    }

    nonisolated static func isAboutGivenUpTakes(_ message: String) -> Bool {
        givenUpTakeEndings.contains { message.hasSuffix($0) }
    }

    /// Minimum gap between AUTOMATIC drains (`drainPending`). Long enough to
    /// swallow a connectivity flap, short enough that a real reconnect after a
    /// failed attempt is retried within seconds. Manual Retry ignores it.
    static let autoDrainCooldown: TimeInterval = 15

    static var micRoute: MicRoute {
        MicRoute(rawValue: AppPrefs.defaults.string(forKey: micRouteKey) ?? "") ?? .automatic
    }

    private(set) var state: State = .idle
    private(set) var elapsed: TimeInterval = 0
    var errorMessage: String?
    /// Recordings preserved on disk that still have honest retries left (failed
    /// upload, interruption, crash) — the composer shows a retry affordance when
    /// > 0, and the auto-drain works exactly this set.
    private(set) var pendingCount = 0
    /// Recordings the engine has answered on and cannot transcribe
    /// (`VoiceRetryPlan.isTerminal`). Counted SEPARATELY from `pendingCount`
    /// because they need different words and a different button: calling them
    /// "pending" is the permanent banner (2026-08-30), and offering Retry is
    /// offering a button that provably cannot change the answer. The audio is
    /// still on disk — only the user deletes it.
    private(set) var failedCount = 0
    /// How often a count fell: a row its X hid at some count is shown again when that count comes
    /// back with another take.
    private(set) var pendingDrops = 0
    private(set) var failedDrops = 0
    /// Of those, how many were retired by the ATTEMPT CEILING rather than by a
    /// verdict on the audio. Nothing ever judged these, so the retired row keeps
    /// a secondary Retry for them — see `VoiceRetryPlan.retryStillPlausible`.
    private(set) var recoverableFailedCount = 0

    private var capture: (any AudioCapture)?
    private var tickTask: Task<Void, Never>?
    private var fileURL: URL?
    /// Store id of the live take (basename of `fileURL`).
    private var recordingID: String?
    /// In-flight transcription upload; kept referenceable so tests and
    /// diagnostics can see it. Never cancelled by lifecycle anymore — a dying
    /// upload's catch path preserves the audio instead.
    @ObservationIgnored private var transcriptionTask: Task<VoiceTranscriptionResult, Error>?
    /// Sends waiting for the transcription in flight (`finishForSend`).
    @ObservationIgnored private var settleWaiters: [CheckedContinuation<SendFinish, Never>] = []
    /// Sends the take while it is recorded, so the server can transcribe as it
    /// goes (`VoiceLiveUploader`). Never touches the take itself.
    @ObservationIgnored private lazy var live = VoiceLiveUploader()
    /// Lazy (audit OBS-5): this recorder is a `@State` default value in
    /// ComposerBar, whose initial-value expression runs on EVERY struct init
    /// — SwiftUI keeps only the first instance, but each throwaway used to
    /// allocate a full WalnutAPI (fresh URLSession) at body-eval rate.
    /// Everything with real cost is deferred to first actual use.
    @ObservationIgnored private lazy var api = WalnutAPI()
    /// Durable audio home. `.shared` in production; tests inject a temp dir.
    @ObservationIgnored let store: VoiceRecordingStore
    /// Permission and session activation yield before capture starts. Admit one
    /// start across that interval, not only once state has become recording.
    @ObservationIgnored private var starting = false
    var canStart: Bool { state == .idle && !starting }
    /// Test seam — replaces the network upload so the persistence/retry state
    /// machine runs without a server. nil in production.
    @ObservationIgnored var uploadOverride: ((Data) async throws -> String)?
    #if DEBUG
    @ObservationIgnored var _testTranscriptionOverride: ((URL, VoiceRecordingStore.Recording) async throws -> VoiceTranscriptionResult)?
    #endif
    /// WHICH COMPOSER owns this recorder (`ComposerSurfaceID.raw`, or the draft
    /// key when the composer declares no surface). Set by the composer on appear.
    ///
    /// Every take this recorder starts is stamped with it, and an AUTOMATIC drain
    /// only ever touches takes carrying this same stamp. Without that, the global
    /// store plus one recorder per composer meant a session composer (whose
    /// `disabled` flips at every turn boundary) would transcribe a take spoken
    /// into the Personal AI chat and drop the text into the session's draft, with
    /// no user action at all.
    @ObservationIgnored var surface: String = ""
    /// A plain field offers only its own saved takes. The chat keeps the global
    /// recovery tray for older or orphaned recordings.
    @ObservationIgnored var restrictRecoveryToSurface = false
    /// Voice mode: a take the engine found no words in waits for the person's own Retry. The second
    /// such answer retires a take for good, and an automatic drain must not spend it.
    @ObservationIgnored var leavesNoWordsToThem = false
    /// Asked before an automatic drain takes the recorder: not while its owner opens the microphone.
    @ObservationIgnored var mayDrain: (() -> Bool)?
    /// Takes the owner hears again itself (voice mode's, that wait for the link): no automatic drain
    /// takes them, or their words would come twice.
    @ObservationIgnored var isWaitedFor: ((_ id: String) -> Bool)?
    /// An automatic drain came to its end, with words or without.
    @ObservationIgnored var onDrainEnded: (() -> Void)?

    /// Does this recorder adopt takes with NO origin stamp? Exactly one composer
    /// may say yes: the one that serves the Home-screen voice quick action (the
    /// chat composer). Unstamped takes come from builds before the stamp existed,
    /// and the quick action's own surface is where they were most likely spoken.
    @ObservationIgnored var ownsOrphanTakes = false

    /// The surface of Talk to Walnut (the Action Button shortcut). Its takes are
    /// shown and retried only on its own list of unsent words (`TalkOutbox`):
    /// a composer's saved-recording row never offers them, so one take is never
    /// offered for a resend in two places.
    nonisolated static let talkSurface = "talk-to-walnut"

    /// The store id of the take recording now, nil while none is.
    var liveTakeID: String? { state == .recording ? recordingID : nil }
    /// The file the live take is being written to (voice mode drafts its words from it).
    var liveTakeURL: URL? { state == .recording ? fileURL : nil }

    /// Stable per-instance identity for the store's drain gate, so a claim can be
    /// released by its owner and only by its owner.
    @ObservationIgnored private let drainOwnerID = UUID().uuidString
    /// Notification tokens (interruption / media-services reset). Written on
    /// the MainActor in start(), read in deinit — hence nonisolated(unsafe).
    @ObservationIgnored nonisolated(unsafe) private var noteTokens: [NSObjectProtocol] = []

    #if DEBUG
    /// Instance counter for ComposerFreezeTests: throwaway @State default
    /// values must stay CHEAP (no URLSession, no side effects beyond this).
    static let initCount = OSAllocatedUnfairLock(initialState: 0)
    #endif

    init(store: VoiceRecordingStore = .shared) {
        self.store = store
        super.init()
        #if DEBUG
        Self.initCount.withLock { $0 += 1 }
        #endif
    }

    deinit {
        for token in noteTokens { NotificationCenter.default.removeObserver(token) }
    }

    /// Registration deferred to first start() (audit OBS-5): registering in
    /// init meant every throwaway @State instance mutated the hub's
    /// participant array. Lifecycle only matters once a recording/upload can
    /// exist, which is only after start(). Idempotent (hub dedups).
    private func ensureRegistered() {
        LifecycleHub.shared.register(self)
    }

    // MARK: - Recording

    /// Ask permission and start capturing. Returns false when the mic is
    /// unavailable (permission denied / session failure) — the caller shows
    /// `errorMessage`. NO duration limit: the take runs until the user stops
    /// it (or an interruption forces a graceful, preserving stop).
    func start(itself: Bool = false) async -> Bool {
        guard canStart else { return false }
        starting = true
        openedItself = itself
        leftStart = false
        defer { starting = false }
        ensureRegistered()
        ensureObservers()
        errorMessage = nil
        VoiceHistoryDetailModel.stopPlaying()
        // Asked first in a silent run too: the permission is TCC only and opens no audio
        // hardware, so a denied microphone reads the same as on a phone. A take whose words a test
        // gave asks nobody: there is nothing to listen to.
        #if DEBUG && targetEnvironment(simulator)
        let granted = if hasUITestWords { true } else { await Self.requestPermission() }
        #else
        let granted = await Self.requestPermission()
        #endif
        guard granted else {
            errorMessage = Self.microphoneDeniedMessage
            return false
        }
        guard !leftStart else { return false }
        endsTheOther()
        // Where a test or an agent runs the app nothing opens the microphone or the audio
        // session: the Simulator runs even a record-only take through the Mac's own audio
        // device, output included. The take is silent and goes the same way.
        if AudioSilence.isOn { return beginSilentTake() }
        do {
            try await activateSession()
        } catch let failure as VoiceSessionActivationFailure {
            // Classified path: the error message is a sentence the reader can
            // act on, and the log names the branch so a failure is greppable
            // by `reason` instead of by raw OSStatus.
            errorMessage = failure.diagnosis.message
            var meta = Self.diagnosticMeta(failure.underlying, stage: "session-activate")
            meta["reason"] = failure.diagnosis.reason
            meta["attempts"] = String(failure.attempts)
            meta["failedCall"] = failure.stage
            meta["retryable"] = failure.diagnosis.retryable ? "true" : "false"
            AppLog.error("voice", "record start failed", meta)
            return false
        } catch {
            errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            AppLog.error("voice", "record start failed", Self.diagnosticMeta(error, stage: "session-activate"))
            return false
        }
        guard !leftStart else {
            deactivateSessionOffMain()
            return false
        }
        // One that started while this one waited for the microphone.
        endsTheOther()
        do {
            // Persistent home (Application Support), NOT tmp/ — iOS purges
            // tmp/ and a purge mid-take was one of the ways audio could die.
            let id = UUID().uuidString
            let url = store.newRecordingURL(id: id)
            // Persist the manifest BEFORE capture. A failed sidecar write must
            // not leave a success-looking recorder running without metadata.
            try store.preserveOrThrow(id: id, reason: "recording", surface: originStamp)
            let rec = try AVAudioRecorder(url: url, settings: Self.captureSettings)
            rec.delegate = self
            // Meters cost nothing measurable and let Talk to Walnut hear a pause.
            rec.isMeteringEnabled = true
            guard rec.record() else {
                store.preserve(id: id, reason: "start-failed")
                errorMessage = "Could not start recording"
                deactivateSessionOffMain()
                return false
            }
            beganTake(capture: rec, url: url, id: id)
            return true
        } catch {
            errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            AppLog.error("voice", "record start failed", Self.diagnosticMeta(error, stage: "recorder-init"))
            return false
        }
    }

    /// A take on the duplex engine (`VoiceDuplex`: voice mode with the microphone open over
    /// the voice), written from `preRoll` seconds before now so a person who talked over the
    /// voice keeps their first word. The duplex engine owns the audio session: this take
    /// switches nothing on or off.
    func start(on duplex: VoiceDuplex, preRoll: TimeInterval) async -> Bool {
        guard canStart else { return false }
        starting = true
        defer { starting = false }
        ensureRegistered()
        ensureObservers()
        errorMessage = nil
        VoiceHistoryDetailModel.stopPlaying()
        // A stand-in opens no microphone: nothing to ask for, and its sound is recorded.
        if !duplex.isStandIn {
            guard await Self.requestPermission() else {
                errorMessage = Self.microphoneDeniedMessage
                return false
            }
            if AudioSilence.isOn { return beginSilentTake() }
        }
        let id = UUID().uuidString
        let url = store.newRecordingURL(id: id)
        do {
            try store.preserveOrThrow(id: id, reason: "recording", surface: originStamp)
        } catch {
            errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            AppLog.error("voice", "record start failed", Self.diagnosticMeta(error, stage: "duplex-take"))
            return false
        }
        guard let capture = duplex.beginTake(url: url, preRoll: preRoll) else {
            store.preserve(id: id, reason: "start-failed")
            errorMessage = "Could not start recording"
            return false
        }
        beganTake(capture: capture, url: url, id: id)
        return true
    }

    /// A take is recording: the one place a real take and a silent one both enter.
    /// The one that records from the phone's own mic: another box that starts ends its take first (`start`), or turning
    /// the microphone on for the second would cut the first off.
    private static weak var recording: VoiceRecorder?
    /// The box left while its take was only starting (the microphone's permission, another app's audio).
    @ObservationIgnored private var leftStart = false
    func leavesStart() { if starting { leftStart = true } }
    /// The words of the other land in its own box, as after a call.
    private func endsTheOther() {
        if let other = Self.recording, other !== self { other.handleInterruptionBegan(kind: "another-box") }
    }

    private func beganTake(capture: any AudioCapture, url: URL, id: String) {
        if !(capture is DuplexCapture) { Self.recording = self }
        self.capture = capture
        fileURL = url
        recordingID = id
        elapsed = 0
        wasSaid = false
        state = .recording
        startTicker()
        if uploadsOnceSpoken || openedItself { return }
        startLiveUpload(url: url, id: id)
        WalnutAPI.wakeVoiceEngine()
    }

    /// Hands-free voice mode listens on for as long as it is on: a take goes to the server while it is
    /// recorded only once someone talks in it (`speechBegan`), or an hour of quiet would send 115 MB.
    @ObservationIgnored var uploadsOnceSpoken = false

    func speechBegan() {
        guard uploadsOnceSpoken || openedItself, state == .recording, !live.isRunning, let fileURL, let recordingID else { return }
        startLiveUpload(url: fileURL, id: recordingID)
    }

    /// The take a silent run records (`AudioSilence`): the real manifest, store, ticker,
    /// live upload, stop, retry and Send, over a silent file written without any audio
    /// hardware (`SilentVoiceCapture`).
    private func beginSilentTake() -> Bool {
        #if DEBUG && targetEnvironment(simulator)
        if debugDictationDenied {
            errorMessage = Self.microphoneDeniedMessage
            return false
        }
        prepareSilentUITestTranscription()
        #endif
        let id = UUID().uuidString
        let url = store.newRecordingURL(id: id)
        do {
            try store.preserveOrThrow(id: id, reason: "recording", surface: originStamp)
        } catch {
            errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            AppLog.error("voice", "record start failed", Self.diagnosticMeta(error, stage: "silent-take"))
            return false
        }
        guard let capture = SilentVoiceCapture(url: url) else {
            store.preserve(id: id, reason: "start-failed")
            errorMessage = "Could not start recording"
            return false
        }
        beganTake(capture: capture, url: url, id: id)
        AppLog.info("voice", "silent take began", ["surface": surface])
        return true
    }

    /// Activates the shared AVAudioSession for recording. Deactivating first
    /// clears any half-configured prior state (mirrors `stopCapture()`'s
    /// teardown) before re-activating — cheap insurance against "already
    /// active with a different category" conflicts on a real device.
    ///
    /// The -50 (paramErr) minefield, learned the hard way on real devices
    /// (the simulator enforces none of this, so it always "worked" there):
    ///  - `.spokenAudio` is a playback-oriented mode; pairing it with the
    ///    record-only `.record` category is an invalid combination.
    ///  - `.notifyOthersOnDeactivation` is legal ONLY when deactivating;
    ///    passing it to `setActive(true)` is itself a -50.
    /// So: mode `.default`, and a bare `setActive(true)`.
    ///
    /// Retry shape, reworked after the 2026-08-18 field failure (build 45): two
    /// mic presses a second apart both died on OSStatus 561017449 = `'!pri'`
    /// `insufficientPriority`, i.e. another app (Phone/FaceTime/CarPlay) owned
    /// the audio category. Two things were wrong.
    ///
    /// 1. The old cadence only slept after the FIRST failure, then fired the
    ///    remaining attempts back to back — all three activations inside
    ///    ~150ms, which is no retry at all against real audio arbitration.
    ///    Now every failed attempt waits (`VoiceSessionDiagnosis.backoffMs`),
    ///    and only for codes where waiting can actually help.
    /// 2. Whatever the code, the user got the raw OSStatus. Now the classifier
    ///    owns the sentence, so contention reads as "another app is using
    ///    audio (a call?)" instead of "NSOSStatusErrorDomain 561017449".
    ///
    /// Deliberately NOT changed: the category stays `.record` + `.default` with
    /// `.allowBluetoothHFP`. Reaching for `.duckOthers`/`.mixWithOthers` to
    /// dodge the rejection is not an option — the SDK header
    /// (AVAudioSessionTypes.h) states both are valid ONLY with
    /// `.playAndRecord`, `.playback`, and `.multiRoute`, and that for other
    /// categories they default off and "cannot be changed". Passing either
    /// alongside `.record` would trade a truthful `'!pri'` for a `-50`
    /// paramErr, i.e. break every recording to soften one failure mode. And
    /// `'!pri'` is arbitration by a higher-priority app; mixability is not the
    /// lever that wins it. See the -50 minefield note above.
    private func activateSession() async throws {
        // A take that just ended, or voice mode's speaker, may still be switching
        // the session off (see `AudioSessionHandoff`): let it finish, or it would
        // switch off the session this take is about to use.
        // A silent run (`AudioSilence`) switches nothing on; Talk's replayed takes come here too.
        if AudioSilence.isOn { return }
        await AudioSessionHandoff.settle()
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        let wantBuiltIn = Self.micRoute == .builtInMic
        var lastFailure: VoiceSessionActivationFailure?
        // `bare` starts false and latches true when a diagnosis says our own
        // option combo was rejected — the one case where repeating the same
        // request is pointless but a simpler one may work.
        var bare = wantBuiltIn
        for attempt in 0..<VoiceSessionDiagnosis.maxAttempts {
            var stage = "set-category"
            do {
                if bare {
                    // Built-in-mic route (or a rejected option combo): omit
                    // .allowBluetoothHFP so AirPods / BT headsets never become
                    // eligible inputs at all — the category shape alone
                    // excludes them (wired headsets are handled by
                    // setPreferredInput below).
                    try session.setCategory(.record, mode: .default)
                } else {
                    try session.setCategory(.record, mode: .default, options: .allowBluetoothHFP)
                }
                stage = "set-active"
                try session.setActive(true)
                if wantBuiltIn {
                    // Pin the built-in mic even when a wired headset is
                    // plugged in. Best-effort: an unavailable port (should
                    // never happen — every iPhone has one) must not kill the
                    // recording, so failures just log.
                    if let builtIn = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
                        do { try session.setPreferredInput(builtIn) } catch {
                            AppLog.error("voice", "setPreferredInput failed", Self.diagnosticMeta(error, stage: "prefer-builtin"))
                        }
                    }
                }
                // A field report then says which category the phone switched on.
                AppLog.info("voice", "session active", [
                    "category": session.category.rawValue, "attempts": String(attempt + 1),
                ])
                if attempt > 0 {
                    // Prove the retry earned its keep — otherwise a recovered
                    // activation is indistinguishable from a clean one.
                    AppLog.info("voice", "session activated after retry", [
                        "attempts": String(attempt + 1),
                        "lastReason": lastFailure?.diagnosis.reason ?? "unknown",
                    ])
                }
                return
            } catch let error as NSError {
                let diagnosis = VoiceSessionDiagnosis.classify(error)
                lastFailure = VoiceSessionActivationFailure(
                    underlying: error, diagnosis: diagnosis,
                    attempts: attempt + 1, stage: stage
                )
                // A config rejection is worth one more attempt ONLY if it can
                // actually change the request. Already bare and still rejected
                // means there is nothing simpler left to try.
                let canSimplify = diagnosis.tryBareConfig && !bare
                if diagnosis.tryBareConfig { bare = true }
                // Give up early when waiting provably cannot help (no mic
                // hardware, our own illegal options): the user should get the
                // real answer now, not after 800ms of theatre. `canSimplify`
                // still buys one more immediate attempt with a simpler shape.
                guard diagnosis.retryable || canSimplify else { break }
                guard let waitMs = VoiceSessionDiagnosis.backoff(afterAttempt: attempt) else { break }
                // A pure config rejection needs a different request, not time.
                if diagnosis.retryable {
                    AppLog.warn("voice", "session activate retrying", [
                        "reason": diagnosis.reason,
                        "attempt": String(attempt + 1),
                        "waitMs": String(waitMs),
                        "fourCC": VoiceSessionDiagnosis.fourCC(error.code) ?? "n/a",
                    ])
                    try? await Task.sleep(for: .milliseconds(waitMs))
                }
            }
        }
        if let lastFailure { throw lastFailure }
        // Unreachable in practice (the loop always records a failure before
        // exiting), but a silent success-shaped return would be worse.
        let fallback = NSError(domain: NSOSStatusErrorDomain, code: 0)
        throw VoiceSessionActivationFailure(
            underlying: fallback, diagnosis: .classify(fallback),
            attempts: VoiceSessionDiagnosis.maxAttempts, stage: "set-active"
        )
    }

    /// Stop and upload for transcription. Returns the recognized text, or nil
    /// on failure (with `errorMessage` set). Success saves text before returning
    /// and retains audio. Failures remain recoverable via `retryPending()`.
    /// The last `stopAndTranscribe` reached the engine and it heard no words in the
    /// take (a cough, a door): the take is kept like any other, and hands-free voice
    /// mode listens on instead of pausing on it.
    private(set) var lastTakeHadNoWords = false

    /// The last take asked about was heard by nobody: the link was down or died under it, or the server that
    /// answered had no Mac to ask. A refusal, or a server with no voice engine, is not this: waiting changes nothing.
    private(set) var lastTakeGotNoAnswer = false
    /// Takes sent to be heard so far: a retry that asked for none (another box is uploading) adds none.
    private(set) var asks = 0
    /// The take being asked for waits for its Mac: no answer is not counted against it.
    private var asksForWaiting = false
    private static let hearingWaitCodes: Set<String> = ["stt_pending", "bridge_unavailable"]

    /// `ahead`: what was heard of the take already (`VoiceHearAhead`), asked once its file is
    /// complete; nil from it and the take is transcribed whole.
    func stopAndTranscribe(ahead: ((URL) async -> VoiceHearAhead.Found?)? = nil) async -> String? {
        guard state == .recording, let url = fileURL, let id = recordingID else { return nil }
        lastTakeHadNoWords = false
        lastTakeGotNoAnswer = false
        stopCapture()
        state = .transcribing
        var words: String?
        defer {
            state = .idle
            fileURL = nil
            recordingID = nil
            refreshPending()
            tellOtherBoxes()
            VoiceHistorySync.shared.kick()
            settle(words.map(SendFinish.landed) ?? .failed)
        }
        // Saved with the recording first, as `transcribeOne` does; its upload follows by itself.
        let found = await ahead?(url)
        if case .words(let text) = found, (try? store.saveTranscription(id: id, text: text)) != nil {
            AppLog.info("voice", "transcribed during the pause", ["chars": "\(text.count)", "id": id])
            words = text
        } else if found == .noWords {
            _ = noteNoWords(id: id, trigger: .liveTake)
        } else if case .text(let text) = await transcribeOne(url: url, id: id) {
            words = text
        }
        return words
    }

    // MARK: - Finishing for a Send

    /// What `finishForSend` found, for the Send that is waiting on it
    /// (`DictationSendGate`).
    enum SendFinish: Equatable {
        /// Nothing was recording or transcribing.
        case idle
        /// This call stopped the take: these are its words, and the CALLER puts
        /// them in the box (no other path will).
        case words(String)
        /// The take's own transcription, started by a Stop tap, finished with
        /// these words, and the Stop path puts them in the box.
        case landed(String)
        /// A retry of saved takes (an automatic drain, a Retry tap, the recovery of
        /// a take a call cut off) finished with words the person has not read yet:
        /// they are in the box, but must not leave it unread.
        case drained
        /// No words: the transcription failed or heard nothing. The take is kept
        /// and the notice row says so.
        case failed
    }

    /// Bring this box's dictation to an end for a Send: stop a running take and
    /// wait for its words, or wait for a transcription already in flight.
    func finishForSend() async -> SendFinish {
        switch state {
        case .idle:
            return .idle
        case .recording:
            if let words = await stopAndTranscribe() { return .words(words) }
            return .failed
        case .transcribing:
            return await withCheckedContinuation { settleWaiters.append($0) }
        }
    }

    /// Ends the upload or transcription that is out; the take is kept.
    func endTranscription() { transcriptionTask?.cancel() }

    /// Every Send waiting on the transcription in flight hears how it ended.
    private func settle(_ outcome: SendFinish) {
        let waiters = settleWaiters
        settleWaiters = []
        for waiter in waiters { waiter.resume(returning: outcome) }
    }

    /// Discard the current recording without transcribing — the user's
    /// explicit ✕. The ONLY path that deletes un-transcribed audio on request.
    func cancel() {
        guard state == .recording else { return }
        if let id = recordingID { dropLiveUpload(id: id) }
        stopCapture()
        if let id = recordingID { store.discard(id: id) }
        fileURL = nil
        recordingID = nil
        state = .idle
        refreshPending()
    }

    /// The take that runs was started by the page, not by a press: nothing of it leaves the phone, and it is thrown away,
    /// while nothing was said in it.
    @ObservationIgnored private(set) var openedItself = false
    /// A sound of it was as loud as a voice (`VoiceHearAhead.stillDB`), looked at ten times a second.
    @ObservationIgnored private(set) var wasSaid = false

    private func listensForAVoice() {
        // One with no meter counts as said: no words are ever lost for it.
        guard !wasSaid, state == .recording, liveLevel() ?? 0 >= VoiceHearAhead.stillDB else { return }
        wasSaid = true
        if openedItself { speechBegan() }
    }
    /// No sound of the take that runs was as loud as a voice, up to now.
    func nothingSaid() -> Bool {
        guard state == .recording else { return false }
        listensForAVoice()
        return !wasSaid
    }
    /// A take that started by itself and holds no voice.
    var isIdleTake: Bool { openedItself && nothingSaid() }
    /// Such a take is no recording of his: nothing is kept of it.
    @discardableResult
    func dropsIdleTake() -> Bool {
        guard isIdleTake else { return false }
        cancel()
        return true
    }
    /// The app goes to the back: a take the page started does not listen on in a pocket. What was said in it lands in its box.
    /// True: it was thrown away.
    func leavesOwnTake() -> Bool {
        leavesStart()
        guard !dropsIdleTake() else { return true }
        if openedItself { handleInterruptionBegan(kind: "app-left") }
        return false
    }

    /// Loudness of the live take in dBFS (-160 silence, 0 loudest), for Talk to
    /// Walnut's pause detection. Nil while nothing records.
    func liveLevel() -> Float? {
        guard state == .recording, let capture else { return nil }
        if let recorder = capture as? AVAudioRecorder {
            recorder.updateMeters()
            return recorder.averagePower(forChannel: 0)
        }
        return (capture as? AudioLevelSource)?.level
    }

    /// Transcribe one kept take again, by its store id (a Talk to Walnut resend).
    /// Nil means still no words, with `errorMessage` saying why; the take stays.
    func transcribeKept(id: String) async -> String? {
        guard state == .idle else {
            errorMessage = "Another recording is in progress. Try again in a moment."
            return nil
        }
        guard let recording = store.recording(id: id) else {
            errorMessage = "That recording is no longer on this iPhone."
            return nil
        }
        if let saved = recording.transcript, recording.reason != "recovered" { return saved }
        errorMessage = nil
        state = .transcribing
        defer {
            state = .idle
            refreshPending()
            VoiceHistorySync.shared.kick()
        }
        switch await transcribeOne(url: recording.audioURL, id: id, trigger: .userRetry) {
        case .text(let text): return text
        case .alreadySaved: return store.recording(id: id)?.transcript
        case .failed, .cancelled: return nil
        }
    }

    /// Stop WITHOUT transcribing but KEEP the audio (view dismissed mid-take,
    /// forced teardown). Recoverable via the pending-recordings affordance.
    func preserveAndStop(reason: String) {
        guard state == .recording else { return }
        stopCapture()
        if let id = recordingID {
            if !store.preserve(id: id, reason: reason, surface: originStamp) {
                errorMessage = "Could not save recording details. Recording kept."
            }
            AppLog.info("voice", "recording preserved", ["reason": reason, "id": id, "elapsed": String(Int(elapsed))])
            VoiceHistorySync.shared.kick()
        }
        fileURL = nil
        recordingID = nil
        state = .idle
        refreshPending()
        tellOtherBoxes()
    }

    /// Delete one kept take: the caller knows nothing was said in it.
    func discardKept(id: String) {
        guard id != recordingID else { return }
        store.discard(id: id)
        refreshPending()
        tellOtherBoxes()
    }

    /// Posted when a take ended kept, or stopped waiting. A box on screen counts again: voice mode
    /// closes over a chat's box, which never appears anew.
    static let takesChanged = Notification.Name("walnut.voice.takesChanged")
    private func tellOtherBoxes() { NotificationCenter.default.post(name: Self.takesChanged, object: self) }

    // MARK: - Preserved recordings (retry surface)

    /// What this recorder stamps onto takes it starts. nil only when the composer
    /// never told us who it is, which would make the take unattributable — better
    /// to leave it unstamped (and therefore adoptable only by the quick-action
    /// composer) than to invent an owner.
    private var originStamp: String? {
        surface.isEmpty ? nil : surface
    }

    /// Plain fields count, retry and discard only their own takes. The global
    /// chat recovery tray sees non-Talk takes; Talk retains its separate outbox.
    func showsHere(_ recording: VoiceRecordingStore.Recording) -> Bool {
        if restrictRecoveryToSurface { return !surface.isEmpty && recording.surface == surface }
        return (recording.surface == Self.talkSurface) == (surface == Self.talkSurface)
    }

    /// May an AUTOMATIC drain (foreground, reconnect, appear) touch this take?
    ///
    /// The rule is ownership, and it is deliberately strict: a drain runs with no
    /// human in the loop, so the transcript must land in the composer the words
    /// were spoken into and nowhere else. A MANUAL Retry is not filtered this way
    /// on purpose — that is a person tapping a button on a row they can see, and
    /// the text landing in the draft in front of them is what they asked for.
    /// That distinction is the whole fix: cross-surface recovery keeps working,
    /// but only with the human back in the loop.
    func ownsForAutomaticDrain(_ recording: VoiceRecordingStore.Recording) -> Bool {
        if leavesNoWordsToThem, recording.verdicts > 0 { return false }
        if isWaitedFor?(recording.id) == true { return false }
        guard let takeSurface = recording.surface else { return ownsOrphanTakes }
        return !surface.isEmpty && takeSurface == surface
    }

    /// Recount unfinished takes (excluding the live one), split into the two
    /// buckets the UI must not conflate. Completed history is not retryable.
    /// The scan runs off the main thread (`VoicePendingScans`); this only starts
    /// it. Code that reads the counts next awaits `recountPending()`.
    func refreshPending() {
        Task { [weak self] in await self?.recountPending() }
    }

    @ObservationIgnored private var recountsAsked = 0
    @ObservationIgnored private var recountApplied = 0

    /// Recount and apply. An answer older than one already applied is dropped.
    func recountPending() async {
        recountsAsked += 1
        let ticket = recountsAsked
        let recs = await VoicePendingScans.shared.pending(in: store)
        guard ticket > recountApplied else { return }
        recountApplied = ticket
        let live = recordingID
        let mine = recs.filter { $0.id != live && showsHere($0) }
        let pending = mine.filter { !$0.isTerminal }.count
        if pending < pendingCount { pendingDrops += 1 }
        if mine.count - pending < failedCount { failedDrops += 1 }
        pendingCount = pending
        failedCount = mine.count - pendingCount
        recoverableFailedCount = mine.filter { $0.isTerminal && $0.retryStillPlausible }.count
    }

    /// Transcribe every preserved take that still has retries left, oldest
    /// first (the order they were spoken). Successes save their text in history
    /// before concatenating it; the original audio stays on disk.
    ///
    /// A failure NO LONGER STOPS THE DRAIN. The old loop `break`ed at the first
    /// one, so a single take the engine could not read held every good recording
    /// behind it indefinitely: the user saw "3
    /// recordings saved — transcription pending" and every Retry tap reproduced
    /// the same head-of-line failure. Each take is now attempted independently
    /// and its verdict recorded on its own sidecar, and takes that have used up
    /// their retries are skipped rather than re-uploaded to fail again.
    ///
    /// `userInitiated` distinguishes the Retry TAP from the automatic drain
    /// (foreground, reconnect) in three concrete ways, and the docstring used to
    /// claim only the first one while the code did none of them:
    ///  1. VOLUME. A tap must never look like nothing happened, so it always ends
    ///     with something in `errorMessage` if it recovered nothing. An automatic
    ///     drain sets `errorMessage` NOWHERE — not here, and not in `note()`
    ///     either, which is where the leak actually was (it assigned the notice
    ///     for every failure regardless of trigger, so foregrounding the app while
    ///     the Mac slept popped a mic-slash notice nobody asked for). Row COUNTS
    ///     still move, and a terminal retirement still changes which row is shown:
    ///     that is state the user needs, not an interruption.
    ///  2. OWNERSHIP. Only a tap may work another surface's takes (see
    ///     `ownsForAutomaticDrain`).
    ///  3. RATE. Only the automatic path is subject to the store's cooldown.
    ///
    /// `includeRetired` is the retired row's secondary Retry: it re-admits takes
    /// that were retired by the ATTEMPT CEILING (nothing ever judged the audio,
    /// so a woken Mac can still transcribe them) while still refusing the ones a
    /// verdict retired. The automatic drain never sets it.
    @discardableResult
    ///
    /// `only`: that take and no other (one a call cut off).
    func retryPending(
        userInitiated: Bool = true, includeRetired: Bool = false, waiting: Bool = false, only: String? = nil,
        now: Date = Date()
    ) async -> String? {
        guard canStart else { return nil }
        lastTakeGotNoAnswer = false
        let live = recordingID
        var recs = await VoicePendingScans.shared.pending(in: store)
        // Nor while a take is being opened: ending this would end that take's state under it.
        guard canStart, userInitiated || mayDrain?() != false else { return nil }
        recs = recs.filter { $0.id != live && showsHere($0) && (only == nil || $0.id == only) }
        // An automatic drain only works takes THIS composer owns; a manual retry
        // works whatever the visible row is offering (see `ownsForAutomaticDrain`).
        if !userInitiated { recs = recs.filter { ownsForAutomaticDrain($0) } }
        guard !recs.isEmpty else {
            refreshPending()
            return nil
        }
        // The claim is store-level and covers BOTH triggers, because the hazard is
        // trigger-independent: two composers uploading the same file, the winner
        // deleting it under the loser. It also carries the automatic cooldown, so
        // a connectivity flap cannot be re-armed by a sibling composer that never
        // saw the previous attempt.
        let claim = VoiceRecordingStore.claimDrain(
            owner: drainOwnerID, automatic: !userInitiated,
            cooldown: Self.autoDrainCooldown, now: now
        )
        guard claim == .granted else {
            AppLog.info("voice", "drain not claimed", [
                "trigger": userInitiated ? "user" : "auto",
                "reason": String(describing: claim),
                "surface": surface.isEmpty ? "none" : surface,
            ])
            // A TAP must never look like nothing happened, and losing the claim is
            // the one refusal that reaches a tap: another composer (or a drain that
            // started a moment ago on this one) is mid-upload. Say so, honestly and
            // briefly, instead of returning nil into silence.
            if userInitiated {
                errorMessage = "Another upload is in progress. Try again in a moment."
            }
            return nil
        }
        // A TAP clears the old notice up front: the user is watching this attempt
        // and a stale sentence from the last one is noise. An automatic drain must
        // not, because clearing is itself a visible change — it would wipe a notice
        // the user has not read yet, on a foreground they did not ask anything of.
        // It clears only when it actually recovers something (below).
        if userInitiated { errorMessage = nil }
        state = .transcribing
        asksForWaiting = waiting
        var parts: [String] = []
        defer {
            asksForWaiting = false
            VoiceRecordingStore.releaseDrain(owner: drainOwnerID)
            state = .idle
            refreshPending()
            tellOtherBoxes()
            // Words from saved takes (a drain, a Retry tap, a take a call cut off)
            // have not been read yet: a Send waiting on them holds them in the box.
            settle(parts.isEmpty ? .failed : .drained)
        }
        var attempted = 0
        var failed = 0
        var retired = 0
        for rec in recs {
            let admissible = !rec.isTerminal || (includeRetired && rec.retryStillPlausible)
            guard admissible else {
                retired += 1
                continue
            }
            attempted += 1
            switch await transcribeOne(
                url: rec.audioURL, id: rec.id,
                trigger: userInitiated ? .userRetry : .autoDrain
            ) {
            case .text(let text): parts.append(text)
            case .alreadySaved: continue
            // The bug fix in one word: keep going. The remaining takes are
            // independent uploads and one bad take is not evidence about them.
            case .failed, .cancelled: failed += 1
            }
        }
        AppLog.info("voice", "retry drain finished", [
            "trigger": userInitiated ? "user" : "auto",
            "queued": String(recs.count), "attempted": String(attempted),
            "recovered": String(parts.count), "failed": String(failed),
            "skippedTerminal": String(retired),
        ])
        // Recovery is the one outcome that retracts a notice on any trigger: the
        // words are in the draft now, so "Voice unavailable" has become false.
        if !parts.isEmpty { errorMessage = nil }
        // A Retry tap must always answer. `transcribeOne` speaks for every
        // failure it makes, so the only silent outcomes left are "everything
        // here is already retired" (nothing was attempted) and a drain whose
        // failures were all quiet background cancellations.
        if userInitiated, parts.isEmpty, errorMessage == nil {
            if attempted == 0, retired > 0 {
                errorMessage = retired == 1
                    ? "That recording couldn't be transcribed. Discard to clear it."
                    : "\(retired) recordings couldn't be transcribed. Discard to clear them."
            } else if failed > 0 {
                errorMessage = "Transcription didn't go through. Recordings kept."
            }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    /// Automatic drain — app foregrounded, or the connection came back. Fires
    /// and forgets; the recovered text is handed to `onDrainedText`.
    ///
    /// This is the leg that was missing entirely (`resumeForForeground()` was an
    /// empty body): a take saved during an outage waited for a human to notice a
    /// banner and tap Retry, forever. Results ALWAYS land in the draft — an
    /// unattended send of words the user spoke minutes ago and never saw is
    /// worse than a draft they can read (the same rule the quick action's
    /// `clear(reason:)` discipline encodes in the composer).
    /// Ownership is enforced HERE as well as inside `retryPending`, so a composer
    /// that owns nothing drainable never even schedules a Task. The cooldown and
    /// the single-flight claim live in the store (see `claimDrain`) because an
    /// instance-local version of either is invisible to the sibling composers that
    /// share the one recording directory.
    func drainPending(trigger: String, now: Date = Date()) {
        guard canStart else { return }
        let storeRef = store
        Task { [weak self] in
            let recs = await VoicePendingScans.shared.pending(in: storeRef)
            guard let self, self.canStart else { return }
            let mine = recs.filter {
                $0.id != self.recordingID && !$0.isTerminal && self.ownsForAutomaticDrain($0)
            }
            guard !mine.isEmpty else { return }
            AppLog.info("voice", "auto-drain starting", [
                "trigger": trigger, "count": String(mine.count),
                "surface": self.surface.isEmpty ? "none" : self.surface,
                "ownsOrphans": self.ownsOrphanTakes ? "true" : "false",
            ])
            if let text = await self.retryPending(userInitiated: false, now: now) {
                self.onDrainedText?(text)
            }
            self.onDrainEnded?()
        }
    }

    /// Delete every preserved take that is still retryable — the user's
    /// explicit "discard saved" on the pending row. Deliberately does NOT touch
    /// retired takes: they have their own row and their own Discard, so one
    /// button can never sweep away recordings the other row is talking about.
    func discardPending() async {
        let live = recordingID
        let doomed = await VoicePendingScans.shared.pending(in: store)
            .filter { $0.id != live && !$0.isTerminal && showsHere($0) }
        await discard(doomed)
        if pendingCount == 0, let message = errorMessage, Self.isAboutKeptTakes(message) { errorMessage = nil }
    }

    /// Delete the takes that couldn't be transcribed — the primary action on
    /// the retired row. Only explicit user deletion removes these files.
    func discardFailed() async {
        let live = recordingID
        let doomed = await VoicePendingScans.shared.pending(in: store)
            .filter { $0.id != live && $0.isTerminal && showsHere($0) }
        for rec in doomed {
            AppLog.info("voice", "retired recording discarded", [
                "id": rec.id, "attempts": String(rec.attempts),
                "lastErrorKind": rec.lastErrorKind?.rawValue ?? "none",
            ])
        }
        await discard(doomed)
        if failedCount == 0, let message = errorMessage, Self.isAboutGivenUpTakes(message) { errorMessage = nil }
    }

    /// The files go off the main thread; the counts are read again after.
    private func discard(_ recordings: [VoiceRecordingStore.Recording]) async {
        let storeRef = store
        let ids = recordings.map(\.id)
        await Task.detached(priority: .userInitiated) { for id in ids { storeRef.discard(id: id) } }.value
        await recountPending()
        tellOtherBoxes()
    }

    // MARK: - Internals

    private enum TranscribeOutcome {
        case text(String)   // transcript saved, audio retained
        case alreadySaved   // a delayed drain must not deliver text twice
        case failed         // audio preserved, errorMessage set
        case cancelled      // torn down mid-upload — audio preserved
    }

    /// WHO asked for this attempt. Only affects how an outcome is reported, and
    /// exactly one outcome cares: a cancellation.
    ///
    /// A cancelled upload during a live take or a background drain is lifecycle
    /// noise the user did not ask about, and shouting at them about it was
    /// deliberately avoided. But the same silence on a Retry TAP made the button
    /// a total no-op: the row stayed, no message appeared, nothing moved. A tap
    /// always gets an answer.
    private enum AttemptTrigger: String {
        case liveTake, userRetry, autoDrain

        var isUserRetry: Bool { self == .userRetry }

        /// Nobody asked for this attempt, so nobody is owed a notice.
        ///
        /// `liveTake` and `userRetry` are both a person acting and watching: they
        /// get the sentence. An `autoDrain` fires on a foreground or a reconnect,
        /// and popping the mic-slash notice for a Mac that is still asleep is
        /// nagging someone about work they never requested (and, before the
        /// ownership rule, could nag on a session composer about a chat
        /// recording). It logs instead. A terminal RETIREMENT still updates the
        /// row state, because that is a change to what the UI must claim, not a
        /// complaint.
        var isSilent: Bool { self == .autoDrain }
    }

    /// Upload one take. Success durably saves text and retains audio; failure
    /// preserves audio and records the attempt on its sidecar (count + classified
    /// kind, which is what decides whether a Retry is still honest), and logs
    /// structured diagnostics for the flight recorder.
    private func transcribeOne(
        url: URL, id: String, trigger: AttemptTrigger = .liveTake
    ) async -> TranscribeOutcome {
        lastTakeGotNoAnswer = false
        asks += 1
        do {
            guard let recording = store.recording(id: id) else {
                throw VoiceRecordingStore.StoreError.recordingMissing
            }
            // A delayed drain may have already saved this take. Never call the
            // server again or replace those words with a second result.
            if let text = recording.transcript {
                guard recording.reason == "recovered" else { return .alreadySaved }
                try store.saveTranscription(id: id, text: text)
                return .text(text)
            }
            let bytes = recording.bytes
            // Background grace: if the user locks/switches away right after
            // hitting stop, this assertion buys the upload ~30s to finish
            // instead of dying suspended. If it dies anyway, the catch paths
            // below preserve the audio.
            let time = VoiceBackgroundTime("voice-transcribe")
            defer { time.end() }
            let apiRef = api
            let override = uploadOverride
            #if DEBUG
            let resultOverride = _testTranscriptionOverride
            #endif
            let task = Task {
                #if DEBUG
                if let resultOverride { return try await resultOverride(url, recording) }
                #endif
                if let override {
                    // The whole-file seam is test-only. Production streams
                    // bounded chunks from the real URL and commits before STT.
                    let data = try await Task.detached(priority: .userInitiated) {
                        try Data(contentsOf: url)
                    }.value
                    return VoiceTranscriptionResult(
                        text: try await override(data), recordingID: nil, primarySaved: nil
                    )
                }
                return try await apiRef.transcribeVoice(audioURL: url, recording: recording)
            }
            transcriptionTask = task
            defer { transcriptionTask = nil }
            let result = try await task.value
            if let serverID = result.recordingID {
                guard serverID.lowercased() == (recording.serverID ?? id).lowercased() else {
                    throw NSError(domain: "VoiceRecording", code: 1, userInfo: [
                        NSLocalizedDescriptionKey: "Transcription returned a different recording."
                    ])
                }
            }
            let trimmed = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                // The server answered but heard nothing. Keep the audio — an
                // engine mishearing real speech must not destroy the take — but
                // COUNT the verdict: the same bytes through the same engine will
                // answer the same way, and pretending otherwise is what left the
                // banner up forever.
                return noteNoWords(id: id, trigger: trigger, extra: ["bytes": "\(bytes)"])
            }
            // This MUST finish before any return or composer callback. A
            // network success is not a local save, and a failed write is not
            // success: its catch path keeps the audio and reports the error.
            try store.saveTranscription(id: id, text: trimmed)
            if let serverID = result.recordingID {
                do {
                    try store.markBackup(
                        id: id, serverID: serverID, primarySaved: result.primarySaved, origin: result.archiveOrigin, storage: result.storage
                    )
                } catch {
                    // The words are already durable. A secondary marker failure
                    // cannot turn that into a lost successful transcription.
                    try? store.noteBackupFailure(id: id, message: error.localizedDescription)
                    AppLog.warn("voice", "backup metadata save pending", ["id": id, "error": error.localizedDescription])
                }
            }
            AppLog.info("voice", "transcribed", ["chars": "\(trimmed.count)", "bytes": "\(bytes)", "id": id])
            FreezeContext.shared.note("voice-transcribed", trimmed.utf8.count)
            VoiceHistorySync.shared.kick()
            if let serverID = result.recordingID { DictatedTakes.note(serverID, surface: surface) }
            return .text(trimmed)
        } catch let error as APIError {
            if error.isCancelled { return noteCancelled(id: id, trigger: trigger) }
            switch error {
            case .network: lastTakeGotNoAnswer = true
            case .server(let status, let code, _, _, _):
                lastTakeGotNoAnswer = status == 502 || status == 504 || error.isLeaderUnreachableForNow || Self.hearingWaitCodes.contains(code)
            default: break
            }
            return note(
                VoiceRetryPlan.classify(error), id: id,
                message: error.localizedDescription,
                userNotice: "\(Self.sentence(error.voiceNotice)) Recording saved.",
                trigger: trigger
            )
        } catch is CancellationError {
            return noteCancelled(id: id, trigger: trigger)
        } catch {
            lastTakeGotNoAnswer = (error as NSError).domain == NSURLErrorDomain
            return note(
                VoiceRetryPlan.classify(error), id: id,
                message: (error as NSError).localizedDescription,
                userNotice: "\(Self.sentence(Self.diagnosticMessage(prefix: "Transcription failed", error))) Recording saved.",
                trigger: trigger, extra: Self.diagnosticMeta(error)
            )
        }
    }

    private func noteNoWords(id: String, trigger: AttemptTrigger, extra: [String: String] = [:]) -> TranscribeOutcome {
        if trigger == .liveTake { lastTakeHadNoWords = true }
        return note(
            .empty, id: id, message: "No speech recognized",
            userNotice: "No speech recognized. Recording kept.",
            trigger: trigger, extra: extra
        )
    }

    /// One place where a failed attempt is written down, so no path can preserve
    /// audio without also recording WHY — an unattributed preserve is a take
    /// that can never be retired and therefore a banner that never clears.
    private func note(
        _ kind: VoiceRetryPlan.FailureKind, id: String, message: String,
        userNotice: String?, trigger: AttemptTrigger, extra: [String: String] = [:]
    ) -> TranscribeOutcome {
        store.noteAttempt(id: id, reason: "transcribe-failed", kind: kind, message: message,
                          counts: !(asksForWaiting && lastTakeGotNoAnswer))
        // Re-read rather than recompute: the sidecar on disk is the only thing
        // the next drain will consult, so the message the user sees now and the
        // decision the drain makes later cannot disagree.
        let after = store.recording(id: id)
        let attempts = after?.attempts ?? 0
        let retired = after?.isTerminal ?? false
        // An automatic drain says nothing out loud; the row state it produces
        // (`refreshPending` moving the take into the retired bucket) is the only
        // thing the user sees, and that is a fact, not a notice.
        if !trigger.isSilent {
            if retired {
                // Say the true thing. "Pending" was the lie the user reported.
                // A DAMAGED file gets the stronger sentence: "keep it for later"
                // would be advice we know is worthless, since no later attempt can
                // decode a truncated container.
                errorMessage = kind == .damaged
                    ? "That recording is damaged and can't be transcribed. Discard it."
                    : "Couldn't transcribe that recording. Discard it or keep it for later."
            } else if let userNotice {
                errorMessage = userNotice
            }
        }
        var meta = extra
        meta["id"] = id
        meta["kind"] = kind.rawValue
        meta["attempts"] = String(attempts)
        meta["verdicts"] = String(after?.verdicts ?? 0)
        meta["retired"] = retired ? "true" : "false"
        meta["trigger"] = trigger.rawValue
        meta["reason"] = message
        if retired {
            AppLog.error("voice", "recording retired — cannot transcribe", meta)
        } else {
            AppLog.warn("voice", "transcribe attempt failed — preserved", meta)
        }
        return .failed
    }

    /// A torn-down upload. The audio is preserved either way; the difference is
    /// whether anyone is owed an answer (see `AttemptTrigger`).
    private func noteCancelled(id: String, trigger: AttemptTrigger) -> TranscribeOutcome {
        store.noteAttempt(
            id: id, reason: "background", kind: .cancelled,
            message: "upload cancelled", counts: !asksForWaiting
        )
        if trigger.isUserRetry {
            errorMessage = "Retry interrupted. Recording kept."
        }
        AppLog.info("voice", "upload cancelled — preserved", [
            "id": id, "trigger": trigger.rawValue,
            "notified": trigger.isUserRetry ? "true" : "false",
        ])
        return .cancelled
    }

    private func stopCapture() {
        tickTask?.cancel()
        tickTask = nil
        live.stop()
        let duration = capture?.currentTime ?? elapsed
        // The duplex engine keeps the session for the voice and the next take.
        let ownsSession = !(capture is DuplexCapture)
        capture?.stop()
        capture = nil
        elapsed = duration
        if let id = recordingID {
            do {
                try store.noteDuration(id: id, duration: duration)
                try store.preserveOrThrow(id: id, reason: "recorded")
            } catch {
                errorMessage = "Could not save recording details. Recording kept."
                AppLog.error("voice", "recording stop metadata failed", ["id": id, "error": error.localizedDescription])
            }
        }
        if ownsSession { deactivateSessionOffMain() }
    }

    /// Same origin the finished take goes to first (`archiveVoice`), so the
    /// live pieces and the file meet on one server.
    private func startLiveUpload(url: URL, id: String) {
        guard uploadOverride == nil else { return }
        let origin = liveOrigin
        let apiRef = api
        live.start(fileURL: url) { from, data in
            try await apiRef.sendLiveVoice(id: id, from: from, audio: data, origin: origin)
        }
    }

    private func dropLiveUpload(id: String) {
        let origin = liveOrigin
        let apiRef = api
        live.cancel { try await apiRef.dropLiveVoice(id: id, origin: origin) }
    }

    private var liveOrigin: String? {
        AppConfig.routes.first(where: { $0.kind == .cloud })?.origin ?? AppConfig.serverURL?.absoluteString
    }

    /// `setActive(false)` blocks until the audio server answers. On the main
    /// thread it froze the recording row on "Recording…" with a stopped timer
    /// for about 2.9s after Stop or Cancel, because the state change that swaps
    /// the row could not draw until it returned. So the row changes first and
    /// the session is switched off on a background thread, one switch-off at a
    /// time, in the queue the speaker shares (`AudioSessionHandoff`).
    private func deactivateSessionOffMain() {
        // A silent run switched no session on (`AudioSilence`).
        if AudioSilence.isOn { return }
        AudioSessionHandoff.deactivateOffMain()
    }

    /// Elapsed-time ticker for the recording row. Display only — there is NO
    /// duration cap (removed 2026-08-10: the old 90s auto-stop compounded the
    /// lock-screen data loss and violated "recording has no time limit").
    private func startTicker() {
        tickTask?.cancel()
        tickTask = Task { [weak self] in
            while !Task.isCancelled {
                for _ in 0..<5 {
                    try? await Task.sleep(for: .seconds(0.1))
                    guard let self, self.state == .recording else { return }
                    self.listensForAVoice()
                }
                guard let self, self.state == .recording else { return }
                self.elapsed = self.capture?.currentTime ?? self.elapsed + 0.5
            }
        }
    }

    /// Interruption-stop path (phone call, Siri, media-services reset): the
    /// composer registers a handler to receive text from the auto-attempted
    /// transcription of the preserved partial take.
    var onAutoStopText: ((String) -> Void)?

    /// Text recovered by the AUTOMATIC drain (foreground, reconnect). A separate
    /// channel from `onAutoStopText` on purpose: that one feeds the composer's
    /// `deliver`, which may auto-send a quick-action take, and a drain result
    /// must NEVER be able to reach that path. Words spoken minutes ago that the
    /// user has not seen go into the draft, where they can read them first.
    var onDrainedText: ((String) -> Void)?

    /// Voice mode with a tap for each take: Walnut was left with one running (2026-12-27: it went on
    /// recording behind other apps, with nothing on screen to say so). It ends as a call ends one:
    /// kept, heard, its words shown and never sent on their own. A dictation goes on (the contract above).
    func stopAsLeft() { handleInterruptionBegan(kind: "left Walnut") }

    /// System interruptions & media-server resets end the take for us. Stop
    /// gracefully, PRESERVE the partial audio, then immediately try to
    /// transcribe it — success lands in the composer via `onAutoStopText`,
    /// failure leaves it on the retry surface. Never discards.
    private func handleInterruptionBegan(kind: String) {
        guard state == .recording, !dropsIdleTake() else { return }
        AppLog.warn("voice", "recording interrupted — preserving", ["kind": kind, "elapsed": String(Int(elapsed))])
        let id = recordingID
        // The running take was what kept Walnut awake behind other apps.
        let time = VoiceBackgroundTime("voice-interrupted")
        preserveAndStop(reason: "interrupted")
        Task { [weak self] in
            defer { time.end() }
            guard let self else { return }
            if let text = await self.retryPending(only: id) {
                self.onAutoStopText?(text)
            }
        }
    }

    /// Observe interruption + media-services-reset once per instance. Lazy
    /// (first start()) for the same OBS-5 reason as LifecycleHub registration.
    private func ensureObservers() {
        guard noteTokens.isEmpty else { return }
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        let interruption = center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: nil
        ) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            Task { @MainActor [weak self] in
                self?.handleInterruptionBegan(kind: "interruption")
            }
        }
        let reset = center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleInterruptionBegan(kind: "media-services-reset")
            }
        }
        noteTokens = [interruption, reset]
    }

    #if DEBUG
    /// Test hook: enter `.recording` with an injected capture + a file the
    /// test wrote — the persistence/retry state machine runs without a mic.
    func _testBeginTake(capture: any AudioCapture, url: URL, id: String, itself: Bool = false) {
        openedItself = itself
        wasSaid = false
        self.capture = capture
        fileURL = url
        recordingID = id
        elapsed = 0
        state = .recording
        store.preserve(id: id, reason: "recording", surface: originStamp)
    }

    /// DEBUG replay: a take whose "microphone" is an audio file (16 kHz mono
    /// 16-bit PCM CAF) played back in real time, so a simulator run of Talk to
    /// Walnut sends real words through the real upload and transcription. The
    /// file is copied into the store like a recorded take.
    /// Test hook for Talk to Walnut's replayed takes: switch the audio session on
    /// exactly as `start()` does, so a run goes through the same session steps as
    /// the phone, not a session of the test's own. A silent run (`AudioSilence`,
    /// every Simulator and UI test run) switches nothing on, as `start()` does not.
    func activateForReplay() async -> String? {
        do {
            try await activateSession()
            return nil
        } catch let failure as VoiceSessionActivationFailure {
            errorMessage = failure.diagnosis.message
            return failure.diagnosis.message
        } catch {
            errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            return errorMessage
        }
    }

    func _beginReplayTake(source: URL) -> Bool {
        guard state == .idle, let capture = TalkReplayCapture(url: source) else { return false }
        let id = UUID().uuidString
        let url = store.newRecordingURL(id: id)
        do {
            try? FileManager.default.removeItem(at: url)
            try FileManager.default.copyItem(at: source, to: url)
        } catch {
            errorMessage = "Could not read the replay file."
            return false
        }
        _testBeginTake(capture: capture, url: url, id: id)
        startTicker()
        return true
    }

    /// Test hook: drive the interruption path directly (no way to synthesize
    /// a real AVAudioSession interruption in a unit test).
    func _testSimulateInterruption() {
        handleInterruptionBegan(kind: "test")
    }
    #endif

    private static func requestPermission() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        case .undetermined:
            return await AVAudioApplication.requestRecordPermission()
        @unknown default: return false
        }
    }

    /// `text` as a sentence: trimmed, ending in a period unless it already ends
    /// a sentence, so a notice can be followed by another one. Notices are plain
    /// sentences, never a clause after a dash.
    nonisolated static func sentence(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let last = trimmed.last else { return trimmed }
        return ".!?".contains(last) ? trimmed : trimmed + "."
    }

    /// Domain + code are prepended unconditionally so this is never just
    /// Foundation's generic "The operation couldn't be completed." fallback.
    private static func diagnosticMessage(prefix: String, _ error: Error) -> String {
        let nsError = error as NSError
        return "\(prefix): \(nsError.domain) \(nsError.code). \(nsError.localizedDescription)"
    }

    private static func diagnosticMeta(_ error: Error, stage: String = "") -> [String: String] {
        let nsError = error as NSError
        let underlying = (nsError.userInfo[NSUnderlyingErrorKey] as? NSError)
            .map { "\($0.domain) \($0.code)" } ?? "none"
        var meta = [
            "domain": nsError.domain,
            "code": String(nsError.code),
            "desc": nsError.localizedDescription,
            "underlying": underlying,
        ]
        // The FourCC is the whole reason the 2026-08-18 log took a manual decode
        // to read: `561017449` says nothing, `'!pri'` greps straight to the SDK
        // enum. Emitted for every OSStatus, not just activation failures.
        if let fourCC = VoiceSessionDiagnosis.fourCC(nsError.code) { meta["fourCC"] = fourCC }
        if !stage.isEmpty { meta["stage"] = stage }
        return meta
    }
}

extension VoiceRecorder: LifecycleSuspendable {
    /// Background/lock does NOT stop anything anymore (field incident
    /// 2026-08-09: this used to cancel() and silently DELETE a live take when
    /// the screen auto-locked).
    ///  - recording: UIBackgroundModes[audio] keeps the process + mic alive;
    ///    the take continues across lock and returns intact on unlock.
    ///  - transcribing: the upload already holds a background assertion; if
    ///    iOS suspends us anyway the failure path preserves the audio.
    func suspendForBackground() {
        switch state {
        case .recording:
            AppLog.info("voice", "recording continues in background", ["elapsed": String(Int(elapsed))])
        case .transcribing, .idle:
            break
        }
    }

    /// Coming back to the foreground is the best moment to clear the backlog:
    /// the app has the network again (usually), the user is looking at it, and
    /// nothing is recording. This used to be an EMPTY BODY — a take saved during
    /// an outage sat there until a human noticed the banner and tapped Retry,
    /// which is why "1 recording saved — transcription pending" could look
    /// permanent even when the server had been reachable for hours.
    func resumeForForeground() {
        refreshPending()
        drainPending(trigger: "foreground")
    }
}

extension VoiceRecorder: AVAudioRecorderDelegate {
    /// Encode failures happen mid-recording with no throw site to catch —
    /// without this delegate they were entirely silent (state stuck on
    /// `.recording` until the user manually stopped a dead recorder).
    /// Whatever audio made it to disk before the failure is PRESERVED.
    nonisolated func audioRecorderEncodeErrorDidOccur(_ audioRecorder: AVAudioRecorder, error: Error?) {
        Task { @MainActor in
            let error = error ?? NSError(domain: NSOSStatusErrorDomain, code: 0)
            self.preserveAndStop(reason: "encode-error")
            self.errorMessage = Self.diagnosticMessage(prefix: "Recording failed", error)
            AppLog.error("voice", "encode error — partial take preserved", Self.diagnosticMeta(error))
        }
    }

    /// `successfully: false` = the system finalized the file after a failure
    /// (route died, storage hiccup). Same preserving treatment.
    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        guard !flag else { return }
        Task { @MainActor in
            guard self.state == .recording else { return }
            self.preserveAndStop(reason: "finish-failed")
            self.errorMessage = "Recording stopped unexpectedly. Saved for retry."
            AppLog.error("voice", "finish unsuccessful — partial take preserved", nil)
        }
    }
}

extension APIError {
    /// Voice-flow friendly message — surfaces the server's stt_unavailable
    /// explanation instead of a generic HTTP error.
    var voiceNotice: String {
        if case let .server(_, code, message, _, _) = self {
            // The app says itself that the recording is saved.
            if code == "stt_unavailable" { return "Voice unavailable: \(message.replacingOccurrences(of: "; your recording remains saved", with: ""))" }
            return message
        }
        if case .notConfigured = self { return "Not connected to a server" }
        return "Transcription failed. Check your connection."
    }
}
