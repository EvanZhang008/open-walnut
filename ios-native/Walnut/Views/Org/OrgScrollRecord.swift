import UIKit

/// How the frames of a scroll came: how many were late and by how much, and how long an empty space stood
/// where a card belongs. Counts and times only.
struct OrgScrollFrames: Equatable {
    var frames = 0
    /// Frames that came half a frame late or more, and how much later than they should have in all.
    var late = 0
    var lateMs = 0.0
    var over50 = 0
    var over100 = 0
    var over250 = 0
    var worstMs = 0.0
    var empty = 0
    var emptyMs = 0.0
    var worstEmptyMs = 0.0
    /// Of the late time: in a frame the list was given new threads in (by a read or his own press), and
    /// in another one that built cards.
    var drawnMs = 0.0
    var builtMs = 0.0
    private var emptyFor = 0.0

    /// One frame, `gap` seconds after the one before; `expected`: what the screen gives a frame. `counts`
    /// false: something other than the list held it (a test's look at the app). Whether it was late.
    @discardableResult
    mutating func add(gap: TimeInterval, expected: TimeInterval, empty isEmpty: Bool = false, counts: Bool = true,
                      drawn: Bool = false, built: Bool = false) -> Bool {
        let ms = gap * 1000
        frames += 1
        emptyFor = isEmpty ? emptyFor + ms : 0
        if isEmpty {
            empty += 1
            emptyMs += ms
            worstEmptyMs = max(worstEmptyMs, emptyFor)
        }
        guard counts, gap > expected * 1.5 else { return false }
        late += 1
        lateMs += ms - expected * 1000
        if drawn { drawnMs += ms - expected * 1000 }
        if built, !drawn { builtMs += ms - expected * 1000 }
        if ms > 50 { over50 += 1 }
        if ms > 100 { over100 += 1 }
        if ms > 250 { over250 += 1 }
        worstMs = max(worstMs, ms)
        return true
    }
}

/// Whether a Threads list moves under his finger now, or glides on from it. What a read brings meanwhile
/// waits to be drawn (`OrgThreadsStore.draw`): new threads drawn in the middle of a scroll take the main thread for
/// longer than a frame, and his phone was late there most (2026-12-25, TestFlight 357: 27 frames over
/// 100 ms in the 34 scrolls a read landed in, 10 in the 44 others).
@MainActor
enum OrgHisScroll {
    /// Between two flings the list is as good as moving.
    static let restAfter: TimeInterval = 0.3
    /// A list held in the hand longer than this takes the news all the same.
    static let longest: TimeInterval = 8
    private static weak var scroll: UIScrollView?
    private static var movedAt = -Double.infinity
    /// How often a list was given new threads, and built cards: the record tells its late frames by them.
    static var draws = 0
    static var builds = 0

    static func moved(_ s: UIScrollView) {
        scroll = s
        movedAt = CACurrentMediaTime()
    }

    static var isOn: Bool {
        if CACurrentMediaTime() - movedAt < restAfter { return true }
        guard let s = scroll, s.window != nil else { return false }
        return s.isDragging || s.isDecelerating
    }
}

/// One line in the app's log for each scroll of the Threads list by a finger: how its frames came, on the
/// phone and the list it happened on. Simulator runs on made-up lists missed what he felt on his own
/// (2026-12-23, "every scroll is very slow"), and the freeze report starts at five seconds. The line holds
/// numbers alone, never a word of a thread or its id, and goes where the app's log goes: the Walnut server
/// the phone is paired with. Read with `scripts/ios-perf/phone-scrolls.mjs`.
///
/// It sees the main thread's frames, at most 60 a second on an iPhone (the app asks for no more): one the
/// graphics chip alone was late with, or a single one of 120 a second, is not in it.
@MainActor
final class OrgScrollRecord: NSObject {
    /// Scrolls less than this apart are one, so quick flings are one line.
    nonisolated static let restAfter: TimeInterval = 1
    /// A frame counts while the list moved this short a time before it: what comes at rest delays no scroll.
    nonisolated static let movingFor: TimeInterval = 0.12
    /// A scroll of fewer frames says nothing, unless one of them was long: a freeze leaves few.
    nonisolated static let least = 30

