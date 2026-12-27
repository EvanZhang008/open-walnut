import SwiftUI

/// "Show in chat" on a reply of the lighter page (`OrgLight`): his message, as the chat it went to draws it. A thread keeps no
/// link to its chat row, so the row is found the way he would: by the message's own id where both sides have it, else by his
/// words, the row nearest in time (web/src/components/org/thread-chat-jump.ts).
enum OrgLightChat {
    /// A row of the same words this far from his message's time is another message.
    static let near: TimeInterval = 600

    /// The chat row that is message `m`.
    static func row(of m: OrgThreadMessage, in rows: [ChatMessage]) -> String? {
        let his = rows.filter { $0.isUser && $0.kind == nil }
        if let key = m.key, let row = his.last(where: { [$0.walnutMessageId, $0.clientMessageId, $0.messageId].contains(key) }) { return row.id }
        guard let at = WalnutTask.parseISO(m.at) else { return nil }
        let words = squashed(MessageAboutTag.strip(CardTagLines.strip(m.text)))
        guard !words.isEmpty else { return nil }
        return his.compactMap { row -> (id: String, off: TimeInterval)? in
            guard squashed(MessageAboutTag.strip(CardTagLines.strip(row.textWithoutContext ?? row.text))) == words, let its = WalnutTask.parseISO(row.createdAt) else { return nil }
            let off = abs(its.timeIntervalSince(at))
            return off <= near ? (row.id, off) : nil
        }
        .min { $0.off < $1.off }?.id
    }

    /// A page of the chat older than `rows` can hold message `m`.
    static func canBeOlder(_ m: OrgThreadMessage, than rows: [ChatMessage]) -> Bool {
        guard let at = WalnutTask.parseISO(m.at), let first = rows.first.flatMap({ WalnutTask.parseISO($0.createdAt) }) else { return false }
        return first.timeIntervalSince(at) > -near
    }

    private static func squashed(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
}

/// One jump of a chat to a row of it.
struct TimelineShow: Equatable {
    let messageID: String
    let n: Int
}

/// A message he wants to see in the chat his Threads lie over: a card asks, the chat's page takes it. One object for the page's
/// life, so nothing on the list is drawn again for it.
@MainActor @Observable
final class OrgChatJump {
    var asked: OrgThreadMessage?
}

extension EnvironmentValues {
    /// Nil where the page lies over no chat.
    @Entry var orgChatJump: OrgChatJump? = nil
}
