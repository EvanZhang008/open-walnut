import Foundation

/// Hands-free voice mode reads an answer while the session writes it, and tells the
/// session where the person stopped listening.
///
///   turn starts ──▶ each finished sentence is queued on the speaker (`VoiceReadQueue`)
///        │                         │ the person cuts it short (tap, Stop, talking, close)
///        ▼                         ▼
///   turn ends ──▶ the rest     nothing more of this turn; the words heard go to
///                 is queued    the server (`reportCut`), for the session's next message
///
/// A tap with nothing said after it cuts less, as on the web (web/src/voice/conversation-machine.ts
/// `cut`): only the part being read. A part is the words between two tool calls, one row of the chat; the
/// parts after it are read, written already or not, and the server is told only once the person says
/// something.
///
/// The turn's words are one text, `earlier` and `seen`, and every place in it (what was handed to the voice,
/// where a part ends) is a count of its spoken letters.
///
/// One `StreamTurn` holds a turn's state. A turn ends when the page counts a turn end
/// (`SessionConversationStore.turnEnds`), never on the streaming flag alone: the page
/// clears that flag when Walnut goes to the background or the stream reconnects, and
/// the turn goes on. When the turn ended while the page was away (no end was counted),
/// its rows landing say so (`finishStreamTurnFromRows`).
///
/// The rules of reading a finished answer still hold: nothing over a take the person is
/// talking into (that turn is held for Replay), nothing new while Walnut is away (the
/// text waits, and is read on return), and a turn's rows are not read a second time when
/// they land (`streamTurnClaims`): the answer rows after the turn began whose words the
/// turn showed.
struct StreamTurn {
    /// The speaker's id for this turn's reading; another after a cut, as the speaker says no more of one it stopped.
    var id: String
    var queue: VoiceReadQueue
    /// The page's count of turn ends when this turn began; nil when the page gives none
    /// (then the streaming flag ends it).
    let endsAtStart: Int?
    /// The newest row when it began: its rows come after it.
    let anchorRowID: String?
    /// The turn's text as it was written: the live text, before it what the page moved from there into
    /// rows, and the text its end was read from.
    var seen = ""
    var earlier = ""
    var finalText: String?
    /// Where each part that is over ends.
    var partEnds: [Int] = []
    /// Where this reading (`id`) began.
    var readFrom = 0
    /// The newest part noted as read aloud, by its start (`ReadAloudRows`).
    var notedFrom = -1
    /// Some of it was read.
    var read = false
    /// Not read as it is written (the person was talking when it began): its answer is
    /// read whole when it lands, or held for Replay.
    var held = false
    /// Held for a take: read after all if that turns out to hold no words.
    var heldForTake = false
    /// Nothing more of it is read: the person cut it short, or the text lost its head.
    var stopped = false
    /// The person cut it short.
    var cut = false
    /// Where the voice was when a tap stopped it, with nothing said since and no later part read yet:
    /// `stopped` until the part it was in is over. Their words, or a stop, end the whole turn.
    var cutAt: Int?
    /// The turn is over.
    var over = false
    /// The person sent words while it was written: what the page writes below them, or a
    /// new turn, is the answer to them (`goesOn`).
    var endedBySend = false
    /// The words of the page (or widget) it ended with, read after what it said before.
    var page: String?
    /// Its end was read (or there was nothing more to read).
    var done = false
}

extension StreamTurn {
    mutating func endPart(at end: Int) {
        guard end > 0, !partEnds.contains(end) else { return }
        partEnds = (partEnds + [end]).sorted()
    }

    /// The turn is read from `place` on, as a new reading.
    @MainActor
    mutating func readAgain(from place: Int) {
        id = "turn-\(UUID().uuidString)"
        readFrom = place
        let shown = VoiceModeController.joined(earlier, TimelineTurnMarker.strip(seen, listHidden: ServerClientSettings.shared.listHidden))
        queue = VoiceReadQueue(after: place, in: shown, language: queue.language)
    }
}

