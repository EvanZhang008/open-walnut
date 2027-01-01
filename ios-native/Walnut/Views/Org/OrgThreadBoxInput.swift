import Foundation

/// Each live box of a thread card has its own Follow up field (experiment `threads_box_input`,
/// 2026-12-07), so a box can be answered without leaving it: the phone's side of the web's
/// `thread-card-boxes-model.ts` (`inputBoxes`, `boxRefOf`, `boxQuestionName`) and the server's
/// `thread-box-follow-up.ts` (`takesBoxInput`).
/// A send from a box names it (`Ref`): the server reads that box as its Acknowledge would and
/// nothing else on the card. Pure.
extension OrgThreadBoxes {
    static let boxInputID = "threads_box_input"

    /// What a send from one box names: `re` its ack id (his last message in it, `opener`,
    /// `description`), `at` the time its Acknowledge drew (nil: it draws none, nothing is read).
    struct Ref: Codable, Equatable, Sendable {
        let re: String
        let at: String?
        /// The one reply it draws: its name under `re`, and its own id (`OrgThreadItems`).
        var reply: String? = nil
        var ack: String? = nil
        var copies: [OrgThreadAckSeen] = []

        /// The name no reply holds (server box-ref.ts NO_REPLY): his words are on words the thread does not hold as a reply.
        static let noReply = "A0"
        /// His words to the thread as a whole (server box-ref.ts WHOLE_THREAD): the id of a message no thread holds, so they are about no
        /// answer of it and read none.
        static let wholeThread = Ref(re: "tm-000000000000", at: nil)
        /// They name a place alone: nothing there is read by them.
        var readsNone: Bool { reply == Self.noReply }
        /// The web's boxUnread: box `re`, and no reply of it. `card`: when the chat's card he wrote on was written.
        static func unread(_ re: String, card: String?) -> Ref { Ref(re: re, at: card, reply: noReply) }

        /// What the box's own Acknowledge reads, when it draws one (nil: nothing is read).
        var seen: OrgThreadAckSeen? { readsNone ? nil : at.map { OrgThreadAckSeen(id: ack ?? re, at: $0, copies: copies) } }
        /// Every id of the reply it names.
        var names: [String?] { [reply, ack] + copies.flatMap(\.ids) }
        /// None of a reply that said more after what his card drew then (`drew`): the server leaves it his to read.
        @MainActor
        func seen(upTo drew: String?, on t: OrgThread?) -> OrgThreadAckSeen? {
            guard let drew, let seen else { return seen }
            let filed = t.flatMap { OrgThreadItems.reply(seen.id, on: $0)?.filedAt } ?? seen.at
            return max(seen.at, filed) <= OrgDrew.time(drew) ? seen : nil
        }
    }

    /// The card takes box fields at all: open, and not waiting on his decision (whose words there
    /// answer the decision: the card keeps its own answer field). The server's own rule. Pure.
    static func takesBoxInput(_ t: OrgThread) -> Bool {
        t.closed == nil && t.state != "needs"
    }

    /// The kinds of live box that draw their own field (web BOX_INPUT): a decision box never does.
    static let inputKinds: Set<Kind> = [.answer, .holding, .waiting, .update, .opener]

    /// The box `b` names in a send, when it can name one the server reads (server boxRefOf: a
    /// message id `tm-` and 6 to 32 lowercase hex, `opener` or `description`). Pure.
    static func ref(_ b: Box) -> Ref? {
        // A decision is answered by its choices or the card's field: his words on it name no reply.
        if b.named != nil, b.kind == .decision { return nil }
        let re = b.named?.re ?? b.ack?.id ?? b.messages.last?.id ?? b.key
        guard re == "opener" || re == "description" || isMessageId(re) else { return nil }
        return Ref(re: re, at: b.ack?.at, reply: b.named?.reply, ack: b.named == nil ? nil : b.ack?.id, copies: b.named?.copies ?? [])
    }

    /// When the server had all of what `b` draws (server request-replied.ts wholeAt): what is filed later is newer. Pure.
    @MainActor
    static func wholeAt(_ b: Box, on t: OrgThread) -> String {
        let filed = b.ack.flatMap { OrgThreadItems.reply($0.id, on: t)?.filedAt }
        return [b.answer?.at ?? b.at, b.answer?.filedAt, b.ack?.at, filed].compactMap { $0 }.max() ?? b.at
    }

    /// Server box-ref.ts BOX_MESSAGE_ID, `^tm-[a-f0-9]{6,32}$`. Pure.
    static func isMessageId(_ id: String) -> Bool {
        guard id.hasPrefix("tm-") else { return false }
        let hex = id.dropFirst(3)
        return (6...32).contains(hex.count) && hex.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }

