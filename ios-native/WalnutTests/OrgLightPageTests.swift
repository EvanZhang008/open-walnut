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
