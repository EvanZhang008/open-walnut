import XCTest
import SwiftUI
@testable import Walnut

/// Gates for the first-paint freeze family: a session page must not block the
/// main thread shortly after it opens, even with no streaming and no keyboard.
///
/// Synthetic page shapes these tests cover:
///   - fresh open: a tool-heavy transcript painted with a cold markdown cache
///   - scene resume: about 100 rows, mostly tool chips, with several tables,
///     resumed after a long background
///   - quiet window: a settled page of about 90 rows reached by foreground
///     page-to-page navigation
///   All three: ctxLiveChars=0, kbFlips=0, keyboard hidden, so the ONLY workload
///   is the transcript paint + whatever lands shortly after it.
///
/// Limit of these fixtures: a stall can also begin after the transcript loads
/// and reconcile have completed, with no logged event in between. A green run
/// here does NOT rule that out; it bounds the paint paths we CAN drive. The
/// ctxMainWork ledger + stall sampler (MainWorkForensicsTests) exist for the
/// part these tests cannot reproduce.
///
/// Budget convention (same as WatchdogRegressionTests): this M-series sim is
/// ~3-5x an A-series phone, so 1s of measured main thread ≈ the 5s watchdog
/// line on device.
@MainActor
final class FirstPaintFreezeTests: XCTestCase {

    private let budgetMs = 1_000.0

    override func setUp() {
        super.setUp()
        MarkdownParser.resetCacheForTesting()
        FreezeContext.shared.resetForTesting()
        MainWork.resetForTesting()
    }

    override func tearDown() {
        if let w = hostWindow {
            w.isHidden = true
            w.rootViewController = nil
            hostWindow = nil
        }
        super.tearDown()
    }

    private var hostWindow: UIWindow?

