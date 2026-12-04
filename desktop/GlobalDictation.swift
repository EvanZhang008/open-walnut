/**
 * Global dictation: press the hotkey anywhere in macOS, speak, press it again,
 * and the transcription is inserted at the cursor of the focused app (and/or
 * copied to the clipboard — both are configurable in the Dictation menu).
 *
 * Why this lives in the app and not in a script: recording the microphone needs
 * a TCC grant, and macOS only prompts for one on behalf of a signed app bundle
 * with NSMicrophoneUsageDescription (we have both). A helper CLI spawned from a
 * daemon or a third-party hotkey tool is silently denied instead of prompted, so
 * the app has to be the recorder. It also keeps Walnut self-contained: no extra
 * software for the user to install.
 *
 * Carbon's RegisterEventHotKey is deliberate too. It is the only system-wide
 * hotkey API that needs no Accessibility permission, unlike an NSEvent global
 * monitor, so the feature works the first time with nothing to approve.
 *
 * Double-tapping Fn is offered as a second trigger because it is the gesture
 * dictation users already know. It cannot go through the Carbon path: that API's
 * modifier mask has bits for Command, Shift, Option and Control only, with no Fn
 * bit, and a bare modifier is not a hotkey anyway. So it needs a global event
 * monitor, which needs Input Monitoring approval. That is why it is opt-in and
 * why ⌃⌥⌘D keeps working with nothing granted.
 *
 * Transcription reuses the normal server route (POST /api/stt/transcribe), so
 * dictation gets the same engine, the same vocabulary bias, and the same
 * recoverable history as the mic button in the web UI. An optional polish pass
 * (POST /api/stt/cleanup, a local text model) strips fillers and stutters; the
 * server guarantees the original text comes back whenever polish cannot help.
 */

import Cocoa
import AVFoundation
import ApplicationServices
import Carbon.HIToolbox
import IOKit.pwr_mgt

/// Fired by the Carbon handler; the handler cannot capture Swift context.
private let dictationHotKeyID: UInt32 = 0x574E_4443 // 'WNDC'
private weak var activeDictation: GlobalDictation?

final class GlobalDictation: NSObject {
    /// Resolves the port the app's server is actually on (it can fall back).
    private let portProvider: () -> Int?
    private var hotKeyRef: EventHotKeyRef?
    private var eventHandler: EventHandlerRef?
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var hud: DictationHUD?
    /// Hard cap so a hotkey pressed and forgotten cannot record forever. Its deadline is
    /// on the wall clock (a DispatchTime deadline stops while the Mac sleeps), and every
    /// meter tick checks it again on the clock that counts sleep (DictationGuard).
    private var autoStopWork: DispatchWorkItem?
    /// Both clocks when the take began: a gap between them means the Mac slept.
    private var takeStartedAt: DictationClock?
    /// Sleep, lock, user switch and power off end a take (DictationGuard.takeEnders).
    private var takeEnderObservers: [(NotificationCenter, NSObjectProtocol)] = []
    /// A take stopped by sleep waits here and goes to the voice history after wake.
    private var audioAwaitingWake: (data: Data, reason: DictationStopReason)?
    /// Keeps the display (and so the idle screen lock) awake while a take is open: talking is
    /// not activity to macOS, and a lock that came only from idling would end a real dictation.
    /// A closed lid or a lock the person asks for still ends it.
    private var displayAwake: IOPMAssertionID = 0
    /// Every sleep, wake, lock, user switch and power off the app has seen, counted whether
    /// or not a take was open: a take already stopped and still transcribing must not type
    /// once one came (DictationGuard.mayDeliver).
    private var absences = 0

    /// What a stopped take carries to its delivery.
    private struct Ticket {
        let outcome: DictationOutcome
        let reason: DictationStopReason
        let stoppedAt: DictationClock
        let absencesAtStop: Int
    }

    /// Double-tap Fn support.
    private var fnMonitor: Any?
    private var lastFnPressAt: TimeInterval = 0
    /// Long enough to be comfortable, short enough that two unrelated Fn presses
    /// (Fn+arrow, brightness keys) do not read as one gesture.
    private let doubleTapWindow: TimeInterval = 0.45
    private static let doubleTapFnKey = "dictationDoubleTapFn"
    /// Drives the HUD waveform from the recorder's live metering.
    private var meterTimer: Timer?
    /// While the mic records, the server keeps this Mac's music paused (POST
    /// /api/stt/media-hold, src/core/stt/media-hold.ts): it pauses what plays and
    /// plays again only what it paused. Renewed every 15 s; a hold the app stops
    /// renewing (a crash, a quit) ends on its own on the server.
    private var mediaHoldID: String?
    private var mediaHoldTimer: Timer?

