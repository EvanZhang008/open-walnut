import SwiftUI
import UIKit

/// His Acknowledge on a decision that waits for him: it closes the question and chooses nothing, the recommended option
/// included (server core/org/decision-ack.ts). It goes as one fixed message by the very way words typed for that decision
/// go, and no screen ever draws that message as something he wrote.
enum OrgDecisionAck {
    /// What his press sends, letter for letter (tests/web/ios-decision-ack-text-guard.test.ts).
    static let text = "I acknowledged this question and closed it without choosing. This approves none of its options, the recommended one included. Ask me again only if you still need it and have something new to say."
    /// What a letter, a task's ask, and a conversation told line by line, say where that message would stand.
    static let outcome = "You acknowledged this without choosing."
    /// What `sendCapabilities` holds when the server closes a question by it.
    static let capability = "decision-ack-v1"
    /// It did not go, and the server gave no reason.
    static let notSent = "Not sent. The question still waits for you."

    /// `words` are that press, bare or in the frame a task's ask is answered in (`Answer to "<ask>": <words>`). Pure.
    static func reads(_ words: String?) -> Bool {
        guard let words, words.utf8.count >= text.utf8.count, words.contains("closed it without choosing") else { return false }
        let flat = MessageAboutTag.strip(CardTagLines.strip(words)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat == text || (flat.hasPrefix("Answer to \"") && flat.hasSuffix("\": \(text)"))
    }

    /// What the line of one that waits in a session's queue says: the word, and the question where its message names it. Nil: other words. Pure.
    static func line(_ words: String) -> String? {
        guard reads(words) else { return nil }
        let head = "Answer to \"", tail = "\": \(text)", flat = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard flat.hasPrefix(head), flat.hasSuffix(tail) else { return OrgStatusWords.acknowledged }
        return "\(OrgStatusWords.acknowledged): \(flat.dropFirst(head.count).dropLast(tail.count))"
    }

    /// `words` of his as a list of what was said draws them.
    static func said(_ words: String) -> String { reads(words) ? outcome : words }

    // MARK: - Which decision

    /// A decision as he pressed on it: its words and its choices, each run of white space as one space, as the server compares them.
    /// Nil without words: such a one cannot be told from another.
    struct Question: Equatable {
        let words: String
        let options: [String]
        /// Its words are those of the message that asks it: the server named no question of its own.
        var unnamed: Bool? = nil
        init?(_ words: String?, _ options: [String]) {
            guard let words = words.map(OrgDecisionAck.flat), !words.isEmpty else { return nil }
            self.words = words
            self.options = options.map(OrgDecisionAck.flat)
        }
        static func == (a: Self, b: Self) -> Bool { a.words == b.words && a.options == b.options }

        /// What his Acknowledge says he read (`threadSaw`): the words, then each choice on a line, cut at 2000 UTF-16 units. The server
        /// closes nothing when it has others. Nil where the two could never be told alike: the server named no question, or the cut
        /// falls inside a surrogate pair, half of which no text here can hold.
        var saw: String? {
            guard unnamed != true else { return nil }
            let all = ([words] + options).joined(separator: "\n")
            let cut = all.utf16.index(all.startIndex, offsetBy: 2000, limitedBy: all.endIndex) ?? all.endIndex
            return cut.samePosition(in: all.unicodeScalars).map { String(all.unicodeScalars[..<$0]) }
        }
    }

    /// `text` with each run of white space as one space and none at its ends, by what `\s` is in JavaScript, scalar by scalar. Pure.
    static func flat(_ text: String) -> String {
        text.unicodeScalars.split { ($0.properties.isWhitespace && $0 != "\u{85}") || $0 == "\u{FEFF}" }.map { String($0) }.joined(separator: " ")
    }

    /// What one decision goes by on every screen that draws it, and what its one send id is kept under (`send`): the letter's
    /// or the Board's choice where one asks, else the question's own id.
    static func letterKey(_ id: String) -> String { "letter\n\(id)" }
    static func boardKey(_ board: String, _ id: String) -> String { "choice\n\(board)\n\(id)" }
    /// An id the server minted (`ask-...`) is one question everywhere; any other is one of `scope`, its thread or its task.
    static func askKey(_ id: String, in scope: String) -> String { id.hasPrefix("ask-") ? "ask\n\(id)" : "ask\n\(scope)\n\(id)" }
    /// The question `asked` of thread `t`: by its id, else by the reply that asks it, else by its words. Pure.
    static func key(_ asked: OrgThreadAsked, on t: OrgThread) -> String {
        if asked.to == nil {
            switch OrgThreadHeld.answered(by: asked.id, on: t) {
            case .letter(let l): return letterKey(l.id)
            case .choice(let c): return boardKey(c.board, c.id)
            case nil: break
            }
        }
        return askKey(asked.id ?? asked.to.map { "\($0.re) \($0.reply ?? "")" } ?? t.ask ?? "", in: t.id)
    }

    /// The question `asked` of `t` as it waits for him now. Nil: it waits no more, or `t` cannot tell. Pure.
    static func question(_ asked: OrgThreadAsked, on t: OrgThread?) -> Question? {
        guard let t, t.closed == nil else { return nil }
        if asked.to == nil, t.state == "needs", t.askId == asked.id { return Question(t.ask, (t.options ?? []).map(\.label)) }
        let asks = OrgThreadItems.of(t)?.last {
            guard let r = $0.reply, ["decide", "wait"].contains($0.status) else { return false }
            return asked.id.map { r.askId == $0 } ?? (asked.to != nil && $0.head == asked.to?.re && r.name == asked.to?.reply)
        }?.reply
        var asked = asks.flatMap { Question($0.ask ?? $0.text, OrgThreadItems.offered($0).map(\.label)) }
        if asks?.ask == nil { asked?.unnamed = true }
        return asked
    }

    // MARK: - Its send

    /// What came of it. `elsewhere`: the decision was answered or asked in other words in the meantime, so the screen reads it again
    /// and says no failure.
    /// Only one that is `taken` is over: a `queued` one waits for a Mac that is away, and the question with it.
    enum Receipt { case taken, queued, failed, elsewhere }

    static func receipt(_ d: LetterDelivery?) -> Receipt { d?.isHeldForMac == true ? .queued : d?.status == "failed" ? .failed : .taken }

    /// The server closed nothing: a letter or a Board choice he answered in the meantime, or a question that asks something else now. Pure.
    static func isElsewhere(_ error: Error) -> Bool {
        guard case .server(409, let code, _, _, _)? = error as? APIError else { return false }
        return code == "already_answered" || code == "choice_answered" || code == "question_changed"
    }

    /// Sends it (`go`) under the one id decision `key` has until the server took it: whichever screens try, it goes once.
    @MainActor
    static func send(_ key: String, _ go: @MainActor (String) async throws -> Receipt) async -> Receipt {
        let id = SendAttemptIds.id(key, fingerprint: "")
        do {
            let receipt = try await go(id)
            // Kept for a Mac that is away, or on record and not handed on: the next try is the same send.
            if receipt == .taken { SendAttemptIds.taken(key, id: id) }
            return receipt
        } catch {
            SendAttemptIds.settle(key, id: id, after: error)
            AppLog.warn("org", "decision acknowledge not sent", ["decision": key, "error": String(describing: error)])
            return isElsewhere(error) ? .elsewhere : .failed
        }
    }

    /// A letter's, as a reply to it goes. `result`: the letter as the server has it then.
    @MainActor
    static func sendToLetter(_ letterId: String) async -> (receipt: Receipt, result: LetterActionResult?) {
        var result: LetterActionResult?
        let receipt = await send(letterKey(letterId)) {
            let r = try await WalnutAPI().replyToLetter(id: letterId, text: text, clientId: $0, images: [])
            result = r
            return Self.receipt(r.delivery)
        }
        return (receipt, result)
    }
}

/// Those presses for as long as they can be taken back: each waits ten seconds, then goes, if the decision still asks what he
/// pressed on. Undo in that time sends nothing, and so does an answer of his from any screen (`undo`, by the same key). Walnut
/// left meanwhile, it goes at once. The question reads as acknowledged till its send came back, wherever it is drawn. Nothing is
/// on disk: one that never went asks him again.
@Observable
@MainActor
final class OrgDecisionAcks: LifecycleSuspendable {
    static let shared = OrgDecisionAcks()
    enum Stage: Equatable { case undoable, sending }

