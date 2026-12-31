import XCTest
@testable import Walnut

/// The model work one draw of the Threads page does (`OrgThreadsView.content(now:)`) at the scale of
/// a real task: 334 threads, 489 answers, about 850 KB of words, nearly all of them outside ASCII.
///
/// 2026-12-17: on such a task the phone lagged while he scrolled and typed. Measured on a Mac in
/// release over a copy of that task, one draw's model work took 21 ms, 17.6 ms of it in
/// `OrgThreadModel.sharedAnswers`, run twice a draw, which keyed a dictionary by each answer's
/// whole words, so every draw hashed every answer. Grouped by the answer's time and run once a
/// draw it is 3.5 ms (sharedAnswers 0.15 ms).
///
/// The class this guards: a per-draw step whose cost grows with the length of the answers' words
/// (hashing or comparing every answer's text on every draw). A draw over long answers must cost
/// about what it costs over short ones; a budget alone would pass a step that is merely slow
/// enough to fit. A wall-clock budget backs it up at this scale.
final class OrgThreadsDrawPerfTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-17T12:00:00Z")!
    private static let threadCount = 334

    private static func iso(_ minutes: Int) -> String {
        let d = Date(timeIntervalSince1970: 1_797_000_000 + Double(minutes) * 60)
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    /// Threads in the shape of that task: most closed, a few shown, one or two answered messages
    /// each, some answers at one time (one reply filed under several threads).
    private static func threads(longWords: Bool) throws -> [OrgThread] {
        // About 1.7 KB of mostly non-ASCII words per answer (`\u{...}` test data), or a few bytes.
        let long = String(repeating: "\u{7EBF}\u{7A0B}\u{5361}\u{7247} thread card \u{6EDA}\u{52A8} ", count: 60)
        var rows: [[String: Any]] = []
        var answer = 0
        for i in 0..<threadCount {
            var messages: [[String: Any]] = []
            for k in 0..<(i % 3 == 0 ? 2 : 1) {
                answer += 1
                // Every seventh answer is the reply before it again (the same time and words), and
                // fifty answers of one run of the agent share one time with other words.
                let reply = answer % 7 == 0 ? answer - 1 : answer
                let at = (100..<150).contains(answer) ? iso(100) : iso(reply)
                let words = longWords ? "\(reply) " + long : "reply \(reply)"
                messages.append(["id": "tm-\(i)-\(k)", "at": iso(answer - 1), "text": "ask \(i)", "via": "chat",
                                 "answer": ["text": words, "at": at]])
            }
            var row: [String: Any] = ["id": "th-\(String(format: "%06x", i))", "title": "Thread \(i)",
                                      "state": ["answered", "new", "needs", "working", "pending"][i % 5],
                                      "messages": messages, "createdAt": iso(i), "updatedAt": iso(i + 600),
                                      "shown": i % 18 == 0]
            if i % 18 != 0 && i % 5 != 2 { row["closed"] = ["at": iso(i + 700), "by": "human", "how": "acked"] }
            rows.append(row)
        }
        let data = try JSONSerialization.data(withJSONObject: ["threads": rows, "task_id": "lead", "closed_count": 0])
        return try JSONDecoder().decode(OrgThreadsReply.self, from: data).threads
    }

    /// One draw's model work, as `content(now:)` runs it with every switch on.
    private static func draw(_ all: [OrgThread]) {
        let kinds = OrgThreadDoneKind.Switches { _ in true }
        let shared = OrgThreadModel.sharedAnswers(all)
        let s = OrgThreadModel.sections(all, now: now, doneKinds: kinds, shared: shared)
        _ = OrgThreadLayers.parentLines(all, walnutOn: true)
        for t in s.open { _ = OrgThreadModel.unread(t, shared: shared, replyIsCard: true) }
    }

    func testOneDrawDoesNotGrowWithTheAnswersWords() throws {
        let long = try Self.threads(longWords: true)
        let short = try Self.threads(longWords: false)
        let bytes = long.reduce(0) { $0 + $1.messages.reduce(0) { $0 + ($1.answer?.text.utf8.count ?? 0) } }
        XCTAssertGreaterThan(bytes, 800_000, "the fixture holds the real task's words")
        XCTAssertFalse(OrgThreadModel.sharedAnswers(long).isEmpty, "the fixture holds replies filed under two threads")
        Self.draw(long)
        Self.draw(short)
        let longMs = PerfGate.median(PerfGate.passes(9) { _ in PerfGate.ms { Self.draw(long) } })
        let shortMs = PerfGate.median(PerfGate.passes(9) { _ in PerfGate.ms { Self.draw(short) } })
        print("[perf] one Threads draw, \(Self.threadCount) threads: long answers \(String(format: "%.1f", longMs)) ms, short \(String(format: "%.1f", shortMs)) ms, \(bytes) bytes")
        // Before the fix: 2.5x to 6x (debug and release on a Mac). A ratio of two medians, so a slow
        // shared runner slows both sides alike (it holds on CI: tests/scripts/ci-ios.test.ts).
        XCTAssertLessThan(longMs, shortMs * 2 + 2, "a draw's cost grows with the answers' words")
    }

    /// The draw works the shared replies out once and hands them to `sections`.
    func testTheViewWorksTheSharedRepliesOutOncePerDraw() throws {
        let iosRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let src = try String(contentsOf: iosRoot.appendingPathComponent("Walnut/Views/Org/OrgThreadsView.swift"), encoding: .utf8)
        // The function runs to the next one declared at its level.
        let start = try XCTUnwrap(src.range(of: "private func content(now: Date, proxy: ScrollViewProxy)")).upperBound
        let end = src.range(of: "\n    private func ", range: start..<src.endIndex)?.lowerBound ?? src.endIndex
        let body = String(src[start..<end])
        // What each draw runs is the body up to its first `.onChange`: the change handlers below it
        // run once per read of the list (the press path works its own shared replies there).
        let draw = body.range(of: ".onChange(").map { String(body[..<$0.lowerBound]) } ?? body
        XCTAssertEqual(draw.components(separatedBy: "sharedAnswers(").count - 1, 1, "content(now:) works the shared replies out once a draw")
        let sections = try XCTUnwrap(draw.range(of: "OrgThreadModel.sections(")).upperBound
        let call = draw[sections...].prefix { $0 != "\n" }
        XCTAssertTrue(call.contains("shared:"), "sections gets the draw's shared replies: \(call)")
    }
}