    /// A take is open from its start to its stop, whether or not the recorder is still
    /// capturing: a recorder macOS paused (a sleep) must still be ended, never orphaned.
    var isRecording: Bool { recorder != nil }

    /// Opt-in because enabling it needs an Input Monitoring grant.
    static var doubleTapFnEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: doubleTapFnKey) }
        set { UserDefaults.standard.set(newValue, forKey: doubleTapFnKey) }
    }

    /// Where the result goes. Both default ON: the text lands at the cursor of
    /// whatever app is focused (the Wispr-style flow) AND stays on the clipboard
    /// as the paper trail. If the user turns both off, clipboard silently wins —
    /// dictating into nothing would look like the feature broke.
    static var typeIntoAppEnabled: Bool {
        get { UserDefaults.standard.object(forKey: "dictationTypeIntoApp") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "dictationTypeIntoApp") }
    }
    static var copyToClipboardEnabled: Bool {
        get { UserDefaults.standard.object(forKey: "dictationCopyClipboard") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "dictationCopyClipboard") }
    }
    /// Local polish pass (strip 呃/嗯, stutters, false starts). OFF by default
    /// since 2026-11-09: the words the engine heard are what goes out, unedited
    /// (the user: "just what ever we said it should send it, without modify").
    /// A user who turned it on keeps it on.
    static var polishEnabled: Bool {
        get { UserDefaults.standard.object(forKey: "dictationPolish") as? Bool ?? false }
        set { UserDefaults.standard.set(newValue, forKey: "dictationPolish") }
    }

    init(portProvider: @escaping () -> Int?) {
        self.portProvider = portProvider
        super.init()
    }

    // MARK: - Hotkey registration

    /// Registers Control-Option-Command-D system wide. Safe to call once at launch;
    /// a failure is logged and simply leaves the feature off (never fatal).
    func registerHotKey() {
        activeDictation = self
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                 eventKind: UInt32(kEventHotKeyPressed))
        let installed = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ -> OSStatus in
            var hkID = EventHotKeyID()
            let err = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                        EventParamType(typeEventHotKeyID), nil,
                                        MemoryLayout<EventHotKeyID>.size, nil, &hkID)
            // Another key of this app (the quick bar's) goes on to its own handler.
            guard err == noErr, hkID.id == dictationHotKeyID else { return OSStatus(eventNotHandledErr) }
            DispatchQueue.main.async { activeDictation?.toggle(trigger: "hotkey") }
            return noErr
        }, 1, &spec, nil, &eventHandler)
        guard installed == noErr else {
            DesktopLogger.shared.log("dictation_handler_failed", fields: ["status": String(installed)])
            return
        }

        let hkID = EventHotKeyID(signature: OSType(dictationHotKeyID), id: dictationHotKeyID)
        let mods = UInt32(controlKey | optionKey | cmdKey)
        let status = RegisterEventHotKey(UInt32(kVK_ANSI_D), mods, hkID,
                                         GetApplicationEventTarget(), 0, &hotKeyRef)
        if status == noErr {
            DesktopLogger.shared.log("dictation_hotkey_registered", fields: ["keys": "ctrl-opt-cmd-D"])
        } else {
            // Most likely another app already owns this combination.
            DesktopLogger.shared.log("dictation_hotkey_failed", fields: ["status": String(status)])
        }
        observeTakeEnders()
    }

    // MARK: - Sleep, lock, user switch

    /// Nobody dictates through a closed lid or a locked screen: each of these ends the
    /// take at once, and what it heard is kept out of the app in front.
    /// Idempotent: called at hotkey registration and again at every take's start, so a take
    /// started from the menu of a copy that registered no hotkey is covered too.
    private func observeTakeEnders() {
        guard takeEnderObservers.isEmpty else { return }
        for ender in DictationGuard.takeEnders {
            let center: NotificationCenter = ender.center == .workspace
                ? NSWorkspace.shared.notificationCenter
                : DistributedNotificationCenter.default()
            let token = center.addObserver(forName: Notification.Name(ender.name), object: nil, queue: .main) { [weak self] _ in
                self?.absences += 1
                self?.endTake(ender.reason)
            }
            takeEnderObservers.append((center, token))
        }
        let wake = NSWorkspace.shared.notificationCenter
        let token = wake.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.didWake()
        }
        takeEnderObservers.append((wake, token))
    }

    private func removeTakeEnders() {
        for (center, token) in takeEnderObservers { center.removeObserver(token) }
        takeEnderObservers = []
    }

    private func endTake(_ reason: DictationStopReason) {
        guard isRecording else { return }
        stopAndTranscribe(reason: reason)
    }

    private func didWake() {
        absences += 1
        // A sleep whose notice never came: the clocks show it.
        if isRecording { stopAndTranscribe(reason: .sleptDuringTake); return }
        guard audioAwaitingWake != nil else { return }
        if let reason = audioAwaitingWake?.reason {
            showHUD(DictationGuard.notice(for: reason), style: .error, autoHide: 6)
        }
        sendParkedAudio()
    }

    /// The audio of a take that sleep ended goes to the voice history once the server answers.
    private func sendParkedAudio() {
        guard let parked = audioAwaitingWake, let port = portProvider() else { return }
        audioAwaitingWake = nil
        transcribe(audio: parked.data, port: port, ticket: Ticket(outcome: .historyOnly, reason: parked.reason,
                                                             stoppedAt: DictationClock.now(), absencesAtStop: absences))
    }

    private func keepDisplayAwake(_ on: Bool) {
        if on, displayAwake == 0 {
            var id: IOPMAssertionID = 0
            if IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
                                           IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                           "Walnut dictation is listening" as CFString, &id) == kIOReturnSuccess {
                displayAwake = id
            }
        } else if !on, displayAwake != 0 {
            IOPMAssertionRelease(displayAwake)
            displayAwake = 0
        }
    }

    func unregisterHotKey() {
        if let ref = hotKeyRef { UnregisterEventHotKey(ref); hotKeyRef = nil }
        if let handler = eventHandler { RemoveEventHandler(handler); eventHandler = nil }
        stopFnMonitor()
        removeTakeEnders()
        keepDisplayAwake(false)
        releaseMedia()
        activeDictation = nil
    }

    // MARK: - Double-tap Fn

    /// Starts watching for a double Fn tap if the user turned it on and macOS has
    /// granted Input Monitoring. Silent no-op otherwise, so ⌃⌥⌘D is unaffected.
    func startFnMonitorIfEnabled() {
        guard Self.doubleTapFnEnabled, fnMonitor == nil else { return }
        guard CGPreflightListenEventAccess() else {
            DesktopLogger.shared.log("dictation_fn_monitor_unauthorized", fields: [:])
            return
        }
        fnMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged]) { [weak self] event in
            self?.handleFlagsChanged(event)
        }
        DesktopLogger.shared.log("dictation_fn_monitor_started", fields: [:])
    }

    func stopFnMonitor() {
        if let monitor = fnMonitor { NSEvent.removeMonitor(monitor); fnMonitor = nil }
        lastFnPressAt = 0
    }

    /// Turns the gesture on or off, asking macOS for Input Monitoring the first
    /// time. Returns whether it is now actually listening.
    @discardableResult
    func setDoubleTapFn(_ enabled: Bool) -> Bool {
        Self.doubleTapFnEnabled = enabled
        guard enabled else {
            stopFnMonitor()
            return false
        }
        guard CGPreflightListenEventAccess() else {
            // Opens System Settings on the right pane. macOS only prompts once per
            // app version, so tell the user where to look either way.
            CGRequestListenEventAccess()
            showHUD("Allow Walnut under System Settings, Privacy and Security, Input Monitoring, then reopen Walnut",
                    style: .error, autoHide: 8)
            return false
        }
        startFnMonitorIfEnabled()
        return fnMonitor != nil
    }

    private func handleFlagsChanged(_ event: NSEvent) {
        // keyCode 63 is the physical Fn key. Filtering on it matters: arrow keys
        // and the F-row also carry .function in their modifier flags, so testing
        // the flag alone would fire on Fn+Left and friends.
        guard event.keyCode == 63 else { return }
        let flags = event.modifierFlags
        // Press, not release.
        guard flags.contains(.function) else { return }
        // A chord like Fn+Shift is someone reaching for a different shortcut.
        guard flags.intersection([.command, .option, .control, .shift]).isEmpty else { return }

        let now = event.timestamp
        if now - lastFnPressAt <= doubleTapWindow {
            lastFnPressAt = 0
            DispatchQueue.main.async { [weak self] in self?.toggle(trigger: "fn-double-tap") }
            return
        }
        lastFnPressAt = now
    }

    // MARK: - Recording

    /// `trigger` goes in the log, so a take nobody meant to start can be traced to its key.
    func toggle(trigger: String = "menu") {
        if isRecording { stopAndTranscribe(reason: .userStop) } else { startRecording(trigger: trigger) }
    }

    private func startRecording(trigger: String) {
        guard portProvider() != nil else {
            showHUD("Walnut server is not ready yet", style: .error, autoHide: 2.5)
            return
        }
        // Ask once; macOS shows its own prompt because the bundle declares
        // NSMicrophoneUsageDescription. A denial is reported rather than silent.
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard granted else {
                    self.showHUD("Microphone access denied — enable Walnut under System Settings, Privacy and Security, Microphone",
                                 style: .error, autoHide: 6)
                    return
                }
                self.beginCapture(trigger: trigger)
            }
        }
    }

    private func beginCapture(trigger: String) {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("walnut-dictation-\(UUID().uuidString).m4a")
        // 16 kHz mono matches what the STT engines resample to anyway, so this
        // keeps the upload small without throwing away anything they would use.
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]
        // Music off before the mic opens, so it is not under the first words.
        holdMedia()
        do {
            let rec = try AVAudioRecorder(url: url, settings: settings)
            rec.isMeteringEnabled = true
            guard rec.record() else {
                releaseMedia()
                showHUD("Could not start recording", style: .error, autoHide: 3)
                return
            }
            recorder = rec
            recordingURL = url
            takeStartedAt = DictationClock.now()
            observeTakeEnders()
            keepDisplayAwake(true)
            // A take sleep ended and no wake could send yet goes now, never dropped.
            sendParkedAudio()
            showWaveformHUD()
            startMeterTimer()
            // Load the models while the user is talking, not after they stop.
            fireAndForget(path: "/api/stt/warmup")
            if Self.polishEnabled { fireAndForget(path: "/api/stt/cleanup/warmup") }
            let work = DispatchWorkItem { [weak self] in
                guard let self = self, self.isRecording else { return }
                self.stopAndTranscribe(reason: .timeLimit)
            }
            autoStopWork = work
            // wallDeadline: a plain deadline's clock stops in sleep, which let one take
            // run an hour past its cap (DictationGuard).
            DispatchQueue.main.asyncAfter(wallDeadline: .now() + DictationGuard.maxRecordingSeconds, execute: work)
            DesktopLogger.shared.log("dictation_started", fields: ["trigger": trigger])
        } catch {
            releaseMedia()
            showHUD("Could not start recording: \(error.localizedDescription)", style: .error, autoHide: 4)
        }
    }

    // MARK: - Music while dictating

    private func holdMedia() {
        releaseMedia()
        let id = "mac-dictation-" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        mediaHoldID = id
        postMediaHold(id: id, action: "hold")
        mediaHoldTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            guard let self = self, let id = self.mediaHoldID else { return }
            self.postMediaHold(id: id, action: "hold")
        }
    }

    /// Safe to call when nothing is held. The server ignores a renew that lands after it.
    func releaseMedia() {
        mediaHoldTimer?.invalidate()
        mediaHoldTimer = nil
        guard let id = mediaHoldID else { return }
        mediaHoldID = nil
        postMediaHold(id: id, action: "release")
    }

    private func postMediaHold(id: String, action: String) {
        guard let port = portProvider(),
              let url = URL(string: "http://127.0.0.1:\(port)/api/stt/media-hold") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 5
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["id": id, "action": action, "source": "mac-dictation"])
        URLSession.shared.dataTask(with: req).resume()
    }

    private func startMeterTimer() {
        meterTimer?.invalidate()
        // 20 Hz matches the bar animation duration; faster looks jittery.
        // .common: it keeps running (and checking the clocks) while a menu is open.
        let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
            guard let self = self, let rec = self.recorder else { return }
            if let start = self.takeStartedAt,
               let reason = DictationGuard.reasonToStop(start: start, now: DictationClock.now()) {
                self.stopAndTranscribe(reason: reason)
                return
            }
            rec.updateMeters()
            let db = rec.averagePower(forChannel: 0)
            // Speech sits roughly between -50 dB (quiet room) and -8 dB (loud);
            // map that band to 0…1 so the bars use their full height.
            let level = max(0, min(1, (CGFloat(db) + 50) / 42))
            self.hud?.pushLevel(level)
        }
        RunLoop.main.add(timer, forMode: .common)
        meterTimer = timer
    }

    private func stopMeterTimer() {
        meterTimer?.invalidate()
        meterTimer = nil
    }

    private func fireAndForget(path: String) {
        guard let port = portProvider(),
              let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 10
        URLSession.shared.dataTask(with: req).resume()
    }

    private func stopAndTranscribe(reason: DictationStopReason) {
        autoStopWork?.cancel()
        autoStopWork = nil
        stopMeterTimer()
        releaseMedia()
        keepDisplayAwake(false)
        guard let rec = recorder, let url = recordingURL else { return }
        rec.stop()
        recorder = nil
        recordingURL = nil
        let start = takeStartedAt ?? DictationClock.now()
        takeStartedAt = nil
        let now = DictationClock.now()
        let outcome = DictationGuard.outcome(for: reason, start: start, now: now)
        // The notice and the log name what really happened (a sleep beats the overdue cap).
        let reason = DictationGuard.effectiveReason(reason, start: start, now: now)
        DesktopLogger.shared.log("dictation_take_ended", fields: ["reason": reason.rawValue, "outcome": "\(outcome)"])

        guard let data = try? Data(contentsOf: url), !data.isEmpty else {
            try? FileManager.default.removeItem(at: url)
            if DictationGuard.sendsAfterWake(reason) { hud?.hide() } else {
                showHUD("No audio captured", style: .error, autoHide: 3)
            }
            return
        }
        try? FileManager.default.removeItem(at: url)
        DesktopLogger.shared.log("dictation_stopped", fields: ["bytes": String(data.count)])
        if outcome == .historyOnly && DictationGuard.sendsAfterWake(reason) {
            // The Mac is going to sleep: the upload waits for the wake, and the HUD goes now
            // so the lid opens on no recording pill.
            audioAwaitingWake = (data, reason)
            hud?.hide()
            return
        }
        guard let port = portProvider() else {
            showHUD("Walnut server went away", style: .error, autoHide: 3)
            return
        }
        if outcome == .historyOnly {
            showHUD(DictationGuard.notice(for: reason), style: .error, autoHide: 6)
        } else {
            showHUD("Transcribing…", style: .working, autoHide: nil)
        }
        transcribe(audio: data, port: port, ticket: Ticket(outcome: outcome, reason: reason, stoppedAt: now, absencesAtStop: absences))
    }

    // MARK: - Transcription

    /// Sends the take to the server, which keeps every take in its voice history. Only a
    /// take whose outcome allows it goes on to the clipboard or the app in front.
    private func transcribe(audio: Data, port: Int, ticket: Ticket) {
        let outcome = ticket.outcome, reason = ticket.reason
        guard let endpoint = URL(string: "http://127.0.0.1:\(port)/api/stt/transcribe") else { return }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // m4a is in the server's allowed-format list, and it converts with ffmpeg
        // exactly as it does for the browser's webm.
        let body: [String: Any] = ["audio": audio.base64EncodedString(), "format": "m4a"]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        // Generous: a cold model load plus a long clip. The HUD stays up meanwhile.
        req.timeoutInterval = 300

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if outcome == .historyOnly {
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    DesktopLogger.shared.log("dictation_history_only",
                                             fields: ["reason": reason.rawValue, "status": String(status)])
                    return
                }
                if let error = error {
                    DesktopLogger.shared.log("dictation_failed", fields: ["reason": error.localizedDescription])
                    self.showHUD("Transcription failed: \(error.localizedDescription)", style: .error, autoHide: 5)
                    return
                }
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                guard status == 200 else {
                    let detail = json?["error"] as? String ?? "HTTP \(status)"
                    DesktopLogger.shared.log("dictation_failed", fields: ["reason": detail])
                    self.showHUD("Transcription failed: \(detail)", style: .error, autoHide: 5)
                    return
                }
                let text = (json?["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                guard !text.isEmpty else {
                    // The audio is still in Walnut's recording history for a Redo.
                    // Usually means the mic picked up near-silence, so say so here:
                    // an unlogged empty result is very hard to tell from a crash.
                    DesktopLogger.shared.log("dictation_empty", fields: [:])
                    self.showHUD("Nothing was transcribed — check the microphone input level",
                                 style: .error, autoHide: 4)
                    return
                }
                self.maybePolish(text, port: port) { final, polished in
                    DispatchQueue.main.async {
                        self.deliver(final, polished: polished, ticket: ticket)
                    }
                }
            }
        }.resume()
    }

    // MARK: - Polish

    /// Runs the optional local cleanup pass. Always calls back with usable text:
    /// the server returns the original on any guardrail rejection, and this
    /// method falls back to the raw transcript on any transport failure — the
    /// polish pass may only ever improve the result, never delay or lose it.
    private func maybePolish(_ text: String, port: Int, completion: @escaping (String, Bool) -> Void) {
        guard Self.polishEnabled,
              let endpoint = URL(string: "http://127.0.0.1:\(port)/api/stt/cleanup") else {
            completion(text, false)
            return
        }
        showHUD("Polishing…", style: .working, autoHide: nil)
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text])
        // Polish is a bonus pass — if the local model is still loading, the raw
        // transcript must not wait behind it for long.
        req.timeoutInterval = 20
        URLSession.shared.dataTask(with: req) { data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let cleaned = (json?["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let applied = json?["applied"] as? Bool ?? false
            if status == 200 && !cleaned.isEmpty {
                completion(cleaned, applied)
            } else {
                completion(text, false)
            }
        }.resume()
    }

    // MARK: - Delivery

    private func deliver(_ text: String, polished: Bool, ticket: Ticket) {
        let reason = ticket.reason
        guard DictationGuard.mayDeliver(stoppedAt: ticket.stoppedAt, now: DictationClock.now(),
                                        absencesAtStop: ticket.absencesAtStop, absencesNow: absences) else {
            DesktopLogger.shared.log("dictation_held_back", fields: ["chars": String(text.count), "reason": reason.rawValue])
            showHUD(DictationGuard.heldBackNotice, style: .error, autoHide: 6)
            return
        }
        let preview = text.count > 60 ? String(text.prefix(60)) + "…" : text
        if ticket.outcome == .clipboardOnly {
            // The person did not press stop, so they may not be at the keyboard: the
            // words never go into whatever app happens to be in front.
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            showHUD("\(DictationGuard.notice(for: reason)): \(preview)", style: .done, autoHide: 6)
            DesktopLogger.shared.log("dictation_copied",
                                     fields: ["chars": String(text.count), "polished": String(polished), "reason": reason.rawValue])
            return
        }
        let wantType = Self.typeIntoAppEnabled
        // Clipboard wins when both are off: dictating into nothing would look
        // like the feature broke.
        let wantCopy = Self.copyToClipboardEnabled || !wantType
        var copied = false
        if wantCopy {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            copied = true
        }
        if wantType {
            if AXIsProcessTrusted(), typeText(text) {
                showHUD(copied ? "Inserted and copied: \(preview)" : "Inserted: \(preview)",
                        style: .done, autoHide: 4)
                DesktopLogger.shared.log("dictation_inserted",
                                         fields: ["chars": String(text.count), "polished": String(polished)])
                return
            }
            // No Accessibility grant (or event posting failed): the text must
            // not be lost, so it goes to the clipboard with an explanation.
            if !copied {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
            DesktopLogger.shared.log("dictation_type_unavailable", fields: [:])
            showHUD("Copied — grant Accessibility (System Settings, Privacy and Security) to insert into apps",
                    style: .done, autoHide: 6)
            return
        }
        showHUD("Copied: \(preview)", style: .done, autoHide: 4)
        DesktopLogger.shared.log("dictation_copied",
                                 fields: ["chars": String(text.count), "polished": String(polished)])
    }

    /// Types text into the focused app by synthesizing keyboard events that
    /// carry the unicode payload directly (no key codes, so it works for any
    /// language and any layout). Requires Accessibility; the caller checks.
    /// Chunked because keyboardSetUnicodeString truncates beyond 20 UTF-16
    /// units per event.
    private func typeText(_ text: String) -> Bool {
        guard let source = CGEventSource(stateID: .combinedSessionState) else { return false }
        let units = Array(text.utf16)
        var index = 0
        while index < units.count {
            let chunk = Array(units[index..<min(index + 20, units.count)])
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
                return false
            }
            chunk.withUnsafeBufferPointer { buf in
                down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buf.baseAddress)
                up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buf.baseAddress)
            }
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)
            index += 20
            // Slow consumers (Electron apps, terminals) drop events posted
            // back-to-back; 3ms per 20 units is imperceptible (75ms for 500 chars).
            usleep(3000)
        }
        return true
    }

    // MARK: - HUD

    private func showHUD(_ message: String, style: DictationHUD.Style, autoHide: TimeInterval?) {
        if hud == nil { hud = DictationHUD() }
        hud?.show(message, style: style, autoHide: autoHide)
    }

    private func showWaveformHUD() {
        if hud == nil { hud = DictationHUD() }
        hud?.showWaveform()
    }
}

