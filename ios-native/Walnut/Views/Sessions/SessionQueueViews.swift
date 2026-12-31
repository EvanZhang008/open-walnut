import SwiftUI

/// Which queued message the page is managing (a tap on a row of the strip or the list).
struct QueueRowRef: Identifiable, Equatable {
    let id: String
}

// MARK: - The strip above the composer

/// The messages sent to this session that have not reached its CLI: listed right above
/// the composer, where the person just typed them. A tap opens one to edit, send now or
/// withdraw; the cross withdraws it at once. Nothing is drawn while the queue is empty.
struct SessionQueueStrip: View {
    let queue: SessionQueueModel
    /// A turn runs: the rows wait for its end. Otherwise they are about to go out.
    let turnRunning: Bool
    let onOpen: (QueueRowRef) -> Void
    let onShowAll: () -> Void
    /// Put a message the person just withdrew back where it was.
    let onUndo: (WithdrawnQueuedMessage) -> Void
    /// The keyboard is up: the conversation above has little room, so the tray lists fewer rows.
    let keyboardUp: Bool

    /// Rows listed in the strip; the rest are one tap away in the list.
    static let visibleRows = 3

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// The chat's greys above a chat's composer (`WalnutPalette`).
    @Environment(\.walnutPalette) private var palette
    /// The tray's X: the queued rows it hid. The messages still go out; a row added or gone shows
    /// the tray again.
    @State private var closedTray: [String]?

    /// The tray shares the screen with the composer and the keyboard: at the accessibility
    /// sizes it lists one message and the rest are behind "Show all".
    private var shownRows: Int {
        if dynamicTypeSize.isAccessibilitySize { return keyboardUp ? 0 : 1 }
        // Large text and the keyboard leave the conversation almost nothing: the tray shrinks to its header.
        if keyboardUp { return dynamicTypeSize >= .xxLarge ? 0 : Self.visibleRowsWithKeyboard }
        return Self.visibleRows
    }

    static let visibleRowsWithKeyboard = 2

    /// At the accessibility sizes the keyboard leaves the conversation no room at all: the tray steps aside
    /// while the person types, and is back when the keyboard goes.
    private var trayShown: Bool {
        !queue.trayRows.isEmpty && !(dynamicTypeSize.isAccessibilitySize && keyboardUp)
            && queue.trayRows.map(\.id) != closedTray
    }

    var body: some View {
        if trayShown || queue.withdrawn != nil {
            // The offer to take a withdrawn message back sits ABOVE the tray, in a card of its own:
            // when it goes the rows below do not move, so no tap meant for Undo can land on a cross.
            VStack(spacing: 6) {
                if let gone = queue.withdrawn {
                    undoLine(gone)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .background(MessageBox.shape.fill(ComposerCard.fill))
                        .overlay(
                            MessageBox.shape
                                .strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5)
                        )
                }
                if trayShown {
                    trayCard
                }
            }
            .padding(.horizontal, ComposerCard.sideInset)
            .padding(.top, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("session.queue.strip")

        }
    }

    private var trayCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            ForEach(queue.trayRows.prefix(shownRows)) { row in
                rowView(row)
            }
            if queue.trayRows.count > shownRows {
                if shownRows == 0, let first = queue.trayRows.first {
                    // Squeezed to one line: the first message in words, and the way to the rest.
                    HStack(spacing: 8) {
                        Button { onOpen(QueueRowRef(id: first.id)) } label: {
                            Text(first.rowText)
                                .font(.subheadline)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                                // Centred in its 44 pt line (the Send key beside it sets it).
                                .walnutTouchTarget()
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(first.rowText)
                        .accessibilityHint(first.openHint)
                        .accessibilityIdentifier("session.queue.row.\(first.id)")
                        showAllButton
                    }
                    .padding(.horizontal, 14)
                } else {
                    showAllButton
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 14)
                }
            }
            if let notice = queue.notice {
                HStack(alignment: .center, spacing: 4) {
                    Text(notice)
                        .font(.caption)
                        .foregroundStyle(Theme.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("session.queue.notice")
                    NoticeCloseButton("session.queue.notice.close") { queue.notice = nil }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 8)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .background(
            MessageBox.shape.fill(ComposerCard.fill)
        )
        .overlay(
            MessageBox.shape
                .strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5)
        )
    }

