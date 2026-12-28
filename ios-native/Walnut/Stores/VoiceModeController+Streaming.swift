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
    /// The speaker's id for this turn's reading.
    let id: String
    var queue: VoiceReadQueue
    /// The page's count of turn ends when this turn began; nil when the page gives none
    /// (then the streaming flag ends it).
    let endsAtStart: Int?
    /// The newest row when it began: its rows come after it.
    let anchorRowID: String?
    /// The turn's text as it was written (the live text; an earlier live region kept
    /// when the page started a new one), and the rows its end was read from.
    var seen = ""
    var seenEarlier = ""
    /// Some of it was read.
    var read = false
    /// Not read as it is written (the person was talking when it began): its answer is
    /// read whole when it lands, or held for Replay.
    var held = false
    /// Held for a take: read after all if that turns out to hold no words.
    var heldForTake = false
    /// Its parts that moved into rows meanwhile.
    var closedParts: [String] = []
    /// Nothing more of it is read: the person cut it short, or the text lost its head.
    var stopped = false
    /// The person cut it short.
    var cut = false
    /// The turn is over.
    var over = false
    /// The person sent words while it was written: what the page writes below them, or a
    /// new turn, is the answer to them (`goesOn`).
    var endedBySend = false
    /// Its final text is in `seenEarlier`.
    var finalNoted = false
    /// Its end was read (or there was nothing more to read).
    var done = false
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
            noteSeen()
            readStream(final: false)
        } else if let turn = streamTurn, !turn.over, turnIsOver(turn, wasStreaming: wasStreaming) {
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
        let live = VoiceReadQueue.spokenLetters(turnText(final: false))
        let before = VoiceReadQueue.spokenLetters(turn.seen)
        return !live.isEmpty && live.prefix(24).elementsEqual(before.prefix(24))
    }

    private func turnIsOver(_ turn: StreamTurn, wasStreaming: Bool) -> Bool {
        guard let start = turn.endsAtStart, let now = latestTurnEnds else { return wasStreaming }
        return now > start
    }

    /// A turn started writing.
    func beginStreamTurn(skippingShown: Bool) {
        // Voice mode came on while this turn ran: what it had shown is not read.
        let shown = skippingShown ? turnText(final: false) : ""
        streamTurn = StreamTurn(
            id: "turn-\(UUID().uuidString)", queue: VoiceReadQueue(skipping: shown),
            endsAtStart: latestTurnEnds, anchorRowID: latestRows.last?.id
        )
    }

    /// Keep what the turn shows, for knowing its rows when they land. A live region that
    /// started over keeps the one before it.
    private func noteSeen() {
        guard let turn = streamTurn, !latestLiveText.isEmpty else { return }
        // Its first words, or a new part's (the session may just have changed the speed).
        if turn.seen.isEmpty || !latestLiveText.hasPrefix(turn.seen.prefix(64)) { VoiceSpeed.learn(fresh: !turn.seen.isEmpty) }
        if !turn.seen.isEmpty, !latestLiveText.hasPrefix(turn.seen.prefix(64)) {
            streamTurn?.seenEarlier += "\n" + turn.seen
            // The page moved the part it showed into a row (a tool call began): its last
            // sentence may still wait for the character after it. Say the part's rest,
            // then read the new part from its start. A copy of the same words written
            // again (it opens the same way) is not a new part: the queue finds its place.
            let hidden = ServerClientSettings.shared.listHidden
            let before = TimelineTurnMarker.strip(turn.seen, listHidden: hidden)
            let opening = { (text: String) in VoiceReadQueue.spokenLetters(text).prefix(32) }
            if !opening(before).elementsEqual(opening(TimelineTurnMarker.stripLive(latestLiveText, listHidden: hidden))) {
                if !keepClosedPart(before) { flushPart(before) }
            }
        }
        streamTurn?.seen = latestLiveText
    }

    func flushPart(_ text: String) {
        guard var turn = streamTurn, turn.read, !turn.stopped, !turn.held, !turn.done,
              isPresent, !startingTake, recorder.state == .idle else { return }
        var queue = turn.queue
        let pieces = queue.next(text, final: true)
        turn.queue = VoiceReadQueue(language: queue.language)
        streamTurn = turn
        speak(pieces, turn: turn.id, language: queue.language)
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
        if final, !turn.finalNoted {
            turn.seenEarlier += "\n" + text
            turn.finalNoted = true
        }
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
        guard isPresent, !startingTake else {
            streamTurn = turn
            return
        }
        var queue = turn.queue
        let pieces = queue.next(text, final: final)
        if recorder.state == .recording, !pieces.isEmpty {
            // A take nobody spoke into gives way; one with words holds the turn.
            if takeMayHoldWords {
                // What is left of it is kept for Replay.
                turn.held = true
                turn.heldForTake = true
                turn.done = final
                streamTurn = turn
                return
            }
            yieldTake(reason: "gave way to an answer")
        }
        guard recorder.state == .idle else {
            streamTurn = turn
            return
        }
        turn.queue = queue
        turn.done = final
        if !pieces.isEmpty { turn.read = true }
        streamTurn = turn
        speak(pieces, turn: turn.id, language: queue.language)
    }

    /// Queue `pieces` on the speaker, after what is queued already.
    private func speak(_ pieces: [VoiceReadQueue.Piece], turn id: String, language: String?) {
        guard !pieces.isEmpty else { return }
        speakingSoon = true
        let previous = enqueueChain
        let behindAck = ackSpeaking != nil
        enqueueChain = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            // Also after a cut or a newer turn: the mic waits on `speakingSoon`.
            defer { self.followSpeaking() }
            if behindAck, !self.isPresent { self.holdUnheardTurn(id) }
            for piece in pieces {
                guard !Task.isCancelled, let now = self.streamTurn, now.id == id, !now.stopped, !now.held else { return }
                if piece.isRest { self.restSaid = (id, piece.text) }
                self.stoppedReading = nil
                await self.speaker.enqueue(piece.text, language: language ?? piece.language, id: id)
            }
        }
    }

    /// The person left Walnut while the acknowledgement was said, with this turn waiting
    /// behind it: nothing new starts speaking away. It is read whole on return.
    private func holdUnheardTurn(_ id: String) {
        guard let turn = streamTurn, turn.id == id, speaker.reading?.id != id else { return }
        // Over already, its row was taken as read when it landed.
        for row in latestRows where Self.isAnswer(row) && streamTurnClaims(row) { takeAsUnread(row) }
        streamTurn?.read = false
        streamTurn?.held = true
    }

    /// The turn's text as the screen shows it. While it is written, the live text (a tag
    /// of Walnut's own still being written held back); once it ended, the live text is
    /// gone and the turn's rows (the provisional row, then the canonical ones) hold it.
    func turnText(final: Bool, fromRows: Bool = false) -> String {
        let hidden = ServerClientSettings.shared.listHidden
        if !final { return TimelineTurnMarker.stripLive(latestLiveText, listHidden: hidden) }
        if !fromRows, !latestLiveText.isEmpty { return TimelineTurnMarker.strip(latestLiveText, listHidden: hidden) }
        // The rows after the turn began (a woken agent's turn has no message of the
        // person's before it), and after the person's last message.
        let lastUser = latestRows.lastIndex { $0.role == "user" && $0.kind == nil } ?? -1
        let anchor = streamTurn?.anchorRowID.flatMap { id in latestRows.firstIndex { $0.id == id } } ?? -1
        let answers = latestRows[(max(lastUser, anchor) + 1)...].filter(Self.isAnswer)
        return answers.map { TimelineTurnMarker.strip($0.text, listHidden: hidden) }.joined(separator: "\n\n")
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
        guard words.count >= 8 else { return false }
        let seen = VoiceReadQueue.spokenLetters(turn.seenEarlier + "\n" + TimelineTurnMarker.strip(turn.seen, listHidden: hidden))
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
        streamTurn.map { !$0.over && !$0.stopped && !$0.held && ($0.read || latestStreaming) } ?? latestStreaming
    }

    /// The person cut the reading short: say where, once, and read no more of this turn.
    /// A line of Walnut's own ("It needs your answer on the screen") is not an answer.
    /// Returns whether a turn being written was cut.
    @discardableResult
    func noteCut() -> Bool {
        guard handsFree else { return false }
        let reading = speaker.reading
        let reads = speaker.isSpeaking || speakingSoon
        let turn = streamTurn
        let writing = latestStreaming && turn?.read == true && turn?.over == false
        guard reads || writing else { return false }
        if let reading, reading.id.hasPrefix("needs-answer-") { return false }
        if let answerWaited = cutDuringAck() {
            guard answerWaited else { return false }
            enqueueChain?.cancel()
            sendCutReport(heard: "")
            return true
        }
        enqueueChain?.cancel()
        // This turn's reading, or the turn while it is written: nothing more of it is read.
        let ofTurn = turn.map { reading?.id == $0.id || ($0.read && !$0.over) } ?? false
        if ofTurn {
            streamTurn?.cut = true
            streamTurn?.stopped = true
        }
        // Also a reading cut before and read again (Replay): the line is where it stopped now.
        if let reading, !Self.isOwnLine(reading.id), !reading.isDone || (ofTurn && writing), !(writing && reading.id != turn?.id) {
            holdStoppedReading(reading)
        }
        guard let reading, !reportedCuts.contains(reading.id) else { return ofTurn }
        // Read to its end and nothing more coming: nothing was cut.
        guard !reading.isDone || (ofTurn && writing) else { return ofTurn }
        // A turn cut before its first piece reached the voice: none of it was heard.
        let rest = restSaid.flatMap { $0.id == reading.id ? $0.line : nil }
        let heard = (writing && reading.id != turn?.id) || Self.isOwnLine(reading.id) ? "" : reading.heard(leavingOut: rest)
        reportedCuts.insert(reading.id)
        AppLog.info("voice-mode", "reading cut short", [
            "heardChars": String(heard.count), "totalChars": String(reading.text.count),
            "stillWriting": String(latestStreaming),
        ])
        sendCutReport(heard: heard)
        return ofTurn
    }

    func sendCutReport(heard: String) {
        // It may be no person at all: told once their words are heard (`cutHeldAnswer`).
        if heldAnswer != nil {
            heldAnswer?.report = heard
            return
        }
        let report = reportCut
        pendingCut?.cancel()
        pendingCut = Task { await report(heard) }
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