    /// The live boxes that draw their own field, oldest first: the open ones (never one behind
    /// Earlier) of a card that waits on no decision. Empty: the card keeps its one field. Pure.
    static func inputBoxes(_ boxes: Boxes) -> [Box] {
        guard boxes.decision == nil else { return [] }
        return boxes.open.filter { inputKinds.contains($0.kind) && ref($0) != nil }
    }

    /// The card draws box fields, and so no card-level Follow up field. Pure.
    static func drawsBoxFields(_ t: OrgThread, boxes: Boxes?, on: Bool) -> Bool {
        guard on, takesBoxInput(t), let boxes else { return false }
        return !inputBoxes(boxes).isEmpty
    }

    /// What VoiceOver calls a box's field: the question it follows, in its first words. Pure.
    static func fieldLabel(_ b: Box) -> String {
        let words = questionName(b)
        return words.isEmpty ? "Follow up on this question" : "Follow up on \u{201C}\(words)\u{201D}"
    }

    /// What VoiceOver calls a conversation's Reply (threads_keys_below). Pure.
    static func replyLabel(_ b: Box) -> String {
        let words = questionName(b)
        return words.isEmpty ? "Reply to this message" : "Reply to \u{201C}\(words)\u{201D}"
    }

    /// The question a box follows, cut to 40 characters at a word with an ellipsis; "" for a
    /// question of pictures alone. Pure.
    static func questionName(_ b: Box) -> String {
        let flat = (b.drawn.messages.first?.text ?? b.text ?? "")
            .components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        guard flat.count > questionMax else { return flat }
        let head = String(flat.prefix(questionMax))
        let atWord = head.lastIndex(of: " ").map { String(head[..<$0]) } ?? head
        return (atWord.isEmpty ? head : atWord) + "\u{2026}"
    }
    static let questionMax = 40

    /// Where the focus goes after his words from box `typed` (web fieldAfterWords): the field of a
    /// box the card did not have when he sent (his new question's box, the newest), else his own
    /// box's while it still takes words, else none, never another box's. Pure.
    static func fieldAfterWords(_ live: [String], before: Set<String>, typed: String) -> String? {
        live.last { !before.contains($0) } ?? live.first { $0 == typed }
    }
}

extension OrgThreadFollowUpDraft {
    /// One box's own field: the card's key and the box's stable key, so words typed in one box
    /// never show in another (web boxDraftKey).
    nonisolated static func boxKey(card: String, box: String) -> String { "\(card):box:\(box)" }

    /// What the words in the card's one field were begun for (`OrgKeysBelow.fieldTarget`), kept with
    /// that draft so a card drawn again, or the app opened again, sends them where he meant.
    nonisolated static let lockPrefix = "thread-field-lock:"
    @MainActor
    static func lock(card: String, drafts: ComposerDrafts = .shared) -> String? {
        let v = drafts.draft(lockPrefix + card)
        return v.isEmpty ? nil : v
    }
    @MainActor
    static func setLock(_ lock: String?, card: String, drafts: ComposerDrafts = .shared) {
        drafts.setDraft(lock ?? "", key: lockPrefix + card)
        if lock != nil { drafts.trimDrafts(prefix: lockPrefix, keeping: lockPrefix + card, max: kept) }
    }

    nonisolated static func boxKey(nodeId: String, threadId: String, box: String) -> String {
        boxKey(card: key(nodeId: nodeId, threadId: threadId), box: box)
    }

    /// The threads of node `nodeId` with words of his not sent, in any field of their cards.
    @MainActor
    static func threads(nodeId: String, drafts: ComposerDrafts = .shared) -> Set<String> {
        let cards = "\(prefix)\(nodeId)/", said = OrgThreadDescriptionRow.draftKey(card: "")
        return Set(drafts.holding { $0.hasPrefix(cards) || $0.hasPrefix(said + cards) }.compactMap { key in
            threadId(of: key.hasPrefix(said) ? String(key.dropFirst(said.count)) : key, nodeId: nodeId)
        })
    }

    /// The card's one field's words and pictures (`card`), moved into a box's field (`into`) when
    /// that one holds none (web carryCardDraft): once, when the card's newest box field is first
    /// drawn. Idempotent.
    @MainActor
    static func carry(card from: String, into: String, drafts: ComposerDrafts = .shared) {
        let words = drafts.draft(from), pictures = drafts.images(from)
        guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pictures.isEmpty else { return }
        // The box holds words of its own: the card's stay where they are, never written over nor dropped.
        guard drafts.draft(into).isEmpty, drafts.images(into).isEmpty else { return }
        drafts.setDraft(words, key: into)
        drafts.setImages(pictures, key: into)
        drafts.begins(into, on: drafts.begun(from))
        drafts.goesOn(from, into: into)
        drafts.clear(from)
    }

