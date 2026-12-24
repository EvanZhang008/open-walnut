import Foundation
import UIKit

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
///
/// Held in memory too (`held`): the copies of the sessions left last in this run, and on each
/// return to the foreground the newest ones on disk (`holdRecent`). A page whose copy is held
/// draws it from its first frame, with no wait for its `.task`, a disk read and a second pass.
/// 2026-12-22, build 315 on the phone: first opens with a copy on disk drew their rows 156 and
/// 255 ms after the page appeared (335 and 435 ms from the tap), waiting on exactly those steps.
/// Each held copy is laid out ahead too (`TimelineWarmLayouts`).
struct SessionPageCopy: Codable, Equatable {
    /// The page's rows, oldest first, none of them provisional (sending, streaming, local).
    var messages: [ChatMessage]
    /// Rows older than these exist (the page's Load earlier).
    var olderExists: Bool
    /// The page's replies showed the tasks they are about (Main's and a lead's chat), so a
    /// layout made ahead draws them too. Nil in a copy an older build kept.
    var showsAbout: Bool? = nil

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

    static func isOnDisk(server: String, sessionId: String) async -> Bool {
        await DiskCache.isOnDisk(key: key(server: server, sessionId: sessionId))
    }

    @MainActor static func remove(server: String, sessionId: String) {
        let key = Self.key(server: server, sessionId: sessionId)
        heldCopies[key] = nil
        heldOrder.removeAll { $0 == key }
        heldGeneration += 1
        TimelineWarmLayouts.shared.forget(sessionId: sessionId)
        DiskCache.remove(key: key)
    }

    // MARK: - Held in memory

    /// How many copies stay in memory, and how many bytes of files `holdRecent` reads at most.
    static let heldCount = 6
    static let heldFileBytes = 8 * 1_024 * 1_024

    /// Copies by key, rows already carrying this run's ids; `heldOrder` newest first.
    @MainActor private static var heldCopies: [String: SessionPageCopy] = [:]
    @MainActor private static var heldOrder: [String] = []
    /// Moves when a copy is taken away: a disk read begun before that may carry it, and is dropped.
    @MainActor private static var heldGeneration = 0
    /// A disk read for the room left is on its way.
    @MainActor private(set) static var holdingRecent = false
    /// Memory is short: the copies go first, the ones on disk stay.
    @MainActor private static let memoryWatch: NSObjectProtocol = NotificationCenter.default.addObserver(
        forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
    ) { _ in MainActor.assumeIsolated { forgetAll() } }

    /// The copy a page can draw in its first frame, when one is held. Taking it changes nothing:
    /// SwiftUI builds pages it never shows.
    @MainActor static func held(server: String, sessionId: String) -> SessionPageCopy? {
        heldCopies[key(server: server, sessionId: sessionId)]
    }

    /// Keep `copy` in memory. Its rows must carry this run's ids (`assignStableIDs`): ids from
    /// an earlier run would make every row new to the first read.
    @MainActor static func hold(_ copy: SessionPageCopy, server: String, sessionId: String) {
        guard !copy.messages.isEmpty else { return }
        _ = memoryWatch
        let key = Self.key(server: server, sessionId: sessionId)
        heldCopies[key] = copy
        heldOrder.removeAll { $0 == key }
        heldOrder.insert(key, at: 0)
        while heldOrder.count > heldCount { heldCopies[heldOrder.removeLast()] = nil }
    }

    /// The pairing is gone (`DiskCache.clearAll`), or memory is short: nothing stays in memory.
    @MainActor static func forgetAll() {
        heldCopies = [:]
        heldOrder = []
        heldGeneration += 1
        TimelineWarmLayouts.shared.forgetAll()
    }

    /// Fill the room left in memory with the newest copies on disk for `server`, read and given
    /// ids off the main thread. They go behind the pages left in this run, and a copy held
    /// meanwhile is newer than its file and stays. With no room there is nothing to read.
    @MainActor static func holdRecent(server: String) {
        let room = heldCount - heldOrder.count
        guard isOn, !holdingRecent, room > 0 else { return }
        holdingRecent = true
        _ = memoryWatch
        let prefix = key(server: server, sessionId: "")
        let generation = heldGeneration
        let have = Set(heldOrder)
        Task {
            let read = await Task.detached(priority: .userInitiated) { () -> [(String, SessionPageCopy)] in
                DiskCache.newestKeys(prefix: prefix, except: have, count: room, maxBytes: heldFileBytes).compactMap { key in
                    guard let copy = DiskCache.readOffMain(SessionPageCopy.self, key: key), !copy.messages.isEmpty
                    else { return nil }
                    let rows = SessionConversationStore.assignStableIDs(copy.messages)
                    return (key, SessionPageCopy(messages: rows, olderExists: copy.olderExists, showsAbout: copy.showsAbout))
                }
            }.value
            holdingRecent = false
            guard generation == heldGeneration else { return }
            for (key, copy) in read where heldCopies[key] == nil && heldOrder.count < heldCount {
                heldCopies[key] = copy
                heldOrder.append(key)
                TimelineWarmLayouts.shared.warm(copy, sessionId: String(key.dropFirst(prefix.count)), newest: false)
            }
        }
    }
}
