import SwiftUI

/// A thread's own Description under its name (experiment threads_conversation_status; web
/// thread-description-row.tsx): what the request is and why. Folded at first: one "Description" line,
/// its words whole on a tap, a pencil to write them in place. A thread with none says "Add description"
/// there, which opens the same field; a closed card only shows what there is, and a greyed one keeps the
/// room of what he could press, so nothing under it moves.
struct OrgThreadDescriptionRow: View {
    static let experimentID = "threads_conversation_status"
    /// Today's cards draw this line (the lighter card always does).
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) && OrgKeysBelow.inForce(isOn) }
    /// The server's cap (src/core/org/threads-model-facts.ts THREAD_DESCRIPTION_MAX).
    static let maxLength = 8000

    let text: String?
    let canEdit: Bool
    /// The words he has not saved: kept as every box's are, whatever becomes of the card.
    let draftKey: String
    /// The lighter card (`OrgLight`): the card's one grey line stands for this row. A tap on it shows the Description under
    /// it, with the pencil in it, and the card shows its tasks; the outer nil is the card as it was.
    var light: String?? = nil
    /// The card's thread: its tag of artifacts stands at the end of this line (`ArtifactBeside`).
    var thread: OrgThread? = nil
    /// Answers whether the server took them.
    let onSave: (String) async -> Bool

    @OrgOpened private var his
    private var open: Bool {
        get { his[.description] }
        nonmutating set { his[.description] = newValue }
    }
    @State private var writing = false
    /// His words are on their way: the field takes no more until the answer.
    @State private var saving = false
    /// The words he started from: unchanged, there is nothing to save.
    @State private var base: String?
    /// He pressed for the field: it takes the keyboard (one that comes back with his words does not).
    @State private var asked = false
    @State private var focus = 0
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row

    static func draftKey(card: String) -> String { "thread-description:\(card)" }

    /// The words to send, within the cap; nil when they are the ones he started from. Pure.
    static func saved(_ written: String, from base: String?) -> String? {
        let words = String(written.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxLength))
        return words.isEmpty || words == base?.trimmingCharacters(in: .whitespacesAndNewlines) ? nil : words
    }

    private var words: String? { text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } }

    var body: some View {
        Group {
            if writing, canEdit {
                field.modifier(OrgAckStayInert())
            } else if let light {
                lighter(light)
            } else if let words {
                shown(words)
            } else if canEdit {
                ArtifactBeside(thread: thread) { add.modifier(OrgAckStayInert()) }
            }
        }
        .background { OrgDraftWatch(keys: [draftKey]) { if $0 { writing = true } } }
    }

    private var add: some View {
        Button("Add description") { write(nil) }
            .buttonStyle(.plain)
            .font(.footnote)
            .foregroundStyle(Theme.secondaryOnCard)
            .frame(minHeight: 32)
            .walnutTouchTarget()
            .accessibilityIdentifier("org.thread.description.add")
    }

    @ViewBuilder
    private func lighter(_ line: String?) -> some View {
        let said = line ?? words.map { $0.components(separatedBy: "\n")[0] }
        VStack(alignment: .leading, spacing: 4) {
            if let said {
                ArtifactBeside(thread: thread, open: open) {
                    Button { list?.hold(card: row); open.toggle() } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Text(MarkdownParser.inline(said)).lineLimit(open ? nil : 1).multilineTextAlignment(.leading)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                            Spacer(minLength: 0)
                        }
                        .font(.subheadline)
                        .foregroundStyle(Theme.secondaryOnCard)
                        .frame(minHeight: 28)
                        .walnutTouchTarget(.open)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(open ? "Hides the description" : "Shows the whole line and the description")
                    .accessibilityValue(open ? "Open" : "Folded")
                    .accessibilityIdentifier("org.thread.description")
                }
                .modifier(OrgLightUnderHeading(card: row))
                // The words under it can be selected, and take the touches around them too.
                .zIndex(1)
            }
            if said == nil || open {
                if let words {
                    HStack(alignment: .top, spacing: 4) {
                        LetterMarkdownBody(markdown: words)
                            .markdownBodyFont(.subheadline)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("org.thread.description.text")
                        if canEdit { pencil(words) }
                    }
                } else if canEdit {
                    if said == nil { ArtifactBeside(thread: thread) { add } } else { add }
                }
            }
        }
    }

    private func pencil(_ words: String) -> some View {
        Button { write(words) } label: {
            Image(systemName: "pencil").font(.footnote).foregroundStyle(Theme.secondaryOnCard).frame(width: 32, height: 32).walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Edit the description")
        .accessibilityIdentifier("org.thread.description.edit")
    }

    private func write(_ words: String?) {
        list?.hold(card: row)
        base = words
        if let words { ComposerDrafts.shared.setDraft(words, key: draftKey) }
        writing = true
        asked = true
    }

    private func shown(_ words: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ArtifactBeside(thread: thread) {
                HStack(spacing: 4) {
                    Button { list?.hold(card: row); withAnimation(.snappy) { open.toggle() } } label: {
                        OrgFoldLabel(words: "Description", open: open).walnutTouchTarget()
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(open ? "Open" : "Folded")
                    .accessibilityIdentifier("org.thread.description")
                    if canEdit { pencil(words).modifier(OrgAckStayInert()) }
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
            ReplyBox(placeholder: "Describe this thread", draftKey: draftKey, idPrefix: "org.thread.description",
                     acceptsPictures: false, voiceBox: "thread-description",
                     failureNote: "Not saved. Your words are still here.", letsGo: saving, focusRequest: focus) { written, _ in
                if let words = Self.saved(written, from: base) {
                    saving = true
                    defer { saving = false }
                    guard await onSave(words) else { return false }
                    // What he just wrote stays in sight.
                    open = true
                }
                writing = false
                return true
            }
            .disabled(saving)
            .task(id: asked) { if asked { asked = false; focus += 1 } }
            // Left with the words he started from: nothing of his to keep.
            .onDisappear {
                if let base, ComposerDrafts.shared.draft(draftKey) == base { ComposerDrafts.shared.clear(draftKey); writing = false }
            }
            Button("Cancel") { ComposerDrafts.shared.clear(draftKey); writing = false }
                .buttonStyle(.walnut(.tool, size: .small))
                .accessibilityIdentifier("org.thread.description.cancel")
        }
    }
}

/// The line a card folds something under: an arrow, then its words. One look for all of them, so on one card their arrows and
/// their words stand in one column.
struct OrgFoldLabel: View {
    let words: String
    let open: Bool
    /// The arrow's room: the same open and folded, so the words do not move.
    @ScaledMetric(relativeTo: .caption2) private var arrow: CGFloat = 10

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2.weight(.semibold)).frame(width: arrow, alignment: .leading)
                .accessibilityHidden(true)
            Text(words)
        }
        .font(.footnote)
        .foregroundStyle(Theme.secondaryOnCard)
        .frame(minHeight: 32)
    }
}
