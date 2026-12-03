import SwiftUI

/// The card's body with "the reply is the card" on (experiment threads_reply_is_card; the web's
/// `thread-reply-entries.tsx`): every question of his whose answer he has not read, with its own
/// answer whole, oldest first, each to acknowledge on its own, and his messages that hold only
/// holding words as "Still waiting for its answer". The rules are `OrgThreadEntries`.
struct OrgThreadEntriesBlock: View {
    let thread: OrgThread
    let parts: OrgThreadEntries.Body
    let name: String
    let now: Date
    let busy: Bool
    let onEdit: (OrgThreadEdit) -> Void

    private enum Row: Identifiable {
        case entry(OrgThreadEntries.Entry)
        case holding(OrgThreadModel.Exchange)
        var id: String {
            switch self {
            case .entry(let e): return "e-\(e.key)"
            case .holding(let h): return "h-\(h.id)"
            }
        }
        var at: String {
            switch self {
            case .entry(let e): return e.at
            case .holding(let h): return h.answer?.at ?? h.messages.first?.at ?? ""
            }
        }
    }

    /// Entries and holding rows in one list, oldest first (a row with no time keeps its place).
    private var rows: [Row] {
        let all = parts.entries.map(Row.entry) + parts.holding.map(Row.holding)
        return all.enumerated().sorted { a, b in
            if !a.element.at.isEmpty, !b.element.at.isEmpty, a.element.at != b.element.at { return a.element.at < b.element.at }
            return a.offset < b.offset
        }.map(\.element)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows) { row in
                switch row {
                case .entry(let e): OrgThreadEntryRow(thread: thread, entry: e, name: name, now: now, busy: busy,
                                                     acknowledges: OrgThreadEntries.entryAcknowledges(e, thread: thread, entries: parts.entries.count, holding: parts.holding.count),
                                                     onEdit: onEdit)
                case .holding(let h): OrgThreadHoldingRow(exchange: h, name: name, now: now)
                }
            }
        }
        .accessibilityIdentifier("org.thread.entries")
    }
}

/// The time of an answer on a card: the clock today, else the day and the clock.
private func entryClock(_ at: String, now: Date) -> String {
    guard let d = WalnutTask.parseISO(at) else { return "" }
    let time = d.formatted(date: .omitted, time: .shortened)
    return Calendar.current.isDate(d, inSameDayAs: now) ? time : "\(d.formatted(.dateTime.month(.abbreviated).day())), \(time)"
}

/// One entry: his words it answers, the answer whole (folded when long), and a quiet line with its
/// own Acknowledge.
struct OrgThreadEntryRow: View {
    let thread: OrgThread
    let entry: OrgThreadEntries.Entry
    let name: String
    let now: Date
    let busy: Bool
    let acknowledges: Bool
    let onEdit: (OrgThreadEdit) -> Void

    private var head: String {
        let time = entryClock(entry.at, now: now)
        switch entry.kind {
        case .opener:
            let o = entry.exchange?.opener
            return "\(name) opened this\(o.map { " \u{00B7} \(OrgThreadModel.fromLabel($0))" } ?? "")"
        case .description:
            return time.isEmpty ? "\(name)\u{2019}s update" : "\(name)\u{2019}s update \u{00B7} \(time)"
        case .exchange:
            return time.isEmpty ? name : "\(name) \u{00B7} \(time)"
        }
    }

    private var source: LinkSource {
        if entry.kind == .opener, let o = entry.exchange?.opener { return OrgThreadModel.openerSource(o) }
        if entry.described || entry.exchange?.answer == nil { return OrgThreadModel.summarySource(thread) }
        return OrgThreadModel.answerSource(entry.exchange?.answer)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(head)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("org.thread.entry.head")
            if entry.kind == .exchange, let x = entry.exchange, !x.messages.isEmpty {
                Text(OrgThreadModel.quote(x))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            OrgFoldedMarkdown(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(entry.text)),
                              budget: OrgThreadCardLayout.summaryBudget, id: "org.thread.entry.body", source: source)
            if acknowledges, let edit = OrgThreadEntries.ackEdit(entry) {
                HStack {
                    Spacer(minLength: 0)
                    Button { onEdit(edit) } label: { Text("Acknowledge").lineLimit(1) }
                        .buttonStyle(.walnut(.secondary, size: .small))
                        .disabled(busy)
                        .accessibilityLabel("Acknowledge this answer")
                        .accessibilityIdentifier("org.thread.entry.ack")
                }
            }
            if let p = entry.previous { OrgThreadEntryNote(title: "Previous summary", text: p.text, source: OrgThreadModel.summarySource(thread)) }
            if let e = entry.earlier { OrgThreadEntryNote(title: "Earlier on this card", text: e, source: OrgThreadModel.summarySource(thread)) }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.tintSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.entry")
    }
}

/// What the card said before an answer, folded under it until he opens it.
struct OrgThreadEntryNote: View {
    let title: String
    let text: String
    var source: LinkSource = .unknown
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption2.weight(.bold))
                    Text(title)
                }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(minHeight: 32, alignment: .leading)
                .walnutTouchTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("org.thread.entry.note.toggle")
            if open {
                LetterMarkdownBody(markdown: text)
                    .linked(from: source)
                    .markdownBodyFont(.footnote)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

/// His message whose answer is only holding words (a line still at work): the words, and that it
/// still waits. No Acknowledge: there is nothing to read yet.
struct OrgThreadHoldingRow: View {
    let exchange: OrgThreadModel.Exchange
    let name: String
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(OrgThreadModel.quote(exchange))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            if let a = exchange.answer {
                Text(a.text.trimmingCharacters(in: .whitespacesAndNewlines))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
                Text("Still waiting for its answer \u{00B7} working on it \u{00B7} \(entryClock(a.at, now: now))")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("org.thread.entry.waits")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.tintSoft.opacity(0.4), in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.entry.holding")
    }
}
