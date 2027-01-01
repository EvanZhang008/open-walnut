import XCTest
@testable import Walnut

/// What the lighter Threads page remembers of his look at it (`OrgLightPage`): where it opens again, which cards stand open, what
/// folds and what comes while he looks, and the places he can be taken to.
@MainActor
final class OrgLightPageTests: XCTestCase {
    private func thread(_ id: String) throws -> OrgThread {
        let json = #"{"id":"\#(id)","title":"Garden \#(id)","state":"answered","createdAt":"2026-12-23T08:00:00.000Z","updatedAt":"2026-12-23T09:50:00.000Z","messages":[]}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    /// A card with one reply that waits, or that he handled.
    private func card(_ id: String, waits: Bool = true) throws -> (OrgThread, OrgLightCard) {
        let box = OrgThreadBoxes.Box(key: "m", kind: .answer, messages: [], text: "Twice a day.", at: "2026-12-23T09:05:00.000Z")
        let state: OrgLightCard.State = waits ? .reads(.init(id: "#1 A1", at: "")) : .ended(.init(word: "Acknowledged"))
        return (try thread(id), OrgLightCard(requests: [.init(id: id, name: id, rows: [.init(box: box, state: state, titled: OrgThreadRequestTitle.of(box), name: id)])]))
    }
    private func at(_ id: String) -> String { OrgLight.id(id, "m") }

    /// The page drawn from the phone's own copy, the reply of `b` filling it.
    private func reading(_ page: OrgLightPage) async throws -> [AnyObject] {
        let (window, scroll) = list(at: 450), views = (0..<4).map { _ in OrgCardWindow.Visit() }
        page.window = window
        page.draws([try card("a"), try card("b")], rows: [], keeps: false)
        page.opened(at: nil)
        stands(window, "a", view: views[0], 0...440)
        stands(window, at("a"), card: "a", view: views[1], 20...420)
        stands(window, "b", view: views[2], 480...1240)
        stands(window, at("b"), card: "b", view: views[3], 500...1200)
        await told { page.left?.id == self.at("b") }
        return [window, scroll] + views
    }
    /// What the page tells its views comes after the layout it was told of.
    private func told(_ done: () -> Bool) async {
        for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done())
    }

    func testTheFirstReadLeavesHimAtTheReplyHeIsReading() async throws {
        let page = OrgLightPage()
        let kept = try await reading(page)
        defer { withExtendedLifetime(kept) {} }
        // It brings one that waits before it.
        page.draws([try card("new"), try card("a"), try card("b")], rows: [], keeps: true)
        let to = try XCTUnwrap(page.opening(.init(id: at("a"), y: 0)))
        XCTAssertEqual(to.id, at("b"), "where he is now, not where he left it another day")
        XCTAssertEqual(to.place.rows.first?.top, 50, "as far under the bar as it stands")
    }

    func testReadElsewhereMeanwhileItGoesOnToTheNext() async throws {
        let page = OrgLightPage()
        let kept = try await reading(page)
        defer { withExtendedLifetime(kept) {} }
        page.draws([try card("a"), try card("b", waits: false), try card("c")], rows: [], keeps: true)
        XCTAssertEqual(page.opening(nil)?.id, at("c"))
    }

    func testComingBackIsANewLook() throws {
        let page = OrgLightPage()
        page.draws([try card("a"), try card("b")], rows: [], keeps: true)
        let a = page.visit("a").id, b = page.visit("b").id
        XCTAssertEqual(page.visit("a").id, a, "one look, as often as it is drawn")
        XCTAssertTrue(page.stands("c", now: true))
        XCTAssertTrue(page.stands("c", now: false), "for as long as he looks")
        page.brought()
        page.startOver(keeping: ["b"])
        XCTAssertNotEqual(page.visit("a").id, a)
        XCTAssertEqual(page.visit("b").id, b, "a press the server has not answered stands")
        XCTAssertFalse(page.stands("c", now: false))
        XCTAssertFalse(page.his)
        XCTAssertEqual(page.ordered([try thread("b"), try thread("a")]).map(\.id), ["b", "a"], "the list's own order again")
    }

    /// Cards that stand open in the groups below come after the open part, and Next goes on to them.
    func testCardsThatStandInTheGroupsAreReachedAfterTheOpenOnes() async throws {
        let page = OrgLightPage()
        page.draws([try card("a", waits: false)], rows: [try card("c")], keeps: true)
        page.scrolled(0...600)
        await told { !page.look.replies.isEmpty }
        XCTAssertEqual(page.look.replies.map(\.card), ["a", "c"])
        XCTAssertEqual(OrgLight.after(at("a"), in: page.look.replies), at("c"))
    }

