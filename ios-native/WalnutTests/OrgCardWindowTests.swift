import SwiftUI
import XCTest
@testable import Walnut

/// The Threads list builds only what is near his screen (`OrgCardWindow`), however long the list is:
/// the whole of a long one built at once is what made his phone stutter at every scroll (2026-12-23).
@MainActor
final class OrgCardWindowTests: XCTestCase {
    private var host: UIWindow!
    private var scroll: UIScrollView!
    private var cards: OrgCardWindow!
    private let height: CGFloat = 1000
    /// The views that draw the slots, by key: a slot is in the list as long as its view.
    private var views: [String: OrgCardWindow.Visit] = [:]

    private func slot(_ key: String, shows: some Equatable, card: String? = nil, held: Bool = false) -> OrgCardWindow.Slot {
        let view = views[key] ?? OrgCardWindow.Visit()
        views[key] = view
        return cards.slot(key, thread: card ?? key, shows: shows, card: card, view: view, held: held)
    }
    private func laidOut(_ slot: OrgCardWindow.Slot, _ key: String, y: CGFloat, height: CGFloat, shows: some Equatable) {
        cards.laidOut(slot, by: views[key]!, frame: CGRect(x: 0, y: y, width: 400, height: height), shows: shows)
    }

    override func setUp() async throws {
        host = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        scroll = UIScrollView(frame: host.bounds)
        host.addSubview(scroll)
        cards = OrgCardWindow()
        cards.scroll = scroll
    }

    /// `count` cards of `height` each, laid out one under the other, as the stack reports them.
    private func layOut(_ count: Int) -> [OrgCardWindow.Slot] {
        scroll.contentSize = CGSize(width: 400, height: CGFloat(count) * height)
        return (0..<count).map { i in
            let slot = slot("th-\(i)", shows: i)
            laidOut(slot, "th-\(i)", y: CGFloat(i) * height, height: height, shows: i)
            return slot
        }
    }

    private func built(_ slots: [OrgCardWindow.Slot]) -> [Int] { slots.indices.filter { slots[$0].blank == nil } }

    /// Runs the looks the list asks for until it has none left to make.
    private func settle(_ slots: [OrgCardWindow.Slot]) async throws {
        var last: [Int] = []
        for _ in 0..<400 {
            try await Task.sleep(for: .milliseconds(20))
            let now = built(slots)
            if now == last, !cards.isLooking { return }
            last = now
        }
        XCTFail("the list never came to rest: \(last.count) built")
    }

    func testALongListBuildsOnlyWhatIsNearTheScreen() async throws {
        let slots = layOut(120)
        try await settle(slots)
        // What he sees is under one card; `dropScreens` past it is six more, and never the 120.
        XCTAssertTrue(built(slots).contains(0))
        XCTAssertLessThanOrEqual(built(slots).count, 8)

        scroll.contentOffset.y = 60 * height
        cards.scrolled()
        XCTAssertTrue(built(slots).contains(60), "what he sees is built in the very look that sees it")
        try await settle(slots)
        XCTAssertLessThanOrEqual(built(slots).count, 14)
        XCTAssertTrue(Set(55...64).isSubset(of: built(slots)), "a scroll from rest meets what is there already: \(built(slots))")
        XCTAssertEqual(slots[0].blank, height, "a space keeps its card's height, so nothing he sees moves")
    }

