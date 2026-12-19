import XCTest
@testable import Walnut

/// Invariants of the freeze-context registry (the "WHERE did it freeze" side of
/// MainThreadWatchdog). These matter because the registry is read from a
/// BACKGROUND thread while the main thread is dead: if a snapshot key goes
/// missing, or the keyboard counter stops windowing, a field freeze report goes
/// back to being undiagnosable.
final class FreezeContextTests: XCTestCase {

    private var context: FreezeContext { FreezeContext.shared }

    override func setUp() {
        super.setUp()
        context.resetForTesting()
    }

    override func tearDown() {
        context.resetForTesting()
        super.tearDown()
    }

    // MARK: - Snapshot round-trip

    func testSnapshotCarriesEveryContextKey() {
        let meta = context.snapshotMeta()
        for key in [
            "ctxScreen", "ctxKeyboard", "ctxKbFlips10s", "ctxDraftChars",
            "ctxHistoryRows", "ctxRowsOf", "ctxLiveChars", "ctxLiveTruncated",
            "ctxMemoryMB", "ctxTrail", "ctxMainWork",
        ] {
            XCTAssertNotNil(meta[key], "freeze meta must always carry \(key)")
        }
    }

    func testPushedStateRoundTripsIntoSnapshot() {
        context.setScreen("session:1a2b3c4d")
        context.setDraftChars(148)
        context.setHistoryRows(412, on: .session("1a2b3c4d-0000"))
        context.setLiveText(chars: 96_000, truncated: true, on: .session("1a2b3c4d-0000"))
        context.noteKeyboard(visible: true)

        let meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxScreen"], "session:1a2b3c4d")
        XCTAssertEqual(meta["ctxDraftChars"], "148")
        XCTAssertEqual(meta["ctxHistoryRows"], "412")
        XCTAssertEqual(meta["ctxRowsOf"], "session:1a2b3c4d")
        XCTAssertEqual(meta["ctxLiveChars"], "96000")
        XCTAssertEqual(meta["ctxLiveTruncated"], "1")
        XCTAssertEqual(meta["ctxKeyboard"], "shown")
    }

    // MARK: - Each page's rows are its own

    /// The class: two pages that both load when the app comes back to the foreground
    /// (the main chat, and the session on screen) wrote one number, and the heartbeat
    /// carried whichever wrote last. A session's page of 146 rows read as 11 because
    /// the main chat finished loading a quarter of a second after it (2026-12-18).
    func testAPageLoadingBehindTheScreenDoesNotSpeakForIt() {
        let session = FreezeContext.Surface.session("7ac4c0b4-made-up")
        context.setScreen("tasks")
        context.setScreen(session.name)
        // Every order of the two pages' writes, rows and live text alike.
        let writes: [(String, () -> Void)] = [
            ("session rows", { self.context.setHistoryRows(146, on: session) }),
            ("session live", { self.context.setLiveText(chars: 1_533, truncated: false, on: session) }),
            ("chat rows", { self.context.setHistoryRows(11, on: .chat) }),
            ("chat live", { self.context.setLiveText(chars: 40, truncated: true, on: .chat) }),
        ]
        for order in Self.orders(of: Array(writes.indices)) {
            context.resetForTesting()
            context.setScreen(session.name)
            order.forEach { writes[$0].1() }
            let meta = context.snapshotMeta()
            let said = order.map { writes[$0].0 }.joined(separator: ", ")
            XCTAssertEqual(meta["ctxHistoryRows"], "146", said)
            XCTAssertEqual(meta["ctxLiveChars"], "1533", said)
            XCTAssertEqual(meta["ctxLiveTruncated"], "0", said)
            XCTAssertEqual(meta["ctxRowsOf"], session.name, said)
        }
        // And the other way round: the main chat on screen, a session loading behind it.
        context.resetForTesting()
        context.setScreen("chat")
        context.setHistoryRows(11, on: .chat)
        context.setHistoryRows(146, on: session)
        XCTAssertEqual(context.snapshotMeta()["ctxHistoryRows"], "11")
        XCTAssertEqual(context.snapshotMeta()["ctxRowsOf"], "chat")
    }

