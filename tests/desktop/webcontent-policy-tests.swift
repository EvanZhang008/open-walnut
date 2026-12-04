import Foundation

/// WebContentPolicy (desktop/WebContentPolicy.swift): the rules that decide when
/// the Mac app replaces its page process. Each check below is a way the
/// watchdog could hurt instead of help: swapping the page under someone's
/// hands, swapping a page that is still booting, spinning on a server that
/// keeps changing, or logging so often the log is useless.
@main
struct WebContentPolicyTests {
    static func main() {
        let policy = WebContentPolicy()
        let mb = WebContentPolicy.megabyte
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var state = WebContentWatchdogState()
        // The page has been over recycleBytes for a minute (two samples): the memory rules below
        // judge a sustained footprint; a single peak is tested on its own further down.
        state.noteSample(at: now.addingTimeInterval(-60), wakeGap: policy.wakeGap, over: true)

        func sample(_ footprintMB: UInt64, age: TimeInterval = 3600, idle: TimeInterval = 0,
                    visible: Bool = true, stale: Bool = false) -> WebContentSample {
            WebContentSample(footprintBytes: footprintMB * mb, processAge: age, userIdle: idle,
                             windowVisible: visible, bundleStale: stale)
        }

        // Levels follow the two thresholds.
        precondition(policy.level(for: 900 * mb) == .normal)
        precondition(policy.level(for: 1_600 * mb) == .high)
        precondition(policy.level(for: 2_300 * mb) == .critical)

        // A healthy process is left alone whatever the user is doing.
        precondition(policy.verdict(for: sample(900, idle: 9_999), state: state, now: now) == .hold)

        // Over the threshold but the user is typing: hold, and say why.
        precondition(policy.verdict(for: sample(2_300, idle: 5), state: state, now: now)
                     == .suppressed(.footprint, why: "user_active"))
        // A short pause is enough at critical memory (2026-11-08: a page at 2.4 GB
        // stopped painting while a 90 s idle gate waited for the user to step away).
        precondition(policy.verdict(for: sample(2_300, idle: 8), state: state, now: now) == .recycle(.footprint))
        precondition(policy.verdict(for: sample(2_300, idle: 120), state: state, now: now) == .recycle(.footprint))
        // Or the window is not on screen: the swap is invisible, idle is moot.
        precondition(policy.verdict(for: sample(2_300, idle: 0, visible: false), state: state, now: now)
                     == .recycle(.footprint))

        // A page that is still booting spikes legitimately; never recycle it.
        precondition(policy.verdict(for: sample(2_300, age: 60, idle: 999), state: state, now: now)
                     == .suppressed(.footprint, why: "process_too_young"))

        // Far past the threshold a short pause is enough (the app is already freezing).
        precondition(policy.verdict(for: sample(3_600, idle: 2), state: state, now: now)
                     == .suppressed(.footprintForced, why: "user_active"))
        precondition(policy.verdict(for: sample(3_600, idle: 3), state: state, now: now)
                     == .recycle(.footprintForced))

        // Between samples the runtime looks for the pause only for a memory swap held by input.
        precondition(policy.wantsPauseCheck(.suppressed(.footprint, why: "user_active")))
        precondition(policy.wantsPauseCheck(.suppressed(.footprintForced, why: "user_active")))
        precondition(!policy.wantsPauseCheck(.suppressed(.staleBundle, why: "user_active")),
                     "a newer bundle waits for a real break, not a pause")
        precondition(!policy.wantsPauseCheck(.suppressed(.footprint, why: "rate_limited")))
        precondition(!policy.wantsPauseCheck(.hold))
        precondition(!policy.wantsPauseCheck(.recycle(.footprint)))

        // A newer server bundle waits for a real break, not a pause.
        precondition(policy.verdict(for: sample(900, idle: 120, stale: true), state: state, now: now)
                     == .suppressed(.staleBundle, why: "user_active"))
        precondition(policy.verdict(for: sample(900, idle: 400, stale: true), state: state, now: now)
                     == .recycle(.staleBundle))
        // Memory outranks staleness in the reported reason.
        precondition(policy.verdict(for: sample(2_300, idle: 400, stale: true), state: state, now: now)
                     == .recycle(.footprint))

        // Rate limit: three swaps an hour, then hold even when everything else says go
        // (a swap: this process already had its memory reload).
        state.recordReload(.footprint, at: now.addingTimeInterval(-3_000))
        for i in 0..<3 { state.recordRecycle(at: now.addingTimeInterval(TimeInterval(-600 * (i + 1)))) }
        precondition(policy.verdict(for: sample(3_600, idle: 999), state: state, now: now)
                     == .suppressed(.footprintForced, why: "rate_limited"))
        // The window slides: an hour later the budget is back.
        precondition(policy.verdict(for: sample(3_600, idle: 999), state: state, now: now.addingTimeInterval(3_601))
                     == .recycle(.footprintForced))

        // Report cadence: first sample logs, then every fifth, and any level change.
        var cadence = WebContentWatchdogState()
        precondition(cadence.shouldReport(level: .normal, policy: policy), "first sample must log")
        for _ in 0..<4 { precondition(!cadence.shouldReport(level: .normal, policy: policy)) }
        precondition(cadence.shouldReport(level: .normal, policy: policy), "fifth quiet sample must log")
        precondition(!cadence.shouldReport(level: .normal, policy: policy))
        precondition(cadence.shouldReport(level: .high, policy: policy), "a level change logs at once")

        // Suppression is logged when it starts and when its cause changes, not per minute.
        var sup = WebContentWatchdogState()
        precondition(sup.shouldReportSuppression(.suppressed(.footprint, why: "user_active")))
        precondition(!sup.shouldReportSuppression(.suppressed(.footprint, why: "user_active")))
        precondition(sup.shouldReportSuppression(.suppressed(.footprint, why: "rate_limited")))
        precondition(!sup.shouldReportSuppression(.hold))
        precondition(sup.shouldReportSuppression(.suppressed(.footprint, why: "rate_limited")),
                     "after a hold, the same suppression is news again")

        // The memory notice is the last resort: a critical page whose swap only waits
        // for the person's next pause shows nothing, one whose swap needs the person
        // shows it, one that waited `quietWindow` for a pause shows it, and never
        // twice in one page process (2026-11-11: it came back every ten minutes).
        var notice = MemoryNoticeState()
        let held = WatchdogVerdict.suppressed(.footprint, why: "user_active")
        precondition(!notice.update(level: .high, verdict: .hold, now: now), "high alone shows nothing")
        precondition(!notice.update(level: .critical, verdict: held, now: now),
                     "a swap that waits for a pause needs no notice")
        precondition(!notice.update(level: .critical, verdict: held, now: now.addingTimeInterval(60)))
        precondition(notice.update(level: .critical, verdict: held, now: now.addingTimeInterval(MemoryNoticeState.quietWindow)),
                     "a pause that never came: the notice, once")
        precondition(notice.update(level: .high, verdict: .suppressed(.staleBundle, why: "user_active"), now: now.addingTimeInterval(MemoryNoticeState.quietWindow + 60)),
                     "a dip under the threshold keeps the notice")
        notice.dismiss(at: now)
        for minutes in [1, 10, 11, 60, 600] as [TimeInterval] {
            precondition(!notice.update(level: .critical, verdict: .suppressed(.footprint, why: "unsaved_work"), now: now.addingTimeInterval(minutes * 60)),
                         "Later means not again in this page process (\(minutes) min)")
        }
        precondition(!notice.update(level: .normal, verdict: .hold, now: now), "back under warn: gone")
        precondition(!notice.update(level: .critical, verdict: .suppressed(.footprint, why: "rate_limited"), now: now.addingTimeInterval(7_200)),
                     "a page that went back under warn and up again still shows it no more")
        notice.reset()
        precondition(!notice.shown && !notice.spent)
        precondition(!notice.update(level: .critical, verdict: .recycle(.footprint), now: now),
                     "a swap that goes now needs no notice")
        let spike = MemoryNoticeState.spikeWindow
        precondition(!notice.update(level: .critical, verdict: .suppressed(.footprint, why: "unsaved_work"), now: now),
                     "one critical sample is not yet a page that stays this large")
        precondition(notice.update(level: .critical, verdict: .suppressed(.footprint, why: "unsaved_work"), now: now.addingTimeInterval(spike)),
                     "text a reload would lose: the notice once the page stayed critical")
        notice.reset()
        precondition(!notice.update(level: .critical, verdict: .suppressed(.footprint, why: "rate_limited"), now: now))
        precondition(notice.update(level: .critical, verdict: .suppressed(.footprint, why: "rate_limited"), now: now.addingTimeInterval(spike)),
                     "the hourly budget spent: the notice once the page stayed critical")
        notice.reset()

        // A spike is not a page that stays large: a drawing redraw lifts it 500 to 750 MB for about
        // a minute and it falls back by itself (2026-11-29: 2276 MB, then 1962 and 1633 MB a minute
        // apart; the notice showed 11 s into it, on a wait begun at an earlier spike). Every run of
        // critical samples shorter than the spike window, with any dip between them, shows nothing.
        do {
            var spiky = MemoryNoticeState()
            for why in ["unsaved_work", "rate_limited", "user_active", "process_too_young"] {
                let v = WatchdogVerdict.suppressed(.footprint, why: why)
                for round in 0..<12 {
                    let base = now.addingTimeInterval(Double(round) * 600)
                    for dip in [FootprintLevel.high, .normal] {
                        precondition(!spiky.update(level: .critical, verdict: v, now: base),
                                     "a spike showed the notice (\(why), round \(round))")
                        precondition(!spiky.update(level: .critical, verdict: v, now: base.addingTimeInterval(spike - 31)),
                                     "a spike shorter than the window showed the notice (\(why))")
                        precondition(!spiky.update(level: dip, verdict: .hold, now: base.addingTimeInterval(spike - 1)))
                    }
                }
            }
            precondition(!spiky.spent, "spikes alone never spend the notice")
        }

        // Once per page process: a reload in place (a newer bundle, a reload for memory) does not
        // bring back a notice already shown; only a new process starts over (2026-11-29, "this keep showing").
        do {
            let held = WatchdogVerdict.suppressed(.footprint, why: "unsaved_work")
            var once = MemoryNoticeState()
            precondition(!once.update(level: .critical, verdict: held, now: now))
            precondition(once.update(level: .critical, verdict: held, now: now.addingTimeInterval(spike)), "shown the first time")
            once.dismiss(at: now)
            once.pageLoadedAgain()
            for minutes in [0, 5, 30, 120] as [TimeInterval] {
                precondition(!once.update(level: .critical, verdict: held, now: now.addingTimeInterval(minutes * 60)),
                             "a reload in place brought the dismissed notice back after \(minutes) min")
            }
            var upNotDismissed = MemoryNoticeState()
            precondition(!upNotDismissed.update(level: .critical, verdict: held, now: now))
            precondition(upNotDismissed.update(level: .critical, verdict: held, now: now.addingTimeInterval(spike)))
            upNotDismissed.pageLoadedAgain()
            precondition(!upNotDismissed.update(level: .critical, verdict: held, now: now.addingTimeInterval(600)),
                         "a notice up when the page reloaded does not come back in the same process")
            precondition(!once.update(level: .normal, verdict: .hold, now: now.addingTimeInterval(7_200)))
            precondition(!once.update(level: .critical, verdict: held, now: now.addingTimeInterval(7_300)),
                         "a reload, a normal size and a new climb in the same process: still not again")
            once.reset()
            precondition(!once.update(level: .critical, verdict: held, now: now))
            precondition(once.update(level: .critical, verdict: held, now: now.addingTimeInterval(spike)), "a new process starts fresh")
        }

        // 2026-12-03 22:57Z: the first sample after the Mac slept an hour read 3617 MB (malloc 1094 to
        // 2564 MB while the page caught up) and forced a reload; right after it the page was 1958 MB.
        // That sample is never judged; the next one, a minute later, is.
        do {
            var woke = WebContentWatchdogState()
            let t0 = now
            for m in 0..<3 { woke.noteSample(at: t0.addingTimeInterval(Double(m) * 60), wakeGap: policy.wakeGap) }
            precondition(woke.wokeAt == nil, "samples a minute apart are no wake")
            let back = t0.addingTimeInterval(120 + 3_600)
            woke.noteSample(at: back, wakeGap: policy.wakeGap)
            precondition(policy.verdict(for: sample(3_617, age: 86_400, idle: 30), state: woke, now: back)
                         == .suppressed(.footprintForced, why: "just_woke"), "no forced reload on the wake's own sample")
            precondition(policy.verdict(for: sample(2_400, age: 86_400, idle: 30, visible: false), state: woke, now: back)
                         == .suppressed(.footprint, why: "just_woke"), "off screen too: the size is the catch-up's")
            var quiet = MemoryNoticeState()
            precondition(!quiet.update(level: .critical, verdict: .suppressed(.footprintForced, why: "just_woke"), now: back), "no notice on it")
            let next = back.addingTimeInterval(60)
            woke.noteSample(at: next, wakeGap: policy.wakeGap)
            precondition(policy.verdict(for: sample(3_617, age: 86_460, idle: 30), state: woke, now: next) == .recycle(.footprintForced),
                         "a page still that big a minute later is judged as ever")
            precondition(policy.verdict(for: sample(1_400, age: 86_460, idle: 30), state: woke, now: next) == .hold)
        }

        // A single peak over recycleBytes on screen is no leak: it is reloaded only when the next
        // sample, a minute later, is still over (2026-12-04 18:47:55Z: a reload at 2565 MB while the
        // user typed; 1379 MB three minutes later by itself). A sample under the line starts it again;
        // a hidden window and forceBytes act on one sample.
        do {
            var peak = WebContentWatchdogState()
            let t0 = now
            peak.noteSample(at: t0, wakeGap: policy.wakeGap, over: true)
            precondition(policy.verdict(for: sample(2_565, idle: 30), state: peak, now: t0) == .suppressed(.footprint, why: "not_sustained"))
            precondition(!policy.wantsPauseCheck(.suppressed(.footprint, why: "not_sustained")), "a peak arms no pause check")
            precondition(policy.verdict(for: sample(2_565, idle: 30, visible: false), state: peak, now: t0) == .recycle(.footprint))
            precondition(policy.verdict(for: sample(3_600, idle: 30), state: peak, now: t0) == .recycle(.footprintForced))
            let t1 = t0.addingTimeInterval(policy.sampleInterval)
            peak.noteSample(at: t1, wakeGap: policy.wakeGap, over: true)
            precondition(policy.verdict(for: sample(2_271, idle: 30), state: peak, now: t1) == .recycle(.footprint))
            precondition(policy.verdict(for: sample(2_271, idle: 2), state: peak, now: t1) == .suppressed(.footprint, why: "user_active"))
            let t2 = t1.addingTimeInterval(policy.sampleInterval)
            peak.noteSample(at: t2, wakeGap: policy.wakeGap, over: false)
            let t3 = t2.addingTimeInterval(policy.sampleInterval)
            peak.noteSample(at: t3, wakeGap: policy.wakeGap, over: true)
            precondition(policy.verdict(for: sample(2_300, idle: 30), state: peak, now: t3) == .suppressed(.footprint, why: "not_sustained"),
                         "a sample under the line starts the minute again")
            peak.recordReload(.footprint, at: t3)
            precondition(!peak.overFor(0, at: t3), "a reload starts it again")
        }

        // Guard for the whole class of holds: every reason a swap can be held for is
        // either one a pause or the process's age ends by itself (no notice), or one
        // only the person ends (the notice), or the one wait for the window to go off screen: after
        // its one memory reload a page on screen waits for its new process with no notice, because
        // a swap on screen leaves its graphics on kernel_task (2026-12-03 04:13Z: +2081 MB) and the
        // notice's Reload Page would not help. A new reason must be put on one side.
        let endsByItself: Set<String> = ["user_active", "process_too_young", "just_woke", "not_sustained"]
        let waitsForWindow: Set<String> = ["swap_waits_hidden"]
        let allHolds = ["user_active", "process_too_young", "just_woke", "not_sustained", "rate_limited", "unsaved_work", "page_no_answer", "swap_waits_hidden"]
        for why in allHolds {
            let sides = [endsByItself.contains(why), MemoryNoticeState.needsPerson.contains(why), waitsForWindow.contains(why)]
            precondition(sides.filter { $0 }.count == 1, "hold \(why) is on no side or on two")
        }
        precondition(endsByItself.union(MemoryNoticeState.needsPerson).union(waitsForWindow) == Set(allHolds))
        // Every hold the policy and the page's answers can give is in that list (read from their source).
        let desktopDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop")
        let policySource = ["WebContentPolicy.swift", "WebContentHolds.swift"].map { name -> String in
            let file = desktopDir.appendingPathComponent(name)
            let text = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
            precondition(!text.isEmpty, "read \(file.path)")
            return text
        }.joined(separator: "\n")
        let holdPattern = try! NSRegularExpression(pattern: #"why: "([a-z_]+)""#)
        let holdsInSource = Set(holdPattern.matches(in: policySource, range: NSRange(policySource.startIndex..., in: policySource)).compactMap {
            Range($0.range(at: 1), in: policySource).map { String(policySource[$0]) }
        })
        precondition(!holdsInSource.isEmpty && holdsInSource.isSubset(of: Set(allHolds)),
                     "a hold the guard does not know: \(holdsInSource.subtracting(allHolds))")
        precondition(!policySource.contains("reload_did_not_help"), "no page is kept after its reload did not help")

        // Guard for the whole class: a page at critical memory is never left as it is.
        // Every sample a critical page can give (any idle, visibility, age, budget,
        // unsaved text, before or after its one memory reload) either swaps it now, swaps
        // it at the next short pause (the pause check), or puts the native notice with
        // Reload Page on screen. After the reload, what goes is always a new process.
        for mbValue in [2_200, 2_404, 3_016, 3_499, 3_500, 4_200] as [UInt64] {
            for idle in [0, 1, 2, 3, 5, 7, 8, 9, 15, 60, 89, 120, 400] as [TimeInterval] {
                for visible in [true, false] {
                    for age in [30, 299, 300, 7_140] as [TimeInterval] {
                        for spent in [0, 3] {
                            for unsaved in [false, true] {
                                for (reloaded, stale) in [(false, false), (false, true), (true, false), (true, true)] {
                                  for sustained in [true, false] {
                                    var budget = WebContentWatchdogState()
                                    if reloaded { budget.recordReload(.footprint, at: now.addingTimeInterval(-7_200)) }
                                    // Over the line since the sample before (a minute) or only since this one.
                                    budget.noteSample(at: now.addingTimeInterval(sustained ? -60 : 0), wakeGap: policy.wakeGap, over: true)
                                    for i in 0..<spent { budget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
                                    let s = sample(mbValue, age: age, idle: idle, visible: visible, stale: stale)
                                    precondition(policy.level(for: s.footprintBytes) == .critical)
                                    var verdict = policy.verdict(for: s, state: budget, now: now)
                                    let label = "\(mbValue)MB idle \(idle) visible \(visible) age \(age) spent \(spent) unsaved \(unsaved) reloaded \(reloaded) stale \(stale) sustained \(sustained)"
                                    let waitsOffScreen = reloaded && visible && mbValue < 3_500
                                    if case let .recycle(reason) = verdict {
                                        if reason == .staleBundle {
                                            // Only while the swap waits off screen does a newer bundle load in place.
                                            precondition(waitsOffScreen && stale && idle >= policy.idleForStaleBundle, "memory outranks a newer bundle: \(label)")
                                        } else {
                                            precondition(policy.replacesProcess(reason, state: budget) == reloaded,
                                                         "one reload in place, then a new process: \(label)")
                                        }
                                        if unsaved { verdict = .suppressed(reason, why: "unsaved_work") }
                                    }
                                    var n = MemoryNoticeState()
                                    precondition(!n.update(level: .critical, verdict: verdict, now: now), "one critical sample shows no notice")
                                    let shown = n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.spikeWindow))
                                    let goesNow: Bool = { if case .recycle = verdict { return true }; return false }()
                                    let heldBy: String? = { if case let .suppressed(_, why) = verdict { return why }; return nil }()
                                    let endsAlone = heldBy.map { endsByItself.contains($0) || waitsForWindow.contains($0) } ?? false
                                    if heldBy == "swap_waits_hidden" {
                                        precondition(waitsOffScreen && age >= policy.minProcessAge && !shown
                                                     && !n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow * 4)),
                                                     "only a reloaded page on screen under forceBytes waits for the window, with no notice: \(label)")
                                    }
                                    precondition(goesNow || shown || endsAlone, "critical page left with no swap and no notice: \(label) -> \(verdict)")
                                    if heldBy == "user_active" {
                                        precondition(policy.wantsPauseCheck(verdict), "a hold on input is ended by the pause check")
                                        precondition(!shown, "a hold on input shows no notice at first")
                                        precondition(n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow)),
                                                     "a pause that never came shows the notice after the quiet window: \(label)")
                                    }
                                    if heldBy == "not_sustained" {
                                        // A single peak is no wait: the next sample judges it.
                                        precondition(!sustained && visible && mbValue < 3_500 && !reloaded && !shown,
                                                     "only a first peak on screen under forceBytes waits for the next sample: \(label)")
                                    }
                                    if heldBy == "process_too_young" {
                                        // A booting page is no wait: it comes of age within minProcessAge.
                                        precondition(age < policy.minProcessAge && !shown
                                                     && !n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow * 4)),
                                                     "a booting page showed the notice: \(label)")
                                    }
                                    if !goesNow, !waitsOffScreen, idle >= policy.pauseForRecycle || !visible, age >= policy.minProcessAge, spent == 0, !unsaved,
                                       sustained || !visible || mbValue >= 3_500 {
                                        preconditionFailure("a pause or a hidden window did not recycle a critical page: \(label) -> \(verdict)")
                                    }
                                  }
                                }
                            }
                        }
                    }
                }
            }
        }

        // A hidden window after the page's one memory reload: the next crossing swaps at once, with
        // no idle needed, under forceBytes as above it.
        for mbValue in [2_300, 3_600] as [UInt64] {
            var hidden = WebContentWatchdogState()
            hidden.recordReload(.footprint, at: now.addingTimeInterval(-3_600))
            let v = policy.verdict(for: sample(mbValue, age: 9_000, idle: 0, visible: false), state: hidden, now: now)
            let reason: RecycleReason = mbValue >= 3_500 ? .footprintForced : .footprint
            precondition(v == .recycle(reason) && policy.replacesProcess(reason, state: hidden),
                         "a hidden window's second crossing swaps at once: \(mbValue)MB -> \(v)")
        }
        // A page back at a normal size after its reload still had it: when it grows again it swaps.
        var shrank = WebContentWatchdogState()
        shrank.recordReload(.footprint, at: now.addingTimeInterval(-7_200))
        precondition(policy.verdict(for: sample(900, age: 9_000, idle: 60), state: shrank, now: now) == .hold)
        precondition(policy.verdict(for: sample(2_400, age: 12_000, idle: 60, visible: false), state: shrank, now: now) == .recycle(.footprint)
                     && policy.replacesProcess(.footprint, state: shrank), "one memory reload per process, however long ago")

        // What holds the memory: the category table of `footprint -p`, largest first.
        let table = """
        ======================================================================
        com.apple.WebKit.WebContent [34312]: 64-bit    Footprint: 561 MB (16384 bytes per page)
        ======================================================================

          Dirty      Clean  Reclaimable    Regions    Category
            ---        ---          ---        ---    ---
          77 MB        0 B          0 B        125    Owned physical footprint (unmapped) (graphics)
         440 MB        0 B          0 B         44    WebKit malloc
        1.5 GB        0 B          0 B          3    JS JIT generated code
        5184 KB        0 B          0 B        545    JS VM Gigacage
            0 B      23 MB          0 B         60    mapped file
            ---        ---          ---        ---    ---
         561 MB      23 MB          0 B       6836    TOTAL

        Auxiliary data:
            phys_footprint: 561 MB
        """
        let rows = footprintCategories(table)
        precondition(rows.count == 5, "five categories, TOTAL and the header skipped: \(rows)")
        precondition(rows[0].category == "JS JIT generated code" && rows[0].bytes == UInt64(1.5 * 1_073_741_824))
        precondition(rows[1].category == "WebKit malloc" && rows[1].bytes == 440 * mb)
        precondition(rows[2].category == "Owned physical footprint (unmapped) (graphics)")
        precondition(footprintSummary(rows, top: 2) == "JS JIT generated code=1536;WebKit malloc=440")
        precondition(footprintCategories("footprint: no such process").isEmpty, "unknown text gives nothing, never a guess")

        // Breakdown cadence: going high, going critical, then every ten minutes while bloated.
        var cadence2 = BreakdownCadence()
        precondition(!cadence2.due(level: .normal, now: now), "a healthy page costs no footprint run")
        precondition(cadence2.due(level: .high, now: now))
        precondition(!cadence2.due(level: .high, now: now.addingTimeInterval(60)))
        precondition(cadence2.due(level: .critical, now: now.addingTimeInterval(120)), "going critical logs at once")
        precondition(!cadence2.due(level: .high, now: now.addingTimeInterval(180)), "a dip back to high is no news")
        precondition(!cadence2.due(level: .critical, now: now.addingTimeInterval(300)))
        precondition(cadence2.due(level: .high, now: now.addingTimeInterval(120 + BreakdownCadence.every)), "the curve goes on")

        // Defaults: overrides must be sane or ignored, and stay ordered.
        let defaults = UserDefaults(suiteName: "walnut-webcontent-policy-tests")!
        defaults.removePersistentDomain(forName: "walnut-webcontent-policy-tests")
        precondition(WebContentPolicy.isEnabled(defaults), "watchdog is on unless turned off")
        defaults.set(false, forKey: WebContentPolicy.enabledKey)
        precondition(!WebContentPolicy.isEnabled(defaults))
        defaults.set(64, forKey: WebContentPolicy.warnKey)       // too small: ignored
        defaults.set(1_000, forKey: WebContentPolicy.recycleKey) // below the default warn: warn follows
        let tuned = WebContentPolicy.fromDefaults(defaults)
        precondition(tuned.recycleBytes == 1_000 * mb)
        precondition(tuned.warnBytes == 1_000 * mb, "warn can never sit above recycle")
        precondition(tuned.forceBytes >= tuned.recycleBytes)
        precondition(tuned.sampleInterval == 60 && tuned.minProcessAge == 300, "unset test knobs keep the defaults")
        defaults.set(2, forKey: WebContentPolicy.sampleKey)      // too fast: ignored
        defaults.set(0, forKey: WebContentPolicy.minAgeKey)      // never "no minimum": ignored
        precondition(WebContentPolicy.fromDefaults(defaults).sampleInterval == 60)
        precondition(WebContentPolicy.fromDefaults(defaults).minProcessAge == 300)
        defaults.set(5, forKey: WebContentPolicy.sampleKey)
        defaults.set(20, forKey: WebContentPolicy.minAgeKey)
        precondition(WebContentPolicy.fromDefaults(defaults).sampleInterval == 5)
        precondition(WebContentPolicy.fromDefaults(defaults).minProcessAge == 20)
        // Reduce-transparency is the opposite default from the watchdog: it changes
        // how the app LOOKS, so an unset key must mean "leave the design alone".
        precondition(!WebContentPolicy.reduceGlass(defaults), "glass stays on unless asked")
        defaults.set(true, forKey: WebContentPolicy.reduceGlassKey)
        precondition(WebContentPolicy.reduceGlass(defaults))
        defaults.removePersistentDomain(forName: "walnut-webcontent-policy-tests")
        precondition(!WebContentPolicy.reduceGlass(defaults), "clearing the domain restores the design")

        // Bundle id extraction from served HTML.
        precondition(bundleId(inHTML: "<script type=\"module\" crossorigin src=\"/assets/index-SGKAbTQh.js\"></script>") == "SGKAbTQh")
        precondition(bundleId(inHTML: "<html><body>deploying</body></html>") == nil,
                     "no entry script reads as unknown, never as changed")

        // A page that never answers: the deadline's nil is delivered once, and the
        // late reply that follows is dropped (so a swap waits at most the deadline,
        // and nothing runs twice).
        precondition(WebContentPolicy().pageAnswerDeadline > 0 && WebContentPolicy().pageAnswerDeadline <= 5,
                     "a hung page holds a swap for seconds, never forever")
        var delivered: [String?] = []
        let once = OnceAnswer<String?> { delivered.append($0) }
        precondition(once.answer(nil), "the deadline answers first")
        precondition(!once.answer("late reply"), "the page's late reply is dropped")
        precondition(delivered.count == 1 && delivered[0] == nil)
        var replied: [Bool] = []
        let fast = OnceAnswer<Bool> { replied.append($0) }
        fast.answer(true)
        fast.answer(false) // the deadline firing after a reply
        precondition(replied == [true], "a reply in time wins over the deadline")

        // Every question the watchdog asks the page goes through askPage (with the
        // deadline): a bare evaluateJavaScript whose answer gates a swap left
        // recycleInFlight set forever on a hung page (review, 2026-11-08). The one
        // other call reads the loaded bundle id and gates nothing.
        let watchdogSource = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop/WebContentWatchdog.swift")
        let source = (try? String(contentsOf: watchdogSource, encoding: .utf8)) ?? ""
        precondition(!source.isEmpty, "read \(watchdogSource.path)")
        // A notice shown at forceBytes and above swaps when the person presses Reload Page.
        precondition(source.contains("let reason: RecycleReason = sample.footprintBytes >= policy.forceBytes ? .footprintForced : .footprint"),
                     "Reload Page on the notice asks for the swap a freezing page gets")
        precondition(!source.contains("startRecycle(.footprint, sample: sample, level: level, fields: self.lastFields"),
                     "the notice's recycle takes its reason from the page's size")
        let calls = source.components(separatedBy: "evaluateJavaScript(").count - 1
        precondition(calls == 2, "WebContentWatchdog.swift has \(calls) evaluateJavaScript calls: a new one goes through askPage")
        precondition(source.contains("private func askPage("), "askPage is the one way to ask the page")

        // A deploy reloads the page in its own process; memory pressure does so once per process,
        // then swaps (2026-12-03: reloads stopped freeing the page's graphics).
        var reloads = WebContentWatchdogState()
        precondition(!policy.replacesProcess(.staleBundle, state: reloads))
        precondition(!policy.replacesProcess(.footprint, state: reloads), "memory pressure reloads first")
        precondition(!policy.replacesProcess(.footprintForced, state: reloads), "a freezing page reloads first too")
        // A stale-bundle reload does not use up the memory reload.
        reloads.recordReload(.staleBundle, at: now)
        precondition(!policy.replacesProcess(.footprint, state: reloads), "a deploy's reload is not the memory reload")
        precondition(!policy.replacesProcess(.footprintForced, state: reloads))
        // The page loaded again is as young as a new process: no verdict while it boots.
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999), state: reloads, now: now.addingTimeInterval(60))
                     == .suppressed(.footprint, why: "process_too_young"))
        reloads.noteSample(at: now.addingTimeInterval(policy.minProcessAge - 60), wakeGap: policy.wakeGap, over: true)
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999), state: reloads, now: now.addingTimeInterval(policy.minProcessAge))
                     == .recycle(.footprint))
        precondition(!policy.replacesProcess(.footprint, state: reloads), "and that recycle is still the one reload in place")

        // The 2026-12-03 sequence (page pid 1426): critical at 2300 MB, the user pauses 8 s, the
        // page reloads in place; its graphics stay, so after it boots it is critical again. That
        // second time is never another reload in front of the user (00:23, 00:32, 00:46, 00:57Z),
        // and never a swap with the page on screen (04:13Z: kernel_task +2081 MB, kept): it waits,
        // with no notice, for the window to go off screen, then gets a new process.
        do {
            var seq = WebContentWatchdogState()
            let t0 = now
            seq.noteSample(at: t0.addingTimeInterval(-60), wakeGap: policy.wakeGap, over: true)
            precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 8), state: seq, now: t0) == .recycle(.footprint))
            precondition(!policy.replacesProcess(.footprint, state: seq), "the first memory recycle reloads in place")
            seq.recordReload(.footprint, at: t0)
            precondition(policy.verdict(for: sample(2_400, age: 7_260, idle: 8), state: seq, now: t0.addingTimeInterval(60))
                         == .suppressed(.footprint, why: "process_too_young"))
            let t1 = t0.addingTimeInterval(policy.minProcessAge)
            seq.noteSample(at: t1.addingTimeInterval(-60), wakeGap: policy.wakeGap, over: true)
            for idle in [0, 8, 120, 9_999] as [TimeInterval] {
                precondition(policy.verdict(for: sample(2_300, age: 7_500, idle: idle), state: seq, now: t1)
                             == .suppressed(.footprint, why: "swap_waits_hidden"), "no second reload and no swap on screen (idle \(idle))")
            }
            var quiet = MemoryNoticeState()
            for m in 0...20 {
                precondition(!quiet.update(level: .critical, verdict: .suppressed(.footprint, why: "swap_waits_hidden"),
                                           now: t1.addingTimeInterval(Double(m) * 60)), "no notice whose Reload Page would not help")
            }
            precondition(policy.verdict(for: sample(2_300, age: 7_500, idle: 0, visible: false), state: seq, now: t1) == .recycle(.footprint),
                         "off screen, at once")
            precondition(policy.replacesProcess(.footprint, state: seq), "the second memory recycle is a new process")
            precondition(policy.replacesProcess(.footprintForced, state: seq))
            precondition(!policy.replacesProcess(.staleBundle, state: seq), "a deploy still only reloads")
            // A newer bundle still loads in place at its own break while the swap waits.
            precondition(policy.verdict(for: sample(2_300, age: 7_500, idle: policy.idleForStaleBundle, stale: true), state: seq, now: t1) == .recycle(.staleBundle))
            // A page large enough to freeze gets its new process on screen too, at a short pause.
            precondition(policy.verdict(for: sample(3_600, age: 7_500, idle: policy.pauseForForce), state: seq, now: t1) == .recycle(.footprintForced))
            seq.forgetReloads()
            precondition(!policy.replacesProcess(.footprint, state: seq) && !policy.replacesProcess(.footprintForced, state: seq),
                         "a new process starts over: reload first")
            precondition(seq.pageAge(7_200, now: now) == 7_200)
        }

        // The notice clock restarts at every reload or swap, and a booting page is not waiting
        // (2026-12-03: a clock begun about 00:19 ran through the 00:23 reload and the young page's
        // samples after it, and the notice showed at 00:32:21).
        do {
            let t0 = now
            let held = WatchdogVerdict.suppressed(.footprint, why: "user_active")
            let young = WatchdogVerdict.suppressed(.footprint, why: "process_too_young")
            var n = MemoryNoticeState()
            for s in stride(from: 0, to: 240, by: 60) {
                precondition(!n.update(level: .critical, verdict: held, now: t0.addingTimeInterval(Double(s))))
            }
            let recycleAt: TimeInterval = 240
            precondition(!n.update(level: .critical, verdict: .recycle(.footprint), now: t0.addingTimeInterval(recycleAt)))
            for s in stride(from: recycleAt + 60, through: recycleAt + 300, by: 60) {
                precondition(!n.update(level: .critical, verdict: young, now: t0.addingTimeInterval(s)), "a booting page showed the notice at \(s) s")
            }
            let firstGrown = recycleAt + 360
            var at = firstGrown
            while at < firstGrown + MemoryNoticeState.quietWindow {
                precondition(!n.update(level: .critical, verdict: held, now: t0.addingTimeInterval(at)),
                             "the notice showed \(Int(at - firstGrown)) s into the wait after the recycle (00:32 case)")
                at += 60
            }
            precondition(n.update(level: .critical, verdict: held, now: t0.addingTimeInterval(firstGrown + MemoryNoticeState.quietWindow)),
                         "a full quiet window after the recycle, with no pause: the notice")
        }

        // The hourly budget holds only process swaps; a reload is cheap and never waits on it.
        var spentBudget = WebContentWatchdogState()
        for i in 0..<policy.maxRecyclesPerHour { spentBudget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
        spentBudget.noteSample(at: now.addingTimeInterval(-60), wakeGap: policy.wakeGap, over: true)
        precondition(policy.verdict(for: sample(2_300, idle: 60), state: spentBudget, now: now) == .recycle(.footprint),
                     "a reload is not held by the swap budget")
        precondition(policy.verdict(for: sample(1_000, idle: 9_999, stale: true), state: spentBudget, now: now) == .recycle(.staleBundle))
        spentBudget.recordReload(.footprint, at: now.addingTimeInterval(-600))
        precondition(policy.verdict(for: sample(2_300, idle: 60, visible: false), state: spentBudget, now: now) == .suppressed(.footprint, why: "rate_limited"),
                     "a swap still is")
        precondition(policy.verdict(for: sample(3_600, idle: 60), state: spentBudget, now: now) == .suppressed(.footprintForced, why: "rate_limited"))

        // The watchdog asks the policy, once, for both the swap and its log, and a reload that
        // hangs past its deadline gets the new process.
        precondition(source.contains("let newProcess = policy.replacesProcess(reason, state: self.state)"))
        precondition(source.contains("if newProcess { self.recycle(reason, sample) } else { self.reloadInPlace(reason, sample, webView) }"),
                     "the watchdog swaps the process only when the policy says so")
        precondition(source.contains("state.forgetReloads()"), "a new process forgets its memory reload")
        precondition(source.contains("state.noteSample(at: now, wakeGap: policy.wakeGap, over: bytes >= policy.recycleBytes)"),
                     "every sample says whether it was over the line, so a single peak is told from a sustained one")
        if let body = source.range(of: "private func reloadInPlace(")
            .flatMap({ r in source.range(of: "\n    }\n", range: r.upperBound..<source.endIndex).map { source[r.upperBound..<$0.lowerBound] } }) {
            let sheet = body.range(of: "window.attachedSheet == nil")
            let record = body.range(of: "state.recordReload(reason")
            let load = body.range(of: "webView.reloadFromOrigin()")
            precondition(sheet != nil && record != nil && load != nil, "reloadInPlace checks the sheet, records and reloads")
            precondition(sheet!.lowerBound < record!.lowerBound && record!.lowerBound < load!.lowerBound,
                         "a reload is recorded only once it is sure to happen")
            precondition(body.contains("webView.isLoading") && body.contains("self.recycle(reason, sample)"),
                         "a reload still loading after its deadline gets a new process")
        } else {
            preconditionFailure("reloadInPlace not found")
        }

        print("WebContent policy tests passed")
    }
}
