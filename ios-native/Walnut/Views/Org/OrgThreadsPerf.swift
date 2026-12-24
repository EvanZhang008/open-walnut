import SwiftUI
import UIKit

/// What the Threads list costs, for `ThreadsListPerfUITests` (2026-12-09: on a heavy page every
/// scroll stuttered and every tap lagged). DEBUG builds launched with `-walnut.debugThreadsPerf YES`
/// count body evaluations and Markdown parses, and time every frame; anything else does nothing.
/// A UI test reads the numbers from one accessibility element (`Probe`), whose label is computed
/// when it is read, so reading it redraws nothing.
enum OrgThreadsPerf {
    enum Counter: String, CaseIterable {
        /// The list's content (`OrgThreadsView.content`), a card's body, a box stack's and a box
        /// row's, a letter or card body's Markdown asked for, a Markdown parse (any caller), a reply
        /// box's body, a sections pass, a boxes pass.
        case list, card, boxStack, boxRow, markdown, parse, replyBox, sections, boxes
        /// `OrgCardWindow`: a card and a conversation built again, one taken away, one built only to be
        /// measured, everything laid out again (another width or text size).
        case builtCard, builtBox, dropped, changed, remeasured
    }

    #if DEBUG
    static let on = UserDefaults.standard.bool(forKey: "walnut.debugThreadsPerf")
    /// Written from the main thread and from the timeline's parse actor (`MarkdownParser`): only
    /// under `lock`.
    nonisolated(unsafe) private static var counts: [Counter: Int] = [:]
    private static let lock = NSLock()
    #endif

    #if DEBUG
    /// Where a cold open of the list spends its time: each step at its ms since the process started.
    nonisolated(unsafe) private static var steps: [String] = []
    #endif

    /// A step of opening the list (`steps`), when the probe is on.
    static func step(_ name: String) {
        #if DEBUG
        guard on else { return }
        let ms = Int(Date().timeIntervalSince(LaunchTrace.processStart) * 1000)
        lock.lock(); defer { lock.unlock() }
        if steps.count < 400 { steps.append("\(name)@\(ms)") }
        #endif
    }

    /// One more of `c`.
    @inline(__always) static func count(_ c: Counter) {
        #if DEBUG
        guard on else { return }
        lock.lock(); defer { lock.unlock() }
        if c == .card, counts[c] == nil, steps.count < 40 {
            steps.append("firstCard@\(Int(Date().timeIntervalSince(LaunchTrace.processStart) * 1000))")
        }
        counts[c, default: 0] += 1
        #endif
    }

    /// A tap on the list was handled: the time until the next frame is its stall.
    @inline(__always) static func tapped() {
        #if DEBUG
        guard on else { return }
        Frames.shared.tapAt = CACurrentMediaTime()
        Frames.shared.worstSinceTapMs = 0
        #endif
    }

    /// The DEBUG driver moves the list as his finger would, never the page by itself: the list then builds
    /// and holds as it does for him (2026-12-24 review: its runs had measured the page's own scroll).
    @MainActor static var movesAsHis: Bool {
        #if DEBUG
        return Driver.shared.moves
        #else
        return false
        #endif
    }

    /// The list whose empty spaces the frames look for.
    @MainActor static func watch(_ cards: OrgCardWindow) {
        #if DEBUG
        Frames.shared.cards = cards
        #endif
    }

    #if DEBUG
    /// Every frame's gap, from a display link on the main run loop (it ticks while he drags).
    final class Frames: NSObject {
        nonisolated(unsafe) static let shared = Frames()
        private var link: CADisplayLink?
        private var last: CFTimeInterval = 0
        var tapAt: CFTimeInterval?
        /// The longest frame since the last tap: what he waits for after it.
        var worstSinceTapMs = 0.0
        /// When the probe's label was last read: a test's own snapshot holds the main thread, and the
        /// gap it makes is the test's, not the list's.
        var readAt: CFTimeInterval = 0
        private(set) var frames = 0
        private(set) var hitches = 0
        private(set) var hitchMs = 0.0
        private(set) var over50 = 0
        private(set) var over100 = 0
        private(set) var over250 = 0
        private(set) var worstMs = 0.0
        private(set) var skipped = 0
        private(set) var taps: [Int] = []
        /// Frames that showed him an empty space while the list moved, and how long in all and at a time.
        nonisolated(unsafe) weak var cards: OrgCardWindow?
        private(set) var holes = 0
        private(set) var holeMs = 0.0
        private(set) var worstHoleMs = 0.0
        private var holeFor = 0.0

