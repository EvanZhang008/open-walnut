import Foundation

/// What he answered on a card of the chat (`ChatCardsModel`): it stands there for the visit, or till it is known to
/// have reached nobody.
struct ChatCardPick: Equatable {
    let choice: ChatCardFact.Choice
    /// Its card's foot, which says how it went (`TimelineCards.foldKey`).
    let card: String
    /// When its thread was last written, as he answered.
    let since: String
    /// The thread no longer asked it, since.
    private(set) var moved = false

    init(_ choice: ChatCardFact.Choice, card: String, since: String) {
        self.choice = choice
        self.card = card
        self.since = since
    }

    /// The list is read: `ask` is what the thread asks now (nil: nothing), `at` when it was last written. False: it had
    /// gone on and asks this very question again, for his answer was taken back or never delivered (the server's
    /// thread-take-back.ts). A read as old as his press says nothing of it. Pure.
    mutating func stands(ask: String?, at: String) -> Bool {
        guard ask == choice.ask else { moved = true; return true }
        return !moved || at == since
    }
}

/// An answer as a card of the chat sends it (`OrgThreadsStore.answerFromCard`).
struct ChatCardAnswer {
    let thread: OrgThread
    let text: String
    let images: [SelectedImage]
    let asked: OrgThreadAsked
    /// The option he pressed; nil: his own words.
    let pick: String?
    let draftKey: String?
    /// How far his card went (`ChatCardsModel.cardAt`).
    let cardAt: String?
}

/// A send of his from the chat's cards that waits for his Mac (`HeldSessionSends`).
struct ChatCardHeld: Equatable {
    /// The foot that says so.
    let card: String
    let threadId: String
    /// What it answers there; nil: a reply.
    let choice: ChatCardFact.Choice?

    /// The held send of `text` that left from `draft`: the newest, for the same words may wait there twice. Nil: the
    /// server holds it some other way (an answer to a letter), and never says what became of it. Pure.
    static func id(of text: String, from draft: String, in records: [HeldSessionSends.Record]) -> String? {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return records.last { r in
            guard case .thread(let key, _)? = r.origin else { return false }
            return key == draft && r.text == words
        }?.messageId
    }
}
