import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// Voice mode on the Lock Screen and in the Dynamic Island: what it is doing, and Turn off voice.
struct VoiceLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: VoiceActivityAttributes.self) { context in
            // Dark whatever the wallpaper, as Talk to Walnut's card.
            VoiceLockScreenView(state: context.state, gone: context.isStale)
                .environment(\.colorScheme, .dark)
                .activityBackgroundTint(Color.black.opacity(0.82)) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
                .activitySystemActionForegroundColor(.white) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        } dynamicIsland: { context in
            let look = VoiceCardLook(state: context.state, gone: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: look.icon).font(.title2).foregroundStyle(look.tint).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.center) { Text(look.title).font(.headline) }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        Text(look.line).font(.subheadline).foregroundStyle(.white.opacity(0.85)).lineLimit(1) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
                        VoiceCardButtons(notAloud: look.notAloud)
                    }
                }
            } compactLeading: {
                Image(systemName: look.icon).foregroundStyle(look.tint)
            } compactTrailing: {
                Text("Voice").font(.caption2)
            } minimal: {
                Image(systemName: look.icon).foregroundStyle(look.tint)
            }
        }
    }
}

/// `gone`: Walnut stopped saying it is there (iOS ended its process), so the card must not say Listening.
struct VoiceCardLook {
    let state: VoiceActivityAttributes.ContentState
    let gone: Bool

    private var shown: VoicePanelStatus { gone ? .stopped : state.status }
    /// Paused or stopped, its microphone is closed, and iOS lets it read nothing from behind.
    var notAloud: Bool { state.notAloud == true && shown != .paused && shown != .stopped }
    var title: String { shown.words }
    var line: String {
        if notAloud { return VoiceNotAloud.line }
        return shown == .listening && state.works == true ? VoiceWorks.line : shown.cardLine
    }
    var icon: String { shown.icon }
    var tint: Color {
        switch shown {
        case .listening: .red // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        case .needsAnswer: .yellow // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        case .paused, .stopped: .gray // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        case .sending, .working, .speaking: .white // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        }
    }
}

struct VoiceLockScreenView: View {
    let look: VoiceCardLook

    init(state: VoiceActivityAttributes.ContentState, gone: Bool) { look = VoiceCardLook(state: state, gone: gone) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: look.icon).font(.title2).foregroundStyle(look.tint).frame(minWidth: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(look.title).font(.headline)
                    Text(look.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            VoiceCardButtons(notAloud: look.notAloud)
        }
        .padding(14)
    }
}

/// As wide as the card: they are pressed without looking.
struct VoiceCardButtons: View {
    let notAloud: Bool

    var body: some View {
        HStack(spacing: 8) {
            if notAloud {
                Button(intent: VoiceReadAloudIntent()) { face(VoiceNotAloud.button, icon: "speaker.wave.2").frame(minHeight: 30) }
            }
            Button(intent: VoiceModeOffIntent()) { face(notAloud ? "Turn off" : "Turn off voice", icon: "mic.slash").frame(minHeight: 30) }
                .accessibilityLabel("Turn off voice")
        }
        .tint(.gray) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        .buttonStyle(.borderedProminent) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        .buttonBorderShape(.roundedRectangle(radius: 14)) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
    }

    private func face(_ words: String, icon: String) -> some View {
        Group {
            // Side by side there is room for the words alone.
            if notAloud { Text(words) } else { Label(words, systemImage: icon) }
        }
        .font(.title3.weight(.semibold))
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity)
    }
}