        func start() {
            guard link == nil else { return }
            let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
            l.add(to: .main, forMode: .common)
            link = l
        }

        @objc private func tick(_ l: CADisplayLink) {
            let now = CACurrentMediaTime()
            defer { last = now }
            if let t = tapAt {
                taps.append(Int(((now - t) * 1000).rounded()))
                tapAt = nil
            }
            guard last > 0 else { return }
            let gap = now - last
            frames += 1
            if MainActor.assumeIsolated({ cards?.showsHole == true }) {
                holes += 1
                holeMs += gap * 1000
                holeFor += gap * 1000
                worstHoleMs = max(worstHoleMs, holeFor)
            } else {
                holeFor = 0
            }
            let expected = max(l.targetTimestamp - l.timestamp, 1.0 / 120)
            guard gap > expected * 1.5 else { return }
            // A snapshot the test took in this gap: not counted.
            if readAt >= last && readAt <= now { skipped += 1; return }
            let ms = gap * 1000
            worstSinceTapMs = max(worstSinceTapMs, ms)
            hitches += 1
            hitchMs += ms - expected * 1000
            if ms > 50 { over50 += 1 }
            if ms > 100 { over100 += 1 }
            if ms > 250 { over250 += 1; OrgThreadsPerf.step("gap\(Int(ms))ms") }
            worstMs = max(worstMs, ms)
        }
    }

    /// The numbers as one line: "list=3 card=120 ... frames=600 hitches=4 hitchMs=96 ...".
    @MainActor static var summary: String {
        let f = Frames.shared
        let now = { lock.lock(); defer { lock.unlock() }; return counts }()
        let c = Counter.allCases.map { "\($0.rawValue)=\(now[$0] ?? 0)" }
        let t = ["frames=\(f.frames)", "hitches=\(f.hitches)", "hitchMs=\(Int(f.hitchMs))", "over50=\(f.over50)",
                 "over100=\(f.over100)", "over250=\(f.over250)", "worstMs=\(Int(f.worstMs))", "worstSinceTapMs=\(Int(f.worstSinceTapMs))", "skipped=\(f.skipped)",
                 "holes=\(f.holes)", "holeMs=\(Int(f.holeMs))", "worstHoleMs=\(Int(f.worstHoleMs))",
                 "taps=\(f.taps.map(String.init).joined(separator: ","))", "auto=\(Driver.shared.stats)",
                 "typed=\(Typer.shared.stats)",
                 "steps=\({ lock.lock(); defer { lock.unlock() }; return steps.joined(separator: ",") }())"]
        return (c + t).joined(separator: " ")
    }

    /// Seconds the list scrolls itself once the probe is first read (`-walnut.debugThreadsAutoScroll`),
    /// 0 for never: a scroll with no test query in it, as on his phone, where none snapshots the
    /// screen (an XCTest drag snapshots the whole accessibility tree around every gesture).
    static let autoScrollSeconds = UserDefaults.standard.double(forKey: "walnut.debugThreadsAutoScroll")
    /// Seconds from that first read to the scroll (`-walnut.debugThreadsAutoScrollDelay`, at least 8):
    /// any snapshot reads the probe, the launch's too, so a test that first walks to its page asks for more.
    static let autoScrollDelay = max(UserDefaults.standard.double(forKey: "walnut.debugThreadsAutoScrollDelay"), 8)
    /// `-walnut.debugScrollReport YES`: the scroll starts by itself (no test reads the probe) and its
    /// numbers go to `tmp/scroll-report.txt` in the app's container, for a run with no XCTest in it
    /// (`scripts/ios-perf/real-scroll.sh`, on a real server's own tasks).
    static let reports = UserDefaults.standard.bool(forKey: "walnut.debugScrollReport")
    static func writeReport(_ line: String) {
        guard reports else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("scroll-report.txt")
        try? Data((line + "\n").utf8).write(to: url)
    }

