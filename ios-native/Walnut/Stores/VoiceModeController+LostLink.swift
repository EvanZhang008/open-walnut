import Foundation

/// Hands-free voice mode with no link, or with a Mac that does not answer: what was said waits, and goes out
/// by itself when it can be heard.
///
///   a take gets no answer ──▶ it waits in order, voice mode listens on and says so
///   the link is back, nobody is talking, no send is out ──▶ each waiting take is heard again
///   their words ──▶ one message, oldest first, in front of anything said since
///   still no answer ──▶ it waits on, asked again less and less often (`lostTries`)
///   the server refuses one ──▶ it and those after it keep their row with Retry, as any other failure
///
/// Never twice, and never what the person gave up (the user, 2026-12-28): Discard, Retry, Cancel and
/// turning voice mode off take the takes out of the wait, and so do 10 minutes. Then they stay as any
/// kept take, a row with Retry. A take heard anywhere else meanwhile is not sent from here.
extension VoiceModeController {
    struct LostTake: Equatable {
        let id: String
        /// When the person stopped talking: a dead link can hold the request for long after.
        let ended: Date
        /// It ended with a tap that means pause when there are no words in it: listening is off for it.
        var paused = false
        /// What the voice was saying as they began over it (`takeSaidOver`).
        var over: String?
    }

    struct HeardLost {
        var words: [String] = []
        var failed = false
        /// Listening is off only because of a tap that turned out to be words.
        var listensAgain = false
    }

    static let noLinkNote = "No connection. It is sent when it is back."
    static let noAnswerNote = "Walnut does not answer. It is sent when it does."
    static let noAnswerLineChinese = "Walnut \u{73B0}\u{5728}\u{6CA1}\u{6709}\u{56DE}\u{5E94}\u{FF0C}\u{6062}\u{590D}\u{540E}\u{4F1A}\u{81EA}\u{52A8}\u{53D1}\u{51FA}\u{53BB}\u{3002}"
    static let noLinkLineChinese = "\u{6CA1}\u{6709}\u{7F51}\u{7EDC}\u{FF0C}\u{6062}\u{590D}\u{540E}\u{4F1A}\u{81EA}\u{52A8}\u{53D1}\u{51FA}\u{53BB}\u{3002}"
    /// Older words are not sent on their own: what they were about may be over.
    static let sendsLostWithin: TimeInterval = 600
    /// A path that just came up often answers nothing yet.
    static let linkSettles: TimeInterval = 1
    /// The waits between the tries on a link that never went down, as many times `linkRetryAfter`, then none:
    /// a Mac asleep is back in a minute or in an hour. All are inside `sendsLostWithin`, and with the first
    /// attempt under `VoiceRetryPlan.attemptCeiling`, so the row still says it is pending afterwards.
    static let lostTries: [Double] = [1, 4, 16, 40]
    /// Nothing listens while a take is heard again. After the first time, not for a minute each.
    static let laterHearingLimit: TimeInterval = 20

    /// The take got no answer: it waits, and voice mode listens on. False when it is too old for that.
    func waitForTheLink(_ take: LostTake) -> Bool {
        guard !isTooOld(take) else { return false }
        AppLog.info("voice-mode", "a take waits for the link", ["id": take.id, "waiting": String(lostTakes.count + 1)])
        lostTakes.append(take)
        lostTriesMade = 0
        recorder.errorMessage = nil
        followTheLink()
        awaitNoMoreOfTheCut()
        if take.paused { listensOnItsOwn = false }
        let offline = link.path?.isUp == false
        if !sayFromBehind(offline ? Self.noLinkNote : Self.noAnswerNote,
                          chinese: offline ? Self.noLinkLineChinese : Self.noAnswerLineChinese) { resumeIfQuiet() }
        return true
    }

    /// The person took the waiting takes over, or voice mode closes: nothing of them is sent any more.
    func forgetLostTakes() {
        lostTakesRound += 1
        lostTakes = []
        linkWait?.cancel()
        linkWait = nil
        dropLinkNote()
    }

