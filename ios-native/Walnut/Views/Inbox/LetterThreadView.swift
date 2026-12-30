import SwiftUI
import UIKit

/// The letter's conversation: the human's answers and replies, and whatever the
/// origin agent wrote back, oldest first. The reader shows it in a box with its
/// own scroll under the letter, opening at the newest turn (`LetterConversationBox`).
///
/// A turn can be plain text or carry a rich body of its own (an agent replying
/// with `wn tools call human_inbox_reply --markdown`), and the rich body goes
/// through the same two renderers the letter body uses.
///
/// Under each of the human's own turns sits its status line (`LetterReplyStatus`):
/// who it went to, when, and how far it got, tappable into that session. Replies
/// the server does not have yet (on their way, or refused) are pending bubbles
/// with the same line, in send order with the recorded turns (`LetterThreadItem`),
/// and a refused one keeps its words there with Retry and Edit until the human
/// decides.
struct LetterThreadView: View {
    let letter: Letter
    var pending: [LetterReplyStore.PendingReply] = []
    /// The status line for a recorded human turn, nil for none.
    var status: (LetterThreadEntry) -> LetterReplyStatus? = { _ in nil }
    /// The status line for a pending reply.
    var pendingStatus: (LetterReplyStore.PendingReply) -> LetterReplyStatus = { _ in
        .sending(recipient: LetterReplyStatus.unknownRecipient)
    }
    var onOpenSession: (String) -> Void = { _ in }
    var onRetryTurn: (LetterThreadEntry) -> Void = { _ in }
    var onRetryPending: (String) -> Void = { _ in }
    var onEditPending: (String) -> Void = { _ in }
    var onOpenTask: (String, String?) -> Void = { _, _ in }
    /// The pictures that went with a reply, by its `clientId`, when this phone
    /// still holds them (`LetterReplyStore.images(ofReply:)`).
    var pictures: (String) -> [Data] = { _ in [] }
    /// The pictures a recorded human turn shows (`LetterReplyStore.images(ofTurn:)`):
    /// a reply's by its `clientId`, a decision answer's by its recorded names.
    var turnPictures: ((LetterThreadEntry) -> [Data])? = nil

    /// The gap between replies.
    static let rowSpacing: CGFloat = 10

    /// How long a Retry's move down the thread takes (the reader animates it).
    static let moveDuration: Double = 0.3

    /// The reply a Retry is moving right now, drawn lifted off the page until
    /// the move ends.
    @State private var movingId: String?

