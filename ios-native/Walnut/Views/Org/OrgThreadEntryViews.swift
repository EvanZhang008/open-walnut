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
    /// A task a holding row says has his question: its title, and whether it reads Working now (nil: not loaded here).
    var taskOf: (String) -> (title: String, working: Bool)? = { _ in nil }
    let onEdit: (OrgThreadEdit) -> Void
    /// The entries greyed after his Acknowledge of each alone, by what it read (`OrgAckStay`), and
    /// those fading as the list's timer ends.
    var stayed: Set<String> = []
    var fading: Set<String> = []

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

    /// A holding row's key that is the card's one way to say "read" (a card at work has no Acknowledge of
    /// its own) is drawn primary; one beside others is quiet (web thread-reply-entries.tsx holdPrimary).
    private var holdPrimary: Bool {
        let n = parts.entries.count, k = parts.holding.count
        let keys = parts.holding.filter { OrgThreadEntries.holdAcknowledges($0, thread: thread, entries: n, holding: k) }.count
            + parts.entries.filter { OrgThreadEntries.entryAcknowledges($0, thread: thread, entries: n, holding: k) }.count
        return keys == 1 && !OrgThreadTriage.showsAcknowledge(thread)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows) { row in
                switch row {
                case .entry(let e): OrgThreadEntryRow(thread: thread, entry: e, name: name, now: now, busy: busy,
                                                     acknowledges: OrgThreadEntries.entryAcknowledges(e, thread: thread, entries: parts.entries.count, holding: parts.holding.count),
                                                     onEdit: onEdit)
                    .modifier(OrgAckStayBoxLook(on: stayed.contains(OrgThreadEntries.seen(e).id), fading: fading.contains(OrgThreadEntries.seen(e).id)))
                case .holding(let h): OrgThreadHoldingRow(thread: thread, exchange: h, name: name, now: now, busy: busy,
                                                          acknowledges: OrgThreadEntries.holdAcknowledges(h, thread: thread, entries: parts.entries.count, holding: parts.holding.count),
                                                          primary: holdPrimary, taskOf: taskOf, onEdit: onEdit)
                }
            }
        }
        // Its own element, so the id stays on the block and each row keeps its own (an id on a plain
        // stack is given to every child element that has none of its own above it).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.entries")
    }
}

/// The time of an answer on a card: the clock today, else the day and the clock (`orgBoxClock`).
private func entryClock(_ at: String, now: Date) -> String { orgBoxClock(at, now: now) }

/// One entry: his words it answers, the answer whole (folded when long), and a quiet line with its
/// own Acknowledge.
struct OrgThreadEntryRow: View {
    @Environment(\.orgAckStayedBox) private var boxStayed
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
            return OrgThreadModel.openedThis(o, by: name)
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
            OrgFoldedMarkdown(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(entry.text), listHidden: ServerClientSettings.shared.listHidden),
                              budget: OrgThreadCardLayout.summaryBudget, id: "org.thread.entry.body", source: source)
            if acknowledges, boxStayed {
                HStack {
                    Spacer(minLength: 0)
                    OrgAckStayKeyRoom(ackId: entry.ackId)
                }
            } else if acknowledges, let edit = OrgThreadEntries.ackEdit(entry) {
                HStack {
                    Spacer(minLength: 0)
                    OrgAckKeySlot {
                        Button { onEdit(edit) } label: { Text("Acknowledge").lineLimit(1) }
                            .buttonStyle(.walnut(.secondary, size: .small))
                            .disabled(busy)
                            .accessibilityLabel("Acknowledge this answer")
                            .accessibilityIdentifier("org.thread.entry.ack")
                            .modifier(OrgAckStayHidden())
                    }
                }
            }
            if let p = entry.previous { OrgThreadEntryNote(title: "Previous summary", text: p.text, source: OrgThreadModel.summarySource(thread)) }
            if let e = entry.earlier { OrgThreadEntryNote(title: "Earlier on this card", text: e, source: OrgThreadModel.summarySource(thread)) }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(boxStayed ? Color.clear : Theme.tintSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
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
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgFeedRow) private var row

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                list?.hold(card: row)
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
/// still waits, or who has it when the turn handed it on (`handedTo`). Holding words with words for
/// him he has not read have their own Acknowledge, which reads them and leaves the question waiting.
struct OrgThreadHoldingRow: View {
    @Environment(\.orgAckStayed) private var stayed
    let thread: OrgThread
    let exchange: OrgThreadModel.Exchange
    let name: String
    let now: Date
    let busy: Bool
    let acknowledges: Bool
    let primary: Bool
    let taskOf: (String) -> (title: String, working: Bool)?
    let onEdit: (OrgThreadEdit) -> Void

