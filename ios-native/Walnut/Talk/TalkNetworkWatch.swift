import Foundation

/// Sends what Talk to Walnut kept as soon as the phone is back on a network,
/// while Walnut runs: the person should not have to open the list and tap
/// Resend after a take recorded in a lift or on a plane.
@MainActor
final class TalkNetworkWatch {
    static let shared = TalkNetworkWatch()
    private var following: UUID?
    private var wasUp: Bool?

    func start(link: LinkWatch = .shared) {
        guard following == nil else { return }
        // The link may have been read before: that is the baseline then.
        wasUp = link.path?.isUp
        following = link.follow { [weak self] path, _ in self?.pathChanged(up: path.isUp) }
    }

    /// Only a change from down to up resends; the first reading is a baseline.
    func pathChanged(up: Bool) {
        defer { wasUp = up }
        guard up, wasUp == false else { return }
        Task { await TalkSession.shared.resendKept(source: "network-back") }
    }
}
