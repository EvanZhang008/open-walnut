import Foundation
import Observation

/// Voice mode in the session of Main (the `voice_central` experiment): the one session that knows
/// every task and is woken when one is done, so it also answers people who are not here.
///
///   a turn answers what was said here ──▶ read, as in any session
///   a turn brings a task's report     ──▶ read with Walnut in front, else kept: "2 reports. Tap to read."
///   any other turn                    ──▶ only shown
///
/// The page's rows and live words reach the engine (`observe`) through here, which leaves out what is not
/// read. So every rule of reading (talk over it, earphones out, read again) holds for what is left.
///
/// A report may be private, and someone may be near when the phone is taken out again: with Walnut left, the
/// phone locked or the network gone, the one being read stops, and nothing kept is read without a tap.
@Observable
@MainActor
final class VoiceCentral {
    typealias Report = VoiceTurnRows.Report

    static let experiment = "voice_central"
    /// The Chat page's voice key opens Main's session: for Walnut's own agent, not for another one the page
    /// talks to, and only with the hands-free voice mode.
    static func opens(for agent: String, isOn: ((String) -> Bool)? = nil) -> Bool {
        let isOn = isOn ?? { ServerClientSettings.shared.isOn($0) }
        return agent == ChatStore.mainAgentID && isOn(experiment) && isOn(VoiceModeController.handsFreeExperiment)
    }

    /// Came while nobody was there: read with a tap.
    fileprivate(set) var kept: [Report] = []
    /// Their words wait behind something the session does for someone else.
    fileprivate(set) var isQueued = false

    /// Read once nobody talks and no answer is due.
    @ObservationIgnored fileprivate var waiting: [Report] = []
    @ObservationIgnored fileprivate var reading: (id: String, reports: [Report])?
    /// Reports dealt with, by id.
    @ObservationIgnored fileprivate var known: Set<String> = []
    /// Reports whose turn was seen from its start with Walnut in front, and all along.
    @ObservationIgnored fileprivate var seen: Set<String> = []
    /// Those turns, oldest first, until their rows land: a row that names no message is the oldest one's.
    @ObservationIgnored fileprivate var expected: [Set<String>] = []
    /// Reports whose turn ran while Walnut was left or offline for a moment, its start included.
    @ObservationIgnored fileprivate var missed: Set<String> = []
    /// The report being read as it is written.
    @ObservationIgnored fileprivate var live: Set<String> = []
    /// Its reading, which may go on after the turn's end: the speaker's id for it, and the messages that brought it.
    @ObservationIgnored fileprivate var liveReading: (id: String, ids: Set<String>)?
    @ObservationIgnored fileprivate var page: VoicePage?
    /// The reports read that way.
    @ObservationIgnored fileprivate var readLive: Set<String> = []
    @ObservationIgnored fileprivate var turnIDs: Set<String> = []
    /// The turn ends the engine was told.
    @ObservationIgnored fileprivate var endsTold: Int?
    /// The session writes, for anyone.
    @ObservationIgnored fileprivate var works = false
    @ObservationIgnored fileprivate var linkFollow: UUID?
    /// Reports from before voice mode came on are no news.
    @ObservationIgnored let since: Date

    /// The session on the page, and what follows Main to another (VoiceCentralFollow.swift).
    @ObservationIgnored var session = ""
    @ObservationIgnored let current: () async -> String?
    @ObservationIgnored let deliver: (_ session: String, _ words: String, _ id: String) async -> SessionSendReceipt?
    @ObservationIgnored weak var voice: VoiceModeController?
    @ObservationIgnored var looking: Task<String?, Never>?
    @ObservationIgnored var posting: (words: String, id: String)?
    @ObservationIgnored var sentElsewhere: [String] = []
    /// Main's new session, seen while something was going on here: the page goes there once it is quiet.
    @ObservationIgnored var followsTo: String?
    /// Set once this voice mode ended for another session: the page opens it.
    var movedTo: Moved?
    /// Messages sent here before the page was: they are theirs too.
    let sentBefore: [String]

    /// `after`: the voice mode this one goes on from; what it had not read is kept.
    init(since: Date = Date(), current: @escaping () async -> String? = { nil },
         deliver: @escaping (String, String, String) async -> SessionSendReceipt? = VoiceCentral.postVoice, after: VoiceCentral? = nil) {
        self.since = since
        self.current = current
        self.deliver = deliver
        kept = after.map { $0.kept } ?? []
        sentBefore = after?.movedTo?.sent ?? []
    }

