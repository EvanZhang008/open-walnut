import SwiftUI

/// Voice mode's bar: it takes the composer's place while voice mode is on.
///
/// One big button does the talking: tap to start, tap again to send. Beside it,
/// the keyboard leaves voice mode, and the right-hand seat holds whatever the
/// moment needs: Cancel while recording, Stop while an answer is being read,
/// Replay otherwise. The line above says what is happening in words, because
/// the person may not be looking at the transcript at all.
///
/// Hands-free (`voice.handsFree`): nothing to tap to talk. It listens on its own,
/// the words heard so far show in the box as they are heard, and a pause sends
/// them. The big key then sends at once, or pauses listening before anything
/// was said; paused, it listens again.
///
/// While an answer is read, the box shows it: the sentence being said, the word
/// being said in the accent colour, and what comes next fainter, so the person
/// sees where the voice is (and where they cut in, if they talk over it).
struct VoiceModeBar: View {
    /// The chat's greys in a chat (`WalnutPalette`); a listening mic stays red.
    @Environment(\.walnutPalette) private var palette
    let voice: VoiceModeController
    /// The session's own activity while it works ("Running Bash"), when known.
    let activity: String?
    /// The session is in a turn right now.
    let working: Bool
    /// It makes room in its context first, which can take minutes.
    var compacting: Bool = false
    /// The session is stopped on a permission or question card for the person.
    var needsAnswer: Bool = false
    let onExit: () -> Void

    @ScaledMetric(relativeTo: .body) private var micSize: CGFloat = 64
    @Environment(\.voicePanels) private var panels

    var body: some View {
        bar
            // Someone talking touches nothing, and the words show as they talk. Until a quiet minute, and
            // ten minutes at most: a take opened with a tap and forgotten must not keep the phone lit.
            .onChange(of: voice.phase == .listening && !voice.isQuiet && voice.recorder.elapsed < 600, initial: true) { _, awake in
                UIApplication.shared.isIdleTimerDisabled = awake
            }
            // A panel over this bar says voice mode is on, and turns it off, in its place.
            .onAppear { VoiceOnAir.shared.on(.init(voice: voice, inside: panels, working: working, needsAnswer: needsAnswer, turnOff: onExit)) }
            .onChange(of: [working, needsAnswer]) { _, _ in VoiceOnAir.shared.session(of: voice, working: working, needsAnswer: needsAnswer) }
            .onDisappear {
                UIApplication.shared.isIdleTimerDisabled = false
                VoiceOnAir.shared.off(voice)
            }
    }

