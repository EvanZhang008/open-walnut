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
        state.noteSample(at: now.addingTimeInterval(-60), wakeGap: policy.wakeGap)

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

        // Over the threshold with the window on screen: the page's new process waits for the window
        // to go off screen, whatever the user does (a swap on screen leaves its graphics on
        // kernel_task, 2026-12-03 04:13Z), and nothing reloads it meanwhile (2026-12-09 17:14Z: a
        // reload at 2379 MB read 2994 MB 30 s later).
        for idle in [0, 5, 8, 120, 9_999] as [TimeInterval] {
            precondition(policy.verdict(for: sample(2_300, idle: idle), state: state, now: now)
                         == .suppressed(.footprint, why: "swap_waits_hidden"), "on screen at idle \(idle)")
        }
        // The window not on screen: the swap is invisible, idle is moot.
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
        precondition(policy.wantsPauseCheck(.suppressed(.footprintForced, why: "user_active")))
        // And for a memory swap that waits for the window: covering or hiding it lets the swap go
        // within pauseCheckInterval, not at the next minute's sample.
        precondition(policy.wantsPauseCheck(.suppressed(.footprint, why: "swap_waits_hidden")))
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
        // Memory outranks staleness in the reported reason, off screen.
        precondition(policy.verdict(for: sample(2_300, idle: 400, visible: false, stale: true), state: state, now: now)
                     == .recycle(.footprint))
        // On screen, while the swap waits for the window, a newer bundle loads in place at its own break.
        precondition(policy.verdict(for: sample(2_300, idle: 400, stale: true), state: state, now: now)
                     == .recycle(.staleBundle))

        // Rate limit: three swaps an hour, then hold even when everything else says go.
        for i in 0..<3 { state.recordRecycle(at: now.addingTimeInterval(TimeInterval(-600 * (i + 1)))) }
        precondition(policy.verdict(for: sample(3_600, idle: 999), state: state, now: now)
                     == .suppressed(.footprintForced, why: "rate_limited"))
        precondition(policy.verdict(for: sample(2_300, idle: 999, visible: false), state: state, now: now)
                     == .suppressed(.footprint, why: "rate_limited"), "a first memory recycle is a swap, so it spends the budget")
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

        // Once per page process: a reload in place (a newer bundle, a server found again) does not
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

        // Guard for the whole class of holds: every reason a swap can be held for is
        // either one a pause or the process's age ends by itself (no notice), or one
        // only the person ends (the notice), or the one wait for the window to go off screen: a page
        // on screen under forceBytes waits for its new process with no notice, because a swap on
        // screen leaves its graphics on kernel_task (2026-12-03 04:13Z: +2081 MB) and the notice's
        // Reload Page would ask for just that swap. A new reason must be put on one side.
        let endsByItself: Set<String> = ["user_active", "process_too_young", "just_woke"]
        let waitsForWindow: Set<String> = ["swap_waits_hidden"]
        let allHolds = ["user_active", "process_too_young", "just_woke", "rate_limited", "unsaved_work", "page_no_answer", "swap_waits_hidden"]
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
        // Guard on the old rule (one memory reload in place per process, then a swap; 2026-12-02 to
        // 12-09): no state remembers a memory reload, because there is none.
        precondition(!policySource.contains("memoryReloaded"), "a memory recycle never reloads first, so nothing counts reloads")

        // Guard for the whole class: a page at critical memory is never left as it is.
        // Every sample a critical page can give (any idle, visibility, age, budget, unsaved
        // text, a newer bundle) either swaps it now, swaps it at the next short pause (the
        // pause check), waits for its window to go off screen, or puts the native notice with
        // Reload Page on screen. What goes for memory is always a new process.
        for mbValue in [2_200, 2_404, 3_016, 3_499, 3_500, 4_200] as [UInt64] {
            for idle in [0, 1, 2, 3, 5, 7, 8, 9, 15, 60, 89, 120, 400] as [TimeInterval] {
                for visible in [true, false] {
                    for age in [30, 299, 300, 7_140] as [TimeInterval] {
                        for spent in [0, 3] {
                            for unsaved in [false, true] {
                                for stale in [false, true] {
                                  for deployReload in [false, true] {
                                    var budget = WebContentWatchdogState()
                                    // A deploy's reload long ago changes nothing: memory still swaps.
                                    if deployReload { budget.recordReload(at: now.addingTimeInterval(-7_200)) }
                                    budget.noteSample(at: now.addingTimeInterval(-60), wakeGap: policy.wakeGap)
                                    for i in 0..<spent { budget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
                                    let s = sample(mbValue, age: age, idle: idle, visible: visible, stale: stale)
                                    precondition(policy.level(for: s.footprintBytes) == .critical)
                                    var verdict = policy.verdict(for: s, state: budget, now: now)
                                    let label = "\(mbValue)MB idle \(idle) visible \(visible) age \(age) spent \(spent) unsaved \(unsaved) stale \(stale) deployReload \(deployReload)"
                                    let waitsOffScreen = visible && mbValue < 3_500
                                    if case let .recycle(reason) = verdict {
                                        if reason == .staleBundle {
                                            // Only while the swap waits off screen does a newer bundle load in place.
                                            precondition(waitsOffScreen && stale && idle >= policy.idleForStaleBundle, "memory outranks a newer bundle: \(label)")
                                        } else {
                                            precondition(policy.replacesProcess(reason), "a memory recycle is a new process: \(label)")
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
                                                     "only a page on screen under forceBytes waits for the window, with no notice: \(label)")
                                    }
                                    precondition(goesNow || shown || endsAlone, "critical page left with no swap and no notice: \(label) -> \(verdict)")
                                    if heldBy == "user_active" {
                                        precondition(policy.wantsPauseCheck(verdict), "a hold on input is ended by the pause check")
                                        precondition(!shown, "a hold on input shows no notice at first")
                                        precondition(n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow)),
                                                     "a pause that never came shows the notice after the quiet window: \(label)")
                                    }
                                    if heldBy == "process_too_young" {
                                        // A booting page is no wait: it comes of age within minProcessAge.
                                        precondition(age < policy.minProcessAge && !shown
                                                     && !n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow * 4)),
                                                     "a booting page showed the notice: \(label)")
                                    }
                                    if !goesNow, !waitsOffScreen, idle >= policy.pauseForForce || !visible, age >= policy.minProcessAge, spent == 0, !unsaved {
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

        // A hidden window: the page's FIRST crossing swaps at once, with no idle needed, under
        // forceBytes as above it (2026-12-09 09:23Z: a swap at 2237 MB, 442 MB a minute later).
        for mbValue in [2_300, 3_600] as [UInt64] {
            let fresh = WebContentWatchdogState()
            let v = policy.verdict(for: sample(mbValue, age: 9_000, idle: 0, visible: false), state: fresh, now: now)
            let reason: RecycleReason = mbValue >= 3_500 ? .footprintForced : .footprint
            precondition(v == .recycle(reason) && policy.replacesProcess(reason),
                         "a hidden window's first crossing swaps at once: \(mbValue)MB -> \(v)")
        }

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

        // A deploy reloads the page in its own process; memory pressure always swaps it, the first
        // time too (2026-12-03 and 12-09: a reload in place stopped freeing the page's memory).
        precondition(!policy.replacesProcess(.staleBundle), "a deploy only reloads")
        precondition(policy.replacesProcess(.footprint), "the first memory recycle is a new process")
        precondition(policy.replacesProcess(.footprintForced), "a freezing page gets a new process")
        // The page loaded again for a deploy is as young as a new process: no verdict while it boots.
        var reloads = WebContentWatchdogState()
        reloads.recordReload(at: now)
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999, visible: false), state: reloads, now: now.addingTimeInterval(60))
                     == .suppressed(.footprint, why: "process_too_young"))
        reloads.noteSample(at: now.addingTimeInterval(policy.minProcessAge - 60), wakeGap: policy.wakeGap)
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999, visible: false), state: reloads, now: now.addingTimeInterval(policy.minProcessAge))
                     == .recycle(.footprint), "then it swaps, the deploy's reload notwithstanding")

        // The 2026-12-09 sequence (page pid 76122): critical at 2379 MB on screen, the user paused
        // 8 s, and the page was reloaded in place; 30 s later it read 2994 MB. Now that first
        // crossing is never a reload and never a swap on screen: it waits, with no notice, for the
        // window to go off screen, then gets a new process.
        do {
            var seq = WebContentWatchdogState()
            let t0 = now
            seq.noteSample(at: t0.addingTimeInterval(-60), wakeGap: policy.wakeGap)
            for idle in [0, 8, 120, 9_999] as [TimeInterval] {
                precondition(policy.verdict(for: sample(2_379, age: 28_200, idle: idle), state: seq, now: t0)
                             == .suppressed(.footprint, why: "swap_waits_hidden"), "no reload and no swap on screen (idle \(idle))")
            }
            precondition(policy.wantsPauseCheck(.suppressed(.footprint, why: "swap_waits_hidden")), "the window going off screen is looked for between samples")
            var quiet = MemoryNoticeState()
            for m in 0...20 {
                precondition(!quiet.update(level: .critical, verdict: .suppressed(.footprint, why: "swap_waits_hidden"),
                                           now: t0.addingTimeInterval(Double(m) * 60)), "no notice while the swap waits for the window")
            }
            let v = policy.verdict(for: sample(2_379, age: 28_200, idle: 0, visible: false), state: seq, now: t0)
            precondition(v == .recycle(.footprint) && policy.replacesProcess(.footprint), "off screen, at once, a new process")
            // A newer bundle still loads in place at its own break while the swap waits.
            precondition(policy.verdict(for: sample(2_379, age: 28_200, idle: policy.idleForStaleBundle, stale: true), state: seq, now: t0) == .recycle(.staleBundle))
            // A page large enough to freeze gets its new process on screen too, at a short pause
            // (2026-12-08 19:35Z: 3719 MB to about 1.1 GB).
            precondition(policy.verdict(for: sample(3_719, age: 28_200, idle: policy.pauseForForce), state: seq, now: t0) == .recycle(.footprintForced))
            precondition(policy.verdict(for: sample(3_719, age: 28_200, idle: policy.pauseForForce - 1), state: seq, now: t0)
                         == .suppressed(.footprintForced, why: "user_active"), "under the user's hands it waits for the pause")
            seq.forgetReloads()
            precondition(seq.pageAge(7_200, now: now) == 7_200)
        }

        // The swap budget against a page that grows fast. Every memory recycle is a swap now, so the
        // budget counts each one. A page off screen that grows back past recycleBytes every 81
        // minutes (the fastest a booted page did, 2026-11-28 to 12-09) or even every 20 minutes is
        // never held by it over a day; one that comes back in 10 minutes (a loop no reload or swap
        // ends) is, after three swaps in the hour.
        for (everyMinutes, limited) in [(81.0, false), (20.0, false), (10.0, true)] {
            var grow = WebContentWatchdogState()
            var heldAt: Int?
            var swaps = 0
            let crossings = Int(24 * 60 / everyMinutes)
            // A sample every minute, as the runtime takes them (the Mac awake), and the page over the
            // line at every crossing.
            for minute in 0..<(crossings * Int(everyMinutes)) {
                let at = now.addingTimeInterval(Double(minute) * policy.sampleInterval)
                grow.noteSample(at: at, wakeGap: policy.wakeGap)
                guard minute % Int(everyMinutes) == 0 else { continue }
                precondition(grow.wokeAt == nil, "samples a minute apart are no wake")
                let n = minute / Int(everyMinutes)
                let v = policy.verdict(for: sample(2_300, age: everyMinutes * 60, idle: 0, visible: false), state: grow, now: at)
                if v == .recycle(.footprint) { grow.recordRecycle(at: at); swaps += 1 }
                else if v == .suppressed(.footprint, why: "rate_limited") { heldAt = heldAt ?? n }
                else { preconditionFailure("every \(everyMinutes) min: \(v)") }
            }
            precondition((heldAt != nil) == limited, "every \(everyMinutes) min: budget held at crossing \(String(describing: heldAt))")
            if limited { precondition(heldAt == policy.maxRecyclesPerHour, "three swaps, then the hold") }
            else { precondition(swaps == crossings, "every crossing swapped") }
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

        // The hourly budget holds only process swaps: every memory recycle, never a deploy's reload.
        var spentBudget = WebContentWatchdogState()
        for i in 0..<policy.maxRecyclesPerHour { spentBudget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
        spentBudget.noteSample(at: now.addingTimeInterval(-60), wakeGap: policy.wakeGap)
        precondition(policy.verdict(for: sample(1_000, idle: 9_999, stale: true), state: spentBudget, now: now) == .recycle(.staleBundle),
                     "a deploy's reload is not held by the swap budget")
        precondition(policy.verdict(for: sample(2_300, idle: 60, visible: false), state: spentBudget, now: now) == .suppressed(.footprint, why: "rate_limited"),
                     "a first memory swap is")
        precondition(policy.verdict(for: sample(3_600, idle: 60), state: spentBudget, now: now) == .suppressed(.footprintForced, why: "rate_limited"))

        // The watchdog asks the policy, once, for both the swap and its log; a watchdog swap spends
        // the budget; a deploy's reload that hangs past its deadline gets the new process.
        precondition(source.contains("let newProcess = policy.replacesProcess(reason)"))
        precondition(source.contains("if newProcess { self.swapProcess(reason, sample, spendsBudget: origin == \"watchdog\") } else { self.reloadInPlace(reason, sample, webView) }"),
                     "the watchdog swaps the process only when the policy says so, and its swaps spend the budget")
        // A swap the app did not start (a sheet up, no server) spends no budget and frees the next try.
        if let body = source.range(of: "private func swapProcess(")
            .flatMap({ r in source.range(of: "\n    }\n", range: r.upperBound..<source.endIndex).map { source[r.upperBound..<$0.lowerBound] } }) {
            precondition(body.contains("if recycle(reason, sample) {") && body.contains("if spendsBudget { state.recordRecycle(at: Date()) }")
                         && body.contains("recycleInFlight = false"), "swapProcess counts only a started swap and frees a refused one")
        } else {
            preconditionFailure("swapProcess not found")
        }
        // The window back on screen while the page answered: a memory swap waits again.
        precondition(source.contains("if origin == \"watchdog\" && reason == .footprint, let window = self.window, Self.windowVisible(window) {"),
                     "visibility is read again right before a memory swap")
        precondition(source.contains("state.forgetReloads()"), "a new process forgets the page's last reload")
        precondition(source.contains("state.noteSample(at: now, wakeGap: policy.wakeGap)"), "every sample is noted, so a wake is seen")
        if let body = source.range(of: "private func reloadInPlace(")
            .flatMap({ r in source.range(of: "\n    }\n", range: r.upperBound..<source.endIndex).map { source[r.upperBound..<$0.lowerBound] } }) {
            let sheet = body.range(of: "window.attachedSheet == nil")
            let record = body.range(of: "state.recordReload(at:")
            let load = body.range(of: "webView.reloadFromOrigin()")
            precondition(sheet != nil && record != nil && load != nil, "reloadInPlace checks the sheet, records and reloads")
            precondition(sheet!.lowerBound < record!.lowerBound && record!.lowerBound < load!.lowerBound,
                         "a reload is recorded only once it is sure to happen")
            precondition(body.contains("webView.isLoading") && body.contains("self.swapProcess(reason, sample, spendsBudget: true)"),
                         "a reload still loading after its deadline gets a new process")
        } else {
            preconditionFailure("reloadInPlace not found")
        }

        print("WebContent policy tests passed")
    }
}
