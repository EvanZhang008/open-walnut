import XCTest
@testable import Walnut

/// Every group folds (2026-12-06): Needs you and To review open at first, every other one folded,
/// his taps kept, a visit's reveal opening one without touching his choice.
final class OrgThreadGroupFoldsTests: XCTestCase {
    private typealias G = OrgThreadGroupFolds

    func testNeedsYouAndToReviewStartOpenEveryOtherGroupFolded() {
        let none = G.Kept()
        XCTAssertTrue(G.isOpen(G.needs, kept: none, visit: []))
        XCTAssertTrue(G.isOpen(G.read, kept: none, visit: []))
        for id in [G.watching, G.triage] + OrgThreadRevealModel.Fold.allCases.map(\.rawValue) {
            XCTAssertFalse(G.isOpen(id, kept: none, visit: []), "\(id) starts open")
        }
    }

    /// The switch off: the page as before, those four always open, the folds folded until opened.
    func testOffKeepsThePageAsBefore() {
        let folded = G.Kept(closed: [G.needs, G.read, G.triage, G.watching])
        for id in [G.needs, G.read, G.watching, G.triage] { XCTAssertTrue(G.isOpen(id, kept: folded, visit: [], on: false), id) }
        XCTAssertFalse(G.isOpen("working", kept: G.Kept(), visit: [], on: false))
        XCTAssertTrue(G.isOpen("working", kept: G.Kept(opened: ["working"]), visit: [], on: false))
    }

    func testHisTapIsKeptAndAVisitOpensWithoutChangingIt() {
        var k = G.set(G.read, open: false, kept: G.Kept())
        XCTAssertFalse(G.isOpen(G.read, kept: k, visit: []))
        k = G.set(G.triage, open: true, kept: k)
        XCTAssertTrue(G.isOpen(G.triage, kept: k, visit: []))
        XCTAssertEqual(k, G.Kept(opened: [G.triage], closed: [G.read]))
        // A reveal opens a folded group for the visit; his kept choice stays as it was.
        XCTAssertTrue(G.isOpen(G.read, kept: k, visit: [G.read]))
        k = G.set(G.read, open: true, kept: k)
        XCTAssertEqual(k, G.Kept(opened: [G.triage, G.read], closed: []))
    }

    /// One group for him: a fold he kept on only one of the two it was made of hides nothing new; his
    /// tap on the one speaks for both.
    func testTheOneGroupIsFoldedOnlyWhenHeFoldedBothOfItsOldTwo() {
        for one in [G.needs, G.read] { XCTAssertTrue(G.isOpen(G.needs, kept: G.Kept(closed: [one]), visit: [], oneForHim: true), one) }
        XCTAssertFalse(G.isOpen(G.needs, kept: G.Kept(closed: [G.needs, G.read]), visit: [], oneForHim: true))
        let folded = G.set(G.needs, open: false, kept: G.Kept(opened: [G.read]), oneForHim: true)
        XCTAssertFalse(G.isOpen(G.needs, kept: folded, visit: [], oneForHim: true))
        XCTAssertTrue(G.isOpen(G.needs, kept: G.set(G.needs, open: true, kept: folded, oneForHim: true), visit: [], oneForHim: true))
    }

    func testNewsIsAnAnswerOrASummaryHeHasNotRead() throws {
        let unread = try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"th-1","title":"Seedling light","state":"answered","createdAt":"2026-12-04T09:00:00.000Z","updatedAt":"2026-12-04T09:01:00.000Z",
         "messages":[{"id":"tm-1","at":"2026-12-04T09:00:00.000Z","text":"More light?","via":"chat",
                      "answer":{"text":"A grow lamp.","at":"2026-12-04T09:01:00.000Z"}}]}
        """.utf8))
        XCTAssertTrue(G.hasNews(unread, shared: [], replyIsCard: true))
        var read = unread
        read.messages[0].readAt = "2026-12-04T09:02:00.000Z"
        XCTAssertFalse(G.hasNews(read, shared: [], replyIsCard: true))
        // One reply shared with another thread reads only in the whole conversation: no news here.
        XCTAssertFalse(G.hasNews(unread, shared: ["tm-1"], replyIsCard: true))
        // A card the server does not show him is no news, its unread answer too.
        var hidden = unread
        hidden.shown = false
        XCTAssertFalse(G.hasNews(hidden, shared: [], replyIsCard: true))
    }
}
