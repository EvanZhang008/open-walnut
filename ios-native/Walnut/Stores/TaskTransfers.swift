import Foundation
import Observation
import os

/// The transfers this phone started, by task, followed until each one ends. App-wide, so one goes on
/// being followed when its sheet or its chat is closed. One asked for while the Mac is away is kept on
/// this phone and sent once the Mac answers again, while the app is open.
@MainActor
@Observable
final class TaskTransfers {
    static let shared = TaskTransfers()

    enum Stage: Equatable {
        case moving, waitingForMac, waitingForTurn, writingSummary
        case landed(sessionId: String)
        case failed(String)

        var ended: Bool {
            switch self {
            case .landed, .failed: return true
            default: return false
            }
        }
    }

    struct Run: Equatable {
        /// "Dev box", "Codex", "Codex on Dev box"; nil: a new session where the task runs now.
        var place: String?
        /// The session it was asked on: what was typed there and not sent goes on in the new one.
        var from: String?
        var stage: Stage = .moving
        /// What came of a Cancel that did not take the move back.
        var cancelNote: String?
        /// It landed and its page stays where it is: the line offers the new chat.
        var offersOpen = false

        var words: String {
            guard let cancelNote, !stage.ended else { return stageWords }
            return cancelNote + " " + stageWords
        }

        private var stageWords: String {
            switch stage {
            case .moving: return place.map { "Moving to \($0)…" } ?? "Starting a new session…"
            case .waitingForMac: return place.map { "Moves to \($0) once your Mac is back and Walnut is open" } ?? "Starts a new session once your Mac is back and Walnut is open"
            case .waitingForTurn: return place.map { "Moves to \($0) when this turn ends" } ?? "Starts a new session when this turn ends"
            case .writingSummary: return "Writing a summary first…"
            case .landed: return place.map { "Moved to \($0)" } ?? "The new session is ready"
            case .failed(let why): return why
            }
        }

        /// Why it did not finish.
        var refusal: String? {
            if case .failed(let why) = stage { return why }
            return nil
        }

        /// The server takes a move back only until it starts to stop the old session.
        var canCancel: Bool { stage == .waitingForMac || stage == .waitingForTurn || stage == .writingSummary }
    }

    /// One transfer he asked for, on disk until its end was seen: with no `transferId` the Mac has not said it took it.
    struct Record: Codable, Equatable {
        var id = UUID().uuidString
        let taskId: String
        let body: TransferBody
        var place: String?
        var from: String?
        var askedAt = Date()
        /// On its way to the Mac: with no answer after that, it may have been made, so it is never sent again.
        var sent = false
        var transferId: String?
        var switchId: String?
        /// Why it did not finish, until he saw it.
        var failed: String?
    }

    nonisolated static let recordsKey = "task-transfers"
    nonisolated static let optionsKey = "transfer-options-last"
    nonisolated static let linksKey = "task-transfer-links"
    /// A day, as the companion holds a message: a move he no longer expects never starts.
    nonisolated static let keptFor: TimeInterval = 86_400
    nonisolated static let expired = "Your Mac was away for more than a day, so this task did not move. Transfer it again if you still want to."
    nonisolated static let unknownEnd = "How this move ended could not be read. Open the task from the board to see where it runs."

    private(set) var runs: [String: Run] = [:]
    /// A session this phone opened the new one of, and that new one: each chat leads to the other.
    struct Link: Codable, Equatable { let from: String; let to: String; var place: String? }
    private(set) var links: [Link] = DurableStore.load([Link].self, key: TaskTransfers.linksKey) ?? []
    /// New chats this phone just opened: each says so until its line is closed or its page is left.
    private var arrived: Set<String> = []
    /// Old chats whose line about the new one was closed.
    private var linesClosed: Set<String> = []
    /// What was picked on a sheet that was closed without Transfer, by task.
    @ObservationIgnored var picks: [String: TransferPick] = [:]
    /// The record each task is followed for; one replaced, cancelled or erased writes nothing more.
    private var active: [String: String] = [:]
    /// Cancelled before the Mac's answer was read: one it took after all is taken back.
    private var withdrawn: Set<String> = []
    /// Goes up when the phone leaves its server: an answer of the last one is dropped.
    private var pairing = 0
    private let api = WalnutAPI()

    // MARK: - On disk

    private func records() -> [Record] { DurableStore.load([Record].self, key: Self.recordsKey) ?? [] }

