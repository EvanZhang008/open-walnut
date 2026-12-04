import Foundation
#if canImport(AppKit)
import AppKit
#endif

// A dictation take never types what it heard after the Mac slept, locked or switched
// user, and its cap is never stretched by a sleep (desktop/DictationGuard.swift).
// 2026-12-04: a take ran through a closed lid and typed the room it woke up in.
@main
struct DictationGuardTests {
    static func clock(_ continuous: TimeInterval, _ awake: TimeInterval) -> DictationClock {
        DictationClock(continuous: continuous, awake: awake)
    }

    static func main() {
        let start = clock(1000, 800)

        // Awake the whole take: no sleep seen, at any length up to the cap.
        precondition(!DictationGuard.sleptDuring(start: start, now: clock(1010, 810)))
        precondition(!DictationGuard.sleptDuring(start: start, now: clock(1299, 1099)))
        precondition(DictationGuard.reasonToStop(start: start, now: clock(1010, 810)) == nil)

        // The case that happened: 2 minutes awake, an hour asleep, then the lid opened.
        let afterHourAsleep = clock(1000 + 120 + 3600, 800 + 120 + 1)
        precondition(DictationGuard.sleptDuring(start: start, now: afterHourAsleep))
        precondition(DictationGuard.reasonToStop(start: start, now: afterHourAsleep) == .sleptDuringTake)

        // A short sleep is still a sleep.
        precondition(DictationGuard.sleptDuring(start: start, now: clock(1030, 820)))

        // The cap counts sleep: 5 minutes on the clock that includes it.
        precondition(DictationGuard.pastTimeLimit(start: start, now: clock(1300, 1100)))
        precondition(!DictationGuard.pastTimeLimit(start: start, now: clock(1299, 1099)))
        precondition(DictationGuard.reasonToStop(start: start, now: clock(1300, 1100)) == .timeLimit)

        // Every way a take ends, awake the whole time.
        let awakeNow = clock(1060, 860)
        for reason in DictationStopReason.allCases {
            let outcome = DictationGuard.outcome(for: reason, start: start, now: awakeNow)
            switch reason {
            case .userStop: precondition(outcome == .deliver, "a stop the person pressed delivers")
            case .timeLimit: precondition(outcome == .clipboardOnly, "the cap never types into the app in front")
            case .userClose:
                // The pill's close button (2026-12-04): closing is not sending.
                precondition(outcome == .historyOnly, "the close button never types or copies")
                precondition(DictationGuard.endsQuietly(reason), "a pill the person closed goes with no notice after it")
            case .systemSleep, .screenLocked, .sessionInactive, .poweringOff, .sleptDuringTake:
                precondition(outcome == .historyOnly, "\(reason) ends the take with nothing typed or copied")
                precondition(!DictationGuard.notice(for: reason).isEmpty, "\(reason) says why it stopped")
            }
        }

        // A take that ends with no notice is one the person closed, or one nobody is there to
        // read about; every other stop that keeps the words back says so.
        for reason in DictationStopReason.allCases where DictationGuard.outcome(for: reason, start: start, now: awakeNow) == .historyOnly {
            precondition(DictationGuard.endsQuietly(reason) || !DictationGuard.notice(for: reason).isEmpty,
                         "\(reason) keeps the words back and must either say so or be a close the person asked for")
        }
        precondition(!DictationGuard.endsQuietly(.userStop) && !DictationGuard.endsQuietly(.timeLimit))

        // After a sleep, no reason delivers: not even a stop pressed right after waking,
        // and not the cap firing after the wake.
        for reason in DictationStopReason.allCases {
            precondition(DictationGuard.outcome(for: reason, start: start, now: afterHourAsleep) == .historyOnly,
                         "\(reason) after a sleep must not type or copy")
        }

        // Every reason a system event gives has an observer, and every system reason is observed.
        let observed = Set(DictationGuard.takeEnders.map(\.reason))
        for reason in [DictationStopReason.systemSleep, .screenLocked, .sessionInactive, .poweringOff] {
            precondition(observed.contains(reason), "\(reason) has no system notification observed")
        }
        precondition(DictationGuard.sendsAfterWake(.systemSleep))
        for reason in DictationStopReason.allCases where reason != .systemSleep {
            precondition(!DictationGuard.sendsAfterWake(reason), "\(reason) sends at once (power off never wakes)")
        }

        // The notice and the log name a sleep, not the cap that came due during it.
        precondition(DictationGuard.effectiveReason(.timeLimit, start: start, now: afterHourAsleep) == .sleptDuringTake)
        precondition(DictationGuard.effectiveReason(.userStop, start: start, now: afterHourAsleep) == .sleptDuringTake)
        precondition(DictationGuard.effectiveReason(.timeLimit, start: start, now: clock(1300, 1100)) == .timeLimit)
        precondition(DictationGuard.notice(for: .timeLimit).contains("5 minute"))

        // Delivery, possibly minutes after the stop: held back by a sleep or any take ender since.
        let stopped = clock(5000, 4000)
        precondition(DictationGuard.mayDeliver(stoppedAt: stopped, now: clock(5040, 4040), absencesAtStop: 2, absencesNow: 2))
        precondition(!DictationGuard.mayDeliver(stoppedAt: stopped, now: clock(5040, 4040), absencesAtStop: 2, absencesNow: 3),
                     "a lock after the stop holds the words back")
        precondition(!DictationGuard.mayDeliver(stoppedAt: stopped, now: clock(5600, 4010), absencesAtStop: 2, absencesNow: 2),
                     "a sleep after the stop holds the words back, even with its notice missed")

        // The clocks read on this machine: the awake clock never runs ahead of the one with sleep.
        let now = DictationClock.now()
        precondition(now.continuous > 0 && now.awake > 0 && now.awake <= now.continuous + 0.001)

        #if canImport(AppKit)
        // The raw names are the AppKit constants macOS posts.
        let names = Set(DictationGuard.takeEnders.map(\.name))
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.willPowerOffNotification,
                     NSWorkspace.sessionDidResignActiveNotification] {
            precondition(names.contains(name.rawValue), "\(name.rawValue) is not observed")
        }
        for ender in DictationGuard.takeEnders where ender.name.hasPrefix("NSWorkspace") {
            precondition(ender.center == .workspace, "\(ender.name) is posted on NSWorkspace's own center")
        }
        #endif

        print("dictation guard tests passed")
    }
}