    /// Scrolls the tallest scroll view in the window down and up at a fling's speed, one step a frame.
    @MainActor final class Driver: NSObject {
        static let shared = Driver()
        private weak var scroll: UIScrollView?
        private var link: CADisplayLink?
        private var armed = false
        var moves: Bool { link != nil }
        private var startAt: CFTimeInterval = 0
        private var last: CFTimeInterval = 0
        private var down = true
        /// Points a second (a quick fling's glide).
        private let speed: CGFloat = 2400
        /// `-walnut.debugThreadsFlings YES`: a fling that slows down over a second, then a second's rest,
        /// over and over, as a person reads; only the frames of the flings are counted.
        private let flings = UserDefaults.standard.bool(forKey: "walnut.debugThreadsFlings")
        /// `-walnut.debugThreadsFlicks YES`: fourteen quick flings half a second apart, each faster, as when
        /// he looks for something far away; two seconds' rest, and back.
        private let flicks = UserDefaults.standard.bool(forKey: "walnut.debugThreadsFlicks")
        private func flickSpeed(_ t: Double) -> CGFloat {
            let burst = t.truncatingRemainder(dividingBy: 9)
            guard burst < 7 else { return 0 }
            down = Int(t / 9) % 2 == 0
            let n = (burst / 0.5).rounded(.down)
            return CGFloat(min(6700 + 1500 * n, 20000) * exp(-2 * (burst - n * 0.5)))
        }

        /// Its own frames while it scrolls: "frames/hitches/hitchMs/over50/over100/over250/worstMs/points".
        private(set) var stats = "none"
        private var frames = 0, hitches = 0, over50 = 0, over100 = 0, over250 = 0
        private var hitchMs = 0.0, worstMs = 0.0, points: CGFloat = 0

