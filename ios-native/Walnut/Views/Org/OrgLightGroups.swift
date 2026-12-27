import SwiftUI

/// The head of a group with nothing for him now (`OrgLight`): its name, how many, and a tap opens or folds it.
struct OrgLightGroupHead: View {
    let label: String
    let count: Int
    let open: Bool
    let identifier: String
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 8) {
                Text(label).font(.headline)
                Text("\(count)").font(.body).monospacedDigit().foregroundStyle(OrgLightLook.quiet)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).rotationEffect(.degrees(open ? 90 : 0))
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(OrgLightLook.floating, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label), \(count)")
        .accessibilityValue(open ? "Shown" : "Hidden")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(identifier)
    }
}

/// A card of such a group as one row: its title, and how it stands. A tap opens the card under it.
struct OrgLightGroupRow: View {
    let thread: OrgThread
    let snoozed: Bool
    let now: Date
    let open: Bool
    let onTap: () -> Void

    private var line: String? {
        if snoozed, let s = thread.snoozed { return OrgStatusWords.snoozedUntil(s.until, now: now) }
        return OrgThreadEntries.latestLine(thread)
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(thread.title).font(.body).lineLimit(open ? nil : 1)
                    if let line { Text(MarkdownParser.inline(line)).font(.footnote).foregroundStyle(OrgLightLook.quiet).lineLimit(1) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                if OrgThreadModel.watchedNow(thread) { Image(systemName: "eye.fill").font(.caption).foregroundStyle(OrgLightLook.quiet).accessibilityLabel("Watching") }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(OrgLightLook.quiet).rotationEffect(.degrees(open ? 90 : 0))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .handlingFilePathLinks()
        .accessibilityHint(open ? "Folds the thread" : "Shows the whole thread")
        .accessibilityValue(open ? "Shown" : "Hidden")
        .accessibilityIdentifier("org.thread.row")
    }
}