extension VoiceModeController {
    /// The page moved (`observe`): start, go on with, or end the turn being written.
    func observeStream(wasStreaming: Bool) {
        let skipShown = midTurnAtStart
        midTurnAtStart = false
        // Reading as it is written is hands-free's (the voice_conversation experiment).
        guard handsFree else { return }
        if latestStreaming {
            if let turn = streamTurn, goesOn(turn) {
                streamTurn?.over = false
                streamTurn?.done = false
            } else {
                beginStreamTurn(skippingShown: skipShown)
            }
            noteSeen(latestLiveText)
            readStream(final: false)
        } else if let turn = streamTurn, !turn.over, turnIsOver(turn, wasStreaming: wasStreaming) {
            noteSeen(latestLiveText, whole: true)
            streamTurn?.over = true
            readStream(final: true)
        }
    }

    /// Streaming again is the same turn: written on after a pause or a reconnect (no turn
    /// end counted), or after the page took it as over from rows that were its own.
    private func goesOn(_ turn: StreamTurn) -> Bool {
        if turn.endedBySend {
            // Words sent while it was written. Text that goes on from what it showed is
            // still that turn (cut, so not read); text the page starts below the sent
            // words (or a new turn) is the answer to them.
            guard latestLiveText.hasPrefix(turn.seen.prefix(64)) else { return false }
            guard let start = turn.endsAtStart, let now = latestTurnEnds else { return true }
            return now == start
        }
        guard let start = turn.endsAtStart, let now = latestTurnEnds else { return !turn.over }
        guard now == start else { return false }
        if !turn.done { return true }
        // Taken as over while away: the same turn only if its text opens the same way.
        let live = VoiceReadQueue.spokenLetters(TimelineTurnMarker.stripLive(latestLiveText, listHidden: ServerClientSettings.shared.listHidden))
        let before = VoiceReadQueue.spokenLetters(turn.seen)
        return !live.isEmpty && live.prefix(24).elementsEqual(before.prefix(24))
    }

    private func turnIsOver(_ turn: StreamTurn, wasStreaming: Bool) -> Bool {
        guard let start = turn.endsAtStart, let now = latestTurnEnds else { return wasStreaming }
        return now > start
    }

    /// A turn started writing.
    func beginStreamTurn(skippingShown: Bool) {
        // The rest of the one before waits for Read aloud, or for a call's end: this one may have nothing to read.
        if notAloud || wasTaken, var left = streamTurn, left.heldForTake, left.read {
            left.over = true
            leftTurn = left
        }
        // Voice mode came on while this turn ran: what it had shown is not read.
        let shown = skippingShown ? TimelineTurnMarker.stripLive(latestLiveText, listHidden: ServerClientSettings.shared.listHidden) : ""
        var turn = StreamTurn(
            id: "turn-\(UUID().uuidString)", queue: VoiceReadQueue(skipping: shown),
            endsAtStart: latestTurnEnds, anchorRowID: latestRows.last?.id
        )
        turn.readFrom = turn.queue.spokenCount
        streamTurn = turn
    }

    /// Keep what the turn shows. A live text that starts over (the page moved the part it showed into a row,
    /// as a tool call began) goes on after the one before it. `whole`: `live` grows no more.
    func noteSeen(_ live: String, whole: Bool = false) {
        guard var turn = streamTurn, !live.isEmpty else { return }
        let before = turn.seen
        if !before.isEmpty, !live.hasPrefix(before.prefix(64)) {
            let hidden = ServerClientSettings.shared.listHidden
            let opening = { (text: String) in Array(VoiceReadQueue.spokenLetters(text).prefix(32)) }
            let now = opening(TimelineTurnMarker.stripLive(live, listHidden: hidden))
            let old = TimelineTurnMarker.strip(before, listHidden: hidden)
            if opening(old) == now {
                // The same words written again: the queue finds its place.
            } else if !turn.earlier.isEmpty, opening(turn.earlier) == now {
                turn.earlier = ""
            } else {
                var kept = before.range(of: String(live.prefix(64)))
                if kept != nil, now.count < 32 {
                    // "The" is in every part: wait for more of it.
                    guard whole else { return }
                    if !before.hasSuffix(live) { kept = nil }
                }
                // With its end still there, only the rows before it left the live text.
                let moved = kept.map { TimelineTurnMarker.strip(String(before[..<$0.lowerBound]), listHidden: hidden) } ?? old
                // What was on screen only (below `---`) is no part of what is read.
                turn.earlier = Self.joined(turn.earlier, SpokenText.splitAtRule(moved).head)
                if kept == nil {
                    let end = VoiceReadQueue.spokenLetters(turn.earlier).count
                    turn.endPart(at: end)
                    // The part before said all it may: this one is read from its start.
                    if turn.queue.ended { turn.queue = VoiceReadQueue(after: end, in: turn.earlier, language: turn.queue.language) }
                }
            }
        }
        // Its first words, or after a tool call (the session may just have changed the speed).
        if before.isEmpty || !live.hasPrefix(before.prefix(64)) { VoiceSpeed.learn(fresh: !before.isEmpty) }
        turn.seen = live
        streamTurn = turn
        readPastTheCut()
    }

