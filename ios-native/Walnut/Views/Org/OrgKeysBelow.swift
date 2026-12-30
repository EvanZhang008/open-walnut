import Foundation

/// A thread card with the keys of each conversation at its very bottom (experiment
/// `threads_keys_below`, 2026-12-22, the design he picked), the phone's side of the web's
/// `keys-below.ts`, `conversation-status.ts` and `CardAckAll.tsx`:
///
///   name                                    status
///   its one line
///   [ who, when / words / answer / choices / status ... keys ]   one per conversation
///   [ reply field ]
///   [ Acknowledge n replies ]            [ Snooze, watch ]
///
/// Here is what the card's views ask: what each conversation and the card say of themselves, what
/// "Acknowledge n replies" reads, and what a Reply names. Pure.
enum OrgKeysBelow {
    static let experimentID = "threads_keys_below"

    /// In force on a card drawn as boxes (web `useKeysBelow` with `boxed`).
    static func inForce(_ isOn: (String) -> Bool) -> Bool { isOn(experimentID) && OrgThreadBoxes.inForce(isOn) }

    // MARK: - Status

    /// The server's statuses (src/core/org/thread-status5.ts), by its keys: `decide` and `read` choose
    /// the keys he gets and read the same word (`OrgStatusWords`).
    enum Status: String, CaseIterable {
        case decide, read, wip, wait, done, acknowledged

        var word: String {
            switch self {
            case .decide, .read: return OrgStatusWords.needsYou
            case .wip: return OrgStatusWords.wip
            case .wait: return OrgStatusWords.snoozed
            case .done: return OrgStatusWords.done
            case .acknowledged: return OrgStatusWords.acknowledged
            }
        }

        /// It asks something of him. Every other status is grey: the colour says whether he has seen
        /// it, never what the work is doing (2026-12-14, his words).
        var asksHim: Bool { self == .decide || self == .read }
    }

    /// What a conversation says of itself. It asks to be read exactly when it has the key to read it
    /// with (web cardBoxStatus). `writing`: its answer is being written now. `served`: the server's
    /// word for it (`status5.boxes`), which wins over every rule here. `finished`: the thread's own is Done. Pure.
    static func status(_ b: OrgThreadBoxes.Box, earlier: Bool, closed: Bool, writing: Bool = false, served: [String: String]? = nil, finished: Bool = false) -> Status {
        // His words on their way are at work, whatever the thread was till now.
        if b.sending != nil { return .wip }
        if !writing, !earlier, !closed, b.stillWaits, b.ack == nil { return waiting(b, served: served, finished: finished) }
        // The one message it draws says its own.
        if !writing, let own = b.status ?? (b.named == nil ? nil : "acknowledged") { return keyed(Status(rawValue: own) ?? .acknowledged, b) }
        if !writing, let s = servedWord(b, served) { return keyed(s, b) }
        if b.kind == .decision { return closed || earlier ? .acknowledged : .decide }
        if writing { return .wip }
        if !earlier, b.ack != nil { return .read }
        return .acknowledged
    }

    /// "Needs you" is said only where a key ends it: the box's Acknowledge, or the decision's choices and
    /// Reply. Words with none (a first post its card's decision settles with it) say nothing of themselves
    /// and stay in sight, as a message at work does; never "Acknowledged", which he did not do.
    /// 2026-12-25: a card read "Needs you" with nothing on it to act on. Pure.
    private static func keyed(_ said: Status, _ b: OrgThreadBoxes.Box) -> Status {
        !said.asksHim || b.ack != nil || b.kind == .decision ? said : .wip
    }

    /// The server's word for a box: the most urgent of its messages', for one answer covers several of his and
    /// is filed under one of them (2026-12-25: "Needs you" on a card whose unread answer stood as one line,
    /// Acknowledged, by its first message's word). Nil: it judged none of them. Pure.
    private static func servedWord(_ b: OrgThreadBoxes.Box, _ served: [String: String]?) -> Status? {
        guard let served else { return nil }
        let said = Set(([b.key] + b.messages.map(\.id)).compactMap { served[$0].flatMap(Status.init(rawValue:)) })
        return [.decide, .read, .wip, .wait].first(where: said.contains) ?? said.first
    }

    /// Words of his with no answer under them. Whether he still waits there is the server's to say (its
    /// coveredIn, web servedBoxStatus): he is through once it says so of every one of them. Till then, and for
    /// words it has not judged yet (just sent), they are at work; handed on, put aside. On a finished
    /// thread its word is the thread's: words nobody said anything to still wait. Pure.
    private static func waiting(_ b: OrgThreadBoxes.Box, served: [String: String]?, finished: Bool) -> Status {
        // Holding words with none of his over them are one message, never at work.
        guard !b.messages.isEmpty else { return .acknowledged }
        let said = Set(b.messages.map { served?[$0.id] })
        if said == ["acknowledged"] { return finished && b.kind == .waiting ? .wip : .acknowledged }
        return said.isSubset(of: ["wait", "acknowledged"]) ? .wait : .wip
    }

