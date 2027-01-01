import XCTest
@testable import Walnut

/// The web's Threads parity on the phone: the finished kind of thread in its own folded Done
/// (experiments threads_close_settled and threads_done_group, `OrgThreadDoneKind`), Done reading
/// "Needs you" beside it, and the card's "Acknowledge all · N" (`ack_answers`). Each rule is the
/// server's or the web's (thread-done-kind.ts, thread-groups.ts drawnGroups and groupLabel,
/// thread-badge.ts, OrgThreads.tsx ackPatch); both switches off, every thread reads as before.
final class OrgThreadDoneKindTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-04T12:00:00Z")!
    private static let off = OrgThreadDoneKind.Switches.off
    private static let settled = OrgThreadDoneKind.Switches(counts: true, group: false)
    private static let both = OrgThreadDoneKind.Switches(counts: true, group: true)

    private func thread(_ id: String, state: String = "answered", updated: String = "2026-12-04T10:00:00Z",
                        messages: String, extra: String = "") throws -> OrgThread {
        let json = #"{"id":"\#(id)","title":"Title \#(id)","state":"\#(state)","messages":\#(messages),"createdAt":"2026-12-04T09:00:00Z","updatedAt":"\#(updated)"\#(extra)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func msg(_ id: String, _ at: String, answer: (String, String)? = nil, readsNothing: Bool = false, interim: Bool = false) -> String {
        var s = #"{"id":"\#(id)","at":"\#(at)","text":"question \#(id)","via":"chat""#
        if readsNothing { s += #","readsNothing":true"# }
        if let (words, aAt) = answer { s += #","answer":{"text":"\#(words)","at":"\#(aAt)"\#(interim ? #","interim":true"# : "")}"# }
        return s + "}"
    }

    private let once = #"[{"id":"tm-1","at":"2026-12-04T09:00:00Z","text":"Paint the fence","via":"chat","answer":{"text":"Painted.","at":"2026-12-04T09:10:00Z"}}]"#

    /// A result for him to look at: the server lists it (`shown`).
    private func toReview() throws -> OrgThread { try thread("th-r", updated: "2026-12-04T10:30:00Z", messages: once, extra: #","shown":true"#) }
    /// Its agent said done and nothing came since: the server leaves it out of `shown` (it counts for
    /// nothing). Its own exchange: the same reply on two threads is one shared answer, which lists neither.
    private let doneOnce = #"[{"id":"tm-2","at":"2026-12-04T08:00:00Z","text":"Oil the hinges","via":"chat","answer":{"text":"Oiled.","at":"2026-12-04T08:10:00Z"}}]"#
    private func finished() throws -> OrgThread {
        try thread("th-d", messages: doneOnce, extra: #","shown":false,"counted":false,"doneAt":"2026-12-04T09:20:00Z""#)
    }

    // MARK: - The finished kind (server doneKind)

    func testDoneKindIsTheNodesDoneWithNothingSince() throws {
        XCTAssertTrue(OrgThreadDoneKind.doneKind(try finished()))
        // No done, or a word of his, a newer summary, a held question since: the ordinary answered kind.
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try toReview()))
        let later = #"[{"id":"tm-1","at":"2026-12-04T09:30:00Z","text":"x","via":"chat"}]"#
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try thread("a", messages: later, extra: #","doneAt":"2026-12-04T09:20:00Z""#)))
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try thread("b", messages: once, extra: #","doneAt":"2026-12-04T09:20:00Z","replyAt":"2026-12-04T09:25:00Z""#)))
        let held = "[" + msg("tm-1", "2026-12-04T09:00:00Z", answer: ("On it", "2026-12-04T09:01:00Z"), interim: true) + "]"
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try thread("c", messages: held, extra: #","doneAt":"2026-12-04T09:20:00Z""#)))
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try thread("d", state: "working", messages: once, extra: #","doneAt":"2026-12-04T09:20:00Z""#)))
        XCTAssertFalse(OrgThreadDoneKind.doneKind(try thread("e", messages: once,
            extra: #","doneAt":"2026-12-04T09:20:00Z","closed":{"how":"acked","at":"2026-12-04T09:30:00Z","by":"human"}"#)))
    }

    func testTheSwitchesAreTheServersExperiments() {
        let on: Set<String> = ["threads_close_settled", "threads_done_group"]
        XCTAssertEqual(OrgThreadDoneKind.Switches { on.contains($0) }, Self.both)
        XCTAssertTrue(Self.both.groupShown)
        // The look needs the kind: threads_done_group alone draws nothing new (doneGroupShown).
        XCTAssertFalse(OrgThreadDoneKind.Switches { $0 == "threads_done_group" }.groupShown)
        XCTAssertEqual(OrgThreadDoneKind.Switches { _ in false }, Self.off)
    }

    // MARK: - Grouping with each switch

    /// Both off, a done thread reads exactly as one with no done on it (what the phone drew before).
    func testBothOffEveryThreadReadsAsBefore() throws {
        let s = OrgThreadModel.sections([try toReview(), try finished()], now: Self.now, doneKinds: Self.off)
        var plain = try finished()
        plain.doneAt = nil
        let was = OrgThreadModel.sections([try toReview(), plain], now: Self.now, doneKinds: Self.both)
        let placed = { (x: OrgThreadModel.Sections) in [x.open, x.finished, x.waiting, x.working, x.known, x.snoozed, x.closed].map { $0.map(\.id) } }
        XCTAssertEqual(placed(s), placed(was))
        XCTAssertEqual(s.open.map(\.id), ["th-r"])
        XCTAssertTrue(s.finished.isEmpty)
        // Out of the server's `shown`, it waits as it always did.
        XCTAssertEqual(s.waiting.map(\.id), ["th-d"])
        XCTAssertEqual(OrgThreadModel.Group.read.label(Self.off), "Done")
        XCTAssertEqual(OrgThreadTriage.tagLabel(try toReview(), inView: true, now: Self.now, doneKinds: Self.off), "Done")
    }

    /// threads_close_settled alone: the done thread is drawn inside Done (drawnGroups), its count nothing.
    func testSettledAloneDrawsTheDoneThreadUnderDone() throws {
        let s = OrgThreadModel.sections([try toReview(), try finished()], now: Self.now, doneKinds: Self.settled)
        XCTAssertEqual(s.open.map(\.id), ["th-r", "th-d"])
        XCTAssertEqual(OrgThreadModel.openCards(.read, in: s, now: Self.now).map(\.id), ["th-r", "th-d"])
        XCTAssertTrue(s.finished.isEmpty)
        XCTAssertTrue(s.waiting.isEmpty)
        XCTAssertEqual(OrgThreadModel.group(try finished(), inView: true, now: Self.now, doneKinds: Self.settled), .finished)
        XCTAssertEqual(OrgThreadModel.Group.read.label(Self.settled), "Done")
        XCTAssertEqual(OrgThreadTriage.tagLabel(try finished(), inView: true, now: Self.now, doneKinds: Self.settled), "Done")
        XCTAssertFalse(OrgThreadModel.countedForHim(try finished(), shared: [], now: Self.now))
    }

    /// Both on: the done thread has its own fold above Closed, and Done reads "Needs you".
    func testBothOnGiveTheDoneFoldAndToReview() throws {
        let s = OrgThreadModel.sections([try toReview(), try finished()], now: Self.now, doneKinds: Self.both)
        XCTAssertEqual(s.open.map(\.id), ["th-r"])
        XCTAssertEqual(s.finished.map(\.id), ["th-d"])
        XCTAssertEqual(OrgThreadModel.openCards(.needs, in: s, now: Self.now).map(\.id), ["th-r"], "a result to read is in Needs you")
        XCTAssertTrue(OrgThreadModel.openCards(.read, in: s, now: Self.now).isEmpty, "no second group for him")
        XCTAssertEqual(OrgThreadRevealModel.Fold.finished.threads(in: s).map(\.id), ["th-d"])
        XCTAssertEqual(OrgThreadRevealModel.Fold.finished.group.label(Self.both), "Done")
        XCTAssertEqual(OrgThreadModel.Group.read.label(Self.both), "Needs you")
        XCTAssertEqual(OrgThreadTriage.tagLabel(try toReview(), inView: true, now: Self.now, doneKinds: Self.both), "Needs you")
        XCTAssertEqual(OrgThreadTriage.tagLabel(try finished(), inView: true, now: Self.now, doneKinds: Self.both), "Done")
        // In the one group each card says which it asks: a decision or a read.
        let ask = try thread("th-a", state: "needs", messages: "[]")
        XCTAssertEqual(OrgThreadTriage.tagLabel(ask, inView: true, now: Self.now, doneKinds: Self.both), "Needs you")
        // Folded below Acknowledged and above Closed, as the web orders FOLDED_GROUPS.
        let folds = OrgThreadRevealModel.Fold.allCases.map(\.rawValue)
        XCTAssertEqual(Array(folds[folds.firstIndex(of: "known")!...folds.firstIndex(of: "closed")!]), ["known", "finished", "closed"])
        // A thread the request names opens the Done fold.
        let focus = OrgThreadFocus(threadId: "th-d", at: Self.now, fromPage: true)
        let read = OrgThreadRevealModel.Read(startedAt: Self.now, failed: false)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: [try toReview(), try finished()], sections: s, lastRead: read), .show(.finished))
    }

    /// A done thread with nothing unread on it is not in his list (the server's hasThreadNews): it
    /// waits, a result he read, as on the web; so does one whose answer is one reply shared with
    /// another thread. Neither is drawn under Done nor in the Done fold.
    func testADoneThreadHeReadOrWhoseAnswerIsSharedWaits() throws {
        let read = #"[{"id":"tm-1","at":"2026-12-04T09:00:00Z","text":"Paint the fence","via":"chat","answer":{"text":"Painted.","at":"2026-12-04T09:10:00Z"},"readAt":"2026-12-04T09:15:00Z"}]"#
        let shared = #"[{"id":"tm-1","at":"2026-12-04T09:00:00Z","text":"Paint the fence","via":"chat","answer":{"text":"Painted.","at":"2026-12-04T09:10:00Z"},"shared":true}]"#
        for (name, messages) in [("read", read), ("shared", shared)] {
            let t = try thread("th-\(name)", messages: messages, extra: #","shown":false,"counted":false,"doneAt":"2026-12-04T09:20:00Z""#)
            XCTAssertTrue(OrgThreadDoneKind.doneKind(t), name)
            XCTAssertFalse(OrgThreadDoneKind.listed(t, shared: OrgThreadModel.sharedAnswers([t]), now: Self.now), name)
            // Nothing unread: the card draws no Acknowledge (OrgThreadReads nothingToRead).
            XCTAssertFalse(OrgThreadDoneKind.unread(t, shared: OrgThreadModel.sharedAnswers([t])), name)
            for kinds in [Self.settled, Self.both] {
                let s = OrgThreadModel.sections([t], now: Self.now, doneKinds: kinds)
                XCTAssertTrue(s.open.isEmpty && s.finished.isEmpty, "\(name): drawn for him")
                XCTAssertEqual(s.waiting.map(\.id), [t.id], name)
            }
        }
        // The one unread is listed.
        XCTAssertTrue(OrgThreadDoneKind.listed(try finished(), shared: [], now: Self.now))
        XCTAssertTrue(OrgThreadDoneKind.unread(try finished(), shared: []))
    }

    /// Only a card the server says needs him has an Acknowledge at its foot: one Request done and read while another is at work is no news.
    @MainActor func testOnlyACardThatNeedsHimHasAnAcknowledgeAtItsFoot() throws {
        let messages = #"[{"id":"tm-1","at":"2026-12-04T09:00:00Z","text":"Sample question","via":"chat","answer":{"text":"Sample answer.","at":"2026-12-04T09:10:00Z"},"readAt":"2026-12-04T09:15:00Z"}]"#
        for (served, has) in [("decide", true), ("read", true), ("wip", false), ("wait", false), ("done", false), ("acknowledged", false)] {
            let t = try thread("th-f", messages: messages, extra: #","status5":{"thread":"\#(served)"}"#)
            let reads = OrgThreadReads(thread: t, shared: [], now: Self.now, doneKinds: Self.both, replyIsCard: false)
            XCTAssertEqual(reads.cardAckDrawn(nil, entries: nil) != nil, has, served)
        }
    }

    /// After his Acknowledge, a summary a status line wrote (with its done) is the node's routine
    /// words, no news (server lineWordsSinceAck): the done thread waits, never in the Done fold.
    func testALineSummaryAfterHisAcknowledgeIsNoNews() throws {
        let messages = #"[{"id":"tm-5","at":"2026-12-04T09:00:00Z","text":"Paint the gate","via":"chat","answer":{"text":"Painting it.","at":"2026-12-04T09:10:00Z"}}]"#
        let base = #","reply":"The gate is painted.","replyAt":"2026-12-04T09:30:00Z","ackedAt":"2026-12-04T09:20:00Z","doneAt":"2026-12-04T09:31:00Z","shown":false,"counted":false"#
        let line = try thread("th-l", messages: messages, extra: base + #","lineReplyAt":"2026-12-04T09:30:00Z""#)
        XCTAssertTrue(OrgThreadDoneKind.doneKind(line))
        XCTAssertTrue(OrgThreadEntries.lineWordsSinceAck(line))
        XCTAssertFalse(OrgThreadDoneKind.listed(line, shared: [], now: Self.now))
        let s = OrgThreadModel.sections([line], now: Self.now, doneKinds: Self.both)
        XCTAssertTrue(s.finished.isEmpty)
        XCTAssertEqual(s.waiting.map(\.id), ["th-l"])
        // The same summary written by the node itself (no line mark) is news: in the Done fold.
        let own = try thread("th-n", messages: messages, extra: base)
        XCTAssertFalse(OrgThreadEntries.lineWordsSinceAck(own))
        XCTAssertEqual(OrgThreadModel.sections([own], now: Self.now, doneKinds: Self.both).finished.map(\.id), ["th-n"])
        // A word of his after the Acknowledge: the line's words are his to read again.
        let spoke = #"[{"id":"tm-5","at":"2026-12-04T09:00:00Z","text":"Paint the gate","via":"chat","answer":{"text":"Painting it.","at":"2026-12-04T09:10:00Z"}},{"id":"tm-6","at":"2026-12-04T09:25:00Z","text":"Blue please","via":"chat"}]"#
        XCTAssertFalse(OrgThreadEntries.lineWordsSinceAck(try thread("th-s", messages: spoke, extra: base + #","lineReplyAt":"2026-12-04T09:30:00Z""#)))
    }

    /// A watch on a card in the Done fold moves it nowhere: the page says nothing, by the switches it draws with.
    func testAWatchedDoneThreadIsNotSaidToMove() throws {
        let watched = OrgThreadModel.optimistic(try finished(), .edit(.watch(true)), now: Self.now)
        XCTAssertNil(OrgThreadModel.movedNotice("th-d", threads: [watched], now: Self.now, doneKinds: Self.both))
        XCTAssertNil(OrgThreadModel.movedNotice("th-d", threads: [watched], now: Self.now, doneKinds: Self.settled))
        // Off it waits, as before, and is said so.
        XCTAssertEqual(OrgThreadModel.movedNotice("th-d", threads: [watched], now: Self.now, doneKinds: Self.off), "Moved to Snoozed")
    }

    /// The server's word wins where it sent one (threads_working_by_task): waiting or working is not listed.
    func testTheServersWaitingWordKeepsADoneThreadOutOfDone() throws {
        let waits = try thread("th-x", messages: once, extra: #","shown":false,"doneAt":"2026-12-04T09:20:00Z","group":"waiting""#)
        let s = OrgThreadModel.sections([waits], now: Self.now, doneKinds: Self.both)
        XCTAssertTrue(s.finished.isEmpty)
        XCTAssertEqual(s.waiting.map(\.id), ["th-x"])
    }

    /// His Reopen ends the node's done as the server does: the card is his to review again, not folded away.
    func testReopenMakesItTheOrdinaryKindAgain() throws {
        let closed = try thread("th-c", messages: once,
                                extra: #","doneAt":"2026-12-04T09:20:00Z","closed":{"how":"acked","at":"2026-12-04T09:30:00Z","by":"human"}"#)
        let after = OrgThreadModel.optimistic(closed, .edit(.reopen), now: Self.now)
        XCTAssertNil(after.doneAt)
        let s = OrgThreadModel.sections([after], now: Self.now, doneKinds: Self.both)
        XCTAssertEqual(s.open.map(\.id), ["th-c"])
        XCTAssertTrue(s.finished.isEmpty)
    }

    /// Unsnoozed before the server answers, a done thread still counts for nothing with the switch on.
    func testAnUnsnoozedDoneThreadCountsForNothing() throws {
        let snoozed = try thread("th-s", messages: once,
                                 extra: #","doneAt":"2026-12-04T09:20:00Z","counted":false,"snoozed":{"until":"2026-12-05T09:00:00Z","at":"2026-12-04T11:00:00Z"}"#)
        let after = OrgThreadModel.optimistic(snoozed, .edit(.snooze("")), now: Self.now)
        XCTAssertNil(after.counted)
        XCTAssertEqual(OrgThreadModel.counts([after], now: Self.now, doneKinds: Self.settled).shown, 0)
        XCTAssertEqual(OrgThreadModel.counts([after], now: Self.now, doneKinds: Self.off).shown, 1, "off, it counts as before")
    }

    /// One closed as finished is Done for its day, where the server's group puts it, and Archived after it.
    func testAThreadClosedAsFinishedStandsInDone() throws {
        func closed(_ at: String) throws -> OrgThread {
            try thread("th-f", messages: once, extra: #","shown":false,"group":"finished","closed":{"how":"acked","at":"\#(at)","by":"agent"}"#)
        }
        let s = OrgThreadModel.sections([try closed("2026-12-04T09:30:00Z")], now: Self.now, doneKinds: Self.both)
        XCTAssertEqual(s.finished.map(\.id), ["th-f"])
        XCTAssertTrue(s.closed.isEmpty)
        XCTAssertEqual(OrgThreadModel.sections([try closed("2026-12-01T09:30:00Z")], now: Self.now, doneKinds: Self.both).archived.map(\.id), ["th-f"])
    }

    /// The server's word for it (`group` "finished", threads_working_by_task) puts it in the fold too.
    func testTheServersFinishedWordIsTaken() throws {
        let worded = try thread("th-w", messages: once, extra: #","shown":false,"group":"finished""#)
        XCTAssertEqual(OrgThreadModel.sections([worded], now: Self.now, doneKinds: Self.both).finished.map(\.id), ["th-w"])
        XCTAssertEqual(OrgThreadModel.sections([worded], now: Self.now, doneKinds: Self.off).open.map(\.id), ["th-w"])
    }

    /// A card whose question still has only holding words reads "Needs you", switches or not (web thread-badge.ts owesAnswer).
    func testACardThatOwesAnAnswerReadsToReview() throws {
        let messages = "[" + msg("tm-1", "2026-12-04T09:00:00Z", answer: ("a1", "2026-12-04T09:05:00Z")) + ","
            + msg("tm-2", "2026-12-04T09:30:00Z", answer: ("On it", "2026-12-04T09:31:00Z"), readsNothing: true, interim: true) + "]"
        let owes = try thread("th-o", messages: messages, extra: #","shown":true"#)
        XCTAssertTrue(OrgThreadDoneKind.owesAnswer(owes))
        XCTAssertEqual(OrgThreadTriage.tagLabel(owes, inView: true, now: Self.now, doneKinds: Self.off), "Needs you")
        XCTAssertFalse(OrgThreadDoneKind.owesAnswer(try toReview()))
    }

    // MARK: - Acknowledge all (web OrgThreads.tsx ackPatch, `ack_answers`)

    private func twoApart(state: String = "answered") throws -> OrgThread {
        try thread("th-2", state: state, messages: "[" + msg("tm-1", "2026-12-04T09:00:00Z", answer: ("a1", "2026-12-04T09:00:30Z")) + ","
            + msg("tm-2", "2026-12-04T09:05:00Z", answer: ("a2", "2026-12-04T09:05:30Z"), readsNothing: true) + "]",
            extra: #","shown":true"#)
    }

    func testSeveralEntriesReadAtOnceWithAcknowledgeAll() throws {
        let t = try twoApart()
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.entries.map(\.text), ["a1", "a2"])
        let ack = try XCTUnwrap(OrgThreadEntries.cardAck(body))
        XCTAssertEqual(ack.label, "Acknowledge all \u{00B7} 2")
        XCTAssertEqual(ack.edit, .ackAnswers([OrgThreadAckSeen(id: "tm-1", at: "2026-12-04T09:00:30Z"), OrgThreadAckSeen(id: "tm-2", at: "2026-12-04T09:05:30Z")]))
        // Exactly the entries drawn, each with its time as drawn: the server's `ack_answers` items.
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ack.edit.body)) as? [String: Any]
        XCTAssertEqual(sent?.keys.sorted(), ["ack_answers"])
        XCTAssertEqual(sent?["ack_answers"] as? [[String: String]],
                       [["id": "tm-1", "at": "2026-12-04T09:00:30Z"], ["id": "tm-2", "at": "2026-12-04T09:05:30Z"]])
        // Every entry read: the card closes as his Acknowledge does, at once, and says nothing of where it went.
        let after = OrgThreadModel.optimistic(t, .edit(ack.edit), now: Self.now)
        XCTAssertEqual(after.closed?.how, "acked")
        XCTAssertFalse(OrgThreadModel.tellsWhereItWent(after: ack.edit))
        // One of them only: the other stays on the card.
        let one = OrgThreadModel.optimistic(t, .edit(.ackAnswers([OrgThreadAckSeen(id: "tm-1", at: "2026-12-04T09:00:30Z")])), now: Self.now)
        XCTAssertNil(one.closed)
        XCTAssertEqual(OrgThreadEntries.body(one, shared: [], now: Self.now).entries.map(\.text), ["a2"])
    }

    func testOneEntryOrTheSwitchOffKeepsThePlainAcknowledge() throws {
        XCTAssertEqual(OrgThreadEntries.cardAck(nil), OrgThreadEntries.CardAck(edit: .acknowledge, count: 0))
        XCTAssertEqual(OrgThreadEntries.cardAck(nil)?.label, "Acknowledge")
        let single = try thread("th-1", messages: once, extra: #","shown":true"#)
        let ack = try XCTUnwrap(OrgThreadEntries.cardAck(OrgThreadEntries.body(single, shared: [], now: Self.now)))
        XCTAssertEqual(ack.edit, .acknowledge)
        XCTAssertEqual(ack.label, "Acknowledge")
    }

    /// A question of his on holding words keeps the card open: the key reads the answers drawn, never closes.
    func testAHeldQuestionReadsTheAnswersDrawnAndNoKeyWithoutOne() throws {
        let messages = "[" + msg("tm-1", "2026-12-04T09:00:00Z", answer: ("a1", "2026-12-04T09:00:30Z")) + ","
            + msg("tm-2", "2026-12-04T09:05:00Z", answer: ("On it", "2026-12-04T09:05:30Z"), readsNothing: true, interim: true) + "]"
        let t = try thread("th-h", messages: messages, extra: #","shown":true"#)
        let body = OrgThreadEntries.body(t, shared: [], now: Self.now)
        XCTAssertEqual(body.holding.count, 1)
        let ack = try XCTUnwrap(OrgThreadEntries.cardAck(body))
        XCTAssertEqual(ack.edit, .ackAnswers([OrgThreadAckSeen(id: "tm-1", at: "2026-12-04T09:00:30Z")]))
        XCTAssertEqual(ack.label, "Acknowledge")
        let onlyHeld = "[" + msg("tm-2", "2026-12-04T09:05:00Z", answer: ("On it", "2026-12-04T09:05:30Z"), interim: true) + "]"
        XCTAssertNil(OrgThreadEntries.cardAck(OrgThreadEntries.body(try thread("th-n", messages: onlyHeld), shared: [], now: Self.now)))
    }
}
