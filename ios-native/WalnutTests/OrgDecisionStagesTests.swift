import XCTest
@testable import Walnut

/// The card of a decision he makes, on the real server's own answers before his press and after it
/// (`ThreadDecisionStages`, made by tests/e2e/phone-decision-stages.test.ts). 2026-12-26: a later answer stood on the
/// card, the server served the kept question as its summary and, once he picked, that answer again: the card took its
/// time for news and was drawn anew under his finger.
final class OrgDecisionStagesTests: XCTestCase {
    /// Case, his card in it, the moment he pressed at, the next one, and whether another message waits for him there.
    private static let picks = [("1a", "asks", "after-the-answer", "after-his-pick", true),
                                ("2a", "picked", "asked", "after-his-pick", false),
                                ("3", "asks", "asked", "after-the-first-pick", false),
                                ("3", "asks", "after-the-first-pick", "after-the-second-pick", false)]

    func testWhatStoodOnTheCardAtHisPickIsNoNews() throws {
        for (name, card, before, after, owed) in Self.picks {
            let was = try row(name, card, before), now = try row(name, card, after)
            var s = OrgAckStay.Stays()
            s.choose(was, word: "Chose", owed: owed, at: Date())
            s.settle([now])
            XCTAssertTrue(s.heldByChoice(was.id), "\(name), \(before): the card is drawn anew after his pick")
            XCTAssertEqual(s.drawn([now]).first?.options, was.options, "\(name), \(before): its choices are not those he picked from")
        }
    }

