import XCTest
@testable import Walnut

/// A thread card is drawn again only when what it shows changed (2026-12-09: every redraw of a
/// heavy Threads list ran every card's body). The list wraps each card in `.equatable()`; these
/// pin what the comparison sees and what it ignores.
@MainActor
final class OrgThreadCardEqualityTests: XCTestCase {
    private func thread(_ id: String = "th-7a000001", title: String = "Fence paint") -> OrgThread {
        OrgThread(id: id, title: title, state: "answered", messages: [], createdAt: "2026-12-09T08:00:00.000Z",
                  updatedAt: "2026-12-09T08:00:00.000Z")
    }

    private let now = Date(timeIntervalSince1970: 1_796_000_000)

    private func card(_ t: OrgThread, stayed: Set<String> = [], parentAction: Bool = false,
                      onEdit: @escaping (OrgThreadEdit) -> Void = { _ in }) -> OrgThreadCard {
        var c = OrgThreadCard(thread: t, all: [t], shared: [], name: "Growth VP", now: now, snoozed: false,
                              busy: false, canFollowUp: true, onEdit: onEdit, onOpenTask: { _ in })
        c.ackStayedBoxes = stayed
        if parentAction { c.onOpenParent = {} }
        return c
    }

    func testTheSameInputsWithNewActionsAreEqual() {
        let t = thread()
        XCTAssertEqual(card(t), card(t, onEdit: { edit in _ = edit }), "new actions alone drew the card again")
    }

    func testWhatItShowsMakesItDiffer() {
        let t = thread()
        XCTAssertNotEqual(card(t), card(thread(title: "Gate hinge")), "a new title kept the old card")
        XCTAssertNotEqual(card(t), card(t, stayed: ["tm-1"]), "a greyed box kept the old card")
        XCTAssertNotEqual(card(t), card(t, parentAction: true), "a parent line that became tappable kept the old card")
        let later = OrgThreadCard(thread: t, all: [t], shared: [], name: "Growth VP", now: now.addingTimeInterval(60), snoozed: false,
                              busy: false, canFollowUp: true, onEdit: { _ in }, onOpenTask: { _ in })
        XCTAssertNotEqual(card(t), later, "a minute later kept the old times")
    }

    func testTheMemoWorksABoxPassOutOnceForTheSameThread() {
        let memo = OrgThreadCardMemo()
        let t = thread()
        var passes = 0
        let key = OrgThreadCardMemo.BoxesKey(thread: t, shared: [], now: now, decision: false, bodyless: false)
        for _ in 0..<5 { _ = memo.boxes(key) { passes += 1; return nil } }
        XCTAssertEqual(passes, 1)
        _ = memo.boxes(.init(thread: thread(title: "Gate hinge"), shared: [], now: now, decision: false, bodyless: false)) { passes += 1; return nil }
        XCTAssertEqual(passes, 2, "a changed thread was served the old boxes")
    }

    /// A read moves the list's minute clock only when the clock is behind it: a change a minute or
    /// more after the clock (it would read "in 1 min"), or a snooze run out since the clock moved.
    /// Any other read keeps it, so his own Acknowledge's read draws no other card again.
    func testAReadMovesTheClockOnlyWhenTheClockIsBehindIt() {
        let iso = { (d: Date) -> String in
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return f.string(from: d)
        }
        var t = thread()
        t.updatedAt = iso(now.addingTimeInterval(-600))
        XCTAssertFalse(OrgThreadsView.clockBehind([t], clock: now, at: now.addingTimeInterval(40)), "an older change moved the clock")
        t.updatedAt = iso(now.addingTimeInterval(30))
        XCTAssertFalse(OrgThreadsView.clockBehind([t], clock: now, at: now.addingTimeInterval(40)), "a change that reads \"now\" moved the clock")
        t.updatedAt = iso(now.addingTimeInterval(61))
        XCTAssertTrue(OrgThreadsView.clockBehind([t], clock: now, at: now.addingTimeInterval(62)), "a change that would read \"in 1 min\" kept the clock")
        t.updatedAt = iso(now.addingTimeInterval(-600))
        t.snoozed = .init(until: iso(now.addingTimeInterval(20)), at: iso(now.addingTimeInterval(-3600)))
        XCTAssertTrue(OrgThreadsView.clockBehind([t], clock: now, at: now.addingTimeInterval(40)), "a snooze that ran out kept the clock")
        XCTAssertFalse(OrgThreadsView.clockBehind([t], clock: now, at: now.addingTimeInterval(10)), "a snooze still running moved the clock")
    }

    /// The holding rule's moments are read by the box and entry passes, so a new moment from a
    /// config read works them out again (tests/web/ios-thread-card-equatable-guard.test.ts keeps
    /// every static they read in the keys).
    func testANewHoldingMomentWorksTheBoxesAndEntriesOutAgain() {
        let (since, readFrom) = (OrgHoldingAck.since, OrgHoldingAck.readFrom)
        defer { OrgHoldingAck.since = since; OrgHoldingAck.readFrom = readFrom }
        OrgHoldingAck.since = nil
        OrgHoldingAck.readFrom = nil
        let memo = OrgThreadCardMemo()
        let t = thread()
        var boxes = 0, entries = 0
        let ask = {
            _ = memo.boxes(.init(thread: t, shared: [], now: self.now, decision: false, bodyless: false)) { boxes += 1; return nil }
            _ = memo.entries(.init(thread: t, shared: [], now: self.now)) { entries += 1; return nil }
        }
        ask(); ask()
        XCTAssertEqual([boxes, entries], [1, 1])
        OrgHoldingAck.since = "2026-12-09T08:00:00.000Z"
        ask(); ask()
        XCTAssertEqual([boxes, entries], [2, 2], "the rule coming into force served the old boxes")
        OrgHoldingAck.readFrom = "2026-12-09T09:00:00.000Z"
        ask()
        XCTAssertEqual([boxes, entries], [3, 3], "a new read-by-him moment served the old boxes")
    }
}
