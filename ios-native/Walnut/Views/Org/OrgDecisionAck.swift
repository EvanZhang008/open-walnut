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
    struct Question: Codable, Equatable {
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

    /// What one decision goes by on every screen that draws it, and what its one send id is kept under (`OrgDecisionAcks`): the letter's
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

    /// The decision of `letter`, while it can be closed without choosing. Nil: it has no Acknowledge. Pure.
    static func question(_ letter: Letter, replyEnds: Bool) -> Question? {
        letter.takesAck(replyEnds: replyEnds) ? .init(letter.subject, letter.openActions(replyEnds: replyEnds).map(\.label)) : nil
    }

    /// What he pressed on, as it was drawn, and where it is asked: kept with the press (`KeptWrites`), and read there again before
    /// one that waited goes.
    struct Pressed: Codable, Equatable {
        let on: Question
        let place: Place
    }
    enum Place: Codable, Equatable {
        /// On the card of a thread: the question by its id, or the reply that asks it.
        case thread(id: String?, to: OrgThreadBoxes.Ref?)
        case letter(id: String)
        /// On the card of a task.
        case item(kind: String, id: String, hold: String?)
    }

    /// What the decision `pressed` of the kept `w` asks now, by the server. Nil: it waits for him no more.
    @MainActor
    static func asks(_ w: KeptWrites.Write, _ pressed: Pressed, readOne: (String, String) async throws -> OrgThread) async throws -> Question? {
        switch pressed.place {
        case .thread(let id, let to):
            // With a letter's or a Board's choices on it, as a list has them.
            return question(.init(id: id, to: to), on: OrgThreadHeld.offered([try await readOne(w.node, w.thread)])?.first)
        case .letter(let id):
            // It had the key as he pressed, so words end it on this server.
            return question(try await WalnutAPI().letter(id: id), replyEnds: true)
        case .item(let kind, let id, _):
            return try await WalnutAPI().taskDetail(id: w.node).userStatus?.actions?.first { $0.id == id && $0.kind == kind }.flatMap(ActionNeededModel.question)
        }
    }

    // MARK: - Its send

    /// What came of it. `elsewhere`: the decision was answered or asked in other words in the meantime, so the screen reads it again
    /// and says no failure.
    /// Only one that is `taken` is over: a `queued` one waits for a Mac that is away, and the question with it.
    enum Receipt { case taken, queued, failed, elsewhere }

    static func receipt(_ d: LetterDelivery?) -> Receipt { d?.isHeldForMac == true ? .queued : d?.status == "failed" ? .failed : .taken }

    /// The server closed nothing: a letter or a Board choice he answered in the meantime, or a question that asks something else now. Pure.
    static func isElsewhere(_ error: Error) -> Bool {
        if error is KeptWrites.Changed { return true }
        guard case .server(409, let code, _, _, _)? = error as? APIError else { return false }
        return code == "already_answered" || code == "choice_answered" || code == "question_changed"
    }

    /// One try of an Acknowledge pressed on a letter's page or a task's card: to the letter, the Board, or the session that asks.
    /// (One pressed on a thread's card goes as that card's words go: `OrgThreadsStore`.) `letter`: the letter as the server has it then.
    static func post(_ words: KeptWrites.Words, letter: @MainActor (LetterActionResult) -> Void) async throws -> Receipt {
        if let way = words.way {
            return try await OrgThreadHeld.send(way, images: [], messageId: words.messageId, pressedAgo: KeptWrites.trying?.ago, drew: words.drew, letter: letter)
        }
        var hold: String?
        if case .item(_, _, let its)? = words.ack?.place { hold = its }
        // Held for the Mac, it settles that id by itself once it is known what became of it.
        if let key = words.attempt { HeldSessionSends.expect(messageId: words.messageId, origin: .thread(draftKey: key)) }
        return try await WalnutAPI().sendSessionMessage(id: words.sessionId, text: words.text, images: [], messageId: words.messageId, hold: hold).queued ? .queued : .taken
    }
}

/// Those presses, on disk from the press on (`KeptWrites`) till the server answered: each can be taken back for ten seconds, then
/// goes, if the decision still asks what he pressed on. Undo in that time sends nothing, and an answer of his from any screen
/// takes its place at any time (`undo`, by the same key). Walnut left meanwhile, it goes at once. The question reads as
/// acknowledged while its first try is out, wherever it is drawn. One that cannot get there leaves the question as it stands and
/// says that it waits (`waiting`); it goes again by itself, also after Walnut ended, once the decision was read and still asks the same.
/// An option he presses on any card, and the words he sends in the Card view of Threads, wait here the same way (`OrgHeldSend`),
/// under keys of their own.
@Observable
@MainActor
final class OrgDecisionAcks: LifecycleSuspendable {
    static let shared = OrgDecisionAcks()
    enum Stage: Equatable { case undoable, sending }

