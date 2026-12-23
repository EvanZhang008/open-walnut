import XCTest
@testable import Walnut

/// A take whose backup the server confirmed is asked about once a day, not at every take he speaks
/// (2026-12-23: 503 recordings, 3,384 requests in six minutes on his phone).
final class VoiceArchiveChecksTests: XCTestCase {
    private var defaults: UserDefaults!
    /// Another for each test: what a launch heard is kept for as long as it runs.
    private let server = "https://\(UUID().uuidString.lowercased()).invalid"

    override func setUp() {
        defaults = UserDefaults(suiteName: "voice-archive-checks-tests")
        defaults.removePersistentDomain(forName: "voice-archive-checks-tests")
    }

    private func recording(_ id: String, at: Date, state: String? = "saved", words: String? = "hello", error: String? = nil,
                           origin: String? = nil) -> VoiceRecordingStore.Recording {
        VoiceRecordingStore.Recording(
            id: id, audioURL: URL(fileURLWithPath: "/dev/null"), createdAt: at, reason: "transcribed", bytes: 1,
            transcript: words, serverID: id, archiveOrigin: origin ?? server, archiveState: state, backupError: error)
    }

    func testAPassAfterAWholeOneAsksOnlyForWhatIsNotSettled() {
        let checks = VoiceArchiveChecks(server: server, defaults: defaults)
        let now = Date()
        let old = (0..<500).map { recording("old-\($0)", at: now.addingTimeInterval(-86_400 * 3)) }
        XCTAssertEqual(checks.due(old, cloud: server, now: now).recordings.count, 500, "the first pass goes over all of them")
        checks.passed(at: now)
        let later = now.addingTimeInterval(60)
        XCTAssertTrue(checks.due(old, cloud: server, now: later).recordings.isEmpty)
        let owed = [
            recording("not-saved", at: now, state: nil), recording("no-words", at: now, words: nil),
            recording("failed", at: now, error: "offline"), recording("elsewhere", at: now, origin: "http://10.0.0.1:3456"),
        ]
        XCTAssertEqual(Set(checks.due(old + owed, cloud: server, now: later).recordings.map(\.id)), ["not-saved", "no-words", "failed", "elsewhere"])
        XCTAssertEqual(checks.due(old, cloud: server, now: now.addingTimeInterval(VoiceArchiveChecks.every + 1)).recordings.count, 500, "and all of them again a day later")
    }

    func testAPassThatWasCutShortGoesOnFromThere() {
        let checks = VoiceArchiveChecks(server: server, defaults: defaults)
        let now = Date()
        let old = (0..<100).map { recording("old-\($0)", at: now.addingTimeInterval(-86_400 * 3)) }
        for r in old.prefix(60) { checks.confirmed(r.id, at: now) }
        let next = checks.due(old, cloud: server, now: now.addingTimeInterval(60))
        XCTAssertEqual(next.recordings.map(\.id), old.suffix(40).map(\.id))
        XCTAssertTrue(next.whole)
        XCTAssertEqual(checks.due(old, cloud: server, now: now.addingTimeInterval(VoiceArchiveChecks.every + 1)).recordings.count, 100)
    }

    /// One that can never be backed up is asked about alone, not with all the others again.
    func testOneThatFailsIsTheOnlyOneAskedAboutAgain() {
        let checks = VoiceArchiveChecks(server: server, defaults: defaults)
        let now = Date()
        checks.passed(at: now)
        let old = (0..<500).map { recording("old-\($0)", at: now.addingTimeInterval(-86_400 * 3), error: $0 == 7 ? "gone" : nil) }
        XCTAssertEqual(checks.due(old, cloud: server, now: now.addingTimeInterval(60)).recordings.map(\.id), ["old-7"])
    }

    func testANewTakeIsAskedAboutUntilTheServerHasItsWords() {
        let checks = VoiceArchiveChecks(server: server, defaults: defaults)
        let now = Date()
        checks.passed(at: now)
        let id = "new-\(UUID().uuidString)"
        let take = [recording(id, at: now.addingTimeInterval(5))]
        XCTAssertEqual(checks.due(take, cloud: server, now: now.addingTimeInterval(10)).recordings.count, 1)
        checks.confirmed(id)
        XCTAssertTrue(checks.due(take, cloud: server, now: now.addingTimeInterval(20)).recordings.isEmpty)
    }

    func testAnotherServerHasConfirmedNothing() {
        let now = Date()
        VoiceArchiveChecks(server: server, defaults: defaults).passed(at: now)
        let other = VoiceArchiveChecks(server: "https://other.invalid", defaults: defaults)
        XCTAssertTrue(other.due([recording("a", at: now)], cloud: nil, now: now.addingTimeInterval(5)).whole)
    }

    /// What a recording's file says already is not written again: a write syncs the disk twice.
    func testMarkingABackupThatIsMarkedWritesNothing() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = VoiceRecordingStore(baseDir: dir)
        try store.preserveOrThrow(id: "a", reason: "background")
        try store.markBackup(id: "a", serverID: "a", primarySaved: true, origin: server, storage: "primary")
        let file = store.sidecarURL(id: "a").path
        let before = try FileManager.default.attributesOfItem(atPath: file)[.systemFileNumber] as? Int
        try store.markBackup(id: "a", serverID: "a", primarySaved: true, origin: server, storage: "primary")
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: file)[.systemFileNumber] as? Int, before)
        try store.markBackup(id: "a", serverID: "b", primarySaved: true, origin: server, storage: "primary")
        XCTAssertNotEqual(try FileManager.default.attributesOfItem(atPath: file)[.systemFileNumber] as? Int, before)
    }
}