    /// One press: what he pressed on, what that decision asks now (nil: it cannot be told), and how it goes. `lock`: the sends
    /// of its card, one at a time.
    struct Press {
        let on: OrgDecisionAck.Question
        let now: @MainActor () -> OrgDecisionAck.Question?
        var lock: String? = nil
        /// Says by itself that it did not go: the question waits again once it returns.
        let send: @MainActor () async -> Void
        let at = Date()
    }

    private(set) var stages: [String: Stage] = [:]
    @ObservationIgnored private var presses: [String: Press] = [:]
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let wait: Double

    init(wait: Double = 10) { self.wait = wait }

    func press(_ key: String, _ press: Press) {
        guard stages[key] == nil else { return }
        stages[key] = .undoable
        presses[key] = press
        timers[key] = NoticeTiming.after(wait) { [self] in go(key) }
        LifecycleHub.shared.register(self)
        AccessibilityNotification.Announcement(OrgStatusWords.acknowledged).post()
    }

    func undo(_ key: String) {
        guard stages[key] == .undoable else { return }
        stages[key] = nil
        presses[key] = nil
        timers.removeValue(forKey: key)?.cancel()
    }

    /// How long ago he pressed the one that goes now, in milliseconds: an answer given since then wins (server `pressed_ago`).
    func pressedAgo(_ key: String) -> Int? { presses[key].map { max(0, Int(Date().timeIntervalSince($0.at) * 1000)) } }

