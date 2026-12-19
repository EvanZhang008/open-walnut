import XCTest
@testable import Walnut

/// Every client of the server sends on one URLSession, so a page that opens reads over the
/// connection the app already holds (`WalnutAPI.sharedSession`).
///
/// 2026-12-19, build 303 on the owner's phone: each `WalnutAPI()` built its own session, so the
/// first transcript read of a session page waited 0.55 s for a new TCP and TLS connection while
/// reads on an older client answered in 40 ms. The source guard beside this one is
/// tests/ios/url-session-reuse-guard.test.ts.
final class WalnutAPISessionReuseTests: XCTestCase {
    func testEveryDefaultClientSharesOneSession() {
        let first = WalnutAPI()
        let second = WalnutAPI()
        XCTAssertTrue(first.urlSession === second.urlSession, "two clients dial the server on two sessions")
        XCTAssertTrue(first.urlSession === WalnutAPI.sharedSession)
    }

    func testTheSharedSessionKeepsRoomForLongCallsBesideAPagesReads() {
        let config = WalnutAPI.sharedSession.configuration
        XCTAssertEqual(config.httpMaximumConnectionsPerHost, WalnutAPI.maxConnectionsPerHost)
        XCTAssertEqual(config.timeoutIntervalForRequest, 30)
        XCTAssertFalse(config.waitsForConnectivity)
        XCTAssertNil(config.urlCache, "the shared session caches answers")
    }

    func testATestClientWithItsOwnProtocolGetsItsOwnSession() {
        final class Probe: URLProtocol {}
        let probe = WalnutAPI(protocolClasses: [Probe.self])
        XCTAssertFalse(probe.urlSession === WalnutAPI.sharedSession)
        XCTAssertTrue(probe.urlSession.configuration.protocolClasses?.contains { $0 == Probe.self } ?? false)
    }

}
