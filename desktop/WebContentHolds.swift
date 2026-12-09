import Foundation

// MARK: - WebContent watchdog: the holds only the page or the person can end
//
// WebContentPolicy decides when a page wants a recycle; this file holds what can still keep it
// back once the moment came: the page's own answer about unsaved text (UnsavedAnswer,
// UnsavedHold), and the native notice that asks the person (MemoryNoticeState).
//
// The rule these keep (2026-11-30): a page at forceBytes or above is never left growing with no
// action and no sign. That day one page process grew from 2 GB to 14.1 GB over twelve hours,
// every recycle "held back (unsaved_work)" (the user away for an hour of it), because the notice
// had been shown and put off once at 2.2 GB, and once per process was all it ever showed.
//
// Foundation only, like WebContentPolicy.swift: `scripts/test-desktop.sh` compiles it into a
// plain test binary.

/// The page's answer to "would a reload lose text?" (`window.__walnutDesktop.hasUnsavedWork`).
enum UnsavedAnswer: String {
    case clean
    case unsaved
    /// No answer in time, or an error: a page process under heavy GC or hung. Not the same as
    /// "unsaved": the page did not say it holds anything.
    case unknown = "no_answer"

    /// What `evaluateJavaScript` delivered (nil after the deadline or on an error).
    init(pageResult: Any?) {
        if let said = pageResult as? Bool { self = said ? .unsaved : .clean } else { self = .unknown }
    }

    /// For a page that goes away and does not come back (an app restart, a closing window): only
    /// a page that said it holds nothing may go.
    var letsPageGo: Bool { self == .clean }
}

/// What the page's answers hold a memory recycle back with, from one ask to the next. The
/// watchdog asks again only after `interval` (one sample), not at every pause check.
struct UnsavedHold {
    /// A page at forceBytes that has not answered for this long, across every ask, no longer holds
    /// its recycle back. A page that cannot run a line of JavaScript for ten minutes cannot be
    /// taking typing either, and the swap still unloads the page first, so its pagehide writes the
    /// drafts it keeps if it runs at all; a reply that comes late but says "unsaved" still counts
    /// (`lateAnswer`).
    static let unansweredBound: TimeInterval = 600

    private(set) var until: Date?
    private(set) var why: String?
    /// Since when every ask went unanswered, unbroken by an answer, by a page under the threshold,
    /// or by a gap of more than a few asks (a hold on input or the budget that stopped asking).
    private(set) var unansweredSince: Date?
    private var lastUnansweredAt: Date?
    /// This page load said once that a reload would lose text (in time or late): until it says it
    /// holds nothing, no silence of its own lets the bound throw that text away.
    private(set) var saidUnsaved = false

    /// The verdict with the page's last answer applied: a recycle the page held back stays held
    /// until the next ask. A page back under the recycle threshold breaks an unanswered run.
    mutating func gate(_ verdict: WatchdogVerdict, now: Date) -> WatchdogVerdict {
        if !verdict.isForMemory { unansweredSince = nil; lastUnansweredAt = nil }
        guard case let .recycle(reason) = verdict, let until, let why, now < until else { return verdict }
        return .suppressed(reason, why: why)
    }

    /// The page answered (or did not, in time): the recycle goes, or it is held for `interval`.
    mutating func answered(_ answer: UnsavedAnswer, reason: RecycleReason, now: Date,
                           interval: TimeInterval) -> WatchdogVerdict {
        switch answer {
        case .clean:
            self = UnsavedHold()
            return .recycle(reason)
        case .unsaved:
            unansweredSince = nil
            lastUnansweredAt = nil
            saidUnsaved = true
            return hold(reason, why: "unsaved_work", until: now.addingTimeInterval(interval))
        case .unknown:
            // An answer comes about every two samples while held; a longer gap is not one run.
            if let last = lastUnansweredAt, now.timeIntervalSince(last) > 3 * interval { unansweredSince = nil }
            let since = unansweredSince ?? now
            unansweredSince = since
            lastUnansweredAt = now
            if saidUnsaved { return hold(reason, why: "unsaved_work", until: now.addingTimeInterval(interval)) }
            if reason == .footprintForced && now.timeIntervalSince(since) >= Self.unansweredBound {
                self = UnsavedHold()
                return .recycle(reason)
            }
            return hold(reason, why: "page_no_answer", until: now.addingTimeInterval(interval))
        }
    }

    /// The page's reply after the deadline: one that says "unsaved" is text the page holds, and
    /// the hold is unsaved work again, with no bound.
    mutating func lateAnswer(_ answer: UnsavedAnswer) {
        guard answer == .unsaved else { return }
        unansweredSince = nil
        lastUnansweredAt = nil
        saidUnsaved = true
        if why != nil { why = "unsaved_work" }
    }

    private mutating func hold(_ reason: RecycleReason, why: String, until: Date) -> WatchdogVerdict {
        self.until = until
        self.why = why
        return .suppressed(reason, why: why)
    }
}