    /// One press: what he pressed on, what that decision asks now (nil: it cannot be told), what is kept of it, and how it goes.
    /// `lock`: the sends of its card, one at a time.
    struct Press {
        /// Nil, as `now` and `place`: a send of the Card view, which looks by itself whether what he pressed on is still there.
        let on: OrgDecisionAck.Question?
        var now: @MainActor () -> OrgDecisionAck.Question? = { nil }
        var lock: String? = nil
        /// The task whose card or list asks it, and the thread; "": none.
        var node = "", thread = ""
        var place: OrgDecisionAck.Place? = nil
        /// What goes, under this message id (one of the Card view has its own).
        let words: @MainActor (String) -> KeptWrites.Words?
        /// Says by itself that it did not go: the question waits again once it returns.
        let send: @MainActor (KeptWrites.Write) async -> Void
        /// `words` gave none: what he said is still being made into words, and the send is kept, with its pictures, once this has
        /// it. Nil from here too: nothing goes, and whoever pressed has said so.
        var made: (@MainActor () async -> Made?)? = nil
        /// It is on disk: what he wrote may leave its field.
        var kept: (@MainActor (KeptWrites.Write) -> Void)? = nil
        /// He took it back.
        var undone: (@MainActor () -> Void)? = nil
        /// It was not sent: the decision asks something else by now, or nothing.
        var dropped: (@MainActor () -> Void)? = nil
        /// What he did, for a screen reader.
        var says = OrgStatusWords.acknowledged
        /// The option he pressed, where it is a choice (`OrgHeldSend`).
        var option: OrgThread.Option? = nil
    }
    /// A send, the id its pictures are kept under, and whether they are (`KeptWrites.keep`).
    struct Made { let words: KeptWrites.Words; var id = KeptWrites.newId(); var whole = true }

    private(set) var stages: [String: Stage] = [:]
    /// Those the server has not answered yet, by the write that waits.
    private(set) var waiting: [String: String] = [:]
    @ObservationIgnored private var presses: [String: (press: Press, one: UUID, write: KeptWrites.Write?)] = [:]
    /// The writes of those whose time to take back is over, by their message id.
    @ObservationIgnored private var out: [String: KeptWrites.Write] = [:]
    /// Those whose words are still being made.
    @ObservationIgnored private var making: [String: Task<Bool, Never>] = [:]
    /// The presses someone waits for (`made`), while nothing of them was given back.
    @ObservationIgnored private var settling: Set<UUID> = []
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let wait: Double
    /// How one goes and how its decision is read, for a letter's page and a task's card. Seams for WalnutTests.
    @ObservationIgnored var post: (KeptWrites.Words, @MainActor (LetterActionResult) -> Void) async throws -> OrgDecisionAck.Receipt = { try await OrgDecisionAck.post($0, letter: $1) }
    @ObservationIgnored var asks: (KeptWrites.Write, OrgDecisionAck.Pressed) async throws -> OrgDecisionAck.Question? = {
        try await OrgDecisionAck.asks($0, $1) { try await WalnutAPI().orgThread(taskId: $0, threadId: $1) }
    }

    init(wait: Double = 10) { self.wait = wait }

    /// False: one under `key` is going still, and nothing of this one is.
    @discardableResult
    func press(_ key: String, _ press: Press) -> Bool {
        guard stages[key] == nil else { return false }
        // On its way already: it tries again now, and nothing goes twice.
        if waiting[key] != nil { KeptWrites.wake(); return true }
        let one = UUID()
        presses[key] = (press, one, nil)
        if var words = press.words(press.on == nil ? "" : SendAttemptIds.id(key, fingerprint: "")) {
            if let on = press.on, let place = press.place {
                words.attempt = key
                words.ack = .init(on: on, place: place)
            }
            keeps(key, one, KeptWrites.keep(node: press.node, thread: press.thread, .words(words), held: true))
        } else if let made = press.made {
            let run = KeptWrites.run
            making[key] = Task {
                let its = await made()
                guard presses[key]?.one == one else { return false }
                guard let its else {
                    // Nothing goes: he can press again at once.
                    making[key] = nil
                    timers.removeValue(forKey: key)?.cancel()
                    ends(key, one)
                    return false
                }
                guard run == KeptWrites.run else { return false }
                keeps(key, one, KeptWrites.keep(node: press.node, thread: press.thread, .words(its.words), id: its.id, whole: its.whole, held: true))
                return KeptWrites.isKept(its.id)
            }
        }
        stages[key] = .undoable
        timers[key] = NoticeTiming.after(wait) { [self] in go(key) }
        LifecycleHub.shared.register(self)
        AccessibilityNotification.Announcement(press.says).post()
        return true
    }