    private var bar: some View {
        VStack(spacing: 8) {
            VoiceNoticeRows(
                voice: voice.recorder, idPrefix: "voiceMode", whileRecording: voice.handsFree, why: voice.keptNote,
                retry: voice.handsFree ? { await voice.retryKept(includeRetired: $0) } : nil
            ) { text in
                Task { await voice.deliverRecovered(text) }
            }
            Text(statusLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("voiceMode.status")
            if voice.notAloud { notAloudRow }
            if let reports = voice.reportsKey {
                Button { Task { await voice.readReports() } } label: { Label(reports, systemImage: "play.fill") }
                    .buttonStyle(.walnut(.secondary, size: .small))
                    .accessibilityIdentifier("voiceMode.reports")
            }
            if showsWordsBox { wordsBox }
            if let reading = shownReading ?? stoppedReading { readingBox(reading) }
            if let notice = voice.notice {
                Text(notice)
                    .font(.footnote)
                    .foregroundStyle(Theme.danger)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("voiceMode.notice")
            }
            if let unsent = voice.unsentText {
                unsentRow(unsent)
            }
            HStack {
                sideButton(
                    systemImage: "keyboard", label: "Type instead",
                    identifier: "voiceMode.exit", action: onExit
                )
                Spacer()
                micButton
                Spacer()
                trailingButton
            }
            .padding(.horizontal, 12)
        }
        .padding(.vertical, 12)
        .composerCard()
        .composerBand()
    }

    // MARK: - Words

    private static let compactingLine = "Compacting context. Then it goes on."

    private var statusLine: String {
        // A card on the page waits for the person: that comes before any progress.
        if needsAnswer, voice.phase == .waiting || voice.phase == .ready {
            return VoiceModeController.needsAnswerLine
        }
        if voice.handsFree { return handsFreeStatus }
        switch voice.phase {
        case .listening:
            return "Listening… \(Self.clock(voice.recorder.elapsed)). Tap to send."
        case .transcribing:
            return "Turning your words into text…"
        case .speaking:
            return "Reading the answer. Tap the mic to talk over it."
        case .waiting:
            if compacting { return Self.compactingLine }
            if let activity, !activity.isEmpty { return "Working: \(activity)" }
            return working ? "Working on it…" : "Sent. Waiting for the answer…"
        case .ready:
            if working {
                if compacting { return Self.compactingLine }
                if let activity, !activity.isEmpty { return "Working: \(activity)" }
                return "Working on it. The answer will be read when it is done."
            }
            return "Tap the mic and talk."
        }
    }

    private var handsFreeStatus: String {
        switch voice.phase {
        case .listening:
            return voice.takeHeardSpeech
                ? "Listening \(Self.clock(voice.recorder.elapsed)). Pause and it sends."
                : voice.takeHeardSoftVoice ? "Heard a soft voice. Was it you? Tap to send."
                : compacting && working ? Self.compactingLine
                : working && voice.beside?.isOn() == true && voice.worksForThem ? VoiceWorks.line : "Listening. Just talk."
        case .transcribing:
            return "Sending what you said…"
        case .speaking:
            if voice.central?.isQueued == true, voice.speaker.reading?.id.hasPrefix(VoiceModeController.gotItPrefix) != false {
                return VoiceCentral.queuedLine
            }
            return "Reading the answer. " + (voice.duplex?.isOn == true ? "Talk to stop it." : "Tap the mic to talk.")
        case .waiting:
            if compacting { return Self.compactingLine }
            if voice.central?.isQueued == true { return VoiceCentral.queuedLine }
            if let activity, !activity.isEmpty { return "Working: \(activity)" }
            return working ? "Working on it…" : "Sent. Waiting for the answer…"
        case .ready:
            if voice.pausedByPerson {
                if working, voice.worksForThem { return "Paused while it works. Tap the mic to talk." }
                return "Paused. Tap the mic to talk."
            }
            return "Listening…"
        }
    }

    /// The earphones are out: what waits is read with one tap. The key goes under the words where they fill the row.
    private var notAloudRow: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { notAloudWords; readAloudKey }
            VStack(spacing: 6) { notAloudWords; readAloudKey }
        }
        .padding(.horizontal, 12)
    }

    private var notAloudWords: some View {
        Text(VoiceNotAloud.line)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .accessibilityIdentifier("voiceMode.notAloud")
    }

    private var readAloudKey: some View {
        Button(VoiceNotAloud.button) { Task { await voice.readAloud(why: "the voice bar") } }
            .buttonStyle(.walnut(.secondary, size: .small))
            .accessibilityIdentifier("voiceMode.readAloud")
    }

    /// The input box of voice mode: the words heard so far (hands-free).
    private var showsWordsBox: Bool {
        voice.handsFree && (voice.phase == .listening || voice.phase == .transcribing)
    }

    private var wordsBox: some View {
        let words = voice.liveWords.text
        return Text(words ?? (voice.takeHeardSpeech ? "…" : "Your words show here as you talk."))
            .font(.body)
            .foregroundStyle(words == nil ? .tertiary : .primary)
            .lineLimit(4)
            .truncationMode(.head)
            .frame(maxWidth: .infinity, minHeight: MessageBox.lineHeight, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(MessageBox.shape.fill(Color(.tertiarySystemFill)))
            .padding(.horizontal, 12)
            .animation(.easeOut(duration: 0.15), value: words)
            .accessibilityIdentifier("voiceMode.liveWords")
    }

    /// The answer being read, while it is read (never Walnut's own line about a card).
    private var shownReading: VoiceReading? {
        guard voice.handsFree, voice.phase == .speaking, let reading = voice.speaker.reading,
              !VoiceModeController.isOwnLine(reading.id), !reading.text.isEmpty else { return nil }
        return reading
    }

    /// Where the person cut the voice, as the line was then.
    private var stoppedReading: VoiceReading? { voice.phase == .speaking ? nil : voice.stoppedReading }

    private func readingBox(_ reading: VoiceReading) -> some View {
        // Chinese takes about twice the width a letter does: half as many characters.
        let wide = reading.text.unicodeScalars.contains { (0x3040...0x9FFF).contains($0.value) }
        let window = reading.window(back: wide ? 30 : 60, ahead: wide ? 45 : 90)
        let said = Text(window.said).foregroundStyle(.primary)
        let saying = Text(window.saying).foregroundStyle(palette.accent).fontWeight(.semibold)
        let toSay = Text(window.toSay).foregroundStyle(.secondary)
        return Text("\(said)\(saying)\(toSay)")
            .font(.body)
            // Three lines always, so the bar does not jump from sentence to sentence.
            .lineLimit(3, reservesSpace: true)
            .frame(maxWidth: .infinity, minHeight: MessageBox.lineHeight, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(MessageBox.shape.fill(Color(.tertiarySystemFill)))
            .padding(.horizontal, 12)
            // One steady label: the words change with every word said, and VoiceOver
            // would read them over the voice.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(stoppedReading != nil ? "Stopped reading here" : "Reading the answer")
            // Where the voice is: the words being said now (read only when focused).
            .accessibilityValue(window.saying.trimmingCharacters(in: .whitespacesAndNewlines))
            .accessibilityIdentifier(stoppedReading != nil ? "voiceMode.stoppedReading" : "voiceMode.reading")
    }

    static func clock(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /// What was said but not sent: the words (never a code or a password, CredentialText; Send again
    /// sends them whole), Send again, Discard.
    private func unsentRow(_ text: String) -> some View {
        VStack(spacing: 6) {
            Text("Not sent: \u{201C}\(CredentialText.credentialFreeHead(text))\u{201D}")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(3)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                Button("Send again") { Task { await voice.retryUnsent() } }
                    .buttonStyle(.walnut(.primary, size: .small))
                    .accessibilityIdentifier("voiceMode.sendAgain")
                Button("Discard", role: .destructive) { voice.discardUnsent() }
                    .buttonStyle(.walnut(.destructive, size: .small))
                    .accessibilityIdentifier("voiceMode.discardUnsent")
            }
        }
        .padding(.horizontal, 12)
    }

    // MARK: - Buttons

    private var micButton: some View {
        let phase = voice.phase
        return Button {
            Task { await voice.micTapped() }
        } label: {
            ZStack {
                Circle()
                    .fill(phase == .listening ? Theme.danger : palette.accent)
                if phase == .transcribing {
                    ProgressView()
                        .tint(palette.onTint)
                } else {
                    Image(systemName: micGlyph)
                        .font(.system(size: micSize * 0.38, weight: .semibold))
                        .foregroundStyle(palette.onTint)
                }
            }
            .frame(width: micSize, height: micSize)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(phase == .transcribing)
        .accessibilityLabel(micLabel)
        .accessibilityIdentifier("voiceMode.mic")
    }

    private var micGlyph: String {
        guard voice.phase == .listening else { return "mic.fill" }
        // Hands-free before any words: the key pauses listening.
        return voice.handsFree && !voice.takeHeardSpeech && !voice.takeHeardSoftVoice ? "pause.fill" : "arrow.up"
    }

    private var micLabel: String {
        guard voice.phase == .listening else { return "Talk" }
        // Any words the detector missed are still sent (`handsFreeMicTapped`).
        return voice.handsFree && !voice.takeHeardSpeech && !voice.takeHeardSoftVoice ? "Stop listening, sending any words" : "Send what you said"
    }

    @ViewBuilder
    private var trailingButton: some View {
        switch voice.phase {
        case .listening:
            sideButton(systemImage: "xmark", label: "Cancel recording", identifier: "voiceMode.cancel") {
                voice.cancelTake()
            }
        case .speaking:
            sideButton(systemImage: "stop.fill", label: "Stop reading", identifier: "voiceMode.stop") {
                voice.stopSpeaking()
            }
        default:
            sideButton(
                systemImage: "arrow.counterclockwise", label: "Read the last answer again",
                identifier: "voiceMode.replay"
            ) {
                Task { await voice.replay() }
            }
            .disabled(voice.lastAnswer == nil || voice.phase == .transcribing)
            .opacity(voice.lastAnswer == nil ? 0.4 : 1)
        }
    }

    private func sideButton(
        systemImage: String, label: String, identifier: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(Theme.Glyph.lg.font(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 44, height: 44)
                .background(Color(.tertiarySystemFill), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }
}
