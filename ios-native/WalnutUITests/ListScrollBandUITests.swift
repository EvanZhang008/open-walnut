import XCTest

/// `distanceIntoBand` (ListScroll.swift) on its own, with no app: every frame, whatever its
/// height, has a place in the band at least two margins wide, and the move it asks for lands
/// there. A narrower place is hunted by closed-loop drags until their tries run out (2026-12-10,
/// CI run 48631487794: a card 10 pt shorter than its band).
final class ListScrollBandUITests: XCTestCase {
    func testEveryHeightHasAPlaceTwoMarginsWideThatItsMoveReaches() {
        // The band of a chat page clear of iOS 26's scroll-edge pockets, and a tall list's.
        for band: ClosedRange<CGFloat> in [175...662, 120...780] {
            for margin: CGFloat in [12, 16] {
                for height in stride(from: CGFloat(1), through: band.upperBound - band.lowerBound + 80, by: 1) {
                    let frame = { (top: CGFloat) in CGRect(x: 16, y: top, width: 370, height: height) }
                    let tops = stride(from: band.lowerBound - 60, through: band.upperBound + 20, by: 0.5)
                        .filter { distanceIntoBand(frame($0), band, margin: margin) == 0 }
                    guard let first = tops.first, let last = tops.last else {
                        XCTFail("height \(height) has no place in \(band) (margin \(margin))"); continue
                    }
                    XCTAssertGreaterThanOrEqual(last - first, 2 * margin,
                                                "height \(height) has a place \(last - first) pt wide in \(band) (margin \(margin))")
                    for top: CGFloat in [-250, band.lowerBound + 3, (band.lowerBound + band.upperBound) / 2, 1100] {
                        let move = distanceIntoBand(frame(top), band, margin: margin)
                        XCTAssertEqual(distanceIntoBand(frame(top + move), band, margin: margin), 0,
                                       "height \(height) from \(top): its move of \(move) does not land in place")
                    }
                }
            }
        }
    }
}
