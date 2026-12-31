import UIKit
import UIKit.UIGestureRecognizerSubclass

/// How long a session page takes to open: from the finger lifting off whatever opened it to the
/// page's first rows on screen, with the steps between, as one `perf: session open` log line per
/// open. It is the phone's own number for an open; a UI test reads the same line to see whether
/// the rows came with no server answer (`SessionOpenSpeedUITests`).
///
/// The budget is 0.3 s a tap. A large session can exceed it before the page's read begins as
/// well as after, so the line times the steps on both sides of the read.
///
/// The steps, each the first time an open passes it (ms from the start):
/// - `page`: the page appeared (its `onAppear`);
/// - `open`: the page's store began to open (`SessionConversationStore.open`);
/// - `firstRead`: the first transcript it had (the device's copy, or the server's first answer);
/// - `rows`: the page's rows on screen (the timeline applied the last of them, and that
///   run-loop turn ended);
/// - `fresh`: the server's fresh page was in.
///
/// Beside them `askMs` and `answerMs`: when the read begun as the page was built
/// (`SessionFirstRead`) went to the server and when its answer was in (`-`: it asked nothing,
/// or got no answer).
/// `firstRead` alone cannot tell a late request from a late answer; these two can.
///
/// Only opens visible on screen count: a page that appears while the app runs in the background (a
/// push woke it and it put back the last screen) starts no open, and an open the app leaves for
/// the background ends unreported. Otherwise such an open would be reported only when the app
/// runs again, possibly much later, with no step reached. A page put back that way and then
/// shown, once the app comes to the foreground, goes untimed: it appeared off screen.
@MainActor
final class SessionOpenClock {
    static let shared = SessionOpenClock()

    /// A finger that lifted at most this long before a page appeared is the tap that opened it.
    /// Long enough that the slowest open is still timed from its tap: a page that takes longer
    /// than this to appear is the open the line is for, and a window it outlasts names it a page
    /// that opened on its own (`from=page`). A slow simulator can keep its main thread busy for
    /// several seconds building a large page, so a window of a few seconds is too short.
    /// A tap before the app left for the background opens nothing after it
    /// (`appEnteredBackground`), so a push or a link from outside is never timed from one.
    static let tapWindow: TimeInterval = 10.0
    /// An open still short of its rows or its fresh page by then is reported as it stands.
    static let reportAfter: TimeInterval = 8

    enum Step: String, CaseIterable {
        case page, open, firstRead, rows, fresh
    }

    private struct Open {
        let start: TimeInterval
        let fromTap: Bool
        var at: [Step: Int] = [:]
        var rows = 0
    }

    private var lastLift: TimeInterval?
    private var opens: [String: Open] = [:]
    /// What each page found laid out ahead (`laidOut`), for the line its open leaves.
    private var layouts: [String: String] = [:]
    /// When each page's early read asked and was answered (`earlyRead`), for the same line.
    private var earlyReads: [String: (asked: TimeInterval, answered: TimeInterval?)] = [:]
    /// Rows drawn before their page's onAppear (`rowsDrawn`): when, and how many.
    private var drawnBeforePage: [String: (time: TimeInterval, count: Int)] = [:]
    /// With no tap, how long before its onAppear a page's first rows may have drawn.
    static let drawnBeforePageWindow: TimeInterval = 1.0
    /// Each report's fields as they go to the log (tests read them here).
    var onReport: (([String: String]) -> Void)?
    /// Whether the app runs in the background now (tests set it).
    var inBackground: () -> Bool = { UIApplication.shared.applicationState == .background }

