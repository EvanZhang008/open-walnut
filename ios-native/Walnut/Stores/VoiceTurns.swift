import Foundation

/// What each turn of a session is for, told from the records Walnut keeps of every line the session takes and
/// never from its words. Voice mode in the CEO's session reads by it (VoiceModeController+Central.swift): the
/// session also answers other tasks, and those answers are only shown.
///
///   the session takes a line ──▶ `line-taken` on the page's stream (or a mark in its snapshot)
///        one of the voice messages sent here ──▶ the turn is their answer
///        the report of a task               ──▶ a report
///        anything else                      ──▶ for someone else
///
/// The same is told of a finished turn by its rows: a row names the message it was delivered from and says
/// whether it is a task's report (`VoiceTurnRows`).
struct VoiceTurns: Equatable {
    /// In order: a line taken in the middle of a turn makes it more of theirs, never less.
    enum Purpose: Int {
        case other, report, answer
    }

    /// The `line-taken` frame, and the same fields of a snapshot's mark.
    struct Line: Codable, Equatable {
        var messageIds: [String]
        var voice: Bool?
        var taskReport: Bool?
    }

    /// The voice messages sent from this page, by message id.
    private(set) var mine: Set<String> = []
    /// The newest of them.
    private(set) var newest: String?
    /// Of those, the ones the session took.
    private(set) var taken: Set<String> = []
    /// With those, what else the session took in one line with them: its row names only the first message.
    private(set) var asked: Set<String> = []
    /// The turn being written; nil: no line of it was told.
    private(set) var purpose: Purpose?
    /// The messages it took that made it what it is.
    private(set) var ids: Set<String> = []
    /// What it had written before that.
    private(set) var shownBefore = ""
    /// The purpose of the turn that ended last.
    private(set) var ended: Purpose?
    /// Messages a turn took on its way that did not change what it is for: their rows begin nothing.
    private(set) var within: Set<String> = []

    mutating func said(_ messageID: String?) {
        guard let messageID else { return }
        mine.insert(messageID)
        newest = messageID
        asked.insert(messageID)
    }

    /// `shown`: the turn's words on the page as the line was taken.
    mutating func took(_ line: Line, shown: String) {
        let its = Set(line.messageIds)
        taken.formUnion(its.intersection(mine))
        if !its.isDisjoint(with: mine) { asked.formUnion(its) }
        // The same line told again (a snapshot, a frame sent twice).
        if purpose != nil, !its.isEmpty, its.isSubset(of: ids.union(within)) { return }
        let new: Purpose = !its.isDisjoint(with: mine) ? .answer : line.taskReport == true ? .report : .other
        guard let now = purpose else {
            purpose = new
            ids = its
            shownBefore = shown
            return
        }
        guard new.rawValue > now.rawValue else {
            within.formUnion(its)
            return
        }
        purpose = new
        ids = its
        shownBefore = shown
    }

    mutating func turnEnded() {
        if let purpose { ended = purpose }
        purpose = nil
        ids = []
        shownBefore = ""
    }

    /// A snapshot holds the running turn from its start.
    mutating func started(over lines: [(line: Line, shown: String)]) {
        purpose = nil
        ids = []
        shownBefore = ""
        for one in lines { took(one.line, shown: one.shown) }
    }

    /// The turn's words since it became what it is. The page may show less than all of it (a message sent
    /// during a turn starts its live words over).
    func words(of live: String) -> String {
        guard !shownBefore.isEmpty, live.hasPrefix(shownBefore) else { return live }
        return String(live.dropFirst(shownBefore.count)).trimmingCharacters(in: .newlines)
    }
}

/// The rows of a page, each with the turn it is of.
struct VoiceTurnRows {
    /// A turn that brought a task's report.
    struct Report: Equatable {
        /// The message that brought it, or its row.
        let id: String
        /// `id` is the message: a server started since may no longer know it.
        let isNamed: Bool
        /// The last thing the session said in it, which is its answer.
        let row: ChatMessage
        /// Another turn began after it.
        let isPast: Bool
    }

    /// What voice mode's engine is shown as the session's answers to the person, with what they said.
    private(set) var answers: [ChatMessage] = []
    private(set) var reports: [Report] = []
    /// Voice messages of theirs that were taken, and another turn began since with nothing said to them.
    private(set) var unanswered: Set<String> = []

    /// `provisional`: what a row the page made up as a turn ended is of, by its id. `readLive`: reports read as
    /// they were written, which the engine knows as its own.
    init(_ rows: [ChatMessage], turns: VoiceTurns, provisional: [String: VoiceTurns.Purpose], readLive: Set<String> = []) {
        var purpose: VoiceTurns.Purpose?
        var began: Began?
        // Lines taken together, before a word of the answer, are of one turn.
        var wrote = false
        var waits: Set<String> = []
        for row in rows {
            if let of = provisional[row.id] {
                if of == .answer { answers.append(row) }
                continue
            }
            if Self.beginsTurn(row) {
                // Sent here and not in the transcript yet: it says nothing of the rows around it.
                guard row.clientMessageId == nil || row.walnutMessageId != nil else {
                    answers.append(row)
                    continue
                }
                if let id = row.walnutMessageId, turns.within.contains(id) { continue }
                let new = Self.purpose(of: row, asked: turns.asked)
                if wrote || purpose == nil {
                    close(&began, past: true)
                    unanswered.formUnion(waits)
                    waits = []
                    purpose = new
                } else if let now = purpose, new.rawValue > now.rawValue {
                    purpose = new
                }
                wrote = false
                if purpose == .report {
                    if began == nil { began = Began(row: row) }
                } else {
                    began = nil
                }
                if new == .answer, let id = row.walnutMessageId { waits.insert(id) }
                if new == .answer || Self.isPersons(row) { answers.append(row) }
                continue
            }
            guard row.role == "assistant" else { continue }
            wrote = true
            guard VoiceModeController.isAnswer(row) else { continue }
            switch purpose {
            case .answer:
                answers.append(row)
                waits = []
            case .report:
                began?.said = row
                if let began, readLive.contains(began.id) { answers.append(row) }
            case .other, nil: break
            }
        }
        close(&began, past: false)
    }

    private struct Began {
        let row: ChatMessage
        var said: ChatMessage?
        var id: String { row.walnutMessageId ?? row.id }
    }

    private mutating func close(_ began: inout Began?, past: Bool) {
        if let report = began, let said = report.said {
            reports.append(Report(id: report.id, isNamed: report.row.walnutMessageId != nil, row: said, isPast: past))
        }
        began = nil
    }

    static func beginsTurn(_ row: ChatMessage) -> Bool {
        row.opensTurn == true || row.role == "user" && (row.kind == nil || row.taskReport == true || row.walnutMessageId != nil)
    }

    static func purpose(of row: ChatMessage, asked: Set<String>) -> VoiceTurns.Purpose {
        if row.role == "user", let id = row.walnutMessageId, asked.contains(id) { return .answer }
        return row.taskReport == true ? .report : .other
    }

    /// Typed or said by the person, here or elsewhere.
    private static func isPersons(_ row: ChatMessage) -> Bool {
        row.role == "user" && row.kind == nil && row.taskReport != true && (row.sentBy == nil || row.sentBy == "person")
    }
}
