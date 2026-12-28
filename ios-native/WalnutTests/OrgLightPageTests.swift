import XCTest
@testable import Walnut

/// What the lighter Threads page remembers of his look at it (`OrgLightPage`): where it opens again, which cards stand open, the
/// words that did not go, and the places he can be taken to.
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
        return (try thread(id), OrgLightCard(rows: [.init(box: box, state: state, titled: OrgThreadRequestTitle.of(box), name: id)]))
    }
    private func at(_ id: String) -> String { OrgLight.id(id, "m") }

    /// The page drawn from the phone's own copy, the reply of `b` filling it.
    private func reading(_ page: OrgLightPage) async throws {
        page.draws([try card("a"), try card("b")], rows: [], keeps: false)
        page.opened(at: nil)
        page.laid(at("a"), .box, CGRect(x: 0, y: 20, width: 300, height: 400))
        page.laid(at("b"), .box, CGRect(x: 0, y: 500, width: 300, height: 700))
        page.scrolled(450...1050)
        await told { page.look.present == self.at("b") }
    }
    /// What the page tells its views comes after the layout it was told of.
    private func told(_ done: () -> Bool) async {
        for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done())
    }

    func testTheFirstReadLeavesHimAtTheReplyHeIsReading() async throws {
        let page = OrgLightPage()
        try await reading(page)
        // It brings one that waits before it.
        page.draws([try card("new"), try card("a"), try card("b")], rows: [], keeps: true)
        let to = try XCTUnwrap(page.opening(.init(id: at("a"), y: 0)))
        XCTAssertEqual(to.id, at("b"), "where he is now, not where he left it another day")
        XCTAssertEqual(to.place.rows.first?.top, 50, "as far under the bar as it stands")
    }

    func testReadElsewhereMeanwhileItGoesOnToTheNext() async throws {
        let page = OrgLightPage()
        try await reading(page)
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

    /// Keys that are all in sight need no way to them, whatever the list was said to show.
    func testThePageIsAsTallAsWhatTheBarsLeaveIt() async throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 0), card = OrgCardWindow.Visit(), reply = OrgCardWindow.Visit()
        page.window = window
        page.measured(head: 43, strip: 52)
        page.draws([try self.card("a")], rows: [], keeps: true)
        stands(window, "a", view: card, 0...440)
        stands(window, at("a"), card: "a", view: reply, 60...420)
        page.laid(at("a"), .keys, CGRect(x: 0, y: 370, width: 300, height: 50))
        // The bars taken off twice, as a wrong read of the list has it.
        page.scrolled(0...148)
        await told { page.look.present == self.at("a") }
        XCTAssertEqual(page.look.height, 511)
        XCTAssertEqual(page.look.key, .none)
        XCTAssertEqual(page.look.strip, 0)
        // Its keys below the floating key's edge (511 less 52): the way to them.
        scroll.contentSize.height = 9001
        stands(window, at("a"), card: "a", view: reply, 60...520)
        page.laid(at("a"), .keys, CGRect(x: 0, y: 470, width: 300, height: 50))
        await told { page.look.key == .go(.acknowledge) }
    }

    /// The heading is the card's under the bar as the list has them now: after a jump past the long card above it, and once
    /// that card is gone.
    func testTheHeadingIsTheCardUnderTheBar() async throws {
        let page = OrgLightPage(), (window, scroll) = list(at: 2000), b = OrgCardWindow.Visit()
        var a: OrgCardWindow.Visit? = OrgCardWindow.Visit()
        page.window = window
        page.measured(head: 43, strip: 52)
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

    /// Next takes him to the reply that waits, its start under the heading: also one that is in sight below already, and back
    /// up to one above.
    func testNextTakesHimToWhatWaitsBelowInSightAndAbove() async throws {
        let page = OrgLightPage(), feed = OrgThreadFeedHold(), (window, scroll) = list(at: 0), host = UIWindow(frame: scroll.frame)
        host.addSubview(scroll)
        let views = (0..<4).map { _ in OrgCardWindow.Visit() }
        page.window = window
        page.feed = feed
        page.measured(head: 43, strip: 52)
        page.draws([try card("a", waits: false), try card("b")], rows: [], keeps: true)
        stands(window, "a", view: views[0], 0...200)
        stands(window, at("a"), card: "a", view: views[1], 50...190)
        stands(window, "b", view: views[2], 212...400)
        stands(window, at("b"), card: "b", view: views[3], 262...390)
        page.pressed(at("a"))
        await told { page.look.key == .next }
        page.next()
        await told { page.look.arrived == self.at("b") }
        XCTAssertEqual(scroll.contentOffset.y + 173, 262 - 43 - OrgLight.View.gap, accuracy: 1)
        XCTAssertEqual(page.look.present, at("b"))
        // He handled it, and the one before it asks again.
        page.draws([try card("a"), try card("b", waits: false)], rows: [], keeps: true)
        await told { page.look.key == .next }
        page.next()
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
        page.measured(head: 43, strip: 52)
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

    /// The view that leaves with a card's old group takes nothing from the one that draws it now.
    func testAViewThatLeavesTakesOnlyItsOwnPlace() async throws {
        let page = OrgLightPage(), old = OrgCardWindow.Visit(), new = OrgCardWindow.Visit()
        page.draws([try card("a")], rows: [], keeps: true)
        page.laid(at("a"), .box, CGRect(x: 0, y: 0, width: 300, height: 900), by: old)
        page.laid(at("a"), .box, CGRect(x: 0, y: 0, width: 300, height: 900), by: new)
        page.laid(at("a"), .box, nil, by: old)
        page.scrolled(0...600)
        await told { page.look.key == .go(.acknowledge) }
        page.laid(at("a"), .box, nil, by: new)
        // No reply is in front of him now, and one waits: the key takes him to it.
        await told { page.look.present == nil && page.look.key == .next }
    }

    // MARK: The writing sheet

    func testAFinishedSendClosesItsOwnSheetAlone() {
        let page = OrgLightPage()
        let one = OrgLightWriting(what: .reply, card: "a", box: "m", title: "One", draftKey: "one"), other = OrgLightWriting(what: .reply, card: "b", box: "m", title: "Other", draftKey: "other")
        page.look.writing = other
        page.closes(one)
        XCTAssertEqual(page.look.writing, other)
        page.refused(one)
        XCTAssertEqual(page.look.unsent, ["one"], "its sheet is gone: its key says it")
        page.refused(other)
        XCTAssertEqual(page.look.unsent, ["one"], "an open sheet says it itself")
        page.sends(one)
        XCTAssertTrue(page.look.unsent.isEmpty)
        page.closes(other)
        XCTAssertNil(page.look.writing)
        XCTAssertEqual([true, false].map(OrgLight.draftWord), ["Not sent", "Draft"])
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
