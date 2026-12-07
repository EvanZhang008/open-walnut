import SwiftUI

// MARK: - The strip above the composer

/// The words the person put aside ("Save for later"), as one row right above the composer: a count,
/// "Saved not sent", the first one's words and "Show all"; a stack's edges peek above it when two or
/// more are saved. A tap opens the list: one row per message with send, edit and delete, and
/// "Send all" (only for two or more, and always after a question). Nothing here sends by itself.
struct SavedMessagesStrip: View {
    let model: SavedMessagesModel
    /// The page's own send, exactly as if the words were typed: true = the page holds them now.
    let sendWords: (String, SavedClaim) async -> Bool
    /// The keyboard is up: the list gets shorter and scrolls inside.
    let keyboardUp: Bool

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.walnutPalette) private var palette
    @State private var expanded = false
    /// The message being edited in place, and the version its edit began from.
    @State private var editBase: SavedMessage?
    @State private var draft = ""
    /// The messages "Send all" was asked for: exactly these go, in this order. The sheet is
    /// presented by this item, so it shows the list it was asked with (a sheet presented by a
    /// Bool showed "Send all 0": its content was made before the list was set).
    @State private var sendAllAsk: SavedSendAllAsk?
    @State private var listHeight: CGFloat = 0
    @State private var moreBelow = false
    @FocusState private var editFocused: Bool
    /// Save changes waits for words still being spoken or transcribed into the editor (`DictationSendGate`).
    @State private var sendGate = DictationSendGate()

    private var editing: Bool { editBase != nil }
    private var editChanged: Bool { editBase.map { $0.text != draft } ?? false }
    /// Room for the list: less with the keyboard up or at the accessibility sizes.
    private var listCap: CGFloat {
        if keyboardUp { return dynamicTypeSize.isAccessibilitySize ? 110 : 170 }
        return dynamicTypeSize.isAccessibilitySize ? 220 : 320
    }

    var body: some View {
        if SavedMessagesFlag.isOn, model.hasItems || !model.deleted.isEmpty || model.notice != nil {
            VStack(spacing: 6) {
                ForEach(model.deleted) { gone in deletedLine(gone) }
                if let notice = model.notice { noticeLine(notice) }
                if model.hasItems {
                    if expanded { openCard } else { collapsedRow }
                }
            }
            .padding(.horizontal, ComposerCard.sideInset)
            .padding(.top, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("saved-strip")
            .dictationSendGate(sendGate)
            // A push closes every sheet and page: an edit changed from what is saved holds it.
            // Inline above the composer: it keeps its own height (never fills the page above).
            .holdsNavigation(editChanged || sendGate.isWaiting, fillsSpace: false)
            .onChange(of: model.hasItems) { _, has in
                if !has { expanded = false; endEdit() }
            }
            .onChange(of: model.items) { _, items in
                // Deleted on another device while it was being edited: the editor goes.
                if let base = editBase, !items.contains(where: { $0.id == base.id }) { endEdit() }
            }
            .sheet(item: $sendAllAsk) { ask in
                SavedSendAllSheet(items: ask.items) {
                    let list = ask.items
                    Task { _ = await model.send(list, via: sendWords) }
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
        }
    }

    // MARK: Collapsed

    private var countBadge: some View {
        Text("\(model.items.count)")
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(palette.tintSoft, in: Capsule())
            .foregroundStyle(palette.tint)
            .accessibilityIdentifier("saved-count")
    }

    private var heading: some View {
        HStack(spacing: 6) {
            Text("Saved").font(.subheadline.weight(.semibold))
            Text("not sent").font(.subheadline).foregroundStyle(Theme.secondaryOnCard)
        }
    }

    /// One row, as tall as a finger. Thin card edges above it stand for the messages behind the first.
    private var collapsedRow: some View {
        HStack(spacing: 8) {
            countBadge
            heading.layoutPriority(1)
            Rectangle().fill(Color(uiColor: .separator)).frame(width: 1, height: 16)
            Text(Self.oneLine(model.items.first?.text ?? ""))
                .font(.subheadline)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 3) {
                Text("Show all").font(.footnote.weight(.semibold))
                Image(systemName: "chevron.up").font(.caption2.weight(.bold))
            }
            .foregroundStyle(palette.tint)
            .fixedSize()
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .onTapGesture { expanded = true }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Show all") { expanded = true }
        .accessibilityIdentifier("saved-strip-row")
        .savedCard()
        .background(alignment: .top) { stackEdges }
        .padding(.top, model.items.count >= 3 ? 8 : model.items.count == 2 ? 4 : 0)
    }

    private var stackEdges: some View {
        ZStack(alignment: .top) {
            if model.items.count >= 3 { edge.padding(.horizontal, 22).offset(y: -8) }
            if model.items.count >= 2 { edge.padding(.horizontal, 11).offset(y: -4) }
        }
        .accessibilityHidden(true)
    }

    private var edge: some View {
        MessageBox.shape
            .fill(ComposerCard.fill)
            .overlay(MessageBox.shape.strokeBorder(Color(uiColor: .separator), lineWidth: 1))
            .frame(height: 20)
    }

    // MARK: Open

    private var openCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            head
            divider
            list
        }
        .savedCard()
        // A container's identifier without .contain is stamped on every child, the buttons' own lost.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("saved-list")
    }

    private var head: some View {
        HStack(spacing: 8) {
            countBadge
            heading
            Spacer(minLength: 4)
            if model.items.count >= 2 {
                Button {
                    sendAllAsk = SavedSendAllAsk(items: model.items)
                } label: {
                    Text("Send all \(model.items.count)")
                        .font(.footnote.weight(.semibold))
                        // Off: full-strength grey words on the off fill, never faded.
                        .foregroundStyle(editing || model.isSending ? Color.secondary : palette.tint)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(editing || model.isSending ? Color(.tertiarySystemFill) : palette.tintSoft, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(editing || model.isSending)
                .accessibilityIdentifier("saved-send-all")
            }
            Button { expanded = false } label: {
                HStack(spacing: 3) {
                    Text("Hide").font(.footnote.weight(.semibold))
                    Image(systemName: "chevron.down").font(.caption2.weight(.bold))
                }
                .foregroundStyle(editing ? Color.secondary : palette.tint)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(editing)
            .accessibilityIdentifier("saved-hide")
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
    }

    private var divider: some View {
        Rectangle().fill(Color(uiColor: .separator).opacity(0.6)).frame(height: 0.5)
    }

    private var list: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(model.items) { item in
                            row(item).id(item.id)
                            if item.id != model.items.last?.id { divider }
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(listHeight, listCap))
                .onScrollGeometryChange(for: Bool.self) { geometry in
                    geometry.contentOffset.y + geometry.containerSize.height < geometry.contentSize.height - 2
                } action: { _, below in
                    moreBelow = below
                }
                if moreBelow {
                    divider
                    Button {
                        if let last = model.items.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
                    } label: {
                        HStack(spacing: 4) {
                            Text("More below").font(.footnote.weight(.semibold))
                            Image(systemName: "arrow.down").font(.caption2.weight(.bold))
                        }
                        .foregroundStyle(palette.tint)
                        .padding(.leading, 12)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("saved-more-below")
                }
            }
            // The editor comes into view when it opens, keyboard or not.
            .onChange(of: editBase?.id) { _, id in
                guard let id else { return }
                editFocused = true
                withAnimation { proxy.scrollTo(id, anchor: .center) }
            }
        }
    }

    @ViewBuilder
    private func row(_ item: SavedMessage) -> some View {
        if editBase?.id == item.id { editRow(item) } else { readRow(item) }
    }

    private func readRow(_ item: SavedMessage) -> some View {
        let busy = model.busyIds.contains(item.id) || item.isBeingSent
        // The phone sends words only: a message with pictures goes from the web console.
        let canSend = !busy && !model.isSending && !editing && item.pictureCount == 0
        let canChange = !busy && !model.isSending && !editing
        return HStack(alignment: .center, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.text.isEmpty ? "Pictures only" : item.text)
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if item.pictureCount > 0 {
                    Text(item.pictureCount == 1 ? "1 picture: send it from the web console" : "\(item.pictureCount) pictures: send it from the web console")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.secondaryOnCard)
                }
                if item.isBeingSent {
                    Text("Being sent").font(.caption2.weight(.semibold)).foregroundStyle(Theme.secondaryOnCard)
                }
            }
            .padding(.leading, 14)
            .padding(.vertical, 8)
            if model.busyIds.contains(item.id) {
                ProgressView().controlSize(.small).frame(width: 44, height: 44)
            }
            iconButton("arrow.up", "Send this one", id: "saved-send-one", enabled: canSend, accent: true) {
                Task { _ = await model.send([item], via: sendWords) }
            }
            iconButton("pencil", "Edit", id: "saved-edit", enabled: canChange) {
                editBase = item
                draft = item.text
            }
            iconButton(Self.deleteSymbol, "Delete", id: "saved-delete", enabled: canChange) {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                Task { await model.remove(item) }
            }
        }
        .padding(.trailing, 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("saved-row")
    }

    private func iconButton(
        _ symbol: String, _ label: String, id: String, enabled: Bool, accent: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(enabled ? (accent ? palette.tint : Theme.secondaryOnCard) : Color(.tertiaryLabel))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    /// The delete cross is the queue strip's withdraw cross (a row's action, not a notice's close).
    static let deleteSymbol = "xmark.circle.fill"

    // MARK: Editing in place

    private func editRow(_ item: SavedMessage) -> some View {
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let saving = model.busyIds.contains(item.id)
        let canSave = !saving && (!words.isEmpty || item.pictureCount > 0 || sendGate.isDictating || sendGate.isWaiting)
        return VStack(alignment: .trailing, spacing: 4) {
            // Walnut's mic beside the editor: spoken words land after what is typed and are never
            // saved by themselves.
            VoiceDictationField(
                text: $draft, surface: "saved-message:\(item.id)", box: "saved-message",
                blocked: saving, refocus: { editFocused = true }
            ) {
                TextEditor(text: $draft)
                    .focused($editFocused)
                    .font(.subheadline)
                    .scrollContentBackground(.hidden)
                    .padding(6)
                    .frame(minHeight: 64, maxHeight: 140)
                    .background(Color(.secondarySystemBackground), in: MessageBox.shape)
                    .overlay(MessageBox.shape.strokeBorder(palette.tint, lineWidth: 1))
                    .disabled(saving)
                    .accessibilityIdentifier("saved-edit-text")
            }
            HStack(spacing: 8) {
                Button { sendGate.cancelWait(); endEdit() } label: {
                    Text("Cancel")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 8)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(saving)
                .accessibilityIdentifier("saved-edit-cancel")
                Button {
                    // The words being spoken land first; then the change is saved.
                    sendGate.send { _ in
                        guard let base = editBase else { return }
                        Task { if await model.edit(base, to: draft) { endEdit() } }
                    }
                } label: {
                    DictationSendLabel(gate: sendGate, title: "Save changes")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(canSave ? Color.white : Color.secondary)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 34)
                        .background(canSave ? palette.tint : Color(.tertiarySystemFill), in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSave)
                .accessibilityIdentifier("saved-edit-save")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("saved-row")
    }

    private func endEdit() {
        editBase = nil
        draft = ""
        editFocused = false
    }

    // MARK: Delete and notices

    private func deletedLine(_ gone: DeletedSaved) -> some View {
        HStack(spacing: 8) {
            Text("Deleted \u{201C}\(Self.snippet(gone.item.text))\u{201D}")
                .font(.footnote)
                .foregroundStyle(Theme.secondaryOnCard)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await model.undo(gone) }
            } label: {
                Text("Undo")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(palette.tint)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("saved-undo")
            NoticeCloseButton("saved-undo.close", reach: 4) { model.dismissDeleted(gone) }
        }
        .padding(.horizontal, 14)
        .savedCard()
    }

    private func noticeLine(_ notice: String) -> some View {
        HStack(alignment: .center, spacing: 4) {
            Text(notice)
                .font(.caption)
                .foregroundStyle(Theme.danger)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 8)
                .accessibilityIdentifier("saved-notice")
            NoticeCloseButton("saved-notice.close") { model.notice = nil }
        }
        .padding(.horizontal, 14)
        .savedCard()
    }

    // MARK: Words

    /// The words on one line, for the collapsed row, never a code or a password (CredentialText).
    static func oneLine(_ text: String) -> String {
        CredentialText.credentialFreeHead(text).split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The start of a message, for the Undo line.
    static func snippet(_ text: String, limit: Int = 28) -> String {
        let line = oneLine(text)
        return line.count > limit ? String(line.prefix(limit)) + "\u{2026}" : line
    }
}