    /// `notices`: where the app's lifecycle notices come from (a test posts on its own).
    init(notices: NotificationCenter = .default) {
        notices.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.appEnteredBackground() }
        }
    }

    /// Uptime: the clock `UIEvent` and `UITouch` timestamps use.
    nonisolated static func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// A finger left the screen (`LiftWatch`).
    func fingerLifted(at time: TimeInterval) { lastLift = time }

    /// The page appeared: an open starts, at the tap that opened it when there was one.
    func pageAppeared(_ session: String, at now: TimeInterval = SessionOpenClock.now()) {
        // SwiftUI can run a page's onAppear again while it stays up: that is the same open.
        guard opens[session] == nil, !inBackground() else { return }
        let lift = lastLift.flatMap { now >= $0 && now - $0 <= Self.tapWindow ? $0 : nil }
        // One tap opens one page: a page that appears later, on its own, starts its own clock.
        lastLift = nil
        var open = Open(start: lift ?? now, fromTap: lift != nil)
        open.at[.page] = Self.ms(now - open.start)
        // Rows a held copy drew before this onAppear ran (`SessionPageCopy.held`) are this open's.
        // With no tap the open starts here, just after them: they count as drawn at its start.
        if let drawn = drawnBeforePage.removeValue(forKey: session),
           drawn.time >= open.start - (lift == nil ? Self.drawnBeforePageWindow : 0) {
            open.at[.rows] = Self.ms(max(0, drawn.time - open.start))
            open.rows = drawn.count
        }
        opens[session] = open
        let start = open.start
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.reportAfter) { [weak self] in
            MainActor.assumeIsolated { self?.report(session, start: start) }
        }
    }

    /// What the page found laid out ahead (`TimelineWarmLayouts`) as its list got its width:
    /// `ready` its rows, drawn in that same frame; `input` rows made from another input than the
    /// page's; `titles` rows whose task titles moved since; `unmade` a layout not finished yet;
    /// `none` nothing.
    func laidOut(_ session: String, _ found: String) { layouts[session] = found }
    /// The read begun as the page was built, timed where it ran: this may come later.
    func earlyRead(_ session: String, asked: TimeInterval, answered: TimeInterval?) { earlyReads[session] = (asked, answered) }
    func layoutForTesting(_ session: String) -> String? { layouts[session] }

    /// The page went away: an open it had not finished ends with it, unreported (a page that
    /// comes back starts a new open).
    func pageLeft(_ session: String) {
        opens[session] = nil
        layouts[session] = nil
        earlyReads[session] = nil
        drawnBeforePage[session] = nil
    }

    /// The app went to the background: every open still running ends unreported, and a tap
    /// before it opens nothing after it.
    func appEnteredBackground() {
        opens.removeAll()
        layouts.removeAll()
        earlyReads.removeAll()
        drawnBeforePage.removeAll()
        lastLift = nil
    }

    /// The open of `session` passed `step` now (only its first time counts).
    func reached(_ step: Step, _ session: String, rows: Int = 0, at now: TimeInterval = SessionOpenClock.now()) {
        guard var open = opens[session], open.at[step] == nil else { return }
        open.at[step] = Self.ms(now - open.start)
        if step == .rows { open.rows = rows }
        opens[session] = open
        if open.at[.rows] != nil, open.at[.fresh] != nil { report(session, start: open.start) }
    }

    /// The timeline applied `count` rows of `session`. What a run-loop turn changes is drawn as
    /// that turn ends, so the rows count as on screen at the start of the next turn.
    func rowsApplied(_ session: String, count: Int) {
        guard count > 0, opens[session]?.at[.rows] == nil else { return }
        RunLoop.main.perform(inModes: [.common]) { [weak self] in
            MainActor.assumeIsolated { self?.rowsDrawn(session, count: count) }
        }
    }

    /// Rows of `session` are on screen. Before its page's onAppear ran (a held copy draws in the
    /// page's first frame) they wait for it: the first drawn since the last tap. Rows drawn before
    /// the open's tap are not its rows.
    func rowsDrawn(_ session: String, count: Int, at now: TimeInterval = SessionOpenClock.now()) {
        if opens[session] != nil {
            reached(.rows, session, rows: count, at: now)
            return
        }
        if let kept = drawnBeforePage[session], kept.time >= (lastLift ?? now - Self.drawnBeforePageWindow) { return }
        drawnBeforePage[session] = (now, count)
    }

    /// The line an open leaves: every step, `-` for one it never reached.
    private func report(_ session: String, start: TimeInterval) {
        guard let open = opens[session], open.start == start else { return }
        opens[session] = nil
        var meta = Self.meta(session: session, open)
        meta["layout"] = layouts.removeValue(forKey: session) ?? "-"
        // One older than any open can use is an earlier page's.
        let early = earlyReads.removeValue(forKey: session).flatMap { $0.asked > start - SessionFirstRead.usable ? $0 : nil }
        meta["askMs"] = early.map { String(Self.ms($0.asked - start)) } ?? "-"
        meta["answerMs"] = early?.answered.map { String(Self.ms($0 - start)) } ?? "-"
        AppLog.info("perf", "session open", meta)
        onReport?(meta)
    }

    private static func meta(session: String, _ open: Open) -> [String: String] {
        var meta = [
            "sessionId": session,
            "from": open.fromTap ? "tap" : "page",
            "rows": String(open.rows),
            "ms": open.at[.rows].map(String.init) ?? "-",
        ]
        for step in Step.allCases { meta["\(step.rawValue)Ms"] = open.at[step].map(String.init) ?? "-" }
        return meta
    }

    private static func ms(_ seconds: TimeInterval) -> Int { Int((seconds * 1_000).rounded()) }

    /// Hears every finger leave the window and tells the clock when. It never recognizes and
    /// cancels or delays no touch, so every control keeps its touches.
    final class LiftWatch: UIGestureRecognizer {
        private static let installed = NSHashTable<UIWindow>.weakObjects()

        static func install(on window: UIWindow) {
            guard !installed.contains(window) else { return }
            installed.add(window)
            let watch = LiftWatch(target: nil, action: nil)
            watch.cancelsTouchesInView = false
            watch.delaysTouchesBegan = false
            watch.delaysTouchesEnded = false
            window.addGestureRecognizer(watch)
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            TouchFirst.touched(at: touches.map(\.timestamp).max() ?? event.timestamp)
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            let time = touches.map(\.timestamp).max() ?? event.timestamp
            TouchFirst.touched(at: time)
            MainActor.assumeIsolated { SessionOpenClock.shared.fingerLifted(at: time) }
            state = .failed
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
            state = .failed
        }

        /// Never stands in another recognizer's way.
        override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    }
}
