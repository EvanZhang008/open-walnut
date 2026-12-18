import Foundation

/// The rows a session page held when it was last left, kept on this device, so the next open
/// draws them at once instead of waiting for the server: stale-while-revalidate, as the task
/// list's `DiskCache` copy does. The server's reads that follow reconcile over it exactly as
/// they do over the rows of a page that stayed open, so the copy is only ever the first frame.
///
/// 2026-12-18: every open of a session page waited for the network before it had a single row
/// (build 292 on the phone: its first rows came 120 to 880 ms after its read began, the fresh
/// ones 520 to 1950 ms), against a budget of 0.3 s a tap. Guard: SessionOpenSpeedUITests.
///
/// Bounded: one copy per server and session, its newest `maxRows` rows, and all copies together at
/// most `maxBytes` (the least recently written go first). Written and read off the main thread,
/// wiped with the rest of the cache on disconnect (`DiskCache.clearAll`), and dropped when the
/// server says the session's transcript is gone. Behind the experiment `phone_session_page_copy`.
struct SessionPageCopy: Codable, Equatable {
    /// The page's rows, oldest first, none of them provisional (sending, streaming, local).
    var messages: [ChatMessage]
    /// Rows older than these exist (the page's Load earlier).
    var olderExists: Bool

    static let experimentID = "phone_session_page_copy"

    /// The experiment as a test sets it; nil in the app: the server's own switch.
    @MainActor static var forced: Bool?

    @MainActor static var isOn: Bool { forced ?? ServerClientSettings.shared.isOn(experimentID) }

    static let prefix = "session-page-"
    static let maxRows = 200
    static let maxBytes = 24 * 1_024 * 1_024

    /// One key per paired server and session: a copy never shows on another server's page.
    static func key(server: String, sessionId: String) -> String {
        // FNV-1a, the same on every run (Swift's Hasher is seeded anew in each process).
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in server.utf8 { hash = (hash ^ UInt64(byte)) &* 0x0000_0100_0000_01b3 }
        return prefix + String(hash, radix: 16) + "-" + sessionId
    }

    /// The copy of `rows` to keep: the newest `maxRows`, and whether more lie above them.
    static func of(_ rows: [ChatMessage], olderExists: Bool) -> SessionPageCopy? {
        guard !rows.isEmpty else { return nil }
        let kept = Array(rows.suffix(maxRows))
        return SessionPageCopy(messages: kept, olderExists: olderExists || kept.count < rows.count)
    }

    static func save(_ copy: SessionPageCopy, server: String, sessionId: String) {
        DiskCache.save(copy, key: key(server: server, sessionId: sessionId))
        DiskCache.trim(prefix: prefix, maxBytes: maxBytes)
    }

    /// Read for a page opening now: at the tap's priority, never queued behind other writes.
    static func load(server: String, sessionId: String) async -> SessionPageCopy? {
        await DiskCache.loadNow(SessionPageCopy.self, key: key(server: server, sessionId: sessionId))
    }

    static func remove(server: String, sessionId: String) {
        DiskCache.remove(key: key(server: server, sessionId: sessionId))
    }
}
