import XCTest
@testable import Walnut

/// A thread card as a stack of boxes on the phone (experiment threads_card_boxes): one box per
/// follow-up, each answer once with its own Acknowledge, what was read behind Earlier
/// (`OrgThreadBoxes`).
final class OrgThreadBoxesTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-05T21:00:00Z")!

    private func thread(state: String = "answered", messages: String, extra: String = "") throws -> OrgThread {
        let json = #"{"id":"th-1","title":"T","state":"\#(state)","messages":\#(messages),"createdAt":"2026-12-05T08:00:00Z","updatedAt":"2026-12-05T09:10:00Z"\#(extra)}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    private func msg(_ id: String, _ at: String, _ text: String = "question", answer: (String, String)? = nil,
                     interim: Bool = false, part: Bool = false, clipped: Bool = false, readAt: String? = nil, readsNothing: Bool = false) -> String {
        var s = #"{"id":"\#(id)","at":"\#(at)","text":"\#(text)","via":"chat""#
        if let readAt { s += #","readAt":"\#(readAt)""# }
        if readsNothing { s += #","readsNothing":true"# }
        if let (words, aAt) = answer {
            s += #","answer":{"text":"\#(words)","at":"\#(aAt)""#
            if interim { s += #","interim":true"# }
            if part { s += #","part":true"# }
            if clipped { s += #","clipped":true"# }
            s += "}"
        }
        return s + "}"
    }

    private func list(_ ms: String...) -> String { "[" + ms.joined(separator: ",") + "]" }

    private func boxes(_ t: OrgThread, decision: Bool = false) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: decision, now: Self.now)
    }

    // MARK: - A decision said once

    /// The title of a decision is not drawn a second time as the thread's first post. Answering the decision
    /// reads those words, so no box draws them; the same card with nothing to decide keeps its post.
    func testWordsThatOnlySayTheDecisionAgainAreNoBox() throws {
        func card(_ words: String, ask: String = "Which stain for the fence") throws -> OrgThread {
            try thread(state: "needs", messages: "[]", extra: #","ask":"\#(ask)","opener":{"text":"\#(words)","at":"2026-12-05T09:00:00Z","from":"task","by":"task:lead"}"#)
        }
        func keys(_ b: OrgThreadBoxes.Boxes) -> [String] { (b.open + b.earlier).map(\.key) }
        for words in ["Which stain for the fence?", " which  stain for the FENCE. ", "T"] {
            let t = try card(words)
            XCTAssertEqual(keys(boxes(t, decision: true)), [], words)
            XCTAssertNotNil(boxes(t, decision: true).decision, "its choices went with the words")
            XCTAssertEqual(keys(boxes(t)), ["opener"], "nothing to decide, and its post is gone")
        }
        XCTAssertEqual(keys(boxes(try card("The cedar one covers in two coats."), decision: true)), ["opener"], "words of its own are drawn")
        let update = OrgThreadBoxes.Box(key: "description", kind: .update, messages: [], text: "Rain stopped.", at: "2026-12-05T09:00:00Z")
        XCTAssertEqual(OrgThreadBoxes.withoutRepeats(.init(open: [update]), title: "Rain stopped?", question: nil).open, [update], "it answers the question")
        XCTAssertEqual(OrgThreadBoxes.withoutRepeats(.init(open: [update]), title: "Rain stopped", question: nil).open, [], "it says the title again")
    }

    /// A card named after its subject draws its question ("Which one?") too, not only the choices.
    func testTheDecisionSaysItsQuestionUnlessTheTitleIsIt() {
        func q(_ ask: String?, _ title: String) -> String? { OrgThreadBoxes.ownQuestion(ask, title: title) }
        XCTAssertEqual(q("Which one?", "Yard light at night"), "Which one?")
        XCTAssertEqual(q("Net the beds fine or coarse?", "Bean rows"), "Net the beds fine or coarse?")
        for title in ["Which stain to order?", "which stain to order"] { XCTAssertNil(q("Which stain to order", title), title) }
        XCTAssertEqual(q("Which stain to order", "Which fence stain to order"), "Which stain to order", "a title worded otherwise never stands for it")
        XCTAssertNil(q("", "Yard light"))
        XCTAssertNil(q(nil, "Yard light"))
        // The message under it is that question: said once. One that says more than it keeps both.
        func q(_ ask: String, over text: String) -> String? { OrgThreadBoxes.ownQuestion(ask, title: "Yard light", text: text) }
        XCTAssertNil(q("Which one?", over: "which one"))
        XCTAssertEqual(q("Which one?", over: "Two lamps fit the post. Which one?"), "Which one?")
    }

    // MARK: - One reply, one box

    /// Holding words the list read cut to their head, and the node's update holding the same words
    /// whole: one box, never the same words twice.
    func testAHoldingAnswerTheListReadCutIsTheUpdateNotASecondBox() throws {
        let whole = "Okay, the seed list gets sorted by month and the beans go in the second bed; I handed the watering plan to the task that keeps the garden calendar."
        let cut = String(whole.prefix(60)) + "\u{2026}"
        let t = try thread(state: "waiting", messages: list(
            msg("tm-1", "2026-12-05T13:40:00Z", "is the seed list sorted by month?", answer: (cut, "2026-12-05T13:44:00Z"), interim: true, part: true, clipped: true)),
            extra: #","reply":"\#(whole)","replyAt":"2026-12-05T13:44:00Z","replyIs":"reply""#)
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.kind), [.holding], "the reply is drawn once")
        XCTAssertFalse(b.open.contains { $0.kind == .update }, "the node's update repeats the cut answer")
        XCTAssertEqual(b.open.first?.text, whole, "the one box reads the reply whole, never its cut head")
        XCTAssertFalse(b.anyCut, "the whole words are already on the card")
        // The same thread read whole (its Conversation, or the boxes' own whole read): still one box.
        let full = try thread(state: "waiting", messages: list(
            msg("tm-1", "2026-12-05T13:40:00Z", "is the seed list sorted by month?", answer: (whole, "2026-12-05T13:44:00Z"), interim: true, part: true)),
            extra: #","reply":"\#(whole)","replyAt":"2026-12-05T13:44:00Z","replyIs":"reply""#)
        XCTAssertEqual(boxes(full).open.map(\.kind), [.holding])
        XCTAssertEqual(boxes(full).open.first?.text, whole)
    }

    /// The class: every way the phone matches an answer to the description reads a cut answer by
    /// its head, and never a head too short to name one.
    func testACutAnswerMatchesTheDescriptionByItsHeadOnly() {
        let d = "The fence went up at noon and every post is set in concrete now."
        XCTAssertTrue(OrgThreadEntries.answerIsDescription("The fence went up at noon and every post\u{2026}", d, isReply: true, clipped: true))
        XCTAssertFalse(OrgThreadEntries.answerIsDescription("The fence went up at noon and every post\u{2026}", d, isReply: true, clipped: false))
        XCTAssertFalse(OrgThreadEntries.answerIsDescription("The\u{2026}", d, isReply: true, clipped: true), "three letters begin too much")
        XCTAssertFalse(OrgThreadEntries.answerIsDescription("Another reply that starts differently and\u{2026}", d, isReply: true, clipped: true))
    }

    // MARK: - Each follow-up its own box and key

    /// An answer and the node's later update in other words are two boxes, each with its own
    /// Acknowledge, and no card-wide "Acknowledge all".
    func testAnAnswerAndALaterUpdateAreTwoBoxesEachWithItsOwnKey() throws {
        let t = try thread(messages: list(
            msg("tm-1", "2026-12-02T18:00:00Z", "the lighthouse model lamp does not blink", answer: ("Handed to the model task.", "2026-12-02T18:11:00Z"))),
            extra: #","reply":"The model task says the lamp now blinks every five seconds.","replyAt":"2026-12-03T03:22:00Z""#)
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.kind), [.answer, .update])
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["tm-1", "description"])
        XCTAssertEqual(b.open.first?.messages.map(\.id), ["tm-1"], "the question's words are in the answer's box")
        XCTAssertTrue(b.hasAck, "the card then draws no Acknowledge of its own")
        XCTAssertEqual(OrgThreadBoxes.ackEdit(b.open[1]), .ackAnswers([OrgThreadAckSeen(id: "description", at: "2026-12-03T03:22:00Z")]))
    }

    /// A question on holding words and an update in other words: the update has its Acknowledge, so a
    /// card "To review" always has something to press; the question says it has no answer yet and has none.
    func testAnUpdateBesideHoldingWordsKeepsItsOwnAcknowledge() throws {
        let t = try thread(state: "answered", messages: list(
            msg("tm-1", "2026-12-04T16:00:00Z", "the web page version please", answer: ("Handed to the garden task, waiting for it.", "2026-12-04T16:31:00Z"), interim: true)),
            extra: #","reply":"The seed list web page is done; the link is in the reply.","replyAt":"2026-12-04T17:01:00Z""#)
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.kind), [.holding, .update])
        XCTAssertNil(b.open[0].ack, "holding words are no answer to acknowledge")
        XCTAssertEqual(b.open[1].ack?.id, "description")
    }

    /// Acknowledge on the update box reads it on its own (`entriesRead`, as the server keeps it):
    /// predicted on the tap, and read back from the server's copy, the box leaves and the card closes.
    func testAnUpdateAcknowledgedOnItsOwnStaysRead() throws {
        let t = try thread(state: "answered", messages: "[]",
                           extra: #","reply":"The page is up.","replyAt":"2026-12-05T17:01:00Z""#)
        XCTAssertEqual(boxes(t).open.map(\.kind), [.update])
        let after = OrgThreadEntries.afterAckAnswers(t, seen: [OrgThreadAckSeen(id: "description", at: "2026-12-05T17:01:00Z")], now: "2026-12-05T17:05:00Z")
        XCTAssertEqual(after.entriesRead?.description, "2026-12-05T17:01:00Z")
        XCTAssertTrue(boxes(after).open.isEmpty)
        XCTAssertEqual(after.closed?.how, "acked")
        let served = try thread(state: "answered", messages: "[]",
                                extra: #","reply":"The page is up.","replyAt":"2026-12-05T17:01:00Z","entriesRead":{"description":"2026-12-05T17:01:00Z"}"#)
        XCTAssertTrue(boxes(served).open.isEmpty, "the server's read mark is read")
        // A newer update is news again.
        let newer = try thread(state: "answered", messages: "[]",
                               extra: #","reply":"The page moved.","replyAt":"2026-12-05T18:00:00Z","entriesRead":{"description":"2026-12-05T17:01:00Z"}"#)
        XCTAssertEqual(boxes(newer).open.map(\.kind), [.update])
    }

    /// A read answer a newer summary only begins with is no host: the summary stays news.
    func testAReadCutAnswerDoesNotSwallowANewerSummary() throws {
        let head = "The fence went up at noon and every post is set in concrete now, and the old"
        let t = try thread(state: "answered", messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "status?", answer: (head + "\u{2026}", "2026-12-05T09:01:00Z"), clipped: true, readAt: "2026-12-05T09:30:00Z")),
            extra: #","reply":"\#(head) gate is painted. Update: the last board went on at 15:00.","replyAt":"2026-12-05T15:00:00Z""#)
        XCTAssertEqual(boxes(t).open.map(\.kind), [.update])
    }

    /// A decision whose question is the node's answer, with no stored description: that answer is
    /// the decision box, never an answer with an Acknowledge.
    func testADecisionAskedInAnAnswerIsTheDecisionBox() throws {
        let t = try thread(state: "needs", messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "which saw?", answer: ("Pick the pruning saw: the folding one or the bow saw.", "2026-12-05T09:01:00Z"))))
        let b = boxes(t, decision: true)
        XCTAssertEqual(b.decision?.text, "Pick the pruning saw: the folding one or the bow saw.")
        XCTAssertTrue(b.open.isEmpty)
        XCTAssertFalse(b.hasAck)
    }

    /// An acknowledged card keeps its words behind Earlier, nothing open (web boxCard).
    func testABodylessCardHasOnlyEarlier() throws {
        let t = try thread(messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "q1", answer: ("a1", "2026-12-05T09:00:30Z"), readAt: "2026-12-05T09:01:00Z")))
        let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now, bodyless: true)
        XCTAssertTrue(b.open.isEmpty)
        XCTAssertEqual(b.earlier.map(\.text), ["a1"])
    }

    /// Two questions asked apart, each answered: two boxes, oldest first, each its own key; one
    /// already read goes behind Earlier with no key.
    func testReadAnswersGoBehindEarlierWithNoKey() throws {
        let t = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "q1", answer: ("a1", "2026-12-05T09:00:30Z"), readAt: "2026-12-05T09:01:00Z"),
            msg("tm-2", "2026-12-05T09:02:00Z", "q2", answer: ("a2", "2026-12-05T09:02:30Z"), readsNothing: true),
            msg("tm-3", "2026-12-05T09:04:00Z", "q3", answer: ("a3", "2026-12-05T09:04:30Z"), readsNothing: true)))
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.text), ["a2", "a3"])
        XCTAssertEqual(b.open.compactMap { $0.ack?.id }, ["tm-2", "tm-3"])
        XCTAssertEqual(b.earlier.map(\.text), ["a1"])
        XCTAssertNil(b.earlier.first?.ack)
    }

    /// A question with no answer yet says so; a plain "ok, thanks" asks for none and is no box of its own.
    func testOnlyAQuestionSaysNoAnswerYet() throws {
        let asked = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "q1", answer: ("a1", "2026-12-05T09:00:30Z"), readAt: "2026-12-05T09:01:00Z"),
            msg("tm-2", "2026-12-05T09:05:00Z", "and the roots?")))
        XCTAssertEqual(boxes(asked).open.map(\.kind), [.waiting])
        XCTAssertNil(boxes(asked).open.first?.ack)
        let thanks = try thread(state: "working", messages: list(
            msg("tm-1", "2026-12-05T09:00:00Z", "q1", answer: ("a1", "2026-12-05T09:00:30Z"), readAt: "2026-12-05T09:01:00Z"),
            msg("tm-2", "2026-12-05T09:05:00Z", "ok thanks")))
        XCTAssertTrue(boxes(thanks).open.isEmpty)
        XCTAssertEqual(boxes(thanks).earlier.count, 2)
    }

    /// A first post the user wrote is read from the start (server hisOpener): no Acknowledge, not unread,
    /// under both read rules, and said as the user's; the node's own first post keeps its Acknowledge.
    func testAFirstPostHeWroteIsReadFromTheStart() throws {
        let opener = { (by: String) in #","opener":{"text":"Look at the seed list.","at":"2026-12-05T09:00:00Z","from":"task","by":"\#(by)"}"# }
        let his = try thread(state: "working", messages: "[]", extra: opener("human"))
        let nodes = try thread(state: "working", messages: "[]", extra: opener("task:lead"))
        for replyIsCard in [true, false] {
            XCTAssertEqual(OrgThreadModel.exchanges(his, replyIsCard: replyIsCard).map(\.known), [true])
            XCTAssertEqual(OrgThreadModel.exchanges(nodes, replyIsCard: replyIsCard).map(\.known), [false])
        }
        XCTAssertTrue(boxes(his).open.isEmpty)
        XCTAssertEqual(boxes(his).earlier.map(\.key), ["opener"])
        XCTAssertNil(boxes(his).earlier.first?.ack)
        XCTAssertEqual(boxes(nodes).open.first?.ack?.id, "opener")
        XCTAssertEqual(OrgThreadModel.openedThis(his.opener, by: "Garden lead"), "You opened this")
        XCTAssertEqual(OrgThreadModel.openedThis(nodes.opener, by: "Garden lead"), "Garden lead opened this \u{00B7} A task")
    }

    /// Every kind a box can be is drawn by some shape (a new kind needs its own shape here).
    func testEveryKindIsReachable() throws {
        var seen = Set<OrgThreadBoxes.Kind>()
        let shapes: [(OrgThread, Bool)] = [
            (try thread(messages: list(msg("tm-1", "2026-12-05T09:00:00Z", answer: ("a", "2026-12-05T09:01:00Z")))), false),
            (try thread(state: "working", messages: list(msg("tm-1", "2026-12-05T09:00:00Z", answer: ("on it", "2026-12-05T09:01:00Z"), interim: true))), false),
            (try thread(state: "working", messages: list(msg("tm-1", "2026-12-05T09:00:00Z", "where is it?"))), false),
            (try thread(messages: "[]", extra: #","reply":"News from the node.","replyAt":"2026-12-05T09:00:00Z""#), false),
            (try thread(messages: "[]", extra: #","opener":{"text":"I opened this.","at":"2026-12-05T09:00:00Z","from":"agent"}"#), false),
            (try thread(state: "needs", messages: "[]", extra: #","reply":"Pick one.","replyAt":"2026-12-05T09:00:00Z""#), true),
        ]
        for (t, d) in shapes {
            let b = boxes(t, decision: d)
            seen.formUnion(b.open.map(\.kind) + [b.decision?.kind].compactMap { $0 })
        }
        XCTAssertEqual(seen, Set(OrgThreadBoxes.Kind.allCases))
    }

    // MARK: - Plain reactions (server plain-reaction.ts)

    func testPlainReactionsReadAsTheServerReadsThem() {
        for s in ["ok", "OK thanks!", "looks good to me", "\u{1F44D}", "\u{1F44D}\u{1F3FD}", "\u{597D}\u{7684}", "\u{8C22}\u{8C22}\u{554A}", "lgtm."] {
            XCTAssertTrue(OrgPlainReaction.reads(s), s)
        }
        for s in ["ok?", "ok but what about the roots", "\u{597D}\u{7684}\u{FF0C}\u{90A3}\u{6839}\u{5462}", "", "token", String(repeating: "ok ", count: 30)] {
            XCTAssertFalse(OrgPlainReaction.reads(s), s)
        }
    }
}
