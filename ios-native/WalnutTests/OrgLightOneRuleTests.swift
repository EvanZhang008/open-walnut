import XCTest
@testable import Walnut

/// What the lighter Threads page, the Card view and the chat's cards decide the same way (`threads_light_card`): what a press and his
/// words read, what they are written for, which box stays his, and what folds.
@MainActor
final class OrgLightOneRuleTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-01-01T10:00:00.000Z")!
    private let first = "rp-000000000003", late = "rp-000000000004", draft = "one-rule-draft"

    override func setUp() async throws { clears() }
    override func tearDown() async throws { clears() }
    private func clears() {
        OrgHadOnScreen.shared.eraseAll()
        KeptWrites.eraseAll()
        ComposerDrafts.shared.clear(draft)
        OrgThreadFollowUpDraft.setLock(nil, card: draft)
    }

    /// Two answers to one message of his, in one Request.
    private func thread(title: String = "The workshop") throws -> OrgThread {
        func reply(_ id: String, _ name: String, _ at: String, _ text: String) -> String {
            #"{"id":"\#(id)","name":"\#(name)","at":"2026-01-01T\#(at):00.000Z","filedAt":"2026-01-01T\#(at):00.000Z","text":"\#(text)","kind":"update","from":"summary"}"#
        }
        return try JSONDecoder().decode(OrgThread.self, from: Data(#"""
        {"id":"th-1","title":"\#(title)","state":"answered","createdAt":"2026-01-01T09:00:00.000Z","updatedAt":"2026-01-01T09:36:00.000Z","drawn_to":"2026-01-01T09:36:00.000Z",
         "messages":[{"id":"tm-aaaa01","at":"2026-01-01T09:00:00.000Z","text":"Which list holds more?","via":"chat","req":1,"replies":[
           \#(reply(first, "A1", "09:10", "The first one.")),\#(reply(late, "A2", "09:20", "With a third column, both do."))]}],
         "status5":{"thread":"read","boxes":{},"messages":{"\#(first)":"read","\#(late)":"read"}}}
        """#.utf8))
    }
    private func box(_ id: String, _ t: OrgThread) throws -> OrgThreadBoxes.Box {
        try XCTUnwrap(OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now, byReply: true).open.first { $0.named?.id == id })
    }

    // MARK: - What is read

    func testHisWordsReadOnlyAnAnswerHeHadToItsEnd() throws {
        let t = try thread(), judge = OrgHadOnScreen.shared, had = try box(first, t), not = try box(late, t)
        XCTAssertTrue(judge.reads(not, on: t.id), "no card of it marks its answers: it cannot be told")
        judge.draws(t.id)
        judge.saw(try XCTUnwrap(.init(had, on: t.id)))
        XCTAssertTrue(judge.reads(had, on: t.id))
        XCTAssertFalse(judge.reads(not, on: t.id))

        XCTAssertNotNil(judge.ref(had, on: t.id, waits: true).seen)
        let ref = judge.ref(not, on: t.id, waits: true)
        XCTAssertEqual(ref.re, "tm-aaaa01", "his words lost their place")
        XCTAssertEqual(ref.reply, "A0", "the server reads the reply a send names")
        XCTAssertNil(ref.at)
        XCTAssertNil(ref.seen)
        XCTAssertEqual(judge.names(judge.ref(had, on: t.id, waits: true), not, on: t.id, waits: true, card: "2026-01-01T09:21:00.000Z"),
                       .unread("tm-aaaa01", card: "2026-01-01T09:21:00.000Z"), "the chat says which card he wrote on")
    }

    /// An answer's own Acknowledge needs no sight of its end, and in the Card view one press always reads something.
    func testAnAcknowledgeTakesTheFirstPress() throws {
        let t = try thread(), judge = OrgHadOnScreen.shared
        judge.draws(t.id)
        let rows = try [first, late].map { id in
            let b = try box(id, t)
            return OrgLightCard.Row(box: b, state: .reads(try XCTUnwrap(b.ack)), titled: OrgThreadRequestTitle.of(b), name: "x")
        }
        func seen(_ rows: [OrgLightCard.Row], beside: Bool = false) -> [String] { judge.seen(of: .init(id: "p", thread: t, rows: rows, name: "x"), beside: beside).map(\.id) }
        XCTAssertFalse(judge.reads(rows[1].box, on: t.id))
        XCTAssertEqual(seen([rows[1]]), [rows[1].box.ack?.id])
        XCTAssertEqual(OrgThreadBoxes.ackEdit(rows[1].box), .ackAnswers([try XCTUnwrap(rows[1].box.ack)]))
        XCTAssertEqual(seen(rows), [rows[0].box.ack?.id], "a press that reads nothing")
        XCTAssertEqual(seen(rows, beside: true), [], "the press on a question read one beside it that he has not had")
        XCTAssertEqual(seen([rows[1]], beside: true), [])
        judge.saw(try XCTUnwrap(.init(rows[1].box, on: t.id)))
        XCTAssertEqual(seen(rows), [rows[1].box.ack?.id], "it reads one he has not had beside one he has")
        XCTAssertEqual(seen(rows, beside: true), [rows[1].box.ack?.id])
    }

    func testWordsToTheWholeThreadNameNoMessageOfIt() {
        XCTAssertEqual(OrgThreadBoxes.Ref.wholeThread, .init(re: "tm-000000000000", at: nil))
        XCTAssertNil(OrgThreadBoxes.Ref.wholeThread.seen)
    }

    // MARK: - What his words are for

    private func writing(_ what: OrgLightWriting.What, asked: String? = nil) -> OrgLightWriting {
        .init(what: what, card: "th-1", box: "tm-aaaa01", reply: "tm-aaaa01\nA1", asked: asked, names: asked.map { _ in OrgThreadAsked(id: "ask-1") }, draftKey: draft)
    }

    func testASavedDraftKeepsWhatItWasWrittenFor() {
        let drafts = ComposerDrafts.shared, w = writing(.answer, asked: "First or last?"), lock = OrgKeysBelow.decisionLock("First or last?")
        w.keep(lock)
        XCTAssertNil(OrgLightWriting.kept(draft), "nothing is written yet")
        drafts.setDraft("First, with a third", key: draft)
        XCTAssertEqual(OrgLightWriting.kept(draft), w)
        XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: draft), lock)
        // Words of another field came in here, with their own word for what they are for.
        OrgThreadFollowUpDraft.setLock("tm-other", card: draft)
        XCTAssertNil(OrgLightWriting.kept(draft))
        writing(.reply).keep("tm-aaaa01")
        XCTAssertEqual(OrgLightWriting.kept(draft)?.what, .reply)
    }

    // MARK: - Which box is his

    func testTheBoxHeIsInStays() throws {
        func row(_ id: String, _ own: Bool) throws -> OrgLightCard.Row {
            let b = OrgThreadBoxes.Box(key: id, kind: .answer, messages: [], text: "The first one.", at: "2026-01-01T09:10:00.000Z")
            return .init(box: b, state: .plain, titled: OrgThreadRequestTitle.of(b), name: id, own: own)
        }
        func at(_ rows: [OrgLightCard.Row], used: (String, Bool)? = nil, words: Set<String> = []) -> String? {
            OrgLightCard.Request(id: "rq-1", name: "x", rows: rows).box(used: { used?.0 == $0 && used?.1 == $1 }, holds: words.contains)?.box.key
        }
        let a = try row("a", false), b = try row("b", false), asks = try row("q", true)
        XCTAssertEqual(at([a, b]), "a")
        XCTAssertEqual(at([a, b], words: ["b"]), "b")
        XCTAssertEqual(at([a, b], used: ("a", false), words: ["b"]), "a", "words elsewhere took the box he is in")
        XCTAssertNil(at([a, asks]), "the question's last row is the box")
        XCTAssertEqual(at([a, asks], used: ("a", false)), "a", "a question that came took the box he is in")
        XCTAssertEqual(at([try row("a", true)], used: ("a", false)), "a", "its own answer came as a question")
        XCTAssertNil(at([a, try row("q", false)], used: ("q", true)), "he is in the question's row still, though it is over")
    }

    func testARequestKeepsItsPlaceWhateverComesIntoIt() {
        func row(_ id: String) -> OrgLightCard.Row {
            let b = OrgThreadBoxes.Box(key: id, kind: .answer, messages: [], text: "The first one.", at: "2026-01-01T09:10:00.000Z")
            return .init(box: b, state: .plain, titled: OrgThreadRequestTitle.of(b), name: id)
        }
        func card(_ all: [(id: String, rows: [String])], after was: OrgLightCard = .init()) -> OrgLightCard {
            var c = OrgLightCard(requests: all.map { .init(id: $0.id, name: "x", rows: $0.rows.map(row)) })
            c.keepsPlaces(of: was)
            return c
        }
        let first = card([("rq-1", ["b"])])
        XCTAssertEqual(card([("rq-1", ["a", "b"])], after: first).requests[0].writeKey, first.requests[0].writeKey, "one from before came in")
        XCTAssertEqual(OrgLightCard.Request(id: "rq-1", name: "x", rows: [row("a")]).place, "rq-1")
        // The server names it later, and it stands where it stood from then on.
        let sent = card([("rq-1", ["b"]), ("mine", ["mine"])]), named = card([("rq-1", ["b"]), ("rq-2", ["mine", "c"])], after: sent)
        XCTAssertEqual(named.requests.map(\.id), ["rq-1", "rq-2"])
        XCTAssertEqual(named.requests.map(\.place), ["rq-1", "mine"])
        XCTAssertEqual(card([("rq-1", ["b"]), ("rq-2", ["a", "mine"])], after: named).requests.map(\.place), ["rq-1", "mine"])
        // Another that came is a place of its own.
        XCTAssertEqual(card([("rq-1", ["b"]), ("rq-3", ["d"])], after: first).requests.map(\.place), ["rq-1", "rq-3"])
    }

    func testARequestWhoseBoxIsInUseNeverFolds() {
        let b = OrgThreadBoxes.Box(key: "a", kind: .answer, messages: [], text: "The first one.", at: "2026-01-01T09:10:00.000Z"), his = OrgListVisit.Card()
        let q = OrgLightCard.Request(id: "rq-1", name: "x", rows: [.init(box: b, state: .plain, titled: OrgThreadRequestTitle.of(b), name: "x")])
        XCTAssertFalse(q.inUse(his, holds: { _ in false }))
        XCTAssertTrue(q.inUse(his, holds: { $0 == "a" }), "it holds words of his")
        for own in [true, false] {
            his.set([OrgLightCard.usedKey("a", own: own)], open: true)
            XCTAssertTrue(q.inUse(his, holds: { _ in false }))
            his.set([OrgLightCard.usedKey("a", own: own)], open: false)
        }
        // The chat's card: its box can be in another row than its keys.
        XCTAssertTrue(TimelineCardFold.inUse("c", open: "c", holds: false))
        XCTAssertTrue(TimelineCardFold.inUse("c", open: nil, holds: true))
        XCTAssertFalse(TimelineCardFold.inUse("c", open: "d", holds: false))
    }

    /// Words he left under a question go where that question stands, with what they are for, and never under the next one.
    func testWordsLeftUnderAQuestionFollowIt() throws {
        let t = try thread(), drafts = ComposerDrafts.shared, card = "one-rule-card", from = OrgThreadFollowUpDraft.boxKey(card: card, box: OrgThreadBoxes.decisionKey)
        let other = OrgThreadFollowUpDraft.boxKey(card: card, box: "tm-aaaa01"), lock = OrgKeysBelow.decisionLock("First or last?")
        func clears() { for key in [card, from, other] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) } }
        defer { clears() }
        func row(_ key: String, _ question: String) -> OrgLightCard.Row {
            let b = OrgThreadBoxes.Box(key: key, kind: key == OrgThreadBoxes.decisionKey ? .decision : .answer, messages: [], text: question, at: "2026-01-01T09:10:00.000Z")
            return .init(box: b, state: .decides, decision: .init(options: [], question: question), titled: OrgThreadRequestTitle.of(b), name: "x")
        }
        for (rows, to) in [([row(OrgThreadBoxes.decisionKey, "First or last?")], from), ([row("tm-aaaa01", "First or last?"), row(OrgThreadBoxes.decisionKey, "Which names?")], other),
                           ([row(OrgThreadBoxes.decisionKey, "Which names?")], card)] {
            clears()
            drafts.setDraft("First, with a third", key: from)
            OrgLightWriting(what: .answer, card: t.id, box: OrgThreadBoxes.decisionKey, reply: "as it was", asked: "First or last?", names: .init(id: "ask-1"), draftKey: from).keep(lock)
            OrgThreadFollowUpDraft.follows(.init(requests: [.init(id: "rq-1", name: "x", rows: rows)]), on: t, card: card)
            XCTAssertEqual([from, other, card].filter(drafts.holds), [to])
            let w = OrgLightWriting.kept(to)
            XCTAssertEqual(w?.asked, "First or last?", to)
            XCTAssertEqual(w?.names?.id, "ask-1")
            XCTAssertEqual(w?.draftKey, to)
            XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: to), lock)
        }
    }

    // MARK: - A press taken back while its pictures are made ready

    func testWordsTakenBackInTimeNeverCountAsGone() async {
        let acks = OrgDecisionAcks()
        func press(_ key: String, _ ready: AsyncStream<Void>) -> Bool {
            acks.press(key, .init(on: nil, words: { _ in nil }, send: { _ in }, made: {
                for await _ in ready { break }
                return .init(words: .init(sessionId: "s", messageId: "m-\(key)", text: "First"))
            }))
        }
        let (one, ends) = AsyncStream.makeStream(of: Void.self)
        XCTAssertTrue(press("one", one))
        async let went = acks.made("one")
        await Task.yield()
        XCTAssertTrue(acks.undo("one"))
        ends.yield()
        let gone = await went
        XCTAssertFalse(gone, "the box lets go of words that never went")

        let (two, comes) = AsyncStream.makeStream(of: Void.self)
        XCTAssertTrue(press("two", two))
        comes.yield()
        let kept = await acks.made("two")
        XCTAssertTrue(kept)
        acks.undo("two")
        XCTAssertEqual(KeptWrites.all(), [])

        // His Undo comes once they are kept, and before whoever waits for that goes on.
        XCTAssertTrue(acks.press("three", .init(on: nil, words: { _ in nil }, send: { _ in }, made: { .init(words: .init(sessionId: "s", messageId: "m-three", text: "First")) },
                                                kept: { _ in Task { @MainActor in acks.undo("three") } })))
        let late = await acks.made("three")
        XCTAssertNil(acks.stages["three"])
        XCTAssertFalse(late, "the box lets go of words that came back to it")
    }

    // MARK: - The chat's cards

    private func facts(_ t: OrgThread) throws -> ChatCardFact {
        try XCTUnwrap(ChatCardsModel.facts([t.id], in: [t], byReply: true, now: Self.now, sent: [:])[t.id])
    }

    func testASecondAnswerSaysWhatItAnswers() throws {
        let f = try facts(try thread())
        XCTAssertEqual(f.answers.filter { $0.reply == first || $0.reply == late }.map { $0.asked.map(\.id) }, [["tm-aaaa01"], ["tm-aaaa01"]])
    }

    func testWhatTheServerHasAsUnreadNeverFolds() throws {
        var t = try thread()
        var a = try XCTUnwrap(try facts(t).answers.first { $0.reply == first })
        XCTAssertTrue(a.unread)
        a.acknowledged = true
        XCTAssertTrue(a.ends, "its minute runs from his press")
        XCTAssertFalse(a.folds)
        // An older server names no status, and keeps the answer on his message.
        var older = t
        older.status5 = nil
        older.messages[0].answer = .init(text: "With a third column, both do.", at: "2026-01-01T09:20:00.000Z")
        var waits = try XCTUnwrap(try facts(older).answers.first { $0.ackAt != nil })
        XCTAssertTrue(waits.unread)
        waits.acknowledged = true
        XCTAssertFalse(waits.folds)
        t.status5?.messages?[first] = "acknowledged"
        let read = try XCTUnwrap(try facts(t).answers.first { $0.reply == first })
        XCTAssertTrue(read.folds)
    }

    /// As one goes the rows come closer together: the next is looked at on the screen as it is then.
    func testOneFoldsAtATime() {
        let now = Date(), due = [("a", "1"), ("b", "2"), ("c", "3")].map { key, row in TimelineCardFold.Due(key: key, at: now.addingTimeInterval(-1), rows: [row], card: "card-\(key)") }
        XCTAssertEqual(TimelineCardFold.next(due, now: now, shown: [], writes: { _ in false }), "a")
        XCTAssertEqual(TimelineCardFold.next(due, now: now, shown: ["1"], writes: { _ in false }), "b", "it stands on the screen")
        XCTAssertEqual(TimelineCardFold.next(due, now: now, shown: ["1"], writes: { $0 == "card-b" }), "c", "he writes on it")
        XCTAssertNil(TimelineCardFold.next(due, now: now.addingTimeInterval(-5), shown: [], writes: { _ in false }))
    }

    func testTwoMessagesOfTheSameWordsAreTold() {
        func row(_ at: String, sent: String? = nil) -> ChatMessage {
            var m = ChatMessage(id: "u1", role: "user", text: "ok", createdAt: at, kind: nil)
            m.thread = ReplyThread(id: "th-1", title: "The workshop")
            m.walnutMessageId = sent
            return m
        }
        func said(_ key: String) -> ChatCardFact.Said { .init(id: "tm-1", key: key, words: "ok", at: "2026-01-01T09:00:00.000Z") }
        XCTAssertTrue(said("send-1").isSame(as: row("2026-01-01T09:30:00.000Z", sent: "send-1"), on: "th-1"))
        XCTAssertFalse(said("send-1").isSame(as: row("2026-01-01T09:00:00.000Z", sent: "send-2"), on: "th-1"), "another send of the same words")
        var posted = row("2026-01-01T09:00:00.000Z")
        posted.messageId = "send-2"
        XCTAssertFalse(said("send-1").isSame(as: posted, on: "th-1"), "its row names its send in another field")
        XCTAssertTrue(said("").isSame(as: row("2026-01-01T09:00:20.000Z", sent: "send-2"), on: "th-1"), "older data has no send to go by")
        XCTAssertFalse(said("").isSame(as: row("2026-01-01T09:20:00.000Z", sent: "send-2"), on: "th-1"), "the same words later")
    }

    /// At the largest letters each key has its own line, in the height as in the drawing.
    func testTheKeysStandUnderEachOtherWhereTheLettersLeaveNoRoom() {
        let small = UIFont.systemFont(ofSize: 15), large = UIFont.systemFont(ofSize: 49)
        XCTAssertEqual(OrgLightKeysFit.lines(room: 320, font: small, ring: 11), 1)
        XCTAssertEqual(OrgLightKeysFit.lines(room: 320, font: large, ring: 30), 2)
        let one = TimelineCardLook.lightHeight(.init(keys: true, lines: 1)), two = TimelineCardLook.lightHeight(.init(keys: true, lines: 2))
        XCTAssertEqual(two - one, TimelineCardLook.keyLine())
    }
}
