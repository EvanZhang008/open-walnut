import SwiftUI

// Walnut's own speech-to-text for a text box that is not the chat composer.
//
// The same `VoiceRecorder` the chat composer drives (record to a preserved m4a,
// upload, the server's engine transcribes mixed Chinese and English), and the
// same conventions: a mic glyph in a round key beside send, a recording row that
// REPLACES the input with cancel on the left and stop on the right, the
// recorder's own sentences for a denied microphone or a failed transcription,
// and saved takes offered back with Retry and Discard. The keyboard's dictation
// is no substitute: it mangles mixed-language speech, which is why these exist.
//
// Every control is a 44pt target whatever its glyph's size, and the glyphs grow
// with Dynamic Type up to that size. At the accessibility text sizes the
// notices put their buttons on a row of their own and scroll inside a capped
// height, so the reply box under them never leaves the screen.
//
// Used by the letter reply box. The chat composer (ComposerView.swift) keeps its
// own mic and recording row, and shows its voice notices with `VoiceNoticeRows`,
// so a change to the notices changes both boxes.

/// The smallest target a finger can reliably hit.
let voiceControlTarget: CGFloat = 44

/// Walnut's ONE message input box, the same look as the web app's
/// (web/src/styles/input-box.css): every box a person types a message in (the
/// chat composer's card, the letter reply, the dictation boxes) takes its
/// corner and one-line height from here, and every mic, send and stop key in
/// one draws `keyShape`, a circle, and a key with a word on it (Queue) the
/// capsule of the same height. The box's corner is rounded, never a capsule:
/// a capsule turns into an oval once the text wraps, and one shape keeps every
/// box alike. The keys stay round, never square. Send is the palette's accent with its `onTint`, a grey fill when there
/// is nothing to send; in a chat the palette is the chat's grey (`WalnutPalette`). Form fields (settings, search, task editors) are not
/// message boxes and keep their own style.
enum MessageBox {
    /// The box's corner: rounded, never a capsule (the web's `--input-radius`, 12).
    static let cornerRadius: CGFloat = 12
    /// One line of a box: a finger's height, the height of the keys' targets.
    static let lineHeight: CGFloat = voiceControlTarget
    /// A key's drawn size at the default text size (`VoiceGlyphSeat` grows it
    /// with the text, up to the target). Its target stays `voiceControlTarget`.
    static let keySize: CGFloat = 32
    static var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    }

    /// What it stands on: a step off the page and off a card alike, in the dark too (the system's
    /// secondary grey there is a card's own, so the box had no edge on one).
    static let ground = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .tertiarySystemFill : .secondarySystemBackground })

    /// Every key (mic, send, stop) is a circle, as on the web.
    static var keyShape: Circle { Circle() }

    /// A key wider than tall (a word on it): the circle stretched to a capsule.
    static var wideKeyShape: Capsule { Capsule() }
}

/// How a message box stands on what is under it.
enum MessageBoxEdge {
    /// The grey ground, no line.
    case filled
    /// The page's own ground in a thin line.
    case outlined
    /// A row of something that has its own line.
    case bare
}

/// The ground of a message box (`MessageBox`), one for the box at rest and in use.
struct MessageBoxGround: View {
    var edge = MessageBoxEdge.filled

    var body: some View {
        switch edge {
        case .filled: MessageBox.shape.fill(MessageBox.ground)
        case .outlined:
            Theme.Radius.shape(Theme.Radius.card).fill(Color(uiColor: .systemBackground))
                .overlay { Theme.Radius.shape(Theme.Radius.card).strokeBorder(Theme.Chat.outline, lineWidth: 1) }
        case .bare: Rectangle().fill(.clear).contentShape(Rectangle())
        }
    }
}

/// A key's glyph seat that grows with the text size, capped at the target size.
struct VoiceGlyphSeat {
    let scaled: CGFloat
    var diameter: CGFloat { min(max(scaled, MessageBox.keySize), voiceControlTarget) }
    var glyphSize: CGFloat { diameter * 0.47 }
    var target: CGFloat { max(diameter, voiceControlTarget) }
}

/// The mic. Idle: the glyph. Transcribing: a spinner in the same seat.
struct VoiceMicButton: View {
    let voice: VoiceRecorder
    let identifier: String
    @ScaledMetric(relativeTo: .body) private var seat: CGFloat = MessageBox.keySize
    @Environment(\.walnutPalette) private var palette

