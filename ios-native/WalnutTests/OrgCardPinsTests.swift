import XCTest
@testable import Walnut

/// Where the rows of a tall thread card stand while he scrolls through it (`OrgPins`).
final class OrgCardPinsTests: XCTestCase {
    private let visible: ClosedRange<CGFloat> = 100...700
    private let sizes = OrgPins.Sizes(card: 2000, head: 50, foot: 90)

    /// A row `y` down its card (or conversation), `height` tall, whose card starts at `top` on the screen.
    private func offset(_ place: OrgPins.Place, top: CGFloat, y: CGFloat, height: CGFloat) -> CGFloat {
        OrgPins.offset(place, frame: CGRect(x: 0, y: top + y, width: 360, height: height), within: CGRect(x: 0, y: y, width: 360, height: height),
                       visible: visible, sizes: sizes)
    }

    func testTheNameStandsAtTheListsTopWhileItsCardIsThere() {
        XCTAssertEqual(offset(.head, top: 300, y: 10, height: 50), 0, "in its own place in sight")
        XCTAssertEqual(offset(.head, top: -400, y: 10, height: 50), 490, "at the list's top")
        XCTAssertEqual(offset(.head, top: -5000, y: 10, height: 50), 2000 - 60 - 90 - OrgPins.words, "it leaves with its card, clear of the card's own keys")
    }

    func testTheCardsKeysStandAtTheListsBottomOnceSomeOfItIsInSight() {
        XCTAssertEqual(offset(.foot, top: -1300, y: 1900, height: 90), 0, "in its own place in sight")
        XCTAssertEqual(offset(.foot, top: 0, y: 1900, height: 90), -(1990 - 700), "at the list's bottom")
        XCTAssertEqual(offset(.foot, top: 690, y: 1900, height: 90), -(1900 - 50 - OrgPins.words), "never over the card's name")
    }

    func testTheCardsKeysStayInTheirPlaceWhileHeWritesUnderAConversation() {
        var s = sizes
        s.replying = ["tm-1"]
        let frame = CGRect(x: 0, y: 1900, width: 360, height: 90)
        XCTAssertEqual(OrgPins.offset(.foot, frame: frame, within: frame, visible: visible, sizes: s), 0)
        let row = CGRect(x: 0, y: 900, width: 360, height: 40)
        XCTAssertEqual(OrgPins.offset(.conversation, frame: row, within: row, visible: visible, sizes: s), -(940 - 700), "its last row takes their place")
    }

    func testAConversationsLastRowStandsOnTheCardsKeysUnderItsFirstWords() {
        XCTAssertEqual(offset(.conversation, top: 200, y: 300, height: 40), 0)
        XCTAssertEqual(offset(.conversation, top: 200, y: 900, height: 40), -(1140 - (610 - OrgPins.shade)), "on the card's own keys, clear of their ground")
        XCTAssertEqual(offset(.conversation, top: 600, y: 900, height: 40), -(900 - OrgPins.words), "its first words stay above it")
        XCTAssertEqual(offset(.conversation, top: 600, y: 40, height: 40), 0, "a short one is never moved")
    }
}