    var body: some View {
        let items = LetterThreadItem.ordered(entries: letter.threadEntries, pending: pending)
        // The reader's bar above this pane names the thread (`conversationBar`).
        VStack(alignment: .leading, spacing: Self.rowSpacing) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 5) {
                    switch item {
                    case .turn(let entry):
                        turn(entry)
                        if !entry.isHuman {
                            EmailItemsView(letterId: letter.id, items: entry.items ?? [],
                                           linkSource: letter.linkSource(for: entry), onOpenTask: onOpenTask)
                        }
                        if entry.isHuman, let line = status(entry) {
                            LetterReplyStatusLine(
                                status: line,
                                onOpenSession: onOpenSession,
                                onRetry: { onRetryTurn(entry) },
                                onEdit: {}
                            )
                        }
                    case .pending(let reply):
                        pendingBubble(reply)
                        LetterReplyStatusLine(
                            status: pendingStatus(reply),
                            onOpenSession: onOpenSession,
                            onRetry: { onRetryPending(reply.id) },
                            onEdit: { onEditPending(reply.id) }
                        )
                    }
                }
                // A Retry sends an older refused reply to the end, past the rows
                // after it, and the reader animates that move. The row travels as
                // ONE opaque piece drawn over the rows it passes: its words and
                // buttons change in place at once, and only the row's position is
                // animated. Animated leaf by leaf, the old red line and its Retry
                // and Edit faded out where they had been while the other rows slid
                // through them, text over text for about 100ms (r5 gate, P2).
                // The page colour reaches half the row spacing past each edge, so
                // a row it covers is cut in the gap between replies, never flush
                // against its words (a covered "2:00 AM" read as its own line).
                // While it moves it is a card with a hairline edge, so the row
                // passing over the others reads as one piece on top of them
                // (build 84 gate, P3); once in place it is flat page again. No
                // shadow: a shadow on a moving layer is redrawn every frame, and
                // on black it is not seen anyway.
                .background { rowBackground(item, lifted: item.id == movingId) }
                .transaction { $0.animation = nil }
                .geometryGroup()
                .zIndex(item.isSending || item.id == movingId ? 1 : 0)
                // What a Send scrolls to: this reply and its status line.
                .id(item.id)
            }
        }
        .onChange(of: items.map(\.id)) { old, new in
            guard let moved = LetterThreadItem.movedDown(old: old, new: new),
                  items.first(where: { $0.id == moved })?.isSending == true
            else { return }
            movingId = moved
            Task { @MainActor in
                // A little past the move: its first frame is drawn a frame or two
                // after this change, and a card put down at exactly the duration
                // left the row flat for its last few points of travel.
                try? await Task.sleep(for: .seconds(Self.moveDuration + 0.1))
                if movingId == moved { movingId = nil }
            }
        }
        // `.contain` first: an identifier on a plain container is stamped onto
        // every child, which erased the turn and status-line identifiers.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox.letter.thread")
    }

    @ViewBuilder
    private func rowBackground(_ item: LetterThreadItem, lifted: Bool) -> some View {
        let edge = Self.rowSpacing / 2
        if lifted {
            let card = RoundedRectangle(cornerRadius: Theme.Radius.md + edge, style: .continuous)
            card.fill(Color(.systemBackground))
                .overlay { card.strokeBorder(Color(.separator), lineWidth: 1) }
                .padding(-edge)
        } else if item.isSending {
            Color(.systemBackground).padding(.vertical, -edge)
        }
    }

    /// `by`: the task that wrote a human turn in the user's place, named instead of "You".
    @ViewBuilder
    private func header(isHuman: Bool, date: Date?, by: LetterAnsweredBy? = nil) -> some View {
        let icon = Image(systemName: isHuman && by == nil ? "person.fill" : "sparkles").font(Theme.Glyph.xs.font())
        let name = Text(isHuman ? (by.map { $0.label(or: "A task") } ?? "You") : "Agent").font(.caption2.weight(.semibold))
        let when = date.map { Text($0.formatted(date: .abbreviated, time: .shortened)).font(.caption2) }
        // Name and date side by side while both fit whole; else the date goes under the name, so a
        // task's long name or a large text size never pushes the turn past the screen.
        LetterTurnHeaderLayout {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                icon
                name.lineLimit(2).truncationMode(.tail)
            }
            if let when { when.foregroundStyle(Theme.secondaryOnCard) }
        }
        .foregroundStyle(.secondary)
    }

    private func turn(_ entry: LetterThreadEntry) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            header(isHuman: entry.isHuman, date: entry.date, by: entry.by)

            if let body = entry.body, !body.isEmpty {
                if entry.isHTMLBody {
                    LetterRoutedHTMLBody(letterId: letter.id, inline: body, route: letter.turnBodyRouteURL(entry),
                                         linkSource: letter.linkSource(for: entry))
                } else {
                    // Same remote-image block as the letter body — a thread turn
                    // is agent-authored text too.
                    LetterMarkdownBody(markdown: body)
                        .linked(from: letter.linkSource(for: entry))
                }
            } else if entry.isHTMLBody, entry.bodyDeferred == true {
                LetterRoutedHTMLBody(
                    letterId: letter.id, inline: nil, route: letter.turnBodyRouteURL(entry),
                    sizeBytes: entry.bodyBytes, idPrefix: "inbox.letter.turn",
                    linkSource: letter.linkSource(for: entry)
                )
            } else if let text = entry.text, !text.isEmpty {
                if entry.isPersonWritten {
                    // The human's own words, shown as they typed them.
                    Text(OrgDecisionAck.said(text))
                        .font(.callout)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("inbox.letter.humanTurn")
                } else {
                    // An agent's plain reply is agent-authored markdown like a rich
                    // turn: the same renderer (task, file and letter links, and the
                    // remote-image block), at the turn's callout size.
                    LetterMarkdownBody(markdown: text)
                        .linked(from: letter.linkSource(for: entry))
                        .markdownBodyFont(.callout)
                        .accessibilityIdentifier("inbox.letter.agentTurn")
                }
            } else if entry.bodyFile != nil, (entry.images ?? []).isEmpty {
                // The index kept the turn but its body file is gone. Say so
                // rather than rendering an empty card.
                Text("This reply's body is no longer on disk.")
                    .font(.caption)
                    .foregroundStyle(Theme.secondaryOnCard)
            }
            if entry.isHuman {
                SentPictures(
                    datas: turnPictures?(entry) ?? (entry.clientId.map(pictures) ?? []), count: entry.images?.count ?? 0,
                    identifier: "inbox.letter.humanTurnPictures"
                )
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            entry.isHuman ? Color(.secondarySystemBackground) : Theme.tintSoft,
            in: Theme.Radius.shape(Theme.Radius.md)
        )
    }

    /// A reply the server does not have yet: the human's words, as they will read
    /// once recorded, so the bubble does not jump when the recorded turn replaces it.
    /// Full opacity while sending too: the status line under it says "Sending", and
    /// a see-through bubble let the rows a Retry moves it past show through it.
    private func pendingBubble(_ reply: LetterReplyStore.PendingReply) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            header(isHuman: true, date: reply.createdAt)
            if !reply.text.isEmpty {
                Text(OrgDecisionAck.said(reply.text))
                    .font(.callout)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("inbox.letter.pendingReply")
            }
            SentPictures(
                datas: pictures(reply.id), count: reply.imageCount ?? 0,
                identifier: "inbox.letter.pendingReplyPictures"
            )
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: Theme.Radius.shape(Theme.Radius.md))
    }
}

