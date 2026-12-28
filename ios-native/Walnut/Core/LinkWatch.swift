import Foundation
import Network

/// The network path the phone uses now, for whoever has something out on it.
///
/// Leaving Wi-Fi does not end a request sent over it: it waits out its timeout (15 minutes for a
/// long recording) while the phone has been on cellular all along. `redoing` ends such a request
/// as the phone moves to another path, and asks again there.
///
/// `RouteCoordinator` keeps a monitor of its own: it also follows interfaces the phone does not
/// use, to choose the server's address.
@MainActor
final class LinkWatch {
    static let shared = LinkWatch()

    struct Path: Equatable {
        var isUp: Bool
        /// The interface requests go over, the first one iOS would pick.
        var uses: String
    }

    /// Nil until iOS says.
    private(set) var path: Path?
    /// How many times the phone came to another working path, or back to one.
    private(set) var moves = 0
    var isUp: Bool { path?.isUp ?? false }

    private let monitors: Bool
    private var monitor: NWPathMonitor?
    private var followers: [UUID: (_ path: Path, _ moved: Bool) -> Void] = [:]

    /// `monitors: false`: a test says the paths.
    init(monitors: Bool = true) { self.monitors = monitors }

    func start() {
        guard monitors, monitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let now = Path(isUp: path.status == .satisfied,
                           uses: path.availableInterfaces.first.map { "\($0.type)/\($0.name)" } ?? "")
            // On the main queue below, so the changes come in their order.
            MainActor.assumeIsolated { self?.pathChanged(now) }
        }
        monitor.start(queue: .main)
        self.monitor = monitor
    }

    /// The first reading is a baseline, not a move.
    func pathChanged(_ now: Path) {
        let before = path
        path = now
        let moved = now.isUp && before != nil && before != now
        if moved { moves += 1 }
        for follower in Array(followers.values) { follower(now, moved) }
    }

    /// Called at every change until `unfollow`.
    @discardableResult
    func follow(_ change: @escaping (_ path: Path, _ moved: Bool) -> Void) -> UUID {
        start()
        let id = UUID()
        followers[id] = change
        return id
    }

    func unfollow(_ id: UUID) { followers[id] = nil }

    static let redos = 3

    /// Does `work`, and does it again when the phone moves to another path while it is out, at most
    /// `redos` times: only for what may be asked twice. `again` is true from the second time on.
    /// The caller's own cancellation ends it, and an answer that came just before a move counts.
    func redoing<T: Sendable>(_ work: @escaping @Sendable (_ again: Bool) async throws -> T) async throws -> T {
        var done = 0
        while true {
            let again = done > 0
            let mayRedo = done < Self.redos
            let attempt = Task { try await work(again) }
            let seen = moves
            let following = follow { _, moved in
                if moved, mayRedo { attempt.cancel() }
            }
            defer { unfollow(following) }
            do {
                return try await withTaskCancellationHandler {
                    try await attempt.value
                } onCancel: {
                    attempt.cancel()
                }
            } catch {
                guard mayRedo, moves != seen, !Task.isCancelled else { throw error }
                done += 1
                AppLog.info("network", "asked again on another path", ["time": String(done), "uses": path?.uses ?? ""])
            }
        }
    }
}
