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

    /// Said when a server keeps their words for a Mac that is away.
    static func held(for words: String) -> (line: String, language: String) {
        let language = SpokenText.language(of: words)
        return SpokenText.isChinese(language)
            ? ("\u{4F60}\u{7684} Mac \u{4E0D}\u{5728}\u{7EBF}\u{FF0C}\u{7B49}\u{5B83}\u{56DE}\u{6765}\u{5C31}\u{9001}\u{5230}\u{3002}", language)
            : ("Your Mac is away. The CEO gets it when it is back.", "en-US")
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
    fileprivate func postElsewhere(_ words: String, to session: String) async -> SessionSendReceipt? {
        let id = posting.flatMap { $0.words == words ? $0.id : nil } ?? SendRetryPolicy.newMessageId()
        posting = (words, id)
        guard let receipt = await deliver(session, words, id) else { return nil }
        posting = nil
        sentElsewhere.append(id)
        return receipt
    }

    /// On disk until a server has it, as every send: an app that ends meanwhile finds it on that session's page. One
    /// that did not go is voice mode's to keep ("Send again").
    static func postVoice(session: String, words: String, id: String) async -> SessionSendReceipt? {
        let bubble = "pending-voice-\(id)"
        PendingFileSends.save(PendingFileSends.Entry(
            bubbleID: bubble, messageID: id, sessionID: session, text: words,
            createdAt: ISO8601DateFormatter().string(from: AppClock.now()), voice: true, files: [], held: [:], imageCount: 0, savedAt: Date()
        ), images: [])
        let receipt = try? await WalnutAPI().sendSessionMessage(id: session, text: words, images: [], messageId: id, voice: true)
        PendingFileSends.remove(session: session, bubble: bubble)
        return receipt
    }

    /// The page looks again: Main may have moved.
    func pageMayBeOld() { Task { await voice?.followMain() } }
}

extension VoiceModeController {
    /// Their words, to the session Main talks in now. `here`: to the one on the page.
    func sendToMain(_ words: String, here: (String) async -> Bool) async -> Bool {
        guard let central, let now = await central.elsewhere() else { return await here(words) }
        guard let receipt = await central.postElsewhere(words, to: now) else { return false }
        AppLog.info("voice-mode", "Main has a new session, sent there", ["sessionId": now, "inFront": String(isAppActive()), "held": String(receipt.queued)])
        if isAppActive(), !receipt.queued {
            await goOn(in: now)
        } else {
            // No view is made with Walnut left, and an answer to words that wait for the Mac is far: it listens on
            // here, and the page follows later.
            awaitNoMore()
            if !receipt.queued { central.followsTo = now }
            let (line, language) = receipt.queued ? VoiceCentral.held(for: words) : VoiceCentral.sentElsewhere(for: words)
            if isPresent, !notAloud, !speaker.isSpeaking {
                speakingSoon = true
                await say(line, language: language, id: "\(Self.gotItPrefix)\(UUID().uuidString)")
                followSpeaking()
            }
        }
        return true
    }

    /// Go on in Main's session if it has a new one, once nothing is going on: a send before that does it too.
    func followMain() async {
        guard let central, !isClosed, isAppActive() else { return }
        if let now = await central.elsewhere() { central.followsTo = now }
        await followOn(central)
    }

    /// The page asks once, as Walnut comes back, often in the middle of the line that asked them to open it.
    /// True: this voice mode ends for the new session, so it opens no microphone here.
    func followMainOnceQuiet() -> Bool {
        guard let central, central.followsTo != nil, mayFollowMain else { return false }
        Task { await followOn(central) }
        return true
    }

    private func followOn(_ central: VoiceCentral) async {
        guard mayFollowMain, let session = central.followsTo else { return }
        central.followsTo = nil
        AppLog.info("voice-mode", "Main has a new session, following", ["sessionId": session])
        await goOn(in: session)
    }

    private var mayFollowMain: Bool {
        !isClosed && isAppActive() && !awaitingAnswer && sendsOut == 0 && !speaker.isSpeaking && !speakingSoon && heldAnswer == nil
            && !takeOpens && !retrying && recorder.state != .transcribing && (recorder.state != .recording || !takeMayHoldWords)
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