    /// A card's head, and a place with nothing in it, are drawn wherever they stand. While each took its turn among what goes, the
    /// far cards stayed, and the list looked itself over for ever.
    func testWhatIsAlwaysDrawnNeverHoldsUpWhatGoes() async throws {
        let slots = layOut(40)
        var heads: [OrgCardWindow.Slot] = []
        for i in 0..<40 {
            let y = CGFloat(i) * height, empty = slot("th-\(i)\nempty", shows: 0, card: "th-\(i)")
            heads.append(slot("th-\(i)\nhead", shows: 0, card: "th-\(i)", held: true))
            laidOut(heads[i], "th-\(i)\nhead", y: y, height: 60, shows: 0)
            laidOut(empty, "th-\(i)\nempty", y: y + 60, height: 0, shows: 0)
        }
        try await settle(slots)
        XCTAssertEqual(built(slots), built(slots).filter { $0 < 10 }, "what is far stayed")
        XCTAssertTrue(heads.allSatisfy { $0.blank == nil }, "a head was taken away")
        try await Task.sleep(for: .milliseconds(60))
        XCTAssertFalse(cards.isLooking, "it looks for ever")
    }

    func testACardHeTouchedIsNeverTakenAway() async throws {
        let slots = layOut(60)
        try await settle(slots)
        cards.touch(at: height / 2)
        scroll.contentOffset.y = 50 * height
        cards.scrolled()
        try await settle(slots)
        XCTAssertTrue(built(slots).contains(0), "what he opened or wrote lives in the card's views")
        XCTAssertFalse(built(slots).contains(1))
    }

    /// Focus that came by a keyboard's Tab or by Voice Control: no touch says so.
    func testACardHeWritesInIsNeverTakenAwayHoweverTheFieldGotItsFocus() async throws {
        host.makeKeyAndVisible()
        let probe = OrgCardWindowProbe.Probe(cards: cards)
        scroll.addSubview(probe)
        let slots = layOut(60)
        try await settle(slots)
        let field = UITextView(frame: CGRect(x: 0, y: height + 300, width: 200, height: 40))
        scroll.addSubview(field)
        NotificationCenter.default.post(name: UITextView.textDidBeginEditingNotification, object: field)
        scroll.contentOffset.y = 50 * height
        cards.scrolled()
        try await settle(slots)
        XCTAssertFalse(built(slots).contains(0))
        XCTAssertTrue(built(slots).contains(1))
    }

    func testACardThatChangedWhileAwayIsMeasuredAgain() async throws {
        let slots = layOut(60)
        try await settle(slots)
        XCTAssertNotNil(slots[40].blank)
        cards.changed(slots[40])
        XCTAssertNil(slots[40].blank)
        laidOut(slots[40], "th-40", y: 40 * height, height: 1500, shows: -1)
        try await settle(slots)
        XCTAssertEqual(slots[40].blank, 1500)
    }

    /// His card goes off the screen and comes back: its conversations left with it, and each comes back
    /// as its space, or laid out when its words changed.
    func testAConversationComesBackAsItsSpaceAndOneWithNewWordsBuilt() async throws {
        let slots = layOut(60)
        let box = slot("th-0\nk", shows: "words", card: "th-0")
        laidOut(box, "th-0\nk", y: 10, height: 300, shows: "words")
        scroll.contentOffset.y = 50 * height
        cards.scrolled()
        try await settle(slots)
        XCTAssertNotNil(slots[0].blank)
        XCTAssertEqual(box.blank, 300)
        views["th-0\nk"] = nil
        XCTAssertEqual(slot("th-0\nk", shows: "words", card: "th-0").blank, 300)
        views["th-0\nk"] = nil
        XCTAssertNil(slot("th-0\nk", shows: "new words", card: "th-0").blank)
    }

    /// A card that goes to another group is drawn by a new view while its old one leaves: the old one
    /// says nothing of it any more, and it stays built (a card he saw went blank for good, review).
    func testACardThatChangesGroupStaysBuilt() async throws {
        let slots = layOut(20)
        try await settle(slots)
        let old = views["th-0"]!
        let new = OrgCardWindow.Visit()
        let moved = cards.slot("th-0", thread: "th-0", shows: 0, view: new)
        XCTAssertTrue(moved === slots[0])
        cards.laidOut(moved, by: new, frame: CGRect(x: 0, y: 2 * height, width: 400, height: height), shows: 0)
        cards.laidOut(moved, by: old, frame: CGRect(x: 0, y: 19 * height, width: 400, height: height), shows: 0)
        _ = cards.slot("th-0", thread: "th-0", shows: 0, view: old)
        scroll.contentOffset.y = 2 * height
        cards.scrolled()
        try await settle(slots)
        XCTAssertNil(moved.blank)
    }

