import SwiftUI

/// Shape of the strip's cards: the queue strip's own (`SessionQueueStrip`).
struct SavedCardStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .background(MessageBox.shape.fill(ComposerCard.fill))
            .overlay(MessageBox.shape.strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5))
    }
}

/// One "Send all" ask: the list it was asked with, which the confirm sheet shows and sends.
struct SavedSendAllAsk: Identifiable {
    let id = UUID()
    let items: [SavedMessage]
}

extension View {
    func savedCard() -> some View { modifier(SavedCardStyle()) }
}

/// Runs a saved list's read clock while its page is up and the experiment is on, and reads it
/// again when the app comes back to the front. Off: nothing is read.
struct SavedMessagesLifecycle: ViewModifier {
    let model: SavedMessagesModel
    @Environment(\.scenePhase) private var scenePhase

    /// The clock restarts when the experiment flips or the page holds another list.
    private struct Key: Equatable {
        let on: Bool
        let model: ObjectIdentifier
    }

    func body(content: Content) -> some View {
        content
            .task(id: Key(on: SavedMessagesFlag.isOn, model: ObjectIdentifier(model))) {
                if SavedMessagesFlag.isOn { model.start() } else { model.stop() }
            }
            .onDisappear { model.stop() }
            // Saved or sent on another device: the feed's `saved-changed` frame reads it at once.
            .onChange(of: FeedSignals.shared.savedGeneration(of: model.sessionId)) { _, _ in
                if SavedMessagesFlag.isOn { Task { await model.refresh() } }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active, SavedMessagesFlag.isOn { Task { await model.refresh() } }
            }
    }
}

extension View {
    func savedMessagesLifecycle(_ model: SavedMessagesModel) -> some View {
        modifier(SavedMessagesLifecycle(model: model))
    }
}

// MARK: - Send all: asked first

/// "Send all" always asks first: every message listed in the order it goes, then one tap sends
/// exactly these, stopping at the first one the page refuses.
struct SavedSendAllSheet: View {
    let items: [SavedMessage]
    let onConfirm: () -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                Text("These are sent now, in this order. It stops at the first one that is refused, and the rest stay saved.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            HStack(alignment: .top, spacing: 10) {
                                Text("\(index + 1)")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(Theme.secondaryOnCard)
                                    .frame(minWidth: 18, alignment: .trailing)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.text.isEmpty ? "Pictures only" : item.text)
                                        .font(.subheadline)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    if item.pictureCount > 0 {
                                        Text("Has pictures: send it from the web console")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(Theme.secondaryOnCard)
                                    }
                                }
                            }
                            .padding(10)
                            .background(Color(.secondarySystemBackground), in: MessageBox.shape)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("saved-confirm-row")
                        }
                    }
                }
                Button {
                    dismiss()
                    onConfirm()
                } label: {
                    Text("Send all \(items.count)")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.walnut(.primary))
                .accessibilityIdentifier("saved-confirm")
                Button { dismiss() } label: {
                    Text("Cancel").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.walnut(.secondary))
                .accessibilityIdentifier("saved-confirm-cancel")
            }
            .padding(16)
            .navigationTitle("Send all \(items.count)?")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationBackground(Color(.systemBackground))
    }
}
