import Cocoa
import WebKit

// MARK: - WebContent watchdog: runtime
//
// Samples the page process behind the window once a minute, reports it (the
// app's own desktop.log AND the server log, so `walnut-logs.sh desktop` shows
// the curve next to everything else), and asks WebContentPolicy whether to
// replace the process. The replacement itself is the app delegate's job
// (`recycle`): it tears the WKWebView down and builds a new one at the same
// URL, which is the only way to get a NEW WebContent process. A memory recycle
// always swaps the process, since a reload stopped freeing the page's memory
// (2026-12-03, 12-09); a deploy reloads the page in its own process instead
// (WebContentPolicy.replacesProcess).

final class WebContentWatchdog {
    /// Re-read every sample so `defaults write` tunes a running app: no relaunch
    /// to lower a threshold on a small-memory Mac (or to test the swap).
    private let policyProvider: () -> WebContentPolicy
    private var state = WebContentWatchdogState()
    private var timer: Timer?
    private weak var webView: WKWebView?
    private weak var window: NSWindow?
    private var processStartedAt = Date()
    private var lastPid: pid_t = 0
    private var loadedBundle: String?
    private var servedBundle: String?
    private var recycleInFlight = false
    /// Counts the page loads this watchdog was told about (`attach`, `pageReloaded`). A callback
    /// that started before the latest one (a reload deadline, a page's answer, a crash reload)
    /// sees a newer value and does nothing: the same web view may now show another load.
    private var generation = 0
    private var reportedNoPid = false
    /// True while the server answers but cannot serve the web app.
    private var serverPageBroken = false
    /// Page-process crashes in the last ten minutes, for reload backoff.
    private var crashTimes: [Date] = []
    /// The last full sample, so the pause check between samples can ask the
    /// policy again without reading the footprint every two seconds.
    private var lastSample: WebContentSample?
    private var lastFields: [String: String] = [:]
    private var pauseTimer: Timer?
    private var notice = MemoryNoticeState()
    private var noticeView: MemoryNoticeView?
    /// When this process's footprint breakdown was last logged, and at what level.
    private var breakdowns = BreakdownCadence()
    /// What the page's last answer about unsaved text holds a swap back with (UnsavedHold).
    private var unsavedHold = UnsavedHold()

    private static var e2eNoticesShown = 0
    private let portProvider: () -> Int?
    /// The app's swap to a new page process: false when it did not start one (a sheet on the
    /// window, no server, a swap already emptying the page), so the next sample can try again.
    private let recycle: (RecycleReason, WebContentSample) -> Bool

    init(policyProvider: @escaping () -> WebContentPolicy,
         portProvider: @escaping () -> Int?,
         recycle: @escaping (RecycleReason, WebContentSample) -> Bool) {
        self.policyProvider = policyProvider
        self.portProvider = portProvider
        self.recycle = recycle
    }