    private func ms(_ block: () -> Void) -> Double {
        let t0 = DispatchTime.now()
        block()
        return Double(DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000
    }

    // MARK: - Field-shape fixture (the heaviest shape)

    /// A heavy page shape: mostly tool chips with multi-line result previews,
    /// CJK-heavy text rows of mixed length, several markdown tables and
    /// image-marker rows. All content synthetic.
    private func fieldShapeTranscript(rows: Int) -> SessionTranscript {
        var messages: [SessionTranscript.Message] = []
        for i in 0..<rows {
            let ts = "2026-01-01T08:\(String(format: "%02d", i % 60)):\(String(format: "%02d", (i * 7) % 60))Z"
            switch i % 10 {
            case 0..<6:
                messages.append(SessionTranscript.Message(
                    role: "assistant", text: ["Bash", "Read", "Grep", "Edit", "WebFetch", "Task"][i % 6],
                    timestamp: ts, kind: "tool",
                    detail: "monitor step \(i) — poll the queue and classify the new entries",
                    resultPreview: String(repeating: "queue entry \(i): status=ok latency=\(i * 13)ms\n", count: 10)
                ))
            case 6..<8:
                let text: String
                switch i % 20 {
                case 6: text = TranscriptFixtures.cjk + "\n\n" + TranscriptFixtures.table(i, rows: 8)
                case 7: text = "分析截图:`/tmp/probe/shot-\(i).png` 供参考。\n\n" + TranscriptFixtures.cjk
                default: text = "第 \(i) 轮检查完成," + String(repeating: TranscriptFixtures.cjk, count: i % 3 == 0 ? 2 : 1)
                }
                messages.append(SessionTranscript.Message(role: "assistant", text: text, timestamp: ts, kind: nil))
            default:
                messages.append(SessionTranscript.Message(
                    role: "user", text: "继续第 \(i) 项,只读操作,结果整理成表格。", timestamp: ts, kind: nil
                ))
            }
        }
        return SessionTranscript(
            sessionId: "first-paint-test", exportedAt: "2026-01-01T09:00:00Z",
            truncated: false, messages: messages
        )
    }

    private func hostPage(store: SessionConversationStore) -> UIHostingController<some View> {
        let page = NavigationStack {
            SessionConversationView(session: ScriptedSSE.session(), store: store)
        }
        let host = UIHostingController(rootView: page)
        let window = hostWindow ?? UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        hostWindow = window
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        return host
    }

    // MARK: - 1. Cold-cache first paint (fresh open)

    /// The page's first layout with a COLD markdown cache. Models both a first
    /// open with stale data and a resume after a long background, where
    /// iOS may have purged NSCaches. Measures the synchronous
    /// mount+layout+run-loop-settle cost of the full field-scale page.
    func testColdCacheFirstPaintOfFieldScalePage() {
        // Five passes, judged on the median: a real regression raises every
        // pass, while a runner stall inflates the settle time of only one.
        let totals = PerfGate.passes(5) { pass in
            MarkdownParser.resetCacheForTesting()
            let store = SessionConversationStore(session: ScriptedSSE.session())
            store.reconcile(fieldShapeTranscript(rows: 108)) // untimed: data landing
            let mountMs = ms {
                let host = hostPage(store: store)
                host.view.layoutIfNeeded()
            }
            // The bottom-anchored scroll settles across the next few frames —
            // drain them and charge only work above the fixed drain window.
            let settleMs = ms {
                RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            } - 500.0
            let total = mountMs + max(0, settleMs)
            print(String(format: "[first-paint] pass %d: cold-cache 108-row mount %7.1fms + settle-over-drain %7.1fms (budget %.0f)",
                         pass, mountMs, max(0, settleMs), budgetMs))
            hostWindow?.rootViewController = nil
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            return total
        }
        print("[first-paint] cold-cache 108-row first paint: \(PerfGate.summary(totals))")
        XCTAssertLessThan(PerfGate.median(totals), budgetMs,
            "cold-cache first paint of a field-scale session page breaches the watchdog-scaled budget (n=5, median): \(PerfGate.summary(totals))")
    }

    // MARK: - 2. Scene-resume composite

    /// The full long-background resume choreography on a mounted page:
    /// suspend the store (as LifecycleHub does on .background), purge the
    /// parser cache (what a long background can cost), then resume — SSE
    /// reconnect intent + a full fresh reconcile whose rows all CHANGED
    /// timestamps-forward (many new turns), and measure the main-thread
    /// cost of the resume burst on the live view.
    func testSceneResumeReconcileBurstOnMountedPage() {
        let store = SessionConversationStore(session: ScriptedSSE.session())
        store.reconcile(fieldShapeTranscript(rows: 108))
        _ = hostPage(store: store)
        RunLoop.current.run(until: Date().addingTimeInterval(0.5)) // untimed mount settle

        let bursts = PerfGate.passes(5) { pass in
            store.suspend()
            MarkdownParser.resetCacheForTesting() // background purged the caches
            // After a long background the tail moved on: a fully NEW window (every row
            // replaced: worst legal reconcile, a real diff not a gated no-op).
            let fresh = fieldShapeTranscript(rows: 108 + pass + 1)
            let burstMs = ms {
                store.resume()
                store.reconcile(fresh)
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            } - 300.0
            print(String(format: "[scene-resume] pass %d: resume+full-reconcile burst %7.1fms over drain (budget %.0f)",
                         pass, max(0, burstMs), budgetMs))
            return max(0, burstMs)
        }
        print("[scene-resume] resume+full-reconcile burst: \(PerfGate.summary(bursts))")
        XCTAssertLessThan(PerfGate.median(bursts), budgetMs,
            "scene-resume reconcile burst breaches the watchdog-scaled budget (n=5, median): \(PerfGate.summary(bursts))")
    }

    // MARK: - 3. The post-entry quiet window

    /// A page can stall after entry with reconcile LONG done and no logged
    /// event in between. Drive the two things that DO fire in that
    /// window — the events-feed status churn on the store (session status
    /// re-emits) and a second fresh reconcile with identical content (the
    /// equality-gated path) — on the mounted page, and require them to be
    /// near-free. If a regression makes "nothing happened" expensive again,
    /// this goes red.
    func testQuietWindowChurnOnMountedPageIsFree() {
        let transcript = fieldShapeTranscript(rows: 91)
        let store = SessionConversationStore(session: ScriptedSSE.session())
        store.reconcile(transcript)
        _ = hostPage(store: store)
        RunLoop.current.run(until: Date().addingTimeInterval(0.5)) // untimed

        // Five passes on the same settled page, judged on the median.
        let churns = PerfGate.passes(5) { pass in
            let churnMs = ms {
                for _ in 0..<20 {
                    // status re-emits (daemon reconcile echo) + identical-content
                    // poll reconciles — the only store inputs in the quiet window.
                    store.handle(SSEEvent(id: nil, event: "status", data: "{\"processStatus\":\"running\"}"))
                    store.reconcile(transcript)
                }
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            } - 200.0
            print(String(format: "[quiet-window] pass %d: 20x (status echo + identical reconcile) on mounted 91-row page: %7.1fms over drain", pass, max(0, churnMs)))
            return max(0, churnMs)
        }
        XCTAssertLessThan(PerfGate.median(churns), 250.0,
            "no-op churn on a settled page must stay near-free — the equality gates regressed: \(PerfGate.summary(churns))")
    }
}
