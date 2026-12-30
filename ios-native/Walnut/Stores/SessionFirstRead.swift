import UIKit

/// The quick transcript read of a session page with nothing kept on this phone, begun as the
/// page is built instead of once it is on screen.
///
/// 2026-12-23, build 333 on the phone: a session this phone had never opened drew its rows
/// 383 ms after the tap. The page appeared at 139 ms, its store asked the server only at 207 ms
/// (`.task` runs after the push's first frame), and the answer took 118 ms.
///
/// SwiftUI builds a page's view many times, also while it is open and for pages it never shows,
/// so a read begins only when it can be the page's first: no copy held or on disk, no page of
/// that session open, and at most one per `quiet` for a page that never took it. The page's
/// open takes it once and treats how it ended as its own read's: a failure is never asked again
/// first, which would double the wait on a dead network.
@MainActor
enum SessionFirstRead {
    /// A read older than this is not the open's any more.
    static let usable: TimeInterval = 5
    /// How long a session whose read nobody took is left alone.
    static let quiet: TimeInterval = 60

    private struct Flight {
        /// Nil: the server was not asked, a copy is on disk.
        let read: Task<SessionTranscript?, Error>
        let begun: TimeInterval
    }

    private static var flights: [String: Flight] = [:]
    /// Sessions with a page open now, and how many: a rebuilt view of one reads nothing.
    private static var open: [String: Int] = [:]

    static func begin(_ sessionId: String, api: any SessionSendTransport & Sendable, now: TimeInterval = SessionOpenClock.now()) {
        guard SessionPageCopy.isOn, let server = AppConfig.serverURL?.absoluteString,
              open[sessionId] == nil, SessionPageCopy.held(server: server, sessionId: sessionId) == nil,
              UIApplication.shared.applicationState != .background else { return }
        flights = flights.filter { now - $0.value.begun < quiet }
        guard flights[sessionId] == nil else { return }
        // Detached: the main actor is laying out the pushed page, and a task of its own would
        // wait for that before it asked.
        flights[sessionId] = Flight(read: Task.detached(priority: .userInitiated) {
            if await SessionPageCopy.isOnDisk(server: server, sessionId: sessionId) { return nil }
            let asked = SessionOpenClock.now()
            // On its own: the page takes the answer without waiting for the clock's turn.
            func tell(answered: TimeInterval?) {
                Task { @MainActor in SessionOpenClock.shared.earlyRead(sessionId, asked: asked, answered: answered) }
            }
            do {
                let answer = try await api.sessionTranscript(id: sessionId, fresh: false, rich: false)
                tell(answered: SessionOpenClock.now())
                return answer
            } catch {
                tell(answered: nil)
                throw error
            }
        }, begun: now)
    }

    /// The page opens: the read begun for it, once.
    static func take(_ sessionId: String, now: TimeInterval = SessionOpenClock.now()) -> Task<SessionTranscript?, Error>? {
        guard let flight = flights.removeValue(forKey: sessionId), now - flight.begun < usable else { return nil }
        return flight.read
    }

    static func pageOpened(_ sessionId: String) { open[sessionId, default: 0] += 1 }

    static func pageClosed(_ sessionId: String) {
        guard let count = open[sessionId] else { return }
        open[sessionId] = count > 1 ? count - 1 : nil
    }

    /// The pairing is gone: no answer of the old server is used on the next one.
    static func forgetAll() { flights = [:] }
}
