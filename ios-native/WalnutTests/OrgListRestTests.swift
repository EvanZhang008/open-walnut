import SwiftUI
import XCTest
@testable import Walnut

/// The Threads list is worked out while nothing moves it, whatever asks (`OrgListRest`).
@MainActor
final class OrgListRestTests: XCTestCase {
    private final class Finger { var down = false }

    private var finger = Finger()
    private var made = 0
    private var asked = 0
    private lazy var rest = OrgListRest(moving: { [finger] in finger.down })

    /// Which working out of the list the page draws.
    private func draw(keeps: Bool = true) -> Int {
        rest.list(keeps: keeps, again: { [unowned self] in asked += 1 }) {
            made += 1
            return Text(verbatim: "list")
        }.content.draw
    }

    private func until(_ ok: () -> Bool) async -> Bool {
        for _ in 0..<100 where !ok() { try? await Task.sleep(for: .milliseconds(20)) }
        return ok()
    }

    /// Any number of reasons to draw while it moves: the list he has stays, and it is asked for once at rest.
    func testAMovingListIsKeptAndDrawnOnceAtRest() async {
        _ = draw()
        rest.stands = true
        finger.down = true
        for _ in 0..<5 { XCTAssertEqual(draw(), 1) }
        XCTAssertEqual(made, 1, "worked out again under his finger")
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(asked, 0)
        finger.down = false
        guard await until({ asked > 0 }) else { return XCTFail("what waited was never drawn") }
        XCTAssertEqual(draw(), 2)
        try? await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(asked, 1)
    }

    func testHisPressShowsWhileItMoves() {
        _ = draw()
        rest.stands = true
        finger.down = true
        _ = draw()
        OrgHisScroll.pressed()
        XCTAssertEqual(draw(), 2)
        XCTAssertEqual(draw(), 2, "one press is one draw")
    }

    /// A list still being laid out, or hidden until it shows what was asked for, goes on with it.
    func testAListThatDoesNotStandYetIsNeverKept() {
        _ = draw()
        finger.down = true
        _ = draw()
        XCTAssertEqual(made, 2)
    }

    /// A push tapped while the list still glides: its card is brought into view at once.
    func testACardHeAskedForWaitsForNothing() {
        _ = draw()
        rest.stands = true
        finger.down = true
        XCTAssertEqual(draw(keeps: false), 2)
        XCTAssertEqual(draw(keeps: false), 3)
        XCTAssertEqual(draw(), 3, "shown, the list is kept again")
    }

    func testOffTheScreenNothingIsKept() {
        _ = draw()
        rest.stands = true
        rest.shown(false)
        finger.down = true
        _ = draw()
        XCTAssertEqual(made, 2)
    }
}