/**
 * Floating status panel at the bottom of the active screen (with a small gap),
 * where macOS's own dictation pill lives — that is where users' eyes already go.
 * While recording it is a dark pill with live waveform bars driven by the mic's
 * metering; for every other state it is a text pill.
 *
 * It is a non-activating panel on purpose: dictation is used while another app
 * has focus, and stealing focus to say "Listening…" would defeat the point.
 */
final class DictationHUD {
    enum Style {
        case recording, working, done, error

        var accent: NSColor {
            switch self {
            case .recording: return NSColor.systemRed
            case .working: return NSColor.systemGray
            case .done: return NSColor.systemGreen
            case .error: return NSColor.systemOrange
            }
        }
    }

    private var panel: NSPanel?
    private var container: NSView?
    private var label: NSTextField?
    private var dot: NSView?
    private var waveContainer: NSView?
    private var bars: [CALayer] = []
    private var levels: [CGFloat]
    private var hideWork: DispatchWorkItem?
    /// The card a message shows in (NoticeCardView); the waveform pill is `container`.
    private var noticeCard: NoticeCardView?

    private let barCount = 26
    private let barWidth: CGFloat = 3
    private let barGap: CGFloat = 2.5
    private let waveHeight: CGFloat = 36
    private let messageSize = NSSize(width: 380, height: 44)
    /// Gap between the HUD and the bottom edge of the visible screen area.
    private let bottomGap: CGFloat = 26