    /// The same replies filed under his own words from a box's field, which wait for an answer of their own.
    func testRepliesUnderHisWordsFromABoxAreNoNewsEither() throws {
        func moved(_ stage: String) throws -> OrgThread {
            var t = try row("1a", "asks", stage)
            let replies = try XCTUnwrap(t.opener?.replies), at = try XCTUnwrap(t.opener?.at)
            var his = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"tm-aaaa01","at":"\#(at)","text":"Price the wood","inBox":true}"#.utf8))
            his.replies = replies
            t.opener?.replies = nil
            t.messages.append(his)
            return t
        }
        let was = try moved("after-the-answer")
        XCTAssertFalse(OrgAckStay.newerForHim(try moved("after-his-pick"), was: was))
    }

    /// The same card with a message that came after his pick.
    func testAMessageAfterHisPickIsNews() throws {
        for (name, card, before, after, owed) in Self.picks {
            let was = try row(name, card, before)
            var now = try row(name, card, after)
            let late = OrgThreadReply(id: "rp-000000000009", name: "A9", at: "2099-01-01T00:00:00.000Z", text: "The gate is shut.", kind: "answer")
            let stood = now.opener?.replies?.list ?? []
            now.opener?.replies = OrgThreadReplies(stood + [late])
            var s = OrgAckStay.Stays()
            s.choose(was, word: "Chose", owed: owed, at: Date())
            s.settle([now])
            XCTAssertFalse(s.heldByChoice(was.id), "\(name), \(before): a message that came after his pick is not shown")
        }
    }

    /// The question stands over its own words also once it is answered, and while another one has the card's choices.
    func testAQuestionKeepsItsTitle() throws {
        for (name, stage, asked) in [("1a", "asked", ["Larch or oak for the raised bed?"]), ("1a", "after-his-pick", ["Larch or oak for the raised bed?"]),
                                     ("1a", "after-his-acknowledge", ["Larch or oak for the raised bed?"]),
                                     ("3", "asked", ["Cut the hedge before spring?", "Move the path to the south side?"]),
                                     ("3", "after-the-second-pick", ["Cut the hedge before spring?", "Move the path to the south side?"])] {
            let t = try row(name, "asks", stage)
            let b = try XCTUnwrap(OrgThreadItems.boxes(t, decides: t.state == "needs"))
            let all = [b.decision].compactMap { $0 } + b.open + b.earlier
            XCTAssertEqual(all.compactMap { $0.asks(on: t) }.sorted(), asked, "\(name), \(stage)")
        }
        // A question with none beside its words has them alone.
        let t = try row("4", "asks", "after-the-answer")
        XCTAssertNil(try XCTUnwrap(OrgThreadItems.boxes(t, decides: true)?.decision).asks(on: t))
    }

    /// Two questions wait on his card, which holds the words and choices of the one it names: that one put aside, the other
    /// still stands as its own words, on today's page and the lighter one. 2026-12-27: it was drawn with the other's choices.
    func testAQuestionPutAsideLeavesItsChoicesToNoOther() throws {
        for (stage, aside) in [("asked", false), ("asked", true), ("after-the-first-pick", false), ("after-the-first-pick", true)] {
            func questions(_ t: OrgThread) -> [OrgThreadReply] { (t.opener?.replies?.list ?? []).filter { $0.kind == "ask" } }
            let t = try row("3", "asks", stage), asks = questions(t)
            let own = try XCTUnwrap(asks.first { $0.askId == t.askId }, stage), other = try XCTUnwrap(asks.first { $0.askId != t.askId }, stage)
            XCTAssertTrue(OrgThreadItems.isCards(own, t), stage)
            XCTAssertFalse(OrgThreadItems.isCards(other, t), stage)
            func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
                OrgThreadBoxes.of(t, shared: [], decision: true, now: Date(), byReply: true, aside: aside)
            }
            XCTAssertEqual(boxes(t).decision?.named?.reply, own.name, stage)
            let put = OrgThreadItems.snoozing(t, id: try XCTUnwrap(own.id), until: "2099-01-01T00:00:00.000Z", now: "2026-12-27T15:00:00.000Z")
            XCTAssertTrue(OrgThreadItems.isCards(try XCTUnwrap(questions(put).first { $0.id == own.id }), put), stage)
            let b = boxes(put)
            XCTAssertNil(b.decision, "\(stage): the one he put aside asks him still, or another has its choices")
            if stage == "asked" { XCTAssertEqual(b.open.first { $0.named?.reply == other.name }?.status, "decide") }
        }
    }

    /// Two questions on one card, answered one after the other: each press shows at once and stands, though the card is held as
    /// it was at the first, and though the server files his second answer under a name the phone does not know. A read taken
    /// after the server took it that still lists the question makes it his to decide again, where it stands.
    func testASecondPickShowsAtOnceAndStands() throws {
        let look = OrgLightCard.Visit(), pressed = Date(), t = try row("3", "asks", "asked")
        var stays = OrgAckStay.Stays()
        func card(_ live: OrgThread, _ sent: [OrgThreadSent]) throws -> OrgLightCard { try light(live, &stays, sent, look) }
        func waiting(_ c: OrgLightCard) -> [OrgLightCard.Row] { c.rows.filter { $0.state == .decides } }
        func pick(_ r: OrgLightCard.Row, _ option: Int, key: String) throws -> OrgThreadSent { try press(r, option, key: key, on: t, look) }
        XCTAssertEqual(waiting(try card(t, [])).count, 2)
        let first = try XCTUnwrap(waiting(try card(t, [])).first { $0.decision?.cards == true })
        stays.choose(t, word: OrgAckStay.choseWord("Yes"), owed: true, at: pressed)
        let one = try pick(first, 0, key: "k-1"), live = try row("3", "asks", "after-the-first-pick"), left = waiting(try card(live, [one]))
        XCTAssertEqual(left.map { $0.decision?.question }, ["Move the path to the south side?"])
        var two = try pick(try XCTUnwrap(left.first), 1, key: "k-2")
        XCTAssertTrue(waiting(try card(live, [one, two])).isEmpty, "his second press does not show")
        two.takenAt = pressed
        for (stage, asked, says) in [("after-the-first-pick", -5.0, "the read is older than his press"), ("after-the-second-pick", 5, "the server has it under another name")] {
            let live = try row("3", "asks", stage), read = [one, two].compactMap { $0.read(asked: pressed + asked, live: live, drawn: live) }
            let c = try card(live, read), answered = c.rows.first { $0.box.key == left[0].box.key }
            XCTAssertTrue(waiting(c).isEmpty, "\(says): his second press springs back")
            XCTAssertEqual(answered?.state.ended?.word, "Chose No", says)
            XCTAssertEqual(answered?.state.ended?.chosen, "o2", says)
        }
        let read = [one, two].compactMap { $0.read(asked: pressed + 5, live: live, drawn: live) }, c = try card(live, read)
        XCTAssertEqual(waiting(c).map(\.box.key), [left[0].box.key], "the server lists it still, and nothing on the card asks it")
        XCTAssertEqual(waiting(c).map(\.decision), [left[0].decision])
        XCTAssertEqual(OrgLight.count(c.replies(of: live), decides: true), 1)
        XCTAssertEqual(c.rows.map(\.box.key), try card(live, [one, two]).rows.map(\.box.key), "it left its place")
    }

    /// Both his questions have a "Yes": his answer names the one he pressed it on, to the server too, and an older one goes to the
    /// reply that asks it. One in its place since, in the same words, is another question.
    func testHisAnswerNamesTheQuestionHePressedItOn() throws {
        var stays = OrgAckStay.Stays()
        let t = try row("3", "asks", "asked"), c = try light(t, &stays, [], .init()), rows = c.rows.filter { $0.state == .decides }
        let own = try XCTUnwrap(rows.first { $0.decision?.cards == true }), other = try XCTUnwrap(rows.first { $0.decision?.cards == false })
        XCTAssertEqual(own.decision?.asked, .init(id: "ask-73w5m5"))
        XCTAssertEqual(own.decision?.asked.press("Yes"), .init(ask: "ask-73w5m5", pick: "Yes"))
        XCTAssertEqual(other.decision?.asked, .init(id: "ask-mugfip", to: .init(re: "opener", at: nil, reply: "A4")))
        XCTAssertNil(other.decision?.asked.press("Yes"), "the reply it goes to says which question it is")

        let press = own.decision?.asked.press("Yes")
        let body = WalnutAPI.ThreadFollowUpBody(text: "Yes", images: nil, messageId: "m-1", threadId: t.id, threadRe: nil, threadReAt: nil, threadReplies: nil,
                                                threadAsk: press?.ask, threadPick: press?.pick, threadDrewTo: "2026-12-23T09:12:00.000Z")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: String])
        XCTAssertEqual(sent, ["text": "Yes", "messageId": "m-1", "threadId": t.id, "threadAsk": "ask-73w5m5", "threadPick": "Yes",
                              "threadDrewTo": "2026-12-23T09:12:00.000Z"])

        func words(_ asked: OrgThreadAsked) -> OrgLightWriting {
            .init(what: .answer, card: t.id, box: own.box.key, reply: OrgLightCard.drawn(own.box, t), asked: own.decision?.question, names: asked, draftKey: "d")
        }
        XCTAssertEqual(c.takes(words(.init(id: "ask-73w5m5")), on: t)?.box.key, own.box.key)
        XCTAssertNil(c.takes(words(.init(id: "ask-gone01")), on: t))
    }

    /// The same words for another question, or to another reply, are another send; the same ones again are the same.
    func testEachQuestionsAnswerIsASendOfItsOwn() {
        let one = OrgThreadAsked.attempt(draft: "card", question: "ask-1"), print = "No"
        let id = SendAttemptIds.id(one, fingerprint: print)
        XCTAssertEqual(SendAttemptIds.id(OrgThreadAsked.attempt(draft: "card", question: "ask-1"), fingerprint: print), id, "a second try of the same send")
        for other in [OrgThreadAsked.attempt(draft: "card", question: "ask-2"),
                      OrgThreadAsked.attempt(draft: "card", question: nil, to: .init(re: "opener", at: nil, reply: "A2")),
                      OrgThreadAsked.attempt(draft: "card", question: nil, to: .init(re: "opener", at: nil, reply: "A4"))] {
            XCTAssertNotEqual(SendAttemptIds.id(other, fingerprint: print), id, "\(other): the server drops it as the one before")
        }
        XCTAssertNotEqual(OrgThreadAsked.attempt(draft: "card", question: nil, to: .init(re: "opener", at: nil, reply: "A2")),
                          OrgThreadAsked.attempt(draft: "card", question: nil, to: .init(re: "opener", at: nil, reply: "A4")))
        SendAttemptIds.taken(one, id: id)
    }

    /// Today's page draws one question with choices: with the card's own put aside, the one that waits, with its own.
    func testWithTheCardsOwnPutAsideTheOneThatWaitsAsks() throws {
        let t = try row("3", "asks", "asked"), own = try XCTUnwrap(t.opener?.replies?.list.first { $0.askId == t.askId })
        XCTAssertEqual(OrgThreadItems.asking(t).0, t)
        XCTAssertEqual(OrgThreadItems.asking(t).1, .init(id: t.askId))
        let put = OrgThreadItems.snoozing(t, id: try XCTUnwrap(own.id), until: "2099-01-01T00:00:00.000Z", now: "2026-12-27T15:00:00.000Z")
        let (asks, asked) = OrgThreadItems.asking(put), b = drawn(asks)
        XCTAssertEqual(asked, .init(id: "ask-mugfip", to: .init(re: "opener", at: nil, reply: "A4")))
        XCTAssertEqual(b.decision?.named?.reply, "A4", "the one that waits has no choices")
        XCTAssertEqual(asks.ask, "Move the path to the south side?")
        XCTAssertEqual(asks.options?.map(\.label), ["Yes", "No"])
        XCTAssertEqual(b.open.filter { $0.named?.reply == "A2" }.map(\.status), ["wait"], "the one he put aside is gone, or asks him still")
    }

    /// Another option is his while the agent wrote nothing after his pick, by the server's own rule (src/core/org/thread-repick.ts).
    func testAnotherOptionIsHisTillTheAgentWrites() throws {
        let hedge = "ask-73w5m5", path = "ask-mugfip", t = try row("3", "asks", "after-the-second-pick"), late = "2099-01-01T00:00:00.000Z"
        XCTAssertEqual(OrgThreadRepick.place(hedge, on: t), .init(re: "opener", at: nil, reply: "A2"))
        XCTAssertEqual(OrgThreadRepick.place(path, on: t), .init(re: "opener", at: nil, reply: "A4"))
        XCTAssertNil(OrgThreadRepick.place(hedge, on: try row("3", "asks", "asked")), "he picked nothing yet")
        XCTAssertNil(OrgThreadRepick.place(hedge, on: try row("3", "asks", "after-the-first-pick")), "another question of the card waits")

        func with(_ change: (inout OrgThread) -> Void) -> OrgThreadBoxes.Ref? { var t = t; change(&t); return OrgThreadRepick.place(hedge, on: t) }
        func reply(by: String?) -> OrgThreadReply { .init(id: "rp-000000000009", name: "A9", at: late, text: "It is cut.", kind: "update", by: by) }
        let stood = t.opener?.replies?.list ?? [], asker = try XCTUnwrap(stood.first { $0.askId == hedge }?.by)
        XCTAssertNil(with { $0.opener?.replies = .init(stood + [reply(by: asker)]) }, "the agent wrote a reply")
        XCTAssertNil(with { $0.opener?.replies = .init(stood + [reply(by: nil)]) }, "words with no writer are the agent's")
        XCTAssertNotNil(with { $0.opener?.replies = .init(stood + [reply(by: "task:another")]) }, "another task's words are no act on it")
        XCTAssertNil(with { $0.updatedAt = late; $0.by = asker }, "the agent wrote where it stands")
        XCTAssertNotNil(with { $0.updatedAt = late; $0.by = "human" }, "he did something else to the card")
        XCTAssertNil(with { $0.replyAt = late }, "the agent wrote the card's words")
        XCTAssertNil(with { $0.closed = .init(how: "done", at: late, by: "human") })
        XCTAssertNil(with { t in for i in t.messages.indices { t.messages[i].via = "letter" } }, "a letter holds it")
    }

    /// He changes his pick: the new one reads "Chose" at once, no choice moves or goes, and it goes to the reply that asks it.
    /// Refused, the first stands again and says so. Once the agent wrote, no other can be pressed. In a card drawn as at his press.
    func testAChangedPickShowsAtOnceAndARefusedOneGoesBack() throws {
        var look = OrgLightCard.Visit(), stays = OrgAckStay.Stays()
        let asked = try row("3", "asks", "asked"), live = try row("3", "asks", "after-the-second-pick")
        let before = try light(asked, &stays, [], look).rows.filter { $0.state == .decides }
        stays.choose(asked, word: OrgAckStay.choseWord("Yes"), owed: true, at: Date())
        for r in before {
            let first = try press(r, 0, key: "k-1", on: asked, look)
            func now(_ live: OrgThread, _ sent: [OrgThreadSent]) throws -> OrgLightCard.Row {
                try XCTUnwrap(try light(live, &stays, sent, look).rows.first { $0.box.key == r.box.key })
            }
            XCTAssertNil(try now(asked, [first]).change, "the server has no pick of his yet")
            let one = try now(live, [first]), to = try XCTUnwrap(one.change, "no other can be pressed: \(r.name)")
            XCTAssertEqual(one.state.ended?.chosen, "o1")
            let two = try now(live, [first, try press(one, 1, key: "k-2", on: asked, look)])
            XCTAssertEqual(two.state.ended?.chosen, "o2", "his second press does not show")
            XCTAssertEqual(two.state.ended?.word, "Chose No")
            XCTAssertEqual(two.decision, one.decision, "a choice moved")

            let body = WalnutAPI.ThreadFollowUpBody(text: "No", images: nil, messageId: "m-1", threadId: live.id, threadRe: to.re, threadReAt: to.at, threadReplies: to.reply)
            let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: String])
            XCTAssertEqual(sent, ["text": "No", "messageId": "m-1", "threadId": live.id, "threadRe": "opener", "threadReplies": r.decision?.cards == true ? "A2" : "A4"])

            look.refused = [OrgLightCard.drawn(r.box, asked)]
            let back = try now(live, [first])
            XCTAssertEqual(back.state.ended?.chosen, "o1", "the first does not stand again")
            XCTAssertEqual(back.state.ended?.refused, true)
            look.refused = []

            var wrote = live
            wrote.messages[0].answer = .init(text: "On it.", at: "2099-01-01T00:00:00.000Z", interim: true)
            XCTAssertNil(OrgThreadRepick.place("ask-73w5m5", on: wrote))
        }
    }

    /// On a page made anew his changed pick is the question's one word: neither pick is a line of his own.
    func testAPickHeChangedIsNoLineOfHisOwn() throws {
        var t = try row("3", "asks", "after-the-second-pick")
        let first = try XCTUnwrap(t.messages.first { $0.text == "Yes" }?.id)
        let changed = #"{"id":"tm-aaaa02","at":"2026-12-27T14:38:00.000Z","text":"No","re":"opener","inBox":true,"repick":{"was":"Yes","options":["Yes","No"],"askId":"ask-73w5m5"}}"#
        XCTAssertEqual(OrgThreadRepick.over(t), [])
        t.messages.append(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(changed.utf8)))
        XCTAssertEqual(OrgThreadRepick.over(t), [first, "tm-aaaa02"])
        // With words or a picture of his it is more than a pick.
        t.messages[t.messages.count - 1].images = ["a.png"]
        XCTAssertEqual(OrgThreadRepick.over(t), [first])
    }

    /// The same words of his that name no question are words of their own: the pick he changed is tied to it by the question's id,
    /// or by the reply both went to.
    func testWordsThatReadLikeTheChangedPickStay() throws {
        func over(_ more: String, _ names: String = "") throws -> Set<String> {
            var t = try row("3", "asks", "asked")
            for json in [#"{"id":"tm-aaaa01","at":"2026-12-27T14:37:59.000Z","text":"Yes","inBox":true\#(more)}"#,
                         #"{"id":"tm-aaaa02","at":"2026-12-27T14:38:00.000Z","text":"No","re":"opener","inBox":true\#(names),"repick":{"was":"Yes","options":["Yes","No"],"askId":"ask-73w5m5"}}"#] {
                t.messages.append(try JSONDecoder().decode(OrgThreadMessage.self, from: Data(json.utf8)))
            }
            return OrgThreadRepick.over(t)
        }
        XCTAssertEqual(try over(""), ["tm-aaaa02"], "it is hidden though nothing ties it to the question")
        XCTAssertEqual(try over(#","re":"opener","reReplies":["A3"]"#, #","reReplies":["A2"]"#), ["tm-aaaa02"], "a reply to another message")
        XCTAssertEqual(try over(#","onQuestion":{"askId":"ask-mugfip","named":true}"#), ["tm-aaaa02"], "an answer to another question")
        XCTAssertEqual(try over(#","onQuestion":{"askId":"ask-73w5m5","named":true}"#), ["tm-aaaa01", "tm-aaaa02"])
        XCTAssertEqual(try over(#","onQuestion":{"askId":"ask-73w5m5"},"pressedReply":true"#), ["tm-aaaa01", "tm-aaaa02"])
        XCTAssertEqual(try over(#","onQuestion":{"askId":"ask-73w5m5"},"picked":true"#), ["tm-aaaa01", "tm-aaaa02"], "a pressed option")
        XCTAssertEqual(try over(#","onQuestion":{"askId":"ask-73w5m5"},"took":{"askId":"ask-73w5m5"}"#), ["tm-aaaa02"], "the question the card asked by then is none he named")
        XCTAssertEqual(try over(#","re":"opener","reReplies":["A2"]"#, #","reReplies":["A2"]"#), ["tm-aaaa01", "tm-aaaa02"])
    }

    /// He answered it on another card: this one says so, what he chose and where, asks nothing and has no key to press.
    func testAQuestionAnsweredOnAnotherCardSaysSoHere() throws {
        for (name, card, before, after, pick, question, line) in [
            ("2a", "other", "asked", "after-his-pick", "Wire", "Wire or wood for the fence?", #"Reason: You answered this on "Spring layout": Wire."#),
            ("2c", "above", "asked", "after-his-answer-below", "Repair", "New pump or repair the old one?", #"Reason: You answered this on "The well" of "Water at the well": Repair."#),
        ] {
            let was = try row(name, card, before), now = try row(name, card, after)
            XCTAssertNil(try XCTUnwrap(OrgThreadItems.boxes(was, decides: true)?.decision).over, "\(name): it says why it is over while it waits")
            let b = try XCTUnwrap(OrgThreadItems.boxes(now, decides: now.state == "needs"))
            XCTAssertNil(b.decision, "\(name): it asks him still")
            let all = b.open + b.earlier, box = try XCTUnwrap(all.first { $0.over != nil }, "\(name): nothing says he answered it")
            XCTAssertEqual(box.over, line)
            XCTAssertEqual(box.did, .chose(pick), name)
            XCTAssertEqual(box.asks(on: now), question, name)
            XCTAssertFalse(all.contains { $0.ack != nil }, "\(name): a key on a card that has nothing for him")
        }
        // The card he picked on says it by his choice alone.
        let picked = try XCTUnwrap(OrgThreadItems.boxes(try row("2a", "picked", "after-his-pick"), decides: false))
        XCTAssertFalse((picked.open + picked.earlier).contains { $0.over != nil })
    }

    /// The same row as the server keeps one the agent took back: its reason, never his answer.
    func testAQuestionTakenBackSaysWhy() throws {
        var t = try row("2a", "other", "after-his-pick")
        let stood = t.opener?.replies?.list ?? []
        t.opener?.replies = OrgThreadReplies(stood.map { r in
            guard r.voidWhy != nil else { return r }
            var r = r
            r.acted = .init(at: r.at, how: "legacy")
            r.voidWhy = "The deer are gone"
            return r
        })
        let b = try XCTUnwrap(OrgThreadItems.boxes(t, decides: false)), box = try XCTUnwrap((b.open + b.earlier).first { $0.over != nil })
        XCTAssertEqual(box.over, "No longer asked: The deer are gone")
        XCTAssertNil(box.did)
    }

    private static let two = "Two rows of beans fit on the south side.", three = "Three rows fit if the path moves by a foot.", seed = "The seed for three rows is 12."
    private static let net = "The net for the beans is ordered.", poles = "The poles are in."
    private static let tap = "The tap of the water butt is changed and holds. The lid is on.", seeds = "I sorted the seed box: eleven kinds are past their year."
    private static let poles7 = "The poles reach the top wire.", nets = "The nets are in and hold."
    private static let labels = "The labels are written.", lid = "The lid fits and is on.", hinge = "The hinge needs a longer screw.", leak = "It leaks at the second joint."
    /// What he has to read on his card at each moment of a case, oldest first, and the message he presses for the next one.
    private static let reading: [(name: String, moments: [(stage: String, unread: [String], press: String?)])] = [
        ("5", [("three-unread", [two, three, seed], seed), ("the-newest-acknowledged", [two, three], two), ("one-left", [three], three), ("all-acknowledged", [], nil)]),
        ("6", [("two-unread", [net, poles], poles), ("only-the-older-update", [net], net), ("all-acknowledged", [], nil)]),
        // Only a line of progress, then the answer; and a message that says what the line under the title says.
        ("7", [("only-progress", [], nil), ("answered", [poles7], poles7), ("all-acknowledged", [], nil)]),
        ("8", [("the-line-alone", [nets], nets), ("all-acknowledged", [], nil)]),
        // Words an older version stored that no message of the card holds: the server lists them (`status5.unrecorded`).
        ("6-old-summary", [("the-old-words-unread", [tap], tap), ("all-acknowledged", [], nil)]),
        ("6-old-post", [("the-old-words-unread", [seeds], seeds), ("all-acknowledged", [], nil)]),
        ("6-old-post-beside", [("both-unread", [seeds, labels], labels), ("the-newer-acknowledged", [seeds], seeds), ("all-acknowledged", [], nil)]),
        ("6-old-answer", [("both-unread", [lid, hinge], hinge), ("the-newer-acknowledged", [lid], lid), ("all-acknowledged", [], nil)]),
        ("6-one-answer-twice", [("the-later-unread", [leak], leak), ("all-acknowledged", [], nil)]),
        // The summary says an answer, and a first post written long before it: one box each.
        ("6-old-answer-summary", [("both-unread", [lid, hinge], lid), ("the-older-acknowledged", [hinge], hinge), ("all-acknowledged", [], nil)]),
        ("6-old-post-summary", [("the-old-words-unread", [seeds], seeds), ("all-acknowledged", [], nil)]),
        // Not numbered yet, as the first list of it is: the server lists nothing and the boxes of old draw both.
        ("6-not-numbered", [("both-unread", [lid, hinge], lid), ("the-older-acknowledged", [hinge], hinge), ("all-acknowledged", [], nil)]),
    ]

    /// Every message he has not read stands open with its own Acknowledge, no text stands twice, what he read stays on the
    /// card, and the head says Needs you while there is one and only then. 2026-12-27: the phone worked out from the word of
    /// a box which of its words are unread; it drew an unread answer as read, and a long one a second time.
    func testEveryUnreadMessageHasItsOwnAcknowledge() throws {
        for (name, moments) in Self.reading {
            for (stage, unread, _) in moments {
                let t = try row(name, "reads", stage), b = drawn(t), when = "\(name), \(stage)", all = (b.open + b.earlier).compactMap(\.text)
                XCTAssertEqual(asking(t), unread, when)
                XCTAssertEqual(Set(all).count, all.count, "\(when): a text stands twice")
                for said in moments[0].unread { XCTAssertTrue(all.contains(said), "\(when): he read it and it is gone: \(said)") }
                let head = OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: b.isEmpty ? nil : b, closed: false, snoozed: false, cardKey: false, whole: true)
                XCTAssertEqual(head?.asksHim, !unread.isEmpty, when)
            }
        }
    }

    /// His press reads that one message at once and no other, what he pressed keeps its place greyed, and the server's next
    /// answer brings nothing back.
    func testAPressReadsThatMessageAloneAndNothingSpringsBack() throws {
        for (name, moments) in Self.reading {
            for (now, next) in zip(moments, moments.dropFirst()) where now.press != nil {
                let was = try row(name, "reads", now.stage), after = try row(name, "reads", next.stage), when = "\(name), \(now.stage)"
                let seen = try XCTUnwrap(drawn(was).open.first { $0.text == now.press }?.ack, when)
                let guess = OrgThreadModel.optimistic(was, .edit(.ackAnswers([seen])), now: Date())
                XCTAssertEqual(asking(guess), next.unread, "\(when): before the server's answer")
                // One closed at his press is drawn whole, as it was. One the server numbers at that press is drawn anew: what he read goes to Earlier.
                let numbered = !was.messages.contains { $0.req == nil }
                for t in numbered ? [guess, after] : [guess] where t.closed == nil {
                    let held = OrgAckStay.asAtPress(t, was, boxes: [seen.id]), all = drawn(held).open.compactMap(\.text)
                    XCTAssertEqual(asking(held), now.unread, "\(when): greyed where it stood")
                    XCTAssertEqual(Set(all).count, all.count, "\(when): a text stands twice")
                }
            }
        }
    }

    /// Both pressed before the server answered the first: his press on the one filed the other as a message of its own.
    func testTwoPressesInARowDrawEachMessageOnce() throws {
        for name in ["6-old-post-beside", "6-old-answer"] {
            let was = try row(name, "reads", "both-unread"), pressed = drawn(was).open.compactMap(\.ack)
            XCTAssertEqual(pressed.count, 2, name)
            let held = OrgAckStay.asAtPress(try row(name, "reads", "all-acknowledged"), was, boxes: Set(pressed.map(\.id)))
            XCTAssertEqual(drawn(held).open.compactMap { $0.ack?.id }, pressed.map(\.id), name)
            let b = drawn(held), all = (b.open + b.earlier).compactMap(\.text)
            XCTAssertEqual(Set(all).count, all.count, "\(name): a text stands twice")
        }
    }

    /// The words a server lists apart from the messages, and only those; one that lists none is an older one, read as before.
    func testOnlyTheWordsTheServerListsStandBesideTheMessages() throws {
        var t = try row("6-one-answer-twice", "reads", "the-later-unread")
        t.status5?.unrecorded = ["description": "acknowledged"]
        XCTAssertFalse(try XCTUnwrap(OrgThreadItems.of(t)).contains { $0.head == "tm-0000000000a6" }, "an answer the server does not name")
        // An older server never lists any, and names them only till he has read them: he can still read them after.
        var old = try row("6-old-summary", "reads", "all-acknowledged")
        old.status5?.unrecorded = nil
        XCTAssertFalse(try XCTUnwrap(OrgThreadItems.of(old)).contains { $0.head == "description" })
        XCTAssertEqual(try XCTUnwrap(OrgThreadItems.of(old, unlisted: true)).filter { $0.head == "description" }.map(\.status), ["acknowledged"])
        // A press that reads another message changes no word of the list.
        let after = OrgThreadItems.reading(t, ids: ["tm-0000000000a6"], now: "2099-01-01T00:00:00.000Z")
        XCTAssertEqual(after.status5?.unrecorded, ["description": "acknowledged"])
    }

    /// Drawn without boxes, a card at work has no Acknowledge of its own: the unread entry's is the key its "Needs you" stands by.
    func testACardWithoutBoxesHasItsEntrysKey() throws {
        var t = try row("6-old-answer", "reads", "both-unread")
        t.state = "working"
        let keys = OrgThreadEntries.ackKeys(OrgThreadEntries.body(t, shared: [], now: Date()), thread: t)
        XCTAssertEqual(keys, 1)
        XCTAssertEqual(OrgKeysBelow.headStatus(served: t.status5?.thread, boxes: nil, closed: false, snoozed: false, cardKey: keys > 0, whole: true), .read)
    }

    /// The texts with an Acknowledge, as the card draws them.
    private func asking(_ t: OrgThread) -> [String] { drawn(t).open.filter { $0.ack != nil }.compactMap(\.text) }
    private func drawn(_ t: OrgThread) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Date(), byReply: true)
    }

    /// The lighter page's card of `live`, held as his presses in `stays` hold it.
    private func light(_ live: OrgThread, _ stays: inout OrgAckStay.Stays, _ sent: [OrgThreadSent], _ look: OrgLightCard.Visit) throws -> OrgLightCard {
        stays.settle([live])
        let now = Date(), t = try XCTUnwrap(stays.drawn([live]).first), sent = OrgThreadSent.standing(sent, on: t, live: live)
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: true, now: now, byReply: true, sent: sent, aside: true)
        var x = OrgLightCard.Input(thread: t, live: live, boxes: boxes, now: now, sent: sent, visit: look)
        x.stay.chose = stays.choseWord(t.id, box: true)
        x.place = .init(lines: [], shown: Set((boxes.open + [boxes.decision].compactMap { $0 }).map(\.key)))
        return OrgLightCard.of(x)
    }
    /// His press on choice `option` of `r`.
    private func press(_ r: OrgLightCard.Row, _ option: Int, key: String, on t: OrgThread, _ look: OrgLightCard.Visit) throws -> OrgThreadSent {
        let o = try XCTUnwrap(r.decision?.options[option])
        var s = OrgThreadSent(o.label, on: t, ref: nil, says: OrgLightCard.on(r.box, of: t, option: o, visit: look.id), now: Date())
        s.key = key
        return s
    }

    /// The card `name` of a case as the phone reads it at `stage`.
    private func row(_ caseName: String, _ name: String, _ stage: String) throws -> OrgThread {
        let cases = try ThreadDecisionStages.json.split(separator: "\n").map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
        }
        let one = try XCTUnwrap(cases.first { $0["name"] as? String == caseName }, "no case \(caseName)")
        let id = try XCTUnwrap((one["cards"] as? [String: String])?[name])
        let at = try XCTUnwrap((one["stages"] as? [[String: Any]])?.first { $0["name"] as? String == stage }, "no moment \(stage)")
        let rows = try XCTUnwrap((at["open"] as? [String: Any])?["threads"] as? [[String: Any]])
        let row = try XCTUnwrap(rows.first { $0["id"] as? String == id }, "\(caseName), \(stage): the card is not in the list")
        return try JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: row))
    }
}
