import XCTest
@testable import Walnut

/// The card's boxes read off the thread's own list (`OrgThreadItems`): every message of the node he has
/// not read is on the card with its own Acknowledge, and a press reads that one alone (2026-12-23, the
/// user: "I have not read it"). The expected boxes are what the server's cardBoxesOf gives for the
/// same threads.
final class OrgThreadItemsTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-12-23T10:00:00.000Z")!
    private static let stamp = "2026-12-23T10:00:00.000Z"

    private func reply(_ n: String, _ name: String, _ at: String, _ text: String, kind: String = "update", from: String = "summary", read: Bool = false, told: Bool = false) -> String {
        #"{"id":"rp-0000000000\#(n)","name":"\#(name)","at":"2026-12-23T\#(at):00.000Z","filedAt":"2026-12-23T\#(at):00.000Z","text":"\#(text)","kind":"\#(kind)","from":"\#(from)"\#(read ? #","acted":{"at":"2026-12-23T09:40:00.000Z","how":"ack"}"# : "")\#(told ? #","told":true,"acted":{"at":"2026-12-23T\#(at):00.000Z","how":"told"}"# : "")}"#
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
        let seen = try ids.map { id in OrgThreadAckSeen(id: id, at: try XCTUnwrap(OrgThreadItems.reply(id, on: t)).at) }
        return OrgThreadModel.optimistic(t, .edit(.ackAnswers(seen)), now: Self.now)
    }

    // MARK: - The boxes

    func testEveryUnreadReplyOfOneMessageIsABoxWithItsOwnAcknowledge() throws {
        let b = boxes(try several())
        XCTAssertEqual(b.open.map(\.ack), [
            OrgThreadAckSeen(id: "rp-000000000003", at: "2026-12-23T09:10:00.000Z"),
            OrgThreadAckSeen(id: "rp-000000000004", at: "2026-12-23T09:20:00.000Z"),
            OrgThreadAckSeen(id: "rp-000000000005", at: "2026-12-23T09:35:00.000Z"),
        ])
        XCTAssertEqual(b.open.map { $0.messages.map(\.id) }, [[], [], ["tm-aaaa02"]], "his words head the first reply after them, once")
        XCTAssertEqual(b.earlier.map(\.key), ["rp-000000000001", "tm-aaaa01"], "what he read is behind Earlier")
        XCTAssertEqual(b.open.map { OrgKeysBelow.status($0, earlier: false, closed: false, served: ["tm-aaaa02": "acknowledged"]) }, [.read, .read, .read])
        XCTAssertEqual(OrgKeysBelow.ackAll(b, closed: false, greyed: ["rp-000000000003"]), .reads(b.open.dropFirst().compactMap(\.ack)))
    }

    func testAServerThatReadsNoReplyByItsIdKeepsTheOldBoxes() throws {
        let old = OrgThreadBoxes.of(try several(), shared: [], decision: false, now: Self.now)
        XCTAssertFalse(old.byReply)
        XCTAssertFalse(old.open.contains { $0.ack.map { OrgThreadItems.isReply($0.id) } == true })
    }

    /// "What he sent, not answered yet, says WIP, never Acknowledged" (2026-12-23), also on a card the node
    /// calls answered with another reply still his to read, and whatever the server's word for it is.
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
                                                on: "rp-000000000066", now: Self.stamp).messages[0].replies?.list[0].acted?.how, "reply", "said at once, never Acknowledged first")
    }

    func testNewsBeforeADecisionStaysInSightWithItsOwnKey() throws {
        let t = try thread("needs", "decide", served: ["rp-000000000021": "read", "rp-000000000022": "decide"],
                           his("cccc01", "09:00", "Pick a colour with me.", req: 1,
                               reply("21", "A1", "09:05", "Both paints are in the shop."), reply("22", "A2", "09:10", "Which colour?", kind: "ask", from: "ask")))
        let b = boxes(t, decision: true)
        XCTAssertEqual(b.decision?.text, "Which colour?")
        XCTAssertNil(b.decision?.ack)
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["rp-000000000021"])
        XCTAssertEqual(b.earlier, [])
        XCTAssertEqual(OrgAckStay.othersWait(b, greyed: []), true, "his choice greys the decision alone")
    }

    func testTheFirstPostIsReadByItsOwnId() throws {
        let post = #","opener":{"id":"rp-0000000000a0","text":"The bus route changes.","at":"2026-12-23T09:00:00.000Z","from":"task:x","by":"agent","replies":[{"name":"A1","at":"2026-12-23T09:00:00.000Z","text":"The bus route changes.","kind":"update","from":"opener"},\#(reply("a1", "A2", "09:30", "It stops at the library now."))]}"#
        let t = try thread("answered", "read", served: ["rp-0000000000a0": "read", "rp-0000000000a1": "read"], opener: post)
        let b = boxes(t)
        XCTAssertEqual(b.open.map(\.kind), [.opener, .update])
        XCTAssertEqual(b.open.map { $0.ack?.id }, ["rp-0000000000a0", "rp-0000000000a1"])
        let one = OrgThreadModel.optimistic(t, .edit(.ackAnswers([b.open[0].ack!])), now: Self.now)
        XCTAssertEqual(boxes(one).open.map { $0.ack?.id }, ["rp-0000000000a1"])
    }

    func testAReadCardDrawsItsNewestAndAskedInATaskKeepsWhatHeHasNotRead() throws {
        let read = boxes(try several(read: true))
        XCTAssertEqual(read.open, [])
        XCTAssertEqual(read.newestRead?.key, "tm-aaaa02")
        XCTAssertEqual(boxes(try several(), bodyless: true).open.count, 3)
    }

    // MARK: - His press

    func testAPressReadsThatOneReplyAlone() throws {
        let t = try several()
        let after = try press(t, "rp-000000000004")
        XCTAssertEqual(boxes(after).open.compactMap { $0.ack?.id }, ["rp-000000000003", "rp-000000000005"])
        XCTAssertNil(after.closed)
        XCTAssertEqual(OrgThreadModel.statusGroup(after, now: Self.now), .read, "the card stays where it is")
        // While it is greyed in its place, the box is drawn as at his press.
        let stayed = OrgAckStay.asAtPress(after, t, boxes: ["rp-000000000004"])
        XCTAssertEqual(boxes(stayed).open.compactMap { $0.ack?.id }, ["rp-000000000003", "rp-000000000004", "rp-000000000005"])
        XCTAssertFalse(OrgAckStay.boxNews("rp-000000000004", was: t, now: after))
        XCTAssertEqual(OrgAckStay.readBase(after), OrgAckStay.readBase(t))
    }

    /// The grey box and its Undo hang on the box as he pressed it, for a reply that came after his first press too.
    func testAReplyThatCameAfterHisFirstPressGreysInItsPlaceToo() throws {
        let first = try several()
        var later = try press(first, "rp-000000000003")
        later.messages[1].replies?.list.append(.init(id: "rp-000000000006", name: "A2", at: "2026-12-23T09:58:00.000Z", text: "Three is safer.", kind: "update"))
        later.status5?.messages?["rp-000000000006"] = "read"
        let after = try press(later, "rp-000000000006")
        XCTAssertFalse(OrgAckStay.boxNews("rp-000000000006", was: first, now: after))
        let drawn = boxes(OrgAckStay.asAtPress(after, first, boxes: ["rp-000000000003", "rp-000000000006"]))
        XCTAssertEqual(drawn.open.last?.ack?.id, "rp-000000000006")
        XCTAssertEqual(drawn.open.count, 4)
    }

    func testOnePressNamesNoMoreThanTheServerTakes() throws {
        let many = (10..<70).map { reply("\($0)", "A\($0)", "09:\($0 % 50 + 10)", "News \($0).") }.joined(separator: ",")
        let t = try thread("working", "read", served: [:], #"{"id":"tm-ffff01","at":"2026-12-23T09:00:00.000Z","text":"q","req":1,"replies":[\#(many)]}"#)
        guard case .reads(let seen)? = OrgKeysBelow.ackAll(boxes(t), closed: false, greyed: []) else { return XCTFail("no key") }
        XCTAssertEqual(seen.count, 50)
    }

    func testTheLastPressClosesTheCard() throws {
        let after = try press(try several(), "rp-000000000003", "rp-000000000004", "rp-000000000005")
        XCTAssertEqual(after.closed?.how, "acked")
        XCTAssertEqual(OrgThreadItems.left(after), nil)
    }

    func testTheLastPressOnWorkInProgressPutsItBackWithIt() throws {
        let t = try thread("working", "read", served: ["rp-000000000031": "read"],
                           his("dddd01", "09:00", "Paint the fence.", req: 1, reply("31", "A1", "09:10", "The first coat is on.")))
        let after = try press(t, "rp-000000000031")
        XCTAssertNil(after.closed)
        XCTAssertEqual(after.status5?.thread, "wip")
        XCTAssertEqual(OrgThreadModel.statusGroup(after, now: Self.now), .working)
    }

    // MARK: - His words on one reply

    func testAReplyNamesTheOneReplyItAnswers() throws {
        let t = try several()
        let b = boxes(t).open[0]
        let ref = OrgKeysBelow.replyRef(b, reads: true)
        XCTAssertEqual(ref, .init(re: "tm-aaaa01", at: "2026-12-23T09:10:00.000Z", reply: "A3", ack: "rp-000000000003"))
        let after = OrgThreadModel.optimistic(t, .boxFollowUp(ref.seen), now: Self.now)
        XCTAssertEqual(boxes(after).open.compactMap { $0.ack?.id }, ["rp-000000000004", "rp-000000000005"])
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
        s.heard(try status(#","capabilities":["asks","thread-ack-by-reply"]"#))
        XCTAssertTrue(s.acksByReply)
        XCTAssertTrue(make().acksByReply, "a card opens as it was drawn last")
        s.heard(try status(""))
        XCTAssertFalse(make().acksByReply)
    }
}
