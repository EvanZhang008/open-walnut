import SwiftUI

/// A parent thread's card (experiment threads_layers, the user's pick "A: the parent thread one
/// card, a branch one row in it"; the web's ThreadParentCard): its head (the parent's title, what
/// waits on him, the time), one grey line counting its branches, then the branches as rows. Folded,
/// the rows that wait on him or have a result, then "N more in progress"; unfolded, ten at a time.
/// A row opens that thread's own card in place; a row waiting on his decision says it is in Needs you
/// and jumps there. Acknowledge all acknowledges the rows with a result.
struct OrgThreadParentCard: View {
    let card: OrgThreadLayers.ParentCard
    let now: Date
    let busy: Bool
    /// A thread's own card, as the list draws it.
    let cardFor: (OrgThread) -> AnyView
    /// Scroll to a thread's card in Needs you.
    let onShowNeeds: (String) -> Void
    let onAcknowledgeAll: ([OrgThread]) -> Void

    @State private var unfolded = false
    @State private var shown = 10
    @State private var openRow: String?
    @State private var ownOpen = false

    private static let page = 10

    private var visibleRows: [OrgThreadLayers.Row] {
        if unfolded { return Array(card.rows.prefix(shown)) }
        return card.rows.filter { $0.kind == .needs || $0.kind == .result }
    }

    private var foldedProgress: Int { card.rows.filter { $0.kind == .progress || $0.kind == .moved }.count }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            head
            Text(OrgThreadLayers.branchLine(card.counts))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("org.threads.parent.line")
            if let own = card.ownThread, own.inCard {
                Button { withAnimation(.snappy) { ownOpen.toggle() } } label: {
                    Label(ownOpen ? "Hide the thread" : "Open the thread", systemImage: ownOpen ? "chevron.down" : "chevron.right")
                        .font(.footnote.weight(.semibold))
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.tint)
                .accessibilityIdentifier("org.threads.parent.own")
                if ownOpen { cardFor(own.thread) }
            }
            ForEach(visibleRows) { row in
                rowView(row)
                if openRow == row.id, row.kind != .needs { cardFor(row.thread) }
            }
            if !unfolded, foldedProgress > 0 {
                moreButton("\(foldedProgress) more in progress") { unfolded = true }
                    .accessibilityIdentifier("org.threads.parent.more")
            } else if unfolded, card.rows.count > shown {
                moreButton("Show \(min(Self.page, card.rows.count - shown)) more") { shown += Self.page }
                    .accessibilityIdentifier("org.threads.parent.showMore")
            }
            if !card.ackable.isEmpty {
                Button { onAcknowledgeAll(card.ackable) } label: {
                    Text("Acknowledge all \u{00B7} \(card.ackable.count)")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.walnut(.secondary, size: .small, fullWidth: true))
                .disabled(busy)
                .accessibilityIdentifier("org.threads.parent.ackAll")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: OrgThreadCard.shape)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.threads.parent.\(card.parent.id)")
    }

    private var head: some View {
        Button { withAnimation(.snappy) { unfolded.toggle(); if !unfolded { shown = Self.page } } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: unfolded ? "chevron.down" : "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.parent.title)
                        .font(.headline)
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.leading)
                    if let mark = OrgThreadLayers.headMark(card.counts) {
                        Text(mark)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(card.counts.needs > 0 ? Theme.needsText : .secondary)
                    }
                }
                Spacer(minLength: 6)
                if let d = WalnutTask.parseISO(card.newest) {
                    Text(RelativeTime.short(date: d, relativeTo: now))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(card.parent.title), \(OrgThreadLayers.branchLine(card.counts))")
        .accessibilityValue(unfolded ? "Unfolded" : "Folded")
        .accessibilityIdentifier("org.threads.parent.head")
    }

    @ViewBuilder
    private func rowView(_ row: OrgThreadLayers.Row) -> some View {
        let t = row.thread
        Button {
            if row.kind == .needs { onShowNeeds(t.id) } else { withAnimation(.snappy) { openRow = openRow == t.id ? nil : t.id } }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Circle()
                    .fill(rowDot(row))
                    .frame(width: 8, height: 8)
                    .padding(.top, 6)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.leading)
                    Text(rowLine(row))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 6)
                if let d = WalnutTask.parseISO(t.updatedAt) {
                    Text(RelativeTime.short(date: d, relativeTo: now))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
            .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityHint(row.kind == .needs ? "Opens it in Needs you" : "Opens the thread here")
        .accessibilityIdentifier("org.threads.parent.row.\(t.id)")
    }

    /// A row's dot, its group's as the web's (thread-badge.ts GROUP_DOT): red waits on him, green
    /// works, every other one grey.
    private func rowDot(_ row: OrgThreadLayers.Row) -> Color {
        if row.kind == .needs { return Theme.danger }
        return row.kind == .progress && row.group == .working ? Theme.success : .secondary
    }

    /// The row's grey line: where it is (Needs you, another lead's list), else its latest words.
    private func rowLine(_ row: OrgThreadLayers.Row) -> String {
        switch row.kind {
        case .needs: return "In Needs you \u{00B7} Open in Needs you"
        case .moved: return "In \(row.thread.movedTo?.title ?? "another")'s list"
        default:
            let latest = row.thread.reply?.split(separator: "\n").first.map(String.init)
                ?? row.thread.messages.last?.answer?.text ?? row.thread.messages.last?.text ?? ""
            return latest.isEmpty ? OrgThreadModel.stateLabel(row.thread, now: now) : latest
        }
    }

    private func moreButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy) { action() } } label: {
            Text(title)
                .font(.footnote.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(minHeight: 32)
                .walnutTouchTarget()
        }
        .buttonStyle(.plain)
        .foregroundStyle(Theme.tint)
    }
}

/// "Under <parent>" over a card drawn alone (a branch acknowledged or closed, or waiting on him);
/// Show jumps to the parent's card when it is on the page.
struct OrgThreadUnderMark: View {
    let under: OrgThreadLayers.Under
    let onShow: (() -> Void)?

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.turn.down.right")
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(under.isSelf ? "Parent of its branches" : "Belongs to \u{201C}\(under.title)\u{201D}")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            if let onShow, under.card {
                Button("Show", action: onShow)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.tint)
                    .accessibilityIdentifier("org.threads.under.show")
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("org.threads.under")
    }
}
