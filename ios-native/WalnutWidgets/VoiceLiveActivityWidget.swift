import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// Voice mode on the Lock Screen and in the Dynamic Island: what it is doing, and Turn off voice.
struct VoiceLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: VoiceActivityAttributes.self) { context in
            // Dark whatever the wallpaper, as Talk to Walnut's card.
            VoiceLockScreenView(status: context.state.status, gone: context.isStale)
                .environment(\.colorScheme, .dark)
                .activityBackgroundTint(Color.black.opacity(0.82)) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
                .activitySystemActionForegroundColor(.white) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        } dynamicIsland: { context in
            let look = VoiceCardLook(status: context.state.status, gone: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: look.icon).font(.title2).foregroundStyle(look.tint).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.center) { Text(look.title).font(.headline) }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        Text(look.line).font(.subheadline).foregroundStyle(.white.opacity(0.85)).lineLimit(1) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
                        VoiceOffButton()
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
    let status: VoicePanelStatus
    let gone: Bool

    private var shown: VoicePanelStatus { gone ? .stopped : status }
    var title: String { shown.words }
    var line: String { shown.cardLine }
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

    init(status: VoicePanelStatus, gone: Bool) { look = VoiceCardLook(status: status, gone: gone) }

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
            VoiceOffButton()
        }
        .padding(14)
    }
}

/// As wide as the card: it is pressed without looking.
struct VoiceOffButton: View {
    var body: some View {
        Button(intent: VoiceModeOffIntent()) {
            Label("Turn off voice", systemImage: "mic.slash")
                .font(.title3.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 30)
        }
        .tint(.gray) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        .buttonStyle(.borderedProminent) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
        .buttonBorderShape(.roundedRectangle(radius: 14)) // ui-standard-ok: a Live Activity is drawn outside the app, without its tokens
    }
}