    /// Unsent words and pictures of fields no longer drawn (`from`), added to `into`'s (after its
    /// own words, never over them), so nothing he typed is kept where he cannot see it.
    @MainActor
    static func rehome(_ from: [String], into: String, drafts: ComposerDrafts = .shared) {
        for key in from where key != into {
            let words = drafts.draft(key).trimmingCharacters(in: .whitespacesAndNewlines), pictures = drafts.images(key)
            guard !words.isEmpty || !pictures.isEmpty else { continue }
            // Words that came back never join what he began on something else.
            if drafts.returnNote(key) != nil, OrgLight.hasWords(into), lock(card: key, drafts: drafts) == nil || lock(card: key, drafts: drafts) != lock(card: into, drafts: drafts) {
                standAlone(key, drafts: drafts)
                continue
            }
            let there = drafts.draft(into).trimmingCharacters(in: .whitespacesAndNewlines)
            drafts.setDraft(there.isEmpty ? words : words.isEmpty ? there : there + "\n" + words, key: into)
            drafts.setImages(drafts.images(into) + pictures, key: into)
            drafts.begins(into, on: drafts.begun(key))
            drafts.goesOn(key, into: into)
            drafts.clear(key)
        }
    }

    /// What words begun under the question `open` are for once he chose there: a reply under it, no answer to it.
    static func afterChoice(_ open: String) -> String { "after \(open)" }

    /// His unsent words under a question that is no longer asked (`open`: the one asked now) go to the card's own
    /// field, with what they were begun for: every question's Reply is one key, so they were out of sight once it was
    /// answered and stood under the next question as if written for it (2026-12-24).
    @MainActor
    static func rehomeAnswer(card: String, open: String?, drafts: ComposerDrafts = .shared) {
        let from = boxKey(card: card, box: OrgThreadBoxes.decisionKey)
        guard let began = lock(card: from, drafts: drafts), began != open, began != open.map(afterChoice),
              !drafts.draft(from).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.images(from).isEmpty else { return }
        let w = drafts.holds(card) ? nil : OrgLightWriting.kept(from, drafts: drafts)
        if drafts.draft(card).isEmpty, drafts.images(card).isEmpty { setLock(began, card: card, drafts: drafts) }
        rehome([from], into: card, drafts: drafts)
        w?.moved(into: card).keep(began, drafts: drafts)
        if !drafts.holds(from) { setLock(nil, card: from, drafts: drafts) }
    }

    /// The draft `key` came back once, and its field is drawn no more: it stands on its card by itself (`KeptBacks`), and leaves
    /// the drafts once all of it is on disk there.
    @MainActor
    private static func standAlone(_ key: String, drafts: ComposerDrafts) {
        let place = key.dropFirst(prefix.count).prefix { $0 != ":" }.split(separator: "/", maxSplits: 1).map(String.init)
        guard key.hasPrefix(prefix), place.count == 2, let why = drafts.returnNote(key), standing.insert(key).inserted else { return }
        let text = drafts.draft(key), images = drafts.images(key), began = lock(card: key, drafts: drafts), run = KeptWrites.run
        Task {
            defer { standing.remove(key) }
            let pictures = await SelectedImage.buildPayloads(images.map(\.jpegData)), id = KeptWrites.newId(), whole = await KeptWrites.keepPictures(pictures, of: id)
            // Changed meanwhile, or not all of it written: it stays where it is.
            guard run == KeptWrites.run, whole, pictures.count == images.count, drafts.draft(key) == text, drafts.images(key).map(\.id) == images.map(\.id) else {
                return KeptWrites.drop(id)
            }
            let w = KeptWrites.keep(node: place[0], thread: place[1], .words(.init(sessionId: "", messageId: SendRetryPolicy.newMessageId(), text: text, typedIn: key, typed: text,
                                                                                   began: began, pictures: pictures.isEmpty ? nil : true)), id: id, later: true, back: .init(why: why))
            guard KeptWrites.backs().contains(where: { $0.id == id }) else { return KeptWrites.drop(id) }
            KeptBacks.shared.stands(w, pictures: pictures)
            drafts.clear(key)
            setLock(nil, card: key, drafts: drafts)
        }
    }
    @MainActor private static var standing: Set<String> = []
}