    @discardableResult
    private func save(_ one: Record) -> Bool {
        DurableStore.save(records().filter { $0.taskId != one.taskId } + [one], key: Self.recordsKey)
    }

    private func drop(_ id: String) {
        let left = records().filter { $0.id != id }
        if left.isEmpty { DurableStore.remove(key: Self.recordsKey) } else { _ = DurableStore.save(left, key: Self.recordsKey) }
    }

    // MARK: - Starting and taking back

    /// Throws the server's refusal while the sheet is still open to show it.
    func start(taskId: String, body: TransferBody, place: String?, from: String) async throws {
        let one = Record(taskId: taskId, body: body, place: place, from: from)
        let asked = pairing
        do {
            let job = try await api.transferTask(taskId: taskId, body: body)
            if pairing == asked { accepted(one, job) }
        } catch where Self.keeps(after: error) {
            guard pairing == asked, save(one) else { throw error }
            wait(one)
        } catch where Self.answerLost(error) {
            guard pairing == asked else { throw error }
            lookFor(one)
        }
    }

    /// The new session opens, here or from the board: the box there holds what was typed on the old one.
    func opens(taskId: String, sessionId: String, drafts: ComposerDrafts = .shared) {
        if let from = runs[taskId]?.from, from != sessionId {
            drafts.moves("session:\(from)", into: "session:\(sessionId)")
            links = Self.linked(links, Link(from: from, to: sessionId, place: runs[taskId]?.place))
            arrived.insert(sessionId)
            linesClosed.subtract([from, sessionId])
            _ = DurableStore.save(links, key: Self.linksKey)
        }
        picks[taskId] = nil
        clear(taskId: taskId)
    }

    /// The newest 50. A move back to an earlier session goes on in that one, so it leads nowhere any more.
    nonisolated static func linked(_ links: [Link], _ new: Link) -> [Link] {
        Array((links.filter { $0.from != new.from && $0.from != new.to && $0.to != new.to } + [new]).suffix(50))
    }

    /// Where this chat's task goes on.
    func next(of sessionId: String) -> String? {
        linesClosed.contains(sessionId) ? nil : links.last { $0.from == sessionId }?.to
    }
    /// The move that made this chat, while it is news; `earlier` always.
    func arrival(of sessionId: String) -> Link? { arrived.contains(sessionId) ? earlier(than: sessionId) : nil }
    func earlier(than sessionId: String) -> Link? { links.last { $0.to == sessionId } }
    func closeLine(of sessionId: String) { linesClosed.insert(sessionId) }
    func seen(_ sessionId: String) { if arrived.contains(sessionId) { arrived.remove(sessionId) } }

    /// Its page is not the one on screen, or someone types, reads or talks there.
    func offerOpen(taskId: String) { if runs[taskId]?.offersOpen == false { runs[taskId]?.offersOpen = true } }

    /// He saw how it ended, or it is not wanted any more.
    func clear(taskId: String) {
        for one in records() where one.taskId == taskId { drop(one.id) }
        active[taskId] = nil
        runs[taskId] = nil
    }

    /// Takes the move back; when it is too late, it goes on and says so.
    func cancel(taskId: String) async {
        // Not taken by the Mac yet. A send on its way right now is taken back by `send`.
        if runs[taskId]?.stage == .waitingForMac {
            if let id = active[taskId] { withdrawn.insert(id) }
            return clear(taskId: taskId)
        }
        let id = active[taskId]
        // One the Mac's record does not show yet is not asked for again (`look`).
        if let id, looking.contains(id) { withdrawn.insert(id) }
        var note = "Too late to cancel."
        do {
            if try await api.cancelTransfer(taskId: taskId) {
                if active[taskId] == id { clear(taskId: taskId) }
                return
            }
        } catch {
            note = "Cancel did not go through."
        }
        if active[taskId] == id { runs[taskId]?.cancelNote = note }
    }

    /// The app came forward: what was asked for before it closed goes on.
    func resume() {
        for one in records() where runs[one.taskId] == nil {
            if one.transferId == nil, !one.sent, one.failed == nil { wait(one); continue }
            // An end nobody looked at for two days is on the board by now.
            if Date().timeIntervalSince(one.askedAt) > 2 * Self.keptFor { drop(one.id); continue }
            if one.transferId == nil, one.failed == nil, one.from != nil {
                if one.switchId == nil { lookFor(one) } else { begin(one, .moving); Task { await follow(one, nil) } }
                continue
            }
            if one.transferId == nil || one.failed != nil {
                runs[one.taskId] = Run(place: one.place, from: one.from, stage: .failed(one.failed ?? Self.unknownEnd))
                continue
            }
            begin(one, .moving)
            Task { await follow(one, nil) }
        }
    }