    /// The same, and a take being heard now is let go: it keeps its row (`handOver` takes that along).
    func releaseLostTakes() async {
        forgetLostTakes()
        while hearsLostTakes {
            recorder.endTranscription()
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    /// The person turned listening on themselves: a waiting take has no say in it any more.
    func forgetPausesOfLostTakes() {
        for i in lostTakes.indices { lostTakes[i].paused = false }
    }

    /// Says that it waits and why: a server that answered says it best (its Mac asleep, no voice engine yet).
    private func noteLost() {
        lostNote = link.path?.isUp == false ? Self.noLinkNote
            : recorder.lastServerNotice.map { "\($0) It is sent once it can be heard." } ?? Self.noAnswerNote
        keptNote = lostNote
    }

    private func dropLinkNote() {
        if keptNote == lostNote { keptNote = nil }
        lostNote = nil
    }

    /// Hears the waiting takes when the phone comes to a working path, or a little later on one that
    /// never went down (the server was gone, or the request was caught on the old path).
    private func followTheLink() {
        guard !lostTakes.isEmpty, !isClosed else { return }
        link.start()
        noteLost()
        linkWait?.cancel()
        let link = link
        var moves = link.moves, wasUp = link.isUp
        var due = lostTriesMade < Self.lostTries.count
            ? Date().addingTimeInterval(linkRetryAfter * Self.lostTries[lostTriesMade]) : .distantFuture
        linkWait = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, self.stillWaits() else { return }
                if link.moves != moves || link.isUp != wasUp {
                    moves = link.moves
                    wasUp = link.isUp
                    self.lostTriesMade = 0
                    self.noteLost()
                    due = Date().addingTimeInterval(Self.linkSettles)
                }
                if link.isUp, Date() >= due, self.mayHearLostTakes { return await self.sendLostTakes() }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    /// Some take still waits; one that waited too long is a kept take like any other. They were told it goes
    /// out by itself, so with Walnut left that is taken back aloud, once nothing else is said.
    private func stillWaits() -> Bool {
        guard lostTakes.contains(where: isTooOld), isAppActive() || mayHearLostTakes else { return !lostTakes.isEmpty }
        lostTakes.removeAll(where: isTooOld)
        guard lostTakes.isEmpty else { return true }
        dropLinkNote()
        if !isAppActive() {
            if recorder.state == .recording { yieldTake(reason: "gave way to a word on what was not sent") }
            waitForTheirTap()
        }
        return false
    }

    private func isTooOld(_ take: LostTake) -> Bool { Date().timeIntervalSince(take.ended) >= Self.sendsLostWithin }

    /// Nothing is read or being sent, nobody talks or is about to, and no other box is uploading.
    private var mayHearLostTakes: Bool {
        guard !isClosed, !retrying, !takeOpens, sendsOut == 0, !speaker.isSpeaking, !speakingSoon, !streamTurnBeingRead,
              !VoiceRecordingStore.isDraining else { return false }
        guard recorder.state == .recording else { return recorder.canStart }
        return !takeMayHoldWords && takeRan >= 1 && recorder.liveLevel().map { $0 < detector.thresholdDB } ?? true
    }

    /// Runs in `linkWait`, which is let go first: cancelling it from here would cut the send.
    private func sendLostTakes() async {
        linkWait = nil
        lostTriesMade += 1
        let time = VoiceBackgroundTime("voice-lost-link")
        defer { time.end() }
        if recorder.state == .recording { yieldTake(reason: "gave way to words that waited for the link") }
        guard let heard = await hearLostTakes() else { return resumeIfQuiet() }
        if heard.listensAgain { listensOnItsOwn = true }
        if !heard.words.isEmpty {
            await deliverRecovered(heard.words.joined(separator: " "))
        } else if heard.failed {
            waitForTheirTap()
        } else if !readWhatTheSoundStopped() {
            // An answer that came while they were heard is read first.
            resumeIfQuiet()
        }
    }

    /// `text`, just heard, with the words that waited for the link in front of it. Nil: the person took
    /// it all over meanwhile, and nothing is to be sent.
    func afterLostTakes(_ text: String) async -> String? {
        guard handsFree, !lostTakes.isEmpty, !isClosed, !retrying else { return text }
        guard let heard = await hearLostTakes(before: text) else { return nil }
        if heard.listensAgain { listensOnItsOwn = true }
        return (heard.words + [text]).joined(separator: " ")
    }

    /// Each waiting take heard again, oldest first, until one gets no answer: it and those after it wait on,
    /// or later words would go out before earlier ones. One the server refuses, or that `text` would
    /// overtake, is left to Retry with those after it. The caller sends the words.
    /// Nil: the person took them over while they were heard, `text` too; all of it is shown with Send again.
    private func hearLostTakes(before text: String? = nil) async -> HeardLost? {
        let round = lostTakesRound
        linkWait?.cancel()
        linkWait = nil
        dropLinkNote()
        // Nothing listens, and no automatic drain runs, under it: so not for long.
        retrying = true
        hearsLostTakes = true
        let seconds = lostTriesMade > 1 ? min(lostHearingLimit, Self.laterHearingLimit) : lostHearingLimit
        let limit = Date().addingTimeInterval(seconds)
        let watch = Task { [recorder] in
            try? await Task.sleep(for: .seconds(seconds))
            while !Task.isCancelled {
                recorder.endTranscription()
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
        defer {
            watch.cancel()
            retrying = false
            hearsLostTakes = false
        }
        var heard = HeardLost()
        while !heard.failed, let next = lostTakes.first {
            // Walnut may end here: the words known so far are shown with Send again then.
            keepWhileHeard(heard.words, text)
            // Gone: discarded. With its words: a Retry somewhere else has them.
            guard !isTooOld(next), let take = recorder.store.recording(id: next.id),
                  take.transcript == nil || take.reason == "recovered" else {
                lostTakes.removeFirst()
                continue
            }
            let words = await recorder.retryPending(includeRetired: true, only: next.id)
            guard round == lostTakesRound else {
                if let words { heard.words.append(words) }
                break
            }
            let after = recorder.store.recording(id: next.id)
            if words == nil, let after, after.attempts == take.attempts {
                // Another box is uploading: this one was not asked about, so nothing of it failed.
                recorder.errorMessage = nil
                if Date() < limit {
                    try? await Task.sleep(for: .milliseconds(200))
                    continue
                }
                // It waits on, but never to go out after what was said later.
                if text == nil { break }
            }
            if let words {
                noteHeard(words, over: next.over)
                if isTooOld(next) {
                    keepUnsent(words)
                } else if !onlyAskedToStop(words, over: next.over) {
                    heard.words.append(words)
                    if next.paused { heard.listensAgain = true }
                }
            } else if after?.lastErrorKind == .empty {
                // No words in it: said beside its row, and the rest goes on.
                recorder.errorMessage = nil
                keptNote = Self.noWordsNote
            } else if after == nil {
                recorder.errorMessage = nil
            } else if text == nil, recorder.lastTakeGotNoAnswer || after?.lastErrorKind == .cancelled {
                recorder.errorMessage = nil
                break
            } else {
                heard.failed = true
            }
            lostTakes.removeFirst()
        }
        // Send again was tapped meanwhile: one after the other.
        while sendsOut > 0, round == lostTakesRound { try? await Task.sleep(for: .milliseconds(50)) }
        sending = nil
        guard round == lostTakesRound else {
            let kept = heard.words + [text].compactMap(\.self)
            if !kept.isEmpty { keepUnsent(kept.joined(separator: " ")) }
            saveUnsent()
            return nil
        }
        if heard.words.isEmpty { saveUnsent() }
        if heard.failed { lostTakes = [] }
        AppLog.info("voice-mode", "takes that waited for the link heard", [
            "withWords": String(heard.words.count), "failedAgain": String(heard.failed), "stillWait": String(lostTakes.count),
        ])
        followTheLink()
        return heard
    }

    private func keepWhileHeard(_ words: [String], _ text: String?) {
        let known = words + [text].compactMap(\.self)
        sending = known.isEmpty ? nil : known.joined(separator: " ")
        saveUnsent()
    }
}
