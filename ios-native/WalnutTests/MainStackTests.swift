import XCTest
@testable import Walnut

/// What the log says of the main thread's stack is what was used (`MainStack`).
@MainActor
final class MainStackTests: XCTestCase {
    func testTheDeepestPointFollowsWhatWasUsed() throws {
        let used = 2 * 1024 * 1024
        let before = try XCTUnwrap(MainStack.usage())
        // A Debug build on a phone keeps iOS's 1 MB, which going this deep would overflow.
        try XCTSkipIf(before.size < 8_000_000, "the main thread has \(before.size / 1024) KB")
        XCTAssertGreaterThan(before.deepest, 0)
        Self.fill(kilobytes: used / 1024)
        let after = try XCTUnwrap(MainStack.usage())
        XCTAssertEqual(after.size, before.size)
        XCTAssertGreaterThanOrEqual(after.deepest, used)
        XCTAssertLessThanOrEqual(after.deepest, after.size)
    }

    /// Goes down the stack a few kilobytes a call.
    @inline(never)
    private static func fill(kilobytes: Int) {
        guard kilobytes > 0 else { return }
        withUnsafeTemporaryAllocation(byteCount: 1024, alignment: 16) { room in
            room.initializeMemory(as: UInt8.self, repeating: 1)
            fill(kilobytes: kilobytes - 1)
            XCTAssertEqual(room[0], 1)
        }
    }
}