/// One row of the thread: a recorded turn, or a reply the server does not have
/// yet.
///
/// ONE list, in the order things were sent. Pending replies used to follow every
/// recorded turn, so a new reply, recorded at once, rendered ABOVE an older
/// refused reply still waiting as pending (2026-09-29 gate, P1-B). Ordering them
/// by time then compared two clocks, the phone's send time and the server's
/// record time: with the server 10s behind the phone, a reply sent 3s after a
/// refused one rendered above it (r4 gate, P2-1).
///
/// So a pending reply is placed by SEQUENCE, never by a clock: right after the
/// recorded turns that were on record when it was sent (`afterTurns`), and after
/// the replies pending before it (the store keeps them in send order; a Retry of
/// a refused reply is a new send and moves it last). The thread is append-only,
/// so when the server records the reply it lands in that same slot, and its row
/// keeps its identity (`reply-<clientId>` in both forms).
enum LetterThreadItem: Identifiable, Equatable {
    case turn(LetterThreadEntry)
    case pending(LetterReplyStore.PendingReply)

    var id: String {
        switch self {
        case .turn(let entry): return entry.clientId.map { "reply-\($0)" } ?? "turn-\(entry.id)"
        case .pending(let reply): return "reply-\(reply.id)"
        }
    }

    var isHuman: Bool {
        switch self {
        case .turn(let entry): return entry.isHuman
        case .pending: return true
        }
    }

    /// A reply on its way to the server: the one kind of row that moves down the
    /// thread (a Retry sends it after everything on record), so it is drawn on top.
    var isSending: Bool {
        if case .pending(let reply) = self { return reply.state == .sending }
        return false
    }

