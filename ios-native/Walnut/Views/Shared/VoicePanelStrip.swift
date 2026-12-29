import SwiftUI

/// The voice mode that is on, for everything that can cover its bar.
///
///   voice bar  --on/off-->  VoiceOnAir  --live-->  the strip at the foot of a panel or a drawer
///
/// A panel over the page hides the voice bar while it goes on listening and reading, so each panel says
/// so at its foot and turns it off with one tap (2026-12-27).
@Observable
@MainActor
final class VoiceOnAir {
    static let shared = VoiceOnAir()

    struct Live {
        let voice: VoiceModeController
        /// The panels the voice bar's own page stands in: they do not cover it.
        let inside: [UUID]
        /// The session is in a turn right now.
        var working: Bool
        /// It is stopped on a card for the person.
        var needsAnswer: Bool
        let turnOff: () -> Void
    }

    /// Oldest first: a session opened in a sheet over another can have its own, and the one under it
    /// goes on once that sheet closes.
    private(set) var lives: [Live] = []
    var isOn: Bool { !lives.isEmpty }

    func on(_ live: Live) {
        off(live.voice)
        lives.append(live)
    }

    func session(of voice: VoiceModeController, working: Bool, needsAnswer: Bool) {
        guard let i = lives.firstIndex(where: { $0.voice === voice }) else { return }
        lives[i].working = working
        lives[i].needsAnswer = needsAnswer
    }

    func off(_ voice: VoiceModeController) {
        lives.removeAll { $0.voice === voice }
    }

    /// A voice mode goes on with Walnut left, so what it needs of the app stays awake.
    var goesOnAway: Bool { lives.contains { $0.voice.goesOnAway } }

    /// Or iOS took the microphone from it for a while, and it would take it back.
    var wantsTheMicrophoneAway: Bool { lives.contains { $0.voice.goesOnAway || $0.voice.wasTaken } }

    func turnOff(_ voice: VoiceModeController) { lives.first { $0.voice === voice }?.turnOff() }

    /// The card's button, or something else that takes the microphone with Walnut left.
    func turnOffAll(why: String) {
        AppLog.info("voice-mode", "turned off from outside Walnut", ["by": why])
        for live in lives { live.turnOff() }
        // One a process that died left up has no voice mode under it.
        VoiceLiveActivity.endLeftovers()
    }

    /// Read aloud on the card.
    func readAloud() async {
        for live in lives { await live.voice.readAloud(why: "the card") }
    }

    /// The newest voice mode `panel` covers.
    func covered(by panel: UUID) -> Live? {
        lives.last { !$0.inside.contains(panel) }
    }
}

/// What the strip says voice mode is doing: the voice bar's phases (the words are in VoiceActivityAttributes.swift).
extension VoicePanelStatus {
    init(
        phase: VoiceModeController.Phase, handsFree: Bool, pausedByPerson: Bool, working: Bool, needsAnswer: Bool = false
    ) {
        // As the bar: a card that waits for the person comes before any progress.
        if needsAnswer, phase == .waiting || phase == .ready { self = .needsAnswer; return }
        switch phase {
        case .listening: self = .listening
        case .transcribing: self = .sending
        case .waiting: self = .working
        case .speaking: self = .speaking
        case .ready:
            if handsFree { self = pausedByPerson ? .paused : .listening } else { self = working ? .working : .paused }
        }
    }
}

extension EnvironmentValues {
    /// The panels a view stands in, outermost first.
    @Entry var voicePanels: [UUID] = []
    /// How tall the strip of the panel a view stands in is now: 0 while it shows none.
    @Entry var voiceStripHeight: CGFloat = 0
    /// What a view tells the panel it stands in.
    @Entry fileprivate var panelFoot: PanelFoot?
}

@Observable
@MainActor
private final class PanelFoot {
    /// The keyboard that is up belongs to a sheet over this panel.
    var leavesTheKeyboard = false
}

extension View {
    /// A sheet that says at its foot that voice mode is on under it, and in which a finger that scrolls
    /// presses nothing. Every sheet of the app is one (guard: tests/ios/voice-panel-strip-guard.test.ts).
    func panel<Content: View>(
        isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        sheet(isPresented: isPresented, onDismiss: onDismiss) { content().voicePanelStrip().scrollIsNoTap() }
    }

    func panel<Item: Identifiable, Content: View>(
        item: Binding<Item?>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        sheet(item: item, onDismiss: onDismiss) { content($0).voicePanelStrip().scrollIsNoTap() }
    }

    /// The same for a page over the whole screen.
    func coverPanel<Content: View>(
        isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        fullScreenCover(isPresented: isPresented, onDismiss: onDismiss) { content().voicePanelStrip().scrollIsNoTap() }
    }

    /// The strip at the foot of this view while it covers the voice bar. `isOpen`: a drawer stays
    /// built while it is shut.
    func voicePanelStrip(isOpen: Bool = true) -> some View {
        modifier(VoicePanelStripModifier(isOpen: isOpen))
    }
}

private struct VoicePanelStripModifier: ViewModifier {
    let isOpen: Bool
    @State private var id = UUID()
    /// Turned off here: the strip stays, greyed, until the panel closes, so nothing in it jumps.
    @State private var wentOff = false
    @State private var height: CGFloat = 0
    @State private var foot = PanelFoot()
    @Environment(\.voicePanels) private var panels