    /// Called every time the delegate creates a web view (first load and every recycle).
    func attach(webView: WKWebView, window: NSWindow) {
        self.webView = webView
        self.window = window
        processStartedAt = Date()
        lastPid = 0
        loadedBundle = nil
        recycleInFlight = false
        generation += 1
        resetForNewProcess()
        if timer == nil && WebContentPolicy.isEnabled(UserDefaults.standard) {
            let interval = policyProvider().sampleInterval
            let t = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
                self?.tick()
            }
            t.tolerance = interval / 6
            timer = t
        }
    }

    /// The app loaded the page again in the process it has (a server found again after a
    /// restart): the same process, so what was learnt about it stays (its age, the swap budget);
    /// only what belongs to the page goes, and the page boots like after a reload.
    func pageReloaded(webView: WKWebView, window: NSWindow) {
        guard self.webView === webView else { return attach(webView: webView, window: window) }
        self.window = window
        loadedBundle = nil
        recycleInFlight = false
        generation += 1
        state.recordReload(at: Date())
        stopPauseCheck()
        lastSample = nil
        notice.pageLoadedAgain()
        removeNotice()
        breakdowns = BreakdownCadence()
        unsavedHold = UnsavedHold()
    }

    /// The page finished loading: remember which bundle it runs so a later
    /// deploy is detectable by comparing against what the server serves now.
    func pageDidFinishLoading() {
        guard let webView else { return }
        webView.evaluateJavaScript(
            "(() => { for (const s of document.scripts) { if (s.src) { const m = /assets\\/index-([A-Za-z0-9_-]+)\\.js/.exec(s.src); if (m) return m[1]; } } return null; })()"
        ) { [weak self, weak webView] result, _ in
            guard let self, let webView, self.webView === webView, let id = result as? String else { return }
            self.loadedBundle = id
            self.servedBundle = id
        }
    }

    /// WebKit killed or lost the page process (OOM jetsam, crash). Reload with a
    /// short backoff; a process that keeps dying is reported every time, and
    /// the server log shows the pattern instead of a silently blank window.
    func pageProcessDidTerminate() {
        guard let webView else { return }
        let now = Date()
        crashTimes = crashTimes.filter { now.timeIntervalSince($0) < 600 }
        crashTimes.append(now)
        let delay = min(60.0, pow(2.0, Double(crashTimes.count - 1)))
        let fields = [
            "crashesLast10m": String(crashTimes.count),
            "reloadInSec": String(Int(delay)),
            "processAgeMin": String(Int(now.timeIntervalSince(processStartedAt) / 60)),
            "lastFootprintMB": lastPid > 0 ? (WebContentProcess.physFootprint(lastPid).map { String(megabytes($0)) } ?? "?") : "?",
        ]
        DesktopLogger.shared.log("webcontent_terminated", fields: fields)
        postToServer(level: "error", message: "page process terminated by WebKit, reloading", fields: fields)
        processStartedAt = now
        lastPid = 0
        resetForNewProcess()
        let gen = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak webView] in
            guard let self, self.generation == gen else { return }
            webView?.reload()
        }
    }

    deinit {
        timer?.invalidate()
        pauseTimer?.invalidate()
    }

    /// A new page process: nothing measured about the old one applies to it.
    private func resetForNewProcess() {
        stopPauseCheck()
        lastSample = nil
        lastFields = [:]
        notice.reset()
        removeNotice()
        breakdowns = BreakdownCadence()
        unsavedHold = UnsavedHold()
        state.forgetReloads()
    }

    // MARK: Sampling

    private func tick() {
        guard let webView, let window, !recycleInFlight, !webView.isLoading else { return }
        guard let pid = WebContentProcess.pid(webView), let bytes = WebContentProcess.physFootprint(pid) else {
            if !reportedNoPid {
                reportedNoPid = true
                DesktopLogger.shared.log("webcontent_sample_unavailable")
            }
            return
        }
        if pid != lastPid {
            // A pid we have not seen is a process we did not time: WebKit
            // replaced it behind our back (or this is the first sample).
            if lastPid != 0 {
                processStartedAt = Date()
                resetForNewProcess()
            }
            lastPid = pid
        }
        refreshServedBundle()

        let now = Date()
        // On screen = someone could be looking at it. Hidden app, minimized or
        // fully covered window: the swap is invisible, so the idle gate is moot.
        let visible = Self.windowVisible(window)
        let sample = WebContentSample(
            footprintBytes: bytes,
            processAge: now.timeIntervalSince(processStartedAt),
            userIdle: Self.userIdleSeconds(),
            windowVisible: visible,
            bundleStale: loadedBundle != nil && servedBundle != nil && loadedBundle != servedBundle
        )
        let policy = policyProvider()
        let level = policy.level(for: bytes)
        var fields = [
            "pid": String(pid),
            "footprintMB": String(megabytes(bytes)),
            "level": level.rawValue,
            "processAgeMin": String(Int(sample.processAge / 60)),
            "idleSec": String(Int(sample.userIdle)),
            "visible": String(sample.windowVisible),
        ]
        if let loadedBundle { fields["bundle"] = loadedBundle }
        if sample.bundleStale, let servedBundle { fields["servedBundle"] = servedBundle }

        if state.shouldReport(level: level, policy: policy) {
            DesktopLogger.shared.log("webcontent_sample", fields: fields)
            let serverLevel = level == .normal ? "info" : (level == .high ? "warn" : "error")
            postToServer(level: serverLevel, message: "page process footprint \(megabytes(bytes))MB (\(level.rawValue))", fields: fields)
        }

        lastSample = sample
        lastFields = fields
        state.noteSample(at: now, wakeGap: policy.wakeGap)
        if breakdowns.due(level: level, now: now) { logBreakdown(pid: pid, level: level, fields: fields) }
        decide(sample: sample, level: level, fields: fields, policy: policy, now: now)
    }

    /// One verdict, acted on: logged when it is news, the swap started, the pause
    /// check armed while a memory swap waits for the user's next pause, and the
    /// notice shown while a critical page stays.
    private func decide(sample: WebContentSample, level: FootprintLevel, fields: [String: String],
                        policy: WebContentPolicy, now: Date) {
        var fields = fields
        let verdict = unsavedHold.gate(policy.verdict(for: sample, state: state, now: now), now: now)
        if state.shouldReportSuppression(verdict), case let .suppressed(reason, why) = verdict {
            fields["reason"] = reason.rawValue
            fields["why"] = why
            DesktopLogger.shared.log("webcontent_recycle_suppressed", fields: fields)
            postToServer(level: "warn", message: "page process recycle held back (\(why))", fields: fields)
        }
        if policy.wantsPauseCheck(verdict) { startPauseCheck(policy) } else { stopPauseCheck() }
        guard case let .recycle(reason) = verdict else {
            updateNotice(level: level, tier: policy.noticeTier(for: sample.footprintBytes), verdict: verdict, now: now)
            return
        }
        // The notice stays as it is until the swap either happens (it goes with
        // the old view) or is held by unsaved text (startRecycle shows it).
        startRecycle(reason, sample: sample, level: level, fields: fields, origin: "watchdog")
    }

    /// Asks the page about unsaved text, then swaps the process. `origin` is who
    /// asked: the watchdog (counted against the hourly budget, held by unsaved
    /// text) or the person's click on the notice (`notice`, already confirmed).
    private func startRecycle(_ reason: RecycleReason, sample: WebContentSample, level: FootprintLevel,
                              fields: [String: String], origin: String, ignoreUnsaved: Bool = false) {
        guard !recycleInFlight else { return }
        var fields = fields
        recycleInFlight = true
        stopPauseCheck()
        // The person confirmed the loss (Reload Anyway): swap without asking the
        // page again, which may be the very thing that does not answer.
        let gen = generation
        let ask: (@escaping (UnsavedAnswer) -> Void) -> Void = ignoreUnsaved
            ? { $0(.clean) }
            : { [weak self] done in
                guard let self else { return }
                self.checkUnsavedWork(reload: true, late: { [weak self] late in
                    guard let self, self.generation == gen else { return }
                    self.unsavedHold.lateAnswer(late)
                }, done)
            }
        ask { [weak self, weak webView] answer in
            guard let self, self.generation == gen else { return }
            guard let webView = webView, self.webView === webView else {
                self.recycleInFlight = false
                return
            }
            let policy = self.policyProvider()
            let now = Date()
            let wasUnsaved = self.unsavedHold.why == "unsaved_work"
            let outcome: WatchdogVerdict = ignoreUnsaved ? .recycle(reason)
                : self.unsavedHold.answered(answer, reason: reason, now: now, interval: policy.sampleInterval)
            if case let .suppressed(_, why) = outcome {
                self.recycleInFlight = false
                fields["reason"] = reason.rawValue
                fields["why"] = why
                if self.state.shouldReportSuppression(outcome) {
                    DesktopLogger.shared.log("webcontent_recycle_suppressed", fields: fields)
                }
                // What the page holds, said once per hold: 2026-11-30's twelve hours of "unsaved"
                // never said what was unsaved.
                if !wasUnsaved && why == "unsaved_work" { self.logUnsavedItems(fields) }
                self.updateNotice(level: level, tier: policy.noticeTier(for: sample.footprintBytes), verdict: outcome, now: now)
                return
            }
            // Past UnsavedHold.unansweredBound a page that never answers is swapped anyway: say so.
            if answer != .clean && !ignoreUnsaved { fields["pageAnswer"] = answer.rawValue }
            // The window was off screen at the sample; the page's answer took up to
            // pageAnswerDeadline. Back on screen now, the swap waits again (WebContentPolicy.verdict).
            if origin == "watchdog" && reason == .footprint, let window = self.window, Self.windowVisible(window) {
                self.recycleInFlight = false
                let back = WatchdogVerdict.suppressed(reason, why: "swap_waits_hidden")
                if self.state.shouldReportSuppression(back) {
                    fields["reason"] = reason.rawValue
                    fields["why"] = "swap_waits_hidden"
                    fields["visible"] = "true"
                    DesktopLogger.shared.log("webcontent_recycle_suppressed", fields: fields)
                }
                return
            }
            let newProcess = policy.replacesProcess(reason)
            fields["reason"] = reason.rawValue
            fields["origin"] = origin
            fields["how"] = newProcess ? "new_process" : "reload"
            DesktopLogger.shared.log("webcontent_recycled", fields: fields)
            self.postToServer(level: "warn", message: "page process recycled (\(reason.rawValue), \(megabytes(sample.footprintBytes))MB)", fields: fields)
            // A deploy's reload in place is cheap: only a watchdog's process swap spends the hourly budget.
            if newProcess { self.swapProcess(reason, sample, spendsBudget: origin == "watchdog") } else { self.reloadInPlace(reason, sample, webView) }
        }
    }

    /// The app swaps the page process. One it did not start (a sheet on the window, no server, a
    /// swap already emptying the page) spends no budget and leaves the next sample free to try.
    private func swapProcess(_ reason: RecycleReason, _ sample: WebContentSample, spendsBudget: Bool) {
        if recycle(reason, sample) {
            if spendsBudget { state.recordRecycle(at: Date()) }
            return
        }
        recycleInFlight = false
        DesktopLogger.shared.log("webcontent_recycle_not_started", fields: ["reason": reason.rawValue])
    }

    /// A deploy: the same process (WebContentPolicy.replacesProcess), the page loads again from
    /// the server, its pagehide writing drafts on the way out as on any reload.
    /// The loaded bundle is kept: the finished load records the new one, and a reload that fails
    /// leaves the page stale, so the next tick tries again.
    private func reloadInPlace(_ reason: RecycleReason, _ sample: WebContentSample, _ webView: WKWebView) {
        recycleInFlight = false
        // A sheet on the window (a file or print panel, a close being confirmed): not under it.
        guard let window = webView.window, window.attachedSheet == nil else { return }
        state.recordReload(at: Date())
        // What the old page answered does not hold the page loading now (an unanswered run included).
        unsavedHold = UnsavedHold()
        stopPauseCheck()
        lastSample = nil
        breakdowns = BreakdownCadence()
        notice.pageLoadedAgain()
        removeNotice()
        webView.reloadFromOrigin()
        // A process can hang on the reload (a deploy can come to a page at critical memory), and
        // no sample runs while the page loads: a load still going after the deadline gets a new process.
        let deadline = policyProvider().reloadDeadline
        let gen = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + deadline) { [weak self, weak webView] in
            guard let self, self.generation == gen, let webView, self.webView === webView,
                  webView.isLoading, !self.recycleInFlight else { return }
            self.recycleInFlight = true
            DesktopLogger.shared.log("webcontent_recycled", fields: [
                "reason": reason.rawValue, "origin": "reload_timeout", "how": "new_process",
                "reloadDeadlineSec": String(Int(deadline)),
            ])
            self.swapProcess(reason, sample, spendsBudget: true)
        }
    }

    // MARK: Waiting for a pause

    private func startPauseCheck(_ policy: WebContentPolicy) {
        guard pauseTimer == nil else { return }
        let t = Timer.scheduledTimer(withTimeInterval: policy.pauseCheckInterval, repeats: true) { [weak self] _ in
            self?.pauseCheck()
        }
        t.tolerance = policy.pauseCheckInterval / 4
        pauseTimer = t
    }

    private func stopPauseCheck() {
        pauseTimer?.invalidate()
        pauseTimer = nil
    }

    /// The last sample's footprint with the user's input and the window as they
    /// are now: the moment the user pauses (a forced swap) or the window goes off
    /// screen (any memory swap), the swap goes, not at the next minute's sample.
    private func pauseCheck() {
        guard let webView, let window, var sample = lastSample, !recycleInFlight, !webView.isLoading else { return }
        let now = Date()
        sample.userIdle = Self.userIdleSeconds()
        sample.windowVisible = Self.windowVisible(window)
        sample.processAge = now.timeIntervalSince(processStartedAt)
        let policy = policyProvider()
        var fields = lastFields
        fields["idleSec"] = String(Int(sample.userIdle))
        fields["visible"] = String(sample.windowVisible)
        decide(sample: sample, level: policy.level(for: sample.footprintBytes), fields: fields, policy: policy, now: now)
    }

    // MARK: The notice

    private func updateNotice(level: FootprintLevel, tier: Int, verdict: WatchdogVerdict, now: Date) {
        let show = notice.update(level: level, tier: tier, verdict: verdict, now: now)
        guard let webView else { return }
        if !show {
            removeNotice()
            return
        }
        let mb = lastSample.map { megabytes($0.footprintBytes) } ?? 0
        if let view = noticeView, view.superview === webView {
            view.setFootprint(mb)
            return
        }
        let view = MemoryNoticeView(footprintMB: mb,
                                    onReload: { [weak self] in self?.reloadFromNotice() },
                                    onDismiss: { [weak self] in self?.dismissNotice() })
        view.place(in: webView)
        noticeView = view
        makeRoomInPage(for: view)
        // WALNUT_DESKTOP_E2E_NOTICE_CLICK=1,3 (a test knob, README.md; only with
        // WALNUT_DESKTOP_E2E_BACKGROUND): the notices of this run with those numbers
        // press their own Reload Page three seconds after they show, so a test copy
        // runs the click's whole path with nobody's mouse.
        Self.e2eNoticesShown += 1
        let env = ProcessInfo.processInfo.environment
        let clicks = (env["WALNUT_DESKTOP_E2E_NOTICE_CLICK"] ?? "").split(separator: ",").compactMap { Int($0) }
        if env["WALNUT_DESKTOP_E2E_BACKGROUND"] == "1", clicks.contains(Self.e2eNoticesShown) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak view] in view?.pressReload() }
        }
        var fields = lastFields
        if case let .suppressed(reason, why) = verdict {
            fields["reason"] = reason.rawValue
            fields["why"] = why
        }
        DesktopLogger.shared.log("webcontent_notice_shown", fields: fields)
        postToServer(level: "warn", message: "page memory notice shown (\(mb)MB)", fields: fields)
    }

    private func removeNotice() {
        guard noticeView != nil else { return }
        noticeView?.removeFromSuperview()
        noticeView = nil
        makeRoomInPage(for: nil)
    }

    /// The page's own notices sit in its corner stack at the bottom left, just right of its icon
    /// rail; this card is drawn over the page, so it takes the stack's place and the stack stands
    /// on it (a margin under the stack) until it goes, leaving every card of the page in reach.
    private func makeRoomInPage(for view: MemoryNoticeView?) {
        let lift = view.map { Int(ceil($0.fittingSize.height)) + 8 } ?? 0
        let js = """
        (() => {
          const stack = document.querySelector('[data-testid="corner-stack"]');
          if (stack) stack.style.marginBottom = \(lift) > 0 ? '\(lift)px' : '';
          const rail = document.querySelector('.app-shell > .sidebar');
          return rail ? Math.round(rail.getBoundingClientRect().right) : 0;
        })()
        """
        // Through askPage, whose deadline answers even when the page is stuck.
        askPage(js, what: "makeRoom") { [weak view] result in
            guard let right = (result as? NSNumber)?.doubleValue, right > 0 else { return }
            view?.setLeading(CGFloat(right) + 16)
        }
    }

    private func dismissNotice() {
        notice.dismiss(at: Date())
        removeNotice()
        DesktopLogger.shared.log("webcontent_notice_dismissed", fields: lastFields)
    }

    /// Reload Page on the notice: swap now, whatever the hourly budget says (the
    /// person asked). Text a reload would lose is named first, with a way back.
    private func reloadFromNotice() {
        guard let sample = lastSample, let webView, !recycleInFlight else { return }
        let policy = policyProvider()
        let level = policy.level(for: sample.footprintBytes)
        DesktopLogger.shared.log("webcontent_notice_reload", fields: lastFields)
        // A new process, as every memory recycle (replacesProcess); the reason says how large it is.
        let reason: RecycleReason = sample.footprintBytes >= policy.forceBytes ? .footprintForced : .footprint
        checkUnsavedWork(reload: true) { [weak self, weak webView] answer in
            guard let self, let webView = webView, self.webView === webView else { return }
            if answer == .clean {
                self.startRecycle(reason, sample: sample, level: level, fields: self.lastFields, origin: "notice")
                return
            }
            self.listUnsavedWork(reload: true) { items in
                guard let window = webView.window, window.attachedSheet == nil else { return }
                DesktopLogger.shared.log("webcontent_notice_unsaved_alert", fields: ["items": String(items.count)])
                let alert = NSAlert()
                alert.messageText = "Reload this page and lose what is not saved?"
                let named = items.prefix(5).map { "\u{2022} \($0)" }.joined(separator: "\n")
                alert.informativeText = (named.isEmpty ? "This page did not say what it holds, and may have text a reload would lose." : named)
                    + "\n\nSave or send it first, then press Reload Page again."
                alert.addButton(withTitle: "Keep Working")
                alert.addButton(withTitle: "Reload Anyway")
                alert.beginSheetModal(for: window) { [weak self, weak webView] response in
                    guard response == .alertSecondButtonReturn else { return }
                    // AppKit detaches the sheet only after this returns, and a window
                    // with a sheet is not swapped (recyclePopout).
                    DispatchQueue.main.async {
                        guard let self, let webView = webView, self.webView === webView else { return }
                        self.startRecycle(reason, sample: sample, level: level, fields: self.lastFields,
                                          origin: "notice", ignoreUnsaved: true)
                    }
                }
            }
        }
    }

    /// The page's own list of what a reload (`reload`) or the page going away would lose
    /// ("what · where"), empty when the page cannot say (an older bundle, which also lists for
    /// going away whatever it is asked).
    private func listUnsavedWork(reload: Bool, _ completion: @escaping ([String]) -> Void) {
        let js = "(() => { try { const b = window.__walnutDesktop; return b && b.listUnsavedWork ? b.listUnsavedWork('\(reload ? "reload" : "leave")') : null; } catch { return null; } })()"
        askPage(js, what: "listUnsavedWork") { result in
            let rows = (result as? [[String: Any]]) ?? []
            completion(rows.compactMap { row in
                let what = (row["what"] as? String) ?? ""
                let place = (row["where"] as? String) ?? ""
                let text = [what, place].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
                return text.isEmpty ? nil : text
            })
        }
    }

    // MARK: What holds the memory

    /// What holds the page process's memory, by `footprint` category, off the main
    /// thread (when, BreakdownCadence).
    /// `fields` are the sample's own, taken now: by the time `footprint` answers,
    /// the page may run in another process.
    private func logBreakdown(pid: pid_t, level: FootprintLevel, fields sampleFields: [String: String]) {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/usr/bin/footprint")
            task.arguments = ["-p", String(pid)]
            let out = Pipe()
            task.standardOutput = out
            task.standardError = FileHandle.nullDevice
            guard (try? task.run()) != nil else { return }
            let killer = DispatchWorkItem { if task.isRunning { task.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + 30, execute: killer)
            let data = out.fileHandleForReading.readDataToEndOfFile()
            task.waitUntilExit()
            killer.cancel()
            let rows = footprintCategories(String(decoding: data, as: UTF8.self))
            guard !rows.isEmpty else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                var fields = sampleFields
                fields["level"] = level.rawValue
                fields["categories"] = footprintSummary(rows)
                // The app side of the page's graphics: its layers in the web view, and in the whole
                // window (a layer kept outside the web view's tree shows up only in the second).
                fields["webviewLayers"] = WebContentProcess.layerCensusField(WebContentProcess.layerCensus(self.webView?.layer))
                fields["windowLayers"] = WebContentProcess.layerCensusField(
                    WebContentProcess.layerCensus(self.webView?.window?.contentView?.superview?.layer))
                DesktopLogger.shared.log("webcontent_breakdown", fields: fields)
                self.postToServer(level: "info", message: "page process memory by category", fields: fields)
            }
        }
    }

    /// Why a memory swap is held by the page's unsaved text, in both logs, once per hold.
    private func logUnsavedItems(_ fields: [String: String]) {
        listUnsavedWork(reload: true) { [weak self] items in
            var fields = fields
            fields["items"] = items.isEmpty ? "(the page did not list them)" : items.prefix(8).joined(separator: " | ")
            DesktopLogger.shared.log("webcontent_unsaved_items", fields: fields)
            self?.postToServer(level: "warn", message: "page memory swap held by unsaved work (\(items.count) items)", fields: fields)
        }
    }

    /// Would replacing the page throw away something the user typed? Prefers
    /// the web app's own answer (`window.__walnutDesktop.hasUnsavedWork`, the
    /// same rule its stale-asset reload uses); falls back to a DOM scan for an
    /// older bundle. A thrown error answers "unsaved"; no answer in time is
    /// `.unknown`, which every page that goes away treats as unsaved
    /// (`letsPageGo`) and a memory swap holds for a bound (UnsavedHold).
    /// `reload`: the page comes back at the same URL (a recycle: a swap, or a deploy's reload), so a
    /// draft it keeps in storage comes back; otherwise the page goes away (a restart, a closing window). `late` hears a reply that
    /// came after the deadline.
    func checkUnsavedWork(reload: Bool = false, late: ((UnsavedAnswer) -> Void)? = nil,
                          _ completion: @escaping (UnsavedAnswer) -> Void) {
        let js = """
        (() => {
          try {
            const b = window.__walnutDesktop;
            if (b && typeof b.hasUnsavedWork === 'function') return !!b.hasUnsavedWork('\(reload ? "reload" : "leave")');
            if (document.querySelector('.fv-dirty-dot')) return true;
            for (const t of document.querySelectorAll('textarea')) if (t.value && t.value.trim()) return true;
            const a = document.activeElement;
            if (a && a.tagName === 'INPUT' && a.value && a.value.trim()) return true;
            return false;
          } catch { return true; }
        })()
        """
        askPage(js, what: "hasUnsavedWork", late: late.map { hear in { hear(UnsavedAnswer(pageResult: $0)) } }) { result in
            completion(UnsavedAnswer(pageResult: result))
        }
    }

    /// Runs `js` in the page and delivers its result once: nil on an error, on no
    /// page, or when the page has not answered by `pageAnswerDeadline`. A reply after
    /// the deadline goes to `late`, if given, and is logged.
    private func askPage(_ js: String, what: String, late: ((Any?) -> Void)? = nil,
                         _ completion: @escaping (Any?) -> Void) {
        guard let webView else { completion(nil); return }
        let once = OnceAnswer<Any?>(completion)
        let deadline = policyProvider().pageAnswerDeadline
        DispatchQueue.main.asyncAfter(deadline: .now() + deadline) { [weak self] in
            if once.answer(nil) {
                DesktopLogger.shared.log("webcontent_page_no_answer",
                                         fields: (self?.lastFields ?? [:]).merging(["ask": what, "afterSec": String(Int(deadline))]) { $1 })
            }
        }
        let askedAt = Date()
        webView.evaluateJavaScript(js) { result, error in
            let value = error == nil ? result : nil
            guard !once.answer(value), let late else { return }
            DesktopLogger.shared.log("webcontent_page_late_answer", fields: [
                "ask": what, "afterSec": String(Int(Date().timeIntervalSince(askedAt))), "answer": String(describing: value ?? "nil"),
            ])
            late(value)
        }
    }

    /// Reads the server's current index.html and remembers its entry-bundle
    /// hash. Cheap (one small GET a minute) and tolerant: any failure leaves
    /// the previous answer in place, so a deploy in progress never reads as
    /// "changed".
    private func refreshServedBundle() {
        guard let port = portProvider(), let url = URL(string: "http://localhost:\(port)/") else { return }
        var request = URLRequest(url: url)
        // 15 s, not 3: the server's event loop stalls for 1 to 26 s under load
        // (a git pull, the health monitor), and a 3 s probe read every such
        // stall as "server_page_broken status=0" (about 15 false reports in
        // four days), while the aborted request left a 400 in the server log.
        request.timeoutInterval = 15
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            guard let self else { return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            // No HTTP status at all: the server did not answer in time (a stall,
            // a restart). That is "slow or unreachable", not "up but broken"; a
            // broken page is a server that ANSWERED without the bundle.
            guard status != 0 else { return }
            guard status == 200, let data,
                  let html = String(data: data, encoding: .utf8),
                  let id = bundleId(inHTML: html) else {
                // A server whose web assets are gone still answers every API
                // call from memory, so the window keeps working on its
                // in-memory bundle while every lazy chunk and image 404s.
                // That state lasted four hours undetected on 2026-09-02
                // because nothing said it out loud. Say it, once per onset.
                self.reportServerPageBroken(status: status, body: data)
                return
            }
            DispatchQueue.main.async {
                if self.serverPageBroken {
                    self.serverPageBroken = false
                    DesktopLogger.shared.log("server_page_recovered")
                }
                self.servedBundle = id
            }
        }.resume()
    }

    private func reportServerPageBroken(status: Int, body: Data?) {
        DispatchQueue.main.async {
            guard !self.serverPageBroken else { return }
            self.serverPageBroken = true
            let snippet = body.flatMap { String(data: $0.prefix(200), encoding: .utf8) } ?? ""
            let fields = ["status": String(status), "body": snippet]
            DesktopLogger.shared.log("server_page_broken", fields: fields)
            self.postToServer(level: "error", message: "server is up but cannot serve the web app", fields: fields)
        }
    }

    // MARK: Reporting

    /// Mirrors the event into the server's structured log via the same REST
    /// fallback the browser logger uses, tagged `subsystem: desktop`. Best
    /// effort: a server that is down is exactly when the local desktop.log
    /// still has the line.
    private func postToServer(level: String, message: String, fields: [String: String]) {
        guard let port = portProvider(), let url = URL(string: "http://localhost:\(port)/api/browser-logs") else { return }
        let entry: [String: Any] = [
            "time": ISO8601DateFormatter().string(from: Date()),
            "level": level,
            "message": "[webcontent] \(message)",
            "args": (try? String(data: JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]), encoding: .utf8)) ?? "",
            "subsystem": "desktop",
        ]
        guard let body = try? JSONSerialization.data(withJSONObject: ["entries": [entry]]) else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        // Fire-and-forget off the main thread, so a generous timeout costs
        // nothing; a 3 s one hung up on a stalled server mid-body and surfaced
        // as `request aborted` 400s on the logging route.
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        URLSession.shared.dataTask(with: request).resume()
    }

    // MARK: The replaced page

    /// The Mac app's retire of a replaced page (WebContentProcess.retireReplacedPage), recorded
    /// in the desktop log.
    static func retireReplacedPage(_ old: WKWebView, replacement: @escaping () -> WKWebView?) {
        WebContentProcess.retireReplacedPage(old, replacement: replacement) { fields in
            DesktopLogger.shared.log("webcontent_replaced_page", fields: fields)
        }
    }

    // MARK: Probes

    static func windowVisible(_ window: NSWindow) -> Bool {
        if let e2e = e2eUserState() { return e2e.visible }
        return !NSApp.isHidden && !window.isMiniaturized && window.occlusionState.contains(.visible)
    }

    /// WALNUT_DESKTOP_E2E_IDLE_FILE=<file> (a test knob, README.md; only with
    /// WALNUT_DESKTOP_E2E_BACKGROUND): `<idle seconds>` or `<idle seconds> visible`,
    /// read on every check, so a test copy behind the person's windows plays a user
    /// who works in front of it and then pauses, whatever the person at the Mac does.
    /// Without `visible` the copy's own window state counts (behind every window: hidden).
    static func e2eUserState() -> (idle: TimeInterval, visible: Bool)? {
        let env = ProcessInfo.processInfo.environment
        guard env["WALNUT_DESKTOP_E2E_BACKGROUND"] == "1", let path = env["WALNUT_DESKTOP_E2E_IDLE_FILE"], !path.isEmpty,
              let text = try? String(contentsOfFile: path, encoding: .utf8) else { return nil }
        let words = text.split(whereSeparator: { $0.isWhitespace })
        guard let first = words.first, let idle = TimeInterval(String(first)) else { return nil }
        return (idle, words.contains("visible"))
    }

    /// Seconds since the last keyboard or mouse event anywhere in the login
    /// session, so "idle" means the person stepped away, not merely that they
    /// stopped touching Walnut.
    static func userIdleSeconds() -> TimeInterval {
        if let e2e = e2eUserState() { return e2e.idle }
        let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged]
        return types.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min() ?? 0
    }
}

