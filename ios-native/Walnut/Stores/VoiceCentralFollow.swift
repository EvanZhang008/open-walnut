import Foundation

/// Main can get a new session while its page is open (it was moved, or started afresh): the one on the page then
/// answers nobody. The task's record says which session is Main's now, and voice mode goes there.
///
///   they stop talking ──▶ the record is read while their words are heard ──▶ the same session: sent as always
///                                                                         ──▶ another: sent there, and the page
///                                                                             opens it and goes on in voice mode
///   the phone hears of a session of Main's, or Walnut comes back ──▶ the same, once nothing is going on
///
/// A record that can not be read changes nothing: the words go to the session on the page.
extension VoiceCentral: Equatable {
    nonisolated static func == (a: VoiceCentral, b: VoiceCentral) -> Bool { a === b }

    /// Where Main talks now, and the message of theirs that waits there for its answer.
    struct Moved: Equatable {
        let session: String
        let sent: [String]
    }

    /// How long their words wait for the record.
    static let followSeconds: TimeInterval = 2

    /// Said when their words went to the new session with Walnut left: its page can not open there.
    static func sentElsewhere(for words: String) -> (line: String, language: String) {
        let language = SpokenText.language(of: words)
        return SpokenText.isChinese(language)
            ? ("\u{53D1}\u{51FA}\u{53BB}\u{4E86}\u{FF0C}\u{6253}\u{5F00} Walnut \u{770B}\u{56DE}\u{7B54}\u{3002}", language)
            : ("Sent. Open Walnut for the answer.", "en-US")
    }

    /// Read the record now, so that a send a moment later waits for nothing.
    func look() {
        let current = current
        looking = Task { await current() }
    }

    /// Main's session when it is not the one on the page; nil: it is, or it could not be told.
    func elsewhere() async -> String? {
        if looking == nil { look() }
        let now = await looking?.value
        looking = nil
        guard let now, !now.isEmpty, !session.isEmpty, now != session else { return nil }
        return now
    }

    /// The same words again keep their id, so that a send whose answer was lost is not said twice.
    fileprivate func post(_ words: String, to session: String) async -> Bool {
        let id = posting.flatMap { $0.words == words ? $0.id : nil } ?? SendRetryPolicy.newMessageId()
        posting = (words, id)
        guard await deliver(session, words, id) else { return false }
        posting = nil
        sentElsewhere.append(id)
        return true
    }

    static func postVoice(session: String, words: String, id: String) async -> Bool {
        (try? await WalnutAPI().sendSessionMessage(id: session, text: words, images: [], messageId: id, voice: true)) != nil
    }

    /// The page looks again: Main may have moved.
    func pageMayBeOld() { Task { await voice?.followMain() } }
}

extension VoiceModeController {
    /// Their words, to the session Main talks in now. `here`: to the one on the page.
    func sendToMain(_ words: String, here: (String) async -> Bool) async -> Bool {
        guard let central, let now = await central.elsewhere() else { return await here(words) }
        guard await central.post(words, to: now) else { return false }
        AppLog.info("voice-mode", "Main has a new session, sent there", ["sessionId": now, "inFront": String(isAppActive())])
        if isAppActive() {
            await goOn(in: now)
        } else {
            // No view is made with Walnut left: it listens on here, and the page follows on return.
            awaitNoMore()
            let (line, language) = VoiceCentral.sentElsewhere(for: words)
            if isPresent, !notAloud, !speaker.isSpeaking {
                speakingSoon = true
                await say(line, language: language, id: "\(Self.gotItPrefix)\(UUID().uuidString)")
                followSpeaking()
            }
        }
        return true
    }

    /// Go on in Main's session if it has a new one, unless something is going on: the next send does it then.
    func followMain() async {
        guard let central, !isClosed, isAppActive(), let now = await central.elsewhere() else { return }
        let isIdle = !awaitingAnswer && sendsOut == 0 && !speaker.isSpeaking && !speakingSoon && heldAnswer == nil && !takeOpens && !retrying
            && recorder.state != .transcribing && (recorder.state != .recording || !takeMayHoldWords)
        guard isIdle, !isClosed else { return }
        AppLog.info("voice-mode", "Main has a new session, following", ["sessionId": now])
        await goOn(in: now)
    }

    /// As when the first words start a session (`VoiceAskPage`): this voice mode ends, and what it kept goes along.
    private func goOn(in session: String) async {
        guard let central, !isClosed else { return }
        reportsStayUnread()
        closesInto = nil
        shutDown()
        await handOver(to: session)
        central.movedTo = .init(session: session, sent: central.sentElsewhere)
    }
}