    func body(content: Content) -> some View {
        let live = isOpen ? VoiceOnAir.shared.covered(by: id) : nil
        let shown = isOpen && (live != nil || wentOff && !VoiceOnAir.shared.isOn)
        // Under the panel, not over its foot: a list inside a NavigationStack is not told of a
        // `safeAreaInset` put outside it, and its last rows came to rest behind the strip (walk of 2026-12-28).
        VStack(spacing: 0) {
            content
                .environment(\.voicePanels, panels + [id])
                .environment(\.voiceStripHeight, shown ? max(height, 1) : 0)
                .environment(\.panelFoot, foot)
            if shown {
                VoicePanelStrip(status: live?.status, notAloud: live?.voice.notAloud ?? false) {
                    wentOff = true
                    live?.turnOff()
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
        }
        .ignoresSafeArea(foot.leavesTheKeyboard ? .keyboard : [], edges: .bottom)
        .onChange(of: VoiceOnAir.shared.isOn) { _, on in if on { wentOff = false } }
        .onChange(of: isOpen) { _, open in if !open { wentOff = false } }
    }
}

@MainActor
private extension VoiceOnAir.Live {
    var status: VoicePanelStatus { voice.status(working: working, needsAnswer: needsAnswer) }
}

extension View {
    /// Edge to edge, but above the strip: for a system page (the camera) with its own keys at its foot.
    func fillsPanelAboveVoiceStrip() -> some View { modifier(FillsPanel()) }

    /// The keyboard is a sheet's over this page: the page, and the panel it is in, stay as tall as they were.
    func leavesTheKeyboard(_ leaves: Bool) -> some View { modifier(LeavesTheKeyboard(leaves: leaves)) }

    /// A panel as tall as what is in it, and the strip under that.
    func panelHeight(_ height: CGFloat) -> some View { modifier(PanelHeight(height: height)) }
}

private struct LeavesTheKeyboard: ViewModifier {
    let leaves: Bool
    @Environment(\.panelFoot) private var foot

    func body(content: Content) -> some View {
        content
            .ignoresSafeArea(leaves ? .keyboard : [], edges: .bottom)
            .onChange(of: leaves, initial: true) { _, now in foot?.leavesTheKeyboard = now }
            .onDisappear { foot?.leavesTheKeyboard = false }
    }
}

private struct PanelHeight: ViewModifier {
    let height: CGFloat
    @Environment(\.voiceStripHeight) private var strip

    func body(content: Content) -> some View { content.presentationDetents([.height(height + strip)]) }
}

private struct FillsPanel: ViewModifier {
    @Environment(\.voiceStripHeight) private var strip

    func body(content: Content) -> some View {
        content.ignoresSafeArea(edges: strip > 0 ? [.top, .horizontal] : .all)
    }
}

/// "Listening    Turn off voice", one row at every text size: past `typeCap` it stays as large as it is and
/// a long press shows it large, as the system's own bars do. Growing on, it took two rows and left a
/// half-height panel two models and a panel with the keyboard up one row (2026-12-28).
struct VoicePanelStrip: View {
    /// nil: it was turned off here.
    let status: VoicePanelStatus?
    /// The earphones are out: a second, small line in the same row says so.
    var notAloud = false
    let turnOff: () -> Void

    private static let offWords = "Voice is off"
    private static let offIcon = "mic.slash"
    private static let ground = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemBackground : .systemBackground })
    private static let key = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .systemGray3 : .systemGray5 })

    private static let typeCap: DynamicTypeSize = .xxLarge

    var body: some View {
        // The drawer of a small phone has no room for the whole key beside the longest words.
        ViewThatFits(in: .horizontal) {
            row(key: "Turn off voice")
            row(key: "Turn off")
        }
        .dynamicTypeSize(...Self.typeCap)
        .padding(.leading, 18)
        .padding(.trailing, 10)
        .padding(.vertical, 6)
        .background { Self.ground.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voicePanel.strip")
    }

    private func row(key: String) -> some View {
        HStack(spacing: 10) {
            words.accessibilityShowsLargeContentViewer {
                Label([status?.words ?? Self.offWords, says].compactMap(\.self).joined(separator: "\n"), systemImage: status?.icon ?? Self.offIcon)
            }
            Spacer(minLength: 0)
            offKey(key)
        }
    }

    private var says: String? { notAloud && status != nil ? VoiceNotAloud.words : nil }

    private var words: some View {
        HStack(spacing: 10) {
            Image(systemName: status?.icon ?? Self.offIcon)
                .foregroundStyle(status == .listening ? Theme.danger : Color.secondary)
                .frame(minWidth: 22)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                ZStack(alignment: .leading) {
                    ForEach(VoicePanelStatus.longest, id: \.self) { Text($0).hidden().accessibilityHidden(true) }
                    Text(status?.words ?? Self.offWords)
                        .foregroundStyle(status == nil ? Color.secondary : Color.primary)
                        .accessibilityIdentifier("voicePanel.status")
                }
                if let says {
                    Text(says)
                        .font(.caption)
                        .fontWeight(.regular)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("voicePanel.notAloud")
                }
            }
            .fontWeight(.semibold)
            .lineLimit(1)
            // The narrowest phones at the cap.
            .minimumScaleFactor(0.7)
        }
        .font(.callout)
    }

    /// Once voice mode is off only its room is left: no key to see, to tap or for VoiceOver to read.
    @ViewBuilder
    private func offKey(_ label: String) -> some View {
        if status == nil {
            offKeyFace(label).hidden()
        } else {
            Button(action: turnOff) { offKeyFace(label).contentShape(Capsule()) }
                .buttonStyle(.plain)
                .accessibilityLabel("Turn off voice")
                .accessibilityShowsLargeContentViewer()
                .accessibilityIdentifier("voicePanel.turnOff")
        }
    }

    private func offKeyFace(_ label: String) -> some View {
        Text(label)
            .lineLimit(1)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 16)
            // A half-height sheet is drawn at 96% on iOS 26: 44 pt on the screen takes 46 here.
            .frame(minHeight: 46)
            .background(Capsule().fill(Self.key))
            .fixedSize()
    }
}