    /// He takes it back, or answers the decision another way: it goes no more. One whose request is out may still get there. False: it
    /// went already.
    @discardableResult
    func undo(_ key: String) -> Bool {
        for w in KeptWrites.all() where w.words?.ack != nil && w.words?.attempt == key {
            // A try of it may have got there: the next press is another send.
            if stages[key] != .undoable, let id = w.words?.messageId { SendAttemptIds.taken(key, id: id) }
            KeptWrites.drop(w.id)
        }
        if waiting.removeValue(forKey: key) != nil { KeptWrites.wake() }
        guard stages[key] == .undoable else { return false }
        gaveBack(key)
        let its = presses.removeValue(forKey: key)
        if let w = its?.write { KeptWrites.drop(w.id) }
        making[key] = nil
        stages[key] = nil
        timers.removeValue(forKey: key)?.cancel()
        its?.press.undone?()
        return true
    }

    /// The choice the press under `key` makes, while that is on its way.
    func option(_ key: String) -> OrgThread.Option? { stages[key] == nil ? nil : presses[key]?.press.option }
    /// The words and pictures of the press under `key` are on disk, asked right after it: they may leave their box. False: he took it
    /// back while they were made, or nothing of them could be kept.
    func made(_ key: String) async -> Bool {
        guard let (_, one, write) = presses[key] else { return false }
        guard let task = making[key] else { return write.map { KeptWrites.isKept($0.id) } ?? false }
        settling.insert(one)
        let kept = await task.value
        // As it is now: between the last of them and this he can have taken it back.
        return settling.remove(one) != nil && kept
    }
    /// What went with the press under `key` is in its box again: whoever waits for `made` may not clear that.
    func gaveBack(_ key: String) { if let one = presses[key]?.one { settling.remove(one) } }
    /// How his Acknowledge on each question stands on a card: one the server has not answered yet is as good as done, and he can take
    /// it back.
    var shown: [String: Stage] { stages.merging(waiting.mapValues { _ in .undoable }) { $1 } }

    /// The question `t` asks now was acknowledged, from any screen, and that press waits here.
    func waits(on t: OrgThread) -> Bool { !waiting.isEmpty && waiting[OrgDecisionAck.key(.init(id: t.askId), on: t)] != nil }

    /// The kept press that goes now, by its message id. One that waits still is no send of other words, though they read the same:
    /// those go by themselves, and an Undo of it leaves them.
    func going(_ messageId: String) -> KeptWrites.Write? { out[messageId] }

    private func keeps(_ key: String, _ one: UUID, _ w: KeptWrites.Write) {
        guard let press = presses[key]?.press else { return }
        presses[key] = (press, one, w)
        if KeptWrites.isKept(w.id) { press.kept?(w) }
    }

    private func go(_ key: String) {
        guard stages[key] == .undoable, let (press, one, _) = presses[key] else { return }
        timers.removeValue(forKey: key)?.cancel()
        stages[key] = .sending
        let letGo = BackgroundAssertion.hold("walnut.decision-ack"), run = KeptWrites.run
        Task {
            // What he said is words first: they hold no other send of its card up.
            await making.removeValue(forKey: key)?.value
            guard presses[key]?.one == one, let w = presses[key]?.write else { return ends(key, one, letGo) }
            if let lock = press.lock { await OrgThreadFollowUpSends.shared.turn(lock) }
            // Not taken: he answered it meanwhile, or this phone was unpaired.
            if KeptWrites.release(w) {
                let id = w.words?.messageId ?? ""
                out[id] = w
                defer { out[id] = nil }
                if press.now() == press.on { await press.send(w) } else {
                    AppLog.info("org", "decision acknowledge dropped: it asks something else now", ["decision": key])
                    SendAttemptIds.taken(key, id: id)
                    press.dropped?()
                }
                // What a screen could not send at all is over too.
                if press.on != nil, waiting[key] != w.id, run == KeptWrites.run { KeptWrites.drop(w.id) }
            }
            if let lock = press.lock { OrgThreadFollowUpSends.shared.end(lock) }
            ends(key, one, letGo)
        }
    }
    private func ends(_ key: String, _ one: UUID?, _ then: () -> Void = {}) {
        if let one, presses[key]?.one == one {
            stages[key] = nil
            presses[key] = nil
        }
        then()
    }

    /// Those whose keys begin with `head` go now.
    func goAll(_ head: String = "") { for (key, stage) in stages where stage == .undoable && key.hasPrefix(head) { go(key) } }
    func suspendForBackground() { goAll() }
    func resumeForForeground() {}