    /// A screen with no rows of its own (the inbox), or a page that has said nothing
    /// yet, reports the page that wrote last and names it, so the number is never
    /// read as the screen's.
    func testANumberAlwaysNamesThePageItBelongsTo() {
        XCTAssertEqual(context.snapshotMeta()["ctxRowsOf"], "-")
        XCTAssertEqual(context.snapshotMeta()["ctxHistoryRows"], "0")

        context.setScreen("session:deadbeef")
        context.setHistoryRows(11, on: .chat)
        var meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxScreen"], "session:deadbeef")
        XCTAssertEqual(meta["ctxHistoryRows"], "11")
        XCTAssertEqual(meta["ctxRowsOf"], "chat")

        context.setHistoryRows(122, on: .session("deadbeef-made-up"))
        context.setScreen("inbox")
        context.setHistoryRows(12, on: .chat)
        meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxScreen"], "inbox")
        XCTAssertEqual(meta["ctxHistoryRows"], "12")
        XCTAssertEqual(meta["ctxRowsOf"], "chat")

        context.clearScreen("inbox")
        meta = context.snapshotMeta()
        XCTAssertEqual(meta["ctxHistoryRows"], "122")
        XCTAssertEqual(meta["ctxRowsOf"], "session:deadbeef")
    }

    /// The pages remembered are bounded: the sessions written longest ago go first, the
    /// main chat never (it is written rarely and is always one tab away).
    func testOnlyTheLastPagesWrittenAreKept() {
        context.setHistoryRows(11, on: .chat)
        for i in 0..<(FreezeContext.gaugeLimit + 4) {
            context.setHistoryRows(100 + i, on: .session(String(format: "%08d-made-up", i)))
        }
        context.setScreen("chat")
        XCTAssertEqual(context.snapshotMeta()["ctxRowsOf"], "chat")
        XCTAssertEqual(context.snapshotMeta()["ctxHistoryRows"], "11")
        context.setScreen(FreezeContext.Surface.session("00000000-made-up").name)
        XCTAssertNotEqual(context.snapshotMeta()["ctxRowsOf"], "session:00000000", "the session written first is gone")
        let newest = FreezeContext.Surface.session(String(format: "%08d-made-up", FreezeContext.gaugeLimit + 3))
        context.setScreen(newest.name)
        XCTAssertEqual(context.snapshotMeta()["ctxHistoryRows"], String(100 + FreezeContext.gaugeLimit + 3))
    }

