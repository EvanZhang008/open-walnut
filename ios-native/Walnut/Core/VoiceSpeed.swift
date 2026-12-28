import AVFoundation

/// How fast answers are read aloud: the speed the person set for voice mode (`tts.speed`, on the web or by
/// telling the session), which the phone's own voice follows. It is asked for as an answer comes, so a change
/// is heard from the next one on; with no answer from the server the last one known holds.
@MainActor
enum VoiceSpeed {
    private static let key = "walnut.voice.speed"
    /// 1 as the voice makes it.
    static var times: Double {
        get { UserDefaults.standard.object(forKey: key) as? Double ?? 1 }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    static var rate: Float { rate(for: times) }

    /// iOS's rate is no multiple. Measured on its compact English and Chinese voices, which agree
    /// (`VoiceSpeedMeasureTests`, iOS 27.2); 0.83 is the slowest it was seen to read.
    nonisolated static func rate(for times: Double) -> Float {
        let measured: [(times: Double, rate: Double)] = [
            (0.834, 0.33), (0.91, 0.42), (1, Double(AVSpeechUtteranceDefaultSpeechRate)),
            (1.037, 0.51), (1.235, 0.54), (1.427, 0.57), (1.591, 0.60),
        ]
        guard let above = measured.firstIndex(where: { $0.times >= times }) else { return Float(measured.last!.rate) }
        guard above > 0 else { return Float(measured[0].rate) }
        let low = measured[above - 1], high = measured[above]
        return Float(low.rate + (high.rate - low.rate) * (times - low.times) / (high.times - low.times))
    }

    private static var asked = Date.distantPast
    private static var asking = false
    private static var askAgain = false

    /// Anyone answers, whatever the answer is. In a demo and in unit tests nobody has to.
    static func serverAnswers() async -> Bool {
        guard AppConfig.isConfigured, !DemoMode.isActive, !InstallMarker.isHostedUnitTestProcess else { return true }
        return await WalnutAPI().answers()
    }

    /// Ask the server; nothing waits for it. At most once in 3 s, except where it may just have been changed
    /// (`fresh`: the session went on after a tool call).
    static func learn(fresh: Bool = false, now: Date = Date()) {
        guard AppConfig.isConfigured, !DemoMode.isActive, !InstallMarker.isHostedUnitTestProcess else { return }
        guard !asking else {
            askAgain = askAgain || fresh
            return
        }
        guard fresh || now.timeIntervalSince(asked) > 3 else { return }
        asked = now
        asking = true
        Task {
            if let speed = await WalnutAPI().voiceSpeed(), speed != times {
                AppLog.info("voice-mode", "reading speed", ["times": String(speed)])
                times = speed
            }
            asking = false
            if askAgain {
                askAgain = false
                learn(fresh: true)
            }
        }
    }
}

extension WalnutAPI {
    struct VoiceSpeedStatus: Decodable {
        let speed: Double?
        /// A server that names none reads as the voice makes it.
        var times: Double { min(1.5, max(0.5, speed ?? 1)) }
    }

    func answers() async -> Bool {
        do {
            let _: VoiceSpeedStatus = try await send("GET", "/voice/status", body: Optional<String>.none, timeout: 4)
            return true
        } catch APIError.network { return false } catch { return !Task.isCancelled }
    }

    /// Nil: no answer.
    func voiceSpeed() async -> Double? {
        let status: VoiceSpeedStatus? = try? await send("GET", "/voice/status", body: Optional<String>.none, timeout: 4)
        return status?.times
    }
}
