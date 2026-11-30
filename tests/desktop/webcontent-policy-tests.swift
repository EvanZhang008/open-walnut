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
        // (a swap: this process's memory reload did not help).
        state.recordReload(.footprint, at: now.addingTimeInterval(-3_000))
        state.judgeReload(sample(2_400), policy: policy, now: now)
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
        precondition(!notice.update(level: .critical, verdict: .suppressed(.footprint, why: "process_too_young"), now: now.addingTimeInterval(60)),
                     "nor one that waits for the process to come of age")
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

        // Guard for the whole class of holds: every reason a swap can be held for is
        // either one a pause or the process's age ends by itself (no notice), or one
        // only the person ends (the notice). A new reason must be put on one side.
        // A third kind is kept on purpose: a page whose reload did not help stays as it is under
        // forceBytes, with no notice (its Reload Page would not help), because a swap there left
        // kernel_task 1.3 to 2.3 GB larger (2026-11-23).
        let endsByItself: Set<String> = ["user_active", "process_too_young"]
        let keptOnPurpose: Set<String> = ["reload_did_not_help"]
        let allHolds = ["user_active", "process_too_young", "rate_limited", "unsaved_work", "page_no_answer", "reload_did_not_help"]
        for why in allHolds {
            let sides = [endsByItself.contains(why), MemoryNoticeState.needsPerson.contains(why), keptOnPurpose.contains(why)]
            precondition(sides.filter { $0 }.count == 1, "hold \(why) is on no side or on two")
        }
        precondition(endsByItself.union(MemoryNoticeState.needsPerson).union(keptOnPurpose) == Set(allHolds))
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

        // Guard for the whole class: a page at critical memory is never left as it is.
        // Every sample a critical page can give (any idle, visibility, age, budget,
        // unsaved text) either swaps it now, swaps it at the next short pause (the
        // pause check), or puts the native notice with Reload Page on screen.
        for mbValue in [2_200, 2_404, 3_016, 3_499, 3_500, 4_200] as [UInt64] {
            for idle in [0, 1, 2, 3, 5, 7, 8, 9, 15, 60, 89, 120, 400] as [TimeInterval] {
                for visible in [true, false] {
                    for age in [30, 299, 300, 7_140] as [TimeInterval] {
                        for spent in [0, 3] {
                            for unsaved in [false, true] {
                                var budget = WebContentWatchdogState()
                                for i in 0..<spent { budget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
                                let s = sample(mbValue, age: age, idle: idle, visible: visible)
                                precondition(policy.level(for: s.footprintBytes) == .critical)
                                var verdict = policy.verdict(for: s, state: budget, now: now)
                                if case let .recycle(reason) = verdict, unsaved {
                                    verdict = .suppressed(reason, why: "unsaved_work")
                                }
                                var n = MemoryNoticeState()
                                precondition(!n.update(level: .critical, verdict: verdict, now: now), "one critical sample shows no notice")
                                let shown = n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.spikeWindow))
                                let goesNow: Bool = { if case .recycle = verdict { return true }; return false }()
                                let heldBy: String? = { if case let .suppressed(_, why) = verdict { return why }; return nil }()
                                let endsAlone = heldBy.map { endsByItself.contains($0) } ?? false
                                precondition(heldBy.map { !keptOnPurpose.contains($0) } ?? true, "a page whose reload was never judged is never kept")
                                precondition(goesNow || shown || endsAlone,
                                             "critical page left with no swap and no notice: \(mbValue)MB idle \(idle) visible \(visible) age \(age) spent \(spent) unsaved \(unsaved) -> \(verdict)")
                                if heldBy == "user_active" { precondition(policy.wantsPauseCheck(verdict), "a hold on input is ended by the pause check") }
                                if endsAlone {
                                    precondition(!shown, "a hold that ends by itself shows no notice at first")
                                    precondition(n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow)),
                                                 "a hold that never ended shows the notice after the quiet window")
                                }
                                if !goesNow, idle >= policy.pauseForRecycle, age >= policy.minProcessAge, spent == 0, !unsaved {
                                    preconditionFailure("a pause of \(idle)s did not swap a critical page: \(verdict)")
                                }
                            }
                        }
                    }
                }
            }
        }

        // The same class for a page whose memory reload did not help: under forceBytes only the
        // kept-on-purpose hold (or a newer bundle's own reload) may appear; at forceBytes and above
        // the usual rule holds: swap now, swap at the next pause, or the notice.
        for mbValue in [2_200, 2_404, 3_016, 3_499, 3_500, 4_200] as [UInt64] {
            for idle in [0, 3, 8, 60, 400] as [TimeInterval] {
                for visible in [true, false] {
                    for stale in [false, true] {
                        var failed = WebContentWatchdogState()
                        failed.recordReload(.footprint, at: now.addingTimeInterval(-7_200))
                        failed.judgeReload(sample(2_400, age: 9_000), policy: policy, now: now.addingTimeInterval(-6_000))
                        precondition(failed.reloadDidNotHelp)
                        let s = sample(mbValue, age: 9_000, idle: idle, visible: visible, stale: stale)
                        let verdict = policy.verdict(for: s, state: failed, now: now)
                        var n = MemoryNoticeState()
                        precondition(!n.update(level: .critical, verdict: verdict, now: now), "one critical sample shows no notice")
                        let shown = n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.spikeWindow))
                        let goesNow: Bool = { if case .recycle = verdict { return true }; return false }()
                        let heldBy: String? = { if case let .suppressed(_, why) = verdict { return why }; return nil }()
                        if mbValue < 3_500 {
                            if stale {
                                // A newer bundle still loads at its own break; until then the page is kept
                                // with no notice, however long the person works (2026-11-29: the stale
                                // bundle's own hold showed the notice at 2.3 to 2.6 GB).
                                precondition(verdict == .recycle(.staleBundle) || verdict == .suppressed(.footprint, why: "reload_did_not_help"),
                                             "a newer bundle still loads: \(mbValue)MB idle \(idle) -> \(verdict)")
                                if !visible || idle >= policy.idleForStaleBundle { precondition(verdict == .recycle(.staleBundle)) }
                                if verdict != .recycle(.staleBundle) {
                                    precondition(!shown && !n.update(level: .critical, verdict: verdict, now: now.addingTimeInterval(MemoryNoticeState.quietWindow * 4)),
                                                 "no notice while the newer bundle waits: \(mbValue)MB idle \(idle)")
                                }
                            } else {
                                precondition(verdict == .suppressed(.footprint, why: "reload_did_not_help") && !shown,
                                             "kept, with no notice: \(mbValue)MB idle \(idle) -> \(verdict)")
                            }
                        } else {
                            let endsAlone = heldBy.map { endsByItself.contains($0) } ?? false
                            precondition(goesNow || shown || endsAlone, "a freezing page left alone: \(mbValue)MB idle \(idle) -> \(verdict)")
                            if goesNow { precondition(verdict == .recycle(.footprintForced) && policy.replacesProcess(.footprintForced, state: failed)) }
                        }
                    }
                }
            }
        }
        // A page back at a normal size may be reloaded for memory again if it grows.
        var shrank = WebContentWatchdogState()
        shrank.recordReload(.footprint, at: now.addingTimeInterval(-7_200))
        shrank.judgeReload(sample(2_400, age: 9_000), policy: policy, now: now.addingTimeInterval(-6_000))
        shrank.judgeReload(sample(900, age: 9_600), policy: policy, now: now.addingTimeInterval(-5_400))
        precondition(!shrank.reloadDidNotHelp)
        precondition(policy.verdict(for: sample(2_400, age: 12_000, idle: 60), state: shrank, now: now) == .recycle(.footprint))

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

        // A deploy reloads the page in its own process, and so does memory pressure until a
        // reload is seen not to help: a process that died while on screen left its graphics to
        // kernel_task (2026-11-20/21).
        var reloads = WebContentWatchdogState()
        precondition(!policy.replacesProcess(.staleBundle, state: reloads))
        precondition(!policy.replacesProcess(.footprint, state: reloads), "memory pressure reloads first")
        precondition(!policy.replacesProcess(.footprintForced, state: reloads))
        // A deploy's reload is never judged as a memory reload.
        reloads.recordReload(.staleBundle, at: now)
        reloads.judgeReload(sample(2_300, age: 7_200), policy: policy, now: now.addingTimeInterval(policy.minProcessAge))
        precondition(!policy.replacesProcess(.footprint, state: reloads), "a deploy's reload is not a memory reload that failed")
        // The page loaded again is as young as a new process: no verdict while it boots.
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999), state: reloads, now: now.addingTimeInterval(60))
                     == .suppressed(.footprint, why: "process_too_young"))
        precondition(policy.verdict(for: sample(2_300, age: 7_200, idle: 999), state: reloads, now: now.addingTimeInterval(policy.minProcessAge))
                     == .recycle(.footprint))

        // The whole sequence: critical -> reload -> booting -> still critical -> new process.
        var seq = WebContentWatchdogState()
        let t0 = now
        precondition(policy.verdict(for: sample(2_600, age: 7_200, idle: 60), state: seq, now: t0) == .recycle(.footprint))
        precondition(!policy.replacesProcess(.footprint, state: seq))
        seq.recordReload(.footprint, at: t0)
        // Samples of the booting page judge nothing, however big.
        seq.judgeReload(sample(3_000, age: 7_260), policy: policy, now: t0.addingTimeInterval(60))
        precondition(!seq.reloadDidNotHelp && seq.memoryReloadPending)
        // The first grown-up sample is still critical: the reload did not help.
        seq.judgeReload(sample(2_400, age: 7_500), policy: policy, now: t0.addingTimeInterval(policy.minProcessAge))
        precondition(seq.reloadDidNotHelp && !seq.memoryReloadPending)
        // Under forceBytes the page keeps its process and nothing reloads it again: a swap there
        // left kernel_task 1.3 to 2.3 GB larger each time (2026-11-23).
        precondition(!policy.replacesProcess(.footprint, state: seq), "a swap under forceBytes costs more than it frees")
        precondition(policy.verdict(for: sample(2_400, age: 7_800, idle: 999), state: seq, now: t0.addingTimeInterval(900))
                     == .suppressed(.footprint, why: "reload_did_not_help"))
        var quiet = MemoryNoticeState()
        for m in 0...20 {
            precondition(!quiet.update(level: .critical, verdict: .suppressed(.footprint, why: "reload_did_not_help"),
                                       now: t0.addingTimeInterval(Double(m) * 60)),
                         "no notice whose Reload Page would not help")
        }
        // A page large enough to freeze still gets the new process, however long input holds it (no clock).
        precondition(policy.replacesProcess(.footprintForced, state: seq))
        precondition(policy.verdict(for: sample(3_600, age: 7_800, idle: 999), state: seq, now: t0.addingTimeInterval(900))
                     == .recycle(.footprintForced))
        seq.judgeReload(sample(1_800, age: 20_000), policy: policy, now: t0.addingTimeInterval(14_000))
        precondition(policy.replacesProcess(.footprintForced, state: seq), "decided until the page is back at a normal size")
        precondition(!policy.replacesProcess(.staleBundle, state: seq), "a deploy still only reloads")
        seq.forgetReloads()
        precondition(!policy.replacesProcess(.footprintForced, state: seq), "a new process starts over")
        precondition(seq.pageAge(7_200, now: now) == 7_200)

        // A reload that helped leaves the next memory recycle a reload again.
        var helped = WebContentWatchdogState()
        helped.recordReload(.footprint, at: t0)
        helped.judgeReload(sample(800, age: 7_500), policy: policy, now: t0.addingTimeInterval(policy.minProcessAge))
        precondition(!helped.memoryReloadPending && !policy.replacesProcess(.footprint, state: helped))

        // The hourly budget holds only process swaps; a reload is cheap and never waits on it.
        var spentBudget = WebContentWatchdogState()
        for i in 0..<policy.maxRecyclesPerHour { spentBudget.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
        precondition(policy.verdict(for: sample(2_300, idle: 60), state: spentBudget, now: now) == .recycle(.footprint),
                     "a reload is not held by the swap budget")
        precondition(policy.verdict(for: sample(1_000, idle: 9_999, stale: true), state: spentBudget, now: now) == .recycle(.staleBundle))
        spentBudget.recordReload(.footprint, at: now.addingTimeInterval(-600))
        spentBudget.judgeReload(sample(2_400), policy: policy, now: now)
        precondition(policy.verdict(for: sample(3_600, idle: 60), state: spentBudget, now: now) == .suppressed(.footprintForced, why: "rate_limited"),
                     "a swap still is")

        // The watchdog asks the policy, once, for both the swap and its log, and a reload that
        // hangs past its deadline gets the new process.
        precondition(source.contains("let newProcess = policy.replacesProcess(reason, state: self.state)"))
        precondition(source.contains("if newProcess { self.recycle(reason, sample) } else { self.reloadInPlace(reason, sample, webView) }"),
                     "the watchdog swaps the process only when the policy says so")
        precondition(source.contains("state.judgeReload(sample, policy: policy, now: now)") && source.contains("state.forgetReloads()"),
                     "every sample judges a pending reload and a new process forgets it")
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
