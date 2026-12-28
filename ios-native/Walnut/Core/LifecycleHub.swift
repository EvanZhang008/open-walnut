import Foundation

/// Work that must stop before iOS backgrounds the process.
@MainActor
protocol LifecycleSuspendable: AnyObject {
    func suspendForBackground()
    func resumeForForeground()
    /// Voice mode goes on with Walnut left and needs this one (`VoiceModeController.goesOnAway`).
    var staysAwake: Bool { get }
}

extension LifecycleSuspendable {
    var staysAwake: Bool { false }
}

/// A participant holding a connection built for one server ORIGIN (an SSE
/// stream captures its URL at construction). On a route switch the same Walnut
/// is now reached at another origin, so the connection is rebuilt there.
@MainActor
protocol RouteRestartable: LifecycleSuspendable {
    func restartForRouteChange()
}

/// App-scoped lifecycle fan-out. Participants are weak so dismissed screens and
/// their stores are never kept alive solely by lifecycle registration.
@MainActor
final class LifecycleHub {
    static let shared = LifecycleHub()

    private struct WeakParticipant {
        weak var value: (any LifecycleSuspendable)?
    }

    private var participants: [WeakParticipant] = []
    private var suspended = false
    /// Those left running by `suspendAll`, for voice mode.
    private var awake: Set<ObjectIdentifier> = []

    init() {}

    func register(_ participant: any LifecycleSuspendable) {
        participants.removeAll { $0.value == nil || $0.value === participant }
        participants.append(WeakParticipant(value: participant))
        if suspended, !participant.staysAwake { participant.suspendForBackground() }
    }

    func suspendAll() {
        suspended = true
        awake = []
        forEachParticipant { participant in
            if participant.staysAwake {
                awake.insert(ObjectIdentifier(participant))
            } else {
                participant.suspendForBackground()
            }
        }
    }

    /// Voice mode ended, was stopped, or goes on again with Walnut left: what it needs sleeps or wakes with it.
    func voiceChanged() {
        guard suspended else { return }
        forEachParticipant { participant in
            let id = ObjectIdentifier(participant)
            if participant.staysAwake {
                if awake.insert(id).inserted { participant.resumeForForeground() }
            } else if awake.remove(id) != nil {
                participant.suspendForBackground()
            }
        }
    }

    /// Tear every participant down WITHOUT latching the suspended flag — for
    /// disconnect, where the app stays in the foreground. Latching here would
    /// be wrong twice over: no `.active` transition is coming to clear it (the
    /// scene never left active), so stores registered afterwards (a re-pair, a
    /// freshly opened session page) would be born suspended and stay dead.
    func teardownAll() {
        forEachParticipant { $0.suspendForBackground() }
        suspended = false
        awake = []
    }

    func resumeAll() {
        suspended = false
        awake = []
        forEachParticipant { $0.resumeForForeground() }
    }

    /// Route switch (RouteCoordinator): only participants that hold a
    /// connection to the old origin take part, so a recording, an open preview
    /// or a draft is never disturbed. Nothing to do for what is suspended: the
    /// foreground resume builds every connection from the new URL anyway.
    func restartForRouteChange() {
        forEachParticipant { participant in
            guard !suspended || awake.contains(ObjectIdentifier(participant)) else { return }
            (participant as? any RouteRestartable)?.restartForRouteChange()
        }
    }

    private func forEachParticipant(_ action: (any LifecycleSuspendable) -> Void) {
        participants.removeAll { $0.value == nil }
        for participant in participants.compactMap(\.value) {
            action(participant)
        }
    }
}
