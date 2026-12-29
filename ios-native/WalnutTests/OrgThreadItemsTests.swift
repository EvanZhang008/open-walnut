import XCTest
@testable import Walnut

/// The card's boxes read off the thread's own list (`OrgThreadItems`): every message of the node he has
/// not read is on the card with its own Acknowledge, and a press reads that one alone, so no other
/// unread message is marked read by it. The expected boxes are what the server's cardBoxesOf gives for the
/// same threads.
final class OrgThreadItemsTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-23T10:00:00.000Z")!
    private static let stamp = "2026-12-23T10:00:00.000Z"

    private func reply(_ n: String, _ name: String, _ at: String, _ text: String, kind: String = "update", from: String = "summary", read: Bool = false, told: Bool = false, more: String = "") -> String {
        #"{"id":"rp-0000000000\#(n)","name":"\#(name)","at":"2026-12-23T\#(at):00.000Z","filedAt":"2026-12-23T\#(at):00.000Z","text":"\#(text)","kind":"\#(kind)","from":"\#(from)"\#(read ? #","acted":{"at":"2026-12-23T09:40:00.000Z","how":"ack"}"# : "")\#(told ? #","told":true,"acted":{"at":"2026-12-23T\#(at):00.000Z","how":"told"}"# : "")\#(more)}"#
    }
    /// `answered`: the time and words of the answer filed under it, as the server sends it beside the replies.
    private func his(_ id: String, _ at: String, _ text: String, req: Int, answered: (at: String, text: String)? = nil, _ replies: String...) -> String {
        let answer = answered.map { #","answer":{"text":"\#($0.text)","at":"2026-12-23T\#($0.at):00.000Z"}"# } ?? ""
        return #"{"id":"tm-\#(id)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","via":"chat","req":\#(req)\#(answer),"replies":[\#(replies.joined(separator: ","))]}"#
    }
    private func thread(_ state: String, _ status: String, served: [String: String], opener: String = "", _ messages: String...) throws -> OrgThread {
        let words = served.map { #""\#($0.key)":"\#($0.value)""# }.joined(separator: ",")
        let json = #"{"id":"th-1","title":"T","state":"\#(state)","createdAt":"2026-12-23T09:00:00.000Z","updatedAt":"2026-12-23T09:50:00.000Z"\#(opener),"messages":[\#(messages.joined(separator: ","))],"status5":{"thread":"\#(status)","boxes":{},"messages":{\#(words)}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }

    /// One message of his with four replies, two of them unread, and a second message with one.
    private func several(read: Bool = false) throws -> OrgThread {
        let new = read ? "acknowledged" : "read"
        return try thread(
            "answered", read ? "done" : "read",
            served: ["rp-000000000001": "acknowledged", "rp-000000000002": "acknowledged", "rp-000000000003": new, "rp-000000000004": new, "rp-000000000005": new],
            his("aaaa01", "09:00", "Which shelf fits?", req: 1, answered: ("09:05", "The oak one fits."),
                reply("01", "A1", "09:01", "On it.", told: true),
                reply("02", "A2", "09:05", "The oak one fits.", kind: "answer", from: "answer", read: true),
                reply("03", "A3", "09:10", "The oak one is sold out until Friday.", read: read),
                reply("04", "A4", "09:20", "The pine one is in stock.", read: read)),
            his("aaaa02", "09:30", "And the brackets?", req: 2, answered: ("09:35", "Two brackets are enough."),
                reply("05", "A1", "09:35", "Two brackets are enough.", kind: "answer", from: "answer", read: read)))
    }

    private func boxes(_ t: OrgThread, decision: Bool = false, bodyless: Bool = false) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: decision, now: Self.now, bodyless: bodyless, byReply: true)
    }
    private func press(_ t: OrgThread, _ ids: String...) throws -> OrgThread {
        // With its words, as every key of a card drawn from the list has them: without, it is an older server's press.
        let seen = try ids.map { id in
            let r = try XCTUnwrap(OrgThreadItems.reply(id, on: t))
            return OrgThreadAckSeen(id: id, at: r.at, words: r.text)
        }
        return OrgThreadModel.optimistic(t, .edit(.ackAnswers(seen)), now: Self.now)
    }

    // MARK: - The boxes

    func testEveryUnreadReplyOfOneMessageIsABoxWithItsOwnAcknowledge() throws {
        let b = boxes(try several())
        XCTAssertEqual(b.open.map(\.ack), [
            OrgThreadAckSeen(id: "#1 A3", at: "2026-12-23T09:10:00.000Z", words: "The oak one is sold out until Friday."),
            OrgThreadAckSeen(id: "#1 A4", at: "2026-12-23T09:20:00.000Z", words: "The pine one is in stock."),
            OrgThreadAckSeen(id: "#2 A1", at: "2026-12-23T09:35:00.000Z", words: "Two brackets are enough."),
        ])
        XCTAssertEqual(b.open.map { $0.messages.map(\.id) }, [[], [], ["tm-aaaa02"]], "his words head the first reply after them, once")
        XCTAssertEqual(b.earlier.map(\.key), ["rp-000000000001", "tm-aaaa01"], "what he read is behind Earlier")
        XCTAssertEqual(b.open.map { OrgKeysBelow.status($0, earlier: false, closed: false, served: ["tm-aaaa02": "acknowledged"]) }, [.read, .read, .read])
        XCTAssertEqual(OrgKeysBelow.ackAll(b, closed: false, greyed: ["#1 A3"]), .reads(b.open.dropFirst().compactMap(\.ack)))
    }

    func testAServerThatReadsNoReplyByItsNameKeepsTheOldBoxes() throws {
        let old = OrgThreadBoxes.of(try several(), shared: [], decision: false, now: Self.now)
        XCTAssertFalse(old.byReply)
        XCTAssertFalse(old.open.contains { $0.ack.map { OrgThreadItems.isReply($0.id) } == true })
    }

    /// A message the user sent shows WIP until it is answered, and never Acknowledged. This holds also on a card
    /// the node calls answered with another reply still unread, and whatever the server's word for it is.
    func testWhatHeSentAndNobodyAnsweredIsAtWorkOnAnAnsweredCard() throws {
        let t = try thread("answered", "read", served: ["rp-000000000021": "read", "tm-cccc02": "acknowledged"],
                           his("cccc01", "09:00", "Which shelf fits?", req: 1, answered: ("09:10", "The oak one."),
                               reply("21", "A1", "09:10", "The oak one.", kind: "answer", from: "answer")),
                           his("cccc02", "09:20", "And in white?", req: 1))
        for byReply in [true, false] {
            let b = OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now, byReply: byReply)
            let sent = try XCTUnwrap(b.open.first { $0.key == "tm-cccc02" }, "his words are not on the card (byReply \(byReply))")
            XCTAssertEqual(OrgKeysBelow.status(sent, earlier: false, closed: false, served: t.status5?.boxes), .wip, "byReply \(byReply)")
        }
    }

    func testAQuestionAskedBeforeAnotherOnesAnswerStillWaitsForItsOwn() throws {
        let t = try thread("working", "read", served: ["rp-000000000011": "read"],
                           his("bbbb01", "09:00", "What grows in shade?", req: 1, reply("11", "A1", "09:10", "Ferns.", kind: "answer", from: "answer")),
                           his("bbbb02", "09:05", "And in sun?", req: 2))
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.key), ["tm-bbbb01", "tm-bbbb02"])
        XCTAssertEqual(b.open.map(\.kind), [.answer, .waiting])
        XCTAssertEqual(OrgKeysBelow.status(b.open[1], earlier: false, closed: false), .wip)
        XCTAssertNil(b.open[1].ack)
    }

    /// The answer to what he asked last leaves the question before it waiting, in a box of its own.
    func testAnAnswerToALaterQuestionLeavesTheOneBeforeItWaiting() throws {
        let b = boxes(try thread("working", "read", served: ["rp-000000000011": "read"],
                                 his("bbbb01", "09:00", "What grows in shade?", req: 1),
                                 his("bbbb02", "09:05", "And in sun?", req: 2, reply("11", "A1", "09:10", "Sage.", kind: "answer", from: "answer"))))
        XCTAssertEqual(b.open.map(\.key), ["tm-bbbb02", "tm-bbbb01"])
        XCTAssertEqual(b.open.map { $0.messages.map(\.id) }, [["tm-bbbb02"], ["tm-bbbb01"]])
        XCTAssertEqual(b.open.map(\.kind), [.answer, .waiting])

        // The server says the node answered past it (`result_since`): behind Earlier, still not in the other's box.
        let past = his("bbbb01", "09:00", "What grows in shade?", req: 1).replacingOccurrences(of: #""via":"chat""#, with: #""via":"chat","result_since":true"#)
        let o = boxes(try thread("answered", "read", served: ["rp-000000000011": "read"], past,
                                 his("bbbb02", "09:05", "And in sun?", req: 2, answered: ("09:10", "Sage."), reply("11", "A1", "09:10", "Sage.", kind: "answer", from: "answer"))))
        XCTAssertEqual(o.open.map { $0.messages.map(\.id) }, [["tm-bbbb02"]])
        XCTAssertEqual(o.earlier.map { $0.messages.map(\.id) }, [["tm-bbbb01"]])
        XCTAssertEqual(o.earlier.map { OrgKeysBelow.status($0, earlier: true, closed: false) }, [.acknowledged], "an old question says it waits again")
    }

    /// A message he is done with says what he did on it, and one put aside when it comes back.
    func testAMessageSaysWhatHeDidOnItAndWhenItComesBack() throws {
        func node(_ n: String, _ at: String, _ text: String, _ more: String) -> String {
            #"{"id":"rp-0000000000\#(n)","name":"A\#(n)","at":"2026-12-23T\#(at):00.000Z","filedAt":"2026-12-23T\#(at):00.000Z","text":"\#(text)",\#(more)}"#
        }
        func acted(_ at: String, _ how: String) -> String { #""acted":{"at":"2026-12-23T\#(at):00.000Z","how":"\#(how)"}"# }
        let ask = #""kind":"ask","from":"ask","options":["Slate grey","Sage green"],"#
        let t = try thread("answered", "read", served: ["rp-000000000061": "acknowledged", "rp-000000000062": "acknowledged", "rp-000000000063": "acknowledged",
                                                        "rp-000000000064": "acknowledged", "rp-000000000065": "wait"],
                           his("dddd01", "09:00", "Paint the fence.", req: 1,
                               node("61", "09:05", "Which colour?", ask + acted("09:06", "choice")), node("62", "09:10", "And the gate?", ask + acted("09:11", "choice")),
                               node("63", "09:15", "The gate is bare wood.", #""kind":"update","from":"summary","# + acted("09:16", "reply")),
                               node("64", "09:20", "The brush is new.", #""kind":"update","from":"summary","# + acted("09:21", "ack")),
                               node("65", "09:25", "The shop has a sale.", #""kind":"update","from":"summary","snoozed":{"until":"2026-12-25T09:00:00.000Z","at":"2026-12-23T09:30:00.000Z","by":"human"}"#)),
                           his("dddd02", "09:06", "Slate grey\\n\\nbut only the front", req: 2), his("dddd03", "09:11", "Leave it as it is", req: 3))
        let b = boxes(t), all = b.earlier + b.open
        func said(_ words: String) throws -> OrgThreadBoxes.Box { try XCTUnwrap(all.first { $0.text == words }, words) }
        XCTAssertEqual(try said("Which colour?").did, .chose("Slate grey"), "the words he typed with it are not its name")
        XCTAssertEqual(try said("And the gate?").did, .replied, "his own words, none of the options")
        XCTAssertEqual(try said("The gate is bare wood.").did, .replied)
        XCTAssertNil(try said("The brush is new.").did, "a plain Acknowledge")
        XCTAssertEqual(try said("The shop has a sale.").snoozedUntil, "2026-12-25T09:00:00.000Z")
        XCTAssertEqual(OrgThreadItems.afterWords(try thread("answered", "read", served: ["rp-000000000066": "read"], his("dddd04", "09:00", "And the shed?", req: 1, reply("66", "A1", "09:05", "It is dry."))),
                                                on: ["#1 A1"], now: Self.stamp).messages[0].replies?.list[0].acted?.how, "reply", "said at once, never Acknowledged first")
    }

    /// An option he picked is said on the decision ("Chose Slate grey"), so its words are drawn no second time
    /// (2026-12-25); one letter more and they are his own.
    func testAPickedOptionIsNotDrawnAgainAsHisWords() throws {
        func picked(_ words: String) throws -> OrgThread {
            let ask = #"{"id":"rp-000000000071","name":"A1","at":"2026-12-23T09:05:00.000Z","text":"Which colour?","kind":"ask","from":"ask","options":["Slate grey","Sage green"],"acted":{"at":"2026-12-23T09:06:00.000Z","how":"choice"}}"#
            return try thread("answered", "read", served: ["rp-000000000071": "acknowledged", "rp-000000000072": "read"],
                              his("eeee01", "09:00", "Paint the fence.", req: 1, ask, reply("72", "A2", "09:10", "The paint is ordered.", kind: "answer", from: "answer")),
                              his("eeee02", "09:06", words, req: 2))
        }
        let t = try picked("Slate grey"), b = boxes(t)
        XCTAssertEqual(OrgThreadItems.picks(t), ["tm-eeee02"])
        let all = b.earlier + b.open
        XCTAssertFalse(all.contains { $0.drawn.messages.contains { $0.id == "tm-eeee02" } })
        XCTAssertEqual(all.first { $0.text == "Which colour?" }?.did, .chose("Slate grey"))
        let result = try XCTUnwrap(b.open.first { $0.text == "The paint is ordered." })
        XCTAssertEqual(result.ack?.id, "#1 A2", "the answer keeps its own Acknowledge")
        for own in ["Slate grey please", "Slate grey\\n\\nbut only the front", "slate grey"] {
            let t = try picked(own)
            XCTAssertTrue(OrgThreadItems.picks(t).isEmpty, own)
            XCTAssertTrue((boxes(t).earlier + boxes(t).open).contains { $0.drawn.messages.contains { $0.id == "tm-eeee02" } }, own)
        }
    }

    /// The server files typed words that name an option as the same choice. Only his message right after the
    /// decision is taken for a press, and either way it stays one of his words that wait for an answer.
    func testWordsThatNameAnOptionLaterAreDrawnAndAPickStillWaits() throws {
        func chose(_ more: String...) throws -> OrgThread {
            let ask = #"{"id":"rp-000000000071","name":"A1","at":"2026-12-23T09:05:00.000Z","text":"Which colour?","kind":"ask","from":"ask","options":["Slate grey"],"acted":{"at":"2026-12-23T09:08:00.000Z","how":"choice"}}"#
            return try thread("answered", "wip", served: ["rp-000000000071": "acknowledged"],
                              ([his("eeee01", "09:00", "Paint the fence.", req: 1, ask)] + more).joined(separator: ","))
        }
        let pick = his("eeee03", "09:08", "Slate grey", req: 3)
        let pressed = try chose(pick), b = boxes(pressed)
        let waiting = try XCTUnwrap((b.earlier + b.open).first { $0.key == "tm-eeee03" }, "his pick is no more among his words")
        XCTAssertEqual(waiting.messages.map(\.id), ["tm-eeee03"])
        XCTAssertTrue(waiting.onlyPicked)
        let typed = try chose(his("eeee02", "09:07", "How long does it last?", req: 2), pick)
        XCTAssertTrue(OrgThreadItems.picks(typed).isEmpty, "another message of his stands between")
        XCTAssertTrue((boxes(typed).earlier + boxes(typed).open).contains { $0.drawn.messages.contains { $0.id == "tm-eeee03" } })
    }

    func testNewsBeforeADecisionStaysInSightWithItsOwnKey() throws {
        let t = try thread("needs", "decide", served: ["rp-000000000021": "read", "rp-000000000022": "decide"],
                           his("cccc01", "09:00", "Pick a colour with me.", req: 1,
                               reply("21", "A1", "09:05", "Both paints are in the shop."), reply("22", "A2", "09:10", "Which colour?", kind: "ask", from: "ask")))
        let b = boxes(t, decision: true)
        XCTAssertEqual(b.decision?.text, "Which colour?")
        XCTAssertNil(b.decision?.ack)
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["#1 A1"])
        XCTAssertEqual(b.earlier, [])
        XCTAssertEqual(OrgAckStay.othersWait(b, greyed: []), true, "his choice greys the decision alone")
    }

    /// Two messages of a card wait on one decision (its first post and the question itself): the one with
    /// the choices asks, the other says nothing of itself.
    func testOneOfTwoMessagesOfADecisionAsks() throws {
        let t = try thread("needs", "decide", served: ["rp-000000000081": "decide", "rp-000000000082": "decide"],
                           his("ffff01", "09:00", "Pick with me.", req: 1,
                               reply("81", "A1", "09:05", "Which colour?", kind: "ask", from: "ask"), reply("82", "A2", "09:10", "Which brush?", kind: "ask", from: "ask")))
        for decision in [true, false] {
            let b = boxes(t, decision: decision)
            let asks = ([b.decision].compactMap { $0 } + b.open + b.earlier).filter { OrgKeysBelow.status($0, earlier: false, closed: false).asksHim }
            XCTAssertEqual(asks.map(\.text), decision ? ["Which brush?"] : [])
            XCTAssertFalse((b.open + b.earlier).contains { OrgKeysBelow.status($0, earlier: false, closed: false) == .acknowledged }, "he acknowledged neither")
        }
    }

    /// The card's words and choices are those of the question it names (`askId`), put aside too: one that waits beside it is
    /// drawn as its own words, never as the decision with those choices. Today's page and the lighter one.
    func testTheDecisionIsTheQuestionTheCardNames() throws {
        func ask(_ n: String, _ name: String, _ at: String, _ text: String, _ id: String) -> String {
            #"{"id":"rp-0000000000\#(n)","name":"\#(name)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","kind":"ask","from":"ask","askId":"\#(id)"}"#
        }
        func card(_ names: String, newer: String) throws -> OrgThread {
            try thread("needs", "decide", served: ["rp-000000000081": "decide", "rp-000000000082": newer], opener: #","askId":"\#(names)""#,
                       his("ffff01", "09:00", "Pick with me.", req: 1, ask("81", "A1", "09:05", "Which colour?", "ask-1"), ask("82", "A2", "09:10", "Which brush?", "ask-2")))
        }
        XCTAssertEqual(boxes(try card("ask-2", newer: "decide"), decision: true).decision?.text, "Which brush?")
        XCTAssertEqual(boxes(try card("ask-1", newer: "decide"), decision: true).decision?.text, "Which colour?")
        for aside in [false, true] {
            let b = OrgThreadBoxes.of(try card("ask-2", newer: "wait"), shared: [], decision: true, now: Self.now, byReply: true, aside: aside)
            XCTAssertNotEqual(b.decision?.text, "Which colour?")
            XCTAssertEqual(b.open.map(\.text), ["Which colour?", "Which brush?"])
            XCTAssertEqual(b.open.map(\.kind), [.update, .update])
        }
    }

    func testTheFirstPostIsReadByItsOwnName() throws {
        let post = #","opener":{"id":"rp-0000000000a0","text":"The bus route changes.","at":"2026-12-23T09:00:00.000Z","from":"task:x","by":"agent","req":1,"replies":[{"name":"A1","at":"2026-12-23T09:00:00.000Z","text":"The bus route changes.","kind":"update","from":"opener"},\#(reply("a1", "A2", "09:30", "It stops at the library now."))]}"#
        let t = try thread("answered", "read", served: ["rp-0000000000a0": "read", "rp-0000000000a1": "read"], opener: post)
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.kind), [.opener, .update])
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["#1 A1", "#1 A2"])
        let one = OrgThreadModel.optimistic(t, .edit(.ackAnswers([b.open[0].ack!])), now: Self.now)
        XCTAssertEqual(boxes(one).open.map { $0.ack?.id }, ["#1 A2"])
    }

    func testAReadCardHasNothingOpenAndAskedInATaskKeepsWhatHeHasNotRead() throws {
        let read = boxes(try several(read: true))
        XCTAssertEqual(read.open, [])
        XCTAssertEqual(boxes(try several(), bodyless: true).open.count, 3)
    }

    // MARK: - His press

    func testAPressReadsThatOneReplyAlone() throws {
        let t = try several()
        let after = try press(t, "#1 A4")
        XCTAssertEqual(boxes(after).open.compactMap { $0.ack?.id }, ["#1 A3", "#2 A1"])
        XCTAssertNil(after.closed)
        XCTAssertEqual(OrgThreadModel.statusGroup(after, now: Self.now), .read, "the card stays where it is")
        // While it is greyed in its place, the box is drawn as at his press.
        let stayed = OrgAckStay.asAtPress(after, t, boxes: ["#1 A4"])
        XCTAssertEqual(boxes(stayed).open.compactMap { $0.ack?.id }, ["#1 A3", "#1 A4", "#2 A1"])
        XCTAssertFalse(OrgAckStay.boxNews("#1 A4", was: t, now: after))
        XCTAssertEqual(OrgAckStay.readBase(after), OrgAckStay.readBase(t))
    }

    /// The grey box and its Undo hang on the box as he pressed it, for a reply that came after his first press too.
    func testAReplyThatCameAfterHisFirstPressGreysInItsPlaceToo() throws {
        let first = try several()
        var later = try press(first, "#1 A3")
        later.messages[1].replies?.list.append(.init(id: "rp-000000000006", name: "A2", at: "2026-12-23T09:58:00.000Z", text: "Three is safer.", kind: "update"))
        later.status5?.messages?["rp-000000000006"] = "read"
        let after = try press(later, "#2 A2")
        XCTAssertFalse(OrgAckStay.boxNews("#2 A2", was: first, now: after))
        let drawn = boxes(OrgAckStay.asAtPress(after, first, boxes: ["#1 A3", "#2 A2"]))
        XCTAssertEqual(drawn.open.last?.ack?.id, "#2 A2")
        XCTAssertEqual(drawn.open.count, 4)
    }

    /// One reply filed under two of his messages, or as the answer and as the update, is one box; its
    /// press names both, or the other would come back as news.
    func testOneReplyFiledTwiceIsOneBoxAndOnePressReadsBoth() throws {
        let t = try thread("answered", "read", served: ["rp-000000000051": "read", "rp-000000000052": "read", "rp-000000000053": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("51", "A1", "09:10", "Both are dry.", kind: "answer", from: "answer")),
                           his("eeee02", "09:01", "And the fence?", req: 2, reply("52", "A1", "09:10", "Both are dry."), reply("53", "A2", "09:40", "Both are dry.")))
        let b = boxes(t)
        XCTAssertEqual(b.open.map { $0.messages.map(\.id) }, [["tm-eeee01", "tm-eeee02"], []], "said again later is news of its own")
        XCTAssertEqual(b.open.map { $0.ack?.ids }, [["#2 A1", "#1 A1"], ["#2 A2"]])
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswers([b.open[0].ack!])), now: Self.now)
        XCTAssertEqual(boxes(after).open.compactMap { $0.ack?.id }, ["#2 A2"])
        // One of the two read elsewhere: the words still ask, by the same key.
        let half = OrgThreadItems.reading(t, ids: ["#2 A1"], now: Self.stamp)
        XCTAssertEqual(boxes(half).open.map { $0.ack?.ids }, [["#2 A1", "#1 A1"], ["#2 A2"]])
        XCTAssertEqual(OrgAckStay.ackIDs(.ackAnswers([b.open[0].ack!])), ["#2 A1", "#1 A1"], "the server's record of the press names both, and his Undo finds it")
    }

    /// His own words in a Request read all of it he had not read by then; a question that waits for his choice too. A later reply
    /// and another Request stay. Any words count, a plain thanks too.
    func testHisWordsReadTheWholeRequest() throws {
        var t = try thread("answered", "decide", served: ["rp-000000000051": "read", "rp-000000000052": "read", "rp-000000000053": "decide", "rp-000000000054": "read", "rp-000000000055": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("51", "A1", "09:10", "It is dry."), reply("52", "A2", "09:11", "The hinge is not."),
                               reply("53", "A3", "09:12", "Oil it?", kind: "ask", from: "ask")),
                           his("eeee02", "09:20", "And the latch?", req: 2, reply("54", "A1", "09:21", "It holds.")),
                           his("eeee03", "09:30", "And the fence?", req: 3, reply("55", "A1", "09:31", "It leans.")))
        t.requests = .init([.init(ids: ["tm-eeee01", "tm-eeee02"], title: "The gate")])
        let read = { (sent: String?) -> [String] in
            let now = t, at = sent.map { "2026-12-23T\($0):00.000Z" }
            let after = OrgThreadModel.optimistic(now, .boxFollowUp(.init(id: "#1 A1", at: "2026-12-23T09:10:00.000Z"), reach: at.map { .init(upTo: $0, decisions: true) }), now: Self.now)
            return (after.status5?.messages ?? [:]).filter { $0.value == "acknowledged" }.map(\.key).sorted()
        }
        XCTAssertEqual(read("09:15"), ["rp-000000000051", "rp-000000000052", "rp-000000000053"], "the latch's reply came after")
        XCTAssertEqual(read("09:40"), ["rp-000000000051", "rp-000000000052", "rp-000000000053", "rp-000000000054"])
        XCTAssertEqual(read(nil), ["rp-000000000051"])
        XCTAssertEqual(OrgThreadItems.reach("Oil the hinge too", pick: nil, on: t)?.decisions, true)
        XCTAssertEqual(OrgThreadItems.reach("ok, thanks", pick: nil, on: t)?.decisions, true)
    }

    /// An option he pressed reads the replies of its Request that stood there, and nothing else: another question there waits on, as
    /// do another Request and what came later. The card held as at the press shows them handled too, so it agrees with the thread.
    func testHisPickReadsTheRepliesOfItsRequest() throws {
        let ask = { (id: String) in #","askId":"ask-\#(id)","ask":"\#(id)?","options":["Yes","No"]"# }
        var t = try thread("needs", "decide", served: ["rp-000000000061": "read", "rp-000000000062": "decide", "rp-000000000063": "decide", "rp-000000000064": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("61", "A1", "09:10", "It is dry."),
                               reply("62", "A2", "09:11", "Paint it?", kind: "ask", from: "ask", more: ask("paint")), reply("63", "A3", "09:12", "Oil it?", kind: "ask", from: "ask", more: ask("oil"))),
                           his("eeee03", "09:30", "And the fence?", req: 3, reply("64", "A1", "09:31", "It leans.")))
        t.askId = "ask-oil"
        t.requests = .init([.init(ids: ["tm-eeee01"], title: "The gate")])
        XCTAssertEqual(OrgThreadItems.besides("ask-oil", OrgThreadItems.reach("Yes", pick: "Yes", on: t), on: t), ["#1 A1"])
        XCTAssertEqual(OrgThreadItems.besides("ask-oil", OrgThreadItems.reach("No", pick: nil, on: t), on: t), ["#1 A1"], "the option's name typed is the option")
        XCTAssertEqual(OrgThreadItems.besides("ask-oil", OrgThreadItems.reach("Yes\n\nwith linseed", pick: "Yes", on: t), on: t), ["#1 A1", "#1 A2"], "words of his own are for all of it")
        XCTAssertEqual(OrgThreadItems.besides("ask-oil", OrgThreadItems.reach("ok, thanks", pick: nil, on: t), on: t), ["#1 A1", "#1 A2"])
        let after = OrgThreadModel.optimistic(t, .answered(ask: "ask-oil", reach: OrgThreadItems.reach("Yes", pick: "Yes", on: t)), now: Self.now)
        XCTAssertEqual(after.status5?.messages, ["rp-000000000061": "acknowledged", "rp-000000000062": "decide", "rp-000000000063": "decide", "rp-000000000064": "read"])
        XCTAssertEqual(OrgThreadModel.optimistic(t, .answered(), now: Self.now).status5?.messages, t.status5?.messages, "words to the thread name no Request")
    }

    /// What came after the card he sent from was drawn is not read by it, and one he put aside stays aside.
    func testWhatHeSendsReadsNoFurtherThanHisCardDrew() throws {
        var t = try thread("answered", "read", served: ["rp-000000000071": "read", "rp-000000000072": "snoozed", "rp-000000000073": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("71", "A1", "09:10", "It is dry."), reply("72", "A2", "09:11", "It creaks."),
                               reply("73", "A3", "09:20", "The hinge is loose.")))
        t.requests = .init([.init(ids: ["tm-eeee01"], title: "The gate")])
        let drew = "2026-12-23T09:12:00.000Z", reads = { (drew: String?) in OrgThreadItems.ofRequest(t, of: ["#1 A1"], OrgThreadItems.reach("Oil it", pick: nil, on: t, drew: drew)!) }
        XCTAssertEqual(reads(nil), ["#1 A1", "#1 A3"], "a server that says no time: all that stands there")
        XCTAssertEqual(reads(drew), ["#1 A1"])
        t.drawn_to = drew
        var newer = t
        newer.drawn_to = nil
        XCTAssertEqual(OrgThreadsStore.replacing(t, newer).drawn_to, t.drawn_to)
    }

    /// "Mark unread" names a reply he read, its copies with it; never one he has not read, a question, or words that only tell.
    func testMarkUnreadNamesWhatHeHandled() throws {
        let t = try thread("answered", "read", served: ["rp-000000000081": "acknowledged", "rp-000000000082": "acknowledged", "rp-000000000083": "acknowledged", "rp-000000000084": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("81", "A1", "09:10", "It is dry.", read: true), reply("82", "A2", "09:11", "Looking.", told: true),
                               reply("83", "A3", "09:12", "Oil it?", kind: "ask", from: "ask", read: true), reply("84", "A4", "09:20", "It creaks.")))
        let items = try XCTUnwrap(OrgThreadItems.of(t)), all = try XCTUnwrap(t.messages.first?.replies?.list)
        XCTAssertEqual(all.map { OrgThreadItems.handled($0, in: items, first: nil) }, [["#1 A1"], [], [], []])
    }

    /// His words on the one box read it wherever the reply is filed.
    func testAReplyOnAReplyFiledTwiceReadsBoth() throws {
        let t = try thread("answered", "read", served: ["rp-000000000051": "read", "rp-000000000052": "read"],
                           his("eeee01", "09:00", "Is the gate dry?", req: 1, reply("51", "A1", "09:10", "Both are dry.", kind: "answer", from: "answer")),
                           his("eeee02", "09:01", "And the fence?", req: 2, reply("52", "A1", "09:10", "Both are  dry.")))
        let ref = OrgKeysBelow.replyRef(try XCTUnwrap(boxes(t).open.first), reads: true)
        XCTAssertEqual(ref.reply, "A1")
        XCTAssertEqual(boxes(OrgThreadModel.optimistic(t, .boxFollowUp(ref.seen), now: Self.now)).open.compactMap(\.ack), [])
    }

    /// Words of the node that no reply of the thread records stand on the card with their own key.
    func testWordsNoReplyRecordsAreNeverLost() throws {
        let t = try thread("answered", "read", served: ["rp-000000000051": "acknowledged"],
                           his("ffff01", "09:00", "Is the gate dry?", req: 1, reply("51", "A1", "09:05", "It is dry.", read: true)),
                           his("ffff02", "09:10", "And the fence?", req: 2, answered: ("09:20", "The fence needs a day.")))
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.text), ["The fence needs a day."])
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["tm-ffff02"])
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswers([b.open[0].ack!])), now: Self.now)
        XCTAssertEqual(boxes(after).open.compactMap(\.ack), [])
        XCTAssertEqual(after.closed?.how, "acked", "nothing left: the card greys whole, drawn as it was")
        // With another reply still his to read, only that box greys, where it stands.
        var more = t
        more.messages[0].replies?.list.append(.init(id: "rp-000000000052", name: "A2", at: "2026-12-23T09:15:00.000Z", text: "Paint it on Friday.", kind: "update"))
        more.status5?.messages?["rp-000000000052"] = "read"
        let one = OrgThreadModel.optimistic(more, .edit(.ackAnswers([b.open[0].ack!])), now: Self.now)
        XCTAssertEqual(boxes(one).open.compactMap { $0.ack?.id }, ["#1 A2"], "the newest, read, stays with no key")
        XCTAssertEqual(boxes(OrgAckStay.asAtPress(one, more, boxes: ["tm-ffff02"])).open.map { $0.ack?.id }, ["#1 A2", "tm-ffff02"], "greyed where it stands")
        // A server that numbers no request keeps no reply: the old boxes draw the card.
        let bare = try thread("answered", "read", served: [:], his("ffff03", "09:10", "And the fence?", req: 1, answered: ("09:20", "The fence needs a day.")))
        XCTAssertFalse(boxes(bare).byReply)
        XCTAssertEqual(boxes(bare).open.map(\.text), ["The fence needs a day."])
    }

    // MARK: - A long reply, and the card's own `reply`

    /// 4300 characters of one reply, and its last sentence.
    static let end = "The last bed is dry \u{6D47}\u{6C34}."
    static let long = String((String(repeating: "Bed nine wants water. ", count: 200)).prefix(4300 - end.count - 1)) + " " + end
    /// The card's `reply` for `words`, as a list read has it (its head alone), or with all of it beside.
    static func summary(_ words: String, at: String, whole: Bool = true) -> String {
        guard words.count > 2000 else { return #","reply":"\#(words)","replyAt":"2026-12-23T\#(at):00.000Z""# }
        let head = words.prefix(1999) + "\u{2026}"
        return #","reply":"\#(head)","replyAt":"2026-12-23T\#(at):00.000Z","replyKey":"\#(OrgThreadEntries.replyKeyOf(String(head)))""# + (whole ? #","replyWhole":"\#(words)""# : "")
    }

    func testALongReplyIsDrawnToItsLastWord() throws {
        XCTAssertEqual(Self.long.count, 4300)
        for whole in [false, true] {
            let b = boxes(try thread("answered", "read", served: ["rp-000000000091": "read"], opener: Self.summary(Self.long, at: "09:10", whole: whole),
                                     his("abcd01", "09:00", "Which beds are dry?", req: 1, reply("91", "A1", "09:10", Self.long, kind: "answer", from: "answer"))))
            XCTAssertEqual(b.open.map { OrgThreadRequestTitle.of($0).text }, [Self.long], "whole \(whole)")
            XCTAssertTrue(b.earlier.isEmpty)
            XCTAssertFalse(b.anyCut, "nothing is left to read")
        }
    }

    /// Words no message holds come cut in a list read: their box says so, which is what has the card read its thread whole.
    func testWordsOfNoMessageThatCameCutAskForTheRest() throws {
        func card(whole: Bool) throws -> OrgThread {
            var t = try thread("answered", "read", served: ["rp-000000000091": "acknowledged"], opener: Self.summary(Self.long, at: "09:20", whole: whole),
                               his("abcd01", "09:00", "Is the gate shut?", req: 1, reply("91", "A1", "09:05", "It is shut.", read: true)),
                               his("abcd02", "09:06", "And the shed?", req: 2, answered: ("09:10", whole ? "The shed is open, for the paint has to dry." : "The shed is open,\u{2026}")))
            if !whole { t.messages[1].answer?.clipped = true }
            t.status5?.unrecorded = ["description": "read", "tm-abcd02": "acknowledged"]
            return t
        }
        let listed = try card(whole: false), b = boxes(listed)
        XCTAssertEqual(b.open.map(\.cut), [true])
        XCTAssertEqual(b.earlier.filter(\.cut).map(\.key), ["tm-abcd02"])
        let filled = boxes(listed.filled(from: try card(whole: true)))
        XCTAssertEqual(filled.open.map(\.text), [Self.long])
        XCTAssertFalse(filled.anyCut)
        // A decision no message holds, and a server that names no reply: the same.
        let asks = try thread("needs", "decide", served: ["decision": "decide"], opener: Self.summary(Self.long, at: "09:20", whole: false), his("abcd01", "09:00", "Which bed first?", req: 1))
        XCTAssertEqual(boxes(asks, decision: true).decision?.cut, true)
        XCTAssertEqual(OrgThreadBoxes.of(listed, shared: [], decision: false, now: Self.now).open.first { $0.key == "description" }?.cut, true)
    }

    /// After the agent made several replies one, the card's `reply` can still be the old words: the message is drawn, never those.
    func testOldWordsInTheCardsReplyAreNotDrawnOverTheMessage() throws {
        let old = "The gate opens at eight.\\n\\nThe path is wet.", new = "The gate opens at nine and the path is dry."
        func card(_ state: String = "answered") throws -> OrgThread {
            try thread(state, "read", served: ["rp-000000000092": "acknowledged", "rp-000000000093": "read"], opener: Self.summary(old, at: "09:10"),
                       his("abcd01", "09:00", "When does it open?", req: 1,
                           reply("92", "A1", "09:05", "The gate opens at eight. Bring the key.", kind: "answer", from: "answer", read: true), reply("93", "A2", "09:30", new)))
        }
        for state in ["answered", "working", "pending"] {
            let b = boxes(try card(state))
            XCTAssertEqual(b.open.map(\.text), [new], state)
            XCTAssertEqual(b.earlier.map(\.text), ["The gate opens at eight. Bring the key."], state)
        }
        // Where the server says no message holds them they are kept, at their own time: never the newest.
        var t = try card()
        t.status5?.unrecorded = ["description": "acknowledged"]
        XCTAssertEqual(boxes(t).open.map(\.text), [new])
        XCTAssertEqual(boxes(t).earlier.last?.key, "summary-description")
        // A server before that list names their box, while he has not read them.
        t = try card()
        t.status5?.boxes = ["description": "read"]
        XCTAssertEqual(boxes(t).open.map { $0.ack?.id }, ["description", "#1 A2"])
        // A decision a message holds is that message.
        let asks = try thread("needs", "decide", served: ["rp-000000000094": "decide"], opener: Self.summary(old, at: "09:10"),
                              his("abcd01", "09:00", "When does it open?", req: 1, reply("94", "A1", "09:30", "Eight or nine?", kind: "ask", from: "ask")))
        XCTAssertEqual(boxes(asks, decision: true).decision?.text, "Eight or nine?")
        XCTAssertTrue(boxes(asks, decision: true).open.isEmpty)
    }

    func testAPressSendsTheReplyByItsNameAndItsWords() throws {
        func sent(_ seen: OrgThreadAckSeen...) throws -> [String: [[String: AnyHashable]]] {
            let data = try JSONEncoder().encode(OrgThreadEdit.ackAnswers(seen).body)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: [[String: AnyHashable]]])
        }
        let at = "2026-12-23T09:10:00.000Z"
        XCTAssertEqual(try sent(.init(id: "#5 A3", at: at, words: "Yes.", copies: [.init(id: "mx1a-9f#12 B2", at: at, words: "Yes.")])),
                       ["ack_replies": [["req": 5, "name": "A3", "words": "Yes."], ["req": 12, "node": "mx1a-9f", "name": "B2", "words": "Yes."]]])
        XCTAssertEqual(try sent(.init(id: "tm-aaaa01", at: at)), ["ack_answers": [["id": "tm-aaaa01", "at": AnyHashable(at)]]], "an older server's card")
        for id in ["tm-aaaa01", "opener", "description", OrgAckStay.decisionBox, "#5", "#x A1", "#5 "] { XCTAssertFalse(OrgThreadItems.isReply(id), id) }
    }

    func testOnePressNamesNoMoreThanTheServerTakes() throws {
        let many = (10..<70).map { reply("\($0)", "A\($0)", "09:\($0 % 50 + 10)", "News \($0).") }.joined(separator: ",")
        let t = try thread("working", "read", served: [:], #"{"id":"tm-ffff01","at":"2026-12-23T09:00:00.000Z","text":"q","req":1,"replies":[\#(many)]}"#)
        guard case .reads(let seen)? = OrgKeysBelow.ackAll(boxes(t), closed: false, greyed: []) else { return XCTFail("no key") }
        XCTAssertEqual(seen.count, 50)
    }

    func testTheLastPressClosesTheCard() throws {
        let after = try press(try several(), "#1 A3", "#1 A4", "#2 A1")
        XCTAssertEqual(after.closed?.how, "acked")
        XCTAssertEqual(OrgThreadItems.left(after), nil)
    }

    func testTheLastPressOnWorkInProgressPutsItBackWithIt() throws {
        let t = try thread("working", "read", served: ["rp-000000000031": "read"],
                           his("dddd01", "09:00", "Paint the fence.", req: 1, reply("31", "A1", "09:10", "The first coat is on.")))
        let after = try press(t, "#1 A1")
        XCTAssertNil(after.closed)
        XCTAssertEqual(after.status5?.thread, "wip")
        XCTAssertEqual(OrgThreadModel.statusGroup(after, now: Self.now), .working)
    }

    // MARK: - His words on one reply

    func testAReplyNamesTheOneReplyItAnswers() throws {
        let t = try several()
        let b = boxes(t).open[0]
        let ref = OrgKeysBelow.replyRef(b, reads: true)
        XCTAssertEqual(ref, .init(re: "tm-aaaa01", at: "2026-12-23T09:10:00.000Z", reply: "A3", ack: "#1 A3"))
        let after = OrgThreadModel.optimistic(t, .boxFollowUp(ref.seen), now: Self.now)
        XCTAssertEqual(boxes(after).open.compactMap { $0.ack?.id }, ["#1 A4", "#2 A1"])
    }

    // MARK: - The wire

    func testAReplyOfAnotherShapeIsDroppedNeverTheThread() throws {
        let t = try thread("working", "read", served: [:],
                           #"{"id":"tm-eeee01","at":"2026-12-23T09:00:00.000Z","text":"q","replies":[{"id":7},\#(reply("41", "A1", "09:10", "Yes."))]}"#)
        XCTAssertEqual(t.messages[0].replies?.list.map(\.name), ["A1"])
        let again = try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t))
        XCTAssertEqual(again, t, "kept for the next cold open")
    }

    @MainActor
    func testTheServersStatusSaysWhetherOneReplyCanBeRead() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "OrgThreadItemsTests"))
        defaults.removePersistentDomain(forName: "OrgThreadItemsTests")
        func make() -> ServerClientSettings { ServerClientSettings(defaults: defaults, fetch: { throw URLError(.timedOut) }, currentServer: { "http://walnut.test" }) }
        func status(_ features: String) throws -> ServerStatus {
            try JSONDecoder().decode(ServerStatus.self, from: Data(#"{"mode":"LIVE","cloud":false,"version":"1","serverTime":"t"\#(features)}"#.utf8))
        }
        let s = make()
        XCTAssertFalse(s.acksByReply)
        s.heard(try status(#","capabilities":["asks","thread-ack-by-name"]"#))
        XCTAssertTrue(s.acksByReply)
        XCTAssertTrue(make().acksByReply, "a card opens as it was drawn last")
        s.heard(try status(""))
        XCTAssertFalse(make().acksByReply)
    }
}