    /// A tool call ended the words the page showed: `live`, the live text up to it. Observed before.
    func partClosed(_ live: String) {
        guard handsFree, let showing = streamTurn, !showing.over else { return }
        if !showing.seen.hasPrefix(live) { noteSeen(live, whole: true) }
        guard var turn = streamTurn else { return }
        let closed = Self.joined(turn.earlier, TimelineTurnMarker.strip(live, listHidden: ServerClientSettings.shared.listHidden))
        turn.endPart(at: VoiceReadQueue.spokenLetters(closed).count)
        streamTurn = turn
        // The next one may be written already (a snapshot).
        if readPastTheCut() { evaluate(now: Date()) }
    }

    static func joined(_ a: String, _ b: String) -> String {
        [a, b].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// Where the voice is in the turn: nothing of a reading that has not begun to sound was heard.
    func place(of reading: VoiceReading?, in turn: StreamTurn) -> Int {
        guard let reading, reading.id == turn.id else { return turn.readFrom }
        return turn.readFrom + VoiceReadQueue.letters([reading.heard]).count
    }

    /// The part a tap stopped is over: the turn is read again from its end on.
    @discardableResult
    private func readPastTheCut() -> Bool {
        guard var turn = streamTurn, let at = turn.cutAt, turn.stopped, !turn.endedBySend,
              let next = turn.partEnds.first(where: { $0 >= at }) else { return false }
        turn.readAgain(from: next)
        turn.stopped = false
        turn.cut = false
        // A take they paused kept it from being read.
        turn.held = false
        turn.heldForTake = false
        // Begun: its end is read too, and its rows are known when they land.
        turn.read = true
        turn.done = false
        streamTurn = turn
        return true
    }

    /// The letters `from` to `to` go to the voice: the chat keeps the rows they are in on screen, each known
    /// by its opening, also when the voice came on in the middle of it.
    private func noteReadAloud(_ turn: inout StreamTurn, from: Int, to: Int, in text: String) {
        let starts = [0] + turn.partEnds
        let new = starts.indices.filter { starts[$0] > turn.notedFrom && starts[$0] < to && ($0 + 1 == starts.count || starts[$0 + 1] > from) }
        guard let last = new.last else { return }
        let letters = VoiceReadQueue.spokenLetters(text).prefix(to)
        for n in new {
            let end = min(starts[n] + ReadAloudRows.opening, n + 1 < starts.count ? starts[n + 1] : to)
            ReadAloudRows.shared.note(String(letters.prefix(end).dropFirst(starts[n])), in: scope)
        }
        turn.notedFrom = starts[last]
    }

    /// The person's words went out: a turn still being written is over for voice mode.
    func streamTurnSentDuring() {
        guard let turn = streamTurn, !turn.over else { return }
        streamTurn?.endedBySend = true
        streamTurn?.over = true
        streamTurn?.done = true
    }

    /// Queue what is ready of the turn; `final`: the turn ended, so the rest.
    /// `fromRows`: the rows hold the turn (it ended while the page was away).
    func readStream(final: Bool, fromRows: Bool = false) {
        guard var turn = streamTurn, !turn.done else { return }
        let text = turnText(final: final, fromRows: fromRows)
        if final, turn.finalText == nil { turn.finalText = text }
        // Nothing of it was read while it was written (it came all at once, or Walnut
        // was away the whole time): its answer is read whole when it lands, as before.
        guard turn.read || !final else {
            turn.done = true
            streamTurn = turn
            return
        }
        guard !turn.stopped, !turn.held else {
            turn.done = final
            streamTurn = turn
            return
        }
        // The text dropped its head to stay small, mid-turn: where the voice was may be
        // lost. What was read stays read; nothing more of the turn is.
        if latestLiveTruncated, !final {
            if turn.read { turn.stopped = true } else { turn.held = true }
            streamTurn = turn
            return
        }
        // Away, or a take opening: nothing new starts speaking. The text waits; it is
        // read from where the voice was on return (`evaluate`).
        // Nor over the words beside the step.
        guard isPresent, !takeOpens, !saysBeside else {
            streamTurn = turn
            return
        }
        // Its end comes from its rows, and one is clipped: the whole of it first, then `evaluate` reads on.
        if final, fromRows || latestLiveText.isEmpty, let row = answersOfTheTurn().first(where: needsWhole) {
            streamTurn = turn
            fetchWhole(of: row)
            return
        }
        var queue = turn.queue
        var pieces = queue.next(text, final: final)
        if final, let page = pageItEndsWith(turn, fromRows: fromRows) {
            turn.page = page
            pieces.append(.init(text: page, language: SpokenText.language(of: page)))
        }
        // A take nobody spoke into gives way; one with words holds the turn, and so do earphones taken out.
        if !pieces.isEmpty, notAloud || recorder.state == .recording && takeMayHoldWords {
            // What is left of it is kept for Replay.
            turn.held = true
            turn.heldForTake = true
            noteUnderTake(pieces)
            turn.done = final
            streamTurn = turn
            if notAloud { awaitNoMore() }
            return
        }
        if recorder.state == .recording, !pieces.isEmpty { yieldTake(reason: "gave way to an answer") }
        guard recorder.state == .idle else {
            noteUnderTake(pieces)
            streamTurn = turn
            return
        }
        if !pieces.isEmpty {
            turn.read = true
            noteReadAloud(&turn, from: turn.queue.spokenCount, to: queue.spokenCount, in: text)
        }
        turn.queue = queue
        turn.done = final
        streamTurn = turn
        speak(pieces, turn: turn.id, language: queue.language)
    }

    /// Words were said, and its last part is a page or a widget and nothing else: the words in that are the
    /// answer, as when it is all there is (`SpokenText.words`).
    private func pageItEndsWith(_ turn: StreamTurn, fromRows: Bool) -> String? {
        let last = fromRows || latestLiveText.isEmpty ? answersOfTheTurn().last.map(known) : turn.seen
        return last.flatMap(wordsOfAPage)
    }

    /// The words in `raw` when it is a page and nothing else that can be said.
    private func wordsOfAPage(_ raw: String) -> String? {
        let text = TimelineTurnMarker.strip(raw, listHidden: ServerClientSettings.shared.listHidden)
        guard VoiceReadQueue.spokenLetters(text).isEmpty else { return nil }
        return SpokenText.words(of: SpokenText.splitAtRule(text).head)
    }

    private func noteUnderTake(_ pieces: [VoiceReadQueue.Piece]) {
        guard wroteUnderTake == nil else { return }
        let words = pieces.map(\.text).joined(separator: " ")
        if !words.isEmpty { wroteUnderTake = words }
    }

    /// Queue `pieces` on the speaker, after what is queued already.
    private func speak(_ pieces: [VoiceReadQueue.Piece], turn id: String, language: String?) {
        guard !pieces.isEmpty else { return }
        speakingSoon = true
        let previous = enqueueChain
        enqueueChain = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            // Also after a cut or a newer turn: the mic waits on `speakingSoon`.
            defer { self.followSpeaking() }
            for piece in pieces {
                guard !Task.isCancelled, let now = self.streamTurn, now.id == id, !now.stopped, !now.held else { return }
                guard !self.notAloud else {
                    self.streamTurn = self.waiting(now, from: self.speaker.reading)
                    return
                }
                self.stoppedReading = nil
                self.dropHeldCut()
                self.streamTurn?.cutAt = nil
                await self.speaker.enqueue(piece.text, language: language ?? piece.language, id: id)
            }
        }
    }