/// The notice the shell draws over the page while a page at critical memory is
/// not replaced. It is native, not part of the page, because the failure it is
/// for is a page process that no longer paints: a notice in the page would be
/// as blank as the rest of it.
///
/// It is the last resort, never the way memory is handled (2026-11-11, the user,
/// after it came back every ten minutes: "you cannot make the user reload all the
/// time"). The quiet swap at the person's next short pause is the way: it keeps
/// the URL and every draft, so a critical page whose swap only waits for a pause
/// (or for its process to come of age) shows nothing. The notice shows only when
/// the swap needs the person (text a reload would lose, a page that does not
/// answer, the hourly budget spent) or has waited `quietWindow` for a pause that
/// never came, and at most ONCE per tier (WebContentPolicy.noticeTier) in a page
/// process: Later means not again until a new process, or until the page has grown
/// past another forceBytes. A deploy's reload in place keeps that (`pageLoadedAgain`).
struct MemoryNoticeState {
    /// How long a critical page may wait for the quiet swap before the notice shows.
    static let quietWindow: TimeInterval = 300
    /// How long a page must stay critical before even a hold only the person can end shows the
    /// notice. A drawing redraw lifts the page 500 to 750 MB for about a minute and falls back by
    /// itself (2026-11-29: 1392, 1944, 1207 MB; 2276 then 1962, 1633 MB a minute apart), and a
    /// notice judged on that spike asked for a reload nothing needed.
    static let spikeWindow: TimeInterval = 150
    /// Holds that only the person can end: no pause will swap such a page.
    static let needsPerson: Set<String> = ["unsaved_work", "page_no_answer", "rate_limited"]

    private(set) var shown = false
    /// The highest tier a notice was shown at in this page process (dismissed or still up); nil
    /// while none was.
    private(set) var spentTier: Int?
    /// Shown once in this page process (dismissed or still up).
    var spent: Bool { spentTier != nil }
    /// Since when this unbroken run of critical samples has been news: critical at all while
    /// nothing was shown, or past the spent tier. A dip back to the spent tier keeps the clock.
    private var criticalSince: Date?
    private var lastTier = 0

    /// One sample in, whether the notice should be on screen out. Once up it is
    /// kept through the dips under the threshold a bloated page makes (2404,
    /// 2168, 2214, 1993 MB a minute apart on 11-08) until the page is back under
    /// the warn level, the person dismisses it, or its process is replaced (`reset`).
    mutating func update(level: FootprintLevel, tier: Int = 0, verdict: WatchdogVerdict, now: Date) -> Bool {
        if level == .normal {
            shown = false
            criticalSince = nil
            return false
        }
        // A reload or swap goes now: the page after it is a new wait, never the rest of this one
        // (2026-12-03: a clock begun about 00:19, before a 00:23 reload, showed the notice at 00:32).
        if case .recycle = verdict { shown = false; criticalSince = nil; return false }
        lastTier = tier
        if shown {
            spentTier = max(spentTier ?? tier, tier)
            return true
        }
        // The wait counts only an unbroken run of critical samples: a page that fell back under
        // the recycle level was not waiting, and a later spike starts it over (2026-11-29, the
        // notice showed 11 s into a one-minute spike, on a wait that began at an earlier one).
        guard level == .critical else { criticalSince = nil; return false }
        // A page still booting after a reload or swap is not waiting for anything: its size says
        // nothing yet, and its first grown-up sample starts the wait.
        if case .suppressed(_, "process_too_young") = verdict { criticalSince = nil; return false }
        // Nor is a page read in the minute after the Mac woke: its size is the catch-up's spike.
        if case .suppressed(_, "just_woke") = verdict { criticalSince = nil; return false }
        // Nor is a page on screen under forceBytes: its new process waits for the window to go off
        // screen (WebContentPolicy.verdict), and Reload Page would ask for the swap on screen that
        // wait avoids. The wait starts over, so a page that later passes forceBytes gets its full
        // quiet window.
        if case .suppressed(_, "swap_waits_hidden") = verdict { criticalSince = nil; return false }
        if let spentTier, tier <= spentTier { return false }
        if criticalSince == nil { criticalSince = now }
        var waitsOnPerson = false
        if case let .suppressed(_, why) = verdict { waitsOnPerson = Self.needsPerson.contains(why) }
        let waited = now.timeIntervalSince(criticalSince ?? now)
        if (waitsOnPerson && waited >= Self.spikeWindow) || waited >= Self.quietWindow {
            shown = true
            spentTier = max(spentTier ?? tier, tier)
            // The next tier's wait starts when the page first reaches it, not from this run's start.
            criticalSince = nil
        }
        return shown
    }

    mutating func dismiss(at now: Date) {
        shown = false
        spentTier = max(spentTier ?? lastTier, lastTier)
        criticalSince = nil
    }

    /// A new page process: nothing it was told about the old one applies.
    mutating func reset() { self = MemoryNoticeState() }

    /// The page loaded again in its own process (a newer bundle, a server found again). The
    /// process and its memory are the same, so a notice already shown in it is not shown again
    /// at that tier (2026-11-29, the user: "this keep showing"): only a new process, or a page
    /// grown past another forceBytes, makes it news again.
    mutating func pageLoadedAgain() {
        shown = false
        criticalSince = nil
    }
}