    /// Another pairing: nothing asked of this server is asked of the next one.
    func eraseAll() {
        pairing += 1
        active = [:]
        runs = [:]
        links = []
        arrived = []
        picks = [:]
        TransferOptions.forgetNames()
        DurableStore.remove(key: Self.linksKey)
        DurableStore.remove(key: Self.recordsKey)
    }

    private func begin(_ one: Record, _ stage: Stage, note: String? = nil) {
        active[one.taskId] = one.id
        runs[one.taskId] = Run(place: one.place, from: one.from, stage: stage, cancelNote: note)
    }

    private func accepted(_ one: Record, _ job: TransferJob, note: String? = nil) {
        var one = one
        one.transferId = job.transferId
        one.switchId = job.switchId
        one.sent = true
        save(one)
        begin(one, .moving, note: note)
        Task { [one] in await follow(one, job) }
    }

    // MARK: - Asked for while the Mac is away

    /// The Mac was not there to take it, so nothing began.
    nonisolated static func keeps(after error: Error) -> Bool { (error as? APIError)?.isLeaderUnreachableForNow == true }

    /// The request never left the phone. A lost answer is not this: that move may have been made, and a second one
    /// would start another new session.
    nonisolated static func neverSent(_ error: Error) -> Bool {
        guard case .network(let underlying) = error as? APIError else { return false }
        return [NSURLErrorNotConnectedToInternet, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost,
                NSURLErrorDNSLookupFailed, NSURLErrorSecureConnectionFailed].contains((underlying as NSError).code)
    }

    private func wait(_ one: Record) {
        begin(one, .waitingForMac)
        Task { await send(one) }
    }

    private func send(_ kept: Record) async {
        var one = kept
        let asked = pairing
        defer { withdrawn.remove(one.id) }
        while active[one.taskId] == one.id {
            if Date().timeIntervalSince(one.askedAt) > Self.keptFor { return settle(one, .failed(Self.expired)) }
            one.sent = true
            save(one)
            do {
                let job = try await api.transferTask(taskId: one.taskId, body: one.body)
                guard pairing == asked else { return }
                if active[one.taskId] == one.id { return accepted(one, job) }
                // He cancelled while it was on its way. Another move he asked for instead is the server's to join.
                guard withdrawn.contains(one.id) else { return }
                if (try? await api.cancelTransfer(taskId: one.taskId)) == true { return }
                if pairing == asked, active[one.taskId] == nil { accepted(one, job, note: "Too late to cancel.") }
                return
            } catch {
                guard active[one.taskId] == one.id else { return }
                if Self.keeps(after: error) || Self.neverSent(error) {
                    one.sent = false
                    save(one)
                    try? await Task.sleep(for: .seconds(20))
                } else if Self.answerLost(error) {
                    return lookFor(one)
                } else {
                    return settle(one, .failed(Self.readAgain(after: error) ? Self.unknownEnd : Self.why(error)))
                }
            }
        }
    }

    // MARK: - The answer was lost

    /// How long one that left no trace is asked for again: later, the task may have gone on without it.
    nonisolated static let askedAgainFor: TimeInterval = 300
    /// The records `look` is finding out about.
    private var looking: Set<String> = []

    /// Sent, and nothing readable came back: the move may have been made. A refusal is an answer.
    nonisolated static func answerLost(_ error: Error) -> Bool {
        if neverSent(error) { return false }
        switch error as? APIError {
        case .network, .cancelled, .badResponse: return true
        case .server(let status, let code, _, _, _): return code == "http_error" && (502...504).contains(status)
        case nil: return true
        default: return false
        }
    }

    private func isFresh(_ one: Record) -> Bool { Date().timeIntervalSince(one.askedAt) < Self.askedAgainFor }

    private func lookFor(_ asked: Record) {
        var one = asked
        one.sent = true
        save(one)
        looking.insert(one.id)
        begin(one, .moving)
        Task { [one] in
            await look(one)
            looking.remove(one.id)
            withdrawn.remove(one.id)
        }
    }