    fileprivate func keepWaiting() {
        guard !waiting.isEmpty else { return }
        kept += waiting
        waiting = []
    }

    static func keyTitle(_ count: Int) -> String { count == 1 ? "1 report. Tap to read." : "\(count) reports. Tap to read." }
    static let queuedLine = "Sent. The CEO is busy, yours is queued."

    /// Said at once when their words went out and Main is in the middle of something.
    static func gotIt(for words: String) -> (line: String, language: String) {
        let language = SpokenText.language(of: words)
        return SpokenText.isChinese(language) ? ("\u{6536}\u{5230}\u{3002}", language) : ("Got it.", "en-US")
    }

    /// Several reports are one reading: how many, then what each says.
    static func spoken(_ reports: [Report]) -> SpokenText.Prepared? {
        let hidden = ServerClientSettings.shared.listHidden
        let parts = reports.compactMap { SpokenText.prepare(TimelineTurnMarker.strip($0.row.text, listHidden: hidden)) }
        guard let first = parts.first else { return nil }
        guard parts.count > 1 else { return first }
        let count = SpokenText.isChinese(first.language) ? "\(parts.count) \u{4EF6}\u{56DE}\u{62A5}\u{3002}" : "\(parts.count) reports."
        return .init(text: ([count] + parts.map(\.text)).joined(separator: "\n"), language: first.language,
                     truncated: parts.contains(where: \.truncated))
    }
}

/// What a session page shows voice mode: its rows, the turn being written, and what its turns are for.
struct VoicePage {
    var rows: [ChatMessage]
    var streaming: Bool
    var turnRowsPending = false
    var liveText = ""
    var liveTextTruncated = false
    var turnEnds: Int?
    var turns = VoiceTurns()
}

extension VoiceModeController {
    /// The page moved.
    func show(_ page: VoicePage) {
        guard let central else {
            observe(rows: page.rows, streaming: page.streaming, turnRowsPending: page.turnRowsPending,
                    liveText: page.liveText, liveTextTruncated: page.liveTextTruncated, turnEnds: page.turnEnds)
            return
        }
        let purpose = page.streaming ? page.turns.purpose : nil
        central.page = page
        central.works = page.streaming
        central.turnIDs = page.streaming ? page.turns.ids : []
        noteReportTurn(page, central: central)
        let told = VoiceTurnRows(page.rows, turns: page.turns, readLive: central.readLive)
        if let newest = page.turns.newest {
            if central.isQueued, page.turns.taken.contains(newest) || page.rows.contains(where: { $0.walnutMessageId == newest }) {
                central.isQueued = false
            }
            if awaitingAnswer, sendsOut == 0, told.unanswered.contains(newest), purpose != .answer { awaitNoMore() }
        }
        let readsReport = purpose == .report && !central.live.isDisjoint(with: page.turns.ids)
        let reads = purpose == .answer || readsReport
        // What a turn said that nobody can tell from its live words is in its rows: it ends for the engine with them.
        let isOwed = page.turns.endedUnknown && page.turnRowsPending && !page.streaming
        if !isOwed || central.endsTold == nil { central.endsTold = page.turnEnds }
        observe(rows: told.answers, streaming: reads, turnRowsPending: page.turnRowsPending,
                liveText: reads ? page.turns.words(of: page.liveText) ?? "" : "",
                liveTextTruncated: reads && page.liveTextTruncated, turnEnds: central.endsTold)
        // Begun, or cut by them: it is not said again.
        if !central.live.isEmpty, let turn = streamTurn, turn.read || turn.cut {
            central.known.formUnion(central.live)
            central.readLive.formUnion(central.live)
            central.liveReading = (turn.id, central.live)
        }
        // Its rows are not read again: they are the engine's (`readLive`).
        if !readsReport { central.live = [] }
        sort(told.reports, page: page, central: central)
        sayReports()
    }

    /// A turn that brings a report runs: read as it is written when nothing else is going on.
    private func noteReportTurn(_ page: VoicePage, central: VoiceCentral) {
        // The page lost its stream in the middle of the report, or what the turn is for.
        if !central.live.isEmpty, !page.streaming || page.turns.purpose == nil, let ends = page.turnEnds, ends == streamTurn?.endsAtStart { reportsStayUnread() }
        guard page.streaming, page.turns.purpose == .report else { return }
        let ids = page.turns.ids
        if !central.expected.contains(ids) { central.expected.append(ids) }
        guard isAppActive(), link.path?.isUp != false, ids.isDisjoint(with: central.missed.union(page.turns.late)) else {
            central.missed.formUnion(ids)
            return
        }
        let isNew = central.seen.isDisjoint(with: ids)
        central.seen.formUnion(ids)
        if !central.live.isEmpty {
            // They spoke, and their words are out: the rest of it is not awaited.
            if awaitingAnswer { stopLiveReport(central) }
        } else if isNew, mayReadReports, central.waiting.isEmpty, central.known.isDisjoint(with: ids) {
            central.live = ids
        }
    }