// MARK: - The memory notice

/// A notice card over the bottom left of the page (NoticeCardView: the same card as every
/// Walnut notice, where every notice shows): "This page is using 2.4 GB of memory and may stop
/// drawing", Reload Page, Later. AppKit draws it, so it is on screen even when the page process
/// behind it has stopped painting.
final class MemoryNoticeView: NoticeCardView {
    private let onReload: () -> Void
    private let onDismiss: () -> Void

    init(footprintMB: Int, onReload: @escaping () -> Void, onDismiss: @escaping () -> Void) {
        self.onReload = onReload
        self.onDismiss = onDismiss
        let reload = NSButton(title: "Reload Page", target: nil, action: nil)
        reload.bezelStyle = .rounded
        reload.keyEquivalent = ""
        reload.setAccessibilityIdentifier("walnut-memory-notice-reload")
        let later = NSButton(title: "Later", target: nil, action: nil)
        later.bezelStyle = .rounded
        let buttons = NSStackView(views: [reload, later])
        buttons.orientation = .horizontal
        buttons.spacing = 8
        super.init(blending: .withinWindow, accessory: buttons)
        reload.target = self
        reload.action = #selector(reloadPressed)
        later.target = self
        later.action = #selector(laterPressed)
        identifier = NSUserInterfaceItemIdentifier("walnut-memory-notice")
        setFootprint(footprintMB)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func setFootprint(_ mb: Int) {
        let size = mb >= 1_024 ? String(format: "%.1f GB", Double(mb) / 1_024) : "\(mb) MB"
        set(title: "Walnut", status: "Using \(size) of memory", tone: .warn,
            line: "This page may stop drawing. Reloading keeps your place and saved drafts.", symbol: "memorychip")
    }

    private var leading: NSLayoutConstraint?

    /// The bottom left of the page, where every notice shows, never wider than the window.
    func place(in host: NSView) {
        host.addSubview(self)
        let width = widthAnchor.constraint(equalToConstant: 440)
        width.priority = .defaultHigh
        let leading = leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 16)
        self.leading = leading
        NSLayoutConstraint.activate([
            leading,
            bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -16),
            width,
            widthAnchor.constraint(lessThanOrEqualTo: host.widthAnchor, constant: -32),
        ])
    }

    /// Where the page's corner stack starts (16pt right of its icon rail), read from the page.
    func setLeading(_ x: CGFloat) { leading?.constant = x }

    @objc private func reloadPressed() { onReload() }
    func pressReload() { onReload() }
    @objc private func laterPressed() { onDismiss() }
}