    /// The task's own record names the move that left this session. With none there, the Mac never began one: it is
    /// asked for again (a move that still prepares is joined, never made twice).
    private func look(_ asked: Record) async {
        var one = asked
        var failures = 0
        while active[one.taskId] == one.id {
            do {
                let now = try await api.taskSwitch(taskId: one.taskId)
                guard active[one.taskId] == one.id else { return }
                if let mine = now.move(from: one.from, to: one.body.host, askedAt: one.askedAt) {
                    one.switchId = mine.id
                    save(one)
                    if withdrawn.contains(one.id), (try? await api.cancelTransfer(taskId: one.taskId)) == true { return forget(one) }
                    return await follow(one, nil)
                }
                if withdrawn.contains(one.id) { return forget(one) }
                guard now.stillOn(one.from), isFresh(one) else {
                    return settle(one, .failed(Self.unknownEnd))
                }
                let job = try await api.transferTask(taskId: one.taskId, body: one.body)
                guard active[one.taskId] == one.id else { return }
                return accepted(one, job)
            } catch {
                guard active[one.taskId] == one.id else { return }
                guard Self.readAgain(after: error) else { return settle(one, .failed(Self.why(error))) }
                guard isFresh(one) else { return settle(one, .failed(Self.unknownEnd)) }
                failures += 1
                try? await Task.sleep(for: .seconds(min(15, 2 * failures)))
            }
        }
    }

    // MARK: - Following

    /// What the job's answer says about the end: nil while it goes on.
    nonisolated static func stage(job: TransferJob) -> Stage? {
        switch job.state {
        case "done":
            if job.switchState == "pending" || job.switchState == "switching" { return nil }
            return job.sessionId.map { .landed(sessionId: $0) } ?? .failed(unknownEnd)
        case "unconfirmed": return .failed(job.error ?? unknownEnd)
        default: return nil
        }
    }

    nonisolated static func stage(of now: TaskSwitchAnswer.Switch) -> Stage {
        switch now.state {
        case "pending": return .waitingForTurn
        case "failed": return .failed(now.error ?? unknownEnd)
        case "done": return now.session_id.map { .landed(sessionId: $0) } ?? .failed(unknownEnd)
        default: return now.step == "writing_summary" ? .writingSummary : .moving
        }
    }

    /// The link, the companion or a restart, not an answer about the move: it is read again.
    nonisolated static func readAgain(after error: Error) -> Bool {
        guard let error = error as? APIError else { return true }
        if error.isLeaderUnreachable { return true }
        switch error {
        case .network, .cancelled, .rateLimited, .badResponse: return true
        case .server(let status, let code, _, _, _): return code == "http_error" && (502...504).contains(status)
        case .notConfigured, .unauthorized: return false
        }
    }

    /// The job says how the move ended. The task's own record gives the words on the way, and the end of a move the
    /// job handed over (it waits for the turn) or that the server no longer holds a job for.
    private func follow(_ asked: Record, _ first: TransferJob?) async {
        var one = asked
        var job = first
        // Found by the task's own record (`look`): there is no job to ask.
        var jobOver = first == nil && asked.transferId == nil
        var failures = 0
        /// How often the server knew no such job. A companion says so too while the Mac is away, so once is no end.
        var missing = 0
        while active[one.taskId] == one.id {
            do {
                if let job {
                    if let there = Self.elsewhere(job, asked: one.body) {
                        one.place = there
                        if active[one.taskId] == one.id { runs[one.taskId]?.place = there }
                    }
                    if let end = Self.stage(job: job) { return settle(one, end) }
                    if let id = job.switchId, id != one.switchId {
                        one.switchId = id
                        if active[one.taskId] == one.id { save(one) }
                    }
                    jobOver = job.state == "done"
                }
                let now = try await api.taskSwitch(taskId: one.taskId).engineSwitch
                if jobOver {
                    // Another move took its place, or it was taken back on another device.
                    guard let now, now.id == one.switchId, !now.takenBack else { return forget(one) }
                    let stage = Self.stage(of: now)
                    if stage.ended { return settle(one, stage) }
                    show(one, stage)
                } else if let now, now.goes(to: one.body.host), now.state == "pending" || now.state == "switching" {
                    // Its id, for when the server restarts before the job could name it.
                    if one.switchId == nil {
                        one.switchId = now.id
                        if active[one.taskId] == one.id { save(one) }
                    }
                    show(one, Self.stage(of: now))
                }
                failures = 0
                try? await Task.sleep(for: .seconds(3))
                if !jobOver, let id = one.transferId {
                    job = try await api.transferJob(id: id)
                    missing = 0
                }
            } catch {
                let code = (error as? APIError)?.code
                if code == "switch_cancelled" { return forget(one) }
                if code == "transfer_not_found" {
                    missing += 1
                    guard missing > 8 else {
                        try? await Task.sleep(for: .seconds(10))
                        continue
                    }
                    // The server restarted, or an hour passed: the task's own record says the rest, by the move's id.
                    guard one.switchId != nil else { return settle(one, .failed(Self.unknownEnd)) }
                    job = nil
                    jobOver = true
                    continue
                }
                guard Self.readAgain(after: error) else { return settle(one, .failed(Self.why(error))) }
                failures += 1
                try? await Task.sleep(for: .seconds(min(15, 2 * failures)))
            }
        }
    }

