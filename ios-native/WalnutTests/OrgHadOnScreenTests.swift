import XCTest
@testable import Walnut

/// A reply that has not been on his screen (`OrgHadOnScreen`) stays unread, whatever he presses or sends beside it, here and on the
/// server, and the card says that it is new.
@MainActor
final class OrgHadOnScreenTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-01-01T10:00:00.000Z")!
    private let drawn = "2026-01-01T09:36:00.000Z", first = "rp-000000000003", late = "rp-000000000004", other = "rp-000000000005"

    override func setUp() async throws { OrgHadOnScreen.shared.eraseAll(); KeptWrites.eraseAll() }
    override func tearDown() async throws { OrgHadOnScreen.shared.eraseAll(); KeptWrites.eraseAll() }

    /// Two unread replies in one Request and one in another. `asks`: the first of them is a question.
    private func thread(asks: Bool = false) throws -> OrgThread {
        func reply(_ id: String, _ name: String, _ at: String, _ text: String, _ kind: String = #""kind":"update""#) -> String {
            #"{"id":"\#(id)","name":"\#(name)","at":"2026-01-01T\#(at):00.000Z","filedAt":"2026-01-01T\#(at):00.000Z","text":"\#(text)",\#(kind),"from":"summary"}"#
        }
        let question = #","ask":"Which shelf?","askId":"ask-1","replyAt":"2026-01-01T09:10:00.000Z","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Pine"}]"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(#"""
        {"id":"th-1","title":"Northwind workshop","state":"\#(asks ? "needs" : "answered")","createdAt":"2026-01-01T09:00:00.000Z","updatedAt":"2026-01-01T09:36:00.000Z","drawn_to":"\#(drawn)"\#(asks ? question : ""),
         "messages":[{"id":"tm-aaaa01","at":"2026-01-01T09:00:00.000Z","text":"words one","via":"chat","req":1,"replies":[
           \#(reply(first, "A1", "09:10", "words two", asks ? #""kind":"ask","ask":"Which shelf?","askId":"ask-1","options":["Oak","Pine"]"# : #""kind":"update""#)),\#(reply(late, "A2", "09:20", "words three"))]},
          {"id":"tm-aaaa02","at":"2026-01-01T09:30:00.000Z","text":"words four","via":"chat","req":2,"replies":[\#(reply(other, "A1", "09:35", "words five"))]}],
         "requests":[],"requests_untitled":[{"ids":["tm-aaaa01"],"id":"tm-aaaa01"},{"ids":["tm-aaaa02"],"id":"tm-aaaa02"}],
         "status5":{"thread":"\#(asks ? "decide" : "read")","boxes":{},"messages":{"\#(first)":"\#(asks ? "decide" : "read")","\#(late)":"read","\#(other)":"read"}}}
        """#.utf8))
    }
    private func boxes(_ t: OrgThread) -> OrgThreadBoxes.Boxes { OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true) }
    /// The card of `t` is drawn, and he has had all of it but the late reply.
    private func reads(_ t: OrgThread, _ seen: OrgHadOnScreen = .shared) {
        seen.draws(t.id)
        for id in [first, other] { seen.saw(.init(thread: t.id, ids: [id], at: drawn)) }
    }
    private func box(_ id: String, _ t: OrgThread) throws -> OrgThreadBoxes.Box { try XCTUnwrap(boxes(t).open.first { $0.named?.id == id }) }

    func testALineHasToStandThereForAMoment() {
        let seen = OrgHadOnScreen(), view = NSObject(), r = OrgHadOnScreen.Reply(thread: "th-1", ids: ["rp-a01"], at: "1")
        var there = false
        seen.watch(view, sees: { there }, had: { seen.saw(r); return true })
        seen.look()
        seen.look()
        XCTAssertFalse(seen.had(r), "it stands further down")
        there = true
        seen.look()
        XCTAssertFalse(seen.had(r), "the list only goes past it")
        there = false
        seen.look()
        there = true
        seen.look()
        XCTAssertFalse(seen.had(r))
        seen.look()
        XCTAssertTrue(seen.had(r))

        let next = OrgHadOnScreen.Reply(thread: "th-1", ids: ["rp-a02"], at: "2"), other = NSObject()
        seen.watch(other, sees: { true }, had: { seen.saw(next); return true })
        seen.look(pressed: true)
        XCTAssertTrue(seen.had(next), "at his press what stands there is before him")
    }

    /// One field of a send says both how far the card went and what of it was on no screen, as the server reads it.
    func testTheFieldOfASend() {
        XCTAssertEqual(OrgDrew.less(drawn, []), drawn)
        XCTAssertEqual(OrgDrew.less(drawn, ["rp-a01", "rp-b02"]), "\(drawn) -rp-a01,rp-b02")
        XCTAssertEqual(OrgDrew.less("\(drawn) -rp-a01", ["rp-b02"]), "\(drawn) -rp-b02")
        XCTAssertNil(OrgDrew.less(nil, ["rp-a01"]))
        XCTAssertEqual(OrgDrew.time("\(drawn) -rp-a01,rp-b02"), drawn)
        XCTAssertEqual(OrgDrew.not("\(drawn) -rp-a01,rp-b02"), ["rp-a01", "rp-b02"])
        XCTAssertEqual(OrgDrew.not(drawn), [])
        XCTAssertFalse(OrgDrew.names("tm-aaaa01"))
        XCTAssertFalse(OrgDrew.names("rp-a b01"))
    }

    func testTheCardsKeyNeitherCountsNorReadsIt() throws {
        let t = try thread(), b = boxes(t), seen = OrgHadOnScreen.shared
        XCTAssertEqual(b.open.count, 3)
        reads(t)
        let had = { (x: OrgThreadBoxes.Box) in seen.had(x, on: t.id) }
        guard case .reads(let read)? = OrgKeysBelow.ackAll(b, closed: false, greyed: [], had: had) else { return XCTFail("no key") }
        XCTAssertEqual(read.map(\.id), ["#1 A1", "#2 A1"])
        let after = OrgThreadModel.optimistic(t, .edit(.ackAnswers(read)), now: Self.now)
        XCTAssertEqual(OrgThreadItems.of(after)?.filter { $0.status == "read" }.map(\.id), [late])
        XCTAssertNil(OrgKeysBelow.ackAll(b, closed: false, greyed: Set(read.map(\.id)), had: had), "not all is acknowledged")
        seen.saw(try XCTUnwrap(.init(try box(late, t), on: t.id)))
        guard case .reads(let all)? = OrgKeysBelow.ackAll(b, closed: false, greyed: [], had: had) else { return XCTFail("no key") }
        XCTAssertEqual(all.count, 3)
    }

    /// A card drawn without boxes: its one key for all of them.
    func testTheOneKeyOfACardLeavesItOut() throws {
        let t = try thread(), all = try [first, late].map { try XCTUnwrap(box($0, t).ack) }, judge = OrgHadOnScreen.shared
        let key = OrgThreadEntries.CardAck(edit: .ackAnswers(all), count: 2)
        XCTAssertNil(judge.had(of: key, on: t.id))
        judge.saw(try XCTUnwrap(.init(try box(first, t), on: t.id)))
        XCTAssertEqual(judge.had(of: key, on: t.id), .init(edit: .ackAnswers([all[0]]), count: 1))
        let one = OrgThreadEntries.CardAck(edit: .ackAnswers([all[1]]), count: 1)
        XCTAssertEqual(judge.had(of: one, on: t.id), one, "alone it is what he presses on")
    }

    func testAReplysOwnAcknowledgeNamesThatOneAlone() throws {
        let t = try thread()
        reads(t)
        XCTAssertEqual(OrgThreadBoxes.ackEdit(try box(first, t)), .ackAnswers([try XCTUnwrap(box(first, t).ack)]))
        XCTAssertNotNil(OrgThreadBoxes.ackEdit(try box(late, t)), "its own key reads it all the same")
    }

    func testTheCardViewsAcknowledgeLeavesIt() throws {
        let t = try thread(), rows = try [first, late].map { id in
            let b = try box(id, t)
            return OrgLightCard.Row(box: b, state: .reads(try XCTUnwrap(b.ack)), titled: OrgThreadRequestTitle.of(b), name: "words one")
        }
        reads(t)
        XCTAssertEqual(OrgHadOnScreen.shared.seen(of: .init(id: "a", thread: t, rows: rows, name: "words one")).map(\.id), ["#1 A1"])
        XCTAssertEqual(OrgHadOnScreen.shared.seen(of: .init(id: "b", thread: t, rows: [rows[1]], name: "words one")).map(\.id), ["#1 A2"], "alone it is what he presses on")
    }

    /// His words and his choice: the send names the late one, and the card keeps it unread at once.
    func testWordsAndAnOptionLeaveItUnread() async throws {
        for asks in [false, true] {
            let t = try thread(asks: asks)
            OrgHadOnScreen.shared.eraseAll()
            reads(t)
            var sent: KeptWrites.Words?
            let store = OrgThreadsStore(taskId: "node-had", threads: [t], cache: nil, read: { OrgThreadsRead(threads: [t], shownCount: 1, closedCount: 0) })
            store.readOne = { _, _ in t }
            store.post = { _, words, _ in
                sent = words
                return .init(messageId: words.messageId, queued: false)
            }
            if asks {
                _ = await store.answerFromCard(t, "Oak", images: [], asked: .init(id: t.askId), pick: "Oak", sessionId: "s", draftKey: nil, staysInPlace: true, asMessage: false)
            } else {
                _ = await store.sendFromCard(t, to: OrgKeysBelow.replyRef(try box(first, t), reads: true), sessionId: "s", draftKey: nil, text: "words six", images: [], staysInPlace: true)
            }
            XCTAssertEqual(sent?.drew, "\(drawn) -\(late)")
            let reach = try XCTUnwrap(OrgThreadItems.reach(asks ? "Oak" : "words six", pick: asks ? "Oak" : nil, on: t, drew: sent?.drew))
            XCTAssertEqual(OrgThreadItems.ofRequest(t, of: ["#1 A1"], reach), ["#1 A1"])
            let whole = try XCTUnwrap(OrgThreadItems.reach("words six", pick: nil, on: t, drew: drawn))
            XCTAssertEqual(OrgThreadItems.ofRequest(t, of: ["#1 A1"], whole), ["#1 A1", "#1 A2"], "one he had is read with it")
        }
    }

    /// What he writes under is before him, and a thread no card of his app drew says nothing of its replies.
    func testWhatHeActsOnIsNeverNamed() throws {
        let t = try thread(), seen = OrgHadOnScreen()
        XCTAssertEqual(seen.notHad(t), [])
        seen.draws(t.id)
        XCTAssertEqual(seen.notHad(t), [first, late, other])
        XCTAssertEqual(seen.notHad(t, acts: ["#1 A1"]), [late, other])
        XCTAssertEqual(seen.notHad(try thread(asks: true), acts: ["ask-1"]), [late, other])
    }

    func testTheCardSaysHowManyAreNew() throws {
        let t = try thread(), seen = OrgHadOnScreen()
        var before = t
        before.messages[0].replies?.list.removeAll { $0.id == late }
        let card = OrgListVisit.Card()
        XCTAssertTrue(seen.came(boxes(before).open, on: t.id, since: card.drawnWith(before)).isEmpty, "what it had from the start is none that came")
        reads(t, seen)
        let came = seen.came(boxes(t).open, on: t.id, since: card.drawnWith(t))
        XCTAssertEqual(came.map(\.box), [try box(late, t).key])
        XCTAssertEqual(OrgHadOnScreen.words(came.count, decide: 0), "1 new")
        XCTAssertEqual(OrgHadOnScreen.words(1, decide: 1), "1 new, to decide")
        XCTAssertEqual(OrgHadOnScreen.words(3, decide: 1), "3 new, 1 to decide")
        seen.saw(try XCTUnwrap(.init(try box(late, t), on: t.id)))
        XCTAssertTrue(seen.came(boxes(t).open, on: t.id, since: card.drawnWith(t)).isEmpty)
    }
}