    /// Until the page stands at the card it scrolls to, nothing above that card is built: its height
    /// would push the card away, and nothing holds the screen meanwhile.
    func testWhileThePageScrollsItselfOnlyWhatHeSeesIsBuilt() async throws {
        cards.opens = true
        var paging = true
        cards.isPaging = { paging }
        let slots = layOut(60)
        XCTAssertEqual(built(slots), Array(0..<OrgCardWindow.opensWith))
        scroll.contentOffset.y = 30 * height
        cards.scrolled()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(built(slots), [0, 1, 30])
        paging = false
        try await settle(slots)
        XCTAssertTrue(Set(27...33).isSubset(of: built(slots)), "\(built(slots))")
    }

    /// A card taller than the screen, opened in its middle: a conversation above takes its own height,
    /// and the list hears by how much, as the card itself stands where it was.
    func testAConversationAboveThatOutgrowsItsGuessIsTold() async throws {
        cards.opens = true
        var told: [CGFloat] = []
        cards.grewAbove = { _, by in told.append(by) }
        let slots = layOut(10)
        scroll.contentOffset.y = 5 * height + 100
        cards.scrolled()
        XCTAssertNil(slots[5].blank)
        let box = slot("th-5\nk", shows: 1, card: "th-5")
        XCTAssertEqual(box.blank, OrgCardWindow.boxGuess)
        laidOut(box, "th-5\nk", y: 5 * height - 170, height: OrgCardWindow.boxGuess, shows: 1)
        try await settle(slots)
        XCTAssertNil(box.blank)
        laidOut(box, "th-5\nk", y: 5 * height - 170, height: 700, shows: 1)
        XCTAssertEqual(told, [700 - OrgCardWindow.boxGuess])
    }

    /// A title comes to a conversation above what he reads: it is taller, and what he reads stays where it is.
    func testAMeasuredConversationAboveThatChangesItsHeightIsTold() async throws {
        var told: [CGFloat] = []
        cards.grewAbove = { _, by in told.append(by) }
        let slots = layOut(10)
        scroll.contentOffset.y = 5 * height + 100
        cards.scrolled()
        let above = slot("th-5\nk", shows: 1, card: "th-5"), seen = slot("th-5\nl", shows: 1, card: "th-5")
        XCTAssertNil(above.blank)
        laidOut(above, "th-5\nk", y: 5 * height - 200, height: 260, shows: 1)
        laidOut(seen, "th-5\nl", y: 5 * height + 60, height: 260, shows: 1)
        XCTAssertEqual(told, [])
        laidOut(above, "th-5\nk", y: 5 * height - 200, height: 300, shows: 2)
        laidOut(seen, "th-5\nl", y: 5 * height + 100, height: 280, shows: 2)
        XCTAssertEqual(told, [40], "the one he sees grows under his eyes")
        laidOut(above, "th-5\nk", y: 5 * height - 200, height: 260, shows: 3)
        XCTAssertEqual(told, [40, -40])
        _ = slots
    }

