import SwiftUI
import XCTest
@testable import Walnut

/// A thread card with the keys of each conversation at its bottom (threads_keys_below): what each
/// conversation and the card say of themselves, what "Acknowledge n replies" reads, what a Reply
/// names, and which conversation the card's one field files his words under.
@MainActor
final class OrgKeysBelowTests: XCTestCase {
    private typealias Box = OrgThreadBoxes.Box
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func seen(_ id: String) -> OrgThreadAckSeen { OrgThreadAckSeen(id: id, at: "2026-12-04T09:01:00.000Z") }

    private func box(_ key: String, _ kind: OrgThreadBoxes.Kind = .answer, ack: Bool = true, waits: Bool = true) -> Box {
        var b = Box(key: key, kind: kind, messages: [], text: kind == .waiting ? nil : "Words", at: "2026-12-04T09:01:00.000Z")
        if ack { b.ack = seen(key) }
        if kind == .waiting { b = asked(b) }
        b.waits = waits
        return b
    }

    /// `b` under words of his.
    private func asked(_ b: Box) -> Box {
        Box(key: b.key, kind: b.kind, messages: [try! JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"\#(b.key)","at":"2026-12-04T09:00:00.000Z","text":"How much light?"}"#.utf8))],
            text: b.text, at: b.at, ack: b.ack)
    }

    private func boxes(_ open: [Box], decision: Box? = nil) -> OrgThreadBoxes.Boxes {
        var b = OrgThreadBoxes.Boxes()
        b.open = open
        b.decision = decision
        return b
    }

