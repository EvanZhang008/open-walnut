import Foundation

/// The holds only the page or the person can end (desktop/WebContentHolds.swift): the page's
/// answer about unsaved text and the memory notice. 2026-11-30: one page process grew from 2 GB
/// to 14.1 GB over twelve hours, every recycle "held back (unsaved_work)", the user away for an
/// hour of it, because the notice had been shown and put off once at 2.2 GB. The class this file
/// guards: a page at forceBytes or above is never left growing with no action and no sign.
@main
struct WebContentHoldsTests {
    static func main() {
        let policy = WebContentPolicy()
        let mb = WebContentPolicy.megabyte
        let now = Date(timeIntervalSince1970: 1_800_000_000)

        // The page's answer: a Bool is what it said, anything else (the deadline's nil, an error) is unknown.
        precondition(UnsavedAnswer(pageResult: true) == .unsaved)
        precondition(UnsavedAnswer(pageResult: NSNumber(value: false)) == .clean)
        precondition(UnsavedAnswer(pageResult: nil) == .unknown, "no answer in time is not \"unsaved\"")
        precondition(UnsavedAnswer(pageResult: "yes") == .unknown)
        // A page that goes away for good (a restart, a closing window) still goes only on a clean answer.
        precondition(UnsavedAnswer.clean.letsPageGo && !UnsavedAnswer.unsaved.letsPageGo && !UnsavedAnswer.unknown.letsPageGo)

        // Notice tiers: 0 under forceBytes, then one per forceBytes.
        precondition(policy.noticeTier(for: 2_300 * mb) == 0 && policy.noticeTier(for: 3_499 * mb) == 0)
        precondition(policy.noticeTier(for: 3_500 * mb) == 1 && policy.noticeTier(for: 6_999 * mb) == 1)
        precondition(policy.noticeTier(for: 7_000 * mb) == 2 && policy.noticeTier(for: 14_438 * mb) == 4)

        // UnsavedHold: an answer holds the recycle until the next ask, and only then.
        do {
            var hold = UnsavedHold()
            let held = hold.answered(.unsaved, reason: .footprintForced, now: now, interval: 60)
            precondition(held == .suppressed(.footprintForced, why: "unsaved_work"))
            precondition(hold.gate(.recycle(.footprintForced), now: now.addingTimeInterval(59)) == held, "asked again only after a sample")
            precondition(hold.gate(.recycle(.footprintForced), now: now.addingTimeInterval(60)) == .recycle(.footprintForced))
            precondition(hold.gate(.suppressed(.footprintForced, why: "user_active"), now: now) == .suppressed(.footprintForced, why: "user_active"))
            precondition(hold.answered(.clean, reason: .footprintForced, now: now, interval: 60) == .recycle(.footprintForced))
            precondition(hold.why == nil && hold.until == nil, "a clean answer clears the hold")
            // Unsaved text is never given up on by a clock, at any size.
            for minutes in [1, 10, 60, 720] as [TimeInterval] {
                precondition(hold.answered(.unsaved, reason: .footprintForced, now: now.addingTimeInterval(minutes * 60), interval: 60)
                             == .suppressed(.footprintForced, why: "unsaved_work"), "unsaved text held for \(minutes) min")
            }
        }

        // An unanswered page: held like unsaved text, but at forceBytes only for the bound, and only
        // while the run of unanswered asks is unbroken.
        do {
            let bound = UnsavedHold.unansweredBound
            precondition(bound > 0 && bound <= 900, "an unanswered freezing page waits minutes, not hours")
            var hold = UnsavedHold()
            // Asked every two minutes (one sample held, the next asks), the last ask just before the bound.
            for ask in stride(from: 0, to: bound, by: 120) {
                precondition(hold.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(ask), interval: 60)
                             == .suppressed(.footprintForced, why: "page_no_answer"), "held at \(ask) s")
            }
            precondition(hold.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(bound), interval: 60)
                         == .recycle(.footprintForced), "a freezing page that never answers is swapped after the bound")
            // Under forceBytes an unanswered page waits for the person, however long.
            var critical = UnsavedHold()
            for minutes in [0, 10, 60, 720] as [TimeInterval] {
                precondition(critical.answered(.unknown, reason: .footprint, now: now.addingTimeInterval(minutes * 60), interval: 60)
                             == .suppressed(.footprint, why: "page_no_answer"))
            }
            // A page that said it holds text is never reloaded by its own silence later, however long.
            var said = UnsavedHold()
            _ = said.answered(.unsaved, reason: .footprintForced, now: now, interval: 60)
            for k in 1...60 {
                precondition(said.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(Double(k) * 120), interval: 60)
                             == .suppressed(.footprintForced, why: "unsaved_work"), "silence after \"unsaved\" threw the text away (ask \(k))")
            }
            precondition(said.answered(.clean, reason: .footprintForced, now: now.addingTimeInterval(7_500), interval: 60) == .recycle(.footprintForced),
                         "until the page says it holds nothing")
            // The run counts asks about two samples apart; a gap (the user typing, the budget spent) starts it over.
            var gap = UnsavedHold()
            _ = gap.answered(.unknown, reason: .footprintForced, now: now, interval: 60)
            precondition(gap.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(1_800), interval: 60)
                         == .suppressed(.footprintForced, why: "page_no_answer"), "one unanswered ask, a half hour of typing, one more: not a run")
            var steady = UnsavedHold()
            var at: TimeInterval = 0
            var out = steady.answered(.unknown, reason: .footprintForced, now: now, interval: 60)
            while case .suppressed = out, at < 3_600 { at += 120; out = steady.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(at), interval: 60) }
            precondition(out == .recycle(.footprintForced) && at >= bound && at <= bound + 120, "a steady run of asks reaches the bound (\(at) s)")
            var dipped = UnsavedHold()
            _ = dipped.answered(.unknown, reason: .footprintForced, now: now, interval: 60)
            _ = dipped.gate(.hold, now: now.addingTimeInterval(300))
            precondition(dipped.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(bound + 60), interval: 60)
                         == .suppressed(.footprintForced, why: "page_no_answer"), "a page that went under the threshold starts over")
            // A late reply that says "unsaved" is text the page holds: no bound any more.
            var late = UnsavedHold()
            _ = late.answered(.unknown, reason: .footprintForced, now: now, interval: 60)
            late.lateAnswer(.unsaved)
            precondition(late.why == "unsaved_work" && late.unansweredSince == nil)
            precondition(late.saidUnsaved && late.answered(.unknown, reason: .footprintForced, now: now.addingTimeInterval(bound * 3), interval: 60)
                         == .suppressed(.footprintForced, why: "unsaved_work"), "a late unsaved reply counts as said")
            var lateClean = UnsavedHold()
            _ = lateClean.answered(.unknown, reason: .footprintForced, now: now, interval: 60)
            lateClean.lateAnswer(.clean)
            precondition(lateClean.unansweredSince == now, "a late clean reply loses nothing: the bound still holds")
        }

        // Escalation: a notice spent at one tier does not silence a higher one, and Later at a tier
        // silences that tier only. Dips back to the spent tier do not restart the next tier's wait.
        do {
            let spike = MemoryNoticeState.spikeWindow
            let held = WatchdogVerdict.suppressed(.footprintForced, why: "unsaved_work")
            var n = MemoryNoticeState()
            precondition(!n.update(level: .critical, tier: 0, verdict: .suppressed(.footprint, why: "unsaved_work"), now: now))
            precondition(n.update(level: .critical, tier: 0, verdict: .suppressed(.footprint, why: "unsaved_work"), now: now.addingTimeInterval(spike)))
            n.dismiss(at: now)
            precondition(n.spentTier == 0)
            var t = now.addingTimeInterval(3_600)
            precondition(!n.update(level: .critical, tier: 0, verdict: .suppressed(.footprint, why: "unsaved_work"), now: t), "Later at critical holds at critical")
            precondition(!n.update(level: .critical, tier: 1, verdict: held, now: t), "one forced sample is not yet a page that stays this large")
            precondition(!n.update(level: .critical, tier: 0, verdict: .suppressed(.footprint, why: "unsaved_work"), now: t.addingTimeInterval(60)), "a dip")
            precondition(n.update(level: .critical, tier: 1, verdict: held, now: t.addingTimeInterval(spike)),
                         "forced memory shows the notice again, its wait kept through the dip")
            n.dismiss(at: t)
            precondition(n.spentTier == 1)
            t = t.addingTimeInterval(3_600)
            for minutes in [0, 10, 60, 600] as [TimeInterval] {
                precondition(!n.update(level: .critical, tier: 1, verdict: held, now: t.addingTimeInterval(minutes * 60)), "Later at 3.5 GB holds at 3.5 GB")
            }
            t = t.addingTimeInterval(36_000)
            precondition(!n.update(level: .critical, tier: 2, verdict: held, now: t))
            precondition(n.update(level: .critical, tier: 2, verdict: held, now: t.addingTimeInterval(spike)), "grown to 7 GB: the notice again")
            // A notice grown past a tier while up spends that tier.
            var up = MemoryNoticeState()
            _ = up.update(level: .critical, tier: 1, verdict: held, now: now)
            precondition(up.update(level: .critical, tier: 1, verdict: held, now: now.addingTimeInterval(spike)))
            precondition(up.update(level: .critical, tier: 2, verdict: held, now: now.addingTimeInterval(spike + 60)))
            up.dismiss(at: now)
            precondition(up.spentTier == 2 && !up.update(level: .critical, tier: 2, verdict: held, now: now.addingTimeInterval(7_200)))
        }

        // Guard for the whole class. Plays the runtime's own loop (WebContentWatchdog.decide and
        // startRecycle, held to these calls by the source checks below) over every level, idle,
        // answer, spent notice, visibility and spent memory reload: a sample a minute, the pause check
        // every pauseCheckInterval while armed, the page's answer for every recycle that goes ahead.
        /// When the page was first swapped and when the notice first came up, in seconds from the start.
        struct Outcome: Equatable {
            var recycledAt: TimeInterval?
            var noticeAt: TimeInterval?
            /// The first sign anything was done: the swap or the notice.
            var firstAt: TimeInterval? { [recycledAt, noticeAt].compactMap { $0 }.min() }
            static let nothing = Outcome()
        }
        func play(mbValue: UInt64, idle: TimeInterval, visible: Bool, answer: UnsavedAnswer,
                  spentAtCritical: Bool, reloaded: Bool, seconds: TimeInterval) -> Outcome {
            var state = WebContentWatchdogState()
            if reloaded {
                // The process's one memory reload used, and the hour's swaps spent: every memory
                // recycle is a swap, and it is rate limited.
                state.recordReload(.footprint, at: now.addingTimeInterval(-7_200))
                for i in 0..<policy.maxRecyclesPerHour { state.recordRecycle(at: now.addingTimeInterval(TimeInterval(-60 * (i + 1)))) }
            }
            // Over the line since the sample before this play starts (the runtime's noteSample below):
            // a single first peak is policy-tested on its own (webcontent-policy-tests, not_sustained).
            state.noteSample(at: now.addingTimeInterval(-policy.sampleInterval), wakeGap: policy.wakeGap, over: true)
            var notice = MemoryNoticeState()
            if spentAtCritical {
                let before = now.addingTimeInterval(-3_600)
                let v = WatchdogVerdict.suppressed(.footprint, why: "unsaved_work")
                _ = notice.update(level: .critical, tier: 0, verdict: v, now: before)
                precondition(notice.update(level: .critical, tier: 0, verdict: v, now: before.addingTimeInterval(MemoryNoticeState.spikeWindow)))
                notice.dismiss(at: before)
            }
            var hold = UnsavedHold()
            var armed = false
            let bytes = mbValue * mb
            let level = policy.level(for: bytes)
            let tier = policy.noticeTier(for: bytes)
            var noticeAt: TimeInterval?
            var t: TimeInterval = 0
            while t <= seconds {
                let isSample = t.truncatingRemainder(dividingBy: policy.sampleInterval) == 0
                if isSample || armed {
                    let at = now.addingTimeInterval(t)
                    if isSample { state.noteSample(at: at, wakeGap: policy.wakeGap, over: mbValue * mb >= policy.recycleBytes) }
                    let s = WebContentSample(footprintBytes: bytes, processAge: 7_200 + t, userIdle: idle, windowVisible: visible, bundleStale: false)
                    let verdict = hold.gate(policy.verdict(for: s, state: state, now: at), now: at)
                    armed = policy.wantsPauseCheck(verdict)
                    let shown: Bool
                    if case let .recycle(reason) = verdict {
                        armed = false
                        let out = hold.answered(answer, reason: reason, now: at, interval: policy.sampleInterval)
                        if case .recycle = out { return Outcome(recycledAt: t, noticeAt: noticeAt) }
                        shown = notice.update(level: level, tier: tier, verdict: out, now: at)
                    } else {
                        shown = notice.update(level: level, tier: tier, verdict: verdict, now: at)
                    }
                    if shown && noticeAt == nil { noticeAt = t }
                }
                t += policy.pauseCheckInterval
            }
            return Outcome(recycledAt: nil, noticeAt: noticeAt)
        }

        // Within this long a forced page is swapped or the notice is up: the quiet window for a
        // pause that never comes, plus a sample.
        let bound = MemoryNoticeState.quietWindow + policy.sampleInterval
        var cases = 0
        for mbValue in [2_500, 4_000, 14_438] as [UInt64] {
            let forced = mbValue * mb >= policy.forceBytes
            for idle in [0, 3, 60, 3_600] as [TimeInterval] {
                for answer in [UnsavedAnswer.unsaved, .clean, .unknown] {
                    for spent in [false, true] {
                        for visible in [true, false] {
                            for reloaded in [false, true] {
                                cases += 1
                                let label = "\(mbValue)MB idle \(idle) answer \(answer) spent \(spent) visible \(visible) reloaded \(reloaded)"
                                let out = play(mbValue: mbValue, idle: idle, visible: visible, answer: answer,
                                               spentAtCritical: spent, reloaded: reloaded, seconds: 4 * 3_600)
                                let gateOpen = !visible || idle >= (forced ? policy.pauseForForce : policy.pauseForRecycle)
                                // The safety rules hold at every size: text the page says a reload would lose is
                                // never swapped by the watchdog, nor a page under someone's hands.
                                if answer == .unsaved || !gateOpen, out.recycledAt != nil {
                                    preconditionFailure("swapped over unsaved text or under the user's hands: \(label) -> \(out)")
                                }
                                if forced {
                                    guard let at = out.firstAt else {
                                        preconditionFailure("a forced page left growing with no swap and no notice: \(label)")
                                    }
                                    precondition(at <= bound, "a forced page waited \(Int(at)) s for a swap or the notice: \(label)")
                                    if gateOpen && answer == .clean && !reloaded {
                                        precondition(out == Outcome(recycledAt: 0, noticeAt: nil), "a clean page at a pause goes now: \(label) -> \(out)")
                                    }
                                    // Unanswered for the bound, the forced page is swapped (if the hour's budget allows a swap).
                                    if gateOpen && answer == .unknown && !reloaded {
                                        guard let at = out.recycledAt else {
                                            preconditionFailure("an unanswered forced page was never swapped: \(label)")
                                        }
                                        precondition(at <= UnsavedHold.unansweredBound + 2 * policy.sampleInterval, "unanswered for \(Int(at)) s: \(label)")
                                    }
                                } else {
                                    // Critical, under forceBytes: a clean page goes at a pause (its swap budget spent,
                                    // it waits for the person); otherwise the notice, once per process (2026-11-29,
                                    // "this keep showing": a notice already spent stays off). No page is kept as it
                                    // is after its reload (2026-12-03), except on screen: it waits for the window to go
                                    // off screen, with no notice (a swap on screen left +2081 MB on kernel_task, 04:13Z).
                                    if reloaded && visible {
                                        precondition(out == Outcome(recycledAt: nil, noticeAt: nil),
                                                     "after its one reload a page on screen waits for the window, with no notice: \(label) -> \(out)")
                                    }
                                    else if gateOpen && answer == .clean && !reloaded { precondition(out == Outcome(recycledAt: 0, noticeAt: nil), "\(label) -> \(out)") }
                                    // A spent budget's swap still goes, at a pause, once the hour frees it.
                                    else if out.recycledAt != nil && !(reloaded && gateOpen && answer == .clean) {
                                        preconditionFailure("swapped with neither a pause nor a clean page: \(label) -> \(out)")
                                    }
                                    else if spent { precondition(out.noticeAt == nil, "a spent notice came back under forceBytes: \(label) -> \(out)") }
                                    else if let at = out.noticeAt, out.recycledAt.map({ $0 > at }) ?? true {
                                        precondition(at <= bound, "\(label): notice after \(Int(at)) s")
                                    }
                                    else { preconditionFailure("a critical page with no notice spent got neither: \(label) -> \(out)") }
                                }
                            }
                        }
                    }
                }
            }
        }
        precondition(cases == 3 * 4 * 3 * 2 * 2 * 2)

        // The runtime is the loop played above: it gates every verdict through the hold, hands
        // every answer to it, and gives the notice the page's tier.
        let watchdogFile = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop/WebContentWatchdog.swift")
        let source = (try? String(contentsOf: watchdogFile, encoding: .utf8)) ?? ""
        precondition(!source.isEmpty, "read \(watchdogFile.path)")
        precondition(source.contains("let verdict = unsavedHold.gate(policy.verdict(for: sample, state: state, now: now), now: now)"))
        precondition(source.contains("self.unsavedHold.answered(answer, reason: reason, now: now, interval: policy.sampleInterval)"))
        precondition(source.contains("self.unsavedHold.lateAnswer(late)"), "a late unsaved reply reaches the hold")
        precondition(!source.contains("unsavedHoldUntil"), "one hold, not two")
        // Every new page load forgets the old page's answers: a new process, a reload by the app, a reload in place.
        precondition(source.components(separatedBy: "        unsavedHold = UnsavedHold()\n").count - 1 == 3, "each page load resets the hold")
        precondition(!source.contains("?? true)"), "no answer is unknown, never read as \"unsaved\" by a fallback")
        let tiers = source.components(separatedBy: "tier: policy.noticeTier(for: sample.footprintBytes)").count - 1
        let updates = source.components(separatedBy: "updateNotice(level:").count - 1
        precondition(tiers == 2 && updates == 3, "every notice update is given the page's tier (\(tiers) of \(updates - 1))")

        print("WebContent holds tests passed")
    }
}