        /// Starts 8 s after the first read, so the test's launch and its first read have ended.
        func arm(in window: UIWindow) {
            guard !armed else { return }
            armed = true
            Task { @MainActor [weak self, weak window] in
                try? await Task.sleep(for: .seconds(OrgThreadsPerf.autoScrollDelay))
                // `-walnut.debugScrollChat YES`: the chat under the Threads sheet the push opened.
                if UserDefaults.standard.bool(forKey: "walnut.debugScrollChat") {
                    window?.rootViewController?.dismiss(animated: false)
                    try? await Task.sleep(for: .seconds(3))
                }
                guard let self, let window, let s = Self.tallest(in: window) else { return }
                self.scroll = s
                self.startAt = CACurrentMediaTime()
                OrgThreadsPerf.writeReport("scrolling content=\(Int(s.contentSize.height)) \(OrgThreadsPerf.summary)")
                let l = CADisplayLink(target: self, selector: #selector(self.tick(_:)))
                l.add(to: .main, forMode: .common)
                self.link = l
            }
        }

        private static func tallest(in view: UIView) -> UIScrollView? {
            var best: UIScrollView?
            func walk(_ v: UIView) {
                if let s = v as? UIScrollView, s.contentSize.height > (best?.contentSize.height ?? 0) { best = s }
                v.subviews.forEach(walk)
            }
            walk(view)
            return best
        }

        /// `-walnut.debugScrollStops <n>`: then it stands at n places from the list's top to its end, three
        /// seconds each, for a picture of every one: two builds' pictures show what one draws and the other not.
        private func standAtStops(_ s: UIScrollView) {
            let stops = UserDefaults.standard.integer(forKey: "walnut.debugScrollStops")
            guard stops > 1 else { return }
            Task { @MainActor in
                for n in 0..<stops {
                    let top = -s.adjustedContentInset.top
                    let bottom = max(top, s.contentSize.height - s.bounds.height + s.adjustedContentInset.bottom)
                    s.setContentOffset(CGPoint(x: 0, y: (top + (bottom - top) * CGFloat(n) / CGFloat(stops - 1)).rounded()), animated: false)
                    try? await Task.sleep(for: .seconds(1.5))
                    OrgThreadsPerf.writeReport("stop=\(n) content=\(Int(s.contentSize.height))")
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }

        @objc private func tick(_ l: CADisplayLink) {
            guard let s = scroll else { l.invalidate(); return }
            let now = CACurrentMediaTime()
            defer { last = now }
            guard last > 0 else { return }
            if now - startAt > OrgThreadsPerf.autoScrollSeconds {
                l.invalidate()
                link = nil
                OrgThreadsPerf.writeReport("done content=\(Int(s.contentSize.height)) \(OrgThreadsPerf.summary)")
                standAtStops(s)
                return
            }
            let gap = now - last
            let phase = (now - startAt).truncatingRemainder(dividingBy: 2)
            // A frame that began in the fling is the fling's, however long it took.
            if flings, (last - startAt).truncatingRemainder(dividingBy: 2) >= 1 { return }
            let expected = max(l.targetTimestamp - l.timestamp, 1.0 / 120)
            frames += 1
            if gap > expected * 1.5 {
                let ms = gap * 1000
                hitches += 1
                hitchMs += ms - expected * 1000
                if ms > 50 { over50 += 1 }
                if ms > 100 { over100 += 1 }
                if ms > 250 { over250 += 1 }
                worstMs = max(worstMs, ms)
            }
            stats = "\(frames)/\(hitches)/\(Int(hitchMs))/\(over50)/\(over100)/\(over250)/\(Int(worstMs))/\(Int(points))"
            let top = -s.adjustedContentInset.top
            let bottom = max(top, s.contentSize.height - s.bounds.height + s.adjustedContentInset.bottom)
            // At most two frames' worth a step, so a long frame never jumps the page by a screen.
            let now60 = flicks ? flickSpeed(now - startAt) : flings ? (phase < 1 ? 5200 * CGFloat(exp(-3 * phase)) : 0) : speed
            let step = now60 * CGFloat(min(now - last, 1.0 / 30))
            var y = s.contentOffset.y + (down ? step : -step)
            if y >= bottom { y = bottom; down = false }
            if y <= top { y = top; down = true }
            points += abs(y - s.contentOffset.y)
            s.contentOffset = CGPoint(x: s.contentOffset.x, y: y)
        }
    }

    /// Words the focused text box types to itself once the probe is first read
    /// (`-walnut.debugThreadsAutoType "<words>"`), one character every `typeGap` seconds, starting
    /// `typeDelay` seconds later: typing with no test query in it, as on his phone (an XCTest
    /// `typeText` snapshots the whole accessibility tree for every key, which on a heavy page holds
    /// the main thread far longer than the key does).
    static let autoTypeWords = UserDefaults.standard.string(forKey: "walnut.debugThreadsAutoType") ?? ""
    static let typeDelay = max(UserDefaults.standard.double(forKey: "walnut.debugThreadsAutoTypeDelay"), 8)
    static let typeGap = 0.15

    /// Types `autoTypeWords` into the first responder, a character a step, and times each frame
    /// from the first key to a second after the last.
    @MainActor final class Typer: NSObject {
        static let shared = Typer()
        private var armed = false
        private var link: CADisplayLink?
        private var last: CFTimeInterval = 0
        private var endAt: CFTimeInterval = .infinity
        /// "keys/frames/hitches/hitchMs/over50/over100/over250/worstMs/keyWorstMs"; "none" before it ran.
        private(set) var stats = "none"
        private var keys = 0, frames = 0, hitches = 0, over50 = 0, over100 = 0, over250 = 0
        private var hitchMs = 0.0, worstMs = 0.0, keyWorstMs = 0.0

        func arm(in window: UIWindow) {
            guard !armed, !OrgThreadsPerf.autoTypeWords.isEmpty else { return }
            armed = true
            Task { @MainActor [weak self, weak window] in
                // Any snapshot reads the probe, the launch's too: wait for a field in focus (the
                // test taps the chat box), then `typeDelay` more so its tap and keyboard have settled.
                var field: UIKeyInput?
                for _ in 0..<240 {
                    try? await Task.sleep(for: .seconds(0.5))
                    guard let window else { return }
                    if let f = Self.firstResponder(in: window) { field = f; break }
                }
                try? await Task.sleep(for: .seconds(OrgThreadsPerf.typeDelay))
                guard let self, let field else { self?.stats = "no-field"; return }
                let l = CADisplayLink(target: self, selector: #selector(self.tick(_:)))
                l.add(to: .main, forMode: .common)
                self.link = l
                for ch in OrgThreadsPerf.autoTypeWords {
                    let t = CACurrentMediaTime()
                    field.insertText(String(ch))
                    self.keys += 1
                    self.keyWorstMs = max(self.keyWorstMs, (CACurrentMediaTime() - t) * 1000)
                    try? await Task.sleep(for: .seconds(OrgThreadsPerf.typeGap))
                }
                self.endAt = CACurrentMediaTime() + 1
            }
        }

        /// The first responder wherever it is (a field in another window too): it answers an action
        /// sent to nil.
        private static func firstResponder(in view: UIView) -> UIKeyInput? {
            Responder.found = nil
            UIApplication.shared.sendAction(#selector(UIResponder.walnutPerfFindFirstResponder), to: nil, from: nil, for: nil)
            return Responder.found as? UIKeyInput
        }

        @objc private func tick(_ l: CADisplayLink) {
            let now = CACurrentMediaTime()
            defer { last = now }
            guard last > 0 else { return }
            if now > endAt { l.invalidate(); link = nil }
            let gap = now - last
            let expected = max(l.targetTimestamp - l.timestamp, 1.0 / 120)
            frames += 1
            if gap > expected * 1.5 {
                let ms = gap * 1000
                hitches += 1
                hitchMs += ms - expected * 1000
                if ms > 50 { over50 += 1 }
                if ms > 100 { over100 += 1 }
                if ms > 250 { over250 += 1 }
                worstMs = max(worstMs, ms)
            }
            stats = "\(keys)/\(frames)/\(hitches)/\(Int(hitchMs))/\(over50)/\(over100)/\(over250)/\(Int(worstMs))/\(Int(keyWorstMs))"
        }
    }

    @MainActor enum Responder { static weak var found: UIResponder? }

    /// The element a UI test reads (`debug.threadsPerf`); it starts the frame timer.
    struct Probe: UIViewRepresentable {
        final class Element: UIView {
            override var accessibilityLabel: String? {
                get {
                    Frames.shared.readAt = CACurrentMediaTime()
                    if autoScrollSeconds > 0, let w = window { Driver.shared.arm(in: w) }
                    if !autoTypeWords.isEmpty, let w = window { Typer.shared.arm(in: w) }
                    return OrgThreadsPerf.summary
                }
                set {}
            }
            override func didMoveToWindow() {
                super.didMoveToWindow()
                if reports, autoScrollSeconds > 0, let w = window { Driver.shared.arm(in: w) }
            }
        }
        func makeUIView(context: Context) -> Element {
            let v = Element()
            v.isAccessibilityElement = true
            v.accessibilityIdentifier = "debug.threadsPerf"
            Frames.shared.start()
            return v
        }
        func updateUIView(_ uiView: Element, context: Context) {}
    }
    #endif
}

#if DEBUG
extension UIResponder {
    /// `OrgThreadsPerf.Typer`'s way to the first responder.
    @MainActor @objc func walnutPerfFindFirstResponder() { OrgThreadsPerf.Responder.found = self }
}
#endif
