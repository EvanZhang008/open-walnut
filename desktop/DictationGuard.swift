/**
 * What a dictation take does with what it heard, decided from why it stopped.
 *
 * The bug this exists for (2026-12-04): a take was started, the lid was closed two
 * minutes later, and the recorder kept its mic open through the sleep. The 5 minute
 * cap was a DispatchQueue deadline, and that clock stops while the Mac sleeps, so the
 * cap fired only after the lid was opened an hour later: the take then recorded the
 * room for the rest of its 5 minutes and typed what it heard into the app in front.
 *
 * The rules, for every way a take can end:
 *   - The Mac sleeps, locks its screen, switches user or powers off: nobody is at the
 *     keyboard any more. The take stops at once and nothing is typed or copied; what it
 *     heard is still sent to Walnut's voice history, so a real dictation is never lost.
 *   - The Mac slept during the take (caught by the clocks, for a sleep whose notice
 *     never came): the same.
 *   - The time cap: the person did not press stop, so they may not be there. The words
 *     go to the clipboard only, never typed into whatever app is in front.
 *   - Their own stop press: their delivery settings, as before.
 *   - Their press on the pill's close button (2026-12-04, the user: "should have some button
 *     for me to close"): the take ends and the pill goes, with nothing typed or copied and no
 *     notice. Closing is not sending; the audio still goes to the voice history.
 *
 * Foundation only, so tests/desktop/dictation-guard-tests.swift runs it as a plain binary (no
 * window, no microphone).
 */

import Foundation

enum DictationStopReason: String, CaseIterable {
    case userStop
    /// The close button on the recording pill.
    case userClose
    case timeLimit
    case systemSleep
    case screenLocked
    case sessionInactive
    case poweringOff
    /// The awake clock fell behind the real one during the take: the Mac slept.
    case sleptDuringTake
}

/// A reading of both of the Mac's clocks at one moment.
struct DictationClock: Equatable {
    /// Seconds since boot, sleep included (CLOCK_MONOTONIC_RAW, mach_continuous_time).
    let continuous: TimeInterval
    /// Seconds the Mac has been awake since boot (CLOCK_UPTIME_RAW, mach_absolute_time).
    /// The same hardware counter as `continuous`, so the two part only in sleep; never
    /// CLOCK_MONOTONIC, which follows the wall clock's adjustments.
    let awake: TimeInterval

    static func now() -> DictationClock {
        DictationClock(continuous: Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9,
                       awake: Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9)
    }
}

enum DictationOutcome: Equatable {
    /// Typed and/or copied, as the person's settings say.
    case deliver
    /// Copied to the clipboard only; never typed into the app in front.
    case clipboardOnly
    /// Sent to Walnut's voice history only: nothing typed, nothing copied.
    case historyOnly
}

/// A system event that ends a take, and where macOS posts it.
struct DictationTakeEnder: Equatable {
    enum Center: Equatable { case workspace, distributed }
    let name: String
    let center: Center
    let reason: DictationStopReason
}

enum DictationGuard {
    /// Hard cap so a take pressed and forgotten cannot record forever. Counted on the
    /// clock that includes sleep, so a sleep can never stretch it.
    static let maxRecordingSeconds: TimeInterval = 300
    /// More than this between the two clocks over one take means the Mac slept.
    static let sleepSlackSeconds: TimeInterval = 3

    /// Every system event after which nobody is dictating. GlobalDictation observes each
    /// one by this name; the raw names are the AppKit constants' values (NSWorkspace
    /// .willSleepNotification.rawValue and so on), which the native test checks.
    static let takeEnders: [DictationTakeEnder] = [
        DictationTakeEnder(name: "NSWorkspaceWillSleepNotification", center: .workspace, reason: .systemSleep),
        DictationTakeEnder(name: "NSWorkspaceWillPowerOffNotification", center: .workspace, reason: .poweringOff),
        DictationTakeEnder(name: "NSWorkspaceSessionDidResignActiveNotification", center: .workspace, reason: .sessionInactive),
        DictationTakeEnder(name: "com.apple.screenIsLocked", center: .distributed, reason: .screenLocked),
    ]

