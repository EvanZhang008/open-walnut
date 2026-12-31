import XCTest
@testable import Walnut

/// The Card view of Threads (`OrgCardFlow`): what it puts in front of him, in which order, what comes after each press, and what
/// comes back.
final class OrgCardFlowTests: XCTestCase {
    private static let now = WalnutTask.parseISO("2026-01-01T10:00:00.000Z")!
    private typealias Ask = (title: String, says: String)

    /// Thread `id` with one Request for each of `asks`; what each waits for: "read", "decide", or nothing any more ("done").
    /// `fields`: the server says of each thing which Request it is in, and of each Request what it says.
    private func card(_ id: String, fields: Bool = false, _ asks: Ask...) throws -> (thread: OrgThread, card: OrgLightCard) {
        var messages: [String] = [], requests: [String] = [], untitled: [String] = [], served: [String] = []
        for (i, a) in asks.enumerated() {
            let n = "\(id)-\(i + 1)", asked = a.says == "decide", its = a.title.isEmpty ? "tm-\(n)" : "rq-\(n)"
            let within = fields ? #","in":"\#(its)""# : "", says = fields ? #","says":"\#(a.says)""# : ""
            let question = asked ? #","kind":"ask","askId":"ask-\#(n)","ask":"\#(a.title)?","options":["Oak","Birch"]"# : #","kind":"answer""#
            messages.append(#"{"id":"tm-\#(n)","at":"2026-01-01T09:\#(10 + i):00.000Z","text":"About \#(a.title.isEmpty ? "it" : a.title)","via":"chat","req":\#(i + 1)\#(within),"replies":[{"id":"rp-\#(n)","name":"A1","at":"2026-01-01T09:\#(20 + i):00.000Z","text":"Words on \#(a.title)","from":"answer"\#(question)\#(within)}]}"#)
            if a.title.isEmpty { untitled.append(#"{"ids":["tm-\#(n)"],"id":"\#(its)"\#(says)}"#) } else { requests.append(#"{"ids":["tm-\#(n)"],"title":"\#(a.title)"\#(fields ? #","id":"\#(its)"\#(says)"# : "")}"#) }
            served.append(#""rp-\#(n)":"\#(a.says == "done" ? "acknowledged" : a.says)""#)
        }
        let i = asks.lastIndex { $0.says == "decide" }
        let decision = i.map { #","askId":"ask-\#(id)-\#($0 + 1)","ask":"\#(asks[$0].title)?","options":[{"id":"o1","label":"Oak"},{"id":"o2","label":"Birch"}]"# } ?? ""
        let json = #"{"id":"\#(id)","title":"Thread \#(id)","state":"\#(i == nil ? "answered" : "needs")","one_card":true,"createdAt":"2026-01-01T08:00:00.000Z","updatedAt":"2026-01-01T09:50:00.000Z","requests":[\#(requests.joined(separator: ","))],"requests_untitled":[\#(untitled.joined(separator: ","))]\#(decision),"messages":[\#(messages.joined(separator: ","))],"status5":{"thread":"\#(i == nil ? "read" : "decide")","boxes":{},"messages":{\#(served.joined(separator: ","))}}}"#
        return try made(JSONDecoder().decode(OrgThread.self, from: Data(json.utf8)))
    }
    private func made(_ t: OrgThread) throws -> (thread: OrgThread, card: OrgLightCard) {
        let boxes = OrgThreadBoxes.of(t, shared: [], decision: t.state == "needs", now: Self.now, byReply: true, sent: [], aside: true)
        var x = OrgLightCard.Input(thread: t, boxes: boxes, now: Self.now, sent: [], visit: .init())
        x.place = .init(lines: [], shown: Set(((boxes.decision.map { [$0] } ?? []) + boxes.open).map(\.key)))
        return (t, OrgLightCard.of(x))
    }

    /// Two to read, a thread with one of each, and one to decide, as the page has them.
    private func page() throws -> [(thread: OrgThread, card: OrgLightCard)] {
        [try card("a", ("Fence", "read"), ("Gate", "read")), try card("b", ("Boat", "read"), ("Name", "decide")), try card("c", ("Counter", "decide"))]
    }

    /// The server sends its word on Requests for some threads before the others: each is read by what it holds. A thread that gets it
    /// between two reads keeps its rows and their order, the one in front of him, and what he pressed.
    func testAThreadThatGetsTheServersWordOnItsRequestsMovesNothing() throws {
        func cards(_ fields: Bool) throws -> [(thread: OrgThread, card: OrgLightCard)] {
            var b = try card("b", fields: fields, ("Boat", "read"), ("Name", "decide"), ("", "read")).thread
            if !fields { b.requests_untitled = nil }
            return [try card("a", ("Fence", "read"), ("Gate", "read")), try made(b)]
        }
        let old = try cards(false), new = try cards(true)
        XCTAssertEqual(new.map { OrgThreadHeadings.requests(of: $0.thread).served.isEmpty }, [true, false], "each by its own record")
        for (o, n) in zip(old, new) {
            XCTAssertEqual(o.card.rows.map(\.box.key), n.card.rows.map(\.box.key))
            XCTAssertEqual(o.card.rows.map(\.name), n.card.rows.map(\.name))
            XCTAssertEqual(o.card.rows.map(\.state), n.card.rows.map(\.state))
            XCTAssertEqual(o.card.rows.map { OrgAckStay.stayKey($0.box) }, n.card.rows.map { OrgAckStay.stayKey($0.box) })
            let list = [o, n].map { OrgThreadBoxes.of($0.thread, shared: [], decision: $0.thread.state == "needs", now: Self.now, byReply: true) }
            XCTAssertEqual(list[0].open.map(\.key), list[1].open.map(\.key), "today's list too")
            XCTAssertEqual(list[0].decision?.key, list[1].decision?.key)
        }
        XCTAssertEqual(OrgCardFlow.parts(old).map(\.id), OrgCardFlow.parts(new).map(\.id))

        var f = flow(old)
        let first = try XCTUnwrap(f.front.first)
        XCTAssertEqual(first.name, "Boat")
        _ = try ends(&f)
        let next = try XCTUnwrap(f.front.first), order = f.order
        f.take(OrgCardFlow.parts(new), began: Self.now.addingTimeInterval(-60))
        XCTAssertEqual(f.front.map(\.id), [next.id], "the one he is on stays")
        XCTAssertEqual(f.order, order)
        XCTAssertTrue(f.isDone(first.id), "his press stands")

        // What he pressed on the older record is on its way: it reads the same reply of the newer one.
        let row = try XCTUnwrap(first.rows.first), edit = try XCTUnwrap(OrgThreadBoxes.ackEdit(row.box))
        let after = OrgThreadModel.optimistic(new[1].thread, .edit(edit), now: Self.now)
        XCTAssertEqual(OrgThreadItems.of(after)?.filter { $0.message == nil && $0.status == "acknowledged" }.map(\.id), ["rp-b-1"])
    }

    private func flow(_ cards: [(thread: OrgThread, card: OrgLightCard)], _ unit: OrgCardFlow.Unit = .request) -> OrgCardFlow {
        var f = OrgCardFlow(unit)
        f.take(OrgCardFlow.parts(cards))
        return f
    }
    private func names(_ f: OrgCardFlow) -> [String] { f.front.filter { f.page.contains($0.id) && !f.isDone($0.id) }.map(\.name) }
    /// He is through with the one in front.
    private func ends(_ f: inout OrgCardFlow, _ said: String = "Acknowledged", _ way: OrgCardFlow.Done.Way = .held("k")) throws -> String {
        let p = try XCTUnwrap(f.front.first { !f.isDone($0.id) })
        f.finish(p, said, way)
        return p.id
    }

    // MARK: - The order

    func testAThreadWithSomethingToDecideComesFirstAndItsRequestsStandByTime() throws {
        let parts = OrgCardFlow.parts(try page())
        XCTAssertEqual(parts.map(\.name), ["Boat", "Name", "Counter", "Fence", "Gate"])
        XCTAssertEqual(parts.map(\.decides), [false, true, true, false, false])
        XCTAssertEqual(parts[1].question?.decision?.options.map(\.label), ["Oak", "Birch"])
        XCTAssertEqual(parts.map(\.asks), [nil, "Name?", "Counter?", nil, nil], "its own words stand over its choices, though its title says the same")
        XCTAssertTrue(OrgCardFlow.parts([try card("d", ("Shed", "done"))]).isEmpty, "one he handled is not asked again")
    }

    /// One the agent has given no title yet waits as any other, and nothing is drawn over it as its title.
    func testARequestWithNoTitleYetIsAThingToo() throws {
        let one = try card("a", ("", "read"), ("Gate", "read"))
        let parts = OrgCardFlow.parts([one])
        XCTAssertEqual(parts.map(\.untitled), [true, false])
        XCTAssertEqual(parts.map(\.name), ["About it", "Gate"])
        XCTAssertEqual(parts.map(\.request).compactMap { $0 }.count, 2, "each is a Request of its own")
    }

    /// The threads of a group stand as the list has them, whatever their times.
    func testTheListsOrderHoldsInEachGroup() throws {
        let cards = [try card("z", ("Zinc", "read")), try card("y", ("Yew", "decide")), try card("a", ("Ash", "read")), try card("b", ("Beech", "decide"))]
        XCTAssertEqual(OrgCardFlow.parts(cards).map(\.name), ["Yew", "Beech", "Zinc", "Ash"])
    }

    func testWhatComesInJoinsTheEndAndTheOneInFrontStays() throws {
        var cards = try page(), f = flow(cards)
        XCTAssertEqual(names(f), ["Boat"])
        XCTAssertEqual(f.order.count, 5)
        // To decide, so a fresh look has it before those to read.
        cards.insert(try card("n", ("New", "decide")), at: 0)
        f.take(OrgCardFlow.parts(cards))
        XCTAssertEqual(names(f), ["Boat"])
        XCTAssertEqual(f.order.count, 6)
        XCTAssertTrue(try XCTUnwrap(f.order.last).hasPrefix("n\n"))
        XCTAssertEqual(f.order.first, f.at)
    }

    func testTheOneInFrontStaysWhenItsThreadIsReadElsewhere() throws {
        var f = flow(try page())
        f.take(OrgCardFlow.parts([try card("c", ("Counter", "decide"))]))
        XCTAssertEqual(names(f), ["Boat"], "it does not change under his eyes")
        XCTAssertEqual(f.count, 1, "and it is not one of those left")
        // Once he leaves it, it is out: neither Skip nor back comes to it again.
        XCTAssertTrue(f.canStep)
        f.step(1)
        XCTAssertEqual(names(f), ["Counter"])
        XCTAssertFalse(f.canStep)
        f.step(-1)
        XCTAssertEqual(names(f), ["Counter"])
        XCTAssertEqual(f.order.count, 1)
        // The last one over elsewhere: he goes on to nothing, and to what came once something did.
        f.take([])
        XCTAssertEqual(names(f), ["Counter"])
        XCTAssertEqual(f.count, 0)
        var none = f
        none.step(1)
        XCTAssertNil(none.at)
        f.take(OrgCardFlow.parts([try card("n", ("New", "read"))]))
        f.step(1)
        XCTAssertEqual(names(f), ["New"], "never an empty screen while something waits")
    }

    /// Of a whole thread too: what is over on the screen leaves room for the Request that waits.
    func testAThreadGoesOnWhereItsFirstRequestIsOverElsewhere() throws {
        var f = flow([try card("a", ("Fence", "read"), ("Gate", "read"), ("Latch", "read"))], .thread)
        f.take(OrgCardFlow.parts([try card("a", ("Fence", "done"), ("Gate", "read"), ("Latch", "read"))]))
        XCTAssertEqual(f.fitting.map(\.name), ["Fence", "Gate", "Latch"])
        f.lays(2)
        XCTAssertTrue(f.laid)
        XCTAssertEqual(names(f), ["Fence", "Gate"])
        let gate = try XCTUnwrap(f.front.first { $0.name == "Gate" })
        f.finish(gate, "Acknowledged", .held("k"))
        XCTAssertEqual(names(f), ["Latch"])
        f.looks(by: .request)
        XCTAssertEqual(names(f), ["Latch"])
    }

    /// A server that names no replies: each unread one is a thing of its own, done by itself.
    func testRepliesWithNoIdsAreToldApart() throws {
        var one = try card("a", ("Fence", "read"), ("Gate", "read"))
        for i in one.thread.messages.indices {
            let list = one.thread.messages[i].replies?.list ?? []
            one.thread.messages[i].replies = .init(list.map { var r = $0; r.id = nil; return r })
        }
        let parts = OrgCardFlow.parts([one])
        XCTAssertEqual(parts.map(\.name), ["Fence", "Gate"])
        XCTAssertEqual(Set(parts.map(\.id)).count, 2)
        var f = flow([one])
        _ = try ends(&f)
        f.take(parts)
        XCTAssertEqual(names(f), ["Gate"])
        XCTAssertEqual(f.count, 1)
    }

    // MARK: - What his send goes to

    /// The very question or the very reply he pressed on; what took its place gets nothing.
    func testASendGoesOnlyToWhatHePressedOn() throws {
        let was = try card("b", ("Boat", "read"), ("Name", "decide"))
        let parts = OrgCardFlow.parts([was])
        let question = OrgCardTarget(thread: was.thread, row: try XCTUnwrap(parts[1].question)), reply = OrgCardTarget(thread: was.thread, row: try XCTUnwrap(parts[0].rows.first))
        XCTAssertNotNil(question.asks)
        XCTAssertNil(reply.asks)
        XCTAssertTrue(question.reached(on: was.thread, rows: was.card.rows))
        XCTAssertTrue(reply.reached(on: was.thread, rows: was.card.rows))
        XCTAssertFalse(question.reached(on: nil, rows: []))
        // Read elsewhere, the reply is still there to answer; the question is answered.
        let answered = try card("b", ("Boat", "done"), ("Name", "done"))
        XCTAssertTrue(reply.reached(on: answered.thread, rows: answered.card.rows))
        XCTAssertFalse(question.reached(on: answered.thread, rows: answered.card.rows))
        var other = was.thread
        other.ask = "Another name?"
        XCTAssertFalse(question.reached(on: other, rows: was.card.rows), "the same id asks something else now")
        // The reply is gone with its Request.
        let gone = try card("b", ("Name", "decide"))
        var moved = gone.thread
        moved.messages = moved.messages.filter { m in m.replies?.list.contains { $0.id == "rp-b-1" } != true }
        XCTAssertFalse(reply.reached(on: moved, rows: gone.card.rows))
    }

    /// The server only holds it: the thing is on its way, and does not wait again in a view opened anew.
    @MainActor
    func testAHeldSendKeepsItsThingTillItIsKnown() throws {
        let cards = try page(), boat = try XCTUnwrap(OrgCardFlow.parts(cards).first), row = try XCTUnwrap(boat.rows.first)
        let reply = try XCTUnwrap(OrgLightCard.on(row.box, of: boat.thread, visit: UUID()).thing)
        XCTAssertEqual(OrgCardFlow.parts(cards) { $0 == "b" ? [reply] : [] }.map(\.name), ["Name", "Counter", "Fence", "Gate"])
        let page = OrgCardPage(), draft = "card-flow-test-\(UUID().uuidString)"
        defer { ComposerDrafts.shared.clear(draft) }
        page.moves { $0 = self.flow(cards) }
        page.moves { $0.finish(boat, "Replied", .held("k")) }
        page.waits(boat, for: "m-1", draft: draft)
        XCTAssertEqual(page.flow.done.first?.words, "Replied, on its way")
        HeldSessionSends.settled.send((messageId: "m-other", delivered: false))
        XCTAssertTrue(page.flow.isDone(boat.id))
        ComposerDrafts.shared.setDraft("At noon", key: draft)
        ComposerDrafts.shared.setReturnNote("Your Mac was away too long", key: draft)
        HeldSessionSends.settled.send((messageId: "m-1", delivered: false))
        XCTAssertEqual(page.flow.why[boat.id], "Your Mac was away too long")
        XCTAssertFalse(page.flow.isDone(boat.id))
        page.moves { $0.finish(boat, "Replied", .held("k")) }
        page.waits(boat, for: "m-2", draft: draft)
        HeldSessionSends.settled.send((messageId: "m-2", delivered: true))
        XCTAssertEqual(page.flow.done.first?.words, "Replied")
    }

    /// A server that names no reply and no question: each of two that read alike is told by its box and its time.
    func testAHeldSendHidesOnlyItsOwnThing() throws {
        var one = try card("a", ("Fence", "read"), ("Gate", "read"))
        for i in one.thread.messages.indices {
            let list = one.thread.messages[i].replies?.list ?? []
            one.thread.messages[i].replies = .init(list.map { var r = $0; r.id = nil; return r })
        }
        for q in one.card.requests.indices {
            one.card.requests[q].rows = one.card.requests[q].rows.map { OrgLightCard.Row(box: unnamed($0.box), state: $0.state, titled: $0.titled, name: $0.name, request: $0.request) }
        }
        let rows = one.card.rows.filter(\.state.waits)
        XCTAssertEqual(Set(rows.map { OrgLightCard.drawn($0.box, one.thread) }).count, 1, "what they draw reads the same")
        let first = try XCTUnwrap(OrgLightCard.on(rows[0].box, of: one.thread, visit: UUID()).thing)
        XCTAssertEqual(OrgCardFlow.parts([one]) { _ in [first] }.map(\.name), ["Gate"])
    }
    private func unnamed(_ b: OrgThreadBoxes.Box) -> OrgThreadBoxes.Box {
        var b = b
        b.named = nil
        return b
    }

    /// What he put aside comes back in the same visit, once its time is over and the server lists it.
    func testWhatHePutAsideComesBackWhenItsTimeIsOver() throws {
        let all = OrgCardFlow.parts(try page()), until = Self.now.addingTimeInterval(3600)
        var f = flow(try page())
        let boat = f.front[0]
        f.finish(boat, "Snoozed", .pressed(box: nil), with: all.filter { $0.thread.id == "b" && $0.id != boat.id })
        f.change(boat.id) { $0.until = until }
        f.take(all, at: Self.now)
        XCTAssertEqual(f.count, 3, "a read from before the server had it brings nothing back")
        f.take(all.filter { $0.thread.id != "b" }, at: until.addingTimeInterval(1))
        XCTAssertEqual(f.count, 3, "the server does not list it yet")
        f.take(all, at: until.addingTimeInterval(2))
        XCTAssertEqual(f.count, 5)
        XCTAssertTrue(f.done.isEmpty)
        XCTAssertEqual(names(f), ["Counter"], "the one he is at stays")
        XCTAssertEqual(f.order.filter { $0.hasPrefix("b\n") }.count, 2)
    }

    /// Two questions of one thread stand in one box, one after the other: what he wrote for the first never stands in the second's
    /// field, and comes back to its own.
    @MainActor
    func testWordsAreKeptForTheQuestionTheyWereWrittenFor() throws {
        let drafts = ComposerDrafts.shared, node = "card-flow-test-\(UUID().uuidString)", own = OrgThreadFollowUpDraft.key(nodeId: node, threadId: "b")
        let one = try card("b", ("Name", "decide")), two = try card("b", ("Name", "done"), ("Colour", "decide"))
        func target(_ c: (thread: OrgThread, card: OrgLightCard)) throws -> OrgCardTarget { .init(thread: c.thread, row: try XCTUnwrap(OrgCardFlow.parts([c]).last?.question)) }
        let a = try target(one), b = try target(two), box = OrgThreadFollowUpDraft.boxKey(card: own, box: b.row.box.key)
        let first = OrgThreadFollowUpDraft.cardKey(a, nodeId: node), second = OrgThreadFollowUpDraft.cardKey(b, nodeId: node)
        XCTAssertNotEqual(first, second)
        XCTAssertEqual(OrgThreadFollowUpDraft.threadId(of: first, nodeId: node), "b")
        var old = (a.row, b.row)
        old.0.decision?.asked = .init()
        old.1.decision?.asked = .init()
        XCTAssertNotEqual(OrgThreadFollowUpDraft.cardKey(.init(thread: a.thread, row: old.0), nodeId: node), OrgThreadFollowUpDraft.cardKey(.init(thread: b.thread, row: old.1), nodeId: node), "by its words, with no id")
        defer { for key in [first, second, box, own] { drafts.clear(key); OrgThreadFollowUpDraft.setLock(nil, card: key) } }

        drafts.setDraft("Heron", key: first)
        drafts.leaves(first, "Heron", [])
        drafts.setDraft("Dark green", key: second)
        drafts.returns(first, "Heron", [])
        XCTAssertEqual(drafts.draft(first), "Heron")
        XCTAssertEqual(drafts.draft(second), "Dark green")

        // The list shows each where it is asked, or once it is asked no more in the thread's own field; the Card view has it back.
        OrgThreadFollowUpDraft.toList(nodeId: node, threads: [two.thread], rows: { _ in two.card.rows })
        XCTAssertEqual(drafts.draft(box), "Dark green")
        XCTAssertEqual(OrgThreadFollowUpDraft.lock(card: box), OrgKeysBelow.decisionLock("Colour?"))
        XCTAssertEqual(drafts.draft(own), "Heron")
        XCTAssertNotEqual(OrgThreadFollowUpDraft.lock(card: own), OrgKeysBelow.decisionLock("Colour?"), "no answer to the other")
        OrgThreadFollowUpDraft.toCard(a, nodeId: node)
        XCTAssertEqual(drafts.draft(first), "", "it was not written for this one")
        OrgThreadFollowUpDraft.toCard(b, nodeId: node)
        XCTAssertEqual(drafts.draft(second), "Dark green")
        XCTAssertEqual(drafts.draft(box), "")
    }

    /// By the clock: how far other tasks get in a number of yields depends on the machine.
    @MainActor
    private func waitUntil(_ what: String, timeout: Double = 5, line: UInt = #line, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("timed out waiting: \(what)", line: line)
    }

    /// Pressed again in a view opened anew while the first is still being sent: nothing is moved, and it says why.
    @MainActor
    func testASecondPressWhileTheFirstGoesChangesNothing() async throws {
        let acks = OrgDecisionAcks(wait: 60), cards = try page(), boat = try XCTUnwrap(OrgCardFlow.parts(cards).first)
        let key = "card-flow-test\n\(UUID().uuidString)", drafts = ComposerDrafts.shared, began = expectation(description: "it goes")
        defer { drafts.clear(key) }
        let comesBack = TestGate()
        KeptWrites.eraseAll()
        defer { KeptWrites.eraseAll() }
        func press(_ page: OrgCardPage, _ words: String) {
            page.holds(boat, key: "card a", said: "Replied", node: "n", lock: "card-flow-lock", draft: key, noteAt: key, words, [], acks: acks, makes: { words, typed, _ in
                .init(sessionId: "s", messageId: "m-1", text: words, typedIn: key, typed: typed)
            }, send: { w, _ in
                XCTAssertEqual(w.words?.text, "At noon")
                began.fulfill()
                await comesBack.wait()
                KeptWrites.drop(w.id)
                return .taken
            }, heldId: { nil })
        }
        let first = OrgCardPage(), second = OrgCardPage()
        for page in [first, second] { page.moves { $0 = self.flow(cards) } }
        drafts.setDraft("At noon", key: key)
        press(first, "At noon")
        XCTAssertEqual(drafts.draft(key), "")
        XCTAssertEqual(KeptWrites.all().map(\.words?.text), ["At noon"], "on disk from the press")
        acks.goAll()
        await fulfillment(of: [began], timeout: 5)
        drafts.setDraft("At one", key: key)
        second.speech = { .init(words: "or two") }
        press(second, "At one")
        XCTAssertFalse(second.flow.isDone(boat.id))
        XCTAssertEqual(second.flow.why[boat.id], OrgCardPage.stillGoing)
        XCTAssertEqual(second.flow.at, boat.id)
        await waitUntil("what he said is in the field") { drafts.draft(key) != "At one" }
        XCTAssertEqual(drafts.draft(key), "At one or two", "what he said is in its box too")
        comesBack.open()
        await waitUntil("the first one went") { acks.stages["card a"] == nil }
        XCTAssertEqual(drafts.draft(key), "At one or two", "only what went is cleaned away")
        XCTAssertTrue(first.flow.isDone(boat.id))
    }

    /// One the server has already is his again only once that says so.
    @MainActor
    func testUndoOfAWrittenAcknowledgeWaitsForTheServer() throws {
        let page = OrgCardPage(), cards = try self.page(), boat = try XCTUnwrap(OrgCardFlow.parts(cards).first)
        page.moves { $0 = self.flow(cards) }
        page.moves { $0.finish(boat, "Acknowledged", .pressed(box: "x")) }
        page.undone("b", box: "x", true)
        XCTAssertTrue(page.flow.isDone(boat.id), "he did not take it back")
        page.moves { $0.change(boat.id) { $0.undoing = true } }
        page.undone("b", box: "x", false, why: "Too late to undo.")
        XCTAssertTrue(page.flow.isDone(boat.id))
        XCTAssertEqual(page.flow.done.first?.words, "Too late to undo.")
        page.moves { $0.change(boat.id) { $0.undoing = true } }
        page.undone("b", box: "x", true)
        XCTAssertFalse(page.flow.isDone(boat.id))
        XCTAssertEqual(page.flow.at, boat.id)
    }

    /// The server's word on an Undo can come while he is at the next one: with words in its box, that one stays in front.
    @MainActor
    func testWhatIsBackLateWaitsWhileHeWritesOnAnother() throws {
        for writes in [true, false] {
            let page = OrgCardPage(), cards = try self.page(), boat = try XCTUnwrap(OrgCardFlow.parts(cards).first)
            page.fields.add("box", owner: self, .init(holds: { writes }, press: { _ in }))
            page.moves { $0 = self.flow(cards) }
            page.moves { $0.finish(boat, "Acknowledged", .pressed(box: "x")) }
            page.moves { $0.change(boat.id) { $0.undoing = true } }
            page.undone("b", box: "x", true)
            XCTAssertFalse(page.flow.isDone(boat.id))
            XCTAssertEqual(page.flow.count, 5)
            XCTAssertEqual(names(page.flow), [writes ? "Name" : "Boat"])
            XCTAssertEqual(page.flow.returned?.name, writes ? "Boat" : nil)
            guard writes else { continue }
            XCTAssertNil(page.flow.why[boat.id], "nothing went wrong")
            page.moves { $0.step(1) }
            XCTAssertEqual(names(page.flow), ["Boat"], "it is the next one")
            page.moves { $0.step(1) }
            XCTAssertNil(page.flow.returned, "he saw it")
        }
    }

    @MainActor
    func testMovingATableIsNoSwipe() {
        let page = OrgCardPage()
        XCTAssertTrue(page.takesSwipe)
        page.movesInner(true)
        XCTAssertFalse(page.takesSwipe)
        page.movesInner(false)
        XCTAssertFalse(page.takesSwipe, "his finger just left it")
    }

    /// The phone's own copy shows at once, and its order counts once the server's came.
    func testTheOrderIsFixedByTheServersRead() throws {
        var f = OrgCardFlow()
        f.take(OrgCardFlow.parts([try card("a", ("Fence", "read"))]), settled: false)
        XCTAssertEqual(names(f), ["Fence"])
        f.take(OrgCardFlow.parts(try page()))
        XCTAssertEqual(names(f), ["Fence"])
        XCTAssertEqual(f.order.count, 5)
    }

    // MARK: - What comes after

    func testEachActionBringsTheNextTillNothingIsLeft() throws {
        var f = flow(try page()), seen: [String] = []
        for (said, way) in [("Acknowledged", OrgCardFlow.Done.Way.pressed(box: "x")), ("Chose Oak", .held("k")), ("Replied", .held("k")), ("Acknowledged", .held("k")), ("Acknowledged", .held("k"))] {
            seen += names(f)
            let n = f.order.count
            _ = try ends(&f, said, way)
            XCTAssertEqual(f.order.count, n - 1)
        }
        XCTAssertEqual(seen, ["Boat", "Name", "Counter", "Fence", "Gate"])
        XCTAssertNil(f.at)
        XCTAssertEqual(f.done.map(\.said), ["Acknowledged", "Chose Oak", "Replied", "Acknowledged", "Acknowledged"])
        // The server says so too, then something new comes: it waits for his press.
        f.take([])
        f.take(OrgCardFlow.parts([try card("n", ("New", "read"))]))
        XCTAssertNil(f.at)
        XCTAssertEqual(f.order.count, 1)
        f.open()
        XCTAssertEqual(names(f), ["New"])
    }

    /// Only the one right after an answer given with the mic on comes with its own on, and once.
    @MainActor func testOnlyTheOneAfterASpokenAnswerListens() throws {
        let page = OrgCardPage(), start = flow(try self.page())
        @MainActor func answers() throws {
            let p = try XCTUnwrap(page.flow.front.first { !page.flow.isDone($0.id) })
            page.moves(pressed: true) { $0.finish(p, "Replied", .held("k")) }
        }
        page.moves { $0 = start }
        XCTAssertNil(page.listens)
        try answers()
        XCTAssertNil(page.listens, "the mic was off")
        page.speaks = true
        try answers()
        let next = try XCTUnwrap(page.flow.left.first?.id)
        XCTAssertEqual(page.listens, next)
        XCTAssertFalse(page.listens("another"))
        XCTAssertTrue(page.listens(next))
        XCTAssertFalse(page.listens(next), "once")
        XCTAssertFalse(page.speaks, "until its own mic is on")
        // Skipped with the mic on, or left and opened again: the next one is silent.
        page.speaks = true
        page.moves { $0.step(1) }
        XCTAssertNil(page.listens)
        XCTAssertFalse(page.speaks)
        page.speaks = true
        page.leaves()
        try answers()
        XCTAssertNil(page.listens)
    }

    func testASkippedOneComesAgainAfterTheOthers() throws {
        var f = flow(try page())
        f.step(1)
        XCTAssertEqual(names(f), ["Name"])
        XCTAssertEqual(f.order.count, 5, "it is still left")
        f.step(-1)
        XCTAssertEqual(names(f), ["Boat"])
        f.step(1)
        for _ in 0..<4 { _ = try ends(&f) }
        XCTAssertEqual(names(f), ["Boat"])
        f.step(1)
        XCTAssertEqual(names(f), ["Boat"], "the only one stays")
    }

    func testUndoBringsItBack() throws {
        var f = flow(try page())
        let boat = try ends(&f)
        _ = try ends(&f)
        XCTAssertEqual(names(f), ["Counter"])
        // The server took it, and the list says so.
        f.take(OrgCardFlow.parts([try card("b", ("Boat", "done"), ("Name", "decide")), try card("c", ("Counter", "decide"))]))
        f.undo(boat)
        XCTAssertEqual(names(f), ["Boat"])
        XCTAssertEqual(f.done.count, 1)
        XCTAssertEqual(f.order.count, 2)
        _ = try ends(&f)
        XCTAssertEqual(names(f), ["Counter"], "and the one he was at comes again")
    }

    func testOneThatDidNotGoComesBackNextWithWhy() throws {
        var f = flow(try page())
        let boat = try ends(&f)
        f.fails(boat, "No connection")
        XCTAssertEqual(names(f), ["Name"], "the one he is at stays")
        XCTAssertEqual(f.returned?.name, "Boat")
        XCTAssertEqual(f.order.count, 5)
        f.step(1)
        XCTAssertEqual(names(f), ["Boat"])
        XCTAssertEqual(f.why[boat], "No connection")
        XCTAssertNil(f.returned)
        _ = try ends(&f)
        XCTAssertNil(f.why[boat])
        // With nothing left it waits behind the empty screen's key, as what is new does.
        while f.at != nil { _ = try ends(&f) }
        f.fails(boat, "No connection")
        f.open()
        XCTAssertEqual(names(f), ["Boat"])
    }

    /// His words answer all of a Request, his Snooze puts all of a thread aside; one Undo gives it all back.
    func testOnePressEndsWhatItAlsoAnswers() throws {
        var f = flow(try page())
        let p = f.left[0], rest = f.waiting.filter { $0.thread.id == "b" && $0.id != p.id }
        f.finish(p, "Snoozed", .pressed(box: nil), with: rest)
        XCTAssertEqual(names(f), ["Counter"])
        f.undo(p.id)
        XCTAssertEqual(names(f), ["Boat"])
        f.step(1)
        XCTAssertEqual(names(f), ["Name"])
    }

    // MARK: - A whole thread

    func testAWholeThreadShowsWhatFitsAndGoesOnWithTheRest() throws {
        var f = flow(try page(), .thread)
        XCTAssertEqual(f.order, ["b", "c", "a"])
        XCTAssertFalse(f.laid)
        f.lays(1)
        XCTAssertEqual(names(f), ["Boat"])
        XCTAssertEqual(f.rest.map(\.name), ["Name"])
        _ = try ends(&f)
        XCTAssertEqual(names(f), ["Name"], "the thread goes on")
        XCTAssertEqual(f.order.count, 3)
        _ = try ends(&f)
        XCTAssertEqual(names(f), ["Counter"])
        _ = try ends(&f)
        f.lays(2)
        XCTAssertEqual(names(f), ["Fence", "Gate"])
        // One of two on the screen stands greyed where it is till the other is done too.
        let fence = try ends(&f)
        XCTAssertEqual(f.at, "a")
        XCTAssertEqual(f.page.count, 2)
        XCTAssertTrue(f.isDone(fence))
        _ = try ends(&f)
        XCTAssertNil(f.at)
    }

    func testTheOtherViewOpensOnTheOneHeWasAt() throws {
        var f = flow(try page())
        f.step(1)
        f.step(1)
        XCTAssertEqual(names(f), ["Counter"])
        f.looks(by: .thread)
        XCTAssertEqual(f.at, "c")
        XCTAssertEqual(f.order, ["b", "c", "a"])
        XCTAssertTrue(f.go(toCard: "a"))
        XCTAssertFalse(f.go(toCard: "z"))
        f.looks(by: .request)
        XCTAssertEqual(names(f), ["Fence"])
    }

    // MARK: - Presses, and pages

    /// One press takes any option, also one the server marks as leaving the Mac, and also another one on a question he answered.
    @MainActor
    func testOnePressTakesAnyOption() throws {
        let c = try card("m", ("Shelf", "decide"))
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(c.thread)) as? [String: Any])
        json["leavesHere"] = true
        let page = OrgCardPage(), one = try made(JSONDecoder().decode(OrgThread.self, from: JSONSerialization.data(withJSONObject: json))), later = Date().addingTimeInterval(60)
        page.moves { $0 = self.flow([one]) }
        let shelf = try XCTUnwrap(page.flow.front.first)
        XCTAssertTrue(page.goes(at: later))
        page.moves(pressed: true) { $0.finish(shelf, "Chose Oak", .held("k")) }
        page.moves { $0.visit(shelf.id) }
        XCTAssertTrue(page.goes(at: later.addingTimeInterval(60)))
    }

    /// The second of two quick taps was made for the one before: by the time of the press, however late the next one came. A step is no such press.
    @MainActor
    func testASecondQuickTapDoesNothingToTheNextOne() throws {
        let t = Self.now
        XCTAssertTrue(OrgCardFlow.early(t.addingTimeInterval(0.39), dealtAt: t))
        XCTAssertFalse(OrgCardFlow.early(t.addingTimeInterval(0.41), dealtAt: t))
        let page = OrgCardPage(), pressed = Date()
        page.moves { $0 = self.flow(try! self.page()) }
        XCTAssertTrue(page.presses(at: pressed))
        XCTAssertTrue(page.presses(at: pressed.addingTimeInterval(0.1)), "nothing came yet")
        XCTAssertTrue(page.presses(at: pressed))
        page.moves(pressed: true) { f in f.finish(f.front[0], "Acknowledged", .held("k")) }
        XCTAssertFalse(page.presses(at: pressed.addingTimeInterval(0.3)))
        XCTAssertTrue(page.presses(at: pressed.addingTimeInterval(0.5)))
        page.moves(pressed: true) { f in f.finish(f.front[0], "Acknowledged", .held("k")) }
        page.moves(forward: false) { f in f.undo(f.done[1].id) }
        XCTAssertTrue(page.presses(at: pressed.addingTimeInterval(0.6)), "right after his Undo it takes one")
    }

    // MARK: - What moves it (web card-queue.ts)

    /// The older question first, wherever its card draws it.
    func testTheOlderQuestionOfAThreadComesFirst() throws {
        var one = try card("a", ("Fence", "read"), ("Gate", "decide"), ("Latch", "read"))
        one.card.requests.reverse()
        XCTAssertEqual(OrgCardFlow.parts([one]).map(\.name), ["Fence", "Gate", "Latch"])
    }

    func testOneHandledElsewhereStandsGreyedTillHeGoesOn() throws {
        var f = flow(try page())
        let boat = f.front[0].id
        XCTAssertFalse(f.over)
        f.take(OrgCardFlow.parts([try card("b", ("Boat", "done"), ("Name", "decide")), try card("c", ("Counter", "decide"))]))
        XCTAssertEqual(f.at, boat)
        XCTAssertTrue(f.over)
        XCTAssertTrue(f.isOver(boat))
        XCTAssertEqual(OrgCardFlow.overWords(closed: true), "Closed meanwhile")
        XCTAssertEqual(OrgCardFlow.overWords(closed: false), "Handled elsewhere")
        f.step(1)
        XCTAssertEqual(names(f), ["Name"])
        XCTAssertFalse(f.over)
        // What he did himself is not that.
        f.finish(f.front[0], "Chose Oak", .held("k"))
        XCTAssertFalse(f.over)
    }

    func testMoreWordsOnTheThreadInFrontAreSaidAndShownAtHisPress() throws {
        for unit in OrgCardFlow.Unit.allCases {
            var f = flow(try page(), unit)
            if unit == .thread { f.lays(1) }
            f.take(OrgCardFlow.parts([try card("b", ("Boat", "read"), ("Name", "decide"), ("Oars", "read")), try card("c", ("Counter", "decide"), ("Shelf", "read"))]))
            XCTAssertEqual(names(f), ["Boat"], "nothing changes under his eyes")
            XCTAssertEqual(f.fresh.map(\.name), ["Oars"], "of the thread in front alone")
            f.showsFresh()
            XCTAssertTrue(names(f).contains("Oars"))
            XCTAssertTrue(f.fresh.isEmpty)
            guard unit == .request else { continue }
            _ = try ends(&f)
            XCTAssertEqual(names(f), ["Boat"], "the one he was on comes right after it")
        }
    }

    /// Back shows one that went as he did it; he leaves it so, or does it another way.
    func testBackShowsWhatHeChoseToChangeIt() throws {
        var f = flow(try page())
        _ = try ends(&f)
        let name = f.front[0]
        f.finish(name, "Chose Oak", .held("k"))
        XCTAssertEqual(names(f), ["Counter"])
        // Whether the server says so already or not.
        for said in ["done", "decide"] {
            f.take(OrgCardFlow.parts([try card("b", ("Boat", "done"), ("Name", said)), try card("c", ("Counter", "decide")), try card("a", ("Fence", "read"))]))
            f.visit(name.id)
            XCTAssertEqual(f.at, name.id)
            XCTAssertEqual(f.visited?.said, "Chose Oak")
            XCTAssertFalse(f.over)
            XCTAssertTrue(f.isDone(name.id), "it asks nothing of him")
            f.step(1)
            XCTAssertEqual(names(f), ["Counter"], "the one he was on comes right after it")
            XCTAssertNil(f.visited)
            XCTAssertEqual(f.done.last?.said, "Chose Oak")
        }
        f.visit(name.id)
        f.finish(name, "Chose Birch", .held("k"))
        XCTAssertEqual(names(f), ["Counter"])
        XCTAssertEqual(f.done.filter { $0.id == name.id }.map(\.said), ["Chose Birch"])
        let boat = try XCTUnwrap(f.done.first { $0.part.name == "Boat" }).id
        f.visit(boat)
        f.fails(boat, "No connection")
        XCTAssertEqual(f.why[boat], "No connection")
        XCTAssertFalse(f.isDone(boat), "a first answer that did not go is his to give again")
    }

    /// Another choice on one that went: taken back, or refused, the choice before it is what stands, and nothing asks him anew.
    func testAChangeTakenBackLeavesTheChoiceBeforeIt() throws {
        for ends in ["undo", "undo while writing", "fails"] {
            var f = flow(try page()), all = OrgCardFlow.parts(try page())
            let name = all.remove(at: 1)
            f.finish(name, "Chose Oak", .held("k"))
            f.take(all)
            f.visit(name.id)
            f.finish(name, "Chose Birch", .held("k"))
            let at = f.at, left = f.count
            if ends == "fails" { f.fails(name.id, "Not sent") } else { f.undo(name.id, writing: ends != "undo") }
            XCTAssertTrue(f.isDone(name.id), ends)
            XCTAssertEqual(f.count, left, ends)
            XCTAssertNil(f.returned, ends)
            XCTAssertEqual((f.visited ?? f.done.last)?.said, "Chose Oak", ends)
            XCTAssertEqual(f.at, ends == "undo" ? name.id : at, ends)
            XCTAssertEqual(f.done.last?.note, ends == "fails" ? "Not sent" : nil)
        }
    }

    // MARK: - A part of a thread

    /// Two questions of one Request have its one name: each is told by what it asks, and has its own way back.
    func testEachQuestionOfARequestIsNamedAndTakenBackByItself() throws {
        var one = try card("a", ("Shelf", "decide"), ("Table", "decide"), ("Fence", "read"))
        for q in one.card.requests.indices where one.card.requests[q].rows[0].decision != nil {
            one.card.requests[q].rows[0].name = "Northwind workshop"
            one.card.requests[q].rows[0].request = 0
        }
        for unit in OrgCardFlow.Unit.allCases {
            var f = flow([one], unit)
            if unit == .thread { f.lays(1) }
            let first = f.front[0]
            f.finish(first, "Chose Oak", .held("one"))
            XCTAssertEqual(f.done.map(\.part.says), ["Shelf?"])
            let second = try XCTUnwrap(f.left.first)
            XCTAssertEqual(second.says, "Table?")
            f.finish(second, "Chose Birch", .held("two"))
            XCTAssertEqual(f.done.map(\.part.says), ["Shelf?", "Table?"])
            f.undo(first.id)
            XCTAssertFalse(f.isDone(first.id))
            XCTAssertEqual(f.done.map(\.way), [.held("two")], "the other one stays as he did it")
        }
        XCTAssertEqual(OrgCardFlow.parts([one]).last?.says, "Fence", "one with a name of its own")
    }

    /// With its switch off there is only the list, also for one who looked at the Card view last.
    func testTheCardViewIsThereOnlyWithItsSwitch() {
        for look in [OrgThreadsLook.list, .card] {
            XCTAssertEqual(look.drawn { $0 != "threads_card_view" }, .list)
            XCTAssertEqual(look.drawn { $0 == "threads_card_view" }, look)
        }
    }

    // MARK: - His again

    /// What he did is done till the server had it and a read begun after that still puts it to him: asked again, not answered by his
    /// words, or taken back on another screen.
    func testOneThatNeedsHimAgainIsAskedAgain() throws {
        let all = OrgCardFlow.parts(try page()), sent = Date(), later = sent.addingTimeInterval(5)
        for way in [OrgCardFlow.Done.Way.held("k"), .pressed(box: "x")] {
            for end in ["taken", "gone since", "waits here", "on its way", "his Undo is out", "an older read", "the phone's own copy", "no read"] {
                var f = flow(try page())
                let boat = f.front[0]
                f.finish(boat, "Acknowledged", way)
                if end != "waits here" { f.change(boat.id) { $0.takenAt = sent } }
                if end == "gone since" { f.take(all.filter { $0.id != boat.id }, began: later) }
                if end == "on its way" { f.change(boat.id) { $0.onItsWay = true } }
                if end == "his Undo is out" { f.change(boat.id) { $0.undoing = true } }
                let at = f.at
                f.take(all, settled: end != "the phone's own copy", began: end == "no read" ? nil : end == "an older read" ? sent.addingTimeInterval(-1) : later)
                let his = ["taken", "gone since"].contains(end)
                XCTAssertEqual(f.isDone(boat.id), !his, end)
                XCTAssertEqual(f.waiting.contains { $0.id == boat.id }, his, end)
                XCTAssertEqual(f.at, at, "the one in front stays")
            }
        }
    }

    /// The last one he did, the page opened anew, and the one he came back to: neither hides a question that is asked again.
    func testAnAskedAgainQuestionIsNotHiddenByTheLastHeDid() throws {
        let c = [try card("c", ("Counter", "decide"))], all = OrgCardFlow.parts(c), sent = Date(), later = sent.addingTimeInterval(5)
        for end in ["stays", "opened again", "looked at"] {
            var f = flow(c)
            f.finish(all[0], "Chose Oak", .held("k"))
            f.change(all[0].id) { $0.takenAt = sent }
            f.take([], began: later)
            XCTAssertEqual(f.count, 0)
            if end == "opened again" { f.opensAgain { _ in false } }
            if end == "looked at" { f.visit(all[0].id) }
            f.take(all, began: later.addingTimeInterval(5))
            XCTAssertEqual(f.count, 1, end)
            XCTAssertFalse(f.isDone(all[0].id), end)
            XCTAssertNil(f.visited, end)
            if end == "looked at" { XCTAssertEqual(f.left.map(\.id), [all[0].id], "it asks him where he is") }
        }
    }

    /// The server's answers to what he sent are what the rule goes by.
    @MainActor
    func testWhatBecameOfASendSaysWhenItMayAskAgain() throws {
        let all = OrgCardFlow.parts(try page())
        for (outcome, his) in [(OrgThreadsStore.FollowUpOutcome.taken, true), (.elsewhere, true), (.queued, false)] {
            let page = OrgCardPage()
            page.moves { $0 = self.flow(try! self.page()) }
            page.moves { $0.finish(all[0], "Replied", .held("k")) }
            page.became(all[0], outcome, noteAt: "card-flow-became") { nil }
            page.moves { $0.take(all, began: Date().addingTimeInterval(5)) }
            XCTAssertEqual(page.flow.isDone(all[0].id), !his, "\(outcome)")
        }
    }

    /// A question and the reply before it are one thing of its Request. The reply read elsewhere, that is the same thing still: what he
    /// answered does not come back as new, and the one in front is not over.
    func testAQuestionIsTheSameOnceTheReplyBeforeItIsRead() throws {
        func one(_ first: String, _ then: String) throws -> [OrgCardFlow.Part] {
            var c = try card("a", ("Shelf", first), ("Table", then))
            for q in c.card.requests.indices { for i in c.card.requests[q].rows.indices { c.card.requests[q].rows[i].request = 0 } }
            return OrgCardFlow.parts([c])
        }
        let both = try one("read", "decide"), alone = try one("done", "decide")
        XCTAssertEqual(both.count, 1)
        XCTAssertNotEqual(both[0].id, alone[0].id)
        for answered in [true, false] {
            var f = OrgCardFlow()
            f.take(both)
            if answered { f.finish(both[0], "Chose Oak", .held("k")) }
            f.take(alone)
            XCTAssertEqual(f.count, answered ? 0 : 1)
            XCTAssertEqual(f.at, answered ? nil : both[0].id)
            XCTAssertFalse(f.over)
            XCTAssertTrue(f.fresh.isEmpty, "nothing was said")
            guard answered else { continue }
            f.undo(both[0].id)
            XCTAssertEqual(f.count, 1)
            XCTAssertEqual(f.left.map(\.id), [both[0].id])
        }
        // A new question beside a reply he is through with is one of its own.
        var f = OrgCardFlow()
        let read = try one("read", "done")
        f.take(read)
        f.finish(read[0], "Acknowledged", .pressed(box: "x"))
        f.take(both)
        XCTAssertEqual(f.count, 1)
        XCTAssertEqual(f.waiting.map(\.id), [alone[0].id])
        f.take(alone)
        XCTAssertEqual(f.waiting.map(\.id), [alone[0].id])
    }

    /// A recording gave no words: nothing goes, and what he types then does, at once.
    @MainActor
    func testWordsTypedAfterARecordingThatGaveNoneGo() async throws {
        KeptWrites.eraseAll()
        defer { KeptWrites.eraseAll() }
        let acks = OrgDecisionAcks(wait: 60), page = OrgCardPage(), boat = try XCTUnwrap(OrgCardFlow.parts(try self.page()).first), key = "card-flow-test\n\(UUID().uuidString)"
        let drafts = ComposerDrafts.shared, went = expectation(description: "it goes")
        defer { drafts.clear(key) }
        page.moves { $0 = self.flow(try! self.page()) }
        func press(_ words: String) {
            drafts.setDraft(words, key: key)
            page.holds(boat, key: "card a", said: "Replied", node: "n", lock: "card-flow-made", draft: key, noteAt: key, words, [], acks: acks, makes: { words, typed, _ in
                .init(sessionId: "s", messageId: "m-1", text: words, typedIn: key, typed: typed)
            }, send: { w, _ in
                XCTAssertEqual(w.words?.text, "words one")
                KeptWrites.drop(w.id)
                went.fulfill()
                return .taken
            }, heldId: { nil })
        }
        page.speech = { .init(words: "") }
        press("")
        XCTAssertEqual(acks.stages["card a"], .undoable)
        await waitUntil("it is his again") { !page.flow.isDone(boat.id) && acks.stages["card a"] == nil }
        press("words one")
        XCTAssertTrue(page.flow.isDone(boat.id))
        XCTAssertNotEqual(page.flow.why[boat.id], OrgCardPage.stillGoing)
        XCTAssertEqual(KeptWrites.all().map(\.words?.text), ["words one"])
        acks.goAll()
        await fulfillment(of: [went], timeout: 5)
        await waitUntil("it is through") { acks.stages["card a"] == nil }
    }

    /// His Undo of the one before, while he writes or speaks on another: that one stays on the screen.
    @MainActor
    func testAnUndoTakesNothingHeWritesOnOffTheScreen() throws {
        for writes in [true, false] {
            let page = OrgCardPage(), all = OrgCardFlow.parts(try self.page())
            page.fields.add("box", owner: self, .init(holds: { writes }, press: { _ in }))
            page.moves { $0 = self.flow(try! self.page()) }
            page.moves { $0.finish(all[0], "Acknowledged", .held("k")) }
            page.isBack(try XCTUnwrap(page.flow.done.last))
            XCTAssertEqual(page.flow.at, writes ? all[1].id : all[0].id)
            XCTAssertEqual(page.flow.returned?.id, writes ? all[0].id : nil)
            XCTAssertFalse(page.flow.isDone(all[0].id))
        }
    }

    // MARK: - Only some of the threads (`OrgThreadPlaces`)

    /// He chooses other places: what he did there and can still take back stays his, the one in front stays where it is of what he
    /// chose, and nothing that is only out of sight reads as handled elsewhere.
    func testOtherPlacesKeepWhatHeDidAndTheOneInFront() throws {
        let all = OrgCardFlow.parts(try page()), a = all.filter { $0.thread.id == "a" }
        for unit in OrgCardFlow.Unit.allCases {
            var f = flow(try page(), unit)
            let boat = f.front[0]
            f.finish(boat, "Acknowledged", .held("k"))
            f.looksElsewhere()
            f.take(a)
            XCTAssertFalse(f.over)
            XCTAssertEqual(f.front.first?.id, a[0].id)
            XCTAssertEqual(f.count, unit == .request ? 2 : 1)
            XCTAssertEqual(f.done.map(\.way), [.held("k")], "its Undo is still there")
            f.undo(boat.id)
            XCTAssertEqual(f.front.first?.id, boat.id, "his again, though its thread is of another place")
            f.finish(boat, "Acknowledged", .held("k"))

            let at = f.front.first?.id
            f.looksElsewhere()
            f.take(all)
            XCTAssertEqual(f.front.first?.id, at, "more of them, and the one in front stays")
            XCTAssertTrue(f.isDone(boat.id))

            // Nothing in the places he chose, then all of them again: the first is there with no press more.
            f.looksElsewhere()
            f.take([])
            XCTAssertNil(f.at)
            f.fails(boat.id, "No connection")
            XCTAssertEqual(f.why[boat.id], "No connection", "one that did not go is back, whatever he looks at")
            XCTAssertEqual(f.count, 1)
            f.looksElsewhere()
            f.take(all)
            XCTAssertNotNil(f.at)
            XCTAssertEqual(f.waiting.count, all.count)
        }
    }

    /// An answer that waits for its Undo goes when its time is over, though he looks at other places by then.
    @MainActor
    func testAnAnswerThatWaitsGoesThoughHeLooksAtOtherPlaces() async throws {
        let acks = OrgDecisionAcks(wait: 60), cards = try self.page(), boat = try XCTUnwrap(OrgCardFlow.parts(cards).first), page = OrgCardPage(), went = expectation(description: "it goes")
        KeptWrites.eraseAll()
        defer { KeptWrites.eraseAll() }
        page.moves { $0 = self.flow(cards) }
        page.holds(boat, key: "card a", said: "Replied", node: "n", lock: "card-flow-places", draft: nil, noteAt: "card-flow-places", "words one", [], acks: acks, makes: { words, typed, _ in
            .init(sessionId: "s", messageId: "m-1", text: words, typedIn: "card-flow-places", typed: typed)
        }, send: { w, _ in
            XCTAssertEqual(w.words?.text, "words one")
            KeptWrites.drop(w.id)
            went.fulfill()
            return .taken
        }, heldId: { nil })
        page.moves { $0.looksElsewhere(); $0.take([]) }
        XCTAssertNotNil(acks.stages["card a"], "it still waits")
        XCTAssertTrue(page.flow.isDone(boat.id))
        acks.goAll()
        await fulfillment(of: [went], timeout: 5)
        await waitUntil("it is through") { acks.stages["card a"] == nil }
        XCTAssertTrue(page.flow.isDone(boat.id))
        XCTAssertNil(page.flow.why[boat.id])
    }

    /// What came on the whole thread in front is shown before an option of it is taken.
    @MainActor
    func testAnOptionOfAWholeThreadWaitsForWhatCame() throws {
        let page = OrgCardPage(), later = Date().addingTimeInterval(60)
        for unit in OrgCardFlow.Unit.allCases {
            page.moves { $0 = self.flow([try! self.card("c", ("Counter", "decide"))], unit) }
            if unit == .thread { page.moves { $0.lays(1) } }
            let both = OrgCardFlow.parts([try card("c", ("Counter", "decide"), ("Shelf", "read"))])
            page.moves { $0.take(both) }
            XCTAssertEqual(page.flow.fresh.map(\.name), ["Shelf"])
            if unit == .thread {
                XCTAssertFalse(page.goes(at: later))
                XCTAssertEqual(page.flow.page, [both[1].id], "what came is on the screen")
            }
            XCTAssertTrue(page.goes(at: later.addingTimeInterval(60)))
        }
    }

    // MARK: - Words in a thread that was closed

    @MainActor
    func testWordsNotSentStayInSightWhenTheirThreadIsClosed() throws {
        let node = "card-flow-closed", drafts = ComposerDrafts.shared, own = OrgThreadFollowUpDraft.key(nodeId: node, threadId: "b")
        var cards = try page()
        let first = try XCTUnwrap(OrgCardFlow.parts(cards).first { $0.question != nil && $0.thread.id == "b" }), to = OrgCardTarget(thread: first.thread, row: try XCTUnwrap(first.question))
        let key = OrgThreadFollowUpDraft.cardKey(to, nodeId: node), box = OrgThreadFollowUpDraft.boxKey(card: own, box: "tm-b-1")
        defer { for k in [own, key, box] { drafts.clear(k); OrgThreadFollowUpDraft.setLock(nil, card: k) } }
        func parts() -> [OrgCardFlow.Part] { OrgCardFlow.parts(cards) { _ in [] } unsent: { OrgThreadFollowUpDraft.unsent(on: $0, $1, nodeId: node) } }
        drafts.setDraft("words one", key: key)
        XCTAssertFalse(parts().contains { $0.unsent != nil }, "an open one has its own field for them")
        var f = OrgCardFlow()
        f.take(parts())
        f.show(first.id)

        let i = try XCTUnwrap(cards.firstIndex { $0.thread.id == "b" })
        // The server says of a closed thread that nothing on it waits.
        var t = try card("b", ("Boat", "done"), ("Name", "done")).thread
        t.closed = .init(how: "resolved", at: "2026-01-01T10:00:00.000Z", by: "ai")
        cards[i] = try made(t)
        f.take(parts())
        XCTAssertEqual(f.at, first.id)
        XCTAssertTrue(f.over)
        XCTAssertTrue(f.fresh.isEmpty, "his own words are no news")
        // Once he goes on they are a thing of their own, asking nothing, till they are sent or gone.
        while f.front.first?.unsent == nil, f.count > 0 { _ = f.over ? f.step(1) : f.finish(f.front[0], "Acknowledged", .held("k")) }
        let words = try XCTUnwrap(f.front.first)
        XCTAssertEqual(words.unsent, key)
        XCTAssertFalse(words.decides)
        XCTAssertFalse(words.rows.isEmpty, "the reply they stand under is there")
        drafts.clear(key)
        XCTAssertFalse(parts().contains { $0.unsent != nil })

        // The list draws only the card's own field on it.
        drafts.setDraft("words two", key: box)
        OrgThreadFollowUpDraft.closes(card: own)
        XCTAssertEqual(drafts.draft(own), "words two")
        XCTAssertEqual(drafts.draft(box), "")
        drafts.clear(own)
        drafts.setDraft("words three", key: key)
        OrgThreadFollowUpDraft.toList(nodeId: node, threads: [t], rows: { _ in [] })
        XCTAssertEqual(drafts.draft(own), "words three", "never in the field of a question it asks no more")
    }

    /// Opened again: at the one he was on, with the last he did and all that has not gone yet, for its Undo.
    func testThePageOpenedAgainKeepsWhatHasNotGone() throws {
        var f = flow(try page())
        let all = OrgCardFlow.parts(try page())
        f.finish(all[0], "Replied", .held("out"))
        f.finish(all[1], "Chose Oak", .held("gone"))
        f.finish(all[2], "Chose Oak", .held("gone"))
        f.step(1)
        XCTAssertEqual(names(f), ["Gate"])
        f.opensAgain { $0.way == .held("out") }
        XCTAssertEqual(f.done.map(\.part.name), ["Boat", "Counter"])
        f.take(all.filter { $0.name != "Name" })
        XCTAssertEqual(names(f), ["Gate"])
        XCTAssertEqual(f.order, ["Fence", "Gate"].map { n in all.first { $0.name == n }!.id })
        f.undo(all[0].id)
        XCTAssertEqual(names(f), ["Boat"])
    }

    /// Words typed right after an Undo go as any other: what was taken back leaves nothing in their way.
    @MainActor
    func testWordsRightAfterAnUndoGo() async throws {
        KeptWrites.eraseAll()
        defer { KeptWrites.eraseAll() }
        let acks = OrgDecisionAcks(wait: 60), page = OrgCardPage(), boat = try XCTUnwrap(OrgCardFlow.parts(try self.page()).first), key = "card-flow-test\n\(UUID().uuidString)"
        let drafts = ComposerDrafts.shared, went = expectation(description: "it goes")
        defer { drafts.clear(key) }
        page.moves { $0 = self.flow(try! self.page()) }
        func send(_ words: String) {
            drafts.setDraft(words, key: key)
            page.holds(boat, key: "card b", said: "Replied", node: "n", lock: "card-flow-undo", draft: key, noteAt: key, words, [], acks: acks, makes: { words, typed, _ in
                .init(sessionId: "s", messageId: "m \(words)", text: words, typedIn: key, typed: typed)
            }, send: { w, _ in
                XCTAssertEqual(w.words?.text, "At one")
                KeptWrites.drop(w.id)
                went.fulfill()
                return .taken
            }, heldId: { nil })
        }
        send("At noon")
        XCTAssertTrue(acks.undo("card b"))
        page.moves(forward: false) { $0.undo(boat.id) }
        XCTAssertEqual(drafts.draft(key), "At noon", "they are in the box again")
        send("At one")
        XCTAssertEqual(KeptWrites.all().map(\.words?.text), ["At one"])
        XCTAssertTrue(page.flow.isDone(boat.id))
        acks.goAll()
        await fulfillment(of: [went], timeout: 5)
    }

    func testALongAnswerTurnsPagesToItsEndAndBack() {
        XCTAssertFalse(OrgCardPaging.turns(whole: 300, seen: 300))
        XCTAssertTrue(OrgCardPaging.turns(whole: 1000, seen: 300))
        var at: CGFloat = 0, stops: [CGFloat] = []
        while !OrgCardPaging.atEnd(at, whole: 1000, seen: 300), stops.count < 10 {
            at = OrgCardPaging.next(at, whole: 1000, seen: 300)
            stops.append(at)
        }
        XCTAssertEqual(stops, [256, 512, 700], "no line is passed over, and the last page is full")
        XCTAssertEqual(OrgCardPaging.next(at, whole: 1000, seen: 300), 0)
        XCTAssertEqual(OrgCardPaging.moreWords(end: true, follows: false), "Back to the start")
    }

    func testTheChoicesFollowTheWordsOnlyWhereTheyWouldLeaveNoRoom() {
        XCTAssertFalse(OrgCardPaging.follows(words: 900, options: 180, rest: 120, room: 600))
        XCTAssertTrue(OrgCardPaging.follows(words: 900, options: 300, rest: 120, room: 480))
        XCTAssertFalse(OrgCardPaging.follows(words: 40, options: 300, rest: 120, room: 480), "short words leave them where they are")
        XCTAssertEqual(OrgCardPaging.moreWords(end: false, follows: true), "More, then your choices")
        XCTAssertEqual(OrgCardPaging.fits([200, 200, 200], room: 500, line: 44), 2)
        XCTAssertEqual(OrgCardPaging.fits([200, 200], room: 400, line: 44), 2, "with none left out, no line names the others")
        XCTAssertEqual(OrgCardPaging.fits([900, 200], room: 500, line: 44), 1)
    }

    // MARK: - The kept place

    /// The view opens on the one he was on; where that is gone on another of its thread; and where that has none, on the first.
    func testTheViewOpensWhereHeWas() throws {
        let all = OrgCardFlow.parts(try page()), gate = try XCTUnwrap(all.first { $0.name == "Gate" })
        for unit in OrgCardFlow.Unit.allCases {
            var f = flow(try page(), unit)
            f.show(gate.id)
            let kept = try XCTUnwrap(f.place)
            func opened(_ left: [OrgCardFlow.Part]) -> OrgCardFlow {
                var g = OrgCardFlow(unit, at: kept)
                g.take(left)
                return g
            }
            XCTAssertEqual(opened(all).page.first, gate.id)
            XCTAssertEqual(opened(all).count, unit == .request ? 5 : 3, "what is left is the list's own number")
            XCTAssertEqual(opened(all.filter { $0.id != gate.id }).page.first, all.first { $0.thread.id == "a" }?.id)
            var g = opened(all.filter { $0.thread.id != "a" })
            XCTAssertEqual(g.page.first, all[0].id)
            XCTAssertEqual(g.place, all[0].id, "that one is the place now")

            // A push names another thread, and that is the place from then on.
            g = opened(all)
            XCTAssertTrue(g.go(toCard: "c"))
            XCTAssertEqual(g.front.first?.thread.id, "c")
            XCTAssertEqual(g.place, g.page.first)

            // The one he came back to is no place: it asks nothing.
            g = opened(all)
            g.finish(gate, "Acknowledged", .held("k"))
            let at = g.place
            g.visit(gate.id)
            XCTAssertEqual(g.place, at)
            g.opensAgain { _ in true }
            g.take(all)
            XCTAssertEqual(g.page.first, at)
            g.take([])
            while let p = g.left.first { g.finish(p, "Acknowledged", .held("k")) }
            g.step(1)
            g.looksElsewhere()
            g.take([])
            XCTAssertNil(g.place, "nothing is left to come back to")
        }
    }

    /// The phone's own copy, or a read before the approvals, can be without the kept place: it comes in front when it is read, unless
    /// he moved, was sent to a thread, or writes on the one that stands there.
    func testAKeptPlaceThatIsReadLaterStillComesInFront() throws {
        let all = OrgCardFlow.parts(try page()), gate = try XCTUnwrap(all.first { $0.name == "Gate" }), fence = try XCTUnwrap(all.first { $0.name == "Fence" }), less = all.filter { $0.id != gate.id }
        for how in ["the copy", "before the approvals", "it is gone", "he moved", "he writes", "a push"] {
            var f = OrgCardFlow(at: gate.id)
            f.take(less, settled: how != "the copy", whole: how == "it is gone")
            XCTAssertEqual(f.at, fence.id, how)
            if how != "it is gone" { XCTAssertEqual(f.place, gate.id, "the phone keeps it still") }
            if how == "he moved" { f.step(1) }
            if how == "a push" { XCTAssertTrue(f.go(toCard: "a")) }
            let at = f.at
            f.take(all, writing: how == "he writes")
            let comes = how == "the copy" || how == "before the approvals"
            XCTAssertEqual(f.at, comes ? gate.id : at, how)
            XCTAssertEqual(f.place, f.at, how)
            f.take(all)
            XCTAssertEqual(f.at, comes ? gate.id : at, how)
        }
    }

    /// A Request is kept by the question it asks: the reply before that may be read elsewhere while he is away.
    func testAQuestionIsStillThePlaceOnceTheReplyBeforeItIsRead() throws {
        let all = OrgCardFlow.parts([try card("a", ("Fence", "read"), ("Shelf", "read"), ("Table", "decide"))])
        var both = all[1], f = OrgCardFlow()
        both.rows += all[2].rows
        f.take([all[0], both])
        f.show(both.id)
        var g = OrgCardFlow(at: f.place)
        g.take([all[0], all[2]])
        XCTAssertEqual(g.at, all[2].id)
        g = OrgCardFlow(at: f.place)
        g.take([all[0], both])
        XCTAssertEqual(g.at, both.id, "both still wait")
    }

    /// The place is each node's own, and on the phone: the app opened again has it.
    @MainActor
    func testThePlaceIsKeptOnThePhone() throws {
        let node = "card-flow-\(UUID().uuidString)"
        defer { ViewMemory.writeId(nil, "org", "threads.card.place", id: node) }
        let page = OrgCardPage(node), all = OrgCardFlow.parts(try self.page())
        page.moves { $0.take(all) }
        page.moves { $0.step(1) }
        let again = OrgCardPage(node)
        again.moves { $0.take(all) }
        XCTAssertEqual(again.flow.at, all[1].id)
        XCTAssertNil(OrgCardPage("\(node)-2").flow.place)
        XCTAssertNil(OrgCardPage().flow.place)
        page.moves { f in while let p = f.left.first { f.finish(p, "Acknowledged", .held("k")) } }
        XCTAssertNil(OrgCardPage(node).flow.place)
    }

    // MARK: - Kept, and held

    @MainActor
    func testThePickIsRemembered() {
        let had = ViewMemory.readOptional("org", "threads.card.unit", as: OrgCardFlow.Unit.self)
        defer { ViewMemory.write(had, "org", "threads.card.unit") }
        ViewMemory.write(nil as OrgCardFlow.Unit?, "org", "threads.card.unit")
        let page = OrgCardPage()
        XCTAssertEqual(page.flow.unit, .request, "it first opens on one Request")
        page.looks(by: .thread)
        XCTAssertEqual(OrgCardPage().flow.unit, .thread)
    }

    @MainActor
    func testWhatHeTookBackIsNeverSentAndLeavingSendsTheRest() async {
        let hold = OrgDecisionAcks(wait: 60), went = expectation(description: "sent")
        KeptWrites.eraseAll()
        defer { KeptWrites.eraseAll() }
        func press(_ key: String, _ send: @escaping @MainActor () -> Void) {
            hold.press(key, .init(on: nil, words: { _ in .init(sessionId: "s", messageId: key, text: "Oak") }, send: { w in KeptWrites.drop(w.id); send() }))
        }
        press("a") { XCTFail("he took it back") }
        press("card b") { went.fulfill() }
        press("question") { XCTFail("the Card view sends its own alone") }
        XCTAssertEqual(KeptWrites.all().count, 3)
        XCTAssertEqual(KeptWrites.left(), [], "none goes while he can take it back")
        XCTAssertEqual(hold.stages["a"], .undoable)
        XCTAssertTrue(hold.undo("a"))
        XCTAssertFalse(hold.undo("a"))
        hold.goAll("card")
        await fulfillment(of: [went], timeout: 5)
        XCTAssertFalse(hold.undo("card b"), "it went")
        XCTAssertTrue(hold.undo("question"))
        XCTAssertEqual(KeptWrites.all(), [])
    }

    /// The words go with his option. They leave the box at the press, so what he writes there next stays there, and come back to it
    /// before that where they did not go.
    @MainActor
    func testWordsLeaveTheirBoxAtThePressAndComeBackWhenTheyDidNotGo() async {
        let key = "card-flow-test\n\(UUID().uuidString)", drafts = ComposerDrafts.shared, fields = AnswerFields()
        defer { drafts.clear(key) }
        drafts.setDraft("words one", key: key)
        fields.add(key, owner: self, .init(holds: { !drafts.draft(key).isEmpty }, press: { send in Task { _ = await send(drafts.draft(key), []) } }))
        let got = expectation(description: "pressed")
        fields.press([key]) { words, _, draft in
            XCTAssertEqual(words, "words one")
            XCTAssertEqual(draft, key)
            got.fulfill()
            return false
        }
        await fulfillment(of: [got], timeout: 5)
        drafts.setDraft("words one words two", key: key)
        drafts.leaves(key, "words one", [])
        XCTAssertEqual(drafts.draft(key), "words two", "only what went is cleaned away")
        drafts.returns(key, "words one", [])
        XCTAssertEqual(drafts.draft(key), "words one words two")
        drafts.adds("words three", to: key)
        XCTAssertEqual(drafts.draft(key), "words one words two words three")
    }

    // MARK: - Kept till it got there

    /// One run of the app: its store, and what the server heard.
    @MainActor
    private final class Run {
        let store: OrgThreadsStore
        var sent: [KeptWrites.Words] = []
        var now: OrgThread
        init(_ t: OrgThread) {
            now = t
            store = OrgThreadsStore(taskId: "kept", threads: [t], cache: nil, read: { OrgThreadsRead(threads: [t], shownCount: 1, closedCount: 0) }, answered: { _, _ in .init() })
            store.readOne = { [unowned self] _, _ in self.now }
            store.post = { [unowned self] _, words, _ in self.sent.append(words); return .init(messageId: words.messageId, queued: false) }
        }
    }

    /// His option with words, and his words on a reply, both pressed and Walnut ended before they went.
    @MainActor
    func testAPressOutlivesWalnutAndGoesUnderItsIdWhileWhatItAnswersStands() async throws {
        let c = try card("k", ("Shelf", "decide"), ("Paint", "read")), t = c.thread, rows = c.card.rows.filter(\.state.waits)
        XCTAssertEqual(rows.count, 2)
        for row in rows {
            for stands in [true, false] {
                KeptWrites.eraseAll()
                let to = OrgCardTarget(thread: t, row: row), key = OrgThreadFollowUpDraft.cardKey(to, nodeId: "kept"), drafts = ComposerDrafts.shared
                let option = to.asks?.options.first, first = Run(t), own = OrgThreadFollowUpDraft.key(nodeId: "kept", threadId: "k")
                defer { KeptWrites.eraseAll(); drafts.clear(key); drafts.clear(own); OrgThreadFollowUpDraft.setLock(nil, card: own) }
                drafts.setDraft("by Friday", key: key)
                let page = OrgCardPage(), part = try XCTUnwrap(OrgCardFlow.parts([c]).first { $0.rows.contains(row) })
                page.holds(part, key: "card k", said: "x", node: "kept", lock: "k", draft: key, noteAt: key, "by Friday", [], acks: OrgDecisionAcks(wait: 60), makes: { words, typed, pictures in
                    first.store.cardWords(to, option, words, typed: typed, pictures: pictures, draftKey: key, sessionId: "s", visit: UUID())
                }, send: { _, _ in XCTFail("the time to take it back is not over"); return .taken }, heldId: { nil })
                XCTAssertEqual(drafts.draft(key), "")
                let kept = try XCTUnwrap(KeptWrites.all().first)
                KeptWrites.endRun()

                let next = Run(t)
                if !stands {
                    let other = try card("k", ("Table", "decide"), ("Paint", "read")).thread
                    next.now = to.asks == nil ? try card("k", ("Shelf", "decide")).thread : other
                }
                for w in KeptWrites.left() { await next.store.resume(w) }
                XCTAssertEqual(next.sent.map(\.messageId), stands ? [try XCTUnwrap(kept.words?.messageId)] : [], row.name)
                XCTAssertEqual(next.sent.first?.text, stands ? option.map { "\($0.label)\n\nby Friday" } ?? "by Friday" : nil)
                XCTAssertEqual(KeptWrites.all(), [])
                let back = drafts.draft(key) + (key == own ? "" : drafts.draft(own)) + KeptBacks.shared.all.compactMap(\.words?.typed).joined()
                XCTAssertEqual(back, stands ? "" : "by Friday", "what did not go is his again")
            }
        }
    }

    func testWhatHisOwnStopPutInTheBoxLeavesItAlone() {
        XCTAssertEqual(ReplyBox.without("by Friday", "and sanded by Friday"), "and sanded")
        XCTAssertEqual(ReplyBox.without("by Friday", "by Friday"), "")
        XCTAssertEqual(ReplyBox.without("by Friday", "by Friday at noon"), "by Friday at noon")
        XCTAssertEqual(ReplyBox.without("", "and sanded"), "and sanded")
    }
}
