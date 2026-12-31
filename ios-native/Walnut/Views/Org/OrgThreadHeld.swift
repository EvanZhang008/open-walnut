import Foundation

/// A decision letter or a Board choice a thread waits on him for (server core/org/letter-thread-model.ts and
/// choice-thread-model.ts). Its card asks that question, so the choices are the card's own, and his answer goes to the letter or to
/// the Board, as the web's ThreadLetterAnswer and ThreadChoiceAnswer send it: one decision, answered in either place.
enum OrgThreadHeld: Equatable {
    case letter(OrgThread.HeldLetter), choice(OrgThread.HeldChoice)

    /// What `t` holds and still waits for. Nil: an ordinary thread, or one already decided.
    static func of(_ t: OrgThread) -> OrgThreadHeld? {
        guard t.closed == nil, t.state == "needs" else { return nil }
        if let l = t.letter, l.done != true, l.off != true { return .letter(l) }
        if let c = t.choice, c.done != true, c.off != true { return .choice(c) }
        return nil
    }

    /// What `t` holds, when `ask` is the question the card asks now: only an answer to that one is the letter's or the Board's.
    static func answered(by ask: String?, on t: OrgThread?) -> OrgThreadHeld? {
        guard let t, let ask, ask == t.askId else { return nil }
        return of(t)
    }

    var options: [OrgThread.Option] {
        switch self {
        case .letter(let l): return l.options.map { .init(id: $0.id, label: $0.label, detail: $0.description, recommended: $0.recommended) }
        case .choice(let c): return c.options.map { .init(id: $0.value, label: $0.label, recommended: $0.value == c.recommended ? true : nil) }
        }
    }

    /// The list with each held question's choices on its card (`OrgThread.options`), where every page reads a card's choices. A
    /// question with no id (an older server) gets none: a press on one could not be told from words to the chat.
    static func offered(_ all: [OrgThread]?) -> [OrgThread]? {
        func missing(_ t: OrgThread) -> [OrgThread.Option]? {
            guard t.askId != nil, let options = of(t)?.options, !options.isEmpty, options != t.options else { return nil }
            return options
        }
        guard var out = all, out.contains(where: { missing($0) != nil }) else { return all }
        for i in out.indices { if let options = missing(out[i]) { out[i].options = options } }
        return out
    }

    /// The letter or the choice.
    var id: String { switch self { case .letter(let l): l.id; case .choice(let c): c.id } }

    /// Where his answer goes, and what it says.
    enum Way: Codable, Equatable {
        case letterOption(id: String, action: String, words: String)
        case letterWords(id: String, text: String)
        case board(owner: String, id: String, option: String?, text: String?)
        var id: String { switch self { case .letterOption(let id, _, _), .letterWords(let id, _), .board(_, let id, _, _): id } }
    }

    /// `words`: what the card sends, with the option's label at its head when he pressed one (`AnswerFields.optionWithWords`).
    func way(_ words: String, pick: String?) -> Way {
        let option = options.first { $0.label == pick }
        let own = option.map { String(words.dropFirst($0.label.count)).trimmingCharacters(in: .whitespacesAndNewlines) } ?? words
        switch self {
        case .letter(let l):
            return option.map { .letterOption(id: l.id, action: $0.id, words: own) } ?? .letterWords(id: l.id, text: words)
        case .choice(let c):
            return .board(owner: c.board, id: c.id, option: option?.id, text: own.isEmpty ? nil : own)
        }
    }

    /// Sends it. `pressedAgo`: how long ago he pressed it, for one that waited here. `drew`: how far the thread's card he sent it from went. `letter`: the letter as the server has it then. A refusal says why in the words the card shows (`Not sent: ...`).
    static func send(_ way: Way, images: [ImagePayload], messageId: String, pressedAgo: Int? = nil, drew: String?,
                     letter: @MainActor (LetterActionResult) -> Void = { _ in }) async throws -> OrgDecisionAck.Receipt {
        do {
            switch way {
            case .letterOption(let id, let action, let words):
                // The option is on the letter whatever became of the message that tells its task.
                let r = try await WalnutAPI().answerLetter(id: id, actionId: action, freeText: words, images: images, drew: drew)
                return r.delivery?.isHeldForMac == true ? .queued : .taken
            case .letterWords(let id, let text):
                guard !text.isEmpty else { throw refusal("Not sent: add a few words to go with the picture.") }
                let r = try await WalnutAPI().replyToLetter(id: id, text: text, clientId: messageId, images: images, drew: drew), receipt = OrgDecisionAck.receipt(r.delivery)
                await letter(r)
                if receipt == .failed { throw notHandedOn }
                return receipt
            case .board(let owner, let id, let option, let text):
                guard option != nil || text != nil else { throw refusal("Not sent: add a few words to go with the picture.") }
                try await WalnutAPI().answerBoardChoice(owner: owner, choiceId: id, option: option, text: text, images: images, pressedAgo: pressedAgo, drew: drew)
                return .taken
            }
        } catch let error as APIError {
            guard case .server(let status, let code, _, _, _) = error, !code.hasPrefix("op_") else { throw error }
            // Answered somewhere else: nothing is left to answer, but what he wrote with it went nowhere.
            if status == 409, case .letterOption(_, _, let words) = way {
                throw elsewhere(words, images)
            }
            if status == 409, code == "choice_answered" || code == "already_answered", case .board(_, _, .some, let text) = way { throw elsewhere(text ?? "", images) }
            if status == 501 { throw refusal("Not sent: Boards are read only here. Answer it from the main Walnut.") }
            throw error
        }
    }

    /// The server has the words and could not hand them on (`failed`): they answer nothing yet. No refusal, so the next try is the
    /// same send (`SendAttemptIds.settle`), which the server hands on again.
    static let notHandedOn = APIError.server(status: 502, code: "not_handed_on", message: "Not sent: the task that asked could not be reached. Try again.",
                                             serverHash: nil, serverContent: nil)

    /// The question of the option he pressed was answered somewhere else: nothing of this press is on it, and only what he wrote
    /// with it is his to have back.
    static func elsewhere(_ words: String, _ images: [ImagePayload]) -> Error {
        words.isEmpty && images.isEmpty ? KeptWrites.Changed() : refusal(answeredElsewhere)
    }
    static let answeredElsewhere = "Not sent: it was answered elsewhere. Your words are still here."
    static let answeredUnsure = "It is answered already. Your words may not have arrived with it: they are still here."
    static func refusal(_ words: String) -> APIError {
        .server(status: 400, code: "not_sent", message: words, serverHash: nil, serverContent: nil)
    }
}