    /// `press` as it goes with the words `text`: his Acknowledge of decision `key` says which wording it closes, and nothing else does.
    func names(_ press: OrgThreadPress?, by text: String, _ key: String) -> OrgThreadPress? {
        var press = press
        if OrgDecisionAck.reads(text) { press?.saw = presses[key]?.on.saw }
        return press
    }

    private func go(_ key: String) {
        guard stages[key] == .undoable, let press = presses[key] else { return }
        timers.removeValue(forKey: key)?.cancel()
        stages[key] = .sending
        let letGo = BackgroundAssertion.hold("walnut.decision-ack")
        Task {
            if let lock = press.lock { await OrgThreadFollowUpSends.shared.turn(lock) }
            if press.now() == press.on { await press.send() } else { AppLog.info("org", "decision acknowledge dropped: it asks something else now", ["decision": key]) }
            if let lock = press.lock { OrgThreadFollowUpSends.shared.end(lock) }
            stages[key] = nil
            presses[key] = nil
            letGo()
        }
    }

    func suspendForBackground() { for (key, stage) in stages where stage == .undoable { go(key) } }
    func resumeForForeground() {}
}

/// How the key stands on one decision, and what it does. Two are alike when they read alike: what a press does is of the
/// question the screen draws, which it compares itself.
struct OrgDecisionAckKeys: Equatable {
    /// Nil: it waits for him.
    var stage: OrgDecisionAcks.Stage? = nil
    let press: () -> Void
    let undo: () -> Void
    static func == (a: Self, b: Self) -> Bool { a.stage == b.stage }

    /// The key of decision `key`, which asks `on` as it is drawn, `now` when it is to go, and goes by `send`. Nil on a server
    /// that does not know it, and for a decision whose words are not known.
    @MainActor
    static func of(_ key: String, on: OrgDecisionAck.Question?, now: @escaping @MainActor () -> OrgDecisionAck.Question?, lock: String? = nil,
                   send: @escaping @MainActor () async -> Void) -> OrgDecisionAckKeys? {
        guard ServerClientSettings.shared.takesDecisionAck, let on else { return nil }
        let acks = OrgDecisionAcks.shared
        return .init(stage: acks.stages[key], press: { acks.press(key, .init(on: on, now: now, lock: lock, send: send)) }, undo: { acks.undo(key) })
    }
}

extension EnvironmentValues {
    /// The Acknowledge of the decision a card draws, for the box and the choices it stands with.
    @Entry var orgDecisionAck: OrgDecisionAckKeys? = nil
}

/// What he did, where the choices of a decision stood, and Undo beside it while his Acknowledge of it can be taken back.
struct OrgChoseHere: View {
    let word: String
    @Environment(\.orgDecisionAck) private var ack
    var body: some View {
        HStack(spacing: 8) {
            OrgAckStayPill(word: word)
            if let ack, ack.stage == .undoable { OrgAckUndoKey(action: ack.undo).fixedSize() }
        }
    }
}

/// Acknowledge on a decision, and in its room afterwards Undo, with the word before it where nothing else says it (`word`).
struct OrgDecisionAckKey: View {
    let keys: OrgDecisionAckKeys
    var word = true
    /// He answered it another way, or his press went: only the key's room is left.
    var answered = false
    var disabled = false

    var body: some View {
        // The key keeps its room, so a press moves nothing.
        Button { OrgThreadsPerf.tapped(); keys.press() } label: { Text("Acknowledge").lineLimit(1) }
            .buttonStyle(.walnut(.secondary, size: .small))
            .disabled(disabled)
            .accessibilityHint(Self.hint)
            .accessibilityIdentifier(Self.id)
            .orgDrawnHidden(answered || keys.stage != nil)
            .frame(maxWidth: word ? .infinity : nil, alignment: .trailing)
            .overlay(alignment: .trailing) {
                if keys.stage != nil {
                    HStack(spacing: 8) {
                        if word { OrgAckStayPill(word: OrgStatusWords.acknowledged) }
                        if keys.stage == .undoable { OrgAckUndoKey(action: keys.undo).fixedSize() }
                    }
                }
            }
    }

    static let hint = "Closes this question without choosing"
    static let id = "org.thread.decision.ack"
}
