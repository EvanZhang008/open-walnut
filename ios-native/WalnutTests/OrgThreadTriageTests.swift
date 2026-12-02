import XCTest
@testable import Walnut

/// Pending triage and the card keys by state (2026-12-01, the user on Threads only: a new category
/// "Pending triage" first, "if it is imporgress why it has ack?", "why this acked is in inprgess"),
/// the port of the web's thread-triage.ts and thread-card-actions.ts.
final class OrgThreadTriageTests: XCTestCase {

    private let now = WalnutTask.parseISO("2026-12-01T10:10:00.000Z")!

    override func setUp() {
        super.setUp()
        OrgThreadTriage.seen.reset()
    }

    private func thread(_ id: String, state: String = "working", extra: String = "", messages: String = "[]",
                        createdAt: String = "2026-12-01T10:00:00.000Z") throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"T \#(id)","state":"\#(state)","messages":\#(messages),"createdAt":"\#(createdAt)","updatedAt":"2026-12-01T10:05:00.000Z"\#(extra)}"#.utf8))
    }

    func testANewSubjectWaitsInPendingTriageUntilTheAgentPlacesIt() throws {
        let fresh = try thread("a", extra: #","forNow":"2026-12-01T10:00:00.000Z""#)
        XCTAssertTrue(OrgThreadTriage.awaits(fresh, now: now))
        let s = OrgThreadModel.sections([fresh], now: now)
        XCTAssertEqual(s.triage.map(\.id), ["a"])
        XCTAssertTrue(s.working.isEmpty, "a thread in Pending triage is in no other group")
        XCTAssertEqual(OrgThreadModel.stateLabel(fresh, inView: false, now: now), "Pending triage")
        // Placed: an answer since the mark, or the agent's summary since.
        let answered = try thread("b", extra: #","forNow":"2026-12-01T10:00:00.000Z""#,
                                  messages: #"[{"id":"m","at":"2026-12-01T10:00:00.000Z","text":"Hi","answer":{"text":"Done","at":"2026-12-01T10:01:00.000Z"}}]"#)
        XCTAssertFalse(OrgThreadTriage.awaits(answered, now: now))
        XCTAssertFalse(OrgThreadTriage.awaits(try thread("c", extra: #","forNow":"2026-12-01T10:00:00.000Z","replyAt":"2026-12-01T10:02:00.000Z""#), now: now))
        // A mark no turn end cleared, half an hour on: back in its group.
        XCTAssertFalse(OrgThreadTriage.awaits(fresh, now: now.addingTimeInterval(30 * 60)))
        // Waiting on him, or no mark at all (an older server): not triage.
        XCTAssertFalse(OrgThreadTriage.awaits(try thread("d", state: "needs", extra: #","forNow":"2026-12-01T10:00:00.000Z""#), now: now))
        XCTAssertFalse(OrgThreadTriage.awaits(try thread("e"), now: now))
    }

    func testHisAcknowledgeWaitsInPendingTriageUntilTheAIPlacesIt() throws {
        let acked = try thread("a", state: "pending", extra: #","ackedAt":"2026-12-01T10:05:00.000Z""#)
        XCTAssertTrue(OrgThreadTriage.ackAwaitsPlace(acked, now: now))
        XCTAssertEqual(OrgThreadModel.sections([acked], now: now).triage.map(\.id), ["a"])
        XCTAssertTrue(OrgThreadModel.sections([acked], now: now).known.isEmpty)
        let placed = try thread("b", state: "pending", extra: #","ackedAt":"2026-12-01T10:05:00.000Z","ackPlaced":{"to":"waiting","by":"node","at":"2026-12-01T10:06:00.000Z"}"#)
        XCTAssertFalse(OrgThreadTriage.ackAwaitsPlace(placed, now: now))
        // A task's own thread is that task's to place.
        XCTAssertFalse(OrgThreadTriage.ackAwaitsPlace(try thread("c", state: "pending", extra: #","ackedAt":"2026-12-01T10:05:00.000Z","askedIn":{"id":"t"}"#), now: now))
        // Nobody placed it in half an hour: its quiet Acknowledged group again.
        XCTAssertFalse(OrgThreadTriage.ackAwaitsPlace(acked, now: now.addingTimeInterval(30 * 60)))
    }

    func testAMergedRecordStaysAMinuteOnlyWhereItWasDrawn() throws {
        let made = "2026-12-01T10:00:00.000Z"
        let into = try thread("into", messages: #"[{"id":"m","at":"\#(made)","text":"Book a car","via":"chat"}]"#)
        let record = try thread("gone", extra: #","closed":{"how":"dropped","at":"2026-12-01T10:09:30.000Z","by":"node"},"mergedInto":{"id":"into","title":"T into","at":"2026-12-01T10:09:30.000Z","by":"node"}"#, createdAt: made)
        XCTAssertEqual(OrgThreadTriage.mergeEnds(record, in: [into, record]), WalnutTask.parseISO("2026-12-01T10:10:30.000Z"))
        // Never drawn in Pending triage (a thread he split out himself): not there.
        XCTAssertTrue(OrgThreadModel.sections([into, record], now: now).triage.isEmpty)
        OrgThreadTriage.seen.note(["gone"], now: now)
        let s = OrgThreadModel.sections([into, record], now: now)
        XCTAssertEqual(s.triage.map(\.id), ["gone"])
        XCTAssertFalse(s.closed.contains { $0.id == "gone" }, "while in Pending triage it is not under Closed")
        XCTAssertEqual(OrgThreadTriage.nextEnd([into, record], now: now), WalnutTask.parseISO("2026-12-01T10:10:30.000Z"))
        // Its minute over: under Closed.
        let later = now.addingTimeInterval(60)
        XCTAssertTrue(OrgThreadModel.sections([into, record], now: later).triage.isEmpty)
    }

    /// Acknowledge means "I have read the result": a card still on its way has Follow up alone.
    func testAcknowledgeIsOnlyOnACardWhoseResultIsIn() throws {
        for (state, shows) in [("answered", true), ("needs", true), ("working", false), ("new", false), ("pending", false)] {
            XCTAssertEqual(OrgThreadTriage.showsAcknowledge(try thread("a", state: state)), shows, state)
        }
        XCTAssertFalse(OrgThreadTriage.showsAcknowledge(try thread("b", state: "answered", extra: #","closed":{"how":"acked","at":"2026-12-01T10:00:00.000Z","by":"human"}"#)))
    }

    /// Guard: every Acknowledge key in the app asks the rule first, so a new one cannot skip it.
    func testEveryAcknowledgeKeyAsksTheRule() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let views = root.appendingPathComponent("Walnut/Views")
        let files = FileManager.default.enumerator(at: views, includingPropertiesForKeys: nil)!
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        var keys = 0
        for file in files {
            let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
            for (i, line) in lines.enumerated() where line.contains("onEdit(.acknowledge)") {
                keys += 1
                let before = lines[max(0, i - 6)..<i].joined(separator: "\n")
                XCTAssertTrue(before.contains("OrgThreadTriage.showsAcknowledge"),
                              "\(file.lastPathComponent):\(i + 1) draws Acknowledge without OrgThreadTriage.showsAcknowledge")
            }
        }
        XCTAssertGreaterThan(keys, 0, "the scan found no Acknowledge key: it reads the wrong folder")
    }

    func testWrappedWordsAreFoundInTheNewThreadTheyOpened() throws {
        let sent = WalnutTask.parseISO("2026-12-01T10:00:00.000Z")!
        let fresh = try thread("new", messages: #"[{"id":"m","at":"2026-12-01T10:00:01.000Z","text":"> quoted\nBook a car","via":"chat"}]"#)
        let older = try thread("old", messages: #"[{"id":"m","at":"2026-12-01T10:00:01.000Z","text":"> other\nBook a car","via":"chat"}]"#)
        XCTAssertEqual(ThreadsOnlyFiling.filedUnder(text: "Book a car", threadId: nil, sentAt: sent, in: [older, fresh], known: ["old"])?.id, "new")
        XCTAssertNil(ThreadsOnlyFiling.filedUnder(text: "Book a car", threadId: nil, sentAt: sent, in: [older], known: ["old"]),
                     "a thread he already had is never another send's new one")
    }
}
