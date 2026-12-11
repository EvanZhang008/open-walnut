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

    // The band changing under the frame: iOS 26's top scroll-edge pocket shows only once content
    // lies under the list's top edge, and the band loses its depth then (`scrollPockets`). No app
    // runs: the loop is `scrollList`'s, the list a model of one.

    /// The bands seen on the simulators (a navigation bar ending at 116, the box or tab bar from
    /// 500 to 900) and the pocket's depth seen there (116 to 174.8).
    private let nav: CGFloat = 116
    private let pocket: CGFloat = 58.8

    /// The first row of a list: its top at `top0` with the list at its top, where no pocket shows;
    /// anywhere above, content lies under the edge and the pocket shows.
    func testTheFirstRowSettlesWhetherOrNotThePocketShows() {
        var stuck: [String] = []
        for bottom in stride(from: CGFloat(500), through: 900, by: 50) {
            let top0 = nav + 46
            for height in stride(from: CGFloat(20), through: 1000, by: 3) {
                for start in stride(from: CGFloat(-1500), through: top0, by: 37) {
                    var y = start
                    var settled = false
                    for _ in 0..<30 {
                        let lo = y < top0 - 0.5 ? nav + pocket : nav
                        let d = distanceIntoBand(CGRect(x: 16, y: y, width: 370, height: height), lo...bottom)
                        if d == 0 { settled = true; break }
                        y = min(top0, y + d)
                    }
                    if !settled { stuck.append("band to \(bottom), height \(height), from \(start)") }
                }
            }
        }
        XCTAssertEqual(stuck.count, 0, "rows that never settle: \(stuck.prefix(5))")
    }

    /// A row in the middle of a list (the pocket shows wherever it is) and the last row (the list
    /// ends with its bottom at `end`) settle too, and one at least `topPocketDepth` shorter than the
    /// band settles whole in it (a rule that settles anything by reading 0 fails here).
    func testAMiddleRowAndTheLastRowSettleWholeWhenTheyFit() {
        var stuck: [String] = [], cut: [String] = []
        for bottom in stride(from: CGFloat(500), through: 900, by: 50) {
            let band = (nav + pocket)...bottom
            let whole = { (y: CGFloat, h: CGFloat) in y >= band.lowerBound - 1 && y + h <= band.upperBound + 1 }
            let fits = { (h: CGFloat) in h <= band.upperBound - band.lowerBound - topPocketDepth }
            let end = bottom - 10
            for height in stride(from: CGFloat(20), through: 1000, by: 3) {
                for start in stride(from: CGFloat(-1500), through: 1500, by: 37) {
                    var middle = start, last = max(start, end - height)
                    var settledMiddle = false, settledLast = false
                    for _ in 0..<30 where !(settledMiddle && settledLast) {
                        let dm = distanceIntoBand(CGRect(x: 16, y: middle, width: 370, height: height), band)
                        if dm == 0 { settledMiddle = true } else { middle += dm }
                        let dl = distanceIntoBand(CGRect(x: 16, y: last, width: 370, height: height), band)
                        if dl == 0 { settledLast = true } else { last = max(end - height, last + dl) }
                    }
                    if !settledMiddle { stuck.append("middle: band to \(bottom), height \(height), from \(start)") }
                    if !settledLast { stuck.append("last: band to \(bottom), height \(height), from \(start)") }
                    if fits(height), settledMiddle, !whole(middle, height) { cut.append("middle: band to \(bottom), height \(height), at \(middle)") }
                    if fits(height), settledLast, !whole(last, height) { cut.append("last: band to \(bottom), height \(height), at \(last)") }
                }
            }
        }
        XCTAssertEqual(stuck.count, 0, "rows that never settle: \(stuck.prefix(5))")
        XCTAssertEqual(cut.count, 0, "rows that fit and settle cut: \(cut.prefix(5))")
    }

    /// The model catches the class: under the rule before `topPocketDepth` (two margins to land in,
    /// tall only at the band's whole height) a first row of 520 pt never settles.
    func testTheOldRuleIsCaughtHere() {
        func old(_ frame: CGRect, _ band: ClosedRange<CGFloat>, margin: CGFloat = 16) -> CGFloat {
            let lo = band.lowerBound, hi = band.upperBound
            if frame.height >= hi - lo {
                return frame.minY >= lo && frame.minY <= (lo + hi) / 2 ? 0 : lo + margin - frame.minY
            }
            let slack = max(1, margin - (hi - lo - frame.height) / 2)
            if frame.minY >= lo - slack && frame.maxY <= hi + slack { return 0 }
            let room = min(margin, (hi - lo - frame.height) / 2)
            let top = frame.minY < lo ? lo + room : hi - room - frame.height
            return top - frame.minY
        }
        let top0 = nav + 46, bottom: CGFloat = 662
        var y: CGFloat = -958
        var settled = false
        for _ in 0..<30 {
            let lo = y < top0 - 0.5 ? nav + pocket : nav
            let d = old(CGRect(x: 16, y: y, width: 370, height: 520), lo...bottom)
            if d == 0 { settled = true; break }
            y = min(top0, y + d)
        }
        XCTAssertFalse(settled, "the model no longer shows the CI failure")
    }
}