    /// The one row that moved down past others between two orderings (a Retry
    /// sends a refused reply after everything on record), or nil. Rows that came
    /// or went are ignored: only a change in the order of the rows in both counts.
    static func movedDown(old: [String], new: [String]) -> String? {
        let both = Set(old).intersection(new)
        let before = old.filter(both.contains)
        let after = new.filter(both.contains)
        guard before != after else { return nil }
        for (index, id) in before.enumerated() {
            guard let later = after.firstIndex(of: id), later > index else { continue }
            var rest = before
            rest.remove(at: index)
            if rest == after.filter({ $0 != id }) { return id }
        }
        return nil
    }

    /// Recorded turns in the server's order, each pending reply in its slot (see
    /// the type's note). A pending reply whose `clientId` is already on record is
    /// dropped: the recorded turn is the same reply.
    static func ordered(
        entries: [LetterThreadEntry], pending: [LetterReplyStore.PendingReply]
    ) -> [LetterThreadItem] {
        let recordedIds = Set(entries.compactMap(\.clientId))
        // (slot, reply): the reply goes before entries[slot]. Slots never go
        // down along the send order, so a later reply is never above an earlier one.
        var slotted: [(slot: Int, reply: LetterReplyStore.PendingReply)] = []
        var floor = 0
        for reply in pending where !recordedIds.contains(reply.id) {
            let own = reply.afterTurns ?? legacySlot(reply, in: entries)
            let slot = min(max(own, floor), entries.count)
            floor = slot
            slotted.append((slot, reply))
        }
        var out: [LetterThreadItem] = []
        out.reserveCapacity(entries.count + slotted.count)
        var next = 0
        for (index, entry) in entries.enumerated() {
            while next < slotted.count, slotted[next].slot <= index {
                out.append(.pending(slotted[next].reply))
                next += 1
            }
            out.append(.turn(entry))
        }
        out.append(contentsOf: slotted[next...].map { .pending($0.reply) })
        return out
    }

    /// A reply saved before `afterTurns` existed: after the turns recorded no
    /// later than it was sent (a tie goes to the recorded turn).
    private static func legacySlot(_ reply: LetterReplyStore.PendingReply, in entries: [LetterThreadEntry]) -> Int {
        let sent = reply.createdAt.timeIntervalSince1970 * 1000
        return entries.firstIndex { ($0.at ?? 0) > sent } ?? entries.count
    }
}

/// One reply's status line, and under it the Retry and Edit a refused reply
/// offers.
///
/// The line opens the session only when it is the one thing to tap: never while
/// Retry or Edit are shown, because they sit right under it and a tap that just
/// misses one of them must not open a different screen. Retry and Edit are 44pt
/// targets, apart from the line.
///
/// Text colours clear 4.5:1 on the page in light and dark: the system label
/// colour for a reply that went (secondaryLabel measured 3.44:1), and the theme's
/// text inks for the lines that need a look (`Theme.dangerText`, and the amber
/// `Theme.stuckText`; system red measured 3.55:1).
struct LetterReplyStatusLine: View {
    let status: LetterReplyStatus
    let onOpenSession: (String) -> Void
    let onRetry: () -> Void
    let onEdit: () -> Void
    /// The X: the words it hid. The reply stays where it is; a new status (sent, refused) shows
    /// the line again.
    @State private var closedText: String?