    /// The turn's text as the screen shows it. While it is written, the live text (a tag
    /// of Walnut's own still being written held back); once it ended, the live text is
    /// gone and the turn's rows (the provisional row, then the canonical ones) hold it.
    func turnText(final: Bool, fromRows: Bool = false) -> String {
        let hidden = ServerClientSettings.shared.listHidden
        if let turn = streamTurn, !final || (!fromRows && !latestLiveText.isEmpty) {
            let seen = final ? TimelineTurnMarker.strip(turn.seen, listHidden: hidden) : TimelineTurnMarker.stripLive(turn.seen, listHidden: hidden)
            return Self.joined(turn.earlier, seen)
        }
        let rows = answersOfTheTurn().map { TimelineTurnMarker.strip(known($0), listHidden: hidden) }.joined(separator: "\n\n")
        // A row keeps a very long answer only up to a size (`clipProvisional`): shorter than what was shown and
        // read, it would be taken for another text and read from its top.
        if let turn = streamTurn, turn.read, rows.hasSuffix("\u{2026}") {
            let shown = Self.joined(turn.earlier, TimelineTurnMarker.strip(turn.seen, listHidden: hidden))
            if shown.utf16.count > rows.utf16.count { return shown }
        }
        return rows
    }

    /// The rows the turn's answer is in.
    private func answersOfTheTurn() -> [ChatMessage] {
        // The rows after the turn began (a woken agent's turn has no message of the
        // person's before it), and after the person's last message.
        let lastUser = latestRows.lastIndex { $0.role == "user" && $0.kind == nil } ?? -1
        let anchor = streamTurn?.anchorRowID.flatMap { id in latestRows.firstIndex { $0.id == id } } ?? -1
        var answers = latestRows[(max(lastUser, anchor) + 1)...].filter(Self.isAnswer)
        if answers.isEmpty, streamTurn?.over == true, lastUser > anchor {
            // It ended before their last message (words that waited for the Mac went out below it).
            let after = latestRows[(anchor + 1)...]
            answers = after.prefix { !($0.role == "user" && $0.kind == nil) }.filter(Self.isAnswer)
        }
        return Array(answers)
    }