    /// Two questions, each answered; `status5` as the server serves it.
    private func thread(_ status5: String) throws -> OrgThread {
        try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"th-1","title":"Seedling light","state":"answered","createdAt":"2026-12-04T09:00:00.000Z","updatedAt":"2026-12-04T09:06:00.000Z"\(status5),
         "messages":[{"id":"tm-aaaa01","at":"2026-12-04T09:00:00.000Z","text":"How much light?","via":"chat","answer":{"text":"Fourteen hours.","at":"2026-12-04T09:01:00.000Z"}},
                     {"id":"tm-aaaa02","at":"2026-12-04T09:05:00.000Z","text":"Which lamp?","via":"chat","readsNothing":true,"answer":{"text":"The tall one.","at":"2026-12-04T09:06:00.000Z"}}]}
        """.utf8))
    }

    func testItsDescriptionIsHisToWriteAndAloneInTheWrite() throws {
        var t = try thread(#","status5":{"thread":"wip","boxes":{"tm-aaaa01":"wip"}},"group":"working","description":"Why the lamp""#)
        XCTAssertEqual(t.description, "Why the lamp")
        XCTAssertEqual(OrgThreadEdit.describe("Which lamp, and for how long").body.keys.sorted(), ["description"])
        t = OrgThreadModel.optimistic(t, .edit(.describe("Which lamp")), now: Date())
        XCTAssertEqual(t.description, "Which lamp")
        XCTAssertEqual(t.group, "working", "his words move no card")
        XCTAssertEqual(t.status5?.boxes, ["tm-aaaa01": "wip"])
        XCTAssertNil(OrgThreadDescriptionRow.saved("  \n", from: nil), "blank: nothing to save")
        XCTAssertNil(OrgThreadDescriptionRow.saved("Which lamp ", from: "Which lamp"))
        XCTAssertEqual(OrgThreadDescriptionRow.saved(" Which lamp", from: nil), "Which lamp")
        XCTAssertEqual(OrgThreadDescriptionRow.saved(String(repeating: "a", count: 9000), from: nil)?.count, 8000)
    }

    func testInForceNeedsTheBoxedCard() {
        XCTAssertTrue(OrgKeysBelow.inForce { _ in true })
        XCTAssertFalse(OrgKeysBelow.inForce { $0 != OrgKeysBelow.experimentID })
        XCTAssertFalse(OrgKeysBelow.inForce { $0 == OrgKeysBelow.experimentID }, "a card drawn without boxes has no conversation to put keys in")
    }

    func testAConversationAsksToBeReadExactlyWhenItHasTheKey() {
        for kind in [OrgThreadBoxes.Kind.answer, .holding, .waiting, .update, .opener] {
            for ack in [true, false] {
                for earlier in [true, false] {
                    let s = OrgKeysBelow.status(box("tm-aaaa01", kind, ack: ack), earlier: earlier, closed: false)
                    XCTAssertEqual(s == .read, ack && !earlier, "\(kind) ack \(ack) earlier \(earlier): \(s)")
                    XCTAssertNotEqual(s, .decide, "only the decision asks him to decide")
                }
            }
        }
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", .waiting, ack: false), earlier: false, closed: false), .wip)
        // Whether he still waits there is the server's word, as on the page (2026-12-24: messages he had handled still said WIP).
        let sent = box("tm-aaaa01", .waiting, ack: false), held = asked(box("tm-aaaa01", .holding, ack: false))
        for b in [sent, held] {
            XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false, served: ["tm-aaaa01": "acknowledged"]), .acknowledged, "he is through with it")
            XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false, served: ["tm-aaaa01": "wip"]), .wip)
            XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false, served: ["tm-aaaa01": "read"]), .wip, "the answer that covers it is not read, and has its own key")
            XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false, served: ["tm-bbbb01": "acknowledged"]), .wip, "just sent: the server has no word yet")
        }
        XCTAssertEqual(OrgKeysBelow.status(sent, earlier: false, closed: false, served: ["tm-aaaa01": "acknowledged"], finished: true), .wip, "a finished thread, and nobody said a word to it")
        XCTAssertEqual(OrgKeysBelow.status(held, earlier: false, closed: false, served: ["tm-aaaa01": "acknowledged"], finished: true), .acknowledged)
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", .waiting, ack: false), earlier: false, closed: false, served: ["tm-aaaa01": "wait"]), .wait, "handed on")
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", .waiting, ack: false, waits: false), earlier: false, closed: false), .acknowledged,
                       "the server marked it answered past")
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01"), earlier: false, closed: false, writing: true), .wip, "still being written")
        XCTAssertEqual(OrgKeysBelow.status(box("decision", .decision, ack: false), earlier: false, closed: false), .decide)
        XCTAssertEqual(OrgKeysBelow.status(box("decision", .decision, ack: false), earlier: false, closed: true), .acknowledged)
    }

    /// The words he reads (2026-12-24): one for what asks him, to read or to decide; the server's keys stay as they were.
    func testTheWordsOfEachStatus() throws {
        let words = Dictionary(uniqueKeysWithValues: OrgKeysBelow.Status.allCases.map { ($0.rawValue, $0.word) })
        XCTAssertEqual(words, ["decide": "Needs you", "read": "Needs you", "wip": "WIP", "wait": "Snoozed", "done": "Done", "acknowledged": "Acknowledged"])
        let now = try XCTUnwrap(WalnutTask.parseISO("2026-12-24T10:00:00.000Z"))
        XCTAssertEqual(OrgStatusWords.snoozedUntil(nil, now: now), "Snoozed")
        XCTAssertEqual(OrgStatusWords.snoozedUntil("2026-12-24T09:00:00.000Z", now: now), "Snoozed", "its time has passed")
        let until = "2026-12-26T10:00:00.000Z"
        XCTAssertEqual(OrgStatusWords.snoozedUntil(until, now: now), "Snoozed until \(OrgThreadModel.backAt(until, now: now))")
        XCTAssertEqual(OrgStatusWords.Did.replied.word(), "Replied")
        XCTAssertEqual(OrgStatusWords.Did.chose("Slate grey").word(), "Chose Slate grey")
        XCTAssertEqual(OrgStatusWords.Did.chose("The slate grey with a white frame").word(short: true), "Chose The slate grey\u{2026}")
        XCTAssertEqual(OrgStatusWords.Did.chose(nil).word(), "Chose")
    }

    /// Holding words of the node with none of his over them are one message, never WIP.
    func testAMessageAloneIsNeverAtWorkNorDone() {
        XCTAssertEqual(OrgKeysBelow.status(box("rp-1", .holding, ack: false), earlier: false, closed: false), .acknowledged)
        XCTAssertEqual(OrgKeysBelow.status(asked(box("tm-aaaa01", .holding, ack: false)), earlier: false, closed: false), .wip, "his question waits under them")
        for own in ["decide", "read", "wait", "acknowledged"] {
            var b = own == "decide" ? box("rp-1", .decision, ack: false) : box("rp-1", ack: own == "read")
            b.status = own
            XCTAssertEqual(OrgKeysBelow.status(b, earlier: false, closed: false).rawValue, own)
        }
    }

    /// One answer to two of his messages is filed under one of them: the box says what the most urgent says (2026-12-25:
    /// a card that said "Needs you" drew its unread answer as one line, Acknowledged).
    func testABoxOfSeveralMessagesSaysTheMostUrgentOfThem() {
        let one = asked(box("tm-aaaa01"))
        let b = Box(key: one.key, kind: one.kind, messages: one.messages + asked(box("tm-aaaa02")).messages, text: one.text, at: one.at, ack: one.ack)
        let status = { (served: [String: String]) in OrgKeysBelow.status(b, earlier: false, closed: false, served: served) }
        XCTAssertEqual(status(["tm-aaaa01": "acknowledged", "tm-aaaa02": "read"]), .read)
        XCTAssertEqual(status(["tm-aaaa01": "acknowledged", "tm-aaaa02": "wip"]), .wip)
        XCTAssertEqual(status(["tm-aaaa01": "acknowledged"]), .acknowledged)
    }

    func testOnlyWhatAsksHimIsNotGrey() {
        XCTAssertEqual(OrgKeysBelow.Status.allCases.filter(\.asksHim), [.decide, .read])
    }

    func testAConversationWithNothingForHimIsOneLineAndADecisionNever() {
        for s in OrgKeysBelow.Status.allCases {
            XCTAssertEqual(OrgKeysBelow.quiet(box("tm-aaaa01"), status: s), s != .read && s != .decide && s != .wip, "\(s)")
            XCTAssertFalse(OrgKeysBelow.quiet(box("decision", .decision), status: s), "\(s)")
        }
    }

    /// What was drawn whole stays whole where it stands, whatever he reads; one read before the page drew the card is a line.
    func testWhatHeReadsStaysWhereItWasDrawn() {
        let d = OrgDrawnOpen()
        XCTAssertFalse(d.isLine("th-1", folds: false, own: nil))
        XCTAssertFalse(d.isLine("th-1", folds: true, own: nil), "his press folds nothing")
        XCTAssertTrue(d.isLine("th-1", folds: true, own: false), "his own fold does")
        XCTAssertTrue(d.isLine("th-1", folds: true, own: nil), "and is kept when the card is made again")
        XCTAssertTrue(d.isLine("th-2", folds: true, own: nil), "read before the page drew it")
        XCTAssertFalse(d.isLine("th-2", folds: true, own: true), "his Show opens it")
        XCTAssertTrue(d.isLine("th-2", folds: true, own: nil), "which only the card he pressed it on keeps")
        XCTAssertFalse(d.isLine("th-4", folds: true, own: nil, asked: true), "a push asked for it")
        XCTAssertFalse(d.isLine("th-4", folds: true, own: nil), "and it stays once that is spent")

        var b = d.draw("th-1", open: ["a", "b"], quiet: ["b"])
        XCTAssertEqual(b, .init(lines: ["b"], shown: ["a", "b"]))
        b = d.draw("th-1", open: ["b"], quiet: ["b"])
        XCTAssertEqual(b.shown, ["a", "b"], "the one he read stays whole where it stands")
        b = d.draw("th-1", open: ["b", "c"], quiet: ["c"])
        XCTAssertEqual(b.lines, [], "one with something for him again is whole, and one that joins is whole")
        XCTAssertEqual(d.draw("th-3", open: ["y"], quiet: []).shown, ["y"])

        d.clear(["th-1"])
        XCTAssertTrue(d.isLine("th-1", folds: true, own: nil), "his Clear all folds it")
        XCTAssertEqual(d.draw("th-1", open: ["c"], quiet: []).shown, ["c"])
        XCTAssertEqual(d.draw("th-3", open: ["z"], quiet: []).shown, ["y", "z"], "no other card's")
        d.startOver(keeping: ["th-3"])
        XCTAssertTrue(d.isLine("th-4", folds: true, own: nil), "the page is drawn anew")
        XCTAssertEqual(d.draw("th-3", open: ["z"], quiet: []).shown, ["y", "z"], "but for the one he acts on")
    }

    func testAReadConversationStandsWhereItsTimePutsIt() {
        let at = { (k: String, t: String) in OrgThreadBoxes.Box(key: k, kind: .answer, messages: [], text: "words", at: t) }
        let open = [at("b", "2026-12-23T02:00:00Z"), at("d", "2026-12-23T04:00:00Z")]
        let earlier = [at("a", "2026-12-23T01:00:00Z"), at("c", "2026-12-23T03:00:00Z"), at("e", "2026-12-23T05:00:00Z")]
        XCTAssertEqual(OrgBoxRow.byTime(open, earlier: earlier).map(\.key), ["a", "b", "c", "d", "e"])
        XCTAssertEqual(OrgBoxRow.byTime([], earlier: earlier).map(\.key), ["a", "c", "e"])
    }

    /// 2026-12-25, the user: "acknowledged, and you do not hide it"; "still Earlier". What he is done with is
    /// one line in its place, and one he has not read stands between two such lines in full.
    func testWhatHeIsDoneWithIsOneLineInItsPlaceAndAnUnreadOneNeverIs() {
        let keys = { (rows: [OrgBoxRow]) in rows.map(\.id) }
        let list = ["a", "b", "c", "d"].map { box($0) }
        let rows = OrgBoxRow.rows(list, read: { $0.key != "c" }) { $0.key != "c" }
        XCTAssertEqual(rows, [.run([list[0], list[1]]), .one(list[2], read: false), .run([list[3]])])
        XCTAssertEqual(keys(OrgBoxRow.rows(list, read: { _ in false }) { _ in false }), ["a", "b", "c", "d"])
        XCTAssertEqual(keys(OrgBoxRow.rows(list, read: { _ in true }) { _ in true }), ["run\na"])
        XCTAssertEqual(OrgBoxRow.runName(2, acknowledged: true), "Acknowledged \u{00B7} 2")
        XCTAssertEqual(OrgBoxRow.runName(1, acknowledged: false), "1 message")
    }

    func testACardThatAsksNothingOfHimIsOneLine() {
        for s in OrgKeysBelow.Status.allCases {
            XCTAssertEqual(OrgKeysBelow.lineCard(s, answered: false, writing: false), s != .read && s != .decide, "\(s)")
            XCTAssertFalse(OrgKeysBelow.lineCard(s, answered: true, writing: false), "his choice stays marked on it")
            XCTAssertFalse(OrgKeysBelow.lineCard(s, answered: false, writing: true))
        }
        XCTAssertFalse(OrgKeysBelow.lineCard(nil, answered: false, writing: false), "an older server says nothing: as before")
    }

    func testTheCardsStatusAgreesWithItsConversations() {
        func head(_ served: String?, _ b: OrgThreadBoxes.Boxes?, closed: Bool = false, snoozed: Bool = false, key: Bool = false) -> OrgKeysBelow.Status? {
            OrgKeysBelow.headStatus(served: served, boxes: b, closed: closed, snoozed: snoozed, cardKey: key)
        }
        let unread = boxes([box("tm-aaaa01")]), read = boxes([box("tm-aaaa01", ack: false)])
        XCTAssertNil(head(nil, unread), "a server with no statuses: the card keeps its old word")
        XCTAssertNil(head("some_new_word", unread), "a status this build does not know")
        XCTAssertEqual(head("wip", unread), .read)
        XCTAssertEqual(head("read", read), .wip, "nothing on it to read: never a card asking for what it does not show")
        XCTAssertEqual(head("read", read, closed: true), .done)
        XCTAssertEqual(head("read", read, key: true), .read, "its own Acknowledge is there to press")
        XCTAssertEqual(head("read", boxes([box("tm-aaaa01")], decision: box("decision", .decision, ack: false))), .decide)
        let decision = box("decision", .decision, ack: false)
        func answered(_ b: OrgThreadBoxes.Boxes) -> OrgKeysBelow.Status? {
            OrgKeysBelow.headStatus(served: "decide", boxes: b, closed: false, snoozed: false, cardKey: false, decided: true)
        }
        XCTAssertEqual(answered(boxes([box("tm-aaaa01")], decision: decision)), .read, "answered: only the reply beside it is left")
        XCTAssertEqual(answered(boxes([], decision: decision)), .wip, "answered: never still asking him to decide")
        XCTAssertEqual(head("wait", unread, snoozed: true), .wait, "he snoozed it himself")
        XCTAssertEqual(head("wait", unread), .read)
        XCTAssertEqual(head("done", read), .done)
    }

    /// The server judges each conversation (`status5.boxes`): the card is grouped and worded by that alone.
    func testTheServersStatusGroupsTheCardAndWordsEachConversation() throws {
        func served(_ status: String, state: String = "pending") throws -> OrgThread {
            var t = try thread(#","status5":{"thread":"\#(status)","boxes":{"tm-aaaa01":"acknowledged","tm-aaaa02":"\#(status == "done" ? "acknowledged" : status)"}}"#)
            t.state = state
            t.ackedAt = "2026-12-04T09:07:00.000Z"
            return t
        }
        let on = OrgThreadDoneKind.Switches { _ in true }, now = Date()
        func place(_ t: OrgThread) -> String {
            let s = OrgThreadModel.sections([t], now: now, doneKinds: on)
            let all = [("open", s.open), ("finished", s.finished), ("working", s.working), ("waiting", s.waiting), ("triage", s.triage), ("known", s.known)]
            return all.filter { !$0.1.isEmpty }.map(\.0).joined(separator: "+")
        }
        XCTAssertEqual(place(try served("done")), "finished", "he read a finished result: Done, never Pending triage")
        XCTAssertNil(OrgThreadModel.ackCardLine(try served("done")), "no line about the AI deciding")
        XCTAssertEqual(place(try served("wip", state: "answered")), "working")
        XCTAssertEqual(place(try served("wait", state: "answered")), "waiting")
        XCTAssertEqual(place(try served("read", state: "working")), "open")
        XCTAssertEqual(OrgThreadModel.group(try served("decide"), inView: true, now: now, doneKinds: on), .needs)
        // The Threads tab counts the same cards the heads of the two groups for him hold, whatever `counted` says.
        for (status, needs) in [("decide", true), ("read", true), ("wip", false), ("wait", false), ("done", false)] {
            var t = try served(status)
            t.counted = !needs
            XCTAssertEqual(OrgThreadModel.needsHim(t), needs, status)
        }
        let words = try served("read").status5?.boxes
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01"), earlier: false, closed: false, served: words), .acknowledged)
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa02"), earlier: false, closed: false, served: words), .read)
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa02", ack: false), earlier: false, closed: false, served: words), .wip, "no key to end it: no word")
        XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa02"), earlier: false, closed: false, writing: true, served: words), .wip)
        XCTAssertEqual(OrgKeysBelow.headStatus(served: "wait", boxes: boxes([box("tm-aaaa01")]), closed: false, snoozed: false, cardKey: false, whole: true), .wait)
    }

    /// The web's owedIn: the last thing he asked has no answer, and nothing was said after it.
    func testAQuestionNobodyAnsweredSaysNoReplyYet() {
        func his(_ id: String, _ at: String, _ extra: String = "") -> OrgThreadMessage {
            try! JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"\#(id)","at":"2026-12-04T\#(at):00.000Z","text":"Words"\#(extra)}"#.utf8))
        }
        func ask(_ at: String, _ extra: String = "", waits: Bool = true) -> Box {
            var b = Box(key: "q\(at)", kind: .waiting, messages: [his("q\(at)", at, extra)], text: nil, at: "2026-12-04T\(at):00.000Z")
            b.waits = waits
            return b
        }
        func said(_ at: String) -> Box { Box(key: "a\(at)", kind: .answer, messages: [his("h\(at)", "09:00")], text: "Words", at: "2026-12-04T\(at):00.000Z") }
        XCTAssertTrue(OrgKeysBelow.owed(in: [ask("09:10")]))
        XCTAssertTrue(OrgKeysBelow.owed(in: [said("09:05"), ask("09:10")]), "an answer to the one before is none to this")
        XCTAssertFalse(OrgKeysBelow.owed(in: [ask("09:10"), said("09:12")]), "answered past it")
        XCTAssertTrue(OrgKeysBelow.owed(in: [ask("09:10"), said("09:12"), ask("09:14")]))
        XCTAssertFalse(OrgKeysBelow.owed(in: [said("09:05")]))
        XCTAssertFalse(OrgKeysBelow.owed(in: [ask("09:10", waits: false)]), "a short word on an answer waits for nothing")
        var handed = ask("09:10")
        handed.handedTo = ["mx1"]
        XCTAssertFalse(OrgKeysBelow.owed(in: [handed]), "its line says who has it")
        XCTAssertFalse(OrgKeysBelow.owed(in: []))
    }

    func testAcknowledgeNRepliesReadsWhatAsksHimToRead() {
        let three = boxes([box("tm-aaaa01"), box("tm-aaaa02"), box("tm-aaaa03"), box("tm-aaaa04", .waiting, ack: false)])
        func all(_ b: OrgThreadBoxes.Boxes?, greyed: Set<String> = [], served: [String: String]? = nil, closed: Bool = false) -> OrgKeysBelow.AckAll? {
            OrgKeysBelow.ackAll(b, closed: closed, greyed: greyed, served: served)
        }
        XCTAssertEqual(all(three), .reads([seen("tm-aaaa01"), seen("tm-aaaa02"), seen("tm-aaaa03")]))
        XCTAssertEqual(all(three, greyed: ["tm-aaaa01"]), .reads([seen("tm-aaaa02"), seen("tm-aaaa03")]))
        XCTAssertEqual(all(three, served: ["tm-aaaa02": "wait"]), .reads([seen("tm-aaaa01"), seen("tm-aaaa03")]), "put aside: a line with no key")
        XCTAssertEqual(OrgKeysBelow.ackAll(three, closed: false, greyed: [], writing: "tm-aaaa03"), .reads([seen("tm-aaaa01"), seen("tm-aaaa02")]), "its words are covered by the ones being written")
        XCTAssertNil(all(three, greyed: ["tm-aaaa01", "tm-aaaa02", "tm-aaaa03"]), "a question of his has no answer: never All acknowledged")
        let answered = boxes(Array(three.open.dropLast()))
        XCTAssertEqual(all(answered, greyed: ["tm-aaaa01", "tm-aaaa02", "tm-aaaa03"]), .done, "the key stays in its place, off")
        XCTAssertNil(all(boxes([box("tm-aaaa01")])), "one conversation has its own key")
        XCTAssertNil(all(three, closed: true))
        XCTAssertNil(all(nil))
        XCTAssertEqual(OrgKeysBelow.ackAllLabel(1), "Acknowledge 1 reply")
        XCTAssertEqual(OrgKeysBelow.ackAllLabel(4), "Acknowledge 4 replies")
    }

    func testAReplyNamesItsConversationAndNeverTheDecision() {
        let b = box("tm-aaaa01")
        XCTAssertEqual(OrgKeysBelow.replyRef(b, reads: true).at, OrgThreadBoxes.ref(b)?.at)
        XCTAssertNotNil(OrgThreadBoxes.ref(b)?.at)
        XCTAssertEqual(OrgKeysBelow.replyRef(b, reads: false), .init(re: "tm-aaaa01", at: nil), "nothing left there to read")
        for key in ["decision", "h-3"] {
            XCTAssertEqual(OrgKeysBelow.replyRef(box(key, .decision, ack: false), reads: true), .init(re: "description", at: nil))
        }
    }

    /// The words in the card's field go where he meant when he began them, whatever comes while he types.
    func testTheCardsFieldKeepsTheTargetHeBeganFor() throws {
        let two = OrgThreadBoxes.of(try thread(""), shared: [], decision: false, now: now)
        func go(_ b: OrgThreadBoxes.Boxes?, open: String? = nil, lock: String?, greyed: Set<String> = []) -> (String, reads: Bool) {
            switch OrgKeysBelow.fieldTarget(b, open: open, lock: lock, greyed: greyed) {
            case .decision: return ("decision", false)
            case .card: return ("card", false)
            case .conversation(let b, let ref): return (b.key, ref.at != nil)
            }
        }
        let ask = OrgKeysBelow.decisionLock("Which colour?")
        XCTAssertTrue(go(two, lock: nil) == ("tm-aaaa02", true), "the newest")
        XCTAssertTrue(go(two, lock: "tm-aaaa01") == ("tm-aaaa01", true), "a newer one never takes them")
        XCTAssertTrue(go(two, lock: "tm-aaaa01", greyed: ["tm-aaaa01"]) == ("tm-aaaa01", false), "acknowledged meanwhile")
        XCTAssertTrue(go(two, lock: "tm-ffff09") == ("tm-aaaa02", false), "gone: the newest, which they were not begun for, is not read")

        var behind = two
        behind.earlier = [behind.open.removeFirst()]
        XCTAssertTrue(go(behind, lock: "tm-aaaa01") == ("tm-aaaa01", false), "behind Earlier it is still that one")

        // A question opens while he types to the first: his words never answer it.
        var deciding = two
        deciding.decision = box("decision", .decision, ack: false)
        XCTAssertTrue(go(deciding, open: ask, lock: "tm-aaaa01") == ("tm-aaaa01", true))
        XCTAssertTrue(go(deciding, open: ask, lock: nil) == ("decision", false))
        XCTAssertTrue(go(deciding, open: ask, lock: ask) == ("decision", false))
        XCTAssertTrue(go(deciding, open: OrgKeysBelow.decisionLock("Which size?"), lock: ask) == ("tm-aaaa02", false), "another question: no answer to it")
        XCTAssertTrue(go(two, lock: ask) == ("tm-aaaa02", false), "answered elsewhere: a reply, no answer")
        // The answer to the first comes as the question itself: the box is the decision, under the same key.
        var turned = two
        turned.open.removeFirst()
        turned.decision = box("tm-aaaa01", .decision, ack: false)
        XCTAssertTrue(go(turned, open: ask, lock: "tm-aaaa01") == ("tm-aaaa01", false))
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: ask, lock: "tm-aaaa01"), "typed under it before it asked")
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: ask, lock: OrgKeysBelow.decisionLock("Which size?")), "begun for another question")
        XCTAssertFalse(OrgKeysBelow.answersDecision(open: nil, lock: nil))
        XCTAssertTrue(OrgKeysBelow.answersDecision(open: ask, lock: ask))
        deciding.open = []
        XCTAssertEqual(OrgKeysBelow.fieldTarget(deciding, open: ask, lock: "tm-ffff09", greyed: []),
                       .conversation(try XCTUnwrap(deciding.decision), ref: .init(re: "description", at: nil)), "nothing else to name: still no answer")
        XCTAssertTrue(go(nil, open: ask, lock: nil) == ("decision", false))
        XCTAssertTrue(go(nil, lock: nil) == ("card", false))
    }

    func testTheLineUnderTheFieldSaysWhereHisWordsGo() throws {
        let two = OrgThreadBoxes.of(try thread(""), shared: [], decision: false, now: now)
        func line(_ lock: String?, open: String? = nil) -> String? {
            OrgKeysBelow.fieldLine(OrgKeysBelow.fieldTarget(two, open: open, lock: lock, greyed: []), lock: lock, newest: "tm-aaaa02",
                                   question: "Which colour for the fence by the road?")
        }
        let ask = OrgKeysBelow.decisionLock("Which colour?")
        XCTAssertNil(line(nil), "an empty field says nothing")
        XCTAssertEqual(line("tm-aaaa02"), "Reply to the newest message")
        XCTAssertEqual(line("tm-aaaa01"), "Reply to: How much light?")
        XCTAssertEqual(line(ask, open: ask), "Answers: Which colour for the fence by\u{2026}")
        XCTAssertEqual(OrgKeysBelow.fieldLine(.decision, lock: ask, newest: nil, question: "Which colour?", options: true),
                       "Answers: Which colour?\nAn option you press sends these words too", "he is told before the press takes them")
        XCTAssertEqual(line(ask), "That question is no longer open: this goes as a reply to the newest message")
    }

    func testALineThatNamesAMessageNeverShowsAPassword() {
        XCTAssertEqual(OrgKeysBelow.firstWords("password: hunter2024"), "password: \(CredentialText.mask)")
        XCTAssertEqual(OrgKeysBelow.firstWords("482913"), CredentialText.standIn)
        XCTAssertEqual(OrgKeysBelow.firstWords(""), "")
    }

    func testALineThatNamesAMessageShowsNoMarkdownMarks() {
        XCTAssertEqual(OrgKeysBelow.firstWords("**Two pots of the fern stand in the hall** now"), "Two pots of the fern stand\u{2026}", "bold cut in two")
        XCTAssertEqual(OrgKeysBelow.firstWords("See [the plan](https://example.com/a) and `water`"), "See the plan and water")
    }

    func testAQuestionThatHoldsACodeNamesItHidden() {
        XCTAssertEqual(OrgKeysBelow.fieldLine(.decision, lock: OrgKeysBelow.decisionLock("q"), newest: nil, question: "code: 482913"),
                       "Answers: code: \(CredentialText.mask)")
    }

    /// Walk of 2026-12-23: after his option his words stood in the greyed field still "sends these words too".
    func testTheLineUnderTheGreyedFieldSaysHisWordsAreSentInTheSameHeight() {
        let ask = OrgKeysBelow.decisionLock("Which colour?")
        let before = OrgKeysBelow.fieldLine(.decision, lock: ask, newest: nil, question: "Which colour?", options: true)
        XCTAssertEqual(OrgKeysBelow.sentLine(before), "Answers: Which colour?\nSent with your choice")
        XCTAssertNil(OrgKeysBelow.sentLine(nil), "a line appears and the card grows")
    }

    /// The same walk: his Reply to the first conversation stood last on the card and named none.
    func testHisReplySaysWhichConversationItIsTo() throws {
        func message(_ id: String, _ text: String, re: String? = nil) throws -> OrgThreadMessage {
            let r = re.map { #","re":"\#($0)","inBox":true"# } ?? ""
            return try JSONDecoder().decode(OrgThreadMessage.self, from: Data(#"{"id":"\#(id)","at":"2026-12-23T09:00:00.000Z","text":"\#(text)"\#(r)}"#.utf8))
        }
        var t = try thread("")
        t.messages = [try message("tm-aaaa01", "How much light does a fern need?"), try message("tm-aaaa02", "And water?"),
                      try message("tm-aaaa03", "In the hall too?", re: "tm-aaaa01"), try message("tm-aaaa04", "Which pot?", re: "tm-aaaa03"), try message("tm-aaaa05", "Thanks")]
        let drawn = t.messages.map { Box(key: $0.id, kind: .answer, messages: [$0], text: "Words", at: $0.at) }
        XCTAssertEqual(t.messages.map { OrgKeysBelow.repliesTo($0, in: t, drawn: drawn) },
                       [nil, nil, "How much light does a fern\u{2026}", nil, nil], "one right after the other needs no name")
        XCTAssertEqual(OrgKeysBelow.repliesTo(t.messages[3], in: t, drawn: drawn, folded: ["tm-aaaa03"]), "In the hall too?", "what it answers is in a folded line")
        // Two lines of his to one message, in one conversation: said once.
        let two = [drawn[0], drawn[1], Box(key: "tm-aaaa03", kind: .waiting, messages: [t.messages[2], try message("tm-aaaa06", "Or the bath?", re: "tm-aaaa01")], text: nil, at: "")]
        XCTAssertEqual(two[2].messages.map { OrgKeysBelow.repliesTo($0, in: t, drawn: two) }, ["How much light does a fern\u{2026}", nil])
    }

    /// 2026-12-25: his reply to an answer stood under the update that came after that answer. The two are
    /// kept under one message of his, so only the id of what he wrote it on tells them apart.
    func testHisReplyNamesTheAnswerWhenAnUpdateStandsBetween() throws {
        var t = try thread("")
        func message(_ json: String) throws -> OrgThreadMessage { try JSONDecoder().decode(OrgThreadMessage.self, from: Data(json.utf8)) }
        t.messages = [
            try message(#"{"id":"tm-aaaa01","at":"2026-12-23T09:00:00.000Z","text":"Two hinges or three?","req":1,"replies":[{"id":"rp-01","name":"A1","at":"2026-12-23T09:01:00.000Z","text":"Three.","kind":"answer"},{"id":"rp-02","name":"A2","at":"2026-12-23T09:02:00.000Z","text":"Brass ones are cheaper.","kind":"update"}]}"#),
            try message(#"{"id":"tm-aaaa02","at":"2026-12-23T09:03:00.000Z","text":"Three then","re":"tm-aaaa01","inBox":true,"replyTo":{"thread":"th-1","id":"rp-01"}}"#),
        ]
        var answer = Box(key: "tm-aaaa01", kind: .answer, messages: [t.messages[0]], text: "Three.", at: "2026-12-23T09:01:00.000Z")
        answer.named = .init(re: "tm-aaaa01", reply: "A1")
        var update = Box(key: "rp-02", kind: .update, messages: [], text: "Brass ones are cheaper.", at: "2026-12-23T09:02:00.000Z")
        update.named = .init(re: "tm-aaaa01", reply: "A2")
        let his = Box(key: "tm-aaaa02", kind: .waiting, messages: [t.messages[1]], text: nil, at: "2026-12-23T09:03:00.000Z")
        XCTAssertEqual(OrgKeysBelow.repliesTo(t.messages[1], in: t, drawn: [answer, update, his]), "Three.", "the very message he replied to")
        XCTAssertNil(OrgKeysBelow.repliesTo(t.messages[1], in: t, drawn: [answer, his]), "it stands right under it")
        // Two messages of his in one conversation: the second is the one he replied to.
        let second = try message(#"{"id":"tm-aaaa09","at":"2026-12-23T09:00:30.000Z","text":"Or a sliding door?"}"#)
        t.messages.insert(second, at: 1)
        answer.messages.append(second)
        t.messages[2].replyTo = .init(id: "tm-aaaa09")
        XCTAssertEqual(OrgKeysBelow.repliesTo(t.messages[2], in: t, drawn: [answer, update, his]), "Or a sliding door?")
        t.messages.remove(at: 1)
        answer.messages.removeLast()
        t.messages[1].replyTo = .init(id: "rp-02")
        XCTAssertNil(OrgKeysBelow.repliesTo(t.messages[1], in: t, drawn: [answer, update, his]), "it answers the update")
        XCTAssertEqual(OrgKeysBelow.repliesTo(t.messages[1], in: t, drawn: [update, answer, his]), "Brass ones are cheaper.")
    }

    /// The one rule (2026-12-25, the user: "it says Needs you, but what do you need me for?"): whatever the
    /// server says of a box or a card, "Needs you" stands only beside a key that ends it.
    func testNeedsYouIsNeverSaidWithoutAKeyThatEndsIt() {
        for word in ["decide", "read"] {
            for kind in [OrgThreadBoxes.Kind.answer, .holding, .update, .opener, .decision] {
                for ack in [true, false] {
                    var own = box("tm-aaaa01", kind, ack: ack)
                    own.status = word
                    let key = ack || kind == .decision
                    XCTAssertEqual(OrgKeysBelow.status(own, earlier: false, closed: false).asksHim, key, "\(word) \(kind) \(ack)")
                    XCTAssertEqual(OrgKeysBelow.status(box("tm-aaaa01", kind, ack: ack), earlier: false, closed: false, served: ["tm-aaaa01": word]).asksHim, key, "\(word) \(kind) \(ack)")
                }
            }
        }
        func head(_ b: OrgThreadBoxes.Boxes, key: Bool = false) -> OrgKeysBelow.Status? {
            OrgKeysBelow.headStatus(served: "read", boxes: b, closed: false, snoozed: false, cardKey: key, whole: true)
        }
        XCTAssertEqual(head(boxes([box("tm-aaaa01", ack: false)])), .wip, "nothing on the card to press")
        XCTAssertEqual(head(boxes([box("tm-aaaa01", ack: false)]), key: true), .read, "the card's own Acknowledge")
        XCTAssertEqual(head(boxes([box("tm-aaaa01")])), .read)
        XCTAssertEqual(OrgKeysBelow.headStatus(served: "read", boxes: nil, closed: false, snoozed: false, cardKey: false, whole: true), .wip, "a card that draws no conversation")
        XCTAssertEqual(OrgKeysBelow.headStatus(served: "read", boxes: nil, closed: false, snoozed: false, cardKey: true, whole: true), .read)
    }

    /// The same walk: both its conversations said "Replied" and "WIP", its head still "Needs you".
    func testTheHeadSaysWIPOnceHisFollowUpAnsweredTheLastThatAsked() {
        func head(_ served: String, followed: Bool) -> OrgKeysBelow.Status? {
            OrgKeysBelow.headStatus(served: served, boxes: boxes([box("tm-aaaa01")]), closed: false, snoozed: false, cardKey: false, whole: true, followed: followed)
        }
        XCTAssertEqual(head("read", followed: true), .wip)
        XCTAssertEqual(head("read", followed: false), .read)
        XCTAssertEqual(head("decide", followed: true), .decide, "its decision is still his")
    }

    func testWhereHisWordsGoIsKeptWithTheirDraft() {
        let card = "thread-follow-up:test/\(UUID().uuidString)"
        XCTAssertNil(OrgThreadFollowUpDraft.lock(card: card))
        OrgThreadFollowUpDraft.setLock("tm-aaaa01", card: card)
        XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: card), "tm-aaaa01")
        OrgThreadFollowUpDraft.setLock(nil, card: card)
        XCTAssertNil(OrgThreadFollowUpDraft.lock(card: card))
    }

    func testTheServersStatusIsReadAndNeverBreaksAThread() throws {
        XCTAssertEqual(try thread(#","status5":{"thread":"read","messages":{"tm-aaaa01":"read"}}"#).status5?.thread, "read")
        XCTAssertNil(try thread("").status5)
        XCTAssertNil(try thread(#","status5":{}"#).status5?.thread)
    }

    /// A card is never told a height: laid out a hair short of what its words take, a line was cut with an
    /// ellipsis (2026-12-23).
    func testACardIsNeverToldAHeight() {
        final class Told: @unchecked Sendable { var heights: [CGFloat?] = [] }
        struct Card: Layout {
            let told: Told
            func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { CGSize(width: 300.3, height: 120.2) }
            func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) { told.heights.append(proposal.height) }
        }
        let told = Told()
        let host = UIHostingController(rootView: ScrollView { OrgOwnWidth { Card(told: told) { Color.clear } } })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 600))
        window.rootViewController = host
        window.isHidden = false
        host.view.layoutIfNeeded()
        XCTAssertFalse(told.heights.isEmpty, "never laid out")
        XCTAssertTrue(told.heights.allSatisfy { $0 == nil }, "told \(told.heights)")
        window.isHidden = true
    }

    /// Acknowledge drawn out of sight keeps its whole room, also with the reader's focus on it: on iOS 26 a view
    /// hidden outside `accessibilityFocused` kept 10 pt, and Reply slid to where he had pressed (2026-12-26).
    func testAHiddenAcknowledgeKeepsItsRoomWithTheReadersFocusOnIt() {
        struct Key: View {
            let hidden: Bool
            @AccessibilityFocusState private var focus: String?
            var body: some View {
                Button {} label: { Text("Acknowledge").lineLimit(1) }
                    .buttonStyle(.walnut(.secondary, size: .small))
                    .modifier(OrgAckFocus(focus: $focus, key: "a", hidden: hidden))
                    .fixedSize()
            }
        }
        func width(_ hidden: Bool) -> CGFloat {
            UIHostingController(rootView: Key(hidden: hidden)).sizeThatFits(in: CGSize(width: 400, height: 400)).width
        }
        XCTAssertGreaterThan(width(false), 60)
        XCTAssertEqual(width(true), width(false), accuracy: 0.5)
    }

    /// His Acknowledge keeps the key row's lines, whatever time stood beside "Needs you": with a day before it the
    /// time took a line of its own, "Acknowledged" did not, and all below moved up (2026-12-26).
    func testAnAcknowledgeKeepsTheKeyRowsHeight() {
        func height(_ status: some View, _ width: CGFloat) -> CGFloat {
            let foot = OrgConversationFoot { status } keys: {
                Button("Reply") {}.buttonStyle(.walnut(.tool, size: .small))
                Button("Acknowledge") {}.buttonStyle(.walnut(.secondary, size: .small))
            }
            return UIHostingController(rootView: foot.frame(width: width)).sizeThatFits(in: CGSize(width: width, height: 400)).height
        }
        var lines: Set<CGFloat> = []
        for time in ["9:10 PM", "12:48 AM", "Dec 26, 9:10 PM"] {
            for width: CGFloat in [300, 334, 380] {
                let was = OrgConversationStatus(status: .read, time: time), before = height(was, width)
                XCTAssertEqual(height(OrgConversationStatus(status: .acknowledged).inRoom(of: was), width), before, accuracy: 0.5, "\(time) in \(width)")
                lines.insert(before.rounded())
            }
        }
        XCTAssertGreaterThan(lines.count, 1, "no time here took a line of its own")
    }
}