    /// The last thing he asked in `run` has no answer yet: it says so where its status stands (the web's
    /// request-more-answers.ts owedIn). His short word on an answer asks nothing. Pure.
    static func owed(in run: [OrgThreadBoxes.Box]) -> Bool {
        func says(_ b: OrgThreadBoxes.Box) -> Bool { !(b.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let asked = run.flatMap(\.messages).filter { $0.reactsTo == nil || $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.map(\.at).max() ?? ""
        return !run.contains { says($0) && $0.at > asked } && run.contains { !says($0) && !$0.messages.isEmpty && ($0.handedTo ?? []).isEmpty && $0.waits }
    }
    static let noReplyWords = "No reply yet"

    /// The card's own status: the server's (`status5`), made to agree with its conversations: it asks
    /// him to read exactly when one of them does, or the card draws a key outside them
    /// (`cardKey`). `decided`: he answered its decision just now, and the row still says as before his
    /// press. `acked`: he acknowledged that decision, so it is over and no work of the agent's. `followed`: he wrote on in the last conversation that asked, and the row is kept as it was. `whole`: the server judged each conversation too (`status5.boxes`), so its word stands where a key ends it. Nil: the server serves none, so the card keeps its old word (web cardHeadStatus). Pure.
    static func headStatus(served: String?, boxes: OrgThreadBoxes.Boxes?, closed: Bool, snoozed: Bool, cardKey: Bool, decided: Bool = false, acked: Bool = false, whole: Bool = false, followed: Bool = false) -> Status? {
        guard let said = served.flatMap(Status.init(rawValue:)) else { return nil }
        if followed, said == .read { return .wip }
        // Nothing on the card to press for it: the word would ask for nothing (`keyed`). `boxes` nil: it draws none, so `cardKey` alone tells.
        let keyless = said == .read && !cardKey && boxes?.hasAck != true && boxes?.decision == nil
        if whole, !decided, !keyless { return said }
        if boxes?.decision != nil, !closed, !decided { return .decide }
        let asks = !closed && (boxes?.open.contains { $0.ack != nil } ?? false)
        if decided, said == .decide { return asks ? .read : acked ? .acknowledged : .wip }
        if asks { return said == .decide || (said == .wait && snoozed) ? said : .read }
        if said != .read || cardKey { return said }
        return closed ? .done : .wip
    }

    /// A conversation he is done with (acknowledged, put aside) is one line till he opens it, never a
    /// decision (2026-12-23: acknowledged conversations were still drawn whole), nor a
    /// question of his still at work: he looks for its answer there (web quietBox). Pure.
    static func quiet(_ b: OrgThreadBoxes.Box, status: Status) -> Bool { b.kind != .decision && !status.asksHim && status != .wip }

    /// A card that asks nothing of him is one line, whatever it holds and in every group (2026-12-23, web
    /// thread-fold). `status`: the card's own. Never one he just answered (`answered`: its choice is
    /// marked on it for a while) nor one being written now. Pure.
    static func lineCard(_ status: Status?, answered: Bool, writing: Bool) -> Bool {
        guard let status, !answered, !writing else { return false }
        return !status.asksHim
    }

    // MARK: - Acknowledge n replies

    /// The card has the key only from this many conversations with an Acknowledge of their own (web ACK_ALL_MIN).
    static let ackAllMin = 2
    /// The most one press names (server thread-answer-ack.ts ACK_ANSWERS_MAX): the oldest, the rest by the next press.
    static let ackAllMax = 50

    enum AckAll: Equatable {
        /// Reads these, each as its conversation drew it.
        case reads([OrgThreadAckSeen])
        /// He greyed every one, and no question of his waits: the key stays in its place, off.
        case done
    }

    /// The card's "Acknowledge n replies": the conversations that ask him to read, less those he greyed
    /// (`greyed`); one drawn as a line, or being
    /// written now (`writing`), has no key of its own and is not counted (web CardAckAll). Nil: no
    /// key (fewer than two, or a closed card). Pure.
    static func ackAll(_ boxes: OrgThreadBoxes.Boxes?, closed: Bool, greyed: Set<String>, served: [String: String]? = nil, writing: String? = nil) -> AckAll? {
        guard !closed, let boxes else { return nil }
        let all = boxes.open.filter { b in
            guard b.key != writing else { return false }
            return b.ack.map { greyed.contains($0.id) } == true || !quiet(b, status: status(b, earlier: false, closed: false, served: served))
        }.compactMap(\.ack)
        guard all.count >= ackAllMin else { return nil }
        let left = all.filter { !greyed.contains($0.id) }
        var named = 0
        // He is through with none of it while something he asked there has no answer.
        let owes = boxes.open.contains { owed(in: [$0]) && status($0, earlier: false, closed: false, served: served) == .wip }
        return left.isEmpty ? (owes ? nil : .done) : .reads(Array(left.prefix(while: { named += $0.ids.count; return named <= ackAllMax })))
    }

    static func ackAllLabel(_ n: Int) -> String { "Acknowledge \(n) \(n == 1 ? "reply" : "replies")" }

    // MARK: - Reply

    /// What a Reply from conversation `b` names (web boxReplyRef). It reads that conversation only while
    /// its Acknowledge is there to press (`reads`). One with no id of its own
    /// on the thread (a decision drawn apart, an earlier update) names the summary and reads nothing, so
    /// the words are never taken for the decision's answer. Pure.
    static func replyRef(_ b: OrgThreadBoxes.Box, reads: Bool) -> OrgThreadBoxes.Ref {
        guard let r = OrgThreadBoxes.ref(b) else { return .init(re: "description", at: nil) }
        return reads ? r : .init(re: r.re, at: nil, reply: r.reply, ack: r.ack)
    }

    // MARK: - The card's one field

    /// Where the words in the card's field go.
    enum FieldTarget: Equatable {
        /// They answer the decision the card asks.
        case decision
        /// They file under this conversation; `ref` reads it only when it has the time.
        case conversation(OrgThreadBoxes.Box, ref: OrgThreadBoxes.Ref)
        /// The card draws no conversation that can take them: its plain Follow up.
        case card
    }

    /// What names the decision a card asks now, for the lock: another question is another decision.
    static func decisionLock(_ ask: String?) -> String { "decision:\(ask ?? "")" }

    /// Whether words typed under a conversation itself answer the decision `open`: only when he began
    /// them under that very decision (`lock`). A conversation keeps its key when its answer comes as a
    /// question, so what the box is at the send says nothing. Pure.
    static func answersDecision(open: String?, lock: String?) -> Bool { open != nil && lock == open }

    /// The drafts whose words answer the decision `open`, so go along with an option he presses: the card's own field's
    /// while it stands for that decision (`field`), and the decision's own Reply's when he began them under it.
    @MainActor
    static func decisionDrafts(card: String, field: FieldTarget, decision: OrgThreadBoxes.Box?, open: String?) -> [String] {
        var drafts: [String] = []
        if case .decision = field { drafts.append(card) }
        if let decision {
            let reply = OrgThreadFollowUpDraft.boxKey(card: card, box: decision.key)
            if answersDecision(open: open, lock: OrgThreadFollowUpDraft.lock(card: reply)) { drafts.append(reply) }
        }
        return drafts
    }

    /// Where a send goes. His words are fixed on a target as they begin (`lock`: a `decisionLock` or a
    /// conversation's key, kept beside their draft), so nothing that comes while he types takes them: a
    /// question that opens is not answered by them, a newer conversation does not get them. What they
    /// were begun for gone, they go to the newest and read nothing. `open`: the decision asked now,
    /// `greyed`: the stay keys of what he acknowledged. The web's card-field-target.ts. Pure.
    static func fieldTarget(_ boxes: OrgThreadBoxes.Boxes?, open: String?, lock: String?, greyed: Set<String>) -> FieldTarget {
        if let open, lock == nil || lock == open { return .decision }
        guard let boxes else { return .card }
        let live = boxes.open.filter { OrgThreadBoxes.ref($0) != nil }
        func to(_ b: OrgThreadBoxes.Box, reads: Bool) -> FieldTarget {
            .conversation(b, ref: replyRef(b, reads: reads && !greyed.contains(OrgAckStay.stayKey(b))))
        }
        if let b = live.first(where: { $0.key == lock }) { return to(b, reads: true) }
        // Behind Earlier now, or its answer came as the decision: still that conversation, nothing read.
        if let b = (boxes.earlier + [boxes.decision].compactMap { $0 }).first(where: { $0.key == lock && OrgThreadBoxes.ref($0) != nil }) {
            return to(b, reads: false)
        }
        // Beside an open decision words that are no answer to it still name something else than it.
        guard let b = live.last ?? (open == nil ? nil : boxes.decision) else { return .card }
        return to(b, reads: lock == nil)
    }

    /// The quiet line under the field while it is his: where the words go (web targetLineOf), and that an
    /// option he presses takes them along (`options`: the decision has some). Pure.
    static func fieldLine(_ target: FieldTarget, lock: String?, newest: String?, question: String, options: Bool = false) -> String? {
        guard let lock else { return nil }
        switch target {
        case .decision: return "Answers: \(firstWords(question))" + (options ? "\nAn option you press sends these words too" : "")
        case .card: return nil
        case .conversation(let b, _):
            if b.key == lock, b.key != newest { return "Reply to: \(firstWords(b.drawn.messages.first?.text ?? b.text ?? ""))" }
            return lock.hasPrefix(decisionLock(nil)) ? "That question is no longer open: this goes as a reply to the newest message" : "Reply to the newest message"
        }
    }

    /// The same line once the words went with an option he pressed: they still stand in the greyed field, and
    /// nothing else says they are sent. It takes the last line's place, so the card keeps its height. Pure.
    static func sentLine(_ line: String?) -> String? {
        guard let line else { return nil }
        return (line.components(separatedBy: "\n").dropLast() + ["Sent with your choice"]).joined(separator: "\n")
    }

    /// What his message `m` replies to, named over it as under the field he typed it in, where nothing else
    /// shows it: the conversation it answers does not stand right over it. `drawn`: the card's conversations
    /// as they stand, `folded` those of them in a line with others. Nil when he named none. Pure.
    static func repliesTo(_ m: OrgThreadMessage, in t: OrgThread, drawn: [OrgThreadBoxes.Box], folded: Set<String> = []) -> String? {
        guard m.re != nil || m.replyTo != nil, let own = drawn.firstIndex(where: { $0.messages.contains { $0.id == m.id } }) else { return nil }
        // Two lines of his to the same message, one under the other: said once.
        let lines = drawn[own].messages
        if let i = lines.firstIndex(where: { $0.id == m.id }), i > 0 {
            if lines[i - 1].id == m.re || (lines[i - 1].re == m.re && lines[i - 1].replyTo == m.replyTo) { return nil }
        }
        if let to = drawn.lastIndex(where: { answers(m, $0, in: t) }) {
            if to == own || (to == own - 1 && !folded.contains(drawn[to].key)) { return nil }
            if let id = m.replyTo?.id, let words = words(of: id, in: t) { return firstWords(words) }
            return firstWords(drawn[to].drawn.messages.first.map { $0.text.isEmpty ? "A picture" : $0.text } ?? drawn[to].text ?? "")
        }
        // Not on the card as a conversation: the words themselves.
        if let words = m.re.flatMap({ words(of: $0, in: t) }) { return firstWords(words) }
        if m.re == "opener" { return t.opener.map { firstWords($0.text) } }
        // The node's update, while it is still the one he replied to.
        guard m.re == "description", let words = t.reply, let at = t.replyAt, at <= m.at else { return nil }
        return firstWords(words)
    }

    /// The words of the message `id`, his or the node's. His Acknowledge of a decision has none.
    private static func words(of id: String, in t: OrgThread) -> String? {
        if let his = t.messages.first(where: { $0.id == id }) { return OrgDecisionAck.reads(his.text) ? nil : his.text.isEmpty ? "A picture" : his.text }
        if let post = t.opener, post.id == id { return post.text }
        return ([t.opener?.replies] + t.messages.map(\.replies)).lazy.flatMap { $0?.list ?? [] }.first { $0.id == id }?.text
    }

    /// `b` is the conversation his message `m` answers: the one that draws the message it names, else (an
    /// older server names only the box) the one with that message of his. Pure.
    private static func answers(_ m: OrgThreadMessage, _ b: OrgThreadBoxes.Box, in t: OrgThread) -> Bool {
        guard let id = m.replyTo?.id, let named = b.named else {
            return b.messages.contains { $0.id == m.re } || b.key == m.re || (b.messages.isEmpty && b.named != nil && b.named?.re == m.re)
        }
        if b.messages.contains(where: { $0.id == id }) { return true }
        guard let name = named.reply else { return b.kind == .opener && id == t.opener?.id }
        let kept = named.re == "opener" ? t.opener?.replies : t.messages.first { $0.id == named.re }?.replies
        return kept?.list.contains { $0.name == name && OrgThreadItems.idOf($0, first: t.opener?.id) == id } == true
    }

    /// The first words of a message or a question as they read, for a line that names it: its Markdown marks go
    /// before the cut, or `**a long phrase**` cut in two showed its stars. Never a code or a password (CredentialText).
    static func firstWords(_ text: String, _ n: Int = 6) -> String {
        let read = String(MarkdownParser.inline(CredentialText.credentialFreeHead(text)).characters)
        let words = read.split(whereSeparator: \.isWhitespace), first = words.prefix(n).joined(separator: " ")
        // Text with no spaces (Chinese) is one word: cut by length.
        return first.count > n * 8 ? "\(first.prefix(n * 7))\u{2026}" : first + (words.count > n ? "\u{2026}" : "")
    }
}