    private func stopLiveReport(_ central: VoiceCentral) {
        central.live = []
        streamTurn?.stopped = true
        streamTurn?.over = true
        streamTurn?.done = true
    }

    /// Reports whose turn is over: one that came in front waits its turn, one that did not waits for a tap.
    private func sort(_ reports: [VoiceCentral.Report], page: VoicePage, central: VoiceCentral) {
        for report in reports where !Self.isProvisional(report.row) {
            guard !central.known.contains(report.id) else {
                if report.isNamed { central.expected.removeAll { $0.contains(report.id) } }
                continue
            }
            let isOver = report.isPast || !page.streaming && !page.turnRowsPending
                || page.streaming && report.isNamed && !page.turns.ids.isEmpty && !page.turns.ids.contains(report.id)
            guard isOver, !central.live.contains(report.id) else { continue }
            central.known.insert(report.id)
            let isNew = WalnutTask.parseISO(report.row.createdAt).map { $0 > central.since } == true
            var ids: Set<String> = [report.id]
            if let at = central.expected.firstIndex(where: { $0.contains(report.id) || !report.isNamed && isNew }) {
                ids.formUnion(central.expected.remove(at: at))
                // Read as it was written.
                if report.isNamed == false, !ids.isDisjoint(with: central.readLive) { continue }
            }
            let isMissed = !ids.isDisjoint(with: central.missed.union(page.turns.late))
            if !ids.isDisjoint(with: central.seen), !isMissed, isAppActive() {
                central.waiting.append(report)
            } else if isNew || !ids.isDisjoint(with: central.seen) || isMissed {
                central.kept.append(report)
            }
        }
    }

    /// Nobody talks, nothing is read, and no answer is on its way.
    private var mayReadReports: Bool {
        handsFree && !isClosed && isAppActive() && !pausedForAway && !notAloud && !retrying && !takeOpens && heldAnswer == nil
            && !speaker.isSpeaking && !speakingSoon && !answerIsDue && !saysBeside && besideWaits == nil && sendsOut == 0
            && recorder.state != .transcribing && (recorder.state != .recording || !takeMayHoldWords)
    }

    /// Read what waited for a quiet moment, several as one (`resumeIfQuiet` asks each time one may have come).
    func sayReports() {
        guard let central else { return }
        if !speaker.isSpeaking, !speakingSoon, heldAnswer == nil {
            central.reading = nil
            if central.live.isEmpty { central.liveReading = nil }
        }
        guard !central.waiting.isEmpty, central.live.isEmpty, mayReadReports else { return }
        let reports = central.waiting
        central.waiting = []
        read(reports, central: central)
    }

    private func read(_ reports: [VoiceCentral.Report], central: VoiceCentral) {
        guard let prepared = VoiceCentral.spoken(reports) else { return }
        if recorder.state == .recording { yieldTake(reason: "gave way to a report") }
        AppLog.info("voice-mode", "reading task reports", ["count": String(reports.count)])
        let id = "reports-\(UUID().uuidString)"
        central.reading = (id, reports)
        speakingSoon = true
        stoppedReading = nil
        dropHeldCut()
        for report in reports {
            if let said = VoiceCentral.spoken([report]) { ReadAloudRows.shared.note(said.text, in: scope) }
        }
        Task {
            // Left, or the earphones went, before its first word.
            if central.reading?.id == id {
                if isAppActive(), !notAloud, !isClosed {
                    await speaker.speak(prepared.text, language: prepared.language, id: id)
                }
                // Also when they went as it began.
                if central.reading?.id == id, !speaker.isSpeaking || speaker.reading?.id != id, !isAppActive() || notAloud || isClosed {
                    central.reading = nil
                    central.kept += reports
                }
            }
            followSpeaking()
        }
    }

