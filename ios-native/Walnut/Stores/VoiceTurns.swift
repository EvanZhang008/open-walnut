import Foundation

/// What each turn of a session is for, told from the records Walnut keeps of every line the session takes and
/// never from its words. Voice mode in Main's session reads by it (VoiceModeController+Central.swift): the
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

    /// The `line-taken` frame, and the same fields of a snapshot's mark. No ids: a line of someone else's, or of
    /// the session's own.
    struct Line: Codable, Equatable {
        var messageIds: [String]
        var taskReport: Bool?
    }

    /// A line of the running turn, with the turn's words on the page as it was taken (nil: they are not known).
    struct Took: Equatable {
        let line: Line
        let shown: String?
    }

    /// The row the page makes up of a turn's words as it ends, until its saved one lands.
    struct Provisional: Equatable {
        var purpose: Purpose
        var ids: Set<String> = []
        /// What of its text answers them, when the turn began for someone else; nil: all of it.
        var words: String?
    }

    /// The voice messages sent from this page, by message id.
    private(set) var mine: Set<String> = []
    /// The newest of them.
    private(set) var newest: String?
    /// Of those, the ones the session took.
    private(set) var taken: Set<String> = []
    /// With those, what else the session took in one line with them: its row names only the first message.
    private(set) var asked: Set<String> = []
    /// The turn being written; nil: no line of it was told, so nothing of it is read as it is written.
    private(set) var purpose: Purpose?
    /// The messages it took that made it what it is.
    private(set) var ids: Set<String> = []
    /// What it had written before that; nil: not known.
    private var shownBefore: String? = ""
    /// Its lines, in order.
    private var lines: [Took] = []
    /// Messages a turn took on its way that did not change what it is for: their rows begin nothing.
    private(set) var within: Set<String> = []
    /// Messages whose turn this page did not see whole: its start was told by a snapshot or a replay, or the
    /// stream was lost in it.
    private(set) var late: Set<String> = []
    /// The page's made up rows of ended turns, by row id.
    private(set) var provisional: [String: Provisional] = [:]
    /// The turn that ended last: what of it is theirs is told by its rows only.
    private(set) var endedUnknown = false

    mutating func said(_ messageID: String?) {
        guard let messageID else { return }
        mine.insert(messageID)
        newest = messageID
        asked.insert(messageID)
    }

    /// `isLate`: it happened before this page was connected.
    mutating func took(_ line: Line, shown: String?, isLate: Bool = false) {
        let its = Set(line.messageIds)
        taken.formUnion(its.intersection(mine))
        if !its.isDisjoint(with: mine) { asked.formUnion(its) }
        // The same line told again (a snapshot, a frame sent twice).
        if purpose != nil, !its.isEmpty, its.isSubset(of: ids.union(within)) { return }
        if isLate { late.formUnion(its) }
        lines.append(Took(line: line, shown: shown))
        let new: Purpose = !its.isDisjoint(with: mine) ? .answer : line.taskReport == true ? .report : .other
        if let now = purpose, new.rawValue <= now.rawValue {
            within.formUnion(its)
            return
        }
        purpose = new
        ids = its
        shownBefore = shown
    }

    /// The stream says that a turn begins; `live`: the words on the page. Its line may have come just before. With
    /// words there, the turn before ended unheard, and only the lines taken after its last word are the new one's.
    mutating func turnStarted(after live: String) {
        guard !live.isEmpty else { return }
        let new = lines.filter { $0.shown == live }
        lost()
        for one in new {
            late.subtract(one.line.messageIds)
            took(one.line, shown: "")
        }
    }

    /// `live`: its words as it ends; `row`: what the page made of them.
    mutating func turnEnded(live: String = "", row: String? = nil) {
        let words = words(of: live)
        endedUnknown = purpose == nil || words == nil
        if let row {
            provisional[row] = endedUnknown ? Provisional(purpose: .other)
                : Provisional(purpose: purpose ?? .other, ids: ids, words: shownBefore == "" ? nil : words)
        }
        purpose = nil
        ids = []
        shownBefore = ""
        lines = []
    }

    /// The page is no longer sure which turn runs (it stopped, or frames were lost): nothing is read by what was
    /// known before.
    mutating func lost() {
        for one in lines { late.formUnion(one.line.messageIds) }
        forget()
    }

    private mutating func forget() {
        // One of them may have begun a turn of its own.
        for one in lines { within.subtract(one.line.messageIds) }
        purpose = nil
        ids = []
        shownBefore = ""
        lines = []
    }

    /// A snapshot holds the running turn from its start; no line in it: nobody told what the turn is for.
    mutating func started(over told: [Took]) {
        let known = lines.reduce(into: Set<String>()) { $0.formUnion($1.line.messageIds) }
        // Of a turn that ended meanwhile.
        late.formUnion(known.subtracting(told.flatMap(\.line.messageIds)))
        forget()
        for one in told { took(one.line, shown: one.shown, isLate: known.isDisjoint(with: one.line.messageIds)) }
    }

    /// The turn's words since it became what it is; nil: they can not be told from what it wrote before (the page
    /// moved its words into rows, or shows only their end), and its rows say it once it is over.
    func words(of live: String) -> String? {
        guard let shownBefore else { return nil }
        guard !shownBefore.isEmpty else { return live }
        guard live.hasPrefix(shownBefore) else { return nil }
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

    /// `readLive`: reports read as they were written, which the engine knows as its own.
    init(_ rows: [ChatMessage], turns: VoiceTurns, readLive: Set<String> = []) {
        var purpose: VoiceTurns.Purpose?
        var began: Began?
        // Lines taken together, before a word of the answer, are of one turn.
        var wrote = false
        var waits: Set<String> = []
        for row in rows {
            if VoiceModeController.isMadeUp(row) {
                // Another turn's words, or part of one still running, unless it says it is theirs.
                guard let of = turns.provisional[row.id] else { continue }
                if of.purpose == .answer || of.purpose == .report && !of.ids.isDisjoint(with: readLive) {
                    answers.append(of.words.map(row.replacingText) ?? row)
                }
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
