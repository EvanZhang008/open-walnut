import XCTest
@testable import Walnut

/// The phone's Threads rules (OrgThreadModel), the port of `src/core/org/thread-view.ts`
/// (tests/core/org/thread-view.test.ts): which answers are news, which threads the user sees, and the
/// sections the page draws. Plus the wire shape of `GET /api/v1/tasks/:id/threads`.
final class OrgThreadModelTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-11-04T12:00:00Z")!

    private func thread(_ json: String) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func t(
        _ id: String, state: String = "answered", updated: String = "2026-11-04T10:00:00Z",
        messages: String = "[]", extra: String = ""
    ) throws -> OrgThread {
        try thread(#"{"id":"\#(id)","title":"Title \#(id)","state":"\#(state)","messages":\#(messages),"createdAt":"2026-11-04T09:00:00Z","updatedAt":"\#(updated)"\#(extra)}"#)
    }

    private let answeredOnce = #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"Add a Threads view","via":"chat","answer":{"text":"On it, done by noon.","at":"2026-11-04T09:05:00Z"}}]"#

    func testDecodesTheServersThreadShape() throws {
        let json = #"""
        {"threads":[{"id":"th-1a2b3c","title":"Threads on the phone","ask":"Pick a layout","state":"needs",
          "reply":"Two layouts are ready: <task-ref id=\"abcdefg-1234\" label=\"iOS\"/>","tasks":["abcdefg-1234","zzzzzzz-9999"],
          "messages":[{"id":"tm-1","at":"2026-11-04T09:00:00Z","text":"iOS has no threads","via":"chat","images":["/tmp/a.png"],
            "answer":{"text":"Working on it","at":"2026-11-04T09:01:00Z","about":["abcdefg-1234"]}}],
          "createdAt":"2026-11-04T09:00:00Z","updatedAt":"2026-11-04T09:01:00Z",
          "snoozed":{"until":"2026-11-05T09:00:00Z","at":"2026-11-04T09:02:00Z","by":"human"},
          "pinned":{"at":"2026-11-04T09:03:00Z","by":"human"},"known":{"through":"tm-1","by":"node","at":"x"}}],
         "task_id":"lead","title":"Walnut VP","closed_count":0}
        """#
        let reply = try JSONDecoder().decode(OrgThreadsReply.self, from: Data(json.utf8))
        let th = try XCTUnwrap(reply.threads.first)
        XCTAssertEqual(th.state, "needs")
        XCTAssertEqual(th.messages.first?.answer?.about, ["abcdefg-1234"])
        XCTAssertEqual(th.snoozed?.until, "2026-11-05T09:00:00Z")
        XCTAssertEqual(th.pinned?.by, "human")
        XCTAssertEqual(OrgThreadModel.namedTasks(in: th.reply), ["abcdefg-1234"])
    }

    /// The user's Follow up went in: the card leaves the view at once, before the next read, as the
    /// server files it. On 2026-11-10 the iOS app still left the thread in view after a reply.
    func testHisFollowUpTakesTheThreadOutOfHisViewAtOnce() throws {
        for state in ["answered", "needs", "pending"] {
            var th = try t("f", state: state, messages: answeredOnce)
            th.shown = true
            let after = OrgThreadModel.afterHisFollowUp(th)
            XCTAssertEqual(after.state, "working", state)
            XCTAssertFalse(OrgThreadModel.inView(after, shared: [], now: Self.now), state)
            let s = OrgThreadModel.sections([after], now: Self.now)
            XCTAssertTrue(s.open.isEmpty, state)
            XCTAssertEqual(s.working.map(\.id), ["f"], state)
        }
        // Watched: his Follow up takes it out of his view like any other (Watching still lists it).
        var watched = try t("w", extra: #","watched":{"at":"2026-11-04T08:00:00Z"}"#)
        watched.shown = true
        let after = OrgThreadModel.afterHisFollowUp(watched)
        XCTAssertFalse(OrgThreadModel.inView(after, shared: [], now: Self.now))
        XCTAssertEqual(OrgThreadModel.sections([after], now: Self.now).watching.map(\.id), ["w"])
        // Closed: untouched (a Follow up there opens a new thread on the server).
        let closed = try t("c", extra: #","closed":{"how":"acked","at":"2026-11-04T08:00:00Z","by":"human"}"#)
        XCTAssertEqual(OrgThreadModel.afterHisFollowUp(closed), closed)
    }

    /// A choice marks the decision alone as read, as on the server: an unread answer beside it keeps the
    /// card in view and in the count, so the number never drops and comes back.
    func testHisChoiceLeavesACardWithAnotherAnswerToReadInHisViewAndCounted() throws {
        var th = try t("d", state: "needs", messages: answeredOnce)
        th.shown = true
        th.counted = true
        th.status5 = .init(thread: "decide", messages: ["rp-1": "read", "decision": "decide"])
        let after = OrgThreadModel.afterHisFollowUp(th)
        XCTAssertEqual([after.shown, after.counted], [true, true])
        XCTAssertTrue(OrgThreadModel.inView(after, shared: [], now: Self.now))
        th.status5 = .init(thread: "decide", messages: ["rp-1": "acknowledged", "decision": "decide"])
        XCTAssertEqual(OrgThreadModel.afterHisFollowUp(th).counted, false)
    }

    func testAnAnswerIsNewsUntilHeReactsAfterIt() throws {
        let fresh = try t("a", messages: answeredOnce)
        XCTAssertEqual(OrgThreadModel.unread(fresh).map(\.n), [1])
        // He wrote again after the answer: it is context now, and only his new message waits.
        let reacted = try t("a", state: "working", messages: #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"x","answer":{"text":"y","at":"2026-11-04T09:05:00Z"}},{"id":"m2","at":"2026-11-04T09:10:00Z","text":"more"}]"#)
        XCTAssertTrue(OrgThreadModel.unread(reacted).isEmpty)
        XCTAssertEqual(OrgThreadModel.exchanges(reacted).map(\.n), [1, 2])
        // The node marked it known after he reacted elsewhere.
        let known = try t("a", messages: answeredOnce, extra: #","known":{"through":"m1"}"#)
        XCTAssertTrue(OrgThreadModel.unread(known).isEmpty)
    }

    func testOneReplyToTwoMessagesInARowIsOneExchange() throws {
        let both = try t("a", messages: #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"one","answer":{"text":"both","at":"2026-11-04T09:05:00Z"}},{"id":"m2","at":"2026-11-04T09:01:00Z","text":"two","answer":{"text":"both","at":"2026-11-04T09:05:00Z"}}]"#)
        let x = OrgThreadModel.exchanges(both)
        XCTAssertEqual(x.count, 1)
        XCTAssertEqual(x.first?.messages.map(\.id), ["m1", "m2"])
        XCTAssertEqual(OrgThreadModel.quote(x[0]), "\u{201C}one / two\u{201D}")
    }

    func testAReplySharedWithAnotherThreadStaysOffTheCards() throws {
        let reply = #"{"text":"one reply","at":"2026-11-04T09:05:00Z"}"#
        let a = try t("a", state: "working", messages: #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"x","answer":\#(reply)}]"#)
        let b = try t("b", state: "working", messages: #"[{"id":"m2","at":"2026-11-04T09:01:00Z","text":"y","answer":\#(reply)}]"#)
        let shared = OrgThreadModel.sharedAnswers([a, b])
        XCTAssertEqual(shared, ["m1", "m2"])
        XCTAssertTrue(OrgThreadModel.unread(a, shared: shared).isEmpty)
        // Working with nothing new for him: out of his sight.
        XCTAssertFalse(OrgThreadModel.shownToHim(a, shared: shared, now: Self.now))
    }

    func testOnlyTheSameTimeAndTheSameWordsUnderTwoThreadsIsShared() throws {
        func msg(_ id: String, _ text: String, _ at: String) -> String {
            #"[{"id":"\#(id)","at":"2026-11-04T09:00:00Z","text":"q","answer":{"text":"\#(text)","at":"\#(at)"}}]"#
        }
        let at = "2026-11-04T09:05:00Z"
        // One time, other words: two replies.
        let a = try t("a", state: "working", messages: msg("m1", "first reply", at))
        let b = try t("b", state: "working", messages: msg("m2", "second reply", at))
        XCTAssertTrue(OrgThreadModel.sharedAnswers([a, b]).isEmpty)
        // One reply's words at two times: two replies.
        let c = try t("c", state: "working", messages: msg("m3", "first reply", "2026-11-04T09:06:00Z"))
        XCTAssertTrue(OrgThreadModel.sharedAnswers([a, c]).isEmpty)
        // One time with two replies, one of them under a third thread too: only that one is shared.
        let d = try t("d", state: "working", messages: msg("m4", "second reply", at))
        XCTAssertEqual(OrgThreadModel.sharedAnswers([a, b, d]), ["m2", "m4"])
        // One reply to two messages of the same thread is not shared.
        let both = try t("e", messages: #"[{"id":"m5","at":"2026-11-04T09:00:00Z","text":"one","answer":{"text":"both","at":"\#(at)"}},{"id":"m6","at":"2026-11-04T09:01:00Z","text":"two","answer":{"text":"both","at":"\#(at)"}}]"#)
        XCTAssertTrue(OrgThreadModel.sharedAnswers([both]).isEmpty)
        // Words that differ only in Unicode form are one reply, as Swift's String compares them.
        let e1 = try t("f", state: "working", messages: msg("m7", "caf\u{E9}", at))
        let e2 = try t("g", state: "working", messages: msg("m8", "cafe\u{301}", at))
        XCTAssertEqual(OrgThreadModel.sharedAnswers([e1, e2]), ["m7", "m8"])
    }

    func testWhatHisViewShows() throws {
        XCTAssertTrue(OrgThreadModel.shownToHim(try t("n", state: "needs"), now: Self.now))
        XCTAssertTrue(OrgThreadModel.shownToHim(try t("a", state: "answered"), now: Self.now))
        XCTAssertFalse(OrgThreadModel.shownToHim(try t("w", state: "working"), now: Self.now))
        XCTAssertFalse(OrgThreadModel.shownToHim(try t("new", state: "new"), now: Self.now))
        // Pending stays out even with an answer on it (the node judged it no news).
        XCTAssertFalse(OrgThreadModel.shownToHim(try t("p", state: "pending", messages: answeredOnce), now: Self.now))
        // A working thread with an answer he has not reacted to shows.
        XCTAssertTrue(OrgThreadModel.shownToHim(try t("wa", state: "working", messages: answeredOnce), now: Self.now))
        // A watch moves nothing in his view (Watching is its own list); closed never shows.
        XCTAssertFalse(OrgThreadModel.shownToHim(try t("w", state: "pending", extra: #","watched":{"at":"2026-11-04T08:00:00Z"}"#), now: Self.now))
        XCTAssertFalse(OrgThreadModel.shownToHim(try t("c", state: "needs", extra: #","closed":{"how":"acked","at":"2026-11-04T08:00:00Z","by":"human"}"#), now: Self.now))
    }

    func testASnoozeHoldsUntilItsDateOrNews() throws {
        let snooze = #","snoozed":{"until":"2026-11-05T09:00:00Z","at":"2026-11-04T09:30:00Z"}"#
        let quiet = try t("s", state: "needs", messages: answeredOnce, extra: snooze)
        XCTAssertTrue(OrgThreadModel.snoozedNow(quiet, now: Self.now))
        XCTAssertFalse(OrgThreadModel.shownToHim(quiet, now: Self.now))
        // Its date passed: back in his view.
        XCTAssertFalse(OrgThreadModel.snoozedNow(quiet, now: WalnutTask.parseISO("2026-11-05T10:00:00Z")!))
        // An answer after the snooze ends it early.
        let news = try t("s", state: "answered", messages: #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"x","answer":{"text":"y","at":"2026-11-04T10:00:00Z"}}]"#, extra: snooze)
        XCTAssertFalse(OrgThreadModel.snoozedNow(news, now: Self.now))
        // Where the server serves its status, that says it: "still on it" under his words is no news, a result is.
        var served = news
        served.status5 = .init(thread: "wait")
        XCTAssertTrue(OrgThreadModel.snoozedNow(served, now: Self.now))
        XCTAssertFalse(OrgThreadModel.snoozedNow(served, now: WalnutTask.parseISO("2026-11-05T10:00:00Z")!), "its date passed")
        served.status5 = .init(thread: "read")
        XCTAssertFalse(OrgThreadModel.snoozedNow(served, now: Self.now))
        // His press holds before the server answers.
        XCTAssertTrue(OrgThreadModel.snoozedNow(OrgThreadModel.optimistic(served, .edit(.snooze("2026-11-05T09:00:00Z")), now: Self.now), now: Self.now))
    }

    func testSectionsOrderNewestFirstWithWatchingBeside() throws {
        let threads = [
            // Placed by when it last had something new, never by its last write.
            try t("old", state: "needs", updated: "2026-11-04T11:30:00Z", extra: #","changedAt":"2026-11-04T08:00:00Z""#),
            try t("new", state: "answered", updated: "2026-11-04T11:00:00Z", extra: #","changedAt":"2026-11-04T11:00:00Z""#),
            // Watched (by an older server's `pinned` too): in Watching AND in its own section.
            try t("pin", state: "working", updated: "2026-11-04T07:00:00Z", extra: #","pinned":{"at":"2026-11-04T07:30:00Z"}"#),
            try t("eye", state: "answered", updated: "2026-11-04T10:00:00Z", extra: #","changedAt":"2026-11-04T10:00:00Z","watched":{"at":"2026-11-04T07:00:00Z","by":"human"}"#),
            try t("busy", state: "working"),
            try t("zz", state: "needs", extra: #","snoozed":{"until":"2026-11-06T09:00:00Z","at":"2026-11-04T11:00:00Z"}"#),
            try t("done", state: "answered", extra: #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#),
            // Closed earlier, but his last message on it is the newest: it leads, and its row reads its close time.
            try t("done2", state: "answered", messages: #"[{"id":"m9","at":"2026-11-04T11:30:00Z","text":"x","via":"chat"}]"#,
                  extra: #","closed":{"how":"acked","at":"2026-11-04T10:00:00Z","by":"human"}"#),
        ]
        let s = OrgThreadModel.sections(threads, now: Self.now)
        XCTAssertEqual(s.watching.map(\.id), ["eye", "pin"])
        XCTAssertEqual(s.open.map(\.id), ["new", "eye", "old"])
        XCTAssertEqual(s.snoozed.map(\.id), ["zz"])
        XCTAssertEqual(Set(s.working.map(\.id)), ["busy", "pin"])
        XCTAssertEqual(s.closed.map(\.id), ["done2", "done"])
        XCTAssertEqual(OrgThreadModel.shownAt(threads[7]), "2026-11-04T10:00:00Z")
        XCTAssertEqual(OrgThreadModel.shownAt(threads[1]), "2026-11-04T11:00:00Z")
    }

    /// Move up / Move down in Watching: the card takes a time between its new neighbours (the web's drag).
    func testAWatchingMovePlacesItBetweenItsNewNeighbours() throws {
        let w = { (id: String, at: String) in try self.t(id, state: "working", extra: #","watched":{"at":"\#(at)"}"#) }
        let list = OrgThreadModel.watching([try w("a", "2026-11-04T08:00:00Z"), try w("b", "2026-11-04T09:00:00Z"), try w("c", "2026-11-04T10:00:00Z")])
        XCTAssertEqual(list.map(\.id), ["a", "b", "c"])
        // c up one: between a and b.
        XCTAssertEqual(OrgThreadModel.watchPlace(list, from: 2, to: 1, now: Self.now), "2026-11-04T08:30:00.000Z")
        // a down to the end: after c.
        let last = OrgThreadModel.watchPlace(list, from: 0, to: 2, now: WalnutTask.parseISO("2026-11-04T09:30:00Z")!)
        XCTAssertEqual(last, "2026-11-04T10:00:00.001Z")
        // b to the top: a second before a.
        XCTAssertEqual(OrgThreadModel.watchPlace(list, from: 1, to: 0, now: Self.now), "2026-11-04T07:59:59.000Z")
        XCTAssertNil(OrgThreadModel.watchPlace(list, from: 1, to: 1, now: Self.now))
    }

    /// The red dot of a watched thread (server thread-watch-news.ts): news since he last opened it there.
    func testNewsOnAWatchedThreadLightsUntilHeOpensIt() throws {
        let w = { (more: String) in try self.t("w", state: "working", extra: #","watched":{"at":"2026-11-04T08:00:00Z","by":"human"\#(more)}"#) }
        XCTAssertFalse(OrgThreadModel.watchNews(try w("")))
        var below = try self.t("b", state: "working", extra: #","owner":{"task_id":"kid"},"watched":{"at":"2026-11-04T08:00:00Z","by":"task:kid"}"#)
        XCTAssertFalse(OrgThreadModel.hisWatch(below), "a task's own watch is not his")
        below.watched?.by = "human"
        XCTAssertTrue(OrgThreadModel.hisWatch(below))
        let lit = try w(#","newsAt":"2026-11-04T09:00:00.000Z","seenAt":"2026-11-04T08:30:00.000Z""#)
        XCTAssertTrue(OrgThreadModel.watchNews(lit))
        let moved = OrgThreadModel.optimistic(lit, .edit(.watchAt("2026-11-04T07:00:00.000Z")), now: Self.now)
        XCTAssertTrue(OrgThreadModel.watchNews(moved), "a new place keeps its dot")
        XCTAssertFalse(OrgThreadModel.watchNews(OrgThreadModel.optimistic(lit, .edit(.watchSeen), now: Self.now)))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: JSONEncoder().encode(OrgThreadEdit.watchSeen.body)) as? [String: Bool], ["watch_seen": true])
    }

    func testAThreadTheNodeOpenedLeadsWithItsPost() throws {
        let opened = try t("o", state: "needs", extra: #","opener":{"text":"A mail needs you","at":"2026-11-04T09:00:00Z","from":"mail","ref":"Invoice"}"#)
        let x = OrgThreadModel.exchanges(opened)
        XCTAssertEqual(x.first?.n, 0)
        XCTAssertFalse(x.first?.known ?? true)
        XCTAssertEqual(OrgThreadModel.fromLabel(opened.opener!), "Mail: Invoice")
        XCTAssertEqual(OrgThreadModel.unread(opened).count, 1)
    }

    func testEditsSendTheWebsFields() throws {
        let encode = { (e: OrgThreadEdit) -> String in
            String(data: try JSONEncoder().encode(e.body), encoding: .utf8) ?? ""
        }
        XCTAssertEqual(try encode(.acknowledge), #"{"close":"acked"}"#)
        XCTAssertEqual(try encode(.reopen), #"{"reopen":true}"#)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: Data(try encode(.watch(false)).utf8)) as? [String: Bool], ["watch": false, "pin": false])
        XCTAssertEqual(try encode(.watchAt("2026-11-04T08:00:00.000Z")), #"{"watch_at":"2026-11-04T08:00:00.000Z"}"#)
        XCTAssertEqual(try encode(.snooze("")), #"{"snooze":""}"#)
    }

    func testSnoozeChoicesAreAllLater() {
        let choices = OrgThreadModel.snoozeChoices(now: Self.now)
        XCTAssertEqual(choices.map(\.label), [
            "In 3 hours", "Tomorrow, \(choices[1].until.formatted(date: .omitted, time: .shortened))", "Next week",
        ])
        // The menu writes tomorrow's time as the toast and the snoozed row do ("9:00 AM", never "9 AM").
        XCTAssertFalse(choices[1].label.hasSuffix(" 9 AM"))
        XCTAssertTrue(choices.allSatisfy { $0.until > Self.now })
    }

    func testAFoldedTextKeepsWholeParagraphsAndCutsTablesShort() {
        // Short: shown whole, no fold.
        XCTAssertNil(OrgThreadModel.preview("One short answer.", budget: 280))
        // Whole paragraphs while they fit.
        let paras = String(repeating: "a", count: 100) + "\n\n" + String(repeating: "b", count: 100) + "\n\n" + String(repeating: "c", count: 200)
        XCTAssertEqual(OrgThreadModel.preview(paras, budget: 280), String(repeating: "a", count: 100) + "\n\n" + String(repeating: "b", count: 100))
        // A table first keeps its header and two rows.
        let table = "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |\n" + String(repeating: "| x | y |\n", count: 40)
        XCTAssertEqual(OrgThreadModel.preview(table, budget: 100), "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |")
        // A long first paragraph is cut at a word, never inside a task pill.
        let pill = String(repeating: "word ", count: 50) + "<task-ref id=\"abc\" label=\"x\"/> tail"
        let cut = OrgThreadModel.preview(pill, budget: 255) ?? ""
        XCTAssertTrue(cut.hasSuffix("\u{2026}"))
        XCTAssertFalse(cut.contains("<"))
        // A long code block keeps its first lines and is closed again.
        let code = "```\n" + (1...30).map { "line \($0)" }.joined(separator: "\n") + "\n```"
        let shown = OrgThreadModel.preview(code, budget: 50) ?? ""
        XCTAssertTrue(shown.hasPrefix("```\nline 1"))
        XCTAssertTrue(shown.hasSuffix("\n```"))
        // Chinese folds by its width: 120 characters are 240 columns.
        XCTAssertEqual(OrgThreadModel.width("\u{4E2D}a"), 3)
        XCTAssertNotNil(OrgThreadModel.preview(String(repeating: "\u{4E2D}", count: 120), budget: 200))
    }

    func testACardSummaryOfRealSizeReadsWholeNotTwoLines() {
        // 2026-11-20: a summary folded at 110 columns read two lines and a cut. One of the size the
        // nodes write (a few sentences, up to about 500 Chinese characters) reads whole; only a
        // much longer one folds, with Expand.
        XCTAssertGreaterThanOrEqual(OrgThreadCardLayout.summaryBudget, 1000)
        let real = String(repeating: "\u{4E2D}", count: 500)
        XCTAssertNil(OrgThreadModel.preview(real, budget: OrgThreadCardLayout.summaryBudget))
        let huge = String(repeating: "\u{4E2D}", count: 700)
        XCTAssertNotNil(OrgThreadModel.preview(huge, budget: OrgThreadCardLayout.summaryBudget))
    }

    func testTwoTaskPillsSideBySideInTheBriefGetADotBetween() {
        let text = #"- <task-ref id="a" label="A"/> <task-ref id="vp" label="VP"/>：words <task-ref id="b" label="B"/>"#
        XCTAssertEqual(OrgBriefView.separatingRefs(text), #"- <task-ref id="a" label="A"/> · <task-ref id="vp" label="VP"/>：words <task-ref id="b" label="B"/>"#)
    }

    func testAnActionSaysWhereItsThreadWent() throws {
        let threads = [
            try t("open", state: "needs"),
            try t("busy", state: "working"),
            try t("zz", state: "needs", extra: #","snoozed":{"until":"2026-11-04T15:00:00Z","at":"2026-11-04T11:00:00Z"}"#),
            try t("done", state: "answered", extra: #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#),
        ]
        XCTAssertNil(OrgThreadModel.movedNotice("open", threads: threads, now: Self.now))
        XCTAssertEqual(OrgThreadModel.movedNotice("busy", threads: threads, now: Self.now), "Moved to WIP")
        XCTAssertEqual(OrgThreadModel.movedNotice("zz", threads: threads, now: Self.now)?.hasPrefix("Snoozed until "), true)
        // The toast and the snoozed row say the time the same way.
        let snoozedRow = threads.first { $0.id == "zz" }!.snoozed!
        XCTAssertEqual(OrgThreadModel.movedNotice("zz", threads: threads, now: Self.now), "Snoozed until \(OrgThreadModel.backAt(snoozedRow.until, now: Self.now))")
        XCTAssertEqual(OrgThreadModel.movedNotice("done", threads: threads, now: Self.now), "Closed. It is under Closed")
        // His own Acknowledge says nothing: the card just goes. Every other action still says where.
        XCTAssertFalse(OrgThreadModel.tellsWhereItWent(after: .acknowledge))
        XCTAssertTrue(OrgThreadModel.tellsWhereItWent(after: .reopen))
        for edit in [OrgThreadEdit.watch(true), .watchAt("2026-11-04T08:00:00Z"), .watchSeen] { XCTAssertFalse(OrgThreadModel.tellsWhereItWent(after: edit), "a watch moves no card") }
        XCTAssertTrue(OrgThreadModel.tellsWhereItWent(after: .snooze("")))
    }

    func testAPreviewCutAtAListMarkerEndsOnTheItemBefore() {
        // The reviewer's card: the answer's list was cut right after the second item's "-".
        let list = "- " + String(repeating: "a", count: 60) + "\n- " + String(repeating: "b", count: 60)
        let cut = OrgThreadModel.cutAtWord(list, max: 65)
        XCTAssertEqual(cut, "- " + String(repeating: "a", count: 60) + "\u{2026}")
        XCTAssertFalse(cut.contains("\n-"))
        XCTAssertEqual(OrgThreadModel.cutAtWord("1. one two\n2. three", max: 14), "1. one two\u{2026}")
        XCTAssertTrue(OrgThreadModel.isBareListMarker("  3) "))
        XCTAssertFalse(OrgThreadModel.isBareListMarker("- words"))
    }

    /// His Acknowledge sends a card to Acknowledged while the AI decides (server core/org/thread-known.ts):
    /// "AI is deciding where this goes."; placed, it is drawn where it went (`ackPlaced`) with one line
    /// saying where and why, and it leaves that once he writes again.
    func testAThreadHeAcknowledgedWaitsInAcknowledgedThenGoesWhereItWasPlaced() throws {
        let deciding = try t("d", state: "pending", messages: answeredOnce, extra: #","shown":false,"ackedAt":"2026-11-04T09:30:00Z""#)
        let known = try t("k", state: "pending", messages: answeredOnce, extra: #","shown":false,"ackedAt":"2026-11-04T09:30:00Z","ackPlaced":{"to":"working","by":"node","at":"2026-11-04T09:32:00Z","why":"the oven fix still runs"},"awaits":{"tasks":[{"id":"t-oven","title":"Fix the oven timer","what":"Swap the timer board"}],"replies":false,"letter":false}"#)
        let held = try t("h", state: "pending", messages: answeredOnce, extra: #","shown":false,"ackedAt":"2026-11-04T09:30:00Z","ackPlaced":{"to":"waiting","by":"walnut","at":"2026-11-04T09:40:00Z","why":"waits on \u201cPhone build\u201d"},"awaits":{"tasks":[{"id":"t-mac","title":"Phone build","waitingOn":"a Mac simulator","until":"2026-11-05T09:00:00Z"}],"replies":false,"letter":false}"#)
        // A placement from an earlier Acknowledge does not count: this one is deciding again.
        let again = try t("a", state: "pending", messages: answeredOnce, extra: #","shown":false,"ackedAt":"2026-11-04T10:30:00Z","ackPlaced":{"to":"waiting","by":"node","at":"2026-11-04T09:32:00Z"}"#)
        let busy = try t("busy", state: "pending", extra: #","shown":false"#)
        let s = OrgThreadModel.sections([deciding, known, held, again, busy], now: Self.now)
        XCTAssertEqual(Set(s.known.map(\.id)), ["d", "a"])
        XCTAssertEqual(s.working.map(\.id), ["k"])
        XCTAssertEqual(Set(s.waiting.map(\.id)), ["h", "busy"])
        XCTAssertEqual(OrgThreadModel.stateLabel(deciding, inView: false, now: Self.now), "Acknowledged")
        XCTAssertEqual(OrgThreadModel.stateLabel(known, inView: false, now: Self.now), "WIP")
        XCTAssertEqual(OrgThreadModel.stateLabel(held, inView: false, now: Self.now), "Snoozed")
        XCTAssertEqual(OrgThreadModel.ackCardLine(deciding), "AI is deciding where this goes.")
        XCTAssertEqual(OrgThreadModel.ackCardLine(known), "Moved to WIP: the oven fix still runs")
        XCTAssertEqual(OrgThreadModel.ackCardLine(held), "Moved to Snoozed by Walnut: waits on \u{201C}Phone build\u{201D}")
        XCTAssertNil(OrgThreadModel.ackCardLine(busy))
        XCTAssertEqual(known.awaits?.tasks?.first?.what, "Swap the timer board")
        XCTAssertEqual(held.awaits?.tasks?.first?.waitingOn, "a Mac simulator")
        XCTAssertEqual(OrgThreadModel.movedNotice("d", threads: [deciding], now: Self.now), "Moved to Acknowledged")
        XCTAssertEqual(OrgThreadModel.movedNotice("k", threads: [known], now: Self.now), "Moved to WIP")
        // Placed in Closed: the closed card says so.
        let shut = try t("c", state: "pending", messages: answeredOnce, extra: #","ackedAt":"2026-11-04T09:30:00Z","ackPlaced":{"to":"closed","by":"node","at":"2026-11-04T09:31:00Z","why":"the bread is baked"},"closed":{"how":"acked","at":"2026-11-04T09:31:00Z","by":"agent"}"#)
        XCTAssertEqual(OrgThreadModel.ackCardLine(shut), "Moved to Closed: the bread is baked")
        // He wrote after his ack: working again, not Known, no line.
        let wrote = try t("w", state: "pending", messages: #"[{"id":"m2","at":"2026-11-04T10:00:00Z","text":"and the grill?","via":"follow-up"}]"#, extra: #","shown":false,"ackedAt":"2026-11-04T09:30:00Z""#)
        XCTAssertFalse(OrgThreadModel.isKnown(wrote))
        XCTAssertNil(OrgThreadModel.ackCardLine(wrote))
    }

    // MARK: - The list and the header count agree (2026-11-06: "Threads 4" over an empty page)

    func testTheServersShownDecidesTheListWhenSent() throws {
        // The port alone would show an answered thread and hide a working one with nothing new;
        // the server judged over every thread (an answer shared with a closed one) says otherwise.
        let answered = try t("th-000001", state: "answered", extra: #","shown":false"#)
        let working = try t("th-000002", state: "working", extra: #","shown":true"#)
        let older = try t("th-000003", state: "needs")
        let s = OrgThreadModel.sections([answered, working, older], now: Self.now)
        XCTAssertEqual(Set(s.open.map(\.id)), ["th-000002", "th-000003"])
        XCTAssertEqual(s.waiting.map(\.id), ["th-000001"])
        XCTAssertTrue(s.snoozed.isEmpty)
    }

    func testAReplyCarriesTheServersCountAndCutAnswers() throws {
        let json = #"""
        {"threads":[{"id":"th-1a2b3c","title":"T","state":"answered","shown":true,
          "messages":[{"id":"tm-1","at":"2026-11-04T09:00:00Z","text":"q","answer":{"text":"long\u2026","at":"2026-11-04T09:01:00Z","clipped":true}}],
          "createdAt":"2026-11-04T09:00:00Z","updatedAt":"2026-11-04T09:01:00Z"}],
         "closed_count":151,"shown_count":4}
        """#
        let reply = try JSONDecoder().decode(OrgThreadsReply.self, from: Data(json.utf8))
        XCTAssertEqual(reply.shown_count, 4)
        XCTAssertEqual(reply.closed_count, 151)
        XCTAssertEqual(reply.threads.first?.shown, true)
        let answer = try XCTUnwrap(reply.threads.first?.messages.first?.answer)
        XCTAssertTrue(OrgThreadModel.answerText(answer).contains("the whole answer is in the chat"))
        let whole = OrgThreadMessage.Answer(text: "short", at: "x")
        XCTAssertEqual(OrgThreadModel.answerText(whole), "short")
        // A cut answer in it: opening its Conversation reads the thread whole.
        XCTAssertTrue(OrgThreadModel.hasCutAnswer(try XCTUnwrap(reply.threads.first)))
        XCTAssertFalse(OrgThreadModel.hasCutAnswer(try t("th-000009", messages: answeredOnce)))
    }

    func testAReadThatBroughtNoneOfTheCountedThreadsIsNotEmpty() {
        // The companion answered an empty list while the node's status counted four.
        XCTAssertEqual(OrgThreadModel.unreadCount(serverCount: nil, nodeCount: 4, read: 0), 4)
        // The server's own count of the same read wins: the last one was just acknowledged.
        XCTAssertNil(OrgThreadModel.unreadCount(serverCount: 0, nodeCount: 1, read: 0))
        XCTAssertEqual(OrgThreadModel.unreadCount(serverCount: 2, nodeCount: 0, read: 0), 2)
        XCTAssertNil(OrgThreadModel.unreadCount(serverCount: nil, nodeCount: 4, read: 3))
        XCTAssertNil(OrgThreadModel.unreadCount(serverCount: nil, nodeCount: nil, read: 0))
    }
    func testTheServersSharedMarkHoldsWhenTheOtherThreadIsNotInTheRead() throws {
        // The thread its reply is shared with is closed and not in this read: only the server can tell.
        let msg = #"[{"id":"m1","at":"2026-11-04T09:00:00Z","text":"q","shared":true,"answer":{"text":"One reply","at":"2026-11-04T09:05:00Z"}}]"#
        let alone = try t("th-000011", state: "working", messages: msg)
        XCTAssertTrue(OrgThreadModel.sharedAnswers([alone]).contains("m1"))
        let plain = try t("th-000012", state: "working", messages: answeredOnce)
        XCTAssertTrue(OrgThreadModel.sharedAnswers([plain]).isEmpty)
    }

    func testASnoozeThatRanOutSinceTheReadIsJudgedNow() throws {
        // The server said hidden while it was put aside; its date has passed since, so it shows.
        let woke = try t("th-000013", state: "answered",
                         extra: #","shown":false,"snoozed":{"until":"2026-11-04T11:00:00Z","at":"2026-11-04T08:00:00Z"}"#)
        XCTAssertTrue(OrgThreadModel.inView(woke, shared: [], now: Self.now))
        let still = try t("th-000014", state: "answered",
                          extra: #","shown":false,"snoozed":{"until":"2026-11-04T13:00:00Z","at":"2026-11-04T08:00:00Z"}"#)
        XCTAssertFalse(OrgThreadModel.inView(still, shared: [], now: Self.now))
        XCTAssertEqual(OrgThreadModel.sections([still], now: Self.now).snoozed.map(\.id), ["th-000014"])
    }
    // MARK: - The groups (server core/org/thread-groups.ts), in the user's own words

    /// The eight groups the server draws by, with the words the web shows: never To read, Known
    /// or a Done that means closed (`finished` is the done kind's own Done, OrgThreadDoneKind).
    func testTheGroupsAreTheServersEightInHisWords() {
        XCTAssertEqual(OrgThreadModel.Group.allCases.map(\.rawValue), ["needs", "read", "working", "waiting", "known", "finished", "done", "archived"])
        XCTAssertEqual(OrgThreadModel.Group.allCases.map(\.label), ["Needs you", "Done", "WIP", "Snoozed", "Acknowledged", "Done", "Closed", "Archived"])
    }

    /// The page's default, as the web's (FOR_HIM_GROUPS, FOLDED_GROUPS): Needs you and Done open,
    /// every other group folded to its name and count, in the server's order, each group in one
    /// place (since 2026-11-21: the Needs you group leads, Done follows, all other groups start
    /// collapsed).
    func testNeedsYouAndDoneAreOpenAndEveryOtherGroupIsFolded() throws {
        XCTAssertEqual(OrgThreadModel.openGroups, [.needs, .read])
        let folded = OrgThreadRevealModel.Fold.allCases.map(\.group)
        XCTAssertEqual(folded, [.working, .waiting, .known, .finished, .done, .archived])
        XCTAssertEqual(OrgThreadModel.openGroups + folded, OrgThreadModel.Group.allCases, "each group open or folded, once, in order")
        // The open cards go under their head: Needs you first, the rest under Done, each in its own order.
        let list = [
            try t("th-000041", state: "answered", updated: "2026-11-04T11:00:00Z", extra: #","changedAt":"2026-11-04T11:00:00Z""#),
            try t("th-000042", state: "needs", updated: "2026-11-04T10:30:00Z", extra: #","changedAt":"2026-11-04T10:30:00Z""#),
            try t("th-000043", state: "answered", updated: "2026-11-04T10:00:00Z", messages: answeredOnce, extra: #","changedAt":"2026-11-04T10:00:00Z""#),
            try t("th-000044", state: "needs", updated: "2026-11-04T09:30:00Z", extra: #","changedAt":"2026-11-04T09:30:00Z""#),
        ]
        let s = OrgThreadModel.sections(list, now: Self.now), open = s.open
        XCTAssertEqual(OrgThreadModel.openCards(.needs, in: s, now: Self.now).map(\.id), ["th-000042", "th-000044"])
        XCTAssertEqual(OrgThreadModel.openCards(.read, in: s, now: Self.now).map(\.id),
                       open.map(\.id).filter { !["th-000042", "th-000044"].contains($0) })
        for g in folded { XCTAssertTrue(OrgThreadModel.openCards(g, in: s, now: Self.now).isEmpty, "\(g): folded, no open card") }
        // With the finished kind's own group: one group for the user, newest first, a decision and a read
        // side by side, so a card keeps its place when it goes from one to the other.
        let one = OrgThreadModel.sections(list, now: Self.now, doneKinds: .init(counts: true, group: true))
        XCTAssertEqual(OrgThreadModel.openCards(.needs, in: one, now: Self.now).map(\.id), ["th-000041", "th-000042", "th-000043", "th-000044"])
        for g in OrgThreadModel.Group.allCases where g != .needs { XCTAssertTrue(OrgThreadModel.openCards(g, in: one, now: Self.now).isEmpty, "\(g)") }
    }

    /// Every shape of thread is in exactly one group, and its card reads that group's word where the
    /// group is its whole state (a result, a close, one held since the user's Acknowledge).
    func testEveryThreadShapeIsInOneGroup() throws {
        let closedNow = #","closed":{"how":"acked","at":"2026-11-04T11:00:00Z","by":"human"}"#
        let closedOld = #","closed":{"how":"dropped","at":"2026-11-02T11:00:00Z","by":"human"}"#
        let snooze = #","snoozed":{"until":"2026-11-06T09:00:00Z","at":"2026-11-04T11:00:00Z"}"#
        let cases: [(OrgThread, Bool, OrgThreadModel.Group)] = [
            (try t("a", state: "needs"), true, .needs),
            (try t("b", state: "answered"), true, .read),
            (try t("c", state: "answered"), false, .waiting),
            (try t("d", state: "new"), false, .working),
            (try t("e", state: "working"), false, .working),
            (try t("f", state: "pending"), false, .waiting),
            (try t("g", state: "needs", extra: snooze), false, .waiting),
            (try t("h", state: "answered", extra: closedNow), false, .done),
            (try t("i", state: "answered", extra: closedOld), false, .archived),
            (try t("j", state: "pending", extra: #","ackedAt":"2026-11-04T09:30:00Z","ackPlaced":{"to":"working","by":"node","at":"2026-11-04T09:31:00Z"}"#), false, .working),
            (try t("k", state: "pending", extra: #","ackedAt":"2026-11-04T09:30:00Z","ackPlaced":{"to":"waiting","by":"walnut","at":"2026-11-04T09:40:00Z"}"#), false, .waiting),
            (try t("l", state: "pending", extra: #","ackedAt":"2026-11-04T09:30:00Z""#), false, .known),
        ]
        for (th, inView, want) in cases {
            XCTAssertEqual(OrgThreadModel.group(th, inView: inView, now: Self.now), want, th.id)
        }
        XCTAssertEqual(OrgThreadModel.stateLabel(cases[1].0, inView: true, now: Self.now), "Done")
        XCTAssertEqual(OrgThreadModel.stateLabel(cases[7].0, inView: false, now: Self.now), "Closed")
        XCTAssertEqual(OrgThreadModel.stateLabel(cases[8].0, inView: false, now: Self.now), "Archived")
        let s = OrgThreadModel.sections(cases.map(\.0), now: Self.now)
        XCTAssertEqual(s.closed.map(\.id), ["h"])
        XCTAssertEqual(s.archived.map(\.id), ["i"])
    }

    /// The server's `group` is taken as it is (2026-12-24: one rule there for the group and the word); his own act
    /// drops it, so an Acknowledge or a close reads at once, and one it did not send is the phone's own reading.
    func testTheServersGroupIsTakenAsItIs() throws {
        let g = { (s: String) in #","group":"\#(s)""# }
        let cases: [(OrgThread, OrgThreadModel.Group)] = [
            (try t("a", state: "pending", extra: g("working")), .working),
            (try t("b", state: "working", extra: g("waiting")), .waiting),
            (try t("c", state: "answered", extra: g("working")), .working),
            (try t("d", state: "pending"), .waiting),
            (try t("e", state: "needs", extra: g("waiting")), .waiting),
            (try t("e2", state: "needs", extra: g("read")), .read),
            (try t("e3", state: "answered", extra: g("waiting")), .waiting),
            (try t("f", state: "pending", extra: #","ackedAt":"2026-11-04T09:30:00Z""# + g("working")), .working),
            (try t("g", state: "pending", extra: g("finished")), .finished),
            (try t("h", state: "pending", extra: g("bogus")), .waiting),
        ]
        for (th, want) in cases {
            XCTAssertEqual(OrgThreadModel.group(th, inView: false, now: Self.now), want, th.id)
        }
        // A shown thread the server draws in Waiting (his reply on its way to a task below) folds
        // under Waiting, never under Done; a snooze that ran out reads the phone's own rule.
        let below = try t("k", state: "needs", extra: #","shown":true,"owner":{"task_id":"t1"}"# + g("waiting"))
        let ran = try t("l", state: "needs", extra: #","shown":true,"snoozed":{"until":"2026-11-04T11:00:00Z","at":"2026-11-04T09:00:00Z"}"# + g("waiting"))
        let s = OrgThreadModel.sections([below, ran], now: Self.now)
        XCTAssertEqual(s.waiting.map(\.id), ["k"])
        XCTAssertEqual(OrgThreadModel.openCards(.needs, in: s, now: Self.now).map(\.id), ["l"])
        XCTAssertTrue(OrgThreadModel.openCards(.read, in: s, now: Self.now).isEmpty)
        // A finished result is drawn inside Done; his own move drops the server's word at once.
        let finished = try t("i", state: "answered", extra: #","shown":false,"group":"finished""#)
        XCTAssertTrue(OrgThreadModel.inView(finished, shared: [], now: Self.now))
        XCTAssertFalse(OrgThreadModel.inView(OrgThreadModel.afterHisFollowUp(finished), shared: [], now: Self.now))
        let waitingWord = try t("j", state: "pending", extra: g("working"))
        XCTAssertNil(OrgThreadModel.optimistic(waitingWord, .edit(.snooze("2026-11-05T09:00:00Z")), now: Self.now).group)
        XCTAssertEqual(OrgThreadModel.optimistic(waitingWord, .edit(.watch(true)), now: Self.now).group, "working")
    }

    /// A read of a real node's threads (saved outside the repo, never committed: it is the user's
    /// data), when one is given: every folded thread the phone draws sits in the group the server
    /// drew it in. Skipped without one (TEST_RUNNER_WALNUT_LIVE_THREADS=<path to the JSON>).
    func testALiveReadFoldsEveryThreadWhereTheServerDrewIt() throws {
        guard let path = ProcessInfo.processInfo.environment["WALNUT_LIVE_THREADS"] else {
            throw XCTSkip("no live read given")
        }
        let reply = try JSONDecoder().decode(OrgThreadsReply.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        let now = Date()
        let s = OrgThreadModel.sections(reply.threads, now: now)
        var checked = 0
        // His open cards: Needs you, and Done (where the web draws a finished one too).
        for t in s.open {
            guard let server = t.group else { continue }
            checked += 1
            let phone = OrgThreadModel.group(t, inView: true, now: now)
            XCTAssertEqual(phone == .needs ? "needs" : "read", server == "finished" ? "read" : server,
                           "\(t.id) (\(t.state)) the phone draws it open as \(phone), the server drew \(server)")
        }
        for (list, want) in [(s.working, "working"), (s.waiting, "waiting"), (s.known, "known")] {
            for t in list {
                guard let server = t.group else { continue }
                checked += 1
                XCTAssertEqual(server, want, "\(t.id) (\(t.state)) the phone folds under \(want), the server drew \(server)")
            }
        }
        print("live read: \(reply.threads.count) threads, \(checked) folded ones checked against the server's group")
        XCTAssertGreaterThan(reply.threads.count, 0)
    }

    /// A busy list is read often and is mostly unchanged, so a read names the digest it holds and skips the full body.
    @MainActor func testAListReadNamesWhatItHoldsAndTakesUnchangedForIt() async throws {
        let whole = #"{"digest":"12.ab","threads":[{"id":"th-1","title":"T","state":"answered","messages":[],"createdAt":"2026-12-25T09:00:00Z","updatedAt":"2026-12-25T09:00:00Z"}],"closed_count":2}"#
        var asked: [String] = []
        func read(_ path: String, _ json: String) async throws -> OrgThreadsReply {
            try await OrgThreadsKnown.read(path) { asked.append($0); return try JSONDecoder().decode(OrgThreadsKnown.self, from: Data(json.utf8)) }
        }
        let first = try await read("/tasks/known-t/threads?open=1", whole)
        XCTAssertEqual(first.threads.map(\.id), ["th-1"])
        let again = try await read("/tasks/known-t/threads?open=1", #"{"unchanged":true,"digest":"12.ab"}"#)
        XCTAssertEqual(again.threads, first.threads)
        XCTAssertEqual(again.closed_count, 2)
        XCTAssertEqual(asked, ["/tasks/known-t/threads?open=1&known=&delta=1&each=1", "/tasks/known-t/threads?open=1&known=12.ab&delta=1&each=1"])
        // An older server knows no digest: its answer is taken whole, and nothing is held against the next.
        _ = try await read("/tasks/known-t/threads?open=1", #"{"threads":[]}"#)
        _ = try await read("/tasks/known-t/threads?open=1", #"{"threads":[]}"#)
        XCTAssertEqual(asked.last, "/tasks/known-t/threads?open=1&known=&delta=1&each=1")
    }

    /// One thread of a busy list moved: that one comes back, the rest is the list held (server threads-delta-answer.ts).
    @MainActor func testAListReadTakesOnlyWhatChanged() async throws {
        func row(_ id: String, _ title: String, read: String = "") -> String {
            #"{"id":"\#(id)","title":"\#(title)","state":"answered","messages":[],"createdAt":"2026-12-25T09:00:00Z","updatedAt":"2026-12-25T09:00:00Z"\#(read)}"#
        }
        let count = #","cards_read":{"s":1}"#
        var asked: [String] = []
        func read(_ answers: String...) async throws -> OrgThreadsReply {
            var left = answers
            return try await OrgThreadsKnown.read("/tasks/delta-t/threads?open=1") {
                asked.append($0); return try JSONDecoder().decode(OrgThreadsKnown.self, from: Data(left.removeFirst().utf8))
            }
        }
        _ = try await read(#"{"digest":"d1","threads":[\#(row("a", "A", read: count)),\#(row("b", "B", read: count)),\#(row("c", "C"))],"closed_count":2,"shown_count":3}"#)
        let next = try await read(#"{"digest":"d2","base":"d1","order":["b","a","n"],"threads":[\#(row("b", "B2", read: count)),\#(row("n", "N"))],"each":{"cards_read":{"s":2}},"closed_count":3,"shown_count":3}"#)
        XCTAssertEqual(next.threads.map(\.title), ["B2", "A", "N"], "the changed one, the held one, the new one, in the server's order")
        XCTAssertEqual(next.threads.map(\.cards_read), [["s": 2], ["s": 2], nil])
        XCTAssertEqual(next.closed_count, 3)
        let same = try await read(#"{"unchanged":true,"digest":"d2"}"#)
        XCTAssertEqual(same.threads, next.threads)
        // Built on another list, or holding a fact this app does not know: read whole, never guessed.
        asked = []
        let whole = try await read(#"{"digest":"d9","base":"d8","order":["a"],"threads":[]}"#, #"{"digest":"d9","threads":[\#(row("a", "A9"))]}"#)
        XCTAssertEqual(whole.threads.map(\.title), ["A9"])
        XCTAssertEqual(asked.map { $0.contains("known=&") }, [false, true])
        let other = try await read(#"{"digest":"e2","base":"d9","order":["a"],"threads":[],"each":{"new_fact":{}}}"#, #"{"digest":"e2","threads":[\#(row("a", "A10"))]}"#)
        XCTAssertEqual(other.threads.map(\.title), ["A10"])
    }

    /// A list read carries clipped words; they must not replace words already read whole, or each list read costs another card read.
    @MainActor func testWordsReadWholeOnceStayWholeOverEveryLaterListRead() async throws {
        let long = String(repeating: "word ", count: 90)
        func t(_ answer: OrgThreadMessage.Answer, state: String = "answered") -> OrgThread {
            OrgThread(id: "th-w", title: "T", state: state, messages: [.init(id: "tm-1", at: "2026-12-25T09:00:00Z", text: "q", answer: answer)],
                      createdAt: "2026-12-25T09:00:00Z", updatedAt: "2026-12-25T09:00:00Z")
        }
        let at = "2026-12-25T09:01:00Z"
        let cut = OrgThreadMessage.Answer(text: String(long.prefix(120)) + "\u{2026}", at: at, clipped: true)
        let list = Box([t(cut)])
        let store = OrgThreadsStore(taskId: "task-whole", cache: nil, read: { OrgThreadsRead(threads: list.value, shownCount: 1) })
        var wholeReads = 0
        store.readOne = { _, _ in wholeReads += 1; return t(.init(text: long, at: at)) }
        await store.load()
        XCTAssertEqual(store.threads?.first.map(OrgThreadModel.hasCutAnswer), true)
        await store.loadWhole("th-w")
        XCTAssertEqual(store.threads?.first?.messages[0].answer?.text, long)
        list.value = [t(cut, state: "working")]
        await store.load()
        XCTAssertEqual(store.threads?.first?.state, "working", "the row is the list's")
        XCTAssertEqual(store.threads?.first?.messages[0].answer?.text, long, "and its words stay whole")
        XCTAssertEqual(wholeReads, 1)
        await store.loadWhole("th-w")
        XCTAssertEqual(wholeReads, 1, "nothing written on it since: not read again")
        // Another answer in its place, also one filed at the same time with the same opening: its own words, cut, till they are read.
        for next in [OrgThreadMessage.Answer(text: "Another one, cut\u{2026}", at: "2026-12-25T10:00:00Z", clipped: true),
                     .init(text: cut.text, at: at, clipped: true, filedAt: "2026-12-25T10:00:00Z")] {
            list.value = [t(next)]
            await store.load()
            XCTAssertEqual(store.threads?.first.map(OrgThreadModel.hasCutAnswer), true)
        }
    }

    /// The list carries a summary's first 2,000 characters: one corrected past them has the same head and another time.
    func testASummaryCorrectedPastItsHeadIsReadAgain() {
        func t(_ replyAt: String, whole: String?) -> OrgThread {
            var x = OrgThread(id: "th-s", title: "T", state: "answered", messages: [], createdAt: "2026-12-25T09:00:00Z", updatedAt: replyAt)
            x.reply = "Head\u{2026}"; x.replyWhole = whole; x.replyAt = replyAt
            return x
        }
        let read = t("2026-12-25T09:01:00Z", whole: "Head and the old end")
        XCTAssertEqual(t("2026-12-25T09:01:00Z", whole: nil).filled(from: read).replyWhole, "Head and the old end")
        XCTAssertNil(t("2026-12-25T09:30:00Z", whole: nil).filled(from: read).replyWhole)
        // An answer the server itself keeps only the start of: all it has, still marked.
        func m(_ a: OrgThreadMessage.Answer) -> OrgThread {
            OrgThread(id: "th-s", title: "T", state: "answered", messages: [.init(id: "tm-1", at: "2026-12-25T09:00:00Z", text: "q", answer: a)],
                      createdAt: "2026-12-25T09:00:00Z", updatedAt: "2026-12-25T09:00:00Z")
        }
        let got = m(.init(text: "Start\u{2026}", at: "x", clipped: true)).filled(from: m(.init(text: "Start and more", at: "x", clipped: true)))
        XCTAssertEqual(got.messages[0].answer?.text, "Start and more")
        XCTAssertEqual(got.messages[0].answer?.clipped, true)
    }

    /// A node at work tells of a change every few hundred ms: its list is read at once, then no more often than every 2 s.
    @MainActor func testABurstOfChangesIsAFewReads() async throws {
        let reads = Box(0)
        let refetch = CoalescedRefetch(delay: .milliseconds(20), spacing: .milliseconds(400)) { reads.value += 1 }
        let began = ContinuousClock.now
        while began.duration(to: .now) < .milliseconds(900) { refetch.ask(); try await Task.sleep(for: .milliseconds(15)) }
        XCTAssertGreaterThanOrEqual(reads.value, 1)
        XCTAssertLessThanOrEqual(reads.value, 4, "one at once, then one each 400 ms")
        // A read he starts himself brings what the asks before it wanted.
        refetch.ask()
        refetch.readBegins()
        XCTAssertFalse(refetch.isScheduled)
    }

    private final class Box<T>: @unchecked Sendable { var value: T; init(_ v: T) { value = v } }
}
