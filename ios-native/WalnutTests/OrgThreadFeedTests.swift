import XCTest
@testable import Walnut

/// The order of a Threads list, and how it never jumps (web orderedForHim, kept-order.ts,
/// useFeedHold.ts): each group newest first by the server's `changedAt`, a visit keeps the order it
/// drew but for a card with new content, and a card entering where it would push what he sees waits
/// behind one dot.
@MainActor
final class OrgThreadFeedTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func thread(_ id: String, updated: String, changed: String?, state: String = "answered") throws -> OrgThread {
        let e = changed.map { #","changedAt":"\#($0)""# } ?? ""
        return try JSONDecoder().decode(OrgThread.self, from: Data("""
        {"id":"\(id)","title":"Card \(id)","state":"\(state)","createdAt":"2026-12-01T09:00:00.000Z","updatedAt":"\(updated)","shown":true,"counted":true\(e),
         "messages":[{"id":"tm-\(id.dropFirst(3))aa","at":"2026-12-01T09:00:00.000Z","text":"How long?","via":"chat","answer":{"text":"Ten.","at":"2026-12-01T09:01:00.000Z"}}]}
        """.utf8))
    }

    func testEveryGroupIsNewestFirstByItsNewContentNeverByAnotherChange() throws {
        let old = try thread("th-aaaaa1", updated: "2026-12-09T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let mid = try thread("th-aaaaa2", updated: "2026-12-05T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z")
        let same = try thread("th-aaaaa0", updated: "2026-12-08T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z")
        let new = try thread("th-aaaaa3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        XCTAssertEqual(OrgThreadModel.sections([old, mid, same, new], now: now).open.map(\.id), ["th-aaaaa3", "th-aaaaa2", "th-aaaaa0", "th-aaaaa1"],
                       "his Acknowledge or a rename (updatedAt) moves none; cards of one time stay as the server sent them")
        // An older server names no time: the card's newest words (2026-12-01), never its last write.
        let older = try thread("th-aaaaa4", updated: "2026-12-09T09:00:00.000Z", changed: nil)
        XCTAssertEqual(OrgThreadModel.sections([older, mid], now: now).open.map(\.id), ["th-aaaaa2", "th-aaaaa4"])
    }

    /// Two cards, the second's new words, and a card of its own, older than those words.
    private func three() throws -> (a: OrgThread, b: OrgThread, again: OrgThread, new: OrgThread) {
        (try thread("th-ccccc1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z"),
         try thread("th-ccccc2", updated: "2026-12-03T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z"),
         try thread("th-ccccc2", updated: "2026-12-06T09:00:00.000Z", changed: "2026-12-06T09:00:00.000Z"),
         try thread("th-ccccc3", updated: "2026-12-05T09:00:00.000Z", changed: "2026-12-05T09:00:00.000Z"))
    }

    func testNewContentOnACardHeSeesNeverMovesIt() throws {
        let c = try three()
        let hold = OrgThreadFeedHold()
        XCTAssertEqual(arrange(hold, [("read", [c.a, c.b])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"])
        laidOut(hold)
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.a])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"], "he may be typing in it")
        XCTAssertTrue(hold.waiting.isEmpty)
        // A new card is placed by the ones that stand where the order has them: over the first, not under the one that stayed.
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.new, c.a])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"])
        XCTAssertNotNil(hold.dot(before: "th-ccccc1"))
        // Out of his sight, above the view: it goes to the top.
        _ = hold.scrolled(offset: 300, view: 300...900)
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.new, c.a])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc3", "th-ccccc1"])
        XCTAssertEqual(arrange(hold, [("read", [c.a, c.new, c.again])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc3", "th-ccccc1"], "no new content: all stay")
    }

    func testNewContentOnACardOutOfHisSightEntersItsGroupAgainAndNeverPushesWhatHeSees() throws {
        let c = try three()
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [c.a, c.b])], open: ["read"])
        head(hold, "read", y: 0)
        card(hold, "th-ccccc1", y: 42)
        card(hold, "th-ccccc2", y: 900)
        _ = hold.scrolled(offset: 2, view: 2...600)
        // Its place is at the top, in view: it waits behind the dot, as a new card does, and so does the new one with it.
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.new, c.a])], open: ["read"])["read"], ["th-ccccc1"])
        XCTAssertEqual(hold.waiting.map(\.id), ["th-ccccc2", "th-ccccc3"])
        XCTAssertFalse(hold.returned(), "he never left")
        hold.left()
        XCTAssertTrue(hold.returned(), "back in the app: draw again")
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.new, c.a])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc3", "th-ccccc1"])
        XCTAssertTrue(hold.waiting.isEmpty)
    }

    /// A question stands at its card's top: come while he types further down, only the top dot tells him.
    func testANewQuestionAboveWhatHeSeesIsNamedByTheTopDot() throws {
        let was = try thread("th-ccccc1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        var asks = try thread("th-ccccc1", updated: "2026-12-05T09:00:00.000Z", changed: "2026-12-05T09:00:00.000Z", state: "needs")
        asks.ask = "Which one?"
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("needs", [was])], open: ["needs"])
        head(hold, "needs", y: 0)
        card(hold, "th-ccccc1", y: 42, height: 1200)
        _ = hold.scrolled(offset: 500, view: 500...900)
        _ = arrange(hold, [("needs", [was])], open: ["needs"])
        XCTAssertNil(hold.topDot, "nothing new")
        _ = arrange(hold, [("needs", [asks])], open: ["needs"])
        XCTAssertEqual(hold.topDot, "th-ccccc1")
        XCTAssertEqual(hold.topDotLabel, "Go to new question")
        _ = arrange(hold, [("needs", [was])], open: ["needs"])
        XCTAssertNil(hold.topDot, "answered lower in the card: nothing to go to")
        _ = arrange(hold, [("needs", [asks])], open: ["needs"])
        XCTAssertEqual(hold.topDot, "th-ccccc1", "asked again")
        _ = hold.scrolled(offset: 20, view: 20...420)
        XCTAssertNil(hold.topDot, "he sees it")
        _ = hold.scrolled(offset: 500, view: 500...900)
        _ = arrange(hold, [("needs", [asks])], open: ["needs"])
        XCTAssertNil(hold.topDot, "the same question again is no news")
        // Its top in view: he sees it come.
        let other = OrgThreadFeedHold()
        _ = arrange(other, [("needs", [was])], open: ["needs"])
        card(other, "th-ccccc1", y: 42, height: 300)
        _ = other.scrolled(offset: 2, view: 2...600)
        _ = arrange(other, [("needs", [asks])], open: ["needs"])
        XCTAssertNil(other.topDot)
        // His field held the screen as the question came in over it: only then is it above (2026-12-26, no dot at all).
        XCTAssertTrue(other.scrolled(offset: 200, view: 200...800), "the list draws the dot")
        XCTAssertEqual(other.topDot, "th-ccccc1")
        XCTAssertEqual(other.topDotLabel, "Go to new question")
        // Seen, then pushed up by the keyboard of the field he goes into: no news.
        let typed = OrgThreadFeedHold(), field = UITextView()
        _ = arrange(typed, [("needs", [was])], open: ["needs"])
        card(typed, "th-ccccc1", y: 42, height: 300)
        _ = typed.scrolled(offset: 2, view: 2...600)
        _ = arrange(typed, [("needs", [asks])], open: ["needs"])
        typed.field = field
        XCTAssertFalse(typed.scrolled(offset: 200, view: 200...500))
        XCTAssertNil(typed.topDot)
    }

    func testTheTopDotSaysADecisionBeforeANewCard() throws {
        XCTAssertEqual([true, false].map(OrgThreadFeed.topDotWord), ["Decide", "New"])
        var asks = try thread("th-ccccc1", updated: "2026-12-05T09:00:00.000Z", changed: "2026-12-05T09:00:00.000Z", state: "needs")
        asks.ask = "Which one?"
        let hold = OrgThreadFeedHold(), seen = try thread("th-ccccc2", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let new = try thread("th-ccccc3", updated: "2026-12-06T09:00:00.000Z", changed: "2026-12-06T09:00:00.000Z")
        _ = arrange(hold, [("needs", [seen])], open: ["needs"])
        head(hold, "needs", y: 0)
        card(hold, "th-ccccc2", y: 42, height: 1200)
        _ = hold.scrolled(offset: 500, view: 500...900)
        _ = arrange(hold, [("needs", [seen])], open: ["needs"])
        _ = arrange(hold, [("needs", [new, seen])], open: ["needs"])
        XCTAssertEqual(hold.topDot, "th-ccccc3")
        XCTAssertEqual(hold.topDotWord, "New")
        _ = arrange(hold, [("needs", [new, asks, seen])], open: ["needs"])
        XCTAssertEqual(hold.topDot, "th-ccccc1", "the decision, though the other came first")
        XCTAssertEqual(hold.topDotWord, "Decide")
    }

    func testAThreadReadByItsIdKeepsTheTimeTheListReadGaveIt() throws {
        let row = try thread("th-aaaaa1", updated: "2026-12-05T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let whole = try thread("th-aaaaa1", updated: "2026-12-06T09:00:00.000Z", changed: nil)
        XCTAssertEqual(OrgThreadsStore.afterFound(whole, threads: [row]).first?.changedAt, "2026-12-04T09:00:00.000Z")
        XCTAssertEqual(OrgThreadsStore.replacing(whole, row).changedAt, "2026-12-04T09:00:00.000Z", "one it brings itself wins")
    }

    func testAVisitKeepsTheOrderItDrewAndANewCardGoesAfterTheNearestKeptOneBeforeIt() {
        struct C: Identifiable { let id: String }
        let list = ["n1", "a", "b", "n2", "c"].map(C.init)
        XCTAssertEqual(OrgThreadFeed.keptOrder(list, drawn: ["c", "b", "a"]).map(\.id), ["n1", "c", "b", "n2", "a"],
                       "kept cards in the drawn order; n2 right after b, the nearest kept card before it in the key's order")
        XCTAssertEqual(OrgThreadFeed.keptOrder(list, drawn: nil).map(\.id), list.map(\.id), "a fresh visit draws the server's order")
    }

    func testWhereAnEnteringCardLands() {
        let view: ClosedRange<CGFloat> = 100...700
        XCTAssertEqual(OrgThreadFeed.landing(y: 400, view: view, rowAbove: true, contentEnd: 900), .wait, "R1: in view, something below")
        XCTAssertEqual(OrgThreadFeed.landing(y: 400, view: view, rowAbove: true, contentEnd: 401), .now, "R2: in view, nothing below")
        XCTAssertEqual(OrgThreadFeed.landing(y: 90, view: view, rowAbove: true, contentEnd: 900), .above, "R3: above the view")
        XCTAssertEqual(OrgThreadFeed.landing(y: 400, view: view, rowAbove: false, contentEnd: 900), .above, "R3: before every row he sees")
        XCTAssertEqual(OrgThreadFeed.landing(y: 800, view: view, rowAbove: true, contentEnd: 900), .below, "R4: below the view")
        XCTAssertEqual(OrgThreadFeed.landing(y: nil, view: view, rowAbove: true, contentEnd: 900), .now, "nothing to measure")
    }

    func testAPlaceIsBetweenItsDrawnNeighboursAndOneDotServesItsWaitingCards() {
        let p = OrgThreadFeed.place(of: "n", in: ["a", "x", "n", "b"], drawn: ["a", "b"], section: "read")
        XCTAssertEqual(p, .init(section: "read", after: "a", before: "b"), "a card not drawn is no neighbour")
        let cards = ["a": CGRect(x: 0, y: 100, width: 300, height: 80), "b": CGRect(x: 0, y: 192, width: 300, height: 80)]
        XCTAssertEqual(OrgThreadFeed.placeY(p, cards: cards, start: nil), 186, "centred in the gap")
        XCTAssertEqual(OrgThreadFeed.placeY(.init(section: "read", after: nil, before: nil), cards: cards, start: 70), 70,
                       "no card around it: under its group's head")
        let dots = OrgThreadFeed.dots([("n", p), ("m", p), ("k", .init(section: "needs", after: nil, before: nil))])
        XCTAssertEqual(dots.map(\.ids), [["n", "m"], ["k"]])
        XCTAssertEqual(OrgThreadFeed.dotLabel(2), "Show new cards")
        XCTAssertEqual(OrgThreadFeed.dotLabel(1), "Show new card")
    }

    // MARK: - The hold

    /// One view per row key, as the list's views report (a key drawn twice has two).
    private var views: [String: UUID] = [:]
    private func by(_ key: String) -> UUID { views[key] ?? { let u = UUID(); views[key] = u; return u }() }
    private func card(_ hold: OrgThreadFeedHold, _ id: String, y: CGFloat, height: CGFloat = 100) {
        hold.laidOut(id, by: by(id), frame: CGRect(x: 0, y: y, width: 360, height: height))
    }
    private func head(_ hold: OrgThreadFeedHold, _ key: String, y: CGFloat) {
        let k = OrgThreadFeedHold.headKey(key)
        hold.laidOut(k, by: by(k), frame: CGRect(x: 0, y: y, width: 360, height: 30))
    }
    private func arrange(_ hold: OrgThreadFeedHold, _ lists: [(key: String, cards: [OrgThread])], open: Set<String>, live: Bool = true,
                         focus: String? = nil, order: [String]? = nil,
                         forHim: @escaping (OrgThread) -> Bool = { _ in true }) -> [String: [String]] {
        hold.arrange(lists, open: open, live: live, focus: focus, order: order, forHim: forHim).mapValues { $0.map(\.id) }
    }

    /// The hold, laid out as a phone draws two cards of To review in view with more below them.
    private func laidOut(_ hold: OrgThreadFeedHold, view: ClosedRange<CGFloat> = 2...600) {
        head(hold, "read", y: 0)
        card(hold, "th-ccccc1", y: 42)
        card(hold, "th-ccccc2", y: 154)
        head(hold, "working", y: 266)
        _ = hold.scrolled(offset: view.lowerBound, view: view)
    }

    func testANewCardWaitsBehindADotOnlyWhereItWouldPushWhatHeSees() throws {
        let one = try thread("th-ccccc1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let two = try thread("th-ccccc2", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z")
        let new = try thread("th-ccccc3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        // The first draw: nothing waits.
        XCTAssertEqual(arrange(hold, [("read", [one, two, new])], open: ["read"])["read"]?.count, 3)
        let fresh = OrgThreadFeedHold()
        _ = arrange(fresh, [("read", [one, two])], open: ["read"])
        laidOut(fresh)
        // R1: its place, under the last card, is in view and Working's head is below it.
        XCTAssertEqual(arrange(fresh, [("read", [one, two, new])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"], "the new card waits")
        XCTAssertEqual(fresh.waitingCount("read"), 1, "its head counts it")
        XCTAssertNotNil(fresh.dot(after: "th-ccccc2"), "one dot under the card before its place")
        // His tap lands it there.
        fresh.land(["th-ccccc3"])
        XCTAssertEqual(arrange(fresh, [("read", [one, two, new])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2", "th-ccccc3"])
        XCTAssertTrue(fresh.waiting.isEmpty)
    }

    /// A field he types in.
    private final class TypedField: UIView { override var isFirstResponder: Bool { true } }

    func testAtTheVeryTopTheListIsInItsTrueOrderWithNewCardsUnlessHeIsTyping() throws {
        XCTAssertTrue(OrgThreadFeed.showsNewAtTop(atTop: true, typing: false))
        XCTAssertFalse(OrgThreadFeed.showsNewAtTop(atTop: true, typing: true))
        XCTAssertFalse(OrgThreadFeed.showsNewAtTop(atTop: false, typing: false))
        let c = try three()
        let next = [(key: "read", cards: [c.again, c.new, c.a])]
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [c.a, c.b])], open: ["read"])
        laidOut(hold, view: 0...600)
        // Typing in a card: nothing he sees moves, the new card waits.
        let field = TypedField()
        hold.field = field
        XCTAssertEqual(arrange(hold, next, open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"])
        XCTAssertEqual(hold.waiting.map(\.id), ["th-ccccc3"])
        hold.left()
        XCTAssertFalse(hold.returned(), "typing: back in the app changes nothing")
        XCTAssertFalse(hold.scrolled(offset: 0, view: 0...600))
        XCTAssertFalse(hold.isDue)
        // Done typing: the true order, the new card in it, and no dot.
        hold.field = nil
        XCTAssertTrue(hold.scrolled(offset: 0, view: 0...600), "at the very top with a card waiting: draw again")
        XCTAssertEqual(arrange(hold, next, open: ["read"])["read"], ["th-ccccc2", "th-ccccc3", "th-ccccc1"])
        XCTAssertTrue(hold.waiting.isEmpty)
        XCTAssertNil(hold.topDot)
        XCTAssertFalse(hold.scrolled(offset: 0, view: 0...600), "in its true order: no draw again")
    }

    func testSpeakingIntoACardIsTypingInIt() throws {
        let c = try three()
        let next = [(key: "read", cards: [c.new, c.a, c.b])]
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [c.a, c.b])], open: ["read"])
        laidOut(hold, view: 0...600)
        let box = NSObject()
        var freed = 0
        let watch = hold.freed.sink { freed += 1 }
        defer { watch.cancel() }
        hold.dictates(box, true)
        XCTAssertEqual(arrange(hold, next, open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"])
        XCTAssertEqual(hold.waiting.map(\.id), ["th-ccccc3"], "it waits behind the dot while he speaks")
        XCTAssertFalse(hold.isDue)
        hold.dictates(box, false)
        hold.dictates(box, false)
        XCTAssertEqual(freed, 1)
        XCTAssertTrue(hold.isDue, "his words are in: it shows")
        XCTAssertEqual(arrange(hold, next, open: ["read"])["read"]?.first, "th-ccccc3")
    }

    func testTheFirstNewsAfterHisReturnIsDrawnInItsTrueOrderAndTheNextWaits() throws {
        let c = try three()
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [c.a, c.b])], open: ["read"])
        laidOut(hold)
        hold.left()
        XCTAssertFalse(hold.returned(), "nothing to draw yet: the read is on its way")
        XCTAssertEqual(arrange(hold, [("read", [c.a, c.b])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"])
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.a])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc1"], "what changed while he was away")
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.new, c.a])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc1"], "he reads again: the next waits")
        XCTAssertEqual(hold.waiting.map(\.id), ["th-ccccc3"])
    }

    func testBackAtTheVeryTopACardThatKeptItsPlaceTakesItsTrueOne() throws {
        let c = try three()
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [c.a, c.b])], open: ["read"])
        laidOut(hold)
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.a])], open: ["read"])["read"], ["th-ccccc1", "th-ccccc2"], "scrolled down: nothing moves")
        XCTAssertTrue(hold.waiting.isEmpty)
        XCTAssertTrue(hold.scrolled(offset: 0, view: 0...600), "back at the very top: draw again")
        XCTAssertEqual(arrange(hold, [("read", [c.again, c.a])], open: ["read"])["read"], ["th-ccccc2", "th-ccccc1"])
    }

    func testNothingWaitsOnADrawHeDoesNotSeeNorACardHeActedOn() throws {
        let one = try thread("th-ccccd1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let two = try thread("th-ccccd2", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z")
        let new = try thread("th-ccccd3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [one])], open: ["read"])
        head(hold, "read", y: 0)
        card(hold, "th-ccccd1", y: 42)
        head(hold, "working", y: 154)
        _ = hold.scrolled(offset: 2, view: 2...600)
        // The cards hidden (a reveal) or the phone's own copy before a read: no dot, and it is no first draw yet.
        XCTAssertEqual(arrange(hold, [("read", [one, two])], open: ["read"], live: false)["read"]?.count, 2)
        XCTAssertEqual(arrange(hold, [("read", [one, two])], open: ["read"])["read"]?.count, 2, "the first draw he sees: nothing waits")
        card(hold, "th-ccccd2", y: 154)
        head(hold, "working", y: 266)
        // He answered it a moment ago and it moved here: never behind a dot.
        hold.acted("th-ccccd3")
        XCTAssertEqual(arrange(hold, [("read", [one, two, new])], open: ["read"])["read"]?.count, 3)
        XCTAssertTrue(hold.waiting.isEmpty)
    }

    func testAVisitKeepsItsOrderWhateverTheServerSaysNext() throws {
        let a = try thread("th-cccce1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let b = try thread("th-cccce2", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-03T09:00:00.000Z")
        let n = try thread("th-cccce3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-01T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        XCTAssertEqual(arrange(hold, [("read", [a, b])], open: ["read"])["read"], ["th-cccce1", "th-cccce2"])
        // The next read keys them the other way round (a left and came back): the visit's order stays.
        XCTAssertEqual(arrange(hold, [("read", [b, a])], open: ["read"])["read"], ["th-cccce1", "th-cccce2"])
        // A card new to it keyed before both: first, as no kept card comes before it.
        XCTAssertEqual(arrange(hold, [("read", [n, b, a])], open: ["read"])["read"], ["th-cccce3", "th-cccce1", "th-cccce2"])
    }

    func testAWaitingPlaceThatLeavesTheViewLandsAndAFoldedGroupNeverHolds() throws {
        let one = try thread("th-ddddd1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let new = try thread("th-ddddd3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [one])], open: ["read"])
        head(hold, "read", y: 0)
        card(hold, "th-ddddd1", y: 42)
        head(hold, "working", y: 154)
        _ = hold.scrolled(offset: 2, view: 2...600)
        _ = arrange(hold, [("read", [one, new])], open: ["read"])
        XCTAssertEqual(hold.waiting.map(\.id), ["th-ddddd3"])
        // He scrolls on: its place goes above the view, so the list draws again and it lands.
        XCTAssertTrue(hold.scrolled(offset: 300, view: 300...900), "the place left the view: draw again")
        XCTAssertEqual(arrange(hold, [("read", [one, new])], open: ["read"])["read"]?.count, 2)
        // Folded: only its count changes, nothing waits.
        let folded = OrgThreadFeedHold()
        _ = arrange(folded, [("read", [one])], open: [])
        XCTAssertEqual(arrange(folded, [("read", [one, new])], open: [])["read"]?.count, 2)
        XCTAssertTrue(folded.waiting.isEmpty)
    }

    func testACardForHimLandingAboveTheViewIsMarkedUntilItWasInViewAndNoOtherIs() throws {
        let one = try thread("th-eeeee1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let needs = try thread("th-eeeee9", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-01T09:00:00.000Z")
        let below = try thread("th-eeeee5", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-05T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [one])], open: ["read"])
        head(hold, "read", y: 0)
        card(hold, "th-eeeee1", y: 42)
        // He reads further down: the section's start is above the view.
        _ = hold.scrolled(offset: 200, view: 200...800)
        XCTAssertEqual(arrange(hold, [("read", [needs, one])], open: ["read"]) { $0.id != "th-eeeee9" }["read"], ["th-eeeee9", "th-eeeee1"],
                       "R3: it lands at once")
        XCTAssertNil(hold.topDot, "a card not for him that landed above: no dot")
        let mine = OrgThreadFeedHold()
        _ = arrange(mine, [("read", [one])], open: ["read"])
        head(mine, "read", y: 0)
        card(mine, "th-eeeee1", y: 1000)
        _ = mine.scrolled(offset: 200, view: 200...800)
        XCTAssertEqual(arrange(mine, [("read", [one, below])], open: ["read"])["read"]?.count, 2, "R4: below the view, it lands")
        XCTAssertNil(mine.topDot, "below the view: no dot")
        card(mine, "th-eeeee1", y: 42)
        XCTAssertEqual(arrange(mine, [("read", [needs, one, below])], open: ["read"])["read"]?.first, "th-eeeee9")
        XCTAssertEqual(mine.topDot, "th-eeeee9", "a card for him above the view: the top dot names it")
        card(mine, "th-eeeee9", y: 42)
        card(mine, "th-eeeee1", y: 154)
        XCTAssertTrue(mine.scrolled(offset: 2, view: 2...600), "in view: the dot goes")
        XCTAssertNil(mine.topDot)
    }

    func testACardEnteringAGroupNotDrawnYetLandsAboveTheNextGroupAndIsMarked() throws {
        let one = try thread("th-abcde1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let needs = try thread("th-abcde9", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z", state: "needs")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("needs", []), ("read", [one])], open: ["needs", "read"])
        // To review's head is the first row he sees.
        head(hold, "read", y: 12)
        card(hold, "th-abcde1", y: 54)
        _ = hold.scrolled(offset: 0, view: 10...600)
        XCTAssertEqual(arrange(hold, [("needs", [needs]), ("read", [one])], open: ["needs", "read"])["needs"], ["th-abcde9"],
                       "R3: Needs you was empty, so it lands above what he sees")
        XCTAssertEqual(hold.topDot, "th-abcde9")
    }

    func testAnEmptyGroupBetweenRowsHeSeesHoldsItsCardBehindADotWhereItWillStart() throws {
        let need = try thread("th-abcdf1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z", state: "needs")
        let new = try thread("th-abcdf3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("needs", [need]), ("read", []), ("working", [])], open: ["needs", "read", "working"])
        head(hold, "needs", y: 0)
        card(hold, "th-abcdf1", y: 42)
        head(hold, "working", y: 160)
        _ = hold.scrolled(offset: 2, view: 2...600)
        XCTAssertEqual(arrange(hold, [("needs", [need]), ("read", [new]), ("working", [])], open: ["needs", "read", "working"])["read"], [],
                       "R1: To review had no row; its place is in view between Needs you and Working")
        XCTAssertNil(hold.dot(underHead: "read"), "no head of its own drawn")
        XCTAssertEqual(hold.layerDots.map(\.y), [156], "one dot just above the next head, where To review will start")
    }

    func testAHeadNoLongerDrawnIsNoRowAndAFrameIsDroppedOnlyByTheViewThatReportedIt() throws {
        let one = try thread("th-abcdg1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let needs = try thread("th-abcdg9", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z", state: "needs")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("needs", []), ("read", [one])], open: ["needs", "read"])
        // Needs you's head was drawn a moment ago (its last card left): gone with its view.
        let k = OrgThreadFeedHold.headKey("needs")
        head(hold, "needs", y: 12)
        hold.gone(k, by: by(k))
        head(hold, "read", y: 12)
        card(hold, "th-abcdg1", y: 54)
        head(hold, "working", y: 166)
        _ = hold.scrolled(offset: 0, view: 10...600)
        XCTAssertEqual(arrange(hold, [("needs", [needs]), ("read", [one])], open: ["needs", "read"])["needs"], ["th-abcdg9"],
                       "R3 at the top, never held under a head that is gone")
        // A card drawn twice (its grey box leaving, the card entering): the box going keeps the card's frame.
        hold.laidOut("th-abcdg1", by: UUID(), frame: CGRect(x: 0, y: 300, width: 360, height: 100))
        hold.gone("th-abcdg1", by: by("th-abcdg1"))
        head(hold, "working", y: 420)
        let new = try thread("th-abcdg3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        _ = arrange(hold, [("needs", [needs]), ("read", [one, new])], open: ["needs", "read"])
        XCTAssertNotNil(hold.dot(after: "th-abcdg1"), "the place under the card as it stands now")
    }

    func testASectionStartsAboveTheNextHeadDrawnWatchingIncluded() throws {
        let new = try thread("th-abcdi3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let need = try thread("th-abcdi1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z", state: "needs")
        let hold = OrgThreadFeedHold()
        let order = ["needs", "read", "watching", "working"]
        _ = arrange(hold, [("needs", [need]), ("read", []), ("working", [])], open: ["needs", "read", "working"], order: order)
        head(hold, "needs", y: 0)
        card(hold, "th-abcdi1", y: 42)
        head(hold, "watching", y: 160)
        head(hold, "working", y: 400)
        _ = hold.scrolled(offset: 2, view: 2...600)
        _ = arrange(hold, [("needs", [need]), ("read", [new]), ("working", [])], open: ["needs", "read", "working"], order: order)
        XCTAssertEqual(hold.layerDots.map(\.y), [156], "To review starts above Watching's head, not Working's")
    }

    func testACardOpenedFromElsewhereLandsFirst() throws {
        let one = try thread("th-fffff1", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-02T09:00:00.000Z")
        let new = try thread("th-fffff3", updated: "2026-12-04T09:00:00.000Z", changed: "2026-12-04T09:00:00.000Z")
        let hold = OrgThreadFeedHold()
        _ = arrange(hold, [("read", [one])], open: ["read"])
        head(hold, "read", y: 0)
        card(hold, "th-fffff1", y: 42)
        head(hold, "working", y: 154)
        _ = hold.scrolled(offset: 2, view: 2...600)
        XCTAssertEqual(arrange(hold, [("read", [one, new])], open: ["read"], focus: "th-fffff3")["read"]?.count, 2)
    }

    /// A thread the server sends as nothing for him now: it went on, or waits on something.
    private func elsewhere(_ id: String, _ at: String, _ state: String) throws -> OrgThread {
        var t = try thread(id, updated: at, changed: at, state: state)
        t.shown = false; t.counted = false
        return t
    }

    /// Until 2026-12-23 a card could vanish while a reply was being typed in it. The card he writes in
    /// stays in its group and place, whatever its thread became: it goes on, is put aside, is closed, or is gone.
    func testTheCardHeWritesInKeepsItsPlace() throws {
        let at = "2026-12-04T09:00:00.000Z", clock = WalnutTask.parseISO("2026-12-04T10:00:00.000Z")!
        func list(_ state: String?, closed: Bool = false) throws -> OrgThreadModel.Sections {
            var ts = [try thread("th-aaaaa1", updated: at, changed: "2026-12-04T09:00:00.000Z"), try thread("th-aaaaa3", updated: at, changed: "2026-12-02T09:00:00.000Z")]
            if let state {
                var t = state == "answered" ? try thread("th-aaaaa2", updated: at, changed: "2026-12-03T09:00:00.000Z") : try elsewhere("th-aaaaa2", "2026-12-03T09:00:00.000Z", state)
                if closed { t.closed = .init(how: "node", at: at, by: "node") }
                ts.append(t)
            }
            return OrgThreadModel.sections(ts, now: clock)
        }
        let before = try list("answered"), order = ["th-aaaaa1", "th-aaaaa2", "th-aaaaa3"]
        XCTAssertEqual(before.open.map(\.id), order)
        for (now, live) in [(try list("working"), "working"), (try list("pending"), "pending"), (try list("answered", closed: true), "answered"), (try list(nil), "answered")] {
            XCTAssertEqual(now.open.map(\.id), ["th-aaaaa1", "th-aaaaa3"], "the server has it elsewhere")
            let held = OrgThreadFeed.keep(["th-aaaaa2"], in: now, as: before, now: clock)
            XCTAssertEqual(held.open.map(\.id), order)
            XCTAssertEqual(held.open[1].state, live, "it is not drawn as it is now")
            XCTAssertNil(held.open[1].closed, "a closed card has no field to go on in")
            XCTAssertEqual(OrgThreadFeed.parts.flatMap { held[keyPath: $0] }.filter { $0.id == "th-aaaaa2" }.count, 1, "it is drawn twice")
            XCTAssertEqual(OrgThreadFeed.keep([], in: now, as: before, now: clock).open, now.open, "a card he does not write in goes where the server has it")
        }
    }

    /// Needs you and Done are one part of the sections drawn as two groups (the older flags): the card
    /// he writes in stays under the one it stood under.
    func testTheCardHeWritesInStaysUnderNeedsYouWhenItsDecisionBecomesAResult() throws {
        let at = "2026-12-04T09:00:00.000Z", clock = WalnutTask.parseISO("2026-12-04T10:00:00.000Z")!
        func list(_ state: String) throws -> OrgThreadModel.Sections { OrgThreadModel.sections([try thread("th-aaaaa1", updated: at, changed: at, state: state)], now: clock) }
        let before = try list("needs"), now = try list("answered")
        XCTAssertNotEqual(OrgThreadModel.head(of: "th-aaaaa1", in: before, now: clock), OrgThreadModel.head(of: "th-aaaaa1", in: now, now: clock), "kept, it would still be counted under Needs you")
        XCTAssertFalse(now.oneForHim)
        XCTAssertEqual(OrgThreadModel.openCards(.read, in: now, now: clock).count, 1, "the server has it under Done")
        var held = OrgThreadFeed.keep(["th-aaaaa1"], in: now, as: before, now: clock)
        for _ in 0..<2 {
            XCTAssertEqual(OrgThreadModel.openCards(.needs, in: held, now: clock).count, 1)
            XCTAssertTrue(OrgThreadModel.openCards(.read, in: held, now: clock).isEmpty)
            held = OrgThreadFeed.keep(["th-aaaaa1"], in: now, as: held, now: clock)
        }
    }

    /// Once he wrote in it a card stands for the visit: it does not leave as he puts the keyboard away. Back
    /// in the app, by his Snooze or his Clear all, it goes; and one he never wrote in goes at once.
    func testACardHeWroteInStandsUntilHePutsItAway() throws {
        let at = "2026-12-04T09:00:00.000Z"
        let before = OrgThreadModel.sections([try thread("th-aaaaa1", updated: at, changed: at)], now: now)
        let after = OrgThreadModel.sections([try elsewhere("th-aaaaa1", at, "working")], now: now)
        func feed(_ wrote: Bool) -> OrgThreadFeedHold {
            let feed = OrgThreadFeedHold()
            XCTAssertEqual(feed.keep(before, now: now).open.count, 1)
            if wrote { feed.writes(in: "th-aaaaa1", row: OrgThreadFeedHold.fieldKey("a")) }
            XCTAssertEqual(feed.keep(after, now: now).open.count, wrote ? 1 : 0)
            XCTAssertEqual(feed.keep(after, now: now).open.count, wrote ? 1 : 0, "the next read moved it")
            return feed
        }
        _ = feed(false)
        let back = feed(true)
        back.left()
        XCTAssertTrue(back.returned(), "the list does not draw again")
        XCTAssertEqual(back.keep(after, now: now).working.count, 1, "it still stands where he left it")
        let cleared = feed(true)
        cleared.letGo { $0 == "th-aaaaa1" }
        XCTAssertEqual(cleared.keep(after, now: now).working.count, 1, "he put it away and it stands")
        // He is in it as it is put away for another reason (a grey's time ran out): it stays under him.
        let speaking = feed(true), box = NSObject()
        speaking.dictates(box, true)
        speaking.letGo { _ in true }
        XCTAssertEqual(speaking.keep(after, now: now).open.count, 1, "his take was cut")
    }

    /// Walk of 2026-12-23: his Reopen sent the card off to a folded group, out of his sight.
    func testACardHeReopensStaysWhereItIs() throws {
        let at = "2026-12-04T09:00:00.000Z", clock = WalnutTask.parseISO("2026-12-04T10:00:00.000Z")!, feed = OrgThreadFeedHold()
        var t = try thread("th-aaaaa1", updated: at, changed: at)
        t.closed = .init(how: "human", at: at, by: "human")
        XCTAssertEqual(feed.keep(OrgThreadModel.sections([t], now: clock), now: clock).closed.count, 1)
        feed.stands(t.id)
        t.closed = nil
        let kept = feed.keep(OrgThreadModel.sections([t], now: clock), now: clock)
        XCTAssertEqual(kept.closed.map(\.id), [t.id], "it left as he reopened it")
        XCTAssertNil(kept.closed[0].closed, "it still reads closed")
        XCTAssertTrue(kept.open.isEmpty, "it is drawn twice")
    }
}