    /// Where it went when that is not where he asked: the server joins a second transfer to the one under way.
    nonisolated static func elsewhere(_ job: TransferJob, asked: TransferBody) -> String? {
        guard let target = job.target else { return nil }
        var host: String?
        if let to = target.host, to != asked.host { host = to == "__local__" ? "Mac" : to }
        guard let engine = target.engine, let askedEngine = asked.engine, engine != askedEngine else { return host }
        return host.map { "\(engine) on \($0)" } ?? engine
    }

    /// Why the server would not move it, in words that say what to do. Its own sentence, when it has one.
    nonisolated static func why(_ error: Error) -> String {
        if neverSent(error) { return "Walnut could not be reached, so nothing was moved. Try again when this phone is online." }
        guard let error = error as? APIError else { return error.localizedDescription }
        if error.isLeaderUnreachableForNow { return BridgeOfflineCopy.message(error) }
        if error.isLeaderUnreachable { return "Your Mac is not connected now, so nothing was moved. Try again once it is on." }
        if case .server(let status, "http_error", _, _, _) = error, status >= 500 {
            return "Walnut could not start this move, so the task stays where it is. Try again in a minute."
        }
        return error.localizedDescription
    }

    private func show(_ one: Record, _ stage: Stage) {
        guard active[one.taskId] == one.id, runs[one.taskId]?.stage != stage else { return }
        runs[one.taskId]?.stage = stage
    }

    /// On disk until he saw it: the new session opened, or the alert closed.
    private func settle(_ one: Record, _ stage: Stage) {
        guard active[one.taskId] == one.id else { return }
        AppLog.info("transfer", "task transfer ended", ["taskId": one.taskId, "ended": String(describing: stage)])
        show(one, stage)
        active[one.taskId] = nil
        if case .failed(let why) = stage {
            var one = one
            one.failed = why
            save(one)
        }
    }

    /// Refused once its sheet was closed: the page says why, as for a move that failed on its way.
    func refused(taskId: String, place: String?, why: String) {
        guard runs[taskId] == nil else { return }
        runs[taskId] = Run(place: place, stage: .failed(why))
    }

    private func forget(_ one: Record) {
        if active[one.taskId] == one.id { clear(taskId: one.taskId) }
    }
}

/// The host a task with no session starts on, as its own record says, for the two pages that start one: each
/// would else offer the last folder used, on another host.
enum TaskStartHosts {
    private static let hosts = OSAllocatedUnfairLock(initialState: [String: TaskDetail.StartHost]())

    static func note(_ task: TaskDetail) {
        var chosen = task.startHost
        // The move writes the folder it set up there on the task itself.
        if chosen != nil, chosen?.cwd == nil, task.cwdPlace?.host == chosen?.host { chosen?.cwd = task.cwd }
        hosts.withLock { [chosen] in $0[task.id] = chosen }
    }

    /// The host, and the folder there: its own, else the last one used there ("" is the Mac in the start pages'
    /// lists). Nil: none was chosen, or that host is not offered.
    static func place(_ taskId: String?, in options: SessionLaunchOptions) -> (host: String, cwd: String)? {
        guard let taskId, let chosen = hosts.withLock({ $0[taskId] }) else { return nil }
        let alias = chosen.host == "__local__" ? "" : chosen.host
        guard options.hosts.contains(where: { $0.alias == alias }) else { return nil }
        return (alias, chosen.cwd ?? options.dirs.first { $0.host == alias }?.cwd ?? "")
    }
}