    /// Walnut is left, the phone locked, or the network went: a report being read stops, and what was not
    /// read to its end waits for a tap. Answers go on (`goesOnAway`).
    func reportsStayUnread() {
        guard let central else { return }
        central.missed.formUnion(central.turnIDs)
        var stops = false
        let isHeld = central.liveReading.map { heldAnswer?.reading.id == $0.id } ?? false
        let isRead = central.liveReading.map { of in
            speaker.isSpeaking && speaker.reading?.id == of.id || speakingSoon && streamTurn?.id == of.id
        } ?? false
        if !central.live.isEmpty || isHeld || isRead {
            // Its row may not be in yet: `sort` keeps it when it lands.
            let ids = central.live.union(central.liveReading?.ids ?? [])
            central.known.subtract(ids)
            central.readLive.subtract(ids)
            central.missed.formUnion(ids)
            // A newer turn may be the engine's by now.
            if !central.live.isEmpty || streamTurn?.id == central.liveReading?.id { stopLiveReport(central) }
            central.liveReading = nil
            stops = isRead
            if isHeld { heldAnswer = nil }
            if let page = central.page {
                sort(VoiceTurnRows(page.rows, turns: page.turns).reports, page: page, central: central)
            }
        }
        central.keepWaiting()
        if let reading = central.reading, heldAnswer?.reading.id == reading.id || speakingSoon || speaker.isSpeaking && speaker.reading?.id == reading.id {
            central.kept += reading.reports
            central.reading = nil
            if heldAnswer?.reading.id == reading.id { heldAnswer = nil }
            stops = stops || speaker.reading?.id == reading.id
        }
        guard stops, speaker.isSpeaking || speakingSoon else { return }
        AppLog.info("voice-mode", "a report stopped, kept for later", [:])
        enqueueChain?.cancel()
        speakingFollow?.cancel()
        speakingSoon = false
        calledOff += 1
        speaker.stop(handoff: true)
        followSpeaking()
    }

    /// The earphones left in the middle of reports read whole: nothing of Main's answers waits, they do, under
    /// their key.
    func reportsWait(insteadOf reading: VoiceReading?) -> Bool {
        guard let central, let now = central.reading, reading?.id == now.id else { return false }
        central.reading = nil
        central.kept = now.reports + central.kept
        dropHeldCut()
        return true
    }

    /// The key over the microphone, or nil: nothing is kept, or they talk, or something is being read.
    var reportsKey: String? {
        guard let central, !central.kept.isEmpty, phase != .speaking, phase != .transcribing, !takeHeardSpeech else { return nil }
        return VoiceCentral.keyTitle(central.kept.count)
    }

    /// It was tapped: what is kept is read, and it listens again after.
    func readReports() async {
        guard let central, !central.kept.isEmpty, !isClosed, !speaker.isSpeaking, !takeOpens, recorder.state != .transcribing else { return }
        // They talk: their words come first.
        if recorder.state == .recording, detector.hasSpeech { return }
        takeFromTap = false
        let reports = central.kept + central.waiting
        central.kept = []
        central.waiting = []
        // It asks for the voice, also with the earphones out: an answer that waited for it comes first.
        if notAloud { await readAloud(why: "reports") }
        guard !speaker.isSpeaking, !speakingSoon, !takeOpens else {
            central.waiting = reports
            return
        }
        read(reports, central: central)
    }

    // MARK: - Their words wait behind something else

    /// Main also works for others, which is nothing they wait for.
    var worksForThem: Bool { central == nil || awaitingAnswer }

    /// The session is in the middle of something, and not of an answer they hear.
    var isBusyElsewhere: Bool {
        guard let central, central.works else { return false }
        if !central.live.isEmpty { return true }
        return streamTurn.map { $0.over || !($0.read || $0.cut) } ?? true
    }

    /// Their words are in, and wait: said at once, so nobody wonders whether they were heard.
    func sayGotIt(_ words: String) {
        guard let central else { return }
        central.isQueued = true
        guard isPresent, !isClosed, !notAloud, !takeOpens, !speaker.isSpeaking, !speakingSoon, recorder.state == .idle else { return }
        let (line, language) = VoiceCentral.gotIt(for: words)
        speakingSoon = true
        Task {
            await say(line, language: language, id: "\(Self.gotItPrefix)\(UUID().uuidString)")
            followSpeaking()
        }
    }

    static let gotItPrefix = "walnut-got-it-"

    /// Voice mode comes on in Main's session.
    func beginCentral(_ central: VoiceCentral) {
        self.central = central
        central.voice = self
        central.linkFollow = link.follow { [weak self] path, _ in
            if !path.isUp { self?.reportsStayUnread() }
        }
    }

    func endCentral() {
        if let follow = central?.linkFollow { link.unfollow(follow) }
        central?.linkFollow = nil
    }
}