    var body: some View {
        let size = VoiceGlyphSeat(scaled: seat)
        if voice.state == .transcribing {
            // Not inside the disabled button: a disabled plain button draws its
            // label at about 45% opacity, which faded the tinted spinner to
            // 1.9:1 (2026-10-27 v7 gate). The app's tint at full strength:
            // 5.84:1 light, 5.3:1 on dark grey.
            ProgressView()
                .controlSize(.small)
                .tint(palette.tint)
                .frame(width: size.diameter, height: size.diameter)
                .frame(width: size.target, height: size.target)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Transcribing")
                .accessibilityIdentifier(identifier)
        } else {
            Button {
                Task { _ = await voice.start() }
            } label: {
                Image(systemName: "mic.fill")
                    .font(.system(size: size.glyphSize, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: size.diameter, height: size.diameter)
                    .background(Color(.tertiarySystemFill), in: MessageBox.keyShape)
                    .frame(width: size.target, height: size.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(voice.state != .idle)
            .accessibilityLabel("Voice input")
            .accessibilityIdentifier(identifier)
        }
    }
}

/// Recording in progress: cancel (drops the take), pulsing dot and elapsed time,
/// stop (transcribes into the field). Same layout as the chat composer's row.
struct VoiceRecordingBar: View {
    let voice: VoiceRecorder
    let idPrefix: String
    let onCancel: () -> Void
    let onStop: () -> Void
    /// Send beside Stop, for a box whose words leave through a Send: stops, waits
    /// for the words, then sends the whole box (`DictationSendGate`).
    var onSend: (() -> Void)?
    @ScaledMetric(relativeTo: .body) private var seat: CGFloat = MessageBox.keySize
    @Environment(\.walnutPalette) private var palette

    var body: some View {
        let size = VoiceGlyphSeat(scaled: seat)
        HStack(spacing: 8) {
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.system(size: size.glyphSize, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: size.diameter, height: size.diameter)
                    .background(Color(.tertiarySystemFill), in: MessageBox.keyShape)
                    .frame(width: size.target, height: size.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel recording")
            .accessibilityIdentifier("\(idPrefix).voiceCancel")

            VoiceRecordingIndicator(elapsed: voice.elapsed, identifier: "\(idPrefix).voiceRecordingCaption")
                .frame(maxWidth: .infinity, alignment: .leading)

            Button(action: onStop) {
                Image(systemName: "checkmark")
                    .font(.system(size: size.glyphSize, weight: .semibold))
                    .foregroundStyle(palette.onTint)
                    .frame(width: size.diameter, height: size.diameter)
                    .background(palette.accent, in: MessageBox.keyShape)
                    .frame(width: size.target, height: size.target)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Stop and insert the text")
            .accessibilityIdentifier("\(idPrefix).voiceStop")

            if let onSend {
                Button(action: onSend) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: size.glyphSize * 1.1, weight: .semibold))
                        .foregroundStyle(palette.onTint)
                        .frame(width: size.diameter, height: size.diameter)
                        .background(palette.accent, in: MessageBox.keyShape)
                        .frame(width: size.target, height: size.target)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Stop and send")
                .accessibilityIdentifier("\(idPrefix).voiceSend")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
    }
}

/// Pulsing red dot + elapsed time + "Recording…". Never truncated: when the time
/// and the word do not fit on one line (the accessibility sizes), the word goes
/// under the time.
struct VoiceRecordingIndicator: View {
    let elapsed: TimeInterval
    let identifier: String
    @Environment(\.scenePhase) private var scenePhase
    @State private var phase = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                dot
                time
                label
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    dot
                    time
                }
                label
            }
        }
        .onAppear { phase = scenePhase == .active }
        .onChange(of: scenePhase) { _, phaseState in phase = phaseState == .active }
    }

    private var dot: some View {
        Circle()
            .fill(Theme.danger)
            .frame(width: 10, height: 10)
            .opacity(phase ? 0.35 : 1)
            .animation(
                scenePhase == .active ? .easeInOut(duration: 0.7).repeatForever(autoreverses: true) : nil,
                value: phase
            )
    }

    private var time: some View {
        Text(Self.timeString(elapsed))
            .font(.callout.monospacedDigit().weight(.medium))
            .fixedSize()
    }

    private var label: some View {
        Text("Recording…")
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize()
            .accessibilityIdentifier(identifier)
    }

    static func timeString(_ elapsed: TimeInterval) -> String {
        let s = Int(elapsed)
        return String(format: "%d:%02d", s / 60, s % 60)
    }
}

/// What the recorder has to say, above the input: its error sentence (the
/// denied microphone, a failed transcription), then any saved takes, offered
/// back with Retry and Discard. Recovered text goes to `onRecovered`, which
/// puts it in the field for review, never straight out.
///
/// The notices never take the screen: past `maxHeight` they scroll, so the field,
/// the mic and send below them stay where a finger can reach them. At the
/// accessibility sizes each notice is one short sentence (`VoiceNoticeCopy`)
/// with its buttons right under it, so it fits without scrolling; the full
/// sentence is what VoiceOver reads.
///
/// A failed transcription and the take it saved are ONE notice: the error
/// sentence already says the recording was saved, and a second row saying "1
/// recording saved" was the same news twice. The same goes for a take the
/// recorder gave up on: its sentence ("Couldn't transcribe that recording...")
/// and the "1 recording couldn't be transcribed" row are one notice with that
/// row's Discard (r5 gate follow-up). `errorHome` decides which.
///
/// The sentences are the label colour (the secondary grey measured 3.39:1 on the
/// bar), and every action is a capsule like the reply line's Retry and Edit.
struct VoiceNoticeRows: View {
    let voice: VoiceRecorder
    let idPrefix: String
    /// Voice mode listens nearly all the time: its kept takes show then too, with why they were not
    /// sent, and its Retry makes the take being recorded give way first.
    var whileRecording = false
    var why: String?
    var retry: ((_ includeRetired: Bool) async -> Void)?
    let onRecovered: (String) -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openURL) private var openURL
    @Environment(\.walnutPalette) private var palette

