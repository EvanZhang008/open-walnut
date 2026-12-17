import SwiftUI
import XCTest
@testable import Walnut

/// The tap path's page rules after a thread push (2026-11-06 gate):
///
///  1. A request for the node whose page is already up changes that page: its tab comes to
///     Threads and its thread is revealed, once per request time, so a repeated tap of the same
///     thread reveals it again (`OrgNodePageFocusModel`, `OrgThreadRevealModel`).
///  2. The reveal waits for a read that started after the request, opens the fold the thread
///     sits in, and says so when a fresh read no longer has it.
///  3. The card header stacks at accessibility sizes, and a short conversation has one toggle
///     (`OrgThreadCardLayout`).
///  4. A failed open says what happened in words that fit (`OrgOpenNotice`); how long its notice
///     stays is the notice center's rule (`NoticeCenterTests`).
final class OrgThreadFocusTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-11-04T12:00:00Z")!
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func route(_ tab: OrgNodeTab = .threads, thread: String? = "th-aaaaaa", at: Date?) -> OrgNodeRoute {
        OrgNodeRoute(nodeId: "vp-growth", name: "Growth VP", isMain: false, sessionId: "s-1",
                     tab: tab, threadId: thread, requestedAt: at)
    }

    private func thread(_ id: String, state: String = "needs", extra: String = "", messages: String = "[]") throws -> OrgThread {
        let json = #"{"id":"\#(id)","title":"Title \#(id)","state":"\#(state)","messages":\#(messages),"createdAt":"2026-11-04T09:00:00Z","updatedAt":"2026-11-04T10:00:00Z"\#(extra)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    // MARK: - 1. A request for the page already shown

    func testThePageOpensOnTheRequestsTabAndThread() {
        let state = OrgNodePageFocusModel.initial(route(at: t0))
        XCTAssertEqual(state.tab, .threads)
        XCTAssertEqual(state.focus, OrgThreadFocus(threadId: "th-aaaaaa", at: t0))
        XCTAssertEqual(state.appliedAt, t0)
        // The bar's own buttons carry no thread and no time.
        let bar = OrgNodePageFocusModel.initial(route(.brief, thread: nil, at: nil))
        XCTAssertEqual(bar.tab, .brief)
        XCTAssertNil(bar.focus)
    }

    /// Scenario 4: he is on Tasks (or Brief) of a node's page; a push for another thread of the
    /// same node brings Threads forward at that thread.
    func testAPushForAnotherThreadOfTheSameNodeSwitchesTabAndThread() throws {
        var state = OrgNodePageFocusModel.initial(route(at: t0))
        state.tab = .tasks // he switched
        let next = try XCTUnwrap(OrgNodePageFocusModel.apply(route(thread: "th-bbbbbb", at: t0 + 30), to: state))
        XCTAssertEqual(next.tab, .threads)
        XCTAssertEqual(next.focus, OrgThreadFocus(threadId: "th-bbbbbb", at: t0 + 30))
        XCTAssertEqual(next.appliedAt, t0 + 30)
    }

    /// The same thread tapped again is a new request: the page owes it a reveal again.
    func testARepeatedTapOfTheSameThreadRevealsItAgain() throws {
        let state = OrgNodePageFocusModel.initial(route(at: t0))
        XCTAssertTrue(OrgThreadRevealModel.owes(state.focus, revealedAt: nil))
        XCTAssertFalse(OrgThreadRevealModel.owes(state.focus, revealedAt: t0), "revealed once")
        let again = try XCTUnwrap(OrgNodePageFocusModel.apply(route(at: t0 + 5), to: state))
        XCTAssertEqual(again.focus?.threadId, "th-aaaaaa")
        XCTAssertTrue(OrgThreadRevealModel.owes(again.focus, revealedAt: t0), "a second tap reveals it again")
    }

    /// The same request handed over again (a re-render), an older one, or a route without a time
    /// changes nothing: the tab he picked stays.
    func testNoNewRequestLeavesThePageAsHeLeftIt() {
        var state = OrgNodePageFocusModel.initial(route(at: t0))
        state.tab = .brief
        XCTAssertNil(OrgNodePageFocusModel.apply(route(at: t0), to: state))
        XCTAssertNil(OrgNodePageFocusModel.apply(route(at: t0 - 10), to: state))
        XCTAssertNil(OrgNodePageFocusModel.apply(route(.tasks, thread: nil, at: nil), to: state))
        XCTAssertFalse(OrgThreadRevealModel.owes(nil, revealedAt: nil), "no thread asked for, nothing owed")
    }

    // MARK: - 2. The reveal

    func testTheRevealWaitsForAReadThatStartedAfterTheRequest() throws {
        let focus = OrgThreadFocus(threadId: "th-aaaaaa", at: t0)
        let threads = [try thread("th-aaaaaa")]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        XCTAssertEqual(OrgThreadRevealModel.outcome(focus, threads: nil, sections: .init(), lastRead: nil), .wait)
        XCTAssertEqual(OrgThreadRevealModel.outcome(
            focus, threads: threads, sections: sections, lastRead: .init(startedAt: t0 - 1, failed: false)), .wait,
            "a read from before the push may not hold a thread that just moved to needs")
        XCTAssertEqual(OrgThreadRevealModel.outcome(
            focus, threads: threads, sections: sections, lastRead: .init(startedAt: t0, failed: false)), .show(nil))
    }

    /// A card's parent line asks from the page: the list on screen is searched at once, never held
    /// for a read after the tap; and a request older than the last reveal is owed nothing, so the
    /// page coming back with an old push never jumps back to it (2026-12-03 review).
    func testAParentLineRevealsFromTheListOnScreenAndAnOlderRequestIsOwedNothing() throws {
        let threads = [try thread("th-aaaaaa"), try thread("th-bbbbbb", state: "working")]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let olderRead = OrgThreadRevealModel.Read(startedAt: t0 - 60, failed: false)
        let tap = OrgThreadFocus(threadId: "th-bbbbbb", at: t0, fromPage: true)
        XCTAssertEqual(OrgThreadRevealModel.outcome(tap, threads: threads, sections: sections, lastRead: olderRead), .show(.working),
                       "a parent line's tap waited for a read")
        let push = OrgThreadFocus(threadId: "th-bbbbbb", at: t0)
        XCTAssertEqual(OrgThreadRevealModel.outcome(push, threads: threads, sections: sections, lastRead: olderRead), .wait,
                       "a push still waits for a read after it")
        XCTAssertFalse(OrgThreadRevealModel.owes(OrgThreadFocus(threadId: "th-aaaaaa", at: t0 - 10), revealedAt: t0),
                       "an older push was owed again after a newer reveal")
        XCTAssertTrue(OrgThreadRevealModel.owes(OrgThreadFocus(threadId: "th-aaaaaa", at: t0 + 1), revealedAt: t0))
    }

    func testTheRevealOpensTheFoldTheThreadSitsIn() throws {
        let threads = [
            try thread("th-000001"),
            try thread("th-000002", state: "working"),
            try thread("th-000003", state: "answered",
                       extra: #","snoozed":{"until":"2026-11-06T09:00:00Z","at":"2026-11-04T11:00:00Z"}"#),
            try thread("th-000004", extra: #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#),
            try thread("th-000005", state: "pending", extra: #","shown":false,"ackedAt":"2026-11-04T11:00:00Z""#),
        ]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0, failed: false)
        func outcome(_ id: String) -> OrgThreadRevealModel.Outcome {
            OrgThreadRevealModel.outcome(.init(threadId: id, at: t0), threads: threads, sections: sections, lastRead: read)
        }
        XCTAssertEqual(outcome("th-000001"), .show(nil))
        XCTAssertEqual(outcome("th-000002"), .show(.working))
        XCTAssertEqual(outcome("th-000003"), .show(.waiting))
        XCTAssertEqual(outcome("th-000004"), .show(.closed))
        XCTAssertEqual(outcome("th-000005"), .show(.known), "one in Acknowledged opens its own fold")
        XCTAssertEqual(outcome("th-999999"), .probe, "a thread the list does not hold is read by its id first")
        XCTAssertEqual(OrgThreadRevealModel.outcome(
            .init(threadId: "th-999999", at: t0), threads: threads, sections: sections, lastRead: read,
            probe: .init(startedAt: t0, result: .notFound)), .missing, "the server has no such thread: it says so")
    }

    /// Absence from the list proves nothing: it holds only the newest closed threads, and its
    /// closed half may not have been read at all. Only the server's answer for the one thread,
    /// asked since the request, says it is gone (2026-11-08 review).
    func testOnlyAReadByIdSaysAThreadIsGone() throws {
        let threads = [try thread("th-000001")]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0, failed: false)
        let focus = OrgThreadFocus(threadId: "th-0000c0", at: t0)
        func outcome(_ probe: OrgThreadRevealModel.Probe?) -> OrgThreadRevealModel.Outcome {
            OrgThreadRevealModel.outcome(focus, threads: threads, sections: sections, lastRead: read, probe: probe)
        }
        XCTAssertEqual(outcome(nil), .probe)
        XCTAssertEqual(outcome(.init(startedAt: t0 - 5, result: .notFound)), .probe,
                       "an answer from before the request is asked again")
        XCTAssertEqual(outcome(.init(startedAt: t0, result: .notFound)), .missing)
        XCTAssertEqual(outcome(.init(startedAt: t0, result: .failed)), .unchecked, "a failed check claims nothing")
        XCTAssertEqual(outcome(.init(startedAt: t0, result: .found)), .wait, "found: the list holds it on the next render")
        // Found, it joins the list: a closed one shows in the closed fold.
        // Closed within the day (a day after, it is in Archived).
        let old = try thread("th-0000c0", extra: #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#)
        let merged = OrgThreadsStore.merged(threads, keeping: [old.id: old])
        XCTAssertEqual(merged.map(\.id), ["th-000001", "th-0000c0"])
        XCTAssertEqual(OrgThreadRevealModel.outcome(
            focus, threads: merged, sections: OrgThreadModel.sections(merged, now: Self.now), lastRead: read,
            probe: .init(startedAt: t0, result: .found)), .show(.closed))
        // The list's own copy wins over the one read by id.
        let listed = try thread("th-0000c0", state: "answered")
        XCTAssertEqual(OrgThreadsStore.merged([listed], keeping: [old.id: old]).map(\.state), ["answered"])
        // While it is being read, the page holds its cards, as for a list read.
        XCTAssertTrue(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .probe, lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: false))
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .unchecked, lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: false))
    }

    /// A failed read proves nothing: a known thread still shows, an unknown one waits (the page's
    /// own error line says the read failed) rather than claiming it is gone.
    func testAFailedReadNeverClaimsTheThreadIsGone() throws {
        let threads = [try thread("th-aaaaaa")]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let failed = OrgThreadRevealModel.Read(startedAt: t0 + 1, failed: true)
        XCTAssertEqual(OrgThreadRevealModel.outcome(.init(threadId: "th-aaaaaa", at: t0), threads: threads,
                                                    sections: sections, lastRead: failed), .show(nil))
        XCTAssertEqual(OrgThreadRevealModel.outcome(.init(threadId: "th-bbbbbb", at: t0), threads: threads,
                                                    sections: sections, lastRead: failed), .wait)
        XCTAssertEqual(OrgThreadRevealModel.missingText, "That thread is gone.")
    }

    /// The fold a thread is revealed in is the one the list draws it in, by the server's rule
    /// (`shown`, the one the header counts by) where the read carries it.
    func testTheRevealFollowsTheServersRuleForTheList() throws {
        let threads = [
            try thread("th-000001", state: "working", extra: #","shown":true"#),
            try thread("th-000002", state: "needs", extra: #","shown":false"#),
        ]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0, failed: false)
        func outcome(_ id: String) -> OrgThreadRevealModel.Outcome {
            OrgThreadRevealModel.outcome(.init(threadId: id, at: t0), threads: threads, sections: sections, lastRead: read)
        }
        XCTAssertEqual(outcome("th-000001"), .show(nil), "the server shows it: a card")
        XCTAssertEqual(outcome("th-000002"), .show(.waiting), "the server does not: the fold it is listed in")
    }

    /// A read that answered with none of the threads the counts say are his (a copy that holds
    /// no threads) proves no more than a failed one: the reveal waits, the page shows its retry at
    /// once, and nothing says the thread is gone.
    func testAReadThatBroughtNoneOfHisThreadsNeverClaimsTheThreadIsGone() throws {
        let empty: [OrgThread] = []
        let sections = OrgThreadModel.sections(empty, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0 + 1, failed: false)
        let none = OrgThreadRevealModel.broughtNone(threads: empty, sections: sections, serverCount: 4, nodeCount: nil)
        XCTAssertTrue(none)
        XCTAssertTrue(OrgThreadRevealModel.broughtNone(threads: empty, sections: sections, serverCount: nil, nodeCount: 2),
                      "an older server: the node's own count")
        XCTAssertFalse(OrgThreadRevealModel.broughtNone(threads: nil, sections: sections, serverCount: 4, nodeCount: nil),
                       "no read yet is the loading state, not this one")
        XCTAssertFalse(OrgThreadRevealModel.broughtNone(threads: empty, sections: sections, serverCount: 0, nodeCount: 3),
                       "the read's own count wins: none for him")
        XCTAssertEqual(OrgThreadRevealModel.outcome(.init(threadId: "th-aaaaaa", at: t0), threads: empty, sections: sections,
                                                    lastRead: read, broughtNone: none), .wait)
        XCTAssertEqual(OrgThreadRevealModel.outcome(.init(threadId: "th-aaaaaa", at: t0), threads: empty, sections: sections,
                                                    lastRead: read, broughtNone: false), .probe,
                       "a read that brought all of them: the thread is asked for by its id")
        // The view passes it as a failed read, so the retry shows at once instead of the hold.
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .wait, lastReadFailed: none, scrolling: false, cardsShown: false, waitedTooLong: false))
    }

    // MARK: - 3. The card's layout

    func testTheHeaderStacksAtAccessibilitySizesOnly() {
        for size in [DynamicTypeSize.accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5] {
            XCTAssertTrue(OrgThreadCardLayout.headerStacks(size), "\(size)")
        }
        for size in [DynamicTypeSize.small, .large, .xLarge, .xxxLarge] {
            XCTAssertFalse(OrgThreadCardLayout.headerStacks(size), "\(size): one row while it fits")
        }
    }

    func testTheHeaderMetaLineReadsAsOneSentence() {
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "18m ago", openedBy: "Growth VP"), "18m ago \u{00B7} Opened by Growth VP")
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "18m ago", openedBy: nil), "18m ago")
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "", openedBy: "CEO"), "Opened by CEO")
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "", openedBy: nil), "")
    }

    /// His question set the decision aside (threads_answer_before_ask): the card and its folded row say
    /// "Not decided yet", never one that waits on him again, is closed, or never held a decision.
    func testACardWhoseDecisionHisQuestionSetAsideSaysNotDecidedYet() throws {
        let held = #","askAfterAnswer":{"patch":{"state":"needs","options":[{"label":"One big pot"}]},"by":"task:garden-7","at":"2026-12-22T18:35:41Z","for":"tm-000001","own":true}"#
        let t = try thread("th-000001", state: "answered", extra: held)
        XCTAssertTrue(OrgThreadModel.undecided(t))
        XCTAssertTrue(OrgThreadModel.undecided(try thread("th-000001", state: "working", extra: held)))
        XCTAssertFalse(OrgThreadModel.undecided(try thread("th-000001", state: "needs", extra: held)))
        XCTAssertFalse(OrgThreadModel.undecided(try thread("th-000001", state: "answered", extra: held + #","closed":{"how":"acked","at":"2026-12-22T19:00:00Z","by":"human"}"#)))
        XCTAssertFalse(OrgThreadModel.undecided(try thread("th-000001", state: "answered")))
        // Never "Done" beside it, whatever switches are on, nor when the node said done on it.
        let done = try thread("th-000001", state: "answered", extra: held + #","doneAt":"2026-12-22T19:00:00Z""#)
        for kinds in [OrgThreadDoneKind.Switches.off, .init(counts: true, group: false), .init(counts: true, group: true)] {
            for x in [t, done] { XCTAssertEqual(OrgThreadTriage.tagLabel(x, inView: true, now: t0, doneKinds: kinds), OrgThreadDoneKind.forInfoLabel) }
        }
        // The page kept for the next open says the same.
        XCTAssertTrue(OrgThreadModel.undecided(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t))))
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "18m ago", openedBy: "Growth VP", undecided: true), "Not decided yet \u{00B7} 18m ago \u{00B7} Opened by Growth VP")
        XCTAssertEqual(OrgThreadCardLayout.metaLine(timeAgo: "", openedBy: nil, undecided: true), "Not decided yet")
    }

    /// He acknowledged the answer and decided nothing: the card waits on him, it never says it closes by itself.
    func testAnAcknowledgedCardStillUndecidedNeverSaysItCloses() throws {
        func placed(_ awaits: String) throws -> OrgThread {
            try thread("th-000001", state: "pending", extra: #","ackedAt":"2026-12-22T19:00:00Z","ackPlaced":{"to":"waiting","by":"walnut","at":"2026-12-22T19:10:00Z"},"awaits":\#(awaits)"#)
        }
        XCTAssertTrue(OrgThreadKnownBlock.ended(try placed(#"{"tasks":[],"replies":false,"letter":false}"#)))
        XCTAssertFalse(OrgThreadKnownBlock.ended(try placed(#"{"tasks":[],"replies":false,"letter":false,"undecided":true}"#)))
    }

    /// One toggle for a short conversation; a second at its end only when it runs long.
    func testOnlyALongConversationClosesFromItsEnd() throws {
        func msg(_ i: Int, _ text: String = "Short") -> String {
            #"{"id":"m\#(i)","at":"2026-11-04T09:0\#(i):00Z","text":"\#(text)","via":"chat","answer":{"text":"Ok \#(i)","at":"2026-11-04T09:0\#(i):30Z"}}"#
        }
        XCTAssertFalse(OrgThreadCardLayout.closesFromEnd(try thread("th-000001", messages: "[\(msg(1))]")))
        XCTAssertFalse(OrgThreadCardLayout.closesFromEnd(try thread("th-000001", messages: "[\(msg(1)),\(msg(2))]")))
        XCTAssertTrue(OrgThreadCardLayout.closesFromEnd(try thread("th-000001", messages: "[\(msg(1)),\(msg(2)),\(msg(3))]")))
        let long = String(repeating: "word ", count: 200)
        XCTAssertTrue(OrgThreadCardLayout.closesFromEnd(try thread("th-000001", messages: "[\(msg(1, long))]")))
    }

    /// From XXXL up the action buttons stack, one a row; below it they share a row while their
    /// labels fit whole. Every label keeps to one line and shrinks a little before it would break
    /// inside a word ("Ac-kno-wle-dge" at XXXL, 2026-11-06 gate).
    func testActionLabelsNeverBreakInsideAWord() {
        for size in [DynamicTypeSize.xxxLarge, .accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5] {
            XCTAssertTrue(OrgThreadCardLayout.actionsStack(size), "\(size): one button a row")
        }
        for size in [DynamicTypeSize.xSmall, .small, .medium, .large, .xLarge, .xxLarge] {
            XCTAssertFalse(OrgThreadCardLayout.actionsStack(size), "\(size): a row while it fits")
        }
        XCTAssertEqual(OrgThreadCardLayout.actionLabelLines, 1, "a label on one line never breaks a word")
        XCTAssertGreaterThanOrEqual(OrgThreadCardLayout.actionLabelMinScale, 0.75, "it shrinks a little, it stays readable")
        XCTAssertLessThan(OrgThreadCardLayout.actionLabelMinScale, 1)
    }

    private let iosRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

    /// The revealed card's tint is drawn behind its text and buttons: a tint laid over them made
    /// the card read as disabled for 2.5 s (2026-11-06 gate). Over the card goes the outline only.
    func testTheRevealTintSitsBehindTheCard() throws {
        let code = try String(contentsOf: iosRoot.appendingPathComponent("Walnut/Views/Org/OrgThreadsView.swift"), encoding: .utf8)
        let overlays = code.components(separatedBy: ".overlay {").dropFirst()
        for block in overlays {
            let body = block.components(separatedBy: "\n        }\n").first ?? block
            guard body.contains("if highlighted") else { continue }
            XCTAssertFalse(body.contains(".fill("), "the highlight's overlay fills the card over its content")
        }
        XCTAssertTrue(code.contains("OrgThreadRevealModel.highlightTint"), "the tint is drawn (behind the content)")
    }

    /// The error notice's close button (the shared `NoticeCloseButton`) takes a full 44 pt square.
    @MainActor
    func testTheNoticeCloseButtonIsBigEnoughToTap() {
        XCTAssertGreaterThanOrEqual(NoticeCard.closeSide, 44)
    }

    // MARK: - Holding the cards for an arrival

    func testAViewOpenedForAThreadHoldsItsCardsUntilItCanShowIt() {
        // Waiting for the fresh read, nothing shown yet: hidden, so it never shows other cards and then jumps.
        XCTAssertTrue(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .wait, lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: false))
        // The jump under way: still hidden until it is made.
        XCTAssertTrue(OrgThreadRevealModel.hidesCards(
            owes: false, outcome: .show(nil), lastReadFailed: false, scrolling: true, cardsShown: false, waitedTooLong: false))
        // Made: shown.
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: false, outcome: .show(nil), lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: false))
    }

    func testTheHoldNeverHidesWhatHeAlreadySawOrWaitsForever() {
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .wait, lastReadFailed: false, scrolling: false, cardsShown: true, waitedTooLong: false),
            "cards in sight stay; the page scrolls to the thread in view")
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .wait, lastReadFailed: true, scrolling: false, cardsShown: false, waitedTooLong: false),
            "a failed read shows the page and its error line")
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: true, outcome: .wait, lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: true),
            "never longer than holdSeconds")
        XCTAssertFalse(OrgThreadRevealModel.hidesCards(
            owes: false, outcome: nil, lastReadFailed: false, scrolling: false, cardsShown: false, waitedTooLong: false),
            "a page opened from the bar asks for no thread and shows at once")
        XCTAssertLessThanOrEqual(OrgThreadRevealModel.holdSeconds, 3)
    }

    /// The page has no row of jump chips (2026-11-21, the user: no need for several tabs on top):
    /// Needs you and Done are open, each fold under them opens by its own head, and a thread
    /// asked for opens the fold that lists it, every fold listing what its head counts.
    func testThePageHasNoJumpBarAndEachFoldListsWhatARevealOpens() throws {
        let threads = [
            try thread("th-000031", state: "working"),
            try thread("th-000032", state: "pending"),
            try thread("th-000033", state: "answered",
                       extra: #","snoozed":{"until":"2026-11-06T09:00:00Z","at":"2026-11-04T11:00:00Z"}"#),
            try thread("th-000034", state: "pending", extra: #","shown":false,"ackedAt":"2026-11-04T11:00:00Z""#),
            try thread("th-000035", extra: #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#),
            try thread("th-000036", extra: #","closed":{"how":"acked","at":"2026-11-02T11:00:00Z","by":"human"}"#),
        ]
        let sections = OrgThreadModel.sections(threads, now: Self.now)
        let read = OrgThreadRevealModel.Read(startedAt: t0, failed: false)
        let listed = OrgThreadRevealModel.Fold.allCases.flatMap { $0.threads(in: sections) }.map(\.id)
        XCTAssertEqual(Set(listed), Set(threads.map(\.id)), "every thread below the open groups is in one fold")
        XCTAssertEqual(listed.count, threads.count, "and in only one")
        XCTAssertEqual(OrgThreadRevealModel.Fold.waiting.threads(in: sections).map(\.id), ["th-000032", "th-000033"],
                       "Waiting: the waiting ones, then the snoozed ones")
        for f in OrgThreadRevealModel.Fold.allCases {
            for t in f.threads(in: sections) {
                XCTAssertEqual(OrgThreadRevealModel.outcome(.init(threadId: t.id, at: t0), threads: threads, sections: sections, lastRead: read),
                               .show(f), "\(t.id) opens \(f.rawValue)")
            }
        }
        // The page draws its groups from these rules, with no bar of chips above them.
        let code = try String(contentsOf: iosRoot.appendingPathComponent("Walnut/Views/Org/OrgThreadsView.swift"), encoding: .utf8)
        // Every group is drawn by the one walk of the page's order (`OrgThreadGroupFolds.drawOrder`),
        // which holds the open groups and every fold, by its own head, with the switch on and off.
        XCTAssertTrue(code.contains("ForEach(OrgThreadGroupFolds.drawOrder(on: foldsOn), id: \\.self)"), "the groups in the page's one order")
        for on in [true, false] {
            let order = OrgThreadGroupFolds.drawOrder(on: on)
            for g in OrgThreadModel.openGroups { XCTAssertTrue(order.contains(g.rawValue), "\(g.rawValue), always open (folds \(on))") }
            for f in OrgThreadRevealModel.Fold.allCases { XCTAssertTrue(order.contains(f.rawValue), "\(f.rawValue), by its own head (folds \(on))") }
        }
        XCTAssertTrue(code.contains("@State private var openFolds: Set<String> = []"), "every fold starts folded")
        for gone in ["org.threads.jumps", "org.threads.jump.", "jumpBar", ".safeAreaInset(edge: .top"] {
            XCTAssertFalse(code.contains(gone), "no jump bar: \(gone)")
        }
    }

    /// A reveal's jump counts as landed only with the card in the upper part of the viewport, or
    /// still where it was when the list cannot bring it higher; a list laid out again under the
    /// jump (its top back, the card thousands of points down) is jumped again.
    func testARevealJumpsAgainUntilTheCardIsInView() throws {
        typealias M = OrgThreadRevealModel
        let at = { (top: CGFloat) in M.CardTop(id: "th-1", top: top) }
        XCTAssertTrue(M.landed(at(24), threadId: "th-1", viewport: 710), "at the top")
        XCTAssertFalse(M.landed(at(3835), threadId: "th-1", viewport: 710), "the list laid out again at its top")
        XCTAssertFalse(M.landed(at(24), threadId: "th-2", viewport: 710), "another card's place says nothing")
        XCTAssertFalse(M.landed(nil, threadId: "th-1", viewport: 710), "no report yet")
        XCTAssertFalse(M.landed(at(24), threadId: "th-1", viewport: 0), "no viewport yet")
        XCTAssertFalse(M.landed(at(-400), threadId: "th-1", viewport: 710), "scrolled past it")
        // Low in a short list: landed once a jump left it where it was, never under the tab bar.
        XCTAssertFalse(M.landed(at(520), threadId: "th-1", viewport: 710))
        XCTAssertTrue(M.landed(at(520), threadId: "th-1", viewport: 710, previous: at(520)))
        XCTAssertFalse(M.landed(at(650), threadId: "th-1", viewport: 710, previous: at(650)))
        XCTAssertFalse(M.landed(at(3835), threadId: "th-1", viewport: 710, previous: at(3835)))

        let code = try String(contentsOf: iosRoot.appendingPathComponent("Walnut/Views/Org/OrgThreadsView.swift"), encoding: .utf8)
        XCTAssertTrue(code.contains("land(focus, instant: instant, proxy: proxy)"), "every reveal checks its jump")
        XCTAssertTrue(code.contains("OrgThreadRevealModel.landed("), "with this rule")
        XCTAssertTrue(code.contains("endLanding()"), "and his own scroll or jump ends the check")
    }

    // MARK: - 4. A failed open

    func testAFailedOpenSaysWhatHappened() {
        let gone = APIError.server(status: 404, code: "not_found", message: "No task found matching ID prefix \"zz\"", serverHash: nil, serverContent: nil)
        XCTAssertEqual(OrgOpenNotice.failure("the chat", gone), "That chat is no longer available.",
                       "a task that is gone is not a network problem")
        XCTAssertEqual(ChatView.orgFailure("the chat", gone), "That chat is no longer available.")
        let companion = APIError.server(status: 501, code: "not_here", message: "x", serverHash: nil, serverContent: nil)
        XCTAssertEqual(OrgOpenNotice.failure("Design", companion), "Design can be started only while your Mac is online.")
        let offline = APIError.network(underlying: URLError(.notConnectedToInternet))
        XCTAssertTrue(OrgOpenNotice.failure("Design", offline).hasPrefix("Couldn't reach Design: "))
    }
}
