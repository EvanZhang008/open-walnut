import AVFoundation

/// Says when the earphones the voice came out of are taken out, and when some are put in.
@MainActor
final class EarphoneWatch {
    private var observer: NSObjectProtocol?

    init(gone: @escaping @MainActor () -> Void, back: @escaping @MainActor () -> Void) {
        observer = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { note in
            let why = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
            let before = note.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
            let fromThePhone = before.map { Self.isThePhone($0.outputs.map(\.portType)) } ?? false
            MainActor.assumeIsolated {
                switch why {
                case .oldDeviceUnavailable where !fromThePhone: gone()
                case .newDeviceAvailable:
                    Task { if await !Self.soundsFromThePhone() { back() } }
                default: break
                }
            }
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    /// Off the main thread: the session answers through another process. No hardware is asked in a silent run.
    private nonisolated static func soundsFromThePhone() async -> Bool {
        guard !AudioSilence.isOn else { return false }
        return await Task.detached { isThePhone(AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)) }.value
    }

    /// A session that only records has no output to name: then the change itself says enough.
    nonisolated static func isThePhone(_ outputs: [AVAudioSession.Port]) -> Bool {
        !outputs.isEmpty && outputs.allSatisfy { $0 == .builtInSpeaker || $0 == .builtInReceiver }
    }
}