    /// Guard for the class: a gauge of one page's content kept on the shared context
    /// names its page. A new `set...` on the context (whatever its access level, on one
    /// line or several) is either on the list of what the whole app has one of (the
    /// screen, the keyboard's draft), or takes a `Surface`; and the gauges are written
    /// in one place.
    func testEveryGaugeOfAPagesContentNamesItsPage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appendingPathComponent("Walnut/Core/FreezeContext.swift"), encoding: .utf8)
        let appWide: Set<String> = ["setScreen", "setDraftChars", "setCrumbSink", "setRoot"]
        let signature = try NSRegularExpression(pattern: #"\bfunc (set\w*)\s*\(([^{]*)\{"#)
        var setters: [String] = []
        for match in signature.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
            let name = String(source[Range(match.range(at: 1), in: source)!])
            let parameters = String(source[Range(match.range(at: 2), in: source)!])
            setters.append(name)
            if appWide.contains(name) { continue }
            XCTAssertTrue(parameters.contains("on surface: Surface"), "\(name) keeps a page's content without naming the page")
        }
        XCTAssertTrue(setters.contains("setHistoryRows") && setters.contains("setLiveText"), "the source was read: \(setters)")
        let writes = try NSRegularExpression(pattern: #"gauges\[[^\]]*\]\s*=[^=]"#)
            .numberOfMatches(in: source, range: NSRange(source.startIndex..., in: source))
        XCTAssertEqual(writes, 2, "a gauge is written (and the oldest dropped) only in writeGaugeLocked")
    }

    private static func orders(of items: [Int]) -> [[Int]] {
        guard items.count > 1 else { return [items] }
        return items.indices.flatMap { i -> [[Int]] in
            var rest = items
            let head = rest.remove(at: i)
            return orders(of: rest).map { [head] + $0 }
        }
    }

    /// SwiftUI runs the INCOMING view's onAppear before the outgoing view's
    /// onDisappear. An unconditional clear would therefore erase the screen the
    /// user just navigated to — the name guard is what prevents that.
    func testLeavingRestoresThePreviousScreenAndIgnoresStaleClears() {
        context.setScreen("tasks")
        context.setScreen("session:deadbeef")
        context.clearScreen("session:deadbeef")
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "tasks")

        context.setScreen("chat")
        context.clearScreen("session:deadbeef") // stale disappear, arrives late
        XCTAssertEqual(context.snapshotMeta()["ctxScreen"], "chat",
                       "a stale disappear must not clobber the current screen")
    }

    func testMemoryReadIsPlausible() {
        // Read off-main deliberately: the watchdog's report path never touches
        // the main thread, so this call must be safe from any queue.
        let expectation = expectation(description: "memory read off-main")
        DispatchQueue.global(qos: .utility).async {
            let mb = FreezeContext.residentMemoryMB()
            XCTAssertGreaterThan(mb, 0, "phys_footprint should be readable off-main")
            XCTAssertLessThan(mb, 20_000, "implausible footprint — wrong units?")
            expectation.fulfill()
        }
        wait(for: [expectation], timeout: 5)
    }

    // MARK: - Breadcrumb ring buffer

    func testTrailKeepsTheLastEightEventsNewestFirst() {
        for i in 0..<12 { context.note("e\(i)") }
        let trail = context.snapshotMeta()["ctxTrail"] ?? ""
        let parts = trail.components(separatedBy: " | ")
        XCTAssertEqual(parts.count, 8, "ring buffer must stay bounded at 8")
        XCTAssertTrue(parts.first?.contains("e11") == true, "newest event comes first")
        XCTAssertTrue(parts.last?.contains("e4") == true, "oldest kept event is #4")
        XCTAssertFalse(trail.contains("e3"), "evicted events must be gone")
    }

    func testTrailCarriesMagnitudeAndAge() {
        context.note("voice-transcribed", 148)
        let trail = context.snapshotMeta()["ctxTrail"] ?? ""
        XCTAssertTrue(trail.contains("voice-transcribed:148"), "trail was: \(trail)")
        // Formatted as "-<age>s <name>" — the age is what pairs a breadcrumb
        // with the stall onset.
        XCTAssertTrue(trail.hasPrefix("-"), "trail entries lead with a relative age")
    }

    func testEmptyTrailIsAPlaceholderNotAnEmptyString() {
        XCTAssertEqual(context.snapshotMeta()["ctxTrail"], "-")
    }

    // MARK: - Keyboard counter windowing

    /// THE probe for the suspected show/hide oscillation. It must count only
    /// events inside the 10s window — an all-time counter would make every
    /// long-lived session look like it was oscillating.
    func testKeyboardTransitionsWindowsToTenSeconds() {
        let now: TimeInterval = 1_000
        // Three flips long ago, four inside the window.
        for offset in [30.0, 25.0, 20.0] {
            context.noteKeyboard(visible: true, at: now - offset)
        }
        for offset in [9.5, 6.0, 3.0, 0.5] {
            context.noteKeyboard(visible: false, at: now - offset)
        }
        XCTAssertEqual(context.keyboardTransitions(now: now), 4)
        XCTAssertEqual(context.snapshotMeta(now: now)["ctxKbFlips10s"], "4")
        XCTAssertEqual(context.keyboardTransitions(window: 60, now: now), 7)
    }

    func testKeyboardRingBufferIsBoundedButStillCountsAFastOscillation() {
        let now: TimeInterval = 500
        // 40 flips in 4s — far past the ring's capacity. The count saturates at
        // the buffer size, which is fine: any double-digit number is the signal.
        for i in 0..<40 {
            context.noteKeyboard(visible: i % 2 == 0, at: now - 4 + Double(i) * 0.1)
        }
        let flips = context.keyboardTransitions(now: now)
        XCTAssertGreaterThanOrEqual(flips, 10, "an oscillation must read as double digits")
        XCTAssertLessThanOrEqual(flips, 24, "ring buffer must stay bounded")
        XCTAssertEqual(context.snapshotMeta(now: now)["ctxKeyboard"], "hidden",
                       "visibility reflects the LAST event")
    }

    // MARK: - Overhead

    /// The push paths run per keystroke / per 8Hz flush. They must be scalar
    /// writes under a lock — no allocation, no string building.
    func testPushPathIsCheapEnoughForAHotPath() {
        let iterations = 100_000
        // Three runs, judged on the median (PerfGate), so a runner stall in one
        // run is not charged to the push path.
        let runs = PerfGate.passes(3) { _ in
            PerfGate.ms {
                for i in 0..<iterations {
                    context.setDraftChars(i)
                    context.setLiveText(chars: i, truncated: false, on: .chat)
                }
            }
        }
        // 200k locked scalar writes. Generous ceiling for a loaded CI machine;
        // a regression that starts allocating or formatting blows well past it.
        XCTAssertLessThan(PerfGate.median(runs), 2_000.0, "push path cost for \(iterations) iterations: \(PerfGate.summary(runs))")
    }
}
