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
        if let row = his.last(where: { sends($0, m.key) == true }) { return row.id }
        return his.compactMap { row in off(row, from: m.text, at: m.at, key: m.key).flatMap { $0 <= near ? (id: row.id, off: $0) : nil } }.min { $0.off < $1.off }?.id
    }

    /// THE rule for whether a row of the chat is a message of a thread, for a jump to it and for what stands on a card already: by the send
    /// where both know theirs, else by the words, and then how far apart they were written. Nil: it is another message.
    static func off(_ row: ChatMessage, from words: String, at: String, key: String?) -> TimeInterval? {
        if let same = sends(row, key) { return same ? 0 : nil }
        let words = said(words)
        guard !words.isEmpty, said(row.textWithoutContext ?? row.text) == words, let its = WalnutTask.parseISO(row.createdAt), let at = WalnutTask.parseISO(at) else { return nil }
        return abs(its.timeIntervalSince(at))
    }
    /// Whether both are send `key`. Nil: one of them does not know its send.
    private static func sends(_ row: ChatMessage, _ key: String?) -> Bool? {
        guard let key, !key.isEmpty else { return nil }
        if [row.walnutMessageId, row.clientMessageId, row.messageId].contains(key) { return true }
        return row.walnutMessageId == nil && row.clientMessageId == nil ? nil : false
    }
    private static func said(_ s: String) -> String { squashed(MessageAboutTag.strip(CardTagLines.strip(s))) }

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
