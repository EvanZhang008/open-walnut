import SwiftUI

/// A thread's own Description under its name (experiment threads_conversation_status; web
/// thread-description-row.tsx): what the request is and why. Folded at first: one "Description" line,
/// its words whole on a tap, a pencil to write them in place. A thread with none says "Add description"
/// there, which opens the same field; a closed or greyed card only shows what there is.
struct OrgThreadDescriptionRow: View {
    static let experimentID = "threads_conversation_status"
    /// The server's cap (src/core/org/threads-model-facts.ts THREAD_DESCRIPTION_MAX).
    static let maxLength = 8000

    let text: String?
    let canEdit: Bool
    /// His last change on this card was not taken: the words he wrote come back in the field.
    let refused: Bool
    let onSave: (String) -> Void

    @State private var open = false
    /// The words in the field while he writes; nil: no field.
    @State private var writing: String?
    @State private var sent: String?
    @FocusState private var focused: Bool

    /// The words to send: trimmed and within the cap; nil when blank or as they were (nothing to save). Pure.
    static func saved(_ written: String, was: String?) -> String? {
        let words = String(written.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxLength))
        return words.isEmpty || words == was?.trimmingCharacters(in: .whitespacesAndNewlines) ? nil : words
    }

    private var words: String? { text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } }

    var body: some View {
        Group {
            if writing != nil {
                field
            } else if let words {
                shown(words)
            } else if canEdit {
                Button("Add description") { write("") }
                    .buttonStyle(.plain)
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryOnCard)
                    .frame(minHeight: 32)
                    .walnutTouchTarget()
                    .accessibilityIdentifier("org.thread.description.add")
            }
        }
        .onChange(of: refused) { _, now in if now, writing == nil, let sent, sent != text { write(sent) } }
    }

    private func write(_ words: String) {
        writing = words
        focused = true
    }

    private func shown(_ words: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 4) {
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    HStack(spacing: 4) {
                        Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2.weight(.semibold))
                        Text("Description")
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryOnCard)
                    .frame(minHeight: 32)
                    .walnutTouchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityValue(open ? "Open" : "Folded")
                .accessibilityIdentifier("org.thread.description")
                if canEdit {
                    Button { write(words) } label: {
                        Image(systemName: "pencil").font(.footnote).foregroundStyle(Theme.secondaryOnCard).frame(width: 32, height: 32).walnutTouchTarget()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Edit the description")
                    .accessibilityIdentifier("org.thread.description.edit")
                }
            }
            if open {
                LetterMarkdownBody(markdown: words)
                    .markdownBodyFont(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("org.thread.description.text")
            }
        }
    }

    private var field: some View {
        VStack(alignment: .trailing, spacing: 6) {
            TextField("Description", text: Binding(get: { writing ?? "" }, set: { writing = $0 }), axis: .vertical)
                .lineLimit(2...10)
                .font(.subheadline)
                .focused($focused)
                .onAppear { focused = true }
                .padding(10)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
                .accessibilityIdentifier("org.thread.description.field")
            HStack(spacing: 8) {
                Button("Cancel") { writing = nil }
                    .buttonStyle(.walnut(.tool, size: .small))
                    .accessibilityIdentifier("org.thread.description.cancel")
                Button("Save") {
                    if let words = Self.saved(writing ?? "", was: text) { sent = words; onSave(words) }
                    writing = nil
                }
                .buttonStyle(.walnut(.ink, size: .small))
                .accessibilityIdentifier("org.thread.description.save")
            }
        }
    }
}
