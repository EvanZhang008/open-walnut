import XCTest
@testable import Walnut

/// What the server says of a thread's Requests (`OrgThreadRequest.id`, `says`, `atWork`, and the `in` of each message and
/// answer) is what the card goes by (`OrgRequests`); a server that sends none of it reads as before.
final class OrgThreadServedRequestTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-28T12:00:00.000Z")!

    private func reply(_ id: String, _ name: String, _ at: String, _ text: String, _ more: String = "") -> String {
        #"{"id":"rp-\#(id)","name":"\#(name)","at":"2026-12-28T\#(at):00.000Z","text":"\#(text)","kind":"update","acted":{"at":"2026-12-28T11:00:00.000Z"}\#(more)}"#
    }
    private func his(_ id: String, _ at: String, _ text: String, req: Int, _ more: String = "", _ replies: String...) -> String {
        #"{"id":"tm-\#(id)","at":"2026-12-28T\#(at):00.000Z","text":"\#(text)","req":\#(req)\#(more),"replies":[\#(replies.joined(separator: ","))]}"#
    }
    private func thread(_ requests: String, _ messages: String...) throws -> OrgThread {
        let json = #"{"id":"th-1","title":"The garden","state":"working","createdAt":"2026-12-28T09:00:00.000Z","updatedAt":"2026-12-28T10:00:00.000Z","messages":[\#(messages.joined(separator: ","))],"requests":\#(requests),"status5":{"thread":"wip","boxes":{},"messages":{}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    /// A field with a default is left out of the keys of its type with no word from the compiler: it then reads as never sent. A new one
    /// goes into the text here.
    func testEveryFieldOfAMessageAndOfAReplyIsRead() throws {
        let reply = #"""
        {"id":"rp-1","name":"A1","at":"2026-12-28T09:00:00.000Z","text":"words one","kind":"ask","from":"opener","sid":"s","host":"h","for":[1],"handedTo":["t"],
         "acted":{"at":"2026-12-28T10:00:00.000Z","how":"choice","pick":{"label":"Oak"},"there":{},"ended":true},"ask":"Which wood?","askId":"ask-1","options":["Oak"],
         "choices":[{"label":"Oak","id":"o1","detail":"words two","recommended":true}],"voidWhy":"words three",
         "snoozed":{"until":"2026-12-29T09:00:00.000Z","at":"2026-12-28T09:00:00.000Z"},"told":false,"by":"t","filedAt":"2026-12-28T09:00:01.000Z","in":"rq-1"}
        """#
        let message = #"""
        {"id":"tm-1","at":"2026-12-28T09:00:00.000Z","text":"words one","key":"k","images":["i"],"via":"chat","about":"l","delivery":{"by":"human"},"joined":"recent",
         "answer":{"text":"words two","at":"2026-12-28T09:10:00.000Z","about":["a"],"clipped":true,"sid":"s","host":"h","part":true,"interim":true,"handedTo":["t"],
                   "filedAt":"2026-12-28T09:10:01.000Z","in":"rq-1"},
         "shared":true,"hold_replaced":true,"result_since":true,"readAt":"2026-12-28T09:20:00.000Z","readsNothing":true,"re":"rp-0","inBox":true,"replyTo":{"id":"rp-0"},
         "arrivedAt":"2026-12-28T09:00:00.000Z","mergedAt":"2026-12-28T09:00:00.000Z","replies":[\#(reply)],"in":"rq-1","req":1,"reqNode":"n","reactsTo":{},"asks":"words three",
         "onQuestion":{"askId":"ask-1","named":true},"pressedReply":true,"picked":true,"repick":{"was":"Oak","options":["Oak"],"askId":"ask-1"},"took":{"askId":"ask-1"},"answers":{"ask_id":"ask-1"},"reReplies":["rp-0"],"reactions":[{"emoji":"\#u{1F44D}","at":"2026-12-28T09:01:00.000Z"}],"drawnAs":"row"}
        """#
        func unread(_ value: Any) -> [String] {
            Mirror(reflecting: value).children.compactMap { child in
                let its = Mirror(reflecting: child.value)
                return its.displayStyle == .optional && its.children.isEmpty ? child.label : nil
            }
        }
        let m = try JSONDecoder().decode(OrgThreadMessage.self, from: Data(message.utf8)), r = try XCTUnwrap(m.replies?.list.first), a = try XCTUnwrap(m.answer)
        XCTAssertEqual(unread(m), [])
        XCTAssertEqual(unread(r), [])
        XCTAssertEqual(unread(a), [])
        // And none is lost in the phone's own copy.
        XCTAssertEqual(try JSONDecoder().decode(OrgThreadMessage.self, from: JSONEncoder().encode(m)), m)
    }

    private func boxes(_ t: OrgThread, sent: [OrgThreadSent] = []) -> OrgThreadBoxes.Boxes {
        OrgThreadBoxes.of(t, shared: [], decision: false, now: Self.now, byReply: true, sent: sent)
    }

    /// Two Requests: the reply stored under the first question is of the second, and his last words are of the first.
    private func two(gate: String = #","says":"wip""#, fence: String = #","says":"done""#, fields: Bool = true) throws -> OrgThread {
        func of(_ id: String) -> String { fields ? #","in":"\#(id)""# : "" }
        func named(_ id: String, _ says: String) -> String { fields ? #","id":"\#(id)"\#(says)"# : "" }
        return try thread(
            #"[{"ids":["tm-1","tm-3"],"title":"The gate"\#(named("rq-1", gate))},{"ids":["tm-2"],"title":"The fence"\#(named("rq-2", fence))}]"#,
            his("1", "09:00", "Is the gate dry?", req: 1, of("rq-1"), reply("1", "A1", "09:30", "It leans.", of("rq-2"))),
            his("2", "09:10", "And the fence?", req: 2, of("rq-2")),
            his("3", "09:40", "The hinge too", req: 3, of("rq-1")))
    }

    func testTheServersWordPutsEachMessageAndAnswerInItsRequest() throws {
        let t = try two()
        XCTAssertEqual(["tm-1", "tm-2", "tm-3", "rp-1"].map { OrgThreadHeadings.requests(of: t).of($0) }, ["rq-1", "rq-2", "rq-1", "rq-2"])
        let b = boxes(t)
        let answer = try XCTUnwrap((b.open + b.earlier).first { $0.text == "It leans." })
        XCTAssertEqual(answer.messages.map(\.id), ["tm-2"], "the answer stands under the words of its own Request")
        XCTAssertEqual(OrgThreadHeadings.places([answer], in: OrgThreadHeadings.requests(of: t))[answer.key]?.first?.title, "The fence")
        XCTAssertEqual(b.open.filter { $0.kind == .waiting }.map { $0.messages.map(\.id) }, [["tm-1", "tm-3"]], "one stretch for each Request")
    }

    func testWithoutTheFieldsItReadsAsBefore() throws {
        let t = try two(fields: false)
        XCTAssertEqual(OrgThreadHeadings.requests(of: t).served, [:])
        XCTAssertEqual(OrgThreadHeadings.requests(of: t).list.map(\.ids), [["tm-1", "tm-3"], ["tm-2"]])
        let b = boxes(t)
        XCTAssertEqual((b.open + b.earlier).first { $0.text == "It leans." }?.messages.map(\.id), ["tm-1"])
        XCTAssertEqual(b.open.filter { $0.kind == .waiting }.map { $0.messages.map(\.id) }, [["tm-2"], ["tm-3"]])
        XCTAssertEqual(b.open.compactMap(\.waitsWord), [], "nothing says whether his words are answered")
    }

    func testARequestSaysWhatTheServerSays() throws {
        func gate(_ says: String) throws -> OrgThreadBoxes.Box {
            let b = boxes(try two(gate: says))
            return try XCTUnwrap((b.open + b.earlier).first { $0.kind == .waiting }, says)
        }
        func status(_ b: OrgThreadBoxes.Box) -> OrgKeysBelow.Status { OrgKeysBelow.status(b, earlier: false, closed: false, served: [:]) }
        let cases: [(String, OrgKeysBelow.Status, String?)] = [
            (#","says":"wip""#, .wip, "WIP"), (#","says":"read","at_work":true"#, .wip, "WIP"), (#","says":"wait""#, .wait, nil),
            (#","says":"done""#, .acknowledged, nil),
            // Read and decide are said by the answers themselves; a word this build does not know is none.
            (#","says":"read""#, .wip, nil), (#","says":"later""#, .wip, nil), (#","says":7"#, .wip, nil), ("", .wip, nil),
        ]
        for (says, what, word) in cases {
            let b = try gate(says)
            XCTAssertEqual(status(b), what, says)
            XCTAssertEqual(b.waitsWord, word, says)
        }
    }

    /// What he sends stands in the Request of what he wrote it on, before the server has filed it, and says how far it got.
    func testWordsOnTheirWayStandInTheirRequest() throws {
        let t = try two()
        let b = boxes(t, sent: [OrgThreadSent("And the latch", on: t, ref: .init(re: "tm-3", at: nil), now: Self.now)])
        let box = try XCTUnwrap(b.open.first { $0.kind == .waiting })
        XCTAssertEqual(box.messages.map(\.text), ["Is the gate dry?", "The hinge too", "And the latch"])
        XCTAssertEqual(box.waitsWord, "Sending")
    }

    func testABadEntryIsDroppedAloneAndTheRestIsKept() throws {
        let t = try thread(#"[{"ids":["tm-1"],"name":"no title"},{"ids":["tm-1"],"title":"The gate","id":"rq-1","says":"later","at_work":"yes","n":1,"unread":2,"choices":[]},3]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1))
        XCTAssertEqual(t.requests?.list, [OrgThreadRequest(ids: ["tm-1"], title: "The gate", id: "rq-1")])
        XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(two())), try two())
    }

    // MARK: - Where a thing is

    /// Its own word first, then that of what it is stored under, then the list of the Request.
    func testOneRuleFindsTheRequestOfAThing() {
        let r = OrgRequests([.init(ids: ["tm-1", "tm-2", "tm-3"], title: "The gate", id: "rq-1"), .init(ids: [], title: "The fence", id: "rq-2")],
                            served: ["tm-2": "rq-2", "rp-1": "rq-9"])
        XCTAssertEqual(r.of("tm-1"), "rq-1", "listed")
        XCTAssertEqual(r.of("tm-2"), "rq-2", "its own word, wherever it is listed")
        XCTAssertEqual(r.of("rp-2", under: "tm-2"), "rq-2", "that of what it is stored under")
        XCTAssertEqual(r.of("rp-1", under: "tm-2"), "rq-9", "never of what it is stored under where it has one")
        XCTAssertNil(r.place("rp-1", under: "tm-2"))
        XCTAssertNil(r.of("rp-3", under: "tm-8"))
    }

    /// A reply of a Request the server does not list, under a message of one it does: no title of that one, and never read with it.
    func testAReplyOfARequestNotListedGoesWithNoOther() throws {
        var t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1"}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, #","in":"rq-1""#, reply("1", "A1", "09:10", "It is dry.", #","in":"rq-1""#), reply("2", "A2", "09:20", "The fence leans.", #","in":"rq-9""#)))
        for i in 0..<2 { t.messages[0].replies?.list[i].acted = nil }
        t.status5?.messages = ["rp-1": "read", "rp-2": "read"]
        let b = boxes(t), other = try XCTUnwrap(b.open.first { $0.text == "The fence leans." })
        XCTAssertEqual(other.messages, [])
        XCTAssertNil(OrgThreadHeadings.places([other], in: OrgThreadHeadings.requests(of: t))[other.key])
        XCTAssertEqual(OrgThreadItems.ofRequest(t, of: ["#1 A1"], .init(upTo: "2026-12-28T10:00:00.000Z", decisions: true)), ["#1 A1"])
    }

    func testABadInReadsAsNone() throws {
        for bad in ["7", #"{"id":"rq-1"}"#, "[]", "null"] {
            let t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1"}]"#,
                               his("1", "09:00", "Is the gate dry?", req: 1, #","in":\#(bad),"answer":{"text":"It is dry.","at":"2026-12-28T09:10:00.000Z","in":\#(bad)}"#, reply("1", "A1", "09:10", "It is dry.", #","in":\#(bad)"#)))
            XCTAssertEqual(t.messages.first?.replies?.list.count, 1, bad)
            XCTAssertEqual(t.messages.first?.answer?.text, "It is dry.", bad)
            XCTAssertEqual(OrgThreadHeadings.requests(of: t).served, [:], bad)
        }
    }

    /// One message the server puts in no Request, beside others it does: it stands by the old rule.
    func testWordsInNoRequestStandWhereTheyStood() throws {
        let gate = #","in":"rq-1""#
        let t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1"}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, gate, reply("1", "A1", "09:05", "It is dry.", gate)),
                           his("2", "09:10", "And the fence?", req: 2, "", reply("2", "A1", "09:20", "It leans.")))
        let b = boxes(t)
        XCTAssertEqual((b.open + b.earlier).first { $0.text == "It leans." }?.messages.map(\.id), ["tm-2"])
        XCTAssertEqual((b.open + b.earlier).first { $0.text == "It is dry." }?.messages.map(\.id), ["tm-1"])
    }

    func testAnEntryWithBadIdsKeepsTheRest() throws {
        for ids in [#""ids":"tm-1","#, #""ids":[1],"#, ""] {
            let t = try thread(#"[{\#(ids)"title":"The gate","id":"rq-1","says":"wip"}]"#, his("1", "09:00", "Is the gate dry?", req: 1, #","in":"rq-1""#))
            XCTAssertEqual(t.requests?.list, [OrgThreadRequest(ids: [], title: "The gate", id: "rq-1", says: .wip)], ids)
            XCTAssertEqual(boxes(t).open.map(\.wip), [true], ids)
        }
    }

    // MARK: - WIP, once for a Request

    private func wip(_ b: OrgThreadBoxes.Boxes) -> [String?] { (b.open + b.earlier).filter(\.wip).map { $0.text ?? $0.messages.last?.text } }

    /// On its last box, whatever that is: an answer he has read, a line of progress, or his own words; each Request its own.
    func testAWorkedOnRequestSaysSoOnItsLastBox() throws {
        let gate = #","in":"rq-1""#, fence = #","in":"rq-2""#
        func t(_ says: String, _ last: String...) throws -> OrgThread {
            var t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1"\#(says)},{"ids":["tm-2"],"title":"The fence","id":"rq-2","says":"wip"}]"#,
                               his("1", "09:00", "Is the gate dry?", req: 1, gate, reply("1", "A1", "09:10", "It is dry.", gate), reply("2", "A2", "09:20", "The hinge too.", gate)),
                               his("2", "09:30", "And the fence?", req: 2, fence, reply("3", "A1", "09:40", "On it.", #","told":true\#(fence)"#)))
            t.messages += try last.map { try JSONDecoder().decode(OrgThreadMessage.self, from: Data($0.utf8)) }
            return t
        }
        XCTAssertEqual(wip(boxes(try t(#","says":"wip""#))), ["The hinge too.", "On it."])
        XCTAssertEqual(wip(boxes(try t(#","says":"done""#))), ["On it."])
        let more = his("3", "09:50", "And the latch?", req: 3, gate)
        XCTAssertEqual(wip(boxes(try t(#","says":"wip""#, more))), ["On it.", "And the latch?"], "his later words are the last of it")
        // One he has read stays in sight for it, and is no line.
        let b = try XCTUnwrap(boxes(try t(#","says":"wip""#)).open.first { $0.text == "The hinge too." })
        XCTAssertFalse(OrgKeysBelow.quiet(b, status: .acknowledged))
    }

    /// Beside "Needs you", never in its place; and his words on their way say how far they got.
    func testWIPTakesTheRoomOfNothing() throws {
        let gate = #","in":"rq-1""#
        var t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1","says":"read","at_work":true}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, gate, reply("1", "A1", "09:10", "It is dry.", gate)))
        t.messages[0].replies?.list[0].acted = nil
        t.status5?.messages = ["rp-1": "read"]
        let b = try XCTUnwrap(boxes(t).open.first)
        XCTAssertTrue(b.wip)
        XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false), .read)
        let sending = boxes(t, sent: [OrgThreadSent("The latch too", on: t, ref: .init(re: "tm-1", at: nil), now: Self.now)])
        XCTAssertEqual(sending.open.filter(\.wip).map(\.waitsWord), ["Sending"], "the word of his send alone")
    }

    /// The cards of the light page and of the chat have it from the same box.
    @MainActor func testTheLightCardAndTheChatsCardHaveIt() throws {
        let gate = #","in":"rq-1""#
        let t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1","says":"wip"}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, gate, reply("1", "A1", "09:10", "It is dry.", gate)))
        let light = OrgLightCard.of(.init(thread: t, boxes: boxes(t), now: Self.now))
        XCTAssertEqual(light.rows.map(\.box.wip), [true])
        XCTAssertEqual(ChatCardsModel.fact(t, shared: [], byReply: true, now: Self.now).answers.filter(\.wip).map(\.words), ["It is dry."])
    }

    // MARK: - Requests with no title yet

    /// The gate has a title and the fence has none. The fence's reply is stored under the words on the gate.
    private func untitled(_ fence: String = #","says":"wip""#, unread: Bool = false, field: Bool = true) throws -> OrgThread {
        var t = try thread(#"[{"ids":["tm-1"],"title":"The gate","about":"Before the rain","id":"rq-1","says":"done"}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, #","in":"rq-1""#, reply("1", "A1", "09:10", "It is dry.", #","in":"rq-1""#), reply("2", "A2", "09:30", "It leans.", #","in":"rq-2""#)),
                           his("2", "09:20", "And the fence?", req: 2, #","asks":"How the fence stands","in":"rq-2""#))
        let more = #"[{"ids":["tm-2"],"id":"rq-2","n":0\#(fence),"unread":1,"choices":0,"at_work":false,"with":["task-1"]},7,{"n":0}]"#
        if field { t.requests_untitled = try JSONDecoder().decode(OrgThreadRequests.self, from: Data(more.utf8)) }
        if unread {
            for i in 0..<2 { t.messages[0].replies?.list[i].acted = nil }
            t.status5?.messages = ["rp-1": "read", "rp-2": "read"]
        }
        return t
    }

    func testTheUntitledAreReadBesideTheOthersAndABadOneIsLeftOut() throws {
        XCTAssertEqual(try untitled().requests_untitled?.list, [OrgThreadRequest(ids: ["tm-2"], id: "rq-2", says: .wip, atWork: false)])
        XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(untitled())), try untitled())
        func read(_ field: String) throws -> OrgThread {
            try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"th-1","title":"T","state":"working","createdAt":"2026-12-28T09:00:00.000Z","updatedAt":"2026-12-28T10:00:00.000Z","messages":[]\#(field)}"#.utf8))
        }
        XCTAssertNil(try read("").requests_untitled)
        XCTAssertEqual(try read(#","requests_untitled":[{"id":"rq-2","ids":[],"says":"later"}]"#).requests_untitled?.list, [OrgThreadRequest(ids: [], id: "rq-2")])
        XCTAssertEqual(try read(#","requests_untitled":7"#).requests_untitled?.list, [])
    }

    /// It is a Request of its own: at work by its own word, and read by words in it, never with the one beside it.
    func testAnUntitledOneSaysItsOwnAndIsHandledAlone() throws {
        XCTAssertEqual(wip(boxes(try untitled())), ["It leans."])
        XCTAssertEqual(wip(boxes(try untitled(#","says":"done""#))), [])
        let t = try untitled(unread: true), all = OrgThreadItems.Reach(upTo: "2026-12-28T10:00:00.000Z", decisions: true)
        XCTAssertEqual(OrgThreadItems.ofRequest(t, of: ["#1 A2"], all), ["#1 A2"])
        XCTAssertEqual(OrgThreadItems.ofRequest(t, of: ["#1 A1"], all), ["#1 A1"])
        XCTAssertEqual(boxes(t).open.first { $0.text == "It leans." }?.messages.map(\.id), ["tm-2"], "under the words of its own Request")
    }

    /// Nothing stands over it, neither a title nor the grey line, and the one with a title keeps its own.
    func testAnUntitledOneHasNoHeadingBesideATitledOne() throws {
        let t = try untitled(unread: true), b = boxes(t), requests = OrgThreadHeadings.requests(of: t)
        let places = OrgThreadHeadings.places(b.open, in: requests)
        let gate = try XCTUnwrap(b.open.first { $0.text == "It is dry." }), fence = try XCTUnwrap(b.open.first { $0.text == "It leans." })
        XCTAssertEqual(places[gate.key]?.first, .init(title: "The gate", about: "Before the rain"))
        XCTAssertEqual(places[fence.key], .init())
        XCTAssertEqual(OrgThreadRequestTitle.of(fence, place: places[fence.key]), .init(title: nil, text: "It leans."))
        var asked = fence
        asked.text = "You asked: how the fence stands\nIt leans."
        XCTAssertEqual(OrgThreadRequestTitle.of(asked, place: places[fence.key]), .init(title: nil, text: asked.text), "no line of its reply becomes one")
        XCTAssertEqual(OrgThreadHeadings.fields(b.open, in: requests, cardField: nil), [gate.key, fence.key], "each has its own field")
        let light = OrgLightCard.of(.init(thread: t, boxes: b, now: Self.now))
        XCTAssertEqual(light.rows.map(\.titled.title), ["The gate", nil])
        XCTAssertEqual(light.rows.map(\.name), ["The gate", "And the fence?"])
        XCTAssertEqual(light.requests.count, 2)
    }

    // MARK: - What ends a question

    /// The gate waits on his choice, after a reply he has not read; the fence waits on another.
    private func asking(_ more: String...) throws -> OrgThread {
        func ask(_ id: String, _ name: String, _ at: String, _ words: String, _ of: String) -> String {
            reply(id, name, at, words, #","in":"\#(of)""#).replacingOccurrences(of: #""kind":"update""#, with: #""kind":"ask","askId":"ask-\#(id)","ask":"\#(words)","options":["Yes","No"]"#)
        }
        var t = try thread(#"[{"ids":["tm-1"],"title":"The gate","id":"rq-1","says":"decide"},{"ids":["tm-2"],"title":"The fence","id":"rq-2","says":"decide"}]"#,
                           his("1", "09:00", "Is the gate dry?", req: 1, #","in":"rq-1""#, reply("1", "A1", "09:10", "It is dry.", #","in":"rq-1""#), ask("2", "A2", "09:20", "Paint it?", "rq-1")),
                           his("2", "09:05", "And the fence?", req: 2, #","in":"rq-2""#, ask("3", "A1", "09:15", "Mend it?", "rq-2")))
        t.messages += try more.map { try JSONDecoder().decode(OrgThreadMessage.self, from: Data($0.utf8)) }
        for i in 0..<2 { for j in t.messages[i].replies!.list.indices { t.messages[i].replies?.list[j].acted = nil } }
        t.state = "needs"
        t.one_card = true
        t.askId = "ask-2"
        t.ask = "Paint it?"
        t.options = [.init(id: "Yes", label: "Yes"), .init(id: "No", label: "No")]
        t.status5 = .init(thread: "decide", messages: ["rp-1": "read", "rp-2": "decide", "rp-3": "decide"])
        return t
    }

    /// Words he writes on the card, a thanks too, end the question that waits in their Request, as words and no pick; one in another waits on.
    func testWordsOnTheCardEndTheQuestionOfTheirRequestAlone() throws {
        let t = try asking(), ended = ["rp-1": "acknowledged", "rp-2": "acknowledged", "rp-3": "decide"]
        for words in ["Not this week", "ok, thanks"] {
            let reach = OrgThreadItems.reach(words, pick: nil, on: t, drew: "2026-12-28T10:00:00.000Z")
            let under = OrgThreadModel.optimistic(t, .boxFollowUp(.init(id: "#1 A1", at: "2026-12-28T09:10:00.000Z"), reach: reach), now: Self.now)
            XCTAssertEqual(under.status5?.messages, ended, words)
            XCTAssertEqual(under.messages[0].replies?.list.map { $0.acted?.how }, ["reply", "reply"], words)
            XCTAssertEqual([under.status5?.thread, under.askId, under.ask], ["decide", "ask-3", "Mend it?"], "the fence still asks him, and the gate no more")
            let onIt = OrgThreadModel.optimistic(t, .answered(ask: "ask-2", reach: reach), now: Self.now)
            XCTAssertEqual([onIt.status5?.messages?["rp-1"], onIt.status5?.messages?["rp-3"]], ["acknowledged", "decide"], words)
        }
        // With no other question left, a reply of another Request he has not read is his to read, and nothing asks him.
        var one = t
        one.messages[1].replies = .init([OrgThreadReply(id: "rp-3", name: "A1", at: "2026-12-28T09:15:00.000Z", text: "It leans.", kind: "update")])
        one.status5?.messages?["rp-3"] = "read"
        let after = OrgThreadModel.optimistic(one, .boxFollowUp(.init(id: "#1 A1", at: "2026-12-28T09:10:00.000Z"), reach: OrgThreadItems.reach("Not this week", pick: nil, on: one, drew: "2026-12-28T10:00:00.000Z")), now: Self.now)
        XCTAssertEqual([after.state, after.status5?.thread], ["answered", "read"])
    }

    /// What he said in the chat and an agent filed on the thread ends no question by itself, on any card: the server's word does.
    @MainActor func testWordsOfTheChatEndNoQuestionByThemselves() throws {
        func cards(_ t: OrgThread) throws -> (box: OrgThreadBoxes.Box?, light: [OrgLightCard.State], chat: [Bool]) {
            let b = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true)
            return (b.decision, OrgLightCard.of(.init(thread: t, boxes: b, now: Self.now)).rows.filter { $0.box.kind == .decision }.map(\.state),
                    ChatCardsModel.fact(t, shared: [], byReply: true, now: Self.now).answers.map(\.decides).filter { $0 })
        }
        for (more, words) in [(#","via":"chat","in":"rq-1""#, "Not this week"), (#","via":"chat""#, "ok, thanks"), (#","via":"chat","in":"rq-1","reactsTo":{"how":"ok"}"#, "ok, thanks")] {
            var t = try asking(his("9", "09:40", words, req: 1, more))
            for served in [true, false] {
                // A server before the statuses of each message says it by the thread's state.
                if !served { t.status5 = nil }
                let c = try cards(t)
                XCTAssertNotNil(c.box, more)
                XCTAssertEqual(c.light, [.decides], more)
                XCTAssertEqual(c.chat, [true], more)
                if served { XCTAssertEqual(OrgKeysBelow.status(try XCTUnwrap(c.box), earlier: false, closed: false), .decide, more) }
            }
        }
        // The agent marked them as the answer, and the server says so.
        var t = try asking(his("9", "09:40", "Not this week", req: 1, #","via":"chat","in":"rq-1""#))
        t.state = "working"
        t.status5?.messages?["rp-2"] = "acknowledged"
        t.messages[0].replies?.list[1].acted = .init(at: "2026-12-28T09:40:00.000Z", how: "reply")
        let c = try cards(t)
        XCTAssertNil(c.box)
        XCTAssertEqual(c.chat, [])
    }

    // MARK: - A question that asks no more, by nothing he did

    /// The gate's question ended so, and the card waits on the fence's.
    private func ended(_ how: String = "history") throws -> OrgThread {
        var t = try asking()
        t.askId = "ask-3"
        t.ask = "Mend it?"
        t.status5?.messages = ["rp-1": "acknowledged", "rp-2": "acknowledged", "rp-3": "decide"]
        t.status5?.ended = .init(["rp-2": how])
        return t
    }
    private func question(_ name: String, _ at: String, ask: String, _ labels: [String] = ["Yes", "No"]) -> OrgThreadReply {
        OrgThreadReply(id: "rp-\(name)", name: name, at: "2026-12-28T\(at):00.000Z", text: "\(ask)?", kind: "ask", ask: "\(ask)?", askId: ask, choices: .init(labels.map { .init(label: $0) }))
    }

    func testHowAQuestionEndedIsReadLeniently() throws {
        func read(_ field: String) throws -> OrgThreadEnded? {
            let t = try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"th-1","title":"T","state":"working","createdAt":"2026-12-28T09:00:00.000Z","updatedAt":"2026-12-28T10:00:00.000Z","messages":[],"status5":{"thread":"wip"\#(field)}}"#.utf8))
            XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t)), t, field)
            return t.status5?.ended
        }
        XCTAssertEqual(try read(#","ended":{"rp-1":"history","rp-2":7,"rp-3":"replied"}"#), .init(["rp-1": "history", "rp-3": "replied"]))
        for bad in ["7", "[]", #""history""#] { XCTAssertEqual(try read(#","ended":\#(bad)"#), .init([:]), bad) }
        XCTAssertNil(try read(""))
    }

    func testWhatWasPutBackIsReadLeniently() throws {
        func read(_ field: String) throws -> OrgThreadMarked? {
            let t = try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"th-1","title":"T","state":"working","createdAt":"2026-12-28T09:00:00.000Z","updatedAt":"2026-12-28T10:00:00.000Z","messages":[],"status5":{"thread":"done"\#(field)}}"#.utf8))
            XCTAssertEqual(try JSONDecoder().decode(OrgThread.self, from: JSONEncoder().encode(t)), t, field)
            return t.status5?.putBack
        }
        XCTAssertEqual(try read(#","putBack":{"rp-1":true,"tm-2":false}"#), .init(["rp-1"]))
        for bad in ["7", "[]", #"{"rp-1":"yes"}"#] { XCTAssertEqual(try read(#","putBack":\#(bad)"#), .init([]), bad) }
        XCTAssertNil(try read(""))
    }

    /// The web's words for it (decision-ended.ts endedWord).
    func testItSaysWhyItAsksNoMore() throws {
        func says(_ change: (inout OrgThread) -> Void) throws -> String? {
            var t = try ended()
            change(&t)
            return OrgThreadItems.asksNoMore(t.messages[0].replies!.list[1], in: t)
        }
        XCTAssertEqual(try says { _ in }, "No longer asked")
        XCTAssertEqual(try says { $0.messages[0].replies?.list.append(question("A9", "09:25", ask: "stain")) }, "Replaced by a newer question")
        XCTAssertEqual(try says { $0.messages[1].replies?.list.append(question("A9", "09:25", ask: "ask-2")) }, "Asked again")
        XCTAssertEqual(try says {
            $0.messages[0].replies?.list.append(question("A9", "09:25", ask: "stain", ["Oak", "Pine"]))
            $0.letter = .init(id: "l-1", task: "task-1", options: [.init(id: "a", label: "Oak"), .init(id: "b", label: "Pine")])
        }, "Asked again in new words")
        XCTAssertNil(try says { $0.status5?.ended = .init(["rp-2": "replied"]) })
        XCTAssertNil(try says { $0.status5?.ended = nil }, "an older server")
    }

    /// On each card it is a message that says so: never acknowledged, never his to answer, whatever else the server says of it.
    @MainActor func testItNeverWaitsAndIsNeverAcknowledged() throws {
        var t = try ended()
        t.messages[0].replies?.list[1].voidWhy = "The gate is gone"
        let b = boxes(t), box = try XCTUnwrap((b.open + b.earlier).first { $0.named?.id == "rp-2" })
        XCTAssertEqual(box.did, .over("No longer asked"))
        XCTAssertEqual(box.over, "Reason: The gate is gone")
        XCTAssertNil(box.ack)
        XCTAssertEqual(OrgStatusWords.fold([box]), "No longer asked")
        let read = try XCTUnwrap((b.open + b.earlier).first { $0.named?.id == "rp-1" })
        XCTAssertEqual(OrgStatusWords.fold([read, box]), "Acknowledged, No longer asked")

        let light = OrgLightCard.of(.init(thread: t, boxes: b, now: Self.now))
        let row = try XCTUnwrap((light.rows + light.past.flatMap(\.rows)).first { $0.box.named?.id == "rp-2" })
        XCTAssertEqual(row.state, .over("No longer asked"))
        XCTAssertNil(row.decision, "it has no choices")
        XCTAssertFalse(row.state.waits)

        let answer = try XCTUnwrap(ChatCardsModel.fact(t, shared: [], byReply: true, now: Self.now).answers.first { $0.words == "Paint it?" })
        XCTAssertEqual([answer.over, answer.choice?.word, answer.ackAt], ["No longer asked", nil, nil])
        XCTAssertFalse(answer.acknowledged || answer.decides)

        // Its end comes before its status, and before the card's own question.
        t.askId = "ask-2"
        t.status5?.messages?["rp-2"] = "decide"
        t.status5?.messages?["rp-3"] = "acknowledged"
        let late = OrgThreadBoxes.of(t, shared: [], decision: true, now: Self.now, byReply: true)
        XCTAssertNil(late.decision)
        // An older server says none of it: as before.
        t = try ended()
        t.status5?.ended = nil
        XCTAssertNil((boxes(t).open + boxes(t).earlier).first { $0.named?.id == "rp-2" }?.did)
    }
}
