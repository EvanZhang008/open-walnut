import XCTest
@testable import Walnut

/// A send names the recordings its box was dictated in, the same ones on every try, and no other box's.
final class DictatedTakesTests: XCTestCase {
    func testASendClaimsItsBoxOnceAndARetryNamesTheSameTakes() {
        let box = "session:\(UUID().uuidString)", other = "session:\(UUID().uuidString)"
        let first = "qm-\(UUID().uuidString)", second = "qm-\(UUID().uuidString)"
        DictatedTakes.note("take-1", surface: box)
        DictatedTakes.note("take-2", surface: box)
        DictatedTakes.note("take-3", surface: other)
        XCTAssertNil(DictatedTakes.ids(for: first))
        DictatedTakes.claim(surface: box, message: first)
        XCTAssertEqual(DictatedTakes.ids(for: first), ["take-1", "take-2"])
        XCTAssertEqual(DictatedTakes.ids(for: first), ["take-1", "take-2"])
        DictatedTakes.claim(surface: box, message: second)
        XCTAssertNil(DictatedTakes.ids(for: second))
    }

    func testATakeTheServerForgotIsNotNamed() {
        let box = "session:\(UUID().uuidString)", message = "qm-\(UUID().uuidString)"
        DictatedTakes.note("take-old", surface: box, now: Date(timeIntervalSinceNow: -DictatedTakes.keepFor - 1))
        DictatedTakes.claim(surface: box, message: message)
        XCTAssertNil(DictatedTakes.ids(for: message))
        XCTAssertNil(DictatedTakes.ids(for: nil))
    }
}