    /// Every Acknowledge goes by this, till the server answers it (`KeptWrites.carry`): one that waited, or that an ended run left
    /// (`resumed`), first has its decision read (`reads`), and goes only while that asks what he pressed on. `KeptWrites.Changed`: it did not.
    func carry<T: Sendable>(_ w: KeptWrites.Write, resumed: Bool, pause: @escaping (TimeInterval) async throws -> Void = { await KeptWrites.pause($0) },
                            verdict: @escaping (Error) -> KeptWrites.Verdict = { KeptWrites.verdict($0) }, waits: @escaping () -> Void = {},
                            reads: @escaping (KeptWrites.Write, OrgDecisionAck.Pressed) async throws -> OrgDecisionAck.Question?,
                            _ attempt: @escaping () async throws -> T?) async throws -> T {
        guard let words = w.words, let pressed = words.ack, let key = words.attempt else { throw KeptWrites.Changed() }
        var waited = resumed
        let says = { [self] in
            guard KeptWrites.isKept(w.id) else { return }
            ends(key, presses[key].flatMap { $0.write?.id == w.id ? $0.one : nil })
            waiting[key] = w.id
            waits()
            if !resumed { AccessibilityNotification.Announcement(KeptWrites.waitingWords).post() }
        }
        if resumed { says() }
        defer { if waiting[key] == w.id { waiting[key] = nil } }
        do {
            let answer = try await KeptWrites.carry(w, resumed: resumed, pause: pause, verdict: verdict, waits: says) { _, _ in
                if waited {
                    let now: OrgDecisionAck.Question?
                    // Gone, or refused for good: it cannot be told, so nothing is closed.
                    do { now = try await reads(w, pressed) } catch where verdict(error) == .final { now = nil }
                    try KeptWrites.stillOn()
                    guard now == pressed.on else { throw KeptWrites.Changed() }
                }
                waited = true
                return try await attempt()
            }
            // Taken back, or answered another way, meanwhile.
            guard let answer else { throw KeptWrites.Changed() }
            return answer
        } catch {
            // One that is over spends its id; one the server may have keeps it: pressed again, it is the same send.
            if OrgDecisionAck.isElsewhere(error) || error is KeptWrites.TooLate { SendAttemptIds.taken(key, id: words.messageId) } else { SendAttemptIds.settle(key, id: words.messageId, after: error) }
            AppLog.warn("org", "decision acknowledge not sent", ["decision": key, "error": String(describing: error)])
            throw error
        }
    }

    /// Sends one pressed on a letter's page or a task's card. `letter`: the letter as the server has it then.
    @discardableResult
    func send(_ w: KeptWrites.Write, resumed: Bool = false, letter: @escaping @MainActor (LetterActionResult) -> Void = { _ in }) async -> OrgDecisionAck.Receipt {
        guard let words = w.words else { return .failed }
        do {
            let receipt = try await carry(w, resumed: resumed, reads: asks) { [self] in try await post(words, letter) }
            // Kept for a Mac that is away: the next press is the same send.
            if receipt == .taken, let key = words.attempt { SendAttemptIds.taken(key, id: words.messageId) }
            return receipt
        } catch { return OrgDecisionAck.isElsewhere(error) ? .elsewhere : .failed }
    }

    /// One an ended run left, pressed there: the open pages read what became of it.
    func resume(_ w: KeptWrites.Write) async {
        await send(w, resumed: true)
        await TasksStore.shared?.refreshBoard(origin: .poll)
    }
}

/// How the key stands on one decision, and what it does. Two are alike when they read alike: what a press does is of the
/// question the screen draws, which it compares itself.
struct OrgDecisionAckKeys: Equatable {
    /// Nil: it waits for him.
    var stage: OrgDecisionAcks.Stage? = nil
    /// His press is kept here, and the question stands till it got there.
    var waits = false
    let press: () -> Void
    let undo: () -> Void
    static func == (a: Self, b: Self) -> Bool { a.stage == b.stage && a.waits == b.waits }

    /// The key of decision `key`, which asks `on` as it is drawn; `press`: that press. Nil on a server that does not know it, and for
    /// a decision whose words are not known.
    @MainActor
    static func of(_ key: String, on: OrgDecisionAck.Question?, _ press: @escaping @MainActor (OrgDecisionAck.Question) -> OrgDecisionAcks.Press) -> OrgDecisionAckKeys? {
        guard ServerClientSettings.shared.takesDecisionAck, let on else { return nil }
        let acks = OrgDecisionAcks.shared
        return .init(stage: acks.stages[key], waits: acks.waiting[key] != nil, press: { acks.press(key, press(on)) }, undo: { acks.undo(key) })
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