    /// The footer: who has it (handed on) or that it still waits, "working on it" only on a card at work;
    /// nil once it no longer waits as he is told (`waits`: `OrgThreadEntries.toldWaits`, the server's
    /// `result_since`), so the row shows its time alone (web thread-reply-entries.tsx).
    static func footer(thread t: OrgThread, answer a: OrgThreadMessage.Answer, waits: Bool = true,
                       taskOf: (String) -> (title: String, working: Bool)?) -> String? {
        guard let ids = a.handedTo else {
            guard waits else { return nil }
            return "Still waiting for its answer\(t.state == "working" ? " \u{00B7} working on it" : "")"
        }
        if ids.isEmpty { return "Waiting for the result" }
        let known = ids.compactMap(taskOf)
        let names = ids.map { taskOf($0)?.title ?? $0 }.joined(separator: ", ")
        // Every task known here and none at work: it was handed on and nobody works on it now.
        if known.count == ids.count, !known.contains(where: \.working) { return "Handed to \(names), no longer working" }
        return "Waiting for the result from \(names)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(OrgThreadModel.quote(exchange))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            if let a = exchange.answer {
                let words = a.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if OrgThreadEntries.answerForHim(a) {
                    // Words for him: read whole, as an answer is.
                    OrgFoldedMarkdown(markdown: TimelineTurnMarker.strip(MessageAboutTag.strip(words), listHidden: ServerClientSettings.shared.listHidden),
                                      budget: OrgThreadCardLayout.summaryBudget, id: "org.thread.entry.holding.body",
                                      source: OrgThreadModel.answerSource(a))
                } else {
                    // Holding words are the agent's: Markdown, paths open.
                    Text(MarkdownParser.inline(words))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(4)
                        .handlingFilePathLinks()
                }
                // The footer names the tasks that have it by their titles, agent words: Markdown, paths open.
                let waits = exchange.messages.contains { OrgThreadEntries.toldWaits(thread, $0) }
                let said = Self.footer(thread: thread, answer: a, waits: waits, taskOf: taskOf)
                Text(MarkdownParser.inline(said.map { "\($0) \u{00B7} \(entryClock(a.at, now: now))" } ?? entryClock(a.at, now: now)))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .handlingFilePathLinks()
                    .accessibilityIdentifier(a.handedTo != nil ? "org.thread.entry.handed" : said == nil ? "org.thread.entry.time" : "org.thread.entry.waits")
                if acknowledges, let edit = OrgThreadEntries.holdAckEdit(exchange) {
                    HStack {
                        Spacer(minLength: 0)
                        Button { onEdit(edit) } label: { Text("Acknowledge").lineLimit(1) }
                            .buttonStyle(.walnut(primary ? .primary : .secondary, size: .small))
                            .disabled(busy)
                            .accessibilityLabel("Acknowledge this reply. The question stays open until its answer comes.")
                            .accessibilityIdentifier("org.thread.entry.holding.ack")
                            .modifier(OrgAckStayHidden())
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Greyed card (`OrgAckStay`): no tint, the card's grey ground shows through.
        .background(Theme.tintSoft.opacity(stayed ? 0 : 0.4), in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.entry.holding")
    }
}