    var body: some View {
        if status.text != closedText {
            HStack(alignment: .top, spacing: 0) {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
                NoticeCloseButton("inbox.letter.replyStatus.close", label: "Hide this status") {
                    closedText = status.text
                }
            }
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The label is the sentence alone: the glyphs are decoration, and a
            // symbol's own spoken name ("checkmark") must not lead the line.
            if status.opensSession, let sessionId = status.sessionId {
                Button {
                    onOpenSession(sessionId)
                } label: {
                    line(tappable: true)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(status.text)
                .accessibilityHint("Opens the agent's session")
                .accessibilityIdentifier("inbox.letter.replyStatus")
            } else {
                line(tappable: false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(status.text)
                    .accessibilityIdentifier("inbox.letter.replyStatus")
            }
            if status.offersRetry || status.offersEdit {
                Group {
                    if status.isBusy {
                        // The row keeps the buttons' exact size while their Retry
                        // is on the way, so nothing under it moves. Progress only:
                        // the line above already says "Sending to ...".
                        buttons.hidden().overlay(alignment: .leading) {
                            ProgressView()
                                .controlSize(.small)
                                .padding(.leading, 14)
                                .accessibilityLabel("Sending")
                                .accessibilityIdentifier("inbox.letter.replyRetrying")
                        }
                    } else {
                        buttons
                    }
                }
                .padding(.leading, 12)
            }
        }
        .padding(.horizontal, 4)
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            if status.offersRetry {
                // The line's one main action. A small family button draws 32pt and keeps a 44pt touch.
                Button("Retry", action: onRetry)
                    .buttonStyle(.walnut(.primary, size: .small))
                    .fixedSize()
                    .accessibilityIdentifier("inbox.letter.replyRetry")
            }
            if status.offersEdit {
                Button("Edit", action: onEdit)
                    .buttonStyle(.walnut(.secondary, size: .small))
                    .fixedSize()
                    .accessibilityIdentifier("inbox.letter.replyEdit")
            }
        }
    }

    private func line(tappable: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: icon)
                .font(.caption2)
                .foregroundStyle(iconColor)
                .accessibilityHidden(true)
            // A busy line keeps the height of the words it replaced.
            ZStack(alignment: .topLeading) {
                if let reserved = status.reservedText {
                    Text(reserved)
                        .font(.caption)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .accessibilityHidden(true)
                }
                Text(status.text)
                    .font(.caption)
                    .foregroundStyle(textColor)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if tappable {
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(iconColor)
                    .accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var icon: String {
        switch status.tone {
        case .settled: return "checkmark.circle"
        case .waiting: return "clock"
        case .held: return "tray.full"
        case .unconfirmed: return "questionmark.circle"
        case .problem: return "exclamationmark.circle"
        }
    }

    private var textColor: Color {
        switch status.tone {
        case .settled, .waiting: return Color(.label)
        case .held, .unconfirmed: return Theme.stuckText
        case .problem: return Theme.dangerText
        }
    }

    private var iconColor: Color {
        switch status.tone {
        case .settled, .waiting: return .secondary
        case .held, .unconfirmed: return Theme.stuckText
        case .problem: return Theme.dangerText
        }
    }
}

/// The pictures that went with a human turn: their thumbnails while this phone
/// holds them, else one line saying how many (the server keeps them, the phone
/// cannot read them back). Draws nothing for a turn without pictures.
struct SentPictures: View {
    let datas: [Data]
    let count: Int
    let identifier: String
    @State private var thumbs: [UIImage] = []

    var body: some View {
        if !datas.isEmpty {
            HStack(spacing: 6) {
                ForEach(Array(thumbs.enumerated()), id: \.offset) { _, image in
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 64, height: 64)
                        .clipShape(Theme.Radius.shape(Theme.Radius.sm))
                }
            }
            .frame(minHeight: 64, alignment: .leading)
            .task(id: datas.map(\.count)) {
                let source = datas
                thumbs = await Task.detached(priority: .userInitiated) {
                    source.compactMap { SelectedImage.thumbnail(from: $0, maxDimension: 192) }
                }.value
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(ReplyPictures.sentLine(datas.count) ?? "")
            .accessibilityIdentifier(identifier)
        } else if let line = ReplyPictures.sentLine(count) {
            Label(line, systemImage: "photo")
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(identifier)
        }
    }
}