    /// The notices' own height, measured, so the frame around them is exactly
    /// that up to `maxHeight`.
    @State private var naturalHeight: CGFloat = 0
    /// The width they are given: a card's field is far narrower than the chat's box.
    @State private var width: CGFloat = 0
    /// Under this, the sentence beside its buttons is a column of single words.
    static let sideBySideWidth: CGFloat = 300

    /// The tallest the notices get before they scroll: more at the
    /// accessibility sizes, where the text is the size the human chose.
    static let maxHeight: CGFloat = 180
    static let accessibilityMaxHeight: CGFloat = 300

    private var maxHeight: CGFloat { stacked ? Self.accessibilityMaxHeight : Self.maxHeight }

    private var stacked: Bool { dynamicTypeSize.isAccessibilitySize || (width > 0 && width < Self.sideBySideWidth) }

    private var showsKept: Bool { voice.state == .idle || whileRecording && voice.state == .recording }
    private var showsPending: Bool { showsKept && voice.pendingCount > 0 }
    private var showsFailed: Bool { showsKept && voice.failedCount > 0 }

    /// Where the recorder's error is shown: on its own, or as one notice with the
    /// row it is about.
    enum ErrorHome: Equatable {
        case alone
        /// About a take that is saved and waiting: one notice with its Retry and Discard.
        case savedTake
        /// About a take the recorder gave up on: one notice with its Discard.
        case retiredTake
    }

    /// Pure, so the merge is unit-tested against the recorder's real sentences.
    nonisolated static func errorHome(_ message: String, showsPending: Bool, showsFailed: Bool) -> ErrorHome {
        if showsPending, VoiceNoticeCopy.savedCore(message) != nil { return .savedTake }
        if showsFailed, VoiceNoticeCopy.retiredCore(message) != nil { return .retiredTake }
        return .alone
    }

    private func home(of message: String) -> ErrorHome {
        Self.errorHome(message, showsPending: showsPending, showsFailed: showsFailed)
    }

    /// The plain rows' X: hidden while the count is the one it closed (a new take, or one taken
    /// away, shows the row again). Only the row goes: the takes stay saved, and the row is back the
    /// next time this box opens (audio is never lost).
    @State private var closedPending: [Int]?
    @State private var closedFailed: [Int]?

    private var pendingRowShown: Bool { showsPending && [voice.pendingCount, voice.pendingDrops] != closedPending }
    private var failedRowShown: Bool { showsFailed && [voice.failedCount, voice.failedDrops] != closedFailed }

    private var hasNotice: Bool { voice.errorMessage != nil || pendingRowShown || failedRowShown }

