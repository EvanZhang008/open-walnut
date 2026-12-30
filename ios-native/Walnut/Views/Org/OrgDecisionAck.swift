import SwiftUI
import UIKit

/// His Acknowledge on a decision that waits for him: it closes the question and chooses nothing, the recommended option
/// included (server core/org/decision-ack.ts). It goes as one fixed message by the very way words typed for that decision
/// go, and no screen ever draws that message as something he wrote.
enum OrgDecisionAck {
    /// What his press sends, letter for letter (tests/web/ios-decision-ack-text-guard.test.ts).
    static let text = "I acknowledged this question and closed it without choosing. This approves none of its options, the recommended one included. Ask me again only if you still need it and have something new to say."
    /// What a letter, and a conversation told line by line, say where that message would stand.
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

    /// `words` of his as a list of what was said draws them.
    static func said(_ words: String) -> String { reads(words) ? outcome : words }

    /// One question of a thread, by its id, else by the reply that asks it, else by its words. Pure.
    static func name(_ asked: OrgThreadAsked, _ question: String?) -> String {
        asked.id ?? asked.to.map { "\($0.re) \($0.reply ?? "")" } ?? question ?? ""
    }
    /// What a press on that question waits under, on every screen that draws it. Pure.
    static func key(_ taskId: String, _ threadId: String, _ name: String) -> String { "\(taskId)\n\(threadId)\n\(name)" }

    /// The same for a letter, on its own page and on its task's card.
    static func letterKey(_ id: String) -> String { "letter\n\(id)" }

    /// `asked` still waits on `t`: one answered elsewhere in the meantime is closed no second time. Pure.
    static func waits(_ asked: OrgThreadAsked, on t: OrgThread) -> Bool {
        guard t.closed == nil else { return false }
        guard let id = asked.id, t.state != "needs" || t.askId != id, let all = OrgThreadItems.of(t) else { return true }
        return all.contains { $0.reply?.askId == id && ["decide", "wait"].contains($0.status) }
    }
}

/// Those presses for as long as they can be taken back: each waits ten seconds, then goes. Undo in that time sends nothing.
/// Walnut left meanwhile, it goes at once. The question reads as acknowledged till its send came back, wherever it is drawn.
@Observable
@MainActor
final class OrgDecisionAcks: LifecycleSuspendable {
    static let shared = OrgDecisionAcks()
    enum Stage: Equatable { case undoable, sending }

    private(set) var stages: [String: Stage] = [:]
    @ObservationIgnored private var sends: [String: @MainActor () async -> Void] = [:]
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let wait: Double

    init(wait: Double = 10) { self.wait = wait }

    /// `send` says by itself that it did not go: the question waits again once it returns.
    func press(_ key: String, send: @escaping @MainActor () async -> Void) {
        guard stages[key] == nil else { return }
        stages[key] = .undoable
        sends[key] = send
        timers[key] = NoticeTiming.after(wait) { [self] in go(key) }
        LifecycleHub.shared.register(self)
        AccessibilityNotification.Announcement(OrgStatusWords.acknowledged).post()
    }

    func undo(_ key: String) {
        guard stages[key] == .undoable else { return }
        stages[key] = nil
        sends[key] = nil
        timers.removeValue(forKey: key)?.cancel()
    }

    private func go(_ key: String) {
        guard stages[key] == .undoable, let send = sends.removeValue(forKey: key) else { return }
        timers.removeValue(forKey: key)?.cancel()
        stages[key] = .sending
        let assertion = BackgroundAssertion.begin("walnut.decision-ack")
        // Let go before iOS ends Walnut for holding it (about 30 seconds): a send still out then goes on when he is back.
        let hold = Task {
            try? await Task.sleep(for: .seconds(25))
            BackgroundAssertion.end(assertion)
        }
        Task {
            await send()
            stages[key] = nil
            hold.cancel()
        }
    }

    func suspendForBackground() { for (key, stage) in stages where stage == .undoable { go(key) } }
    func resumeForForeground() {}

    /// The questions of a thread that read as acknowledged, by `OrgDecisionAck.name`.
    func of(_ taskId: String, _ threadId: String) -> [String: Stage] {
        let head = OrgDecisionAck.key(taskId, threadId, "")
        return stages.reduce(into: [:]) { out, one in if one.key.hasPrefix(head) { out[String(one.key.dropFirst(head.count))] = one.value } }
    }
}

/// How the key stands on one decision, and what it does. Two are alike when they read alike: what a press does is of the
/// question the screen draws, which it compares itself.
struct OrgDecisionAckKeys: Equatable {
    /// Nil: it waits for him.
    var stage: OrgDecisionAcks.Stage? = nil
    let press: () -> Void
    let undo: () -> Void
    static func == (a: Self, b: Self) -> Bool { a.stage == b.stage }

    /// The key of the press `key`, which `send` sends; nil on a server that does not know it.
    @MainActor
    static func of(_ key: String, send: @escaping @MainActor () async -> Void) -> OrgDecisionAckKeys? {
        guard ServerClientSettings.shared.takesDecisionAck else { return nil }
        return .init(stage: OrgDecisionAcks.shared.stages[key], press: { OrgDecisionAcks.shared.press(key, send: send) }, undo: { OrgDecisionAcks.shared.undo(key) })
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
