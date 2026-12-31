import SwiftUI

/// An option the user presses takes with it the words typed for that decision: a condition typed beside
/// an option changes what it means, so the option sent without it would start the work on the wrong
/// terms. The web's `answer-fields.tsx`.
///
/// One rule for every card with options and a words box (a thread's card, a task's ask card): the press
/// sends the BOX (`ReplyBox`, `answers:`), with the option as what it sends. So the words, pictures and
/// dictation leave by the one way they always leave a box, and a failed send keeps them in it. With no
/// words for this decision in any box, the option goes alone.
@MainActor
final class AnswerFields {
    /// Sends the typed words with the option: true once taken, false keeps them in their box.
    typealias Send = @MainActor (String, [SelectedImage]) async -> Bool

    struct Field {
        /// It has something to send: words, a picture, a dictation still coming in.
        let holds: @MainActor () -> Bool
        let press: @MainActor (@escaping Send) -> Void
        /// It has nothing to send, and he pressed: what it does with a take that only listens.
        var passes: @MainActor () -> Void = {}
    }

    /// The boxes on screen, by draft key, each under the box that put it there: one drawn anew under
    /// the same key is not taken out by the old one leaving.
    private var fields: [String: (owner: ObjectIdentifier, field: Field)] = [:]

    func add(_ key: String, owner: AnyObject, _ field: Field) { fields[key] = (ObjectIdentifier(owner), field) }
    func remove(_ key: String, owner: AnyObject) {
        if fields[key]?.owner == ObjectIdentifier(owner) { fields[key] = nil }
    }

    /// A box on screen under one of `keys` has something to send.
    func holds(_ keys: [String]) -> Bool { keys.contains { fields[$0]?.field.holds() == true } }

    /// Any of them does.
    var writing: Bool { fields.values.contains { $0.field.holds() } }

    /// He pressed an option. `keys`: the drafts whose words answer this decision now; words begun for
    /// something else (a reply to another message) are not among them and stay where they are. `send`
    /// gets the words, the pictures and the draft they are in (nil: none typed).
    func press(_ keys: [String], send: @escaping @MainActor (String, [SelectedImage], String?) async -> Bool) {
        for key in keys {
            guard let field = fields[key]?.field else { continue }
            guard field.holds() else { field.passes(); continue }
            return field.press { words, images in await send(words, images, key) }
        }
        Task { _ = await send("", [], nil) }
    }

    /// What an answer in words says when it is an option and the user's own words with it: the server reads the
    /// option from the first line (thread-return.ts picksChoice, with the web's own answer-fields). Pure.
    nonisolated static func optionWithWords(_ label: String, _ words: String, joined: String = "\n\n") -> String {
        let own = words.trimmingCharacters(in: .whitespacesAndNewlines)
        return own.isEmpty ? label : label + joined + own
    }
}