    /// The list as it is: its cards, its height in screens, and whether an empty space shows.
    struct List { var cards = 0; var screens = 0.0 }
    var list: () -> List = { List() }
    var showsEmpty: () -> Bool = { false }
    /// Where a line goes (the unit tests read it here).
    var write: ([String: String]) -> Void = { AppLog.info("org", "threads scroll", $0) }

    private(set) var frames = OrgScrollFrames()
    /// The last scroll written.
    private(set) var wrote: OrgScrollFrames?
    private var link: CADisplayLink?
    private var last: CFTimeInterval?
    private var movedAt: CFTimeInterval = 0
    private var y: CGFloat?
    private var points: CGFloat = 0
    private var height: CGFloat = 1
    private var expected: TimeInterval?
    /// What was drawn and built when the last frame came, and the one before it: what is asked for just
    /// before a frame is laid out in the next.
    private var done = (draws: 0, builds: 0), doneBefore = (draws: 0, builds: 0)

    /// The list moved. Only a finger's scroll is recorded, its glide with it: never the page going to a
    /// card, nor its keeper making room.
    func moved(_ scroll: UIScrollView) {
        guard scroll.isTracking || scroll.isDecelerating || OrgThreadsPerf.movesAsHis else { return }
        OrgHisScroll.moved(scroll)
        height = max(1, scroll.bounds.height)
        moved(to: scroll.contentOffset.y, at: CACurrentMediaTime())
        guard link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.add(to: .main, forMode: .common)
        link = l
        // A frame of an app that went to the background comes when he is back: that scroll ends here.
        NotificationCenter.default.addObserver(self, selector: #selector(end), name: UIApplication.willResignActiveNotification, object: nil)
    }

    func moved(to y: CGFloat, at now: CFTimeInterval) {
        // Timed from its first move: what freezes it before its first frame is part of it.
        if last == nil {
            last = now
            done = (OrgHisScroll.draws, OrgHisScroll.builds)
            doneBefore = done
        }
        points += self.y.map { abs(y - $0) } ?? 0
        self.y = y
        movedAt = now
    }

    /// The list's keeper moved the scroll by `dy`: he did not.
    func shifted(by dy: CGFloat) { y? += dy }

    @objc private func tick(_ l: CADisplayLink) { frame(at: l.timestamp, expected: max(l.targetTimestamp - l.timestamp, 1.0 / 120)) }

    /// The screen's frame of the time `now`.
    func frame(at now: CFTimeInterval, expected: TimeInterval) {
        guard let last, now > last else { return }
        defer { doneBefore = done; done = (OrgHisScroll.draws, OrgHisScroll.builds) }
        if last - movedAt < Self.movingFor {
            // The screen may change its rate: a frame begun at the slower one is not late at the faster.
            frames.add(gap: now - last, expected: max(expected, self.expected ?? 0), empty: showsEmpty(),
                       drawn: OrgHisScroll.draws != doneBefore.draws, built: OrgHisScroll.builds != doneBefore.builds)
        } else if now - movedAt > Self.restAfter {
            return end()
        }
        self.expected = expected
        self.last = now
    }

    /// The scroll is over: its line, and nothing runs until the next.
    @objc func end() {
        link?.invalidate()
        link = nil
        NotificationCenter.default.removeObserver(self)
        if frames.frames >= Self.least || frames.over100 > 0 {
            let f = frames, l = list()
            wrote = f
            let whole = { (v: Double) in String(Int(v.rounded())) }
            write([
                "frames": "\(f.frames)", "hz": whole(1 / (expected ?? 1)), "late": "\(f.late)", "lateMs": whole(f.lateMs),
                "drawnMs": whole(f.drawnMs), "builtMs": whole(f.builtMs),
                "worstMs": whole(f.worstMs), "over50": "\(f.over50)", "over100": "\(f.over100)", "over250": "\(f.over250)",
                "empty": "\(f.empty)", "worstEmptyMs": whole(f.worstEmptyMs), "screens": whole(Double(points / height)),
                "cards": "\(l.cards)", "listScreens": whole(l.screens),
                "lowPower": ProcessInfo.processInfo.isLowPowerModeEnabled ? "1" : "0",
            ])
        }
        frames = OrgScrollFrames()
        last = nil
        expected = nil
        y = nil
        points = 0
    }
}
