import XCTest
import SwiftUI
@testable import Walnut

/// `WalnutSegmentedPicker`'s band: a tap above or below the drawn switch picks the segment under it,
/// by its x across segments of even width; nothing off the switch's width.
final class WalnutSegmentedPickerTests: XCTestCase {
    func testABandTapPicksTheSegmentUnderIt() {
        XCTAssertEqual(WalnutSegmentedPicker<Int>.segment(atX: 1, width: 300, count: 3), 0)
        XCTAssertEqual(WalnutSegmentedPicker<Int>.segment(atX: 150, width: 300, count: 3), 1)
        XCTAssertEqual(WalnutSegmentedPicker<Int>.segment(atX: 300, width: 300, count: 3), 2)
        XCTAssertEqual(WalnutSegmentedPicker<Int>.segment(atX: 199, width: 300, count: 2), 1)
    }

    func testNothingOffTheSwitch() {
        XCTAssertNil(WalnutSegmentedPicker<Int>.segment(atX: -1, width: 300, count: 3))
        XCTAssertNil(WalnutSegmentedPicker<Int>.segment(atX: 301, width: 300, count: 3))
        XCTAssertNil(WalnutSegmentedPicker<Int>.segment(atX: 10, width: 0, count: 3))
        XCTAssertNil(WalnutSegmentedPicker<Int>.segment(atX: 10, width: 300, count: 0))
    }

    /// The band a switch drawn 31 pt tall (iOS 26) gets with open room: 6.5 pt up and down, none sideways.
    func testTheBandOfADrawnSwitch() {
        let r = WalnutTouchTarget.reach(for: CGSize(width: WalnutTouchTarget.minimum, height: 31))
        XCTAssertEqual(r.top, 6.5)
        XCTAssertEqual(r.bottom, 6.5)
        XCTAssertEqual(r.leading, 0)
        XCTAssertEqual(r.trailing, 0)
    }
}