    var body: some View {
        if hasNotice {
            ScrollView {
                // The size the human chose, uncapped: capped at the second
                // accessibility size the notice read smaller than everything
                // around it at the largest (r4 gate, P2-5). The accessibility
                // sizes show the short sentence, so it still fits with its
                // buttons without a swipe.
                rows
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { naturalHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            // Say there is more to read when the notices are cut off.
            .scrollIndicatorsFlash(onAppear: true)
            .scrollDisabled(naturalHeight <= maxHeight)
            .frame(height: min(naturalHeight, maxHeight))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("\(idPrefix).voiceNotices")
        }
    }

    @ViewBuilder
    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let message = voice.errorMessage, home(of: message) == .savedTake {
                let copy = VoiceNoticeCopy.savedTake(error: message, count: voice.pendingCount)
                notice(
                    symbol: "waveform.badge.exclamationmark", copy: copy, textId: "\(idPrefix).voiceError",
                    closeID: "\(idPrefix).voiceErrorDismiss", onClose: dismissError
                ) {
                    retryPendingButton
                    discardPendingButton
                }
            } else {
                if let message = voice.errorMessage, home(of: message) == .alone {
                    notice(
                        symbol: "mic.slash", copy: VoiceNoticeCopy.error(message), textId: "\(idPrefix).voiceError",
                        closeID: "\(idPrefix).voiceErrorDismiss", onClose: dismissError
                    ) {
                        if message == VoiceRecorder.microphoneDeniedMessage,
                           let settings = URL(string: UIApplication.openSettingsURLString) {
                            ActionCapsuleButton(title: "Open Settings", identifier: "\(idPrefix).voiceOpenSettings") {
                                openURL(settings)
                            }
                        }
                    }
                }
                if pendingRowShown {
                    notice(
                        symbol: "waveform.badge.exclamationmark",
                        copy: VoiceNoticeCopy.pending(count: voice.pendingCount, why: why),
                        textId: "\(idPrefix).voicePendingRow",
                        closeID: "\(idPrefix).voicePendingDismiss", closeLabel: "Hide: the recording stays saved",
                        onClose: { closedPending = [voice.pendingCount, voice.pendingDrops] }
                    ) {
                        retryPendingButton
                        discardPendingButton
                    }
                }
            }
            if showsFailed {
                if let message = voice.errorMessage, home(of: message) == .retiredTake {
                    // Dismiss leaves the plain row below, so the takes are still offered.
                    let copy = VoiceNoticeCopy.retiredTake(error: message, count: voice.failedCount)
                    notice(
                        symbol: "waveform.slash", copy: copy, textId: "\(idPrefix).voiceError",
                        closeID: "\(idPrefix).voiceErrorDismiss", onClose: dismissError
                    ) {
                        failedButtons
                    }
                } else if failedRowShown {
                    notice(
                        symbol: "waveform.slash",
                        copy: VoiceNoticeCopy.failed(count: voice.failedCount),
                        textId: "\(idPrefix).voiceFailedRow",
                        closeID: "\(idPrefix).voiceFailedDismiss", closeLabel: "Hide: the recordings stay saved",
                        onClose: { closedFailed = [voice.failedCount, voice.failedDrops] }
                    ) {
                        failedButtons
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }

    /// A given-up take's actions: Try again only for takes the attempt ceiling
    /// retired (nothing judged that audio), and Discard.
    @ViewBuilder
    private var failedButtons: some View {
        if voice.recoverableFailedCount > 0 {
            ActionCapsuleButton(
                title: "Try again", prominent: false, identifier: "\(idPrefix).voiceRetryFailed"
            ) {
                runRetry(includeRetired: true)
            }
        }
        ActionCapsuleButton(title: "Discard", prominent: false, identifier: "\(idPrefix).voiceDiscardFailed") {
            Task { await voice.discardFailed() }
        }
    }

    private var retryPendingButton: some View {
        ActionCapsuleButton(title: "Retry", identifier: "\(idPrefix).voiceRetry") {
            runRetry(includeRetired: false)
        }
    }

    private func runRetry(includeRetired: Bool) {
        Task {
            if let retry { return await retry(includeRetired) }
            if let text = await voice.retryPending(includeRetired: includeRetired) { onRecovered(text) }
        }
    }

    private var discardPendingButton: some View {
        Button {
            Task { await voice.discardPending() }
        } label: {
            Image(systemName: "trash").font(.callout).foregroundStyle(palette.tint).modifier(VoiceTarget())
        }
        .accessibilityLabel("Discard saved recordings")
        .accessibilityIdentifier("\(idPrefix).voiceDiscardPending")
    }

    private func dismissError() { voice.errorMessage = nil }

    /// One notice: glyph and sentence, then its buttons, then its X (`NoticeCloseButton`, standing
    /// in the row like the keys beside it, so every notice's actions end at the same column: a
    /// Discard next to the screen edge jumped 50pt when an X beside it came and went, build 84
    /// gate). The error's X puts the sentence away; a plain row's X hides that row while its count
    /// holds, and the takes stay saved. Side by side at the usual sizes; in a
    /// narrow box and at the accessibility sizes the short sentence, with the buttons on rows of their
    /// own right under it, because beside a sentence that large they are squeezed
    /// into a column of single letters. The rows wrap: an "Open Settings" capsule
    /// and a dismiss side by side were wider than the screen (build 84 gate, P2).
    @ViewBuilder
    private func notice<Buttons: View>(
        symbol: String, copy: VoiceNoticeCopy, textId: String,
        closeID: String, closeLabel: String = "Dismiss", onClose: @escaping () -> Void,
        @ViewBuilder buttons: () -> Buttons
    ) -> some View {
        let close = NoticeCloseButton(closeID, label: closeLabel, reach: 0, action: onClose)
        let sentence = HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).font(.caption2).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(stacked ? copy.short : copy.full)
                .font(.caption)
                .foregroundStyle(Color(.label))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(copy.full)
                .accessibilityIdentifier(textId)
        }
        if stacked {
            VStack(alignment: .leading, spacing: 2) {
                sentence.padding(.top, 6)
                WrappingRow(spacing: 8, lineSpacing: 2) {
                    buttons()
                    close
                }
            }
            .padding(.horizontal, 16)
        } else {
            HStack(spacing: 6) {
                sentence
                buttons()
                close
            }
            .padding(.leading, 16)
            .padding(.trailing, 6)
        }
    }
}

/// Views left to right, starting a new line when the next one does not fit the
/// width offered. Each line's views are centred on one another, and a view wider
/// than the whole line is offered the line's width (it wraps or truncates there)
/// instead of running past the edge.
struct WrappingRow: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 2

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = Self.lines(fitting: proposal.width ?? .infinity, subviews, spacing: spacing)
        let width = lines.map(\.width).max() ?? 0
        let height = lines.map(\.height).reduce(0, +) + lineSpacing * CGFloat(max(lines.count - 1, 0))
        return CGSize(width: proposal.width.map { min(width, $0) } ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for line in Self.lines(fitting: bounds.width, subviews, spacing: spacing) {
            var x = bounds.minX
            for index in line.indices {
                let size = Self.size(of: subviews[index], fitting: bounds.width)
                subviews[index].place(
                    at: CGPoint(x: x, y: y + (line.height - size.height) / 2),
                    anchor: .topLeading, proposal: ProposedViewSize(size)
                )
                x += size.width + spacing
            }
            y += line.height + lineSpacing
        }
    }

    struct Line: Equatable {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    /// Pure over the views' sizes, so the wrapping is unit-tested.
    nonisolated static func lines(fitting maxWidth: CGFloat, sizes: [CGSize], spacing: CGFloat) -> [Line] {
        var lines: [Line] = []
        var line = Line()
        for (index, size) in sizes.enumerated() {
            if !line.indices.isEmpty, line.width + spacing + size.width > maxWidth {
                lines.append(line)
                line = Line()
            }
            line.width = line.indices.isEmpty ? size.width : line.width + spacing + size.width
            line.height = max(line.height, size.height)
            line.indices.append(index)
        }
        if !line.indices.isEmpty { lines.append(line) }
        return lines
    }

    private static func lines(fitting maxWidth: CGFloat, _ subviews: Subviews, spacing: CGFloat) -> [Line] {
        lines(fitting: maxWidth, sizes: subviews.map { size(of: $0, fitting: maxWidth) }, spacing: spacing)
    }

    /// The view's own size, or the size it takes at the line's width when its own is wider.
    private static func size(of subview: LayoutSubview, fitting maxWidth: CGFloat) -> CGSize {
        let ideal = subview.sizeThatFits(.unspecified)
        guard maxWidth.isFinite, ideal.width > maxWidth else { return ideal }
        return subview.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
    }
}

/// The words of one voice notice: the full sentence, and the short one the
/// accessibility sizes show. Pure, so every notice's copy is unit-tested.
struct VoiceNoticeCopy: Equatable {
    let full: String
    let short: String

    /// The recorder's endings for an error whose take was kept for a retry.
    static let savedSuffixes = VoiceRecorder.keptTakeEndings

    /// `message` without its saved-take ending, or nil when it has none.
    static func savedCore(_ message: String) -> String? {
        for suffix in savedSuffixes where message.hasSuffix(suffix) {
            return String(message.dropLast(suffix.count))
        }
        return nil
    }

    static func savedCount(_ count: Int) -> String {
        count == 1 ? "Recording saved." : "\(count) recordings saved."
    }

    /// The one short sentence for saved takes waiting to be transcribed. Two
    /// lines at the largest text size; the glyph says it is a recording.
    static func savedShort(_ count: Int) -> String {
        count == 1 ? "Saved, not transcribed." : "\(count) saved, not transcribed."
    }

    /// A failed transcription and the take(s) waiting for Retry, as one sentence
    /// pair: why, then how many are saved.
    static func savedTake(error: String, count: Int) -> VoiceNoticeCopy {
        let core = savedCore(error) ?? error
        return .init(
            full: "\(core) \(savedCount(count))",
            short: savedShort(count)
        )
    }

    /// The recorder's endings for an error about a take it gave up on: the advice
    /// after the sentence that says the take cannot be transcribed.
    static let retiredSuffixes = VoiceRecorder.givenUpTakeEndings

    /// `message` without its given-up ending, or nil when it has none.
    static func retiredCore(_ message: String) -> String? {
        for suffix in retiredSuffixes where message.hasSuffix(suffix) {
            return String(message.dropLast(suffix.count))
        }
        return nil
    }

    /// A take the recorder gave up on and the row of such takes, as one notice.
    /// The recorder's own sentence when it speaks for all of them (one take, or a
    /// sentence that already gives the count). Otherwise one sentence for all of
    /// them: "Couldn't transcribe that recording. 2 recordings kept." read as if
    /// one take had been kept twice (build 84 gate, P3).
    static func retiredTake(error: String, count: Int) -> VoiceNoticeCopy {
        let speaksForAll = count <= 1 || error.hasPrefix("\(count) ")
        return .init(
            full: speaksForAll ? error : "Couldn't transcribe \(count) recordings. They are kept.",
            short: count <= 1 ? "Could not transcribe." : "\(count) could not be transcribed."
        )
    }

    /// `why`: what is known of why they were not sent.
    static func pending(count: Int, why: String? = nil) -> VoiceNoticeCopy {
        if let why { return .init(full: "\(why) \(savedCount(count))", short: savedShort(count)) }
        return .init(
            full: count == 1
                ? "1 recording saved. Transcription is pending."
                : "\(count) recordings saved. Transcription is pending.",
            short: savedShort(count)
        )
    }

    static func failed(count: Int) -> VoiceNoticeCopy {
        .init(
            full: count == 1 ? "1 recording couldn't be transcribed" : "\(count) recordings couldn't be transcribed",
            // Not the merged notice's "Could not transcribe.": at the
            // accessibility sizes the two read the same (build 84 gate, P2).
            short: count == 1 ? "1 recording not transcribed." : "\(count) recordings not transcribed."
        )
    }

    static func error(_ message: String) -> VoiceNoticeCopy {
        if message == VoiceRecorder.microphoneDeniedMessage {
            return .init(full: message, short: "Microphone is off.")
        }
        return .init(full: message, short: firstSentence(message))
    }

    /// Up to and including the first ". ", or the whole text.
    static func firstSentence(_ text: String) -> String {
        guard let end = text.range(of: ". ") else { return text }
        return String(text[..<end.lowerBound]) + "."
    }
}

/// A capsule you can see, inside a 44pt target you can hit. The reply line's
/// Retry and Edit, and the voice notices' actions, are all this, so an action
/// never looks like a label (the notices' plain grey words did).
struct ActionCapsuleButton: View {
    let title: String
    var prominent = true
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ActionCapsuleLabel(title: title, prominent: prominent)
                .frame(minWidth: voiceControlTarget, minHeight: voiceControlTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityIdentifier(identifier)
    }
}

/// The capsule itself, also used as the invisible size of a busy button row.
struct ActionCapsuleLabel: View {
    let title: String
    var prominent = true
    @Environment(\.walnutPalette) private var palette

    var body: some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .foregroundStyle(prominent ? palette.onTint : palette.tint)
            // Words on the fill: the palette's fill for words (4.5:1 in a chat's dark too).
            .background(prominent ? palette.keyFill : palette.tintSoft, in: Capsule())
    }
}

/// At least 44pt each way, whatever the label.
private struct VoiceTarget: ViewModifier {
    func body(content: Content) -> some View {
        content
            .lineLimit(1)
            .fixedSize()
            .frame(minWidth: voiceControlTarget, minHeight: voiceControlTarget)
            .contentShape(Rectangle())
    }
}