    /// The turn read as it was written (or cut) holds `row`: an answer row after the turn
    /// began whose words the turn showed. It is taken as read when it lands. Another
    /// turn's answer (a woken agent's, even one that ends the same way) is read.
    func streamTurnClaims(_ row: ChatMessage) -> Bool {
        guard let turn = streamTurn, turn.read || turn.cut else { return false }
        if let anchor = turn.anchorRowID, let at = latestRows.firstIndex(where: { $0.id == anchor }),
           let index = latestRows.firstIndex(where: { $0.id == row.id }), index <= at { return false }
        let hidden = ServerClientSettings.shared.listHidden
        let words = VoiceReadQueue.spokenLetters(TimelineTurnMarker.strip(row.text, listHidden: hidden))
        if words.isEmpty, let page = turn.page { return wordsOfAPage(known(row)) == page }
        guard words.count >= 8 else { return false }
        let seen = VoiceReadQueue.spokenLetters([turn.earlier, TimelineTurnMarker.strip(turn.seen, listHidden: hidden),
                                                 turn.finalText ?? ""].joined(separator: "\n"))
        let head = Array(words.prefix(32))
        let tail = Array(words.suffix(16))
        return !VoiceReadQueue.ends(of: head, in: seen).isEmpty && !VoiceReadQueue.ends(of: tail, in: seen).isEmpty
    }

    /// The turn read on before its end was counted: its rows are in, so it ended while
    /// the page was away. Read the rest from them.
    func finishStreamTurnFromRows() {
        guard let turn = streamTurn, !turn.over, !latestStreaming, latestTurnEnds != nil,
              turn.endsAtStart == latestTurnEnds else { return }
        streamTurn?.over = true
        readStream(final: true, fromRows: true)
    }

    /// A turn still being written whose newest text could not be read when it came
    /// (Walnut away, a take opening).
    func readWaitingStream() {
        guard latestStreaming, let turn = streamTurn, !turn.over, !turn.done, !turn.stopped, !turn.held else { return }
        readStream(final: false)
    }

    /// A turn that ended while its end could not be read (Walnut away, a take opening).
    func readPendingStreamEnd() {
        guard let turn = streamTurn, turn.over, !turn.done else { return }
        readStream(final: true)
    }

    /// The turn being written is read to the person (and not cut): the mic stays off
    /// between its sentences.
    var streamTurnBeingRead: Bool {
        // A reconnect clears the streaming flag while the turn goes on: a turn being read
        // and not over still holds the mic.
        // After a tap that stopped it, it listens until a later part is read.
        streamTurn.map { !$0.over && !$0.stopped && !$0.held && $0.cutAt == nil && ($0.read || latestStreaming) } ?? latestStreaming
    }