    private var showAllButton: some View {
        Button {
            if queue.trayRows.count == 1, let only = queue.trayRows.first { onOpen(QueueRowRef(id: only.id)) } else { onShowAll() }
        } label: {
            // One message left behind the squeezed tray: "Show all 1" reads oddly, and what the button
            // opens for it is the edit sheet ("Open" for a row whose words cannot be changed).
            Text(queue.trayRows.count == 1 ? (queue.trayRows[0].canEdit ? "Edit" : "Open") : "Show all \(queue.trayRows.count)")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(palette.tint)
                .frame(minHeight: 36)
                .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("session.queue.showAll")
    }

    private var header: some View {
        // One line when it fits; the status drops under the title at large text sizes
        // instead of being cut short.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                titleGroup
                Spacer(minLength: 8)
                headline.lineLimit(1)
                sendAllButton
                trayClose
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    titleGroup
                    Spacer(minLength: 8)
                    trayClose
                }
                HStack(spacing: 8) {
                    headline
                    Spacer(minLength: 8)
                    sendAllButton
                }
            }
        }
        .foregroundStyle(Theme.secondaryOnCard)
        .padding(.horizontal, 14)
        .padding(.top, 9)
        .padding(.bottom, 3)
    }

    /// Hides the tray while its rows are these; the messages still go out.
    private var trayClose: some View {
        NoticeCloseButton("session.queue.close", label: "Hide: the messages still go out") {
            closedTray = queue.trayRows.map(\.id)
        }
    }

    /// The icon, the word and the count read as one; the status and the Send all button stay their own
    /// elements, so the button can be reached and activated by itself.
    private var titleGroup: some View {
        HStack(spacing: 6) { title }
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var title: some View {
        Image(systemName: "tray.full")
            .font(.caption.weight(.semibold))
        Text("Queued")
            .font(.subheadline.weight(.semibold))
        Text("\(queue.trayRows.count)")
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(palette.tintSoft, in: Capsule())
            .foregroundStyle(palette.tint)
    }

    /// Two or more messages a Stop held back, with nothing running: one tap puts them all in line again.
    @ViewBuilder
    private var sendAllButton: some View {
        if !turnRunning, queue.heldCount >= 2 {
            Button {
                guard queue.takeRowTap() else { return }
                Task { await queue.sendAllHeld() }
            } label: {
                Text("Send all")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(palette.tint)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(palette.tintSoft, in: Capsule())
                    .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("session.queue.sendAll")
        }
    }

    private var headline: some View {
        Text(queue.trayRows.headline(turnRunning: turnRunning))
            .font(.footnote)
            .accessibilityIdentifier("session.queue.headline")
    }

    private func undoLine(_ gone: WithdrawnQueuedMessage) -> some View {
        QueueUndoLine(queue: queue, gone: gone, onUndo: onUndo, identifier: "session.queue.undo")
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("session.queue.withdrawn")
    }

    private func rowView(_ row: SessionQueuedMessage) -> some View {
        HStack(spacing: 0) {
            Button {
                onOpen(QueueRowRef(id: row.id))
            } label: {
                HStack(alignment: .center, spacing: 8) {
                    QueuedRowThumbnails(paths: row.shownImagePaths)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.rowText)
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        if let note = row.statusNote {
                            Text(note)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(row.status == "processing" || row.queueStage == .written
                                                 ? Theme.doneText : Theme.needsText)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if row.canEdit {
                        Image(systemName: "pencil")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.secondaryOnCard)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.leading, 14)
                .padding(.vertical, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(row.rowText)
            .accessibilityHint(row.openHint)
            .accessibilityIdentifier("session.queue.row.\(row.id)")

            if row.status == "parked", !turnRunning, !queue.busyIds.contains(row.id) {
                // Nothing runs, so Send just puts it back in line: one tap, no sheet.
                Button {
                    guard queue.takeRowTap() else { return }
                    Task { _ = await queue.sendNow(row, interrupt: false) }
                } label: {
                    Text("Send")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(palette.tint)
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 32)
                        .background(palette.tintSoft, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                        .padding(.trailing, 4)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("session.queue.send.\(row.id)")
            }

            if queue.busyIds.contains(row.id) {
                ProgressView().controlSize(.small).frame(width: 44, height: 44)
            } else if row.canWithdraw {
                Button {
                    guard queue.takeRowTap() else { return }
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    Task { await queue.withdraw(row) }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .symbolRenderingMode(.hierarchical)
                        .foregroundStyle(Theme.secondaryOnCard)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Withdraw")
                .accessibilityIdentifier("session.queue.withdraw.\(row.id)")
            } else {
                Color.clear.frame(width: 14, height: 44)
            }
        }
    }
}

/// The pictures a queued message carries, as small thumbnails in front of its words. Loaded
/// the way the conversation loads a sent photo (`AttachmentLoader`, /api/v1/media in the
/// session's scope); a picture that cannot load shows a photo symbol. Nothing when it has none.
struct QueuedRowThumbnails: View {
    let paths: [String]
    /// Thumbnails drawn; more read as "+N".
    static let shown = 2
    static let side: CGFloat = 36

    var body: some View {
        if !paths.isEmpty {
            HStack(spacing: 4) {
                ForEach(Array(paths.prefix(Self.shown)), id: \.self) { path in
                    QueuedRowThumbnail(path: path)
                }
                if paths.count > Self.shown {
                    Text("+\(paths.count - Self.shown)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.secondaryOnCard)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(paths.count == 1 ? "1 photo" : "\(paths.count) photos")
        }
    }
}

private struct QueuedRowThumbnail: View {
    let path: String
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(Color(.secondarySystemBackground))
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            } else {
                Image(systemName: failed ? "photo.badge.exclamationmark" : "photo")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
        }
        .frame(width: QueuedRowThumbnails.side, height: QueuedRowThumbnails.side)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        // A picture whose machine was away is asked for again by itself (PictureRetry.swift).
        .loadsPicture(
            key: path,
            load: { [path] context in await AttachmentLoader.shared.load(for: path, context: context) },
            landed: { image = $0 },
            failed: { failed = true }
        )
    }
}

/// "Message withdrawn · Undo": shown over the strip and inside the full list, so the way back
/// is where the person's eyes are.
struct QueueUndoLine: View {
    let queue: SessionQueueModel
    let gone: WithdrawnQueuedMessage
    let onUndo: (WithdrawnQueuedMessage) -> Void
    let identifier: String
    @Environment(\.walnutPalette) private var palette

    var body: some View {
        HStack(spacing: 8) {
            Text(gone.earlier.isEmpty
                 ? (gone.wasSetAside ? "Withdrawn \u{00B7} Undo returns it to the box" : "Message withdrawn")
                 : "\(gone.earlier.count + 1) messages withdrawn")
                .font(.footnote)
                .foregroundStyle(Theme.secondaryOnCard)
            Spacer(minLength: 8)
            Button {
                queue.noteRowTap()
                queue.clearUndo()
                onUndo(gone)
            } label: {
                Text("Undo")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(palette.tint)
                    .frame(minWidth: 44, minHeight: 36)
                    .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)
            // The line goes now; the message stays withdrawn.
            NoticeCloseButton("\(identifier).close", reach: 4) { queue.clearUndo() }
        }
        .padding(.horizontal, 14)
    }
}

// MARK: - One queued message

/// Edit one queued message, send it now, or withdraw it. The row is read live from the
/// queue, so a message that started delivering (or was withdrawn elsewhere) closes the
/// sheet instead of offering a change the server would refuse.
struct SessionQueuedMessageSheet: View {
    let queue: SessionQueueModel
    let rowID: String
    /// A turn runs: Send now stops it first.
    let turnRunning: Bool

    @Environment(\.dismiss) private var dismiss
    @Environment(\.walnutPalette) private var palette
    @State private var text = ""
    @State private var seeded = false
    @State private var saving = false
    @State private var askDiscard = false
    /// Sending it now while a turn runs stops that turn: asked first, because the sheet's other
    /// buttons sit right beside it and a stop cannot be taken back.
    @State private var askInterrupt = false
    /// The words as the sheet opened with them: what the person has changed is measured against these, also
    /// after the row has left the queue.
    @State private var original = ""
    /// The row went out while the person had unsaved changes: their words are kept on screen until they
    /// choose what to do with them.
    @State private var strandedWords: String?
    @FocusState private var focused: Bool
    /// Save and Send now wait for words still being spoken or transcribed into the message
    /// (`DictationSendGate`).
    @State private var sendGate = DictationSendGate()

    private var row: SessionQueuedMessage? { queue.rows.first { $0.id == rowID } }

    /// The words were deleted: there is nothing to send (the saved ones would go out instead).
    private var emptied: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var changed: Bool {
        guard let row else { return false }
        return row.isChanged(by: text)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                if let row {
                    if row.isDecisionAck {
                        // A press, no words of his: there is nothing to change.
                        Text(row.rowText).font(.body).accessibilityIdentifier("session.queue.ack")
                    } else {
                        // Walnut's mic under the box: spoken words land after what is typed and are
                        // never saved or sent by themselves.
                        VoiceDictationField(
                            text: $text, surface: "queued-message:\(rowID)", box: "queued-message",
                            placement: .below, blocked: !row.canEdit || saving, refocus: { focused = true }
                        ) {
                            TextEditor(text: $text)
                                .focused($focused)
                                .font(.body)
                                .scrollContentBackground(.hidden)
                                .padding(10)
                                .frame(minHeight: 120, maxHeight: 220)
                                .background(MessageBox.ground, in: MessageBox.shape)
                                .disabled(!row.canEdit || saving)
                                .accessibilityIdentifier("session.queue.edit.text")
                        }
                    }

                    Text(caption(for: row))
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    if let notice = queue.notice {
                        Text(notice).font(.footnote).foregroundStyle(Theme.danger)
                    }

                    VStack(spacing: 10) {
                        if row.canSendNow {
                            Button {
                                // The words being spoken land first; then the interrupt is asked.
                                sendGate.send { _ in
                                    guard let row = self.row, !emptied else { return }
                                    if turnRunning { askInterrupt = true } else { Task { await sendNow(row) } }
                                }
                            } label: {
                                DictationSendLabel(
                                    gate: sendGate, title: turnRunning ? "Interrupt & send now" : "Send now",
                                    systemImage: "bolt.fill"
                                )
                                    .font(.body.weight(.semibold))
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.walnut(.secondary))
                            .tint(palette.tint)
                            .foregroundStyle(palette.tint)
                            .disabled(saving || queue.busyIds.contains(row.id)
                                      || (emptied && !sendGate.isDictating && !sendGate.isWaiting))
                            .accessibilityIdentifier("session.queue.sendNow")
                        }
                        if row.canWithdraw {
                            Button(role: .destructive) {
                                sendGate.cancelWait()
                                Task {
                                    saving = true
                                    await queue.withdraw(row)
                                    dismiss()
                                }
                            } label: {
                                Label("Withdraw", systemImage: "trash")
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.walnut(.destructive))
                            .tint(Theme.danger)
                            .foregroundStyle(Theme.dangerText)
                            .disabled(saving || queue.busyIds.contains(row.id))
                            .accessibilityIdentifier("session.queue.withdrawSheet")
                        }
                    }
                    Spacer(minLength: 0)
                } else if let words = strandedWords {
                    strandedView(words)
                } else {
                    ContentUnavailableView(
                        "No longer queued", systemImage: "checkmark.circle",
                        description: Text("This message went out or was withdrawn.")
                    )
                }
            }
            .padding(16)
            .navigationTitle("Queued message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        sendGate.cancelWait()
                        if changed || strandedWords != nil { askDiscard = true } else { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        sendGate.send { _ in
                            // Read again after a wait: the row may have gone out meanwhile.
                            guard let row = self.row, changed else { return }
                            Task { await save(row) }
                        }
                    } label: {
                        DictationSendLabel(gate: sendGate, title: "Save")
                    }
                    .disabled(saving || !(row?.canEdit ?? false)
                              || (!changed && !sendGate.isDictating && !sendGate.isWaiting))
                    .accessibilityIdentifier("session.queue.save")
                }
            }
        }
        .presentationBackground(Color(.systemBackground))
        .dictationSendGate(sendGate)
        .holdsNavigation(changed || strandedWords != nil || sendGate.isWaiting)
        .alert("Interrupt the agent?", isPresented: $askInterrupt) {
            Button("Keep waiting", role: .cancel) {}
            Button("Interrupt & send", role: .destructive) {
                if let row { Task { await sendNow(row) } }
            }
        } message: {
            Text("It stops what it is doing right now, and this message goes in as its next turn.")
        }
        .alert("Discard your changes?", isPresented: $askDiscard) {
            Button(strandedWords == nil ? "Keep editing" : "Keep my words", role: .cancel) {}
            Button(strandedWords == nil ? "Discard changes" : "Discard them", role: .destructive) { dismiss() }
        } message: {
            Text(strandedWords == nil ? "Your changes to this message have not been saved yet."
                                      : "The message already went out; these words would be lost.")
        }
        .onAppear {
            if !seeded, let row {
                text = row.editableText
                original = row.editableText
                seeded = true
                queue.notice = nil
            }
        }
        // The row left the queue while the sheet was open (it went out): say so, briefly. Words the person
        // changed and had not saved stay on screen: the message went out as it was, and these are theirs.
        .onChange(of: row == nil) { _, gone in
            guard gone, seeded, !saving else { return }
            if let words = Self.strandedWords(text: text, original: original) {
                strandedWords = words
                return
            }
            Task {
                try? await Task.sleep(for: .seconds(1.2))
                dismiss()
            }
        }
    }

    /// The person's words when the message left the line with changes in the box that were never saved;
    /// nil when there is nothing of theirs to keep (nothing typed, or the box still holds the sent words).
    static func strandedWords(text: String, original: String) -> String? {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, words != original.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return words
    }

    /// The message left before the change was saved: offer the new words back in the message box.
    private func strandedView(_ words: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Already sent", systemImage: "paperplane.fill")
                .font(.headline)
            Text("This message went out before you saved your change, so the agent got the old words. Your new words were not sent.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text(words)
                .font(.body)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityIdentifier("session.queue.stranded.words")
            Button {
                let key = "session:\(queue.sessionId)"
                let now = ComposerDrafts.shared.draft(key)
                ComposerDrafts.shared.setDraft(now.isEmpty ? words : now + "\n" + words, key: key)
                dismiss()
            } label: {
                Label("Put my words in the message box", systemImage: "square.and.pencil")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.walnut(.primary))
            .accessibilityIdentifier("session.queue.stranded.keep")
            Button(role: .destructive) {
                dismiss()
            } label: {
                Text("Discard them")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.walnut(.secondary))
            .accessibilityIdentifier("session.queue.stranded.discard")
            Spacer(minLength: 0)
        }
    }

    private func caption(for row: SessionQueuedMessage) -> String {
        if emptied && row.canEdit { return "There is nothing to save or send. Type the message again, or withdraw it." }
        if row.onHost == true {
            return "Not sent: the session's computer keeps it. Send it now or withdraw it; its words cannot be changed here."
        }
        if row.waitsNote != nil { return row.heldNote.map { $0 + " It goes by itself after that." } ?? "It goes by itself." }
        switch row.status {
        case "pending":
            return turnRunning
                ? "It sends by itself when the agent finishes this turn." + (row.isDecisionAck ? "" : " Tap the words to change them until then.")
                : "About to go out."
        case "processing": return "This message is with the agent now."
        case "parked": return "Not sent: the agent was stopped or interrupted first. " + (row.isDecisionAck ? "Send it, or withdraw it." : "Edit it if you like, then send it.")
        case "held": return "It goes by itself."
        default: return ""
        }
    }

    private func save(_ row: SessionQueuedMessage) async {
        saving = true
        defer { saving = false }
        if await queue.edit(row, to: text) { dismiss() }
    }

    private func sendNow(_ row: SessionQueuedMessage) async {
        saving = true
        defer { saving = false }
        // Words edited but not saved go with it: what is on screen is what is sent.
        if changed, row.canEdit, !(await queue.edit(row, to: text)) { return }
        if await queue.sendNow(row, interrupt: turnRunning) { dismiss() }
    }
}
