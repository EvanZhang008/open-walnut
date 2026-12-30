import Foundation

/// An emoji the agent put on his own message in place of a written answer (`reactions`, additive).
struct MessageReaction: Codable, Hashable {
    let emoji: String
    /// When, as an ISO time.
    let at: String

    init(emoji: String, at: String) { self.emoji = emoji; self.at = at }

    private enum CodingKeys: String, CodingKey { case emoji, at }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        emoji = try c.decode(String.self, forKey: .emoji).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !emoji.isEmpty else { throw DecodingError.dataCorruptedError(forKey: .emoji, in: c, debugDescription: "no emoji") }
        at = (try? c.decodeIfPresent(String.self, forKey: .at)) ?? ""
    }
}

/// A message's `reactions`, read leniently: a value of another shape is none, never a message that
/// cannot be read. Only ever drawn: nothing judges a message read or answered by it.
struct MessageReactions: Codable, Hashable {
    var list: [MessageReaction]
    init(_ list: [MessageReaction]) { self.list = list }

    init(from decoder: Decoder) throws {
        struct Lenient: Decodable {
            let reaction: MessageReaction?
            init(from decoder: Decoder) throws { reaction = try? MessageReaction(from: decoder) }
        }
        list = ((try? decoder.singleValueContainer().decode([Lenient].self)) ?? []).compactMap(\.reaction)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(list)
    }

    /// What a screen reader says for them.
    static func spoken(_ list: [MessageReaction]) -> String { "Reacted with \(list.map(\.emoji).joined(separator: " "))" }
}
