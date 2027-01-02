import XCTest
@testable import Walnut

/// A card of the lighter Threads page (`OrgLightCard`): what stands whole on it and what each asks, what a press leaves in its
/// place, which replies are one Request, and what stands behind a line of handled ones.
final class OrgLightCardTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-23T10:00:00.000Z")!

    private func reply(_ n: String, _ name: String, _ at: String, _ text: String, kind: String = "answer", more: String = "") -> String {
        #"{"id":"rp-\#(n)","name":"\#(name)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","kind":"\#(kind)","from":"answer"\#(more)}"#
    }
    private func his(_ id: String, _ at: String, _ text: String, req: Int, _ replies: String...) -> String {
        #"{"id":"tm-\#(id)","at":"2026-12-23T\#(at):00.000Z","text":"\#(text)","via":"chat","req":\#(req),"replies":[\#(replies.joined(separator: ","))]}"#
    }
    private func thread(_ state: String, _ status: String, _ served: [String: String], more: String = "", named: String = "tm-", _ messages: [String]) throws -> OrgThread {
        let words = served.map { #""\#($0.key)":"\#($0.value)""# }.joined(separator: ",")
        let requests = #","requests":[{"ids":["tm-1"],"title":"Sorting the samples"},{"ids":["tm-2"],"title":"Which sample is first"},{"ids":["tm-3"],"title":"Netting the plums"}]"#
        let json = #"{"id":"th-1","title":"The sample list","state":"\#(state)","one_card":true,"createdAt":"2026-12-23T08:00:00.000Z","updatedAt":"2026-12-23T09:50:00.000Z"\#(requests)\#(more),"messages":[\#(messages.joined(separator: ","))],"status5":{"thread":"\#(status)","boxes":{},"messages":{\#(words)}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.replacingOccurrences(of: #""tm-"#, with: "\"" + named).utf8))
    }

    /// Two replies to read, the first one already read when `read` is set. `named`: what the ids of his messages begin with.
    private func two(read: Bool = false, named: String = "tm-") throws -> OrgThread {
        try thread("answered", "read", ["rp-1": read ? "acknowledged" : "read", "rp-2": "read"], named: named, [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list.", more: read ? #","acted":{"at":"2026-12-23T09:20:00.000Z","how":"ack"}"# : "")),
            his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The second one.")),
        ])
    }

    /// The card's own question is the newer of two that wait; the older one is on a message before it.
    /// `ids`: each names its decision, and the card the one it waits on, as the server has it since it numbers them.
    private func questions(ids: Bool = false) throws -> OrgThread {
        func id(_ name: String) -> String { ids ? #","askId":"ask-\#(name)""# : "" }
        return try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"],
                   more: #"\#(id("first")),"ask":"Which one?","options":[{"id":"o1","label":"Sample one"},{"id":"o2","label":"Sample two","recommended":true}]"#, [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Top or bottom?", kind: "ask", more: #"\#(id("water")),"ask":"Top or bottom?","options":["Top","Bottom"]"#)),
            his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The first is long, the second is short.", kind: "ask", more: #"\#(id("first")),"ask":"Which one?","options":["Sample one","Sample two"]"#)),
        ])
    }

    private func input(_ t: OrgThread, first: Bool = false, sent: [OrgThreadSent] = [], _ change: (inout OrgLightCard.Input) -> Void = { _ in }) -> OrgLightCard.Input {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true, sent: sent, aside: true)
        var x = OrgLightCard.Input(thread: t, boxes: boxes, now: Self.now, sent: sent, visit: look)
        change(&x)
        let quiet = OrgLightCard.quiet(x)
        // As `OrgDrawnOpen.draw` has it: drawn first now, or drawn whole from before.
        x.place = .init(lines: first ? quiet : [], shown: Set(((boxes.decision.map { [$0] } ?? []) + boxes.open).map(\.key)))
        return x
    }

    /// His look at the page.
    private let look = OrgLightCard.Visit()

    /// What he sent from here on the reply in `box` of `t`; `filed`: the message of the thread it is by now.
    private func sent(_ text: String, on t: OrgThread, _ box: String, said: String? = nil, option: OrgThread.Option? = nil, filed: String? = nil) throws -> OrgThreadSent {
        let rows = OrgLightCard.of(input(t)).rows
        let row = try XCTUnwrap(rows.first { $0.box.key == box })
        var s = OrgThreadSent(text, on: t, ref: nil, says: OrgLightCard.on(row.box, of: t, said: said, option: option, visit: look.id), now: Self.now)
        s.filed = filed
        if filed != nil { s.message = nil }
        return s
    }

    func testEachReplyToReadStandsWholeUnderItsTitleWithItsOwnKeys() throws {
        let c = OrgLightCard.of(input(try two(), first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Sorting the samples", "Which sample is first"])
        XCTAssertEqual(c.rows.map(\.titled.title), ["Sorting the samples", "Which sample is first"])
        XCTAssertTrue(c.rows.allSatisfy { if case .reads = $0.state { return true } else { return false } })
        XCTAssertTrue(c.past.isEmpty)
        XCTAssertTrue(c.waits)
        XCTAssertEqual(c.requests.map(\.title), ["Sorting the samples", "Which sample is first"])
        XCTAssertEqual(c.replies(of: try two()).map(\.asks), [.acknowledge, .acknowledge])
    }

    /// The grey line about a Request stands under its title, unless the card's own line says it.
    func testTheLineAboutARequestStandsUnderItsTitle() throws {
        var t = try two()
        t.requests?.list[0].about = "How much water the beds need in July"
        t.requests?.list[1].about = "Which wood lasts"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.titled.about), ["How much water the beds need in July", "Which wood lasts"])
        t.latest = "Which wood lasts"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.titled.about), ["How much water the beds need in July", nil])
    }

    /// His message to an older reply names it where that does not stand right over it, once.
    func testHisMessageSaysWhatItRepliesTo() throws {
        var t = try two()
        t.messages[1].re = "tm-1"
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.replyTo), [[:], [:]], "it stands right over it")
        t = try two(read: true)
        t.messages[1].re = "tm-1"
        XCTAssertEqual(OrgLightCard.of(input(t, first: true)).rows.map(\.replyTo), [[:]], "folded, it is still right over it")
    }

    func testARequestHeWasThroughWithStandsBehindTheCardsLine() throws {
        let t = try two(read: true), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Which sample is first"])
        XCTAssertEqual(c.past.map(\.name), ["Sorting the samples"])
        XCTAssertEqual(c.live.map(\.folds), [false], "nothing of the live one is handled")
        XCTAssertEqual(c.replies(of: t).map(\.folded), [true, false], "the handled ones stand over the live ones")
    }

    /// A question asked under his answer to another is of the Request that asked, though the server names his answer in none.
    func testAQuestionUnderHisAnswerIsOfTheRequestThatAsked() throws {
        let t = try thread("needs", "decide", ["rp-1": "acknowledged", "rp-2": "decide"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Top or bottom?", kind: "ask", more: #","acted":{"at":"2026-12-23T09:10:00.000Z","how":"choice"}"#)),
            his("9", "09:10", "Bottom", req: 9, reply("2", "A1", "09:15", "By hand or by hose?", kind: "ask")),
        ])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t).list[0].ids, ["tm-1", "tm-9"])
        XCTAssertEqual(OrgLightCard.of(input(t, first: true)).replies(of: t).filter(\.waits).map(\.name), ["Sorting the samples"])
    }

    /// What he answered under the first post, and the reply that is stored there, are of the Request the card was opened with.
    func testAReplyUnderTheFirstPostIsOfItsRequestAfterHisAnswerToo() throws {
        var t = try thread("answered", "read", ["rp-0": "acknowledged", "rp-2": "read"], more: #","opener":{"id":"rp-9","at":"2026-12-23T08:30:00.000Z","text":"The samples are sorted.","from":"session","req":7,"replies":[\#(reply("0", "A1", "08:40", "Top or bottom?", kind: "ask", more: #","acted":{"at":"2026-12-23T09:10:00.000Z","how":"reply"}"#)),\#(reply("2", "A2", "09:15", "By hand then."))]}"#, [
            his("9", "09:10", "At the end, by hand", req: 9),
        ])
        t.requests = .init([.init(ids: ["opener"], title: "The garden", first: true)])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t).list[0].ids, ["opener", "description", "tm-9"])
        let c = OrgLightCard.of(input(t))
        XCTAssertEqual(Set((c.rows + c.past.flatMap(\.rows)).map(\.request)), [0])
        XCTAssertEqual(c.rows.filter(\.state.waits).map(\.name), ["The garden"], "what waits in the Request is not drawn in it")
    }

    /// The Request the agent opened the card with has the card's title, said once; the card's own question is of it.
    func testTheRequestTheAgentOpenedTheCardWithSaysNoTitleOfItsOwn() throws {
        var t = try thread("answered", "read", ["rp-0": "read", "rp-2": "read"], more: #","opener":{"id":"rp-9","at":"2026-12-23T08:30:00.000Z","text":"The samples are sorted.","from":"session","req":7,"replies":[\#(reply("0", "A1", "08:40", "The hose leaks."))]}"#, [
            his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The second one.")),
        ])
        t.requests = .init([.init(ids: [], title: "The garden, all of it", first: true), .init(ids: ["tm-2"], title: "Which sample is first")])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t).list[0].ids, ["opener", "description"])
        let rows = OrgLightCard.of(input(t, first: true)).rows
        XCTAssertEqual(rows.map(\.titled.title), [nil, "Which sample is first"])
        XCTAssertEqual(rows.map(\.name), ["The garden, all of it", "Which sample is first"])
    }

    /// The card's own words, with no opening Request to be of, are a message by themselves, with no title.
    func testTheCardsOwnWordsWithNoRequestHaveNoTitle() throws {
        var t = try thread("answered", "read", ["rp-1": "read", "rp-2": "read"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Every time.")),
            his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The second one.")),
        ])
        t.requests = .init([.init(ids: ["tm-1"], title: "Sorting the samples")])
        t.reply = "You asked: is it sorted?\nThe samples are sorted."
        t.replyAt = "2026-12-23T09:07:00.000Z"
        t.status5?.unrecorded = ["description": "read"]
        let c = OrgLightCard.of(input(t))
        XCTAssertEqual(c.requests.map(\.title), ["Sorting the samples", nil, nil])
        XCTAssertEqual(c.rows[1].titled.text, "You asked: is it sorted?\nThe samples are sorted.")
    }

    /// Three handled replies, the second of another Request: two lines, so a Request is never listed twice at the foot.
    @MainActor
    func testAHandledRequestIsOneLineHoweverItsRepliesFall() throws {
        let ack = #","acted":{"at":"2026-12-23T09:40:00.000Z","how":"ack"}"#
        var t = try thread("answered", "read", ["rp-1": "acknowledged", "rp-2": "acknowledged", "rp-3": "acknowledged", "rp-4": "read"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list.", more: ack)),
            his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The second one.", more: ack)),
            his("4", "09:20", "And when it rains?", req: 4, reply("3", "A1", "09:25", "Not at all.", more: ack)),
            his("3", "09:30", "And the plums?", req: 3, reply("4", "A1", "09:35", "Net them in May.")),
        ])
        t.requests?.list[0] = .init(ids: ["tm-1", "tm-4"], title: "Sorting the samples")
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.name), ["Netting the plums"])
        XCTAssertEqual(c.past.map(\.name), ["Sorting the samples", "Which sample is first"])
        XCTAssertEqual(c.past.map(\.rows.count), [2, 1])
        XCTAssertEqual(c.requests.map(\.live), [false, false, true])
        // Open, the card's line has a line for each of them, and he opens the one he wants; the one he writes in stands whole.
        let his = OrgListVisit.Card(), first = c.past[0], second = c.past[1]
        func whole() -> [Bool] { c.past.map { c.opens($0, his, holds: { _ in false }) } }
        c.turnPast(his, open: true)
        XCTAssertEqual(whole(), [false, false])
        c.turn(first, his, open: true)
        XCTAssertEqual(whole(), [true, false])
        XCTAssertTrue(c.opens(second, his, holds: { $0 == second.rows[0].box.key }), "words he left in it are hidden")
        // The other one goes ("Mark unread"): the one that is left alone stays the line it was.
        var left = c
        left.requests.removeAll { $0.id == first.id }
        XCTAssertEqual(left.past.map { left.opens($0, his, holds: { _ in false }) }, [false])
        // After Expand all what comes later is open too, till he folds one: that one alone.
        var fewer = c
        fewer.requests.removeAll { $0.id == second.id }
        fewer.turn(nil, his, open: true)
        XCTAssertEqual(whole(), [true, true])
        c.turn(second, his, open: false)
        XCTAssertEqual(whole(), [true, false])
        c.turn(nil, his, open: false)
        XCTAssertEqual(whole(), [false, false])
    }

    /// With one Request alone behind the card's line, that line opens it whole.
    @MainActor
    func testTheOnlyHandledRequestOpensWhole() throws {
        let c = OrgLightCard.of(input(try two(read: true), first: true)), his = OrgListVisit.Card()
        XCTAssertEqual(c.past.count, 1)
        c.turnPast(his, open: true)
        XCTAssertEqual(c.past.map { c.opens($0, his, holds: { _ in false }) }, [true])
    }

    /// Said, taken back and said again in the same words, two of them at one moment: the one that waits stands last.
    func testAnAnswerSaidAgainStandsUnderTheOneItTookBack() throws {
        let t = try thread("answered", "read", ["rp-1": "acknowledged", "rp-2": "acknowledged", "rp-3": "read"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list."),
                reply("2", "A2", "09:15", "Once a list.", more: #","replaces":"A1","corrects":true"#), reply("3", "A3", "09:15", "Twice a list.", more: #","replaces":"A2","corrects":true"#)),
        ])
        for first in [true, false] {
            let rows = OrgLightCard.of(input(t, first: first)).requests.flatMap(\.rows).filter { $0.box.named != nil }
            XCTAssertEqual(rows.last?.box.named?.id, "rp-3", "\(rows.map { $0.box.named?.id ?? "" })")
            XCTAssertEqual(rows.filter(\.state.waits).map { $0.box.named?.id }, ["rp-3"])
        }
    }

    func testAPressGreysItInPlaceWithItsUndo() throws {
        let t = try two()
        let c = OrgLightCard.of(input(t) { $0.stay.boxes = ["#1 A1"]; $0.stay.undo = ["#1 A1"] })
        XCTAssertEqual(c.rows.map(\.name), ["Sorting the samples", "Which sample is first"], "nothing moves and nothing folds")
        XCTAssertEqual(c.rows[0].state, .ended(.init(word: "Acknowledged", undo: .press("#1 A1"))))
        XCTAssertEqual(c.replies(of: t).map(\.waits), [false, true])
        XCTAssertTrue(c.handled)
    }

    func testReadElsewhereWhileHeLooksItStaysWhereItWasDrawn() throws {
        let c = OrgLightCard.of(input(try two(read: true)))
        var x = input(try two(read: true))
        x.place = .init(lines: [], shown: ["tm-1", "tm-2"])
        XCTAssertEqual(OrgLightCard.of(x).rows.map(\.name), ["Sorting the samples", "Which sample is first"])
        XCTAssertEqual(OrgLightCard.of(x).rows[0].state, .ended(.init(word: "Acknowledged")))
        XCTAssertEqual(c.past.count, 1, "not drawn before: at the foot")
    }

    /// What he writes in a Request stands under it as his words, on its way and once the thread holds it.
    func testHisWordsStandAtTheEndOfTheirRequest() throws {
        var t = try two()
        let way = try sent("Start on Monday.", on: t, "tm-1", said: "Start on Monday."), filed = try sent("Start on Monday.", on: t, "tm-1", said: "Start on Monday.", filed: "tm-3")
        t.requests?.list.removeLast()
        t.messages.append(OrgThreadMessage(id: "tm-3", at: "2026-12-23T09:40:00.000Z", text: "Start on Monday.", via: "follow-up", re: "tm-1", inBox: true))
        for (thread, one) in [(try two(), way), (t, filed)] {
            let c = OrgLightCard.of(input(thread, sent: [one]) { $0.stay.boxes = ["#1 A1"]; $0.stay.followed = ["#1 A1"] })
            XCTAssertEqual(c.live.map { $0.rows.count }, [2, 1])
            XCTAssertEqual(c.live[0].rows[1].box.messages.map(\.text), ["Start on Monday."])
            XCTAssertEqual(c.live[0].rows.map(\.settled), [true, false], "the reply is grey, and his words wait for theirs")
            XCTAssertEqual(c.rows[0].state, .ended(.init(word: "Replied")))
        }
    }

    func testBothQuestionsOfACardHaveTheirChoices() throws {
        let t = try questions(), c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.state), [.decides, .decides])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Top", "Bottom"], ["Sample two", "Sample one"]], "the recommended one first")
        XCTAssertEqual(c.rows.map { $0.decision?.cards }, [false, true])
        XCTAssertEqual(c.rows.map { $0.decision?.asked.to }, [.init(re: "tm-1", at: nil, reply: "A1"), nil], "the older one is answered where it was asked")
        XCTAssertEqual(c.replies(of: t).map(\.asks), [.decide(choices: 2), .decide(choices: 2)])
    }

    /// One answer that asks three things is three questions, each told by its id: two of them ask in the same words.
    func testEachQuestionOfOneAnswerHasItsOwnChoices() throws {
        func ask(_ n: String, _ words: String, _ options: String) -> String {
            reply(n, "A\(n)", "09:05", "About part \(n).", kind: "ask", more: #","askId":"ask-\#(n)","ask":"\#(words)","options":[\#(options)]"#)
        }
        let t = try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide", "rp-3": "decide"],
                           more: #","askId":"ask-3","ask":"Which colour?","options":[{"id":"o1","label":"Grey"},{"id":"o2","label":"White"}]"#, [
            his("1", "09:00", "What is open on the shelf?", req: 1, ask("1", "Which colour?", #""Red","Blue""#), ask("2", "How many boards?", #""Two","Three","Four""#), ask("3", "Which colour?", #""Grey","White""#)),
        ])
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.map(\.state), [.decides, .decides, .decides])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Red", "Blue"], ["Two", "Three", "Four"], ["Grey", "White"]])
        XCTAssertEqual(c.rows.map { $0.decision?.asked.id }, ["ask-1", "ask-2", "ask-3"])
        XCTAssertEqual(c.rows.map { $0.asks(on: t) }, ["Which colour?", "How many boards?", "Which colour?"])
        // His pick on the first ends that one alone.
        let red = OrgThread.Option(id: "Red", label: "Red")
        XCTAssertEqual(OrgLightCard.of(input(t, sent: [try sent("Red", on: t, c.rows[0].box.key, option: red)])).rows.map(\.state),
                       [.ended(.init(word: "Chose Red", chosen: "Red")), .decides, .decides])
    }

    /// A card an agent closed: what it took from him unread says nothing of itself and asks nothing, and the reason stands.
    func testWhatAnAgentsCloseTookUnreadIsNotCalledAcknowledged() throws {
        func closed(_ more: String) throws -> OrgThread {
            try thread("closed", "done", [:], more: #","closed":{"how":"dropped","at":"2026-12-23T09:40:00.000Z","by":"task:t-1"\#(more)}"#, [
                his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list.", more: #","acted":{"at":"2026-12-23T09:20:00.000Z","how":"ack"}"#)),
                his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The second one.", more: #","acted":{"at":"2026-12-23T09:40:00.000Z","how":"done"}"#)),
            ])
        }
        let t = try closed(#","why":"The list was replaced.","unread":["rp-2"]"#)
        XCTAssertEqual(OrgLightCard.of(input(t, first: true)).requests.flatMap(\.rows).map(\.state), [.ended(.init(word: "Acknowledged")), .plain])
        XCTAssertEqual(OrgLightCard.closedWhy(t), "The list was replaced.")
        let bare = try closed("")
        XCTAssertEqual(OrgLightCard.of(input(bare, first: true)).requests.flatMap(\.rows).map(\.state), [.ended(.init(word: "Acknowledged")), .ended(.init(word: "Acknowledged"))])
        XCTAssertNil(OrgLightCard.closedWhy(bare))
        // Brought back after it was deleted: what he never read says so, on its row and on the line it stands behind.
        var back = bare
        back.status5?.putBack = .init(["rp-2"])
        let drawn = OrgLightCard.of(input(back, first: true))
        XCTAssertEqual(drawn.requests.flatMap(\.rows).map(\.state), [.ended(.init(word: "Acknowledged")), .over("Put back")])
        XCTAssertFalse(drawn.waits)
        XCTAssertEqual(drawn.requests.map { OrgStatusWords.fold($0.rows.map(\.box), light: true) }, ["Acknowledged", "Put back"])
        XCTAssertEqual(OrgStatusWords.fold(drawn.requests.flatMap(\.rows).map(\.box), light: true), "Acknowledged, Put back")
        let question = try JSONDecoder().decode(OrgThreadReply.self, from: Data(reply("2", "A1", "09:15", "The second one?", kind: "ask").utf8))
        XCTAssertNil(OrgThreadItems.asksNoMore(question, in: back), "a question says how it ended")
    }

    func testAPickMarksItsRowAndLeavesTheOtherQuestion() throws {
        let t = try questions()
        let own = OrgLightCard.of(input(t) { $0.stay.chose = "Chose Sample one"; $0.stay.boxes = [OrgAckStay.decisionBox] })
        XCTAssertEqual(own.rows.map(\.state), [.decides, .ended(.init(word: "Chose Sample one", chosen: "o1"))])
        XCTAssertEqual(own.rows[1].decision?.options.count, 2, "its choices stand where they stood")
        let bottom = OrgThread.Option(id: "Bottom", label: "Bottom"), marks: [OrgLightCard.State] = [.ended(.init(word: "Chose Bottom", chosen: "Bottom")), .decides]
        XCTAssertEqual(OrgLightCard.of(input(t, sent: [try sent("Bottom", on: t, "tm-1", option: bottom)])).rows.map(\.state), marks, "the send is no message beside it")
        // One that waits says so where his choice is.
        var waits = try sent("Bottom", on: t, "tm-1", option: bottom)
        waits.held = true
        XCTAssertEqual(OrgLightCard.of(input(t, sent: [waits])).rows.map(\.state), [.ended(.init(word: "Chose Bottom", chosen: "Bottom", note: waits.stage.word)), .decides])
        // Filed, before the server says what it answered.
        var filed = t
        filed.messages.append(OrgThreadMessage(id: "tm-3", at: "2026-12-23T09:40:00.000Z", text: "Bottom", via: "follow-up", re: "tm-1", inBox: true))
        XCTAssertEqual(OrgLightCard.of(input(filed, sent: [try sent("Bottom", on: t, "tm-1", option: bottom, filed: "tm-3")])).rows.map(\.state), marks)
        // Words of his with it stand under it.
        let words = OrgLightCard.of(input(t, sent: [try sent("Bottom\n\nOnly this week.", on: t, "tm-1", option: bottom)]))
        XCTAssertEqual(words.rows.map(\.state).filter { $0 != .words }, marks)
        XCTAssertEqual(words.rows.first { $0.state == .words }?.box.messages.map(\.text), ["Bottom\n\nOnly this week."])
    }

    /// A choice waits its seconds with Undo beside it, then goes; no other is offered till it went. Taken back, the question asks again.
    func testAChoiceCanBeTakenBackTillItGoes() throws {
        let t = try questions(ids: true), second = OrgThread.Option(id: "o2", label: "Sample two", recommended: true)
        let key = OrgHeldSend.pickKey(OrgDecisionAck.key(.init(id: "ask-first"), on: t))
        for stage in [OrgDecisionAcks.Stage.undoable, .sending] {
            let c = OrgLightCard.of(input(t) { $0.stay.picks = [key: .init(option: second, stage: stage)] })
            XCTAssertEqual(c.rows.map(\.state), [.decides, .ended(.init(word: "Chose Sample two", chosen: "o2", undo: stage == .undoable ? .decision : nil))])
            XCTAssertEqual(c.rows[1].decision?.options.count, 2, "its choices stand where they stood")
            XCTAssertNil(c.rows[1].change)
        }
        XCTAssertEqual(OrgLightCard.of(input(t)).rows[1].state, .decides)
    }

    /// What his words read beside what he pressed on greys with it, and waits again where they did not go. Once the server has them, what
    /// it says stands.
    @MainActor
    func testWhatHisWordsReadGreysAtOnce() throws {
        // Ids as the server writes them: a press names no other.
        let t = try two(named: "tm-00000"), r = try XCTUnwrap(OrgLightCard.of(input(t)).rows.first), ref = OrgLight.ref(r.box, reads: true)
        let names = OrgLightBesides.names(ref, "Thanks, twice then", on: t, drew: "2026-12-23T09:50:00.000Z")
        XCTAssertFalse(names.isEmpty)
        func states(_ b: OrgLightBesides, live: OrgThread? = nil) -> [Bool] {
            var x = input(b.drawn(t, live: live ?? t))
            // Both stood whole before the press.
            x.place.shown = ["tm-000001", "tm-000002"]
            return OrgLightCard.of(x).rows.map(\.state.waits)
        }
        for outcome in [OrgThreadsStore.FollowUpOutcome.notSent(nil), .queued, .taken, .elsewhere] {
            var b = OrgLightBesides()
            let id = b.press(t, names)
            XCTAssertEqual(states(b), [false, true], "the other Request's answer waits on")
            b.went(id, on: t.id, outcome)
            XCTAssertEqual(states(b), [!outcome.went, true])
            var later = t
            later.updatedAt = "2026-12-23T09:59:00.000Z"
            XCTAssertEqual(states(b, live: later), [outcome != .queued, true], "the thread was read since: it says so itself")
        }
        var b = OrgLightBesides()
        XCTAssertNil(b.press(t, []))
        XCTAssertEqual(OrgLightBesides.names(OrgLight.ref(r.box, reads: false), "Thanks", on: t, drew: nil), [], "words under one he has not had on his screen read nothing")
    }

    func testTheAnswerBeingWrittenStandsInItsRequest() throws {
        let c = OrgLightCard.of(input(try two()))
        XCTAssertEqual(c.writing("tm-1")?.id, c.live[0].id)
        XCTAssertEqual(c.writing(nil)?.id, c.live[1].id)
        XCTAssertEqual(c.writing("tm-9")?.id, c.live[1].id)
        XCTAssertNil(OrgLightCard().writing(nil))
    }

    /// Two choices that read alike: the one he pressed is marked.
    func testOfTwoChoicesThatReadAlikeTheOneHePressedIsMarked() throws {
        let long = "Sort the list by name every single time before "
        var t = try questions()
        t.options = [.init(id: "o1", label: long + "eight"), .init(id: "o2", label: long + "nine")]
        let own = try sent(long + "nine", on: t, "tm-2", option: .init(id: "o2", label: long + "nine"))
        let c = OrgLightCard.of(input(t, sent: [own]) { $0.stay.chose = OrgAckStay.choseWord(long + "nine") })
        XCTAssertEqual(c.rows[1].state.ended?.chosen, "o2")
    }

    /// An older question that waits is offered as it was asked, so it stands as it is once it is the one the card waits on.
    func testAnOlderQuestionReadsAsItDoesOnceTheCardWaitsOnIt() throws {
        let choices = #"[{"label":"Top","id":"o1"},{"label":"Bottom","id":"o2","detail":"The soil keeps more","recommended":true}]"#
        func asked(_ choices: String, card: String) throws -> OrgLightCard.Decision {
            let t = try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"], more: card, [
                his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Top or bottom?", kind: "ask", more: #","ask":"Top or bottom?","options":["Top","Bottom"]\#(choices)"#)),
                his("2", "09:10", "And the first one?", req: 2, reply("2", "A1", "09:15", "The first is long, the second is short.", kind: "ask", more: #","ask":"Which one?","options":["Sample one","Sample two"]"#)),
            ])
            return try XCTUnwrap(OrgLightCard.of(input(t)).rows.first { $0.decision?.question == "Top or bottom?" }?.decision)
        }
        let posts = #","ask":"Which one?","options":[{"id":"o1","label":"Sample one"},{"id":"o2","label":"Sample two"}]"#
        let older = try asked(#","choices":\#(choices)"#, card: posts)
        XCTAssertFalse(older.cards)
        XCTAssertEqual(older.options.map(\.label), ["Bottom", "Top"], "the one it recommends first")
        XCTAssertEqual(older.options.map(\.recommended), [true, nil])
        XCTAssertEqual(older.options.map(\.detail), ["The soil keeps more", nil])
        XCTAssertEqual(older.asked.to, .init(re: "tm-1", at: nil, reply: "A1"))
        // An older server names them alone, and what cannot be read is none.
        for none in ["", #","choices":"both""#] { XCTAssertEqual(try asked(none, card: posts).options.map(\.label), ["Top", "Bottom"]) }
    }

    // MARK: A question no message of the thread holds (an older server's)

    private func loose(_ ask: String, at: String) throws -> OrgLightCard.Input {
        var t = try two()
        t.state = "needs"
        t.ask = ask
        t.options = [.init(id: "o1", label: "Sample one"), .init(id: "o2", label: "Sample two")]
        t.replyAt = at
        var b = OrgThreadBoxes.Box(key: OrgThreadBoxes.decisionKey, kind: .decision, messages: [], text: ask, at: at)
        // What the server says of the message before it, which is all it has for this one.
        b.status = "acknowledged"
        b.named = .init(re: "description", reply: nil)
        return OrgLightCard.Input(thread: t, boxes: .init(decision: b), now: Self.now, visit: look)
    }

    func testAQuestionNoMessageHoldsHasItsChoicesWhateverItsStatusSays() throws {
        let c = OrgLightCard.of(try loose("Which one?", at: "2026-12-23T09:15:00.000Z"))
        XCTAssertEqual(c.rows.map(\.state), [.decides])
        XCTAssertEqual(c.rows[0].decision?.options.count, 2)
    }

    func testHisAnswerToOneQuestionIsNoneToTheNextInItsPlace() throws {
        var first = try loose("Which one?", at: "2026-12-23T09:15:00.000Z")
        let row = OrgLightCard.of(first).rows[0]
        first.sent = [OrgThreadSent("The third one.", on: first.thread, ref: nil, says: OrgLightCard.on(row.box, of: first.thread, said: "The third one.", visit: look.id), now: Self.now)]
        XCTAssertEqual(OrgLightCard.of(first).rows[0].state, .ended(.init(word: "Replied")))
        var next = try loose("Which nails?", at: "2026-12-23T09:30:00.000Z")
        next.sent = first.sent
        XCTAssertEqual(OrgLightCard.of(next).rows.first { $0.box.kind == .decision }?.state, .decides)
    }

    /// His words were begun as the question changed: they go to the one he began them on, or to the thread.
    func testHisWordsGoToWhatHeBeganThemOn() throws {
        func writing(_ x: OrgLightCard.Input, _ row: OrgLightCard.Row) -> OrgLightWriting {
            .init(what: .answer, card: "th-1", box: row.box.key, reply: OrgLightCard.drawn(row.box, x.thread), asked: row.decision?.question, draftKey: "d")
        }
        let first = try loose("Which one?", at: "2026-12-23T09:15:00.000Z"), one = OrgLightCard.of(first), next = try loose("Which nails?", at: "2026-12-23T09:30:00.000Z")
        let w = writing(first, one.rows[0])
        XCTAssertEqual(one.takes(w, on: first.thread)?.box.key, OrgThreadBoxes.decisionKey)
        XCTAssertNil(OrgLightCard.of(next).takes(w, on: next.thread), "never the question that took its place")
        // It stands in a row of its own by now, before a newer one.
        let both = try questions()
        let moved = OrgLightWriting(what: .answer, card: "th-1", box: OrgThreadBoxes.decisionKey, reply: "Top or bottom?\n", asked: "Top or bottom?", draftKey: "d")
        XCTAssertEqual(OrgLightCard.of(input(both, first: true)).takes(moved, on: both)?.box.key, "tm-1")
        // Decided meanwhile: they are a reply to it.
        let own = writing(input(both, first: true), OrgLightCard.of(input(both, first: true)).rows[1])
        let decided = OrgLightCard.of(input(both) { $0.stay.chose = "Chose Sample one" })
        XCTAssertEqual(decided.takes(own, on: both)?.state.ended?.word, "Chose Sample one")
    }

    // MARK: What stands on the card besides its replies

    func testAnApprovalWaitsWithTheRepliesAndIsDecidedAtItsOwnKeys() throws {
        let t = try two()
        let c = OrgLightCard.of(input(t) { $0.approvals = [.init(id: "ap-1", name: "Order the posts")] })
        let all = c.replies(of: t)
        XCTAssertEqual(all.map(\.asks), [.approve, .acknowledge, .acknowledge])
        XCTAssertEqual(all.map(\.name).first, "Order the posts")
        XCTAssertEqual([true, false].map { OrgLight.count(all, decides: $0) }, [1, 2])
        XCTAssertEqual(OrgLight.next(nil, in: all, decides: true), OrgLight.id("th-1", "\napproval\nap-1"))
        XCTAssertEqual(OrgLight.after(nil, in: all), OrgLight.id("th-1", "\napproval\nap-1"), "Next stops at it")
        XCTAssertTrue(OrgLightCard.of(.init(thread: t, boxes: nil, now: Self.now, approvals: [.init(id: "ap-1", name: "Order the posts")])).waits)
    }

    /// Two replies of one Request are one Request, in the order they were said.
    func testTheRepliesOfARequestStandTogether() throws {
        let t = try thread("answered", "read", ["rp-1": "read", "rp-2": "read", "rp-3": "read"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list."), reply("2", "A2", "09:25", "And once more at the end.")),
            his("2", "09:10", "And the first one?", req: 2, reply("3", "A1", "09:15", "The second one.")),
        ])
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.requests.map { $0.rows.map(\.box.text) }, [["Twice a list.", "And once more at the end."], ["The second one."]])
        XCTAssertEqual(c.requests.map(\.live), [true, true])
    }

    /// Part of a Request is handled: one line for it, and over the answer that waits the words it answers.
    func testWhatIsHandledOfALiveRequestStandsBehindItsLine() throws {
        let ack = #","acted":{"at":"2026-12-23T09:20:00.000Z","how":"ack"}"#
        let t = try thread("answered", "read", ["rp-1": "acknowledged", "rp-2": "read"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Twice a list.", more: ack), reply("2", "A2", "09:25", "And once more at the end.")),
        ])
        let q = try XCTUnwrap(OrgLightCard.of(input(t, first: true)).requests.first)
        XCTAssertTrue(q.folds)
        XCTAssertEqual(q.standing.map(\.box.text), ["And once more at the end."])
        XCTAssertEqual(q.standing[0].over.map(\.text), ["How often in a list?"])
        XCTAssertEqual(q.shown(open: true).count, 2)
        // Drawn whole before, it stands grey where it is, and folds once the page says so.
        func drawn(folded: Set<String> = []) -> OrgLightCard {
            var x = input(t) { $0.visit.folded = folded }
            x.place.shown.insert("tm-1")
            return OrgLightCard.of(x)
        }
        XCTAssertEqual(drawn().requests.first?.standing.count, 2)
        XCTAssertEqual(drawn(folded: ["tm-1"]).requests.first?.standing.count, 1)
        XCTAssertEqual(drawn(folded: ["tm-1", "#1 A2"]).rows.filter(\.state.waits).count, 1, "one that waits never folds")
    }

    /// The last row of a question is the box of its Request, till he wrote under it; its Request's own box keeps one place for his words.
    func testAQuestionHasTheRowForHisOwnAnswer() throws {
        let t = try questions(), c = OrgLightCard.of(input(t))
        XCTAssertEqual(c.requests.map(\.hasOwnRow), [true, true])
        XCTAssertEqual(c.requests.map { $0.box(used: { _, _ in false }, holds: { _ in false })?.box.key }, [nil, nil])
        let read = OrgLightCard.of(input(try two()))
        XCTAssertEqual(read.requests.map(\.hasOwnRow), [false, false])
        XCTAssertEqual(read.requests.map { $0.box(used: { _, _ in false }, holds: { _ in false })?.box.key }, ["tm-1", "tm-2"])
        let chose = OrgLightCard.of(input(t) { $0.stay.chose = "Chose Sample one" })
        XCTAssertEqual(chose.requests.map(\.hasOwnRow), [true, true], "he can still write under what he chose")
    }

    /// What comes while he looks waits: it is counted and drawn nowhere, and words of his it answers stand as they stood.
    func testWhatWaitsToBeDrawnIsCountedAlone() throws {
        let t = try two(), row = OrgLightCard.of(input(t)).rows[1]
        let c = OrgLightCard.of(input(t) { $0.visit.held = [OrgLightCard.thing(row.box, t)] })
        XCTAssertEqual(c.rows.map(\.box.text), ["Twice a list.", nil])
        XCTAssertEqual(c.rows[1].state, .words)
        XCTAssertEqual(c.rows[1].box.messages.map(\.text), ["And the first one?"])
        XCTAssertEqual(c.replies(of: t).filter(\.waits).map(\.held), [false, true])
        XCTAssertTrue(c.waits)
        // Words that came with it wait with it.
        let both = OrgLightCard.of(input(t) { $0.visit.held = [OrgLightCard.thing(row.box, t)]; $0.visit.heldWords = ["tm-2"] })
        XCTAssertEqual(both.rows.map(\.box.text), ["Twice a list."])
        XCTAssertEqual(both.replies(of: t).filter(\.waits).map(\.held), [false, true])
    }

    /// Put aside alone, the card's question keeps its place and its choices, and none of them goes to the one that waits
    /// beside it: his press there would answer the wrong question.
    func testAQuestionPutAsideKeepsItsRowAndItsChoices() throws {
        for ids in [false, true] {
            let t = try questions(ids: ids), aside = OrgThreadItems.snoozing(t, id: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
            let was = OrgLightCard.of(input(t)), now = OrgLightCard.of(input(aside))
            XCTAssertEqual(now.rows.map(\.box.key), was.rows.map(\.box.key))
            XCTAssertEqual(now.rows.map(\.decision), was.rows.map(\.decision))
            XCTAssertEqual(now.rows.map { $0.decision?.options.map(\.label) }, [["Top", "Bottom"], ["Sample two", "Sample one"]])
            XCTAssertEqual(now.rows[0].decision?.asked, .init(id: ids ? "ask-water" : nil, to: .init(re: "tm-1", at: nil, reply: "A1")), "his press names its own question")
            XCTAssertEqual(now.rows[1].state.ended?.undo, .snooze)
            XCTAssertEqual(now.replies(of: aside).map(\.waits), [true, false])
        }
    }

    /// The list of the count names a decision by what it asks where no one titled its Request, else by that title.
    func testAnUntitledDecisionIsNamedByItsQuestion() throws {
        var t = try questions()
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.name), ["Sorting the samples", "Which sample is first"])
        t.requests = nil
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.name), ["Top or bottom?", "Which one?"])
    }

    /// The card can wait on the older of its questions (the newer one left open beside it): the server names it, and its
    /// choices are that one's alone.
    func testTheChoicesAreThoseOfTheQuestionTheCardNames() throws {
        var t = try questions(ids: true)
        t.ask = "Top or bottom?"
        t.askId = "ask-water"
        t.options = [.init(id: "a", label: "Top"), .init(id: "b", label: "Bottom")]
        let c = OrgLightCard.of(input(t))
        XCTAssertEqual(c.rows.map(\.box.key), ["tm-1", "tm-2"])
        XCTAssertEqual(c.rows.map { $0.decision?.options.map(\.label) }, [["Top", "Bottom"], ["Sample one", "Sample two"]])
        XCTAssertEqual(c.rows.map { $0.decision?.cards }, [true, false])
    }

    /// Put aside, a question that says what the card's title says is on the card still.
    func testAQuestionInTheTitlesWordsIsPutAsideWhereItStands() throws {
        let t = try thread("needs", "decide", ["rp-1": "decide", "rp-2": "decide"], more: #","askId":"ask-first","options":[{"id":"o1","label":"Sample one"}]"#, [
            his("1", "09:00", "Help me plan it.", req: 1,
                reply("1", "A1", "09:05", "Top or bottom?", kind: "ask", more: #","askId":"ask-water","options":["Top","Bottom"]"#),
                reply("2", "A2", "09:15", "The sample list", kind: "ask", more: #","askId":"ask-first","options":["Sample one"]"#)),
        ])
        let aside = OrgThreadItems.snoozing(t, id: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(aside)).rows.map { $0.decision?.options.map(\.label) }, [["Top", "Bottom"], ["Sample one"]])
    }

    /// He pressed on the card before: the list draws it as it stood then, and his Snooze of one reply shows on that too.
    func testASnoozeOfAReplyShowsOnACardHePressedOn() throws {
        let t = try two()
        var stays = OrgAckStay.Stays()
        _ = stays.acknowledge(t, ids: ["#1 A1"], card: false, takesAway: false, owes: true, place: "read", at: Self.now)
        stays.puts("th-1", reply: "rp-2", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        let row = try XCTUnwrap(stays.drawn([t]).first)
        XCTAssertEqual(OrgLightCard.of(input(row)).rows[1].state.ended?.undo, .snooze)
        stays.puts("th-1", reply: "rp-2", until: nil, now: "2026-12-23T10:01:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(try XCTUnwrap(stays.drawn([t]).first))).rows[1].state.waits, true)
    }

    func testAnAnsweredQuestionHeSawKeepsItsChoices() throws {
        let t = try thread("working", "wip", ["rp-1": "acknowledged"], [
            his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:05", "Top or bottom?", kind: "ask",
                more: #","ask":"Top or bottom?","options":["Top","Bottom"],"acted":{"at":"2026-12-23T09:20:00.000Z","how":"choice","pick":{"label":"Bottom"}}"#)),
        ])
        var x = input(t) { $0.visit.asked = ["tm-1\nA1": .init(options: [.init(id: "o1", label: "Top"), .init(id: "o2", label: "Bottom")])] }
        x.place = .init(lines: [], shown: ["tm-1"])
        let c = OrgLightCard.of(x)
        XCTAssertEqual(c.rows.first?.state, .ended(.init(word: "Chose Bottom", chosen: "o2")))
        XCTAssertEqual(c.rows.first?.decision?.options.count, 2)
        // Come back later it is folded, and opened it says how it ended.
        x.place = .init(lines: ["tm-1"], shown: [])
        x.visit = .init()
        XCTAssertEqual(OrgLightCard.of(x).past.first?.rows.first?.state.ended?.word, "Chose Bottom")
    }

    /// Two choices ticked together on another screen, with words beside them: both are named and both are marked.
    func testTwoChoicesTickedTogetherAreBothNamedAndMarked() throws {
        let t = try thread("working", "wip", ["rp-1": "acknowledged"], [
            his("1", "09:00", "Where does it go?", req: 1, reply("1", "A1", "09:05", "Which of them?", kind: "ask",
                more: #","ask":"Which of them?","options":["Top","Middle","Bottom"],"acted":{"at":"2026-12-23T09:20:00.000Z","how":"choice","pick":{"label":"Top, Bottom","each":[{"label":"Top"},{"label":"Bottom"}]}}"#)),
            his("2", "09:20", "Top, Bottom\\n\\nIn that order.", req: 1),
        ])
        var x = input(t) { $0.visit.asked = ["tm-1\nA1": .init(options: [.init(id: "o1", label: "Top"), .init(id: "o2", label: "Middle"), .init(id: "o3", label: "Bottom")])] }
        x.place = .init(lines: [], shown: ["tm-1"])
        let ended = OrgLightCard.of(x).rows.compactMap(\.state.ended).first { $0.word.hasPrefix("Chose") }
        XCTAssertEqual(ended?.word, "Chose Top, Bottom")
        XCTAssertEqual(ended?.ticked, ["o1", "o3"])
        XCTAssertNil(ended?.chosen)
    }

    func testWithNothingToTakeHisWordsAQuestionHasNoKeys() throws {
        let c = OrgLightCard.of(input(try questions(), first: true) { $0.canReply = false })
        XCTAssertFalse(c.rows.contains { $0.state == .decides })
        XCTAssertFalse(c.waits)
    }

    func testAReplyPutAsideSaysUntilWhenAndIsNotFolded() throws {
        let t = OrgThreadItems.snoozing(try two(), id: "rp-1", until: "2026-12-23T18:00:00.000Z", now: "2026-12-23T10:00:00.000Z")
        let c = OrgLightCard.of(input(t, first: true))
        XCTAssertEqual(c.rows.count, 2)
        let ended = try XCTUnwrap(c.rows[0].state.ended)
        XCTAssertTrue(ended.word.hasPrefix("Snoozed until"))
        XCTAssertEqual(ended.undo, .snooze)
        XCTAssertFalse(c.handled)
        let back = OrgThreadItems.snoozing(t, id: "rp-1", until: nil, now: "2026-12-23T10:01:00.000Z")
        XCTAssertEqual(OrgLightCard.of(input(back)).replies(of: back).map(\.waits), [true, true])
    }

    func testHisSnoozeOfTheCardGreysEveryReplyThatWaits() throws {
        let c = OrgLightCard.of(input(try two()) { $0.stay.whole = true; $0.stay.snoozed = "Snoozed until today, 6:00 PM"; $0.stay.undoCard = true })
        XCTAssertEqual(c.rows.compactMap(\.state.ended).map(\.undo), [.card, .card])
        XCTAssertNil(c.ack, "a Snooze is no Acknowledge of the card")
    }

    func testAReplyThatHoldsADraftIsNeverFolded() throws {
        let c = OrgLightCard.of(input(try two(read: true), first: true) { $0.visit.drafts = ["tm-1"] })
        XCTAssertEqual(c.rows.map(\.name), ["Sorting the samples", "Which sample is first"])
        XCTAssertTrue(c.past.isEmpty)
    }

    func testTheCardsOwnAcknowledgeIsOneOfTheRepliesThatWait() throws {
        let t = try two(read: true)
        var x = input(t, first: true)
        x.cardAck = true
        XCTAssertEqual(OrgLightCard.of(x).replies(of: t).map(\.box).contains(OrgLightCard.ackKey), true)
        x.stay.whole = true
        x.stay.undoCard = true
        XCTAssertEqual(OrgLightCard.of(x).ack, .ended(.init(word: "Acknowledged", undo: .card)))
    }

    // MARK: A long reply, and the card's own `reply` (as on today's page: OrgThreadItemsTests)

    private func one(_ words: String, more: String) throws -> OrgThread {
        try thread("answered", "read", ["rp-1": "read"], more: more, [his("1", "09:00", "How often in a list?", req: 1, reply("1", "A1", "09:30", words))])
    }

    func testALongReplyStandsToItsLastWord() throws {
        let long = OrgThreadItemsTests.long
        for whole in [false, true] {
            let c = OrgLightCard.of(input(try one(long, more: OrgThreadItemsTests.summary(long, at: "09:30", whole: whole))))
            XCTAssertEqual(c.rows.map(\.titled.text), [long], "whole \(whole)")
            XCTAssertTrue(c.past.isEmpty)
            XCTAssertEqual(c.rows.map(\.box.cut), [false])
        }
        // Words no message holds, cut by the list read: the row says so, and the card reads its thread whole.
        var t = try one("Twice a list.", more: OrgThreadItemsTests.summary(long, at: "09:40", whole: false))
        t.status5?.unrecorded = ["description": "read"]
        XCTAssertEqual(OrgLightCard.of(input(t)).rows.map(\.box.cut), [false, true])
        var read = try one("Twice a list.", more: OrgThreadItemsTests.summary(long, at: "09:40"))
        read.status5 = t.status5
        XCTAssertEqual(OrgLightCard.of(input(t.filled(from: read))).rows.map(\.titled.text), ["Twice a list.", long])
    }

    func testOldWordsInTheCardsReplyStandNowhereOnIt() throws {
        let c = OrgLightCard.of(input(try one("Mornings only, from today.", more: OrgThreadItemsTests.summary("Twice a list.", at: "09:10"))))
        XCTAssertEqual(c.rows.map(\.titled.text), ["Mornings only, from today."])
        XCTAssertTrue(c.past.isEmpty)
    }

    func testSnoozingOneReplyIsAWriteOfItsOwn() throws {
        func json(_ e: OrgThreadEdit) throws -> String {
            let e2 = JSONEncoder(); e2.outputFormatting = .sortedKeys
            return String(decoding: try e2.encode(e.body), as: UTF8.self)
        }
        XCTAssertEqual(try json(.snoozeReply("rp-1", "2026-12-23T18:00:00Z")), #"{"snooze_replies":[{"for":"2026-12-23T18:00:00Z","id":"rp-1"}]}"#)
        XCTAssertEqual(try json(.snoozeReply("rp-1", nil)), #"{"snooze_replies":[{"for":null,"id":"rp-1"}]}"#)
    }
}