    // MARK: What of the list he sees, and whose heading stands over it

    /// A list on a phone of 874 points, 511 of them between the page's bar and the message box, scrolled to `y`.
    private func list(at y: CGFloat) -> (OrgCardWindow, UIScrollView) {
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 0, width: 402, height: 874)), window = OrgCardWindow()
        scroll.contentSize = CGSize(width: 402, height: 9000)
        scroll.contentInset = UIEdgeInsets(top: 173, left: 0, bottom: 190, right: 0)
        scroll.contentOffset = CGPoint(x: 0, y: y - 173)
        window.scroll = scroll
        return (window, scroll)
    }
    private func stands(_ window: OrgCardWindow, _ id: String, card: String? = nil, view: OrgCardWindow.Visit, _ y: ClosedRange<CGFloat>) {
        let thread = card ?? id, slot = window.slot(id, thread: thread, shows: 0, card: card, view: view, guess: false)
        window.laidOut(slot, by: view, frame: CGRect(x: 16, y: y.lowerBound, width: 370, height: y.upperBound - y.lowerBound), shows: 0)
    }

    func testThePageIsAsTallAsWhatTheBarsLeaveIt() async throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 0), card = OrgCardWindow.Visit(), reply = OrgCardWindow.Visit()
        page.window = window
        page.measured(head: 43)
        page.draws([try self.card("a")], rows: [], keeps: true)
        stands(window, "a", view: card, 0...440)
        stands(window, at("a"), card: "a", view: reply, 60...420)
        // The bars taken off twice, as a wrong read of the list has it.
        page.scrolled(0...148)
        await told { page.look.height > 0 }
        XCTAssertEqual(page.look.height, 511)
        withExtendedLifetime(scroll) {}
    }

    /// The heading is the card's under the bar as the list has them now: after a jump past the long card above it, and once
    /// that card is gone.
    func testTheHeadingIsTheCardUnderTheBar() async throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 2000), b = OrgCardWindow.Visit()
        var a: OrgCardWindow.Visit? = OrgCardWindow.Visit()
        page.window = window
        page.measured(head: 43)
        page.draws([try card("a"), try card("b")], rows: [], keeps: true)
        stands(window, "a", view: a!, 0...4000)
        stands(window, "b", view: b, 4012...4400)
        await told { page.look.pinned == "a" }
        // A push brings the next card to the bar: its own title stands there, and none over it.
        scroll.contentOffset.y = 4012 - 173
        page.scrolled(0...1)
        await told { page.look.pinned == nil }
        scroll.contentOffset.y = 4062 - 173
        page.scrolled(0...1)
        await told { page.look.pinned == "b" }
        // The long card goes to another group: its place is no card's.
        page.draws([try card("b")], rows: [], keeps: true)
        a = nil
        stands(window, "b", view: b, 0...388)
        scroll.contentOffset.y = 50 - 173
        page.scrolled(0...1)
        await told { page.look.pinned == "b" && page.look.replies.count == 1 }
        // One he opened among the rows of a group has its heading too.
        let c = OrgCardWindow.Visit()
        stands(window, "c", view: c, 500...1500)
        page.opens("c", true)
        scroll.contentOffset.y = 700 - 173
        await told { page.look.pinned == "c" }
        page.opens("c", false)
        await told { page.look.pinned == nil }
    }

    /// The bar's key takes him to the reply that waits, its start under the heading: also one that is in sight below already, and back
    /// up to one above.
    func testAKeyTakesHimToWhatWaitsBelowInSightAndAbove() async throws {
        let page = OrgLightPage(), feed = OrgThreadFeedHold(), (window, scroll) = list(at: 0), host = UIWindow(frame: scroll.frame)
        host.addSubview(scroll)
        let views = (0..<4).map { _ in OrgCardWindow.Visit() }
        page.window = window
        page.feed = feed
        page.measured(head: 43)
        page.draws([try card("a", waits: false), try card("b")], rows: [], keeps: true)
        stands(window, "a", view: views[0], 0...200)
        stands(window, at("a"), card: "a", view: views[1], 50...190)
        stands(window, "b", view: views[2], 212...400)
        stands(window, at("b"), card: "b", view: views[3], 262...390)
        page.pressed(at("a"))
        await told { page.left == nil && page.look.replies.count == 2 }
        page.next(decides: false)
        await told { page.look.arrived == self.at("b") }
        XCTAssertEqual(scroll.contentOffset.y + 173, 262 - 43 - OrgLight.View.gap, accuracy: 1)
        await told { page.left?.id == self.at("b") }
        // He handled it, and the one before it asks again.
        page.draws([try card("a"), try card("b", waits: false)], rows: [], keeps: true)
        await told { page.look.replies.first?.waits == true }
        page.next(decides: false)
        await told { page.look.arrived == self.at("a") }
        XCTAssertEqual(scroll.contentOffset.y + 173, 50 - 43 - OrgLight.View.gap, accuracy: 1)
        withExtendedLifetime((host, window, feed, views)) {}
    }

    /// What stands above the reply he reads on its card, or under the card's pinned heading, takes another height (a line comes
    /// to the card's head, the reply before it changes): the list makes up for it. What he sees grows where it is.
    func testALineThatComesAboveWhatHeReadsMovesNothing() async throws {
        let page = OrgLightPage(), feed = OrgThreadFeedHold(), (window, scroll) = list(at: 400), host = UIWindow(frame: scroll.frame)
        host.addSubview(scroll)
        let views = (0..<4).map { _ in OrgCardWindow.Visit() }, head = "a\n\nhead", before = at("a"), reads = OrgLight.id("a", "n")
        page.window = window
        window.grewAbove = { feed.grewAbove(in: $0, by: $1) }
        feed.scroll = scroll
        page.measured(head: 43)
        page.draws([try card("a")], rows: [], keeps: true)
        feed.laidOut("a", by: UUID(), frame: CGRect(x: 16, y: 0, width: 370, height: 2000))
        stands(window, "a", view: views[0], 0...2000)
        stands(window, head, card: "a", view: views[1], 12...60)
        stands(window, before, card: "a", view: views[2], 69...440)
        stands(window, reads, card: "a", view: views[3], 449...900)
        _ = feed.scrolled(offset: 227, view: 400...911)
        await told { page.look.pinned == "a" && !feed.isPaging }
        stands(window, head, card: "a", view: views[1], 12...78)
        XCTAssertEqual(scroll.contentOffset.y + 173, 418)
        // The reply before it ends under the heading, not over the bar's edge.
        stands(window, before, card: "a", view: views[2], 87...458)
        stands(window, before, card: "a", view: views[2], 87...478)
        XCTAssertEqual(scroll.contentOffset.y + 173, 438)
        stands(window, reads, card: "a", view: views[3], 487...938)
        stands(window, reads, card: "a", view: views[3], 487...999)
        XCTAssertEqual(scroll.contentOffset.y + 173, 438)
        withExtendedLifetime((host, window, feed, views)) {}
    }

    // MARK: What folds, and what comes, while he looks

    /// A card of three messages, one Request each: `done` of them read, `more` a fourth that waits.
    private func steps(done: Set<Int> = [], more: Bool = false) throws -> OrgThread {
        let n = more ? 4 : 3
        let messages = (1...n).map { i in
            let ack = done.contains(i) ? #","acted":{"at":"2026-12-23T09:4\#(i):00.000Z","how":"ack"}"# : ""
            return #"{"id":"tm-\#(i)","at":"2026-12-23T09:0\#(i):00.000Z","text":"Step \#(i)?","via":"chat","req":\#(i),"replies":[{"id":"rp-\#(i)","name":"A1","at":"2026-12-23T09:1\#(i):00.000Z","text":"Sort list \#(i).","kind":"answer","from":"answer"\#(ack)}]}"#
        }
        let words = (1...n).map { #""rp-\#($0)":"\#(done.contains($0) ? "acknowledged" : "read")""# }.joined(separator: ",")
        let requests = (1...n).map { #"{"id":"rq-\#($0)","ids":["tm-\#($0)"],"title":"Step \#($0)"}"# }.joined(separator: ",")
        let json = #"{"id":"g","title":"The steps","state":"answered","one_card":true,"createdAt":"2026-12-23T08:00:00.000Z","updatedAt":"2026-12-23T09:5\#(n):00.000Z","requests":[\#(requests)],"messages":[\#(messages.joined(separator: ","))],"status5":{"thread":"read","boxes":{},"messages":{\#(words)}}}"#
        return try JSONDecoder().decode(OrgThread.self, from: Data(json.utf8))
    }
    private func draw(_ page: OrgLightPage, _ t: OrgThread, _ drawn: OrgDrawnOpen) -> OrgLightCard {
        let c = page.card(t, reads: OrgThreadReads(thread: t, shared: [], now: WalnutTask.parseISO("2026-12-23T10:00:00.000Z")!), sent: [], stay: .init(), approvals: [], canReply: true,
                          drafts: "light-steps", byReply: true, drawn: drawn)
        page.draws([(t, c)], rows: [], keeps: true)
        return c
    }

    /// An answer that comes over what he sees waits behind the page's key; one that comes in below it stands at once.
    func testAnAnswerThatComesMovesNothingHeSees() async throws {
        for below in [false, true] {
            let page = OrgLightPage(), (window, scroll) = list(at: 0), views = (0..<4).map { _ in OrgCardWindow.Visit() }, drawn = OrgDrawnOpen()
            page.window = window
            _ = draw(page, try steps(), drawn)
            stands(window, "g", view: views[0], 0...(below ? 2000 : 480))
            stands(window, "g\n\nhead", card: "g", view: views[1], 10...50)
            stands(window, "g\ntm-3", card: "g", view: views[2], 300...(below ? 1900 : 400))
            let t = try steps(more: true), c = draw(page, t, drawn)
            // It comes in under the last of them.
            XCTAssertEqual(c.rows.count, below ? 4 : 3)
            XCTAssertEqual(c.replies(of: t).filter(\.held).count, below ? 0 : 1)
            XCTAssertEqual(c.replies(of: t).filter(\.waits).count, 4, "it is counted either way")
            await told { page.look.news == OrgLight.id("g", "tm-4") }
            // The card is out of his sight: it is drawn.
            scroll.contentOffset.y = 4000 - 173
            page.scrolled(0...1)
            await told { page.visit("g").held.isEmpty }
            XCTAssertEqual(draw(page, t, drawn).rows.count, 4)
            withExtendedLifetime((window, scroll, views)) {}
        }
    }

    /// The answer he saw being written takes its own place once it is saved: it never waits behind the key.
    func testAnAnswerHeSawGrowStandsAtOnce() throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 0), views = (0..<3).map { _ in OrgCardWindow.Visit() }, drawn = OrgDrawnOpen()
        page.window = window
        _ = draw(page, try steps(), drawn)
        stands(window, "g", view: views[0], 0...480)
        stands(window, "g\n\nhead", card: "g", view: views[1], 10...50)
        stands(window, "g\ntm-3", card: "g", view: views[2], 300...400)
        page.writes("tm-4", on: "g")
        let t = try steps(more: true), c = draw(page, t, drawn)
        XCTAssertEqual(c.rows.count, 4)
        XCTAssertEqual(c.replies(of: t).filter(\.held).count, 0)
        withExtendedLifetime((window, scroll, views)) {}
    }

    /// The word beside a handled answer folds it at once, and one that waits again stands again.
    func testHisPressOnTheWordFoldsIt() throws {
        let page = OrgLightPage(), drawn = OrgDrawnOpen()
        XCTAssertEqual(draw(page, try steps(), drawn).live.count, 3)
        XCTAssertNil(page.doneAt("tm-1", on: "g"))
        XCTAssertEqual(draw(page, try steps(done: [1]), drawn).live.count, 3, "it stands grey where it stood")
        XCTAssertNotNil(page.doneAt("tm-1", on: "g"))
        page.folds("rq-2", on: "g")
        XCTAssertEqual(draw(page, try steps(done: [1]), drawn).live.count, 3, "what waits never folds")
        for own in [true, false] {
            page.visit.card("g").set([OrgLightCard.usedKey("tm-1", own: own)], open: true)
            page.folds("rq-1", on: "g")
            XCTAssertEqual(draw(page, try steps(done: [1]), drawn).live.count, 3, "he is in its box")
            page.visit.card("g").set([OrgLightCard.usedKey("tm-1", own: own)], open: false)
        }
        page.folds("rq-1", on: "g")
        XCTAssertEqual(draw(page, try steps(done: [1]), drawn).live.map(\.id), ["rq-2", "rq-3"])
        XCTAssertEqual(draw(page, try steps(), drawn).live.count, 3)
        // Coming back, what was handled is behind its line.
        page.startOver(keeping: [])
        drawn.startOver()
        XCTAssertEqual(draw(page, try steps(done: [1, 2]), drawn).live.map(\.id), ["rq-3"])
    }

    /// He folds a tall answer by the word at its end: what stood under it stays on his screen, also where the list came back to its own
    /// shorter end first.
    func testFoldingATallAnswerKeepsWhatStandsUnderIt() throws {
        for end in [nil, 900] as [CGFloat?] {
            let page = OrgLightPage(), (window, scroll) = list(at: 0), views = (0..<4).map { _ in OrgCardWindow.Visit() }, drawn = OrgDrawnOpen()
            page.window = window
            _ = draw(page, try steps(), drawn)
            _ = draw(page, try steps(done: [1]), drawn)
            stands(window, "g", view: views[0], 0...3000)
            for (i, y) in [(1, 60), (2, 1960), (3, 2400)] { stands(window, "g\ntm-\(i)", card: "g", view: views[i], CGFloat(y)...CGFloat(i == 1 ? 1950 : y + 400)) }
            scroll.contentOffset.y = 1500
            page.folds("rq-1", on: "g")
            XCTAssertEqual(page.visit("g").folded, ["tm-1"])
            if let end { scroll.contentOffset.y = end }
            stands(window, "g\ntm-2", card: "g", view: views[2], 110...510)
            XCTAssertEqual(scroll.contentOffset.y, max(-scroll.adjustedContentInset.top, 1500 + 110 - 1960), accuracy: 1)
            withExtendedLifetime((window, scroll, views)) {}
        }
    }

    /// After its minute what he handled folds, never while any of it is on his screen, and what he sees stays where it is.
    func testWhatHeHandledFoldsOnceItIsOutOfSight() async throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 0), views = (0..<6).map { _ in OrgCardWindow.Visit() }, drawn = OrgDrawnOpen(), t = try steps(done: [1])
        page.window = window
        page.minute = 0.2
        _ = draw(page, try steps(), drawn)
        _ = draw(page, t, drawn)
        stands(window, "g", view: views[0], 0...3000)
        for (i, y) in [(1, 60), (2, 1000), (3, 2000)] { stands(window, "g\ntm-\(i)", card: "g", view: views[i], CGFloat(y)...CGFloat(y + 900)) }
        stands(window, "g\n\nhead", card: "g", view: views[4], 0...50)
        page.scrolled(0...1)
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertTrue(page.visit("g").folded.isEmpty, "it is on his screen")
        scroll.contentOffset.y = 1200 - 173
        page.scrolled(0...1)
        await told { page.visit("g").folded == ["tm-1"] }
        withExtendedLifetime((window, scroll, views)) {}
    }

    /// Every place he can be taken to is found under the key the page asks for: a card's own Acknowledge as one of its replies.
    func testTheCardsOwnAcknowledgeIsFoundWhereThePageLooks() throws {
        let window = OrgCardWindow(), view = OrgCardWindow.Visit(), card = OrgCardWindow.Visit()
        let whole = window.slot("a", thread: "a", shows: 0, view: card, guess: false)
        window.laidOut(whole, by: card, frame: CGRect(x: 0, y: 600, width: 300, height: 200), shows: 0)
        let key = "a\n\(OrgLightCard.ackKey)"
        let slot = window.slot(key, thread: "a", shows: 0, card: "a", view: view, guess: false)
        window.laidOut(slot, by: view, frame: CGRect(x: 0, y: 700, width: 300, height: 50), shows: 0)
        let page = OrgLightPage()
        var c = try self.card("a", waits: false)
        c.1.ack = .reads(.init(id: OrgLightCard.ackKey, at: ""))
        page.draws([c], rows: [], keeps: true)
        let to = try XCTUnwrap(page.opening(nil))
        XCTAssertEqual(to.id, key)
        XCTAssertEqual(window.at(to.place), 700 - (to.place.rows.first?.top ?? 0))
    }

    func testTheThreadsHeLeftWordsOn() {
        let drafts = ComposerDrafts.shared, node = "node-light", card = OrgThreadFollowUpDraft.key(nodeId: node, threadId: "th-1")
        let box = OrgThreadFollowUpDraft.boxKey(nodeId: node, threadId: "th-2", box: "tm-1"), said = OrgThreadDescriptionRow.draftKey(card: OrgThreadFollowUpDraft.key(nodeId: node, threadId: "th-3"))
        defer { for k in [card, box, said] { drafts.clear(k) } }
        XCTAssertTrue(OrgThreadFollowUpDraft.threads(nodeId: node).isEmpty)
        drafts.setDraft("Half a thought", key: card)
        drafts.setDraft("Another", key: box)
        drafts.setDraft("What it is", key: said)
        XCTAssertEqual(OrgThreadFollowUpDraft.threads(nodeId: node), ["th-1", "th-2", "th-3"])
        drafts.setDraft("  ", key: card)
        XCTAssertEqual(OrgThreadFollowUpDraft.threads(nodeId: node), ["th-2", "th-3"])
        XCTAssertTrue(OrgThreadFollowUpDraft.threads(nodeId: "node-other").isEmpty)
    }
}