    /// Quick flings one after another: what he reaches in a moment is built before he is there.
    func testTheFasterHeScrollsTheFurtherAheadItBuilds() async throws {
        let slow = OrgCardWindow.reach(800, height: 800), fast = OrgCardWindow.reach(-9000, height: 800)
        XCTAssertEqual(slow.ahead, OrgCardWindow.movingScreens)
        XCTAssertEqual(fast.ahead, 4.5, accuracy: 0.01)
        XCTAssertEqual(fast.behind, OrgCardWindow.movingScreens)
        XCTAssertGreaterThan(fast.close, slow.close)
        XCTAssertLessThan(OrgCardWindow.reach(90000, height: 800).ahead, OrgCardWindow.dropScreens, "what it builds ahead is never what it takes away")

        let slots = layOut(120)
        try await settle(slots)
        var at = Date()
        for i in 0..<20 {
            try await Task.sleep(for: .milliseconds(16))
            let now = Date()
            // Rows above grew and the list's keeper moved the scroll with them: no speed of his.
            if i % 5 == 4 {
                scroll.contentOffset.y += 1600
                cards.shifted(by: 1600)
            }
            scroll.contentOffset.y += 9000 * now.timeIntervalSince(at)
            at = now
            cards.scrolled()
        }
        let sees = Int(scroll.contentOffset.y / height)
        XCTAssertNil(slots[sees + 3].blank, "on his way at 9000 points a second: \(built(slots)), he sees \(sees)")
    }

    /// A card that comes back where he looks has its conversations there with it, not a look later.
    func testACardThatComesBackWhereHeLooksIsNotEmpty() async throws {
        let slots = layOut(60)
        let boxes = (0..<4).map { slot("th-0\n\($0)", shows: $0, card: "th-0") }
        for (i, b) in boxes.enumerated() { laidOut(b, "th-0\n\(i)", y: CGFloat(i) * 250, height: 250, shows: i) }
        scroll.contentOffset.y = 40 * height
        cards.scrolled()
        try await settle(slots)
        XCTAssertNotNil(slots[0].blank)
        XCTAssertEqual(boxes.map(\.blank), Array(repeating: 250, count: 4))
        // Its views left with it, and the list above it grew meanwhile.
        for i in 0..<4 { views["th-0\n\(i)"] = nil }
        laidOut(slots[0], "th-0", y: 100, height: height, shows: 0)
        scroll.contentOffset.y = 0
        cards.scrolled()
        XCTAssertNil(slots[0].blank)
        XCTAssertEqual(boxes.prefix(3).map(\.blank), [nil, nil, nil], "what he sees of it came with it")
    }

    func testAPageThatOpensLaysOutItsFirstCardsAndGuessesTheRest() {
        cards.opens = true
        let slots = (0..<10).map { slot("th-\($0)", shows: $0) }
        XCTAssertEqual(built(slots), Array(0..<OrgCardWindow.opensWith))
        cards.opens = false
        XCTAssertNil(slot("th-new", shows: 0).blank, "one that comes later is laid out as it comes")
    }

    func testOneLookBuildsOnePieceUnlessHeIsAboutToSeeIt() {
        let near: [(key: String, away: CGFloat)] = [("a", 1.2), ("b", 0.8), ("c", 4)]
        XCTAssertEqual(OrgCardWindow.plan(blank: near, built: [], reach: OrgCardWindow.movingScreens).build, ["b"])
        let seen: [(key: String, away: CGFloat)] = [("a", 0), ("b", 0.1), ("c", 1)]
        XCTAssertEqual(Set(OrgCardWindow.plan(blank: seen, built: [], reach: OrgCardWindow.movingScreens).build), ["a", "b"])
        let far: [(key: String, away: CGFloat)] = [("a", 8), ("b", 9), ("c", 10), ("d", 6)]
        let drop = OrgCardWindow.plan(blank: [], built: far, reach: OrgCardWindow.stillScreens)
        XCTAssertEqual(drop.drop, ["c", "b"])
        XCTAssertTrue(drop.more)
    }

    /// A card a third of a point wider than the screen made the whole list that wide, and every card
    /// was laid out again each time it came or went.
    func testAWideCardNeverWidensTheList() {
        let host = UIHostingController(rootView: VStack(spacing: 0) {
            OrgOwnWidth { Color.clear.frame(width: 402.4, height: 50) }
        })
        XCTAssertEqual(host.sizeThatFits(in: CGSize(width: 402, height: 1000)).width, 402, accuracy: 0.01)
    }
}
