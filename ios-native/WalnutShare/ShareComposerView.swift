import SwiftUI

/// The share sheet: the shared pictures, who they go to (the CEO unless the person picks someone
/// else), a message box with Walnut's mic, and Send.
struct ShareComposerView: View {
    @Bindable var model: ShareComposerModel
    let close: () -> Void

    @State private var picking = false
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Walnut")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        if model.phase != .sent && model.phase != .sending && !isKept {
                            Button("Cancel") { model.dictation.cancel(); close() }
                                .accessibilityIdentifier("share.cancel")
                        }
                    }
                }
                .navigationDestination(isPresented: $picking) {
                    ShareRecipientList(model: model) { picked in
                        model.recipient = picked
                        picking = false
                    }
                }
        }
        .tint(Theme.tint)
    }

    private var isKept: Bool { if case .kept = model.phase { true } else { false } }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .notPaired:
            ShareNotice(
                symbol: "link", title: "Connect Walnut first",
                text: "Open Walnut on this iPhone and connect it to your Walnut. Then share again.",
                id: "share.notPaired", done: close
            )
        case .sent:
            ShareNotice(
                symbol: "checkmark.circle.fill", title: "Sent to \(model.recipient.displayName)",
                text: nil, id: "share.sent", done: nil
            )
            .task {
                try? await Task.sleep(for: .milliseconds(900))
                close()
            }
        case .kept(let why):
            ShareNotice(symbol: "tray.and.arrow.down", title: "Kept on this iPhone", text: why, id: "share.kept", done: close)
        case .ready, .sending:
            form
        }
    }

    private var form: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.lg) {
                if !model.images.isEmpty { pictures }
                if model.skipped > 0 {
                    note(model.skipped == 1 ? "One picture could not be read, so it is left out." : "\(model.skipped) pictures could not be read, so they are left out.")
                }
                recipientRow
                messageBox
                if let failure = model.failure { note(failure, danger: true).accessibilityIdentifier("share.failure") }
                if let words = model.dictation.note {
                    HStack(spacing: Theme.Space.md) {
                        note(words).accessibilityIdentifier("share.dictationNote")
                        if model.dictation.kept != nil {
                            Spacer(minLength: 0)
                            Button("Retry") {
                                model.dictation.retry(client: model.client) { model.appendDictated($0) }
                            }
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.tint)
                            .frame(minWidth: Theme.Control.target, minHeight: Theme.Control.target)
                            .contentShape(Rectangle())
                            .buttonStyle(.plain)
                            .accessibilityLabel("Retry the recording")
                            .accessibilityIdentifier("share.dictationRetry")
                        }
                    }
                }
            }
            .padding(Theme.Space.lg)
        }
        .background(Color(.systemGroupedBackground))
        .scrollDismissesKeyboard(.interactively)
    }

    private var pictures: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Space.sm) {
                ForEach(Array(model.images.enumerated()), id: \.element.id) { index, image in
                    ComposerPicture(image: image, size: 88, shape: Theme.Radius.shape(Theme.Radius.md))
                        .overlay(alignment: .topTrailing) {
                            if model.phase == .ready {
                                Button { model.removeImage(image.id) } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.55)) // ui-standard-ok: a remove badge over a photo, readable on any picture
                                        .font(.title3)
                                        .frame(width: Theme.Control.target, height: Theme.Control.target, alignment: .topTrailing)
                                }
                                .accessibilityLabel("Remove picture \(index + 1)")
                                .accessibilityIdentifier("share.removeImage.\(index)")
                            }
                        }
                        .accessibilityLabel("Picture \(index + 1)")
                        .accessibilityIdentifier("share.image.\(index)")
                }
            }
        }
    }

    private var recipientRow: some View {
        Button { typing = false; picking = true } label: {
            HStack(spacing: Theme.Space.md) {
                Text("To").foregroundStyle(Theme.secondaryOnCard)
                RecipientMark(kind: model.recipient.kind)
                Text(model.recipient.displayName)
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: Theme.Space.sm)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.secondaryOnCard)
            }
            .padding(.horizontal, Theme.Space.lg)
            .frame(minHeight: Theme.Control.height)
            .background(Color(.secondarySystemGroupedBackground), in: Theme.Radius.shape(Theme.Radius.md))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(model.phase != .ready)
        .accessibilityLabel("To \(model.recipient.displayName)")
        .accessibilityHint("Choose who gets this")
        .accessibilityIdentifier("share.recipient")
    }

    private var messageBox: some View {
        VStack(alignment: .trailing, spacing: Theme.Space.sm) {
            TextField("", text: $model.text, axis: .vertical) // ui-standard-ok: the share extension cannot host the app's ReplyBox (it needs the app's stores); same corner and keys
                .lineLimit(4...12)
                .focused($typing)
                .disabled(model.phase != .ready || model.dictation.state != .idle)
                .accessibilityLabel("Message")
                .accessibilityIdentifier("share.message")
            HStack(spacing: Theme.Space.md) {
                if model.dictation.state == .recording {
                    RecordingLine(elapsed: model.dictation.elapsed)
                } else if model.dictation.state == .transcribing {
                    ProgressView().controlSize(.small)
                    Text("Turning it into words").font(.footnote).foregroundStyle(Theme.secondaryOnCard)
                }
                Spacer(minLength: 0)
                micKey
                sendKey
            }
        }
        .padding(Theme.Space.md)
        .background(Color(.secondarySystemGroupedBackground), in: Theme.Radius.shape(Theme.Radius.md))
    }

    private var micKey: some View {
        let recording = model.dictation.state == .recording
        return Button {
            typing = false
            model.dictation.toggle(client: model.client) { model.appendDictated($0) }
        } label: {
            Image(systemName: recording ? "stop.fill" : "mic.fill")
                .font(.body.weight(.semibold))
                .foregroundStyle(recording ? Theme.onTint : Theme.tint)
                .frame(width: 32, height: 32)
                .background(recording ? Theme.danger : Theme.tintSoft, in: Circle())
                .frame(width: Theme.Control.target, height: Theme.Control.target)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(model.phase != .ready || model.dictation.state == .transcribing || model.dictation.state == .starting)
        .accessibilityLabel(recording ? "Stop and add the words" : "Dictate")
        .accessibilityIdentifier("share.mic")
    }

    private var sendKey: some View {
        Button { typing = false; Task { await model.send() } } label: {
            Group {
                if model.phase == .sending {
                    ProgressView().tint(Theme.onTint)
                } else {
                    Image(systemName: "arrow.up").font(.body.weight(.semibold))
                }
            }
            .foregroundStyle(model.canSend ? Theme.onTint : Color(.tertiaryLabel))
            .frame(width: 32, height: 32)
            .background(model.canSend || model.phase == .sending ? Theme.accent : Color(.tertiarySystemFill), in: Circle())
            .frame(width: Theme.Control.target, height: Theme.Control.target)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!model.canSend)
        .accessibilityLabel("Send to \(model.recipient.displayName)")
        .accessibilityIdentifier("share.send")
    }

    private func note(_ words: String, danger: Bool = false) -> some View {
        Text(words)
            .font(.footnote)
            .foregroundStyle(danger ? Theme.dangerText : Theme.secondaryOnCard)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The small round mark of who a share goes to: a person for the CEO and the VPs, a list for a task.
struct RecipientMark: View {
    let kind: ShareRecipient.Kind

    var body: some View {
        Image(systemName: kind == .task ? "checklist" : (kind == .ceo ? "person.fill" : "person.2.fill"))
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.tint)
            .frame(width: 28, height: 28)
            .background(Theme.tintSoft, in: Circle())
            .accessibilityHidden(true)
    }
}

/// A red dot and the take's time while the mic records.
private struct RecordingLine: View {
    let elapsed: TimeInterval

    var body: some View {
        HStack(spacing: Theme.Space.sm) {
            Circle().fill(Theme.danger).frame(width: 8, height: 8)
            Text(String(format: "%d:%02d", Int(elapsed) / 60, Int(elapsed) % 60))
                .font(.footnote.monospacedDigit().weight(.medium))
            Text("Listening").font(.footnote).foregroundStyle(Theme.secondaryOnCard)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("share.recording")
    }
}

/// One centred outcome: sent, kept for later, or not paired.
private struct ShareNotice: View {
    let symbol: String
    let title: String
    let text: String?
    let id: String
    let done: (() -> Void)?

    var body: some View {
        VStack(spacing: Theme.Space.md) {
            Image(systemName: symbol)
                .font(.largeTitle)
                .foregroundStyle(Theme.tint)
                .accessibilityHidden(true)
            Text(title).font(.headline).multilineTextAlignment(.center)
            if let text {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(Theme.secondaryOnCard)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let done {
                Button("Done", action: done)
                    .buttonStyle(.walnutPrimary)
                    .padding(.top, Theme.Space.sm)
                    .accessibilityIdentifier("share.done")
            }
        }
        .padding(Theme.Space.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}