    static func sleptDuring(start: DictationClock, now: DictationClock) -> Bool {
        (now.continuous - start.continuous) - (now.awake - start.awake) > sleepSlackSeconds
    }

    static func pastTimeLimit(start: DictationClock, now: DictationClock) -> Bool {
        now.continuous - start.continuous >= maxRecordingSeconds
    }

    /// Why a take that is still open should stop now, or nil to keep listening. Checked on
    /// every tick of the recorder, so a missed sleep notice is caught within a tick of waking.
    static func reasonToStop(start: DictationClock, now: DictationClock) -> DictationStopReason? {
        if sleptDuring(start: start, now: now) { return .sleptDuringTake }
        if pastTimeLimit(start: start, now: now) { return .timeLimit }
        return nil
    }

    /// The reason a take really ended. A sleep found by the clocks wins over the reason
    /// given: a stop pressed after waking, or the overdue cap firing at the wake, still holds
    /// the room the Mac woke up in.
    static func effectiveReason(_ reason: DictationStopReason, start: DictationClock, now: DictationClock) -> DictationStopReason {
        sleptDuring(start: start, now: now) ? .sleptDuringTake : reason
    }

    /// What a stopped take does with its words.
    static func outcome(for reason: DictationStopReason, start: DictationClock, now: DictationClock) -> DictationOutcome {
        switch effectiveReason(reason, start: start, now: now) {
        case .userStop: return .deliver
        case .timeLimit: return .clipboardOnly
        case .userClose, .systemSleep, .screenLocked, .sessionInactive, .poweringOff, .sleptDuringTake: return .historyOnly
        }
    }

    /// Whether the pill just goes away at the stop, with no notice after it: the person closed
    /// it themselves, or the Mac is going to sleep and nobody is there to read one.
    static func endsQuietly(_ reason: DictationStopReason) -> Bool {
        reason == .userClose || reason == .systemSleep
    }

    /// The last check before words are typed or copied, minutes after the stop at times (a
    /// cold model, a long clip): the Mac must not have slept since the stop, and no take
    /// ender (lock, user switch, sleep, wake) may have come since. `absences` counts those
    /// events over the app's life; the caller passes its value at the stop and now.
    static func mayDeliver(stoppedAt: DictationClock, now: DictationClock, absencesAtStop: Int, absencesNow: Int) -> Bool {
        absencesNow == absencesAtStop && !sleptDuring(start: stoppedAt, now: now)
    }

    /// Whether the take's audio must wait for the Mac to wake before it goes to the server.
    /// Power off sends at once: a process that is shutting down never wakes.
    static func sendsAfterWake(_ reason: DictationStopReason) -> Bool {
        reason == .systemSleep
    }

    /// The words the HUD shows for a take that was not delivered.
    /// Words for a take stopped by the person whose words were held back by `mayDeliver`.
    static let heldBackNotice = "The Mac slept or locked before the words came back. Nothing was typed; they are in Walnut's voice history"

    static func notice(for reason: DictationStopReason) -> String {
        switch reason {
        case .systemSleep, .sleptDuringTake: return "Stopped when the Mac went to sleep. Nothing was typed; the words are in Walnut's voice history"
        case .screenLocked: return "Stopped when the screen locked. Nothing was typed; the words are in Walnut's voice history"
        case .sessionInactive: return "Stopped when you switched user. Nothing was typed; the words are in Walnut's voice history"
        case .poweringOff: return "Stopped for shut down. Nothing was typed"
        case .timeLimit: return "Copied at the \(Int(maxRecordingSeconds / 60)) minute limit, not typed"
        case .userStop, .userClose: return ""
        }
    }
}
