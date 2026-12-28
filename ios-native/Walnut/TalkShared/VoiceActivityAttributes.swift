import ActivityKit
import AppIntents
import Foundation

/// What voice mode is doing, in a word or two: at the foot of a panel over it (`VoicePanelStrip`), and on
/// the Lock Screen and in the Dynamic Island while it goes on with Walnut left (`VoiceActivityAttributes`).
enum VoicePanelStatus: String, Codable, Hashable {
    case listening, sending, working, needsAnswer, speaking, paused
    /// iOS took the microphone with Walnut left (a call): only the card says it.
    case stopped

    var words: String {
        switch self {
        case .listening: "Listening"
        case .sending: "Sending"
        case .working: "Working on it"
        case .needsAnswer: "Waiting for you"
        case .speaking: "Speaking"
        case .paused: "Voice is paused"
        case .stopped: "Voice stopped"
        }
    }

    /// The strip's layout is made for these, so the words never move from one phase to the next.
    static let longest = [VoicePanelStatus.paused, .needsAnswer].map(\.words)

    var icon: String {
        switch self {
        case .listening, .sending, .working, .needsAnswer: "mic"
        case .speaking: "waveform"
        case .paused, .stopped: "mic.slash"
        }
    }
}

/// The Live Activity of voice mode: up from the moment voice mode is on, it says the microphone is open and
/// turns it off with one tap, on the Lock Screen and in the Dynamic Island. Voice mode goes on with Walnut
/// left only while it shows (`VoiceModeController.goesOnAway`). It holds none of the person's words.
struct VoiceActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: VoicePanelStatus
        /// The earphones are out, and answers wait for Read aloud; nil in a card of an older build.
        var notAloud: Bool?
        /// It listens while the session works; nil in a card of an older build.
        var works: Bool?
    }
}

extension VoicePanelStatus {
    /// The card's second line: what they can do now.
    var cardLine: String {
        switch self {
        case .listening: "Just talk. A pause sends it."
        case .sending: "Getting your words"
        case .working: "It reads the answer when it is ready."
        case .needsAnswer: "Open Walnut to answer."
        case .speaking: "Listening too. Talk to stop it."
        case .paused: "Open Walnut to talk."
        case .stopped: "Open Walnut to go on."
        }
    }
}

/// Said where it listens while the session works.
enum VoiceWorks {
    static let line = "Still working. You can talk."
}

/// Said while the earphones are out and answers wait (`VoiceModeController.notAloud`).
enum VoiceNotAloud {
    static let words = "Not reading aloud"
    static let line = "Not reading aloud: earphones are out"
    static let button = "Read aloud"
}

/// Beside the button below while the earphones are out.
struct VoiceReadAloudIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Read Aloud"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        await VoiceOnAir.shared.readAloud()
        #endif
        return .result()
    }
}

/// The card's button that is always there. iOS runs it in the app's process, with Walnut still left.
struct VoiceModeOffIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Turn Off Voice"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        await VoiceOnAir.shared.turnOffAll(why: "the card")
        #endif
        return .result()
    }
}