    /// The person cut the reading short: say where, once, and read no more of this turn.
    /// A line of Walnut's own ("It needs your answer on the screen") is not an answer.
    /// `goesOn`: a tap with nothing said yet. It ends the part being read, and nobody is told until they
    /// say something (`tellHeldCut`); the parts after it are read. A turn stopped for good stays so.
    /// Returns whether a turn being written was cut.
    @discardableResult
    func noteCut(goesOn: Bool = false) -> Bool {
        guard handsFree else { return false }
        if !goesOn { tellHeldCut() }
        let reading = speaker.reading
        let reads = speaker.isSpeaking || speakingSoon
        let turn = streamTurn
        // Nothing of it is read with the earphones out: it waits as it is.
        let writing = !notAloud && latestStreaming && turn?.read == true && turn?.over == false
        // A later part of it waits since they paused: this tap resumes.
        let waits = goesOn && !reads && turn?.cutAt != nil && turn?.heldForTake == true
        guard reads || writing || waits else { return false }
        if let reading, Self.isOwnLine(reading.id) { return false }
        enqueueChain?.cancel()
        // This turn's reading, or the turn while it is written: nothing more of it is read.
        let ofTurn = waits || turn.map { reading?.id == $0.id || ($0.read && !$0.over) } ?? false
        if ofTurn {
            if !goesOn {
                streamTurn?.cutAt = nil
            } else if let turn, !turn.stopped, turn.cutAt == nil {
                streamTurn?.cutAt = place(of: reading, in: turn)
            }
            streamTurn?.cut = true
            streamTurn?.stopped = true
            readPastTheCut()
        }
        // Also a reading cut before and read again (Replay): the line is where it stopped now.
        if let reading, !reading.isDone || (ofTurn && writing), !(writing && reading.id != turn?.id) {
            holdStoppedReading(reading)
        }
        guard let reading, !reportedCuts.contains(reading.id) else { return ofTurn }
        // Read to its end and nothing more coming: nothing was cut.
        guard !reading.isDone || (ofTurn && writing) else { return ofTurn }
        // A turn cut before its first piece reached the voice: none of it was heard.
        let heard = writing && reading.id != turn?.id && !Self.isBeside(reading.id) ? "" : reading.heard
        reportedCuts.insert(reading.id)
        if heard.isEmpty, Self.isBeside(reading.id) { besideUnsaid = besideSaid }
        AppLog.info("voice-mode", "reading cut short", [
            "heardChars": String(heard.count), "totalChars": String(reading.text.count),
            "stillWriting": String(latestStreaming),
        ])
        if goesOn { heldCut = (reading.id, heard) } else { sendCutReport(heard: heard) }
        return ofTurn
    }

    /// They said something after the tap that stopped the voice: the session is told where it was.
    func tellHeldCut() {
        guard let held = heldCut else { return }
        heldCut = nil
        sendCutReport(heard: held.heard)
    }

    /// An answer is read after that tap: it cut nothing.
    func dropHeldCut() {
        guard let held = heldCut else { return }
        heldCut = nil
        reportedCuts.remove(held.id)
    }

    /// No more of the turn is read, whatever it says later.
    func stopWholeTurn() {
        guard streamTurn?.cutAt != nil else { return }
        streamTurn?.cutAt = nil
        streamTurn?.cut = true
        streamTurn?.stopped = true
    }

    /// Said by Walnut itself, no answer of the session's.
    static func isOwnLine(_ id: String) -> Bool { id.hasPrefix("needs-answer-") || id.hasPrefix(gotItPrefix) }

    func sendCutReport(heard: String, unheard: String? = nil) {
        // It may be no person at all: told once their words are heard (`cutHeldAnswer`).
        if heldAnswer != nil {
            heldAnswer?.report = heard
            return
        }
        let report = reportCut
        pendingCut?.cancel()
        pendingCut = Task { await report(heard, unheard) }
    }

    /// The words of the next send go out after the server heard where the person cut in,
    /// so its hint lands on them; at most `cutReportWait`, then the report is dropped so
    /// it cannot land on a later message (the report never holds a send).
    func awaitPendingCut() async {
        guard let cut = pendingCut else { return }
        pendingCut = nil
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let once = OnceFlag()
            Task { @MainActor in
                await cut.value
                if once.take() { done.resume() }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(Self.cutReportWait))
                if once.take() {
                    cut.cancel()
                    done.resume()
                }
            }
        }
    }

    static let cutReportWait: TimeInterval = 2
}

/// True the first time it is taken, then false.
@MainActor
final class OnceFlag {
    private var taken = false
    func take() -> Bool {
        defer { taken = true }
        return !taken
    }
}
