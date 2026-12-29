import Foundation

/// A reply the page still draws from its stream because no transcript read has held it
/// yet (a provisional row, `SessionConversationStore.reconcile`): how its words are
/// compared with a saved row's, and where it stands among the saved rows.
///
/// 2026-12-11, on a phone, a large session on a remote host while the Mac was off:
/// a message sent from the phone showed for about a second, then vanished, and came
/// back once the turn ended and the Mac answered. Two things met:
///  - the replica built the page from the host's stream file with the slim parser, which
///    keeps the lines Walnut hides from a reply (a thread's card lines); the page's own
///    copy of that reply, drawn from the stream, has them taken out, so no read from the
///    replica ever held the reply's words and the provisional row stayed owed;
///  - an owed row was put after every saved row on each read, so the row of the message
///    he sent next landed above a screen of old reply.
///
/// The class: a row the page draws from its stream never stands below a turn that began
/// after it, and a read holds a streamed reply whichever parser wrote the saved row.
enum SessionOwedRows {
    /// Where the page stood when something came after an owed row (a message the person
    /// sent, a turn that began).
    struct Place: Equatable {
        /// The last saved row the page held then, and its time (the server's).
        var afterID: String?
        var afterTime: String?
        /// The message sent then (`ChatMessage.clientMessageId`): its row, once a read
        /// brings it, is the first thing after the owed row.
        var beforeSend: String?
    }

    /// `saved` with the owed rows in their places. An owed row stands before the row of
    /// the message sent after it. While that message is still a bubble (`bubbles`: the
    /// ids of the sends the page still draws itself) it stands at the end, the bubble
    /// below it: whatever a read brings meanwhile was saved before the message. With no
    /// such message (a turn that began by itself), or one whose row names no id (an
    /// older host), it stands before the first row that begins a turn (a message, or the
    /// first row of a turn begun on a hidden line) among the rows saved after its place
    /// was taken, else at the end: rows of its own turn that a read brings late begin no
    /// turn, so they stay above it. Rows with one place keep their order.
    static func placing(_ owed: [ChatMessage], in saved: [ChatMessage], places: [String: Place],
                        bubbles: Set<String>) -> [ChatMessage] {
        guard !owed.isEmpty else { return saved }
        // The index in `saved` each owed row goes in front of (`saved.count`: the end).
        var before: [Int: [ChatMessage]] = [:]
        for row in owed {
            before[index(of: places[row.id], in: saved, bubbles: bubbles), default: []].append(row)
        }
        var out: [ChatMessage] = []
        out.reserveCapacity(saved.count + owed.count)
        for (i, row) in saved.enumerated() {
            if let rows = before[i] { out += rows }
            out.append(row)
        }
        return out + (before[saved.count] ?? [])
    }

    private static func index(of place: Place?, in saved: [ChatMessage], bubbles: Set<String>) -> Int {
        guard let place else { return saved.count }
        if let send = place.beforeSend {
            if let at = saved.firstIndex(where: { $0.isUser && $0.walnutMessageId == send }) { return at }
            if bubbles.contains(send) { return saved.count }
        }
        // The rows saved after the place was taken: after its row, or, when that row left
        // the page (a window that moved on), the rows the server's times put after it.
        let from: Int
        if let id = place.afterID, let at = saved.lastIndex(where: { $0.id == id }) {
            from = at + 1
        } else if let time = place.afterTime {
            from = saved.firstIndex(where: { $0.createdAt > time }) ?? saved.count
        } else {
            // The page held nothing then: what a read brings may be older than the owed row.
            return saved.count
        }
        return saved[from...].firstIndex(where: beginsTurn) ?? saved.count
    }

    private static func beginsTurn(_ row: ChatMessage) -> Bool {
        (row.isUser && row.kind == nil) || row.opensTurn == true
    }

    /// A reply's words as the page draws them: without the lines Walnut hides
    /// (`InternalLines`), and without the line naming the tasks it is about, which rides
    /// as ids (`MessageAboutTag`). A reply still streaming is read this way when its turn
    /// ends, and a saved row is read this way when a read is asked whether it holds that
    /// reply (`SessionConversationStore.carried`): the leader's parse took those lines
    /// out of the row, a replica reading a host's stream file left them in. With threads_list_hidden
    /// on (`listHidden`, the caller reads it), the leader's parse takes an agent's own thread list out too,
    /// and the wrapper tag around a thread block a reply keeps (`keptBlockWrappers`), as the page does.
    static func words(_ raw: String, listHidden: Bool) -> MessageAboutTag.Reading {
        MessageAboutTag.read(InternalLines.strip(raw, listHidden: listHidden, keptBlockWrappers: .drop))
    }
}
