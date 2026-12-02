import XCTest
@testable import Walnut

/// A send the person may try again keeps one id until the server took it, on disk, so a retry
/// after a lost answer is the same send even after the page was left (2026-12-02).
final class SendAttemptIdsTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "SendAttemptIdsTests"

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private var minted = 0
    private func mint() -> String { minted += 1; return "qm-test-\(minted)" }

    func testTheSameWordsAgainAreTheSameSendUntilTaken() {
        let words = SendAttemptIds.fingerprint("Ship it")
        let first = SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint)
        // Retried: the page was left and opened again (nothing in memory), the same words.
        XCTAssertEqual(SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint), first)
        SendAttemptIds.taken("ask:a", id: first, defaults: defaults)
        XCTAssertNotEqual(SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint), first,
                          "once the server took it, the same words again are a new send")
    }

    func testOnlyTheTakenSendLeavesItsPlace() {
        let first = SendAttemptIds.id("ask:a", fingerprint: SendAttemptIds.fingerprint("Ship it"), defaults: defaults, mint: mint)
        // Other words on the same ask went out meanwhile and are still out.
        let other = SendAttemptIds.id("ask:a", fingerprint: SendAttemptIds.fingerprint("Hold it"), defaults: defaults, mint: mint)
        SendAttemptIds.taken("ask:a", id: first, defaults: defaults)
        XCTAssertEqual(SendAttemptIds.id("ask:a", fingerprint: SendAttemptIds.fingerprint("Hold it"), defaults: defaults, mint: mint), other,
                       "the first one's answer must not take the other's id")
    }

    /// An answer that settles the id for good spends it; no answer or a "not now" keeps it.
    func testARefusalForGoodSpendsTheIdAndNoAnswerKeepsIt() {
        let words = SendAttemptIds.fingerprint("Ship it")
        let first = SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint)
        SendAttemptIds.settle("ask:a", id: first, after: APIError.network(underlying: URLError(.timedOut)), defaults: defaults)
        SendAttemptIds.settle("ask:a", id: first, after: APIError.server(status: 503, code: "bridge_offline", message: "", serverHash: nil, serverContent: nil), defaults: defaults)
        SendAttemptIds.settle("ask:a", id: first, after: APIError.server(status: 502, code: "bad_gateway", message: "", serverHash: nil, serverContent: nil), defaults: defaults)
        XCTAssertEqual(SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint), first, "the server may have it: the retry is the same send")
        // 2026-12-02 review: a held send the companion let go after a day answers its id
        // "not sent" for good; the same words again must go as a new send, not be refused forever.
        SendAttemptIds.settle("ask:a", id: first, after: APIError.server(status: 409, code: "send_expired", message: "", serverHash: nil, serverContent: nil), defaults: defaults)
        XCTAssertNotEqual(SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, mint: mint), first)
    }

    func testOtherWordsOrPicturesAreANewSend() {
        let plain = SendAttemptIds.fingerprint("Ship it")
        let first = SendAttemptIds.id("ask:a", fingerprint: plain, defaults: defaults, mint: mint)
        XCTAssertNotEqual(SendAttemptIds.id("ask:a", fingerprint: SendAttemptIds.fingerprint("Hold it"), defaults: defaults, mint: mint), first)
        let picture = ImagePayload(data: "AAAA", mediaType: "image/jpeg")
        XCTAssertNotEqual(SendAttemptIds.fingerprint("Ship it", images: [picture]), plain, "a picture makes it another send")
        XCTAssertEqual(SendAttemptIds.fingerprint("Ship it", images: [picture]), SendAttemptIds.fingerprint("Ship it", images: [picture]),
                       "the same on every call (and every launch: no per-process hashing)")
        // Each place keeps its own.
        let other = SendAttemptIds.id("ask:b", fingerprint: plain, defaults: defaults, mint: mint)
        XCTAssertNotEqual(other, SendAttemptIds.id("ask:a", fingerprint: plain, defaults: defaults, mint: mint))
    }

    func testOldAttemptsAreForgottenAndTheStoreStaysSmall() {
        let words = SendAttemptIds.fingerprint("Ship it")
        let then = Date(timeIntervalSince1970: 1_000_000)
        let first = SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, now: then, mint: mint)
        let later = then.addingTimeInterval(SendAttemptIds.keepFor + 1)
        XCTAssertNotEqual(SendAttemptIds.id("ask:a", fingerprint: words, defaults: defaults, now: later, mint: mint), first)
        for n in 0..<(SendAttemptIds.maxKept + 10) {
            _ = SendAttemptIds.id("k\(n)", fingerprint: words, defaults: defaults, now: later.addingTimeInterval(Double(n)), mint: mint)
        }
        let data = try? XCTUnwrap(defaults.data(forKey: SendAttemptIds.storageKey))
        let kept = data.flatMap { try? JSONDecoder().decode([String: SendAttemptIds.Kept].self, from: $0) } ?? [:]
        XCTAssertEqual(kept.count, SendAttemptIds.maxKept)
        XCTAssertNotNil(kept["k\(SendAttemptIds.maxKept + 9)"], "the newest stay")
        XCTAssertNil(kept["k0"], "the oldest go first")
    }
}