    init() {
        levels = Array(repeating: 0, count: barCount)
    }

    // MARK: Waveform mode (recording)

    func showWaveform() {
        buildIfNeeded()
        hideWork?.cancel()
        levels = Array(repeating: 0, count: barCount)
        let dotSpan: CGFloat = 24
        let barsSpan = CGFloat(barCount) * (barWidth + barGap) - barGap
        let width = dotSpan + barsSpan + 18
        if let c = container, panel?.contentView !== c { panel?.contentView = c }
        setPanelSize(NSSize(width: width, height: waveHeight))
        // Dark pill reads as "live" and matches the system dictation indicator.
        container?.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.82).cgColor
        container?.layer?.borderColor = NSColor.white.withAlphaComponent(0.12).cgColor
        label?.isHidden = true
        waveContainer?.isHidden = false
        dot?.isHidden = false
        dot?.layer?.backgroundColor = Style.recording.accent.cgColor
        dot?.frame = NSRect(x: 12, y: (waveHeight - 9) / 2, width: 9, height: 9)
        waveContainer?.frame = NSRect(x: dotSpan, y: 0, width: barsSpan, height: waveHeight)
        renderBars()
        layout()
        panel?.orderFrontRegardless()
    }

    /// Feed one metering sample (0…1). The history scrolls left so the pill
    /// reads as a live waveform, not a symmetric VU meter.
    func pushLevel(_ level: CGFloat) {
        guard waveContainer?.isHidden == false else { return }
        levels.removeFirst()
        levels.append(level)
        renderBars()
    }

    private func renderBars() {
        guard let wave = waveContainer else { return }
        if bars.count != barCount {
            bars.forEach { $0.removeFromSuperlayer() }
            bars = (0..<barCount).map { _ in
                let bar = CALayer()
                bar.backgroundColor = NSColor.white.withAlphaComponent(0.92).cgColor
                bar.cornerRadius = barWidth / 2
                wave.layer?.addSublayer(bar)
                return bar
            }
        }
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.05)
        for (i, bar) in bars.enumerated() {
            let height = 3 + levels[i] * (waveHeight - 16)
            bar.frame = CGRect(x: CGFloat(i) * (barWidth + barGap),
                               y: (waveHeight - height) / 2,
                               width: barWidth,
                               height: height)
        }
        CATransaction.commit()
    }

    func hide() {
        hideWork?.cancel()
        panel?.orderOut(nil)
    }

    // MARK: Message mode (transcribing / done / error)

    func show(_ message: String, style: Style, autoHide: TimeInterval?) {
        buildIfNeeded()
        guard let p = panel else { return }
        // A message is a notice: the same card as every Walnut notice (NoticeCardView), at the
        // bottom left where every notice shows. Only the live waveform stays a pill of its own.
        let card: NoticeCardView
        if let made = noticeCard {
            card = made
        } else {
            card = NoticeCardView(blending: .behindWindow)
            // Its width is the HUD's; its height follows its words (one or two lines).
            card.widthAnchor.constraint(equalToConstant: messageSize.width).isActive = true
            noticeCard = card
        }
        let face = Self.face(of: message, style: style)
        card.set(title: "Dictation", status: face.status, tone: face.tone, line: face.line, symbol: face.symbol)
        let width = messageSize.width
        card.layoutSubtreeIfNeeded()
        let fit = card.fittingSize
        if p.contentView !== card { p.contentView = card }
        let height = max(44, ceil(fit.height))
        p.setFrame(NSRect(x: p.frame.minX, y: p.frame.minY, width: width, height: height), display: false)
        layout(bottomLeft: true)
        p.orderFrontRegardless()
        hideWork?.cancel()
        guard let seconds = autoHide else { return }
        let work = DispatchWorkItem { [weak self] in self?.panel?.orderOut(nil) }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    /// How a dictation message reads on the card: "Inserted: words" is the status "Inserted" and the
    /// words; a step on its way is its own status; a failure says so and why.
    static func face(of message: String, style: Style) -> (status: String, line: String, tone: NoticeCardView.Tone, symbol: String) {
        switch style {
        case .recording: return ("Listening", "", .live, "mic.fill")
        case .working: return (message, "", .live, "waveform")
        case .done:
            if let r = message.range(of: ": ") {
                return (String(message[..<r.lowerBound]), String(message[r.upperBound...]), .ok, "checkmark")
            }
            return ("Done", message, .ok, "checkmark")
        case .error: return ("Not done", message, .warn, "exclamationmark.triangle.fill")
        }
    }

    // MARK: Plumbing

    private func buildIfNeeded() {
        guard panel == nil else { return }
        let p = NSPanel(contentRect: NSRect(origin: .zero, size: messageSize),
                        styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        p.isFloatingPanel = true
        p.level = .statusBar
        p.hidesOnDeactivate = false
        p.isOpaque = false
        p.backgroundColor = .clear
        p.ignoresMouseEvents = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        let c = NSView(frame: p.contentView!.bounds)
        c.autoresizingMask = [.width, .height]
        c.wantsLayer = true
        c.layer?.cornerRadius = 11
        c.layer?.borderWidth = 1
        c.layer?.shadowOpacity = 0.22
        c.layer?.shadowRadius = 10
        c.layer?.shadowOffset = CGSize(width: 0, height: -2)

        let d = NSView(frame: NSRect(x: 14, y: 18, width: 9, height: 9))
        d.wantsLayer = true
        d.layer?.cornerRadius = 4.5
        c.addSubview(d)
        dot = d

        let l = NSTextField(labelWithString: "")
        l.font = .systemFont(ofSize: 12.5)
        l.lineBreakMode = .byTruncatingTail
        c.addSubview(l)
        label = l

        let w = NSView(frame: .zero)
        w.wantsLayer = true
        w.isHidden = true
        c.addSubview(w)
        waveContainer = w

        p.contentView = c
        container = c
        panel = p
    }

    private func setPanelSize(_ size: NSSize) {
        guard let p = panel else { return }
        var frame = p.frame
        frame.size = size
        p.setFrame(frame, display: false)
        // The pill mode is fully rounded; the wider message pill keeps softer corners.
        container?.layer?.cornerRadius = size.height == waveHeight ? waveHeight / 2 : 11
    }

    /// On whichever screen has the mouse, so it shows where the user is working on a
    /// multi-display setup: the live waveform bottom-centre (as the system's own dictation pill),
    /// a message card at the bottom left, where every Walnut notice shows.
    private func layout(bottomLeft: Bool = false) {
        guard let p = panel else { return }
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        let size = p.frame.size
        p.setFrameOrigin(bottomLeft
            ? NoticeCardView.bottomLeftOrigin(in: frame)
            : NSPoint(x: frame.midX - size.width / 2, y: frame.minY + bottomGap))
    }
}
